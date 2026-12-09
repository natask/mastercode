import { CommandId, ProjectId, type AgentSessionProjectCandidate } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as NodeOS from "node:os";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import { forkParked } from "../serverActivation.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

/** Catches what the watch misses, such as Pi sessions or provider homes set in settings. */
const FULL_PASS_INTERVAL = "10 minutes";
const CHANGE_BATCH_WINDOW = "3 seconds";
const CLAUDE_TRANSCRIPT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;
const CODEX_ROLLOUT = /^rollout-.+\.jsonl(\.zst)?$/;

const SeenJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeSeen = Schema.decodeEffect(SeenJson);
const encodeSeen = Schema.encodeEffect(SeenJson);

const fingerprint = (candidate: AgentSessionProjectCandidate) =>
  `${candidate.threadCount}:${candidate.lastActiveAt ?? ""}`;

/**
 * Keeps Claude Code, Codex, and Pi sessions on this machine visible as threads without the
 * onboarding import: one pass at startup, then only the projects whose transcripts change.
 * Folders the user deleted as projects, and threads they deleted, stay deleted.
 */
export const layer: Layer.Layer<
  never,
  never,
  | AgentSessionScanner.AgentSessionScanner
  | AgentSessionImporter.AgentSessionImporter
  | ProjectService.ProjectService
  | ProviderSessionRuntime.ProviderSessionRuntimeRepository
  | Orchestrator.OrchestratorV2
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | ServerConfig.ServerConfig
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const scanner = yield* AgentSessionScanner.AgentSessionScanner;
    const importer = yield* AgentSessionImporter.AgentSessionImporter;
    const projects = yield* ProjectService.ProjectService;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const random = yield* SecureRandom.SecureRandom;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const lock = yield* Semaphore.make(1);
    // Kept beside the database so a restart skips projects whose transcripts did not change.
    const seenPath = path.join(config.stateDir, "agent-session-sync.json");
    const seen = new Map<string, string>(
      Object.entries(
        yield* fs.readFileString(seenPath).pipe(
          Effect.flatMap(decodeSeen),
          Effect.orElseSucceed(() => ({})),
        ),
      ),
    );

    const importProject = (projectId: ProjectId, workspaceRoot?: string) =>
      importer
        .importRecentAgentThreads(
          {
            projectId,
            ...(workspaceRoot === undefined ? {} : { expectedWorkspaceRoot: workspaceRoot }),
          },
          { keepDeleted: true },
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("Skipped agent session project", { projectId, cause }),
          ),
        );

    const projectFor = Effect.fn("AgentSessionSync.projectFor")(function* (
      candidate: AgentSessionProjectCandidate,
    ) {
      if (candidate.projectId !== undefined) return Option.some(candidate.projectId);
      const removed = yield* projects.getByWorkspaceRoot(candidate.path, { includeDeleted: true });
      if (Option.isSome(removed)) return Option.none<ProjectId>();
      const id = yield* random.uuidV4();
      const { project } = yield* projects.bootstrap({
        commandId: CommandId.make(`agent-session-sync:${id}`),
        projectId: ProjectId.make(id),
        title: candidate.title,
        workspaceRoot: candidate.path,
        createWorkspaceRootIfMissing: false,
      });
      return Option.some(project.id);
    });

    const fullPass = Effect.gen(function* () {
      const { candidates } = yield* scanner.scan;
      let changed = false;
      for (const candidate of candidates) {
        const print = fingerprint(candidate);
        // Only a project that exists can be skipped, so a fresh database imports everything.
        if (candidate.projectId !== undefined && seen.get(candidate.path) === print) continue;
        const projectId = yield* projectFor(candidate).pipe(
          Effect.catchCause((cause) =>
            Effect.logDebug("Skipped agent session folder", { path: candidate.path, cause }).pipe(
              Effect.as(Option.none<ProjectId>()),
            ),
          ),
        );
        if (Option.isSome(projectId)) yield* importProject(projectId.value, candidate.path);
        seen.set(candidate.path, print);
        changed = true;
      }
      if (changed) {
        yield* encodeSeen(Object.fromEntries(seen)).pipe(
          Effect.flatMap((text) => fs.writeFileString(seenPath, text)),
          Effect.catchCause((cause) =>
            Effect.logDebug("Kept sync fingerprints in memory", { cause }),
          ),
        );
      }
    }).pipe(Effect.withSpan("AgentSessionSync.fullPass"));

    // A changed transcript that is already a thread re-imports only that thread's project; a
    // new transcript needs the scan to learn its folder.
    const changedPass = Effect.fn("AgentSessionSync.changedPass")(function* (
      changed: ReadonlySet<string>,
    ) {
      const owners = new Set<ProjectId>();
      const known = new Set<string>();
      for (const runtime of yield* runtimes.list()) {
        const sources = AgentSessionScanner.decodeImportedTranscriptPayload(
          runtime.runtimePayload,
        ).pipe(Option.flatMapNullishOr((payload) => payload.importedTranscripts));
        if (Option.isNone(sources)) continue;
        const hits = sources.value.filter((source) => changed.has(source.filePath));
        if (hits.length === 0) continue;
        for (const hit of hits) known.add(hit.filePath);
        const records = yield* Effect.option(orchestrator.getThreadRecords(runtime.threadId, []));
        if (Option.isSome(records)) owners.add(records.value.thread.projectId);
      }
      if ([...changed].some((file) => !known.has(file))) return yield* fullPass;
      for (const projectId of owners) yield* importProject(projectId);
    });

    const run = <E>(effect: Effect.Effect<void, E>) =>
      lock
        .withPermits(1)(effect)
        .pipe(
          Effect.catchCause((cause) => Effect.logWarning("Agent session sync failed", { cause })),
        );

    const home = NodeOS.homedir();
    const claudeHome = yield* Config.String("CLAUDE_CONFIG_DIR").pipe(
      Config.withDefault(path.join(home, ".claude")),
      Effect.orDie,
    );
    const codexHome = yield* Config.String("CODEX_HOME").pipe(
      Config.withDefault(path.join(home, ".codex")),
      Effect.orDie,
    );
    const roots = [path.join(claudeHome, "projects"), path.join(codexHome, "sessions")];
    const watchRoot = (root: string): Stream.Stream<string> =>
      fs.watch(root, { recursive: true }).pipe(
        Stream.map((event) =>
          path.isAbsolute(event.path) ? event.path : path.join(root, event.path),
        ),
        Stream.filter((file) => {
          const name = path.basename(file);
          return CLAUDE_TRANSCRIPT.test(name) || CODEX_ROLLOUT.test(name);
        }),
        Stream.ignoreCause({ log: true }),
      );
    const changes: Effect.Effect<void> = Stream.mergeAll(roots.map(watchRoot), {
      concurrency: "unbounded",
    }).pipe(
      Stream.groupedWithin(10_000, CHANGE_BATCH_WINDOW),
      Stream.runForEach((batch) => run(changedPass(new Set(batch)))),
    );

    yield* forkParked(Effect.repeat(run(fullPass), Schedule.spaced(FULL_PASS_INTERVAL)));
    yield* forkParked(changes);
  }),
);

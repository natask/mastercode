import * as NodeOS from "node:os";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  INBOX_FOLDER_NAME,
  type InboxCaptureInput,
  type InboxCaptureResult,
  ProjectId,
  type Workstream,
  type WorkstreamCreateInput,
  WorkstreamError,
  WorkstreamFile,
  type WorkstreamLinkThreadInput,
  type WorkstreamRepository,
  type WorkstreamTask,
  type WorkstreamTaskCreateInput,
  WorkstreamTaskStatus,
  type WorkstreamTaskStatusInput,
  type WorkstreamsSnapshot,
  WORKSTREAM_FILE_NAME,
  WORKSTREAM_TASK_FILE_NAME,
  WORKSTREAM_TASKS_FOLDER,
  parseWorkstreamTaskTag,
  workstreamSlugFromName,
  workstreamTaskSlugFromTitle,
  workstreamTaskTag,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ServerSettings from "../serverSettings.ts";

const MAX_NAME_ATTEMPTS = 100;

/** `MASTER_HOME` moves the folder, so dev servers and tests never touch the real one. */
const resolveMasterHome = (path: Path.Path): string => {
  const configured = process.env.MASTER_HOME?.trim();
  return configured ? path.resolve(configured) : path.join(NodeOS.homedir(), "Master");
};

const WORKSTREAM_AGENTS_MD = (name: string) =>
  [
    `# ${name}`,
    "",
    "This folder is a Master workstream. `workspace.json` lists its repositories.",
    "",
    "Tasks live in `tasks/<slug>/`. Each has a `task.md` with its title and status.",
    "When a thread works on a task, keep its artifacts in that task folder:",
    "",
    "- `research.md`: what you learned about the code and the problem.",
    "- `plan.md`: the steps you will take, agreed before you build.",
    "- `notes.md`: anything else worth keeping for the next session.",
    "",
  ].join("\n");

const INBOX_AGENTS_MD = [
  "# Inbox",
  "",
  "Every thread here is one captured item. For each one:",
  "",
  "1. If it is quick, do it and say what you did.",
  "2. If it needs real work, use `delegate_task` to start a subagent for it, and say so.",
  "3. If it is not actionable, say where it belongs: someday, reference, or nowhere.",
  "",
  "Keep replies short.",
  "",
].join("\n");

const CLAUDE_MD = "@AGENTS.md\n";

const parseFrontMatter = (text: string): Record<string, string> => {
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  if (match === null) return {};
  const fields: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    fields[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return fields;
};

const taskFileText = (title: string, status: WorkstreamTaskStatus, body = "") =>
  `---\ntitle: ${title.replaceAll("\n", " ")}\nstatus: ${status}\n---\n${body}`;

const isTaskStatus = Schema.is(WorkstreamTaskStatus);
const WorkstreamFileJson = Schema.fromJsonString(WorkstreamFile);
const decodeWorkstreamFile = Schema.decodeUnknownOption(WorkstreamFileJson);
const encodeWorkstreamFile = Schema.encodeOption(WorkstreamFileJson);

export class Workstreams extends Context.Service<
  Workstreams,
  {
    readonly list: Effect.Effect<WorkstreamsSnapshot, WorkstreamError>;
    readonly create: (input: WorkstreamCreateInput) => Effect.Effect<Workstream, WorkstreamError>;
    readonly createTask: (
      input: WorkstreamTaskCreateInput,
    ) => Effect.Effect<WorkstreamTask, WorkstreamError>;
    readonly setTaskStatus: (
      input: WorkstreamTaskStatusInput,
    ) => Effect.Effect<WorkstreamTask, WorkstreamError>;
    /** Replaces the thread's task link. A thread belongs to at most one task. */
    readonly linkThread: (input: WorkstreamLinkThreadInput) => Effect.Effect<void, WorkstreamError>;
    /** Starts one Inbox thread for the captured text. */
    readonly capture: (
      input: InboxCaptureInput,
    ) => Effect.Effect<InboxCaptureResult, WorkstreamError>;
  }
>()("t3/workstream/Workstreams") {}

const fail =
  (detail: string) =>
  (cause: unknown): WorkstreamError =>
    new WorkstreamError({
      detail: cause instanceof Error && cause.message ? `${detail} ${cause.message}` : detail,
    });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadWorkspace = yield* ThreadWorkspaceService.ThreadWorkspaceService;
  const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;

  const home = resolveMasterHome(path);
  const inboxRoot = path.join(home, INBOX_FOLDER_NAME);
  const newId = random.uuidV4().pipe(Effect.mapError(fail("Could not make an id.")));

  const exists = (target: string) =>
    fileSystem.exists(target).pipe(Effect.orElseSucceed(() => false));
  const projectIdAt = (root: string) =>
    projects.getByWorkspaceRoot(root).pipe(
      Effect.map((project) => (Option.isSome(project) ? project.value.id : null)),
      Effect.orElseSucceed(() => null),
    );

  const readTask = Effect.fn("Workstreams.readTask")(function* (taskPath: string, slug: string) {
    const text = yield* fileSystem
      .readFileString(path.join(taskPath, WORKSTREAM_TASK_FILE_NAME))
      .pipe(Effect.orElseSucceed(() => ""));
    const fields = parseFrontMatter(text);
    const entries = yield* fileSystem.readDirectory(taskPath).pipe(Effect.orElseSucceed(() => []));
    const status = fields.status;
    return {
      slug,
      title: fields.title || slug,
      status: status !== undefined && isTaskStatus(status) ? status : "next",
      path: taskPath,
      artifacts: entries
        .filter((entry) => entry !== WORKSTREAM_TASK_FILE_NAME && !entry.startsWith("."))
        .toSorted(),
    } satisfies WorkstreamTask;
  });

  const readWorkstream = Effect.fn("Workstreams.readWorkstream")(function* (slug: string) {
    const root = path.join(home, slug);
    const text = yield* fileSystem
      .readFileString(path.join(root, WORKSTREAM_FILE_NAME))
      .pipe(Effect.option);
    if (Option.isNone(text)) return null;
    const file = decodeWorkstreamFile(text.value);
    if (Option.isNone(file)) return null;
    const repositories: WorkstreamRepository[] = (file.value.repositories ?? []).map(
      (repository) => ({ name: repository.name, path: path.resolve(root, repository.path) }),
    );
    const tasksRoot = path.join(root, WORKSTREAM_TASKS_FOLDER);
    const taskSlugs = yield* fileSystem
      .readDirectory(tasksRoot)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    const tasks: WorkstreamTask[] = [];
    for (const taskSlug of taskSlugs.toSorted()) {
      if (taskSlug.startsWith(".")) continue;
      const taskPath = path.join(tasksRoot, taskSlug);
      const info = yield* fileSystem.stat(taskPath).pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "Directory") continue;
      tasks.push(yield* readTask(taskPath, taskSlug));
    }
    return {
      slug,
      name: file.value.name,
      root,
      projectId: yield* projectIdAt(root),
      repositories,
      tasks,
    } satisfies Workstream;
  });

  const requireWorkstream = (slug: string) =>
    readWorkstream(slug).pipe(
      Effect.filterOrFail(
        (workstream) => workstream !== null,
        () => new WorkstreamError({ detail: `There is no workstream "${slug}".` }),
      ),
    );

  const list: Workstreams["Service"]["list"] = Effect.gen(function* () {
    const entries = yield* fileSystem
      .readDirectory(home)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    const workstreams: Workstream[] = [];
    for (const entry of entries.toSorted()) {
      if (entry.startsWith(".") || entry === INBOX_FOLDER_NAME) continue;
      const workstream = yield* readWorkstream(entry);
      if (workstream !== null) workstreams.push(workstream);
    }
    return { home, inboxProjectId: yield* projectIdAt(inboxRoot), workstreams };
  }).pipe(Effect.withSpan("Workstreams.list"));

  // Non-recursive mkdir claims a name atomically.
  const claimFolder = Effect.fn("Workstreams.claimFolder")(function* (
    parent: string,
    base: string,
  ) {
    yield* fileSystem
      .makeDirectory(parent, { recursive: true })
      .pipe(Effect.mapError(fail(`Could not create ${parent}.`)));
    for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt++) {
      const name = attempt === 1 ? base : `${base.slice(0, 20)}-${attempt}`;
      const claimed = yield* fileSystem.makeDirectory(path.join(parent, name)).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.mapError(fail(`Could not create a folder in ${parent}.`)),
      );
      if (claimed) return name;
    }
    return yield* new WorkstreamError({ detail: `Every folder name for "${base}" is taken.` });
  });

  const writeFile = (target: string, text: string) =>
    fileSystem
      .writeFileString(target, text)
      .pipe(Effect.mapError(fail(`Could not write ${target}.`)));

  const create: Workstreams["Service"]["create"] = Effect.fn("Workstreams.create")(
    function* (input) {
      const slug = yield* claimFolder(home, workstreamSlugFromName(input.name));
      const root = path.join(home, slug);
      const repositories = (input.repositories ?? []).map((repository) => ({
        name: path.basename(repository.path),
        path: path.resolve(repository.path),
      }));
      const file: WorkstreamFile = { name: input.name, repositories };
      const encoded = encodeWorkstreamFile(file);
      if (Option.isNone(encoded)) {
        return yield* new WorkstreamError({ detail: "Could not write workspace.json." });
      }
      yield* writeFile(path.join(root, WORKSTREAM_FILE_NAME), `${encoded.value}\n`);
      yield* fileSystem
        .makeDirectory(path.join(root, WORKSTREAM_TASKS_FOLDER), { recursive: true })
        .pipe(Effect.mapError(fail("Could not create the tasks folder.")));
      yield* writeFile(path.join(root, "AGENTS.md"), WORKSTREAM_AGENTS_MD(input.name));
      yield* writeFile(path.join(root, "CLAUDE.md"), CLAUDE_MD);
      const id = yield* newId;
      yield* projects
        .create({
          commandId: CommandId.make(`workstream:${id}`),
          projectId: ProjectId.make(id),
          title: input.name,
          workspaceRoot: root,
          ...(repositories.length === 0 ? {} : { trackedFolders: repositories }),
        })
        .pipe(Effect.mapError(fail("Could not add the workstream as a project.")));
      return yield* requireWorkstream(slug);
    },
  );

  const createTask: Workstreams["Service"]["createTask"] = Effect.fn("Workstreams.createTask")(
    function* (input) {
      const workstream = yield* requireWorkstream(input.workstream);
      const tasksRoot = path.join(workstream.root, WORKSTREAM_TASKS_FOLDER);
      const slug = yield* claimFolder(tasksRoot, workstreamTaskSlugFromTitle(input.title));
      const taskPath = path.join(tasksRoot, slug);
      yield* writeFile(
        path.join(taskPath, WORKSTREAM_TASK_FILE_NAME),
        taskFileText(input.title, "next"),
      );
      return yield* readTask(taskPath, slug);
    },
  );

  const taskPathOf = (workstream: Workstream, task: string) => {
    const found = workstream.tasks.find((candidate) => candidate.slug === task);
    return found === undefined
      ? Effect.fail(
          new WorkstreamError({ detail: `There is no task "${task}" in ${workstream.name}.` }),
        )
      : Effect.succeed(found);
  };

  const setTaskStatus: Workstreams["Service"]["setTaskStatus"] = Effect.fn(
    "Workstreams.setTaskStatus",
  )(function* (input) {
    const workstream = yield* requireWorkstream(input.workstream);
    const task = yield* taskPathOf(workstream, input.task);
    const file = path.join(task.path, WORKSTREAM_TASK_FILE_NAME);
    const text = yield* fileSystem.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    const body = text.replace(/^---\n[\s\S]*?\n---\n?/, "");
    yield* writeFile(file, taskFileText(task.title, input.status, body));
    return yield* readTask(task.path, task.slug);
  });

  const setTag = (threadId: WorkstreamLinkThreadInput["threadId"], tag: string, tagged: boolean) =>
    newId.pipe(
      Effect.flatMap((id) =>
        threads.dispatch({
          type: "thread.tag.set",
          commandId: CommandId.make(`workstream-link:${id}`),
          threadId,
          tag,
          tagged,
        }),
      ),
      Effect.mapError(fail("Could not update the thread's task.")),
    );

  const linkThread: Workstreams["Service"]["linkThread"] = Effect.fn("Workstreams.linkThread")(
    function* (input) {
      const thread = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(fail("Could not read the thread.")));
      if (thread === null) return yield* new WorkstreamError({ detail: "Thread not found." });
      const workstream = yield* requireWorkstream(input.workstream);
      if (input.task !== null) yield* taskPathOf(workstream, input.task);
      const nextTag = input.task === null ? null : workstreamTaskTag(workstream.slug, input.task);
      for (const tag of thread.tags ?? []) {
        if (tag !== nextTag && parseWorkstreamTaskTag(tag) !== null) {
          yield* setTag(thread.id, tag, false);
        }
      }
      if (nextTag !== null && !(thread.tags ?? []).includes(nextTag)) {
        yield* setTag(thread.id, nextTag, true);
      }
      if (input.moveIntoWorkstream !== true || workstream.projectId === null) return;
      if (thread.projectId === workstream.projectId) return;
      // Only homeless chats move: a thread in a real project keeps its checkout.
      const inboxProjectId = yield* projectIdAt(inboxRoot);
      const homeless =
        thread.projectId === inboxProjectId ||
        (yield* managedFolders.isScratchProject(thread.projectId));
      if (!homeless) return;
      yield* threadWorkspace
        .moveWorkspace({
          threadId: thread.id,
          target: { type: "project", projectId: workstream.projectId },
        })
        .pipe(Effect.mapError((cause) => new WorkstreamError({ detail: cause.reason })));
    },
  );

  const ensureInbox = Effect.fn("Workstreams.ensureInbox")(function* () {
    yield* fileSystem
      .makeDirectory(inboxRoot, { recursive: true })
      .pipe(Effect.mapError(fail("Could not create the Inbox folder.")));
    const agentsFile = path.join(inboxRoot, "AGENTS.md");
    if (!(yield* exists(agentsFile))) {
      yield* writeFile(agentsFile, INBOX_AGENTS_MD);
      yield* writeFile(path.join(inboxRoot, "CLAUDE.md"), CLAUDE_MD);
    }
    const id = yield* newId;
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`inbox-project:${id}`),
        projectId: ProjectId.make(id),
        title: "Inbox",
        workspaceRoot: inboxRoot,
      })
      .pipe(
        Effect.map(({ project }) => project),
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({ id: conflict.conflictingProjectId, defaultModelSelection: null }),
        }),
        Effect.mapError(fail("Could not create the Inbox project.")),
      );
    return bootstrapped;
  });

  const capture: Workstreams["Service"]["capture"] = Effect.fn("Workstreams.capture")(
    function* (input) {
      const project = yield* ensureInbox();
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(fail("Could not read settings.")),
      );
      const resolved = resolveProjectSettings(settings, project.id, project).settings;
      const modelSelection = input.modelSelection ?? resolved.defaultModelSelection;
      if (modelSelection === null || modelSelection === undefined) {
        return yield* new WorkstreamError({
          detail: "Choose a default model in Settings before capturing to the Inbox.",
        });
      }
      const id = yield* newId;
      const firstLine = input.text.split("\n")[0]!.slice(0, 80);
      const launched = yield* threadLaunch
        .launch({
          commandId: CommandId.make(`inbox-capture:${id}`),
          ...(input.threadId ? { threadId: input.threadId } : {}),
          projectId: project.id,
          title: firstLine,
          generateTitle: true,
          modelSelection,
          runtimeMode: resolved.defaultRuntimeMode,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          workspaceStrategy: { type: "root" },
          initialMessage: {
            text: input.text,
            attachments: input.attachments ?? [],
            ...(input.messageId ? { messageId: input.messageId } : {}),
          },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(Effect.mapError(fail("Could not start the Inbox thread.")));
      return { projectId: project.id, threadId: launched.threadId };
    },
  );

  return Workstreams.of({
    list,
    create,
    createTask,
    setTaskStatus,
    linkThread,
    capture,
  });
});

export const layer = Layer.effect(Workstreams, make);

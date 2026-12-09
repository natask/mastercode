// @effect-diagnostics processEnvInEffect:off -- MASTER_HOME points the service at a temp folder.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Workstreams from "./Workstreams.ts";

const layer = Workstreams.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ProjectService.ProjectService)({
        getByWorkspaceRoot: () => Effect.succeedNone,
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({}),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(ThreadWorkspaceService.ThreadWorkspaceService)({}),
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/unused" }),
      Layer.mock(ServerSettings.ServerSettingsService)({}),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("reads workstreams and their tasks from the Master home folder", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "master-home-" });
    process.env.MASTER_HOME = home;
    const root = path.join(home, "site");
    yield* fileSystem.makeDirectory(path.join(root, "tasks", "fix-login"), { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(root, "workspace.json"),
      JSON.stringify({ name: "Site", repositories: [{ name: "web", path: "web" }] }),
    );
    yield* fileSystem.writeFileString(
      path.join(root, "tasks", "fix-login", "task.md"),
      "---\ntitle: Fix login\nstatus: waiting\n---\nNotes\n",
    );
    yield* fileSystem.writeFileString(path.join(root, "tasks", "fix-login", "plan.md"), "# Plan");
    // A folder without workspace.json is not a workstream.
    yield* fileSystem.makeDirectory(path.join(home, "loose"));

    yield* Effect.gen(function* () {
      const workstreams = yield* Workstreams.Workstreams;
      const snapshot = yield* workstreams.list;
      assert.deepStrictEqual(
        snapshot.workstreams.map((entry) => ({
          slug: entry.slug,
          repositories: entry.repositories,
          tasks: entry.tasks.map(({ slug, title, status, artifacts }) => ({
            slug,
            title,
            status,
            artifacts,
          })),
        })),
        [
          {
            slug: "site",
            repositories: [{ name: "web", path: path.join(root, "web") }],
            tasks: [
              { slug: "fix-login", title: "Fix login", status: "waiting", artifacts: ["plan.md"] },
            ],
          },
        ],
      );

      const created = yield* workstreams.createTask({ workstream: "site", title: "Fix login" });
      assert.strictEqual(created.slug, "fix-login-2");
      const done = yield* workstreams.setTaskStatus({
        workstream: "site",
        task: "fix-login",
        status: "done",
      });
      assert.strictEqual(done.status, "done");
      assert.strictEqual(
        yield* fileSystem.readFileString(path.join(root, "tasks", "fix-login", "task.md")),
        "---\ntitle: Fix login\nstatus: done\n---\nNotes\n",
      );
    }).pipe(Effect.provide(layer));
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.ensuring(Effect.sync(() => delete process.env.MASTER_HOME)),
  ),
);

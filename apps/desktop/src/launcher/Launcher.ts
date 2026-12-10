import type {
  DesktopLauncherAction,
  DesktopLauncherApp,
  DesktopLauncherResult,
  DesktopLauncherWindows,
} from "@t3tools/contracts";
import { DesktopLauncherAppSchema, DesktopLauncherWindowsSchema } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

const LAUNCHER_MENU_ACTION = "open-launcher";
// Takes over the Spotlight and Raycast key; Master is the only launcher.
const LAUNCHER_ACCELERATOR = "Command+Space";
const ACCESSIBILITY_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

const decodeApps = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(DesktopLauncherAppSchema)),
);
const decodeWindows = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DesktopLauncherWindowsSchema),
);
const decodePid = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Int));

type HelperRun = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

export class Launcher extends Context.Service<
  Launcher,
  {
    readonly listApps: Effect.Effect<readonly DesktopLauncherApp[]>;
    readonly listWindows: Effect.Effect<DesktopLauncherWindows | null>;
    readonly appIcon: (path: string) => Effect.Effect<string | null>;
    readonly run: (action: DesktopLauncherAction) => Effect.Effect<DesktopLauncherResult>;
    readonly dismiss: Effect.Effect<void>;
    readonly openAccessibilitySettings: Effect.Effect<void>;
  }
>()("@t3tools/desktop/launcher/Launcher") {}

const unavailable: DesktopLauncherResult = { ok: false, code: "unavailable" };
const failed: DesktopLauncherResult = { ok: false, code: "failed" };

export const layer = Layer.effect(
  Launcher,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const hostEnvironment = yield* HostProcess.Environment;
    const desktopWindow = yield* DesktopWindow.DesktopWindow;

    let helper: string | undefined;
    if (environment.platform === "darwin") {
      const candidate = environment.isPackaged
        ? environment.path.join(environment.resourcesPath, "master-windows", "t3-master-windows")
        : environment.path.join(
            environment.rootDir,
            "native",
            "master-windows",
            "build",
            environment.processArch,
            "t3-master-windows",
          );
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
        helper = candidate;
    }

    const runHelper = (args: readonly string[]) =>
      Effect.scoped(
        Effect.gen(function* () {
          if (helper === undefined) return undefined;
          const handle = yield* spawner.spawn(
            ChildProcess.make(helper, args, { stdin: "ignore", env: hostEnvironment }),
          );
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
              handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
              handle.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          return { exitCode: Number(exitCode), stdout, stderr } satisfies HelperRun;
        }),
      ).pipe(
        // Leaving the scope kills a helper that outlives its timeout.
        Effect.timeoutOrElse({
          duration: Duration.seconds(20),
          orElse: () => Effect.undefined,
        }),
        Effect.catch((cause) =>
          Effect.logWarning("Window helper did not run", { cause }).pipe(Effect.as(undefined)),
        ),
      );

    // The app the user was in when the launcher hotkey brought Master forward.
    let previousPid: number | undefined;

    const toResult = (run: HelperRun | undefined): Effect.Effect<DesktopLauncherResult> => {
      if (run === undefined) return Effect.succeed(unavailable);
      if (run.exitCode === 0) return Effect.succeed({ ok: true });
      if (run.exitCode === 3) return Effect.succeed({ ok: false, code: "permission-needed" });
      return Effect.logWarning("Window helper failed", run).pipe(Effect.as(failed));
    };

    const targetPid = (target: "previous" | "self") =>
      String(target === "previous" ? (previousPid ?? process.pid) : process.pid);

    const runAction = Effect.fn("Launcher.runAction")(function* (action: DesktopLauncherAction) {
      switch (action.kind) {
        case "open":
          return yield* toResult(yield* runHelper(["open", action.bundleId, action.mode]));
        case "tile":
          return yield* toResult(
            yield* runHelper(["tile", targetPid(action.target), action.layout]),
          );
        case "tile-app":
          return yield* toResult(yield* runHelper(["tile-app", targetPid(action.target)]));
        case "focus-window":
          return yield* toResult(
            yield* runHelper(["focus-window", String(action.pid), String(action.windowId)]),
          );
        case "split":
          return yield* toResult(
            yield* runHelper(["split", targetPid(action.target), action.bundleId]),
          );
      }
    });

    // The palette hid Master before running; bring it back so the error toast is seen.
    const run = (action: DesktopLauncherAction) =>
      runAction(action).pipe(
        Effect.tap((result) =>
          result.ok ? Effect.void : desktopWindow.revealOrCreateMain.pipe(Effect.ignore),
        ),
      );

    const openLauncher = Effect.gen(function* () {
      const front = yield* runHelper(["frontmost"]);
      const pid =
        front?.exitCode === 0
          ? yield* decodePid(front.stdout).pipe(Effect.orElseSucceed(() => undefined))
          : undefined;
      previousPid = pid === process.pid || pid === 0 ? undefined : pid;
      yield* desktopWindow.dispatchMenuAction(LAUNCHER_MENU_ACTION, { reveal: true });
    }).pipe(Effect.catch((cause) => Effect.logWarning("Launcher did not open", { cause })));

    if (helper !== undefined) {
      const context = yield* Effect.context<never>();
      const runFork = Effect.runForkWith(context);
      yield* Effect.forkScoped(
        Effect.promise(() => Electron.app.whenReady()).pipe(
          Effect.andThen(
            Effect.acquireRelease(
              Effect.sync(() =>
                Electron.globalShortcut.register(LAUNCHER_ACCELERATOR, () => {
                  runFork(openLauncher);
                }),
              ),
              (registered) =>
                Effect.sync(() => {
                  if (registered) Electron.globalShortcut.unregister(LAUNCHER_ACCELERATOR);
                }),
            ),
          ),
          Effect.tap((registered) =>
            registered
              ? Effect.void
              : Effect.logWarning("Launcher shortcut is taken by another app", {
                  accelerator: LAUNCHER_ACCELERATOR,
                }),
          ),
          Effect.andThen(Effect.never),
        ),
      );
    }

    return Launcher.of({
      listApps: runHelper(["apps"]).pipe(
        Effect.flatMap((output) =>
          output?.exitCode === 0 ? decodeApps(output.stdout) : Effect.succeed([]),
        ),
        Effect.orElseSucceed(() => []),
      ),
      listWindows: runHelper(["windows"]).pipe(
        Effect.flatMap((output) =>
          output?.exitCode === 0 ? decodeWindows(output.stdout) : Effect.succeed(null),
        ),
        Effect.orElseSucceed(() => null),
      ),
      appIcon: Effect.fn("Launcher.appIcon")((path: string) =>
        Effect.promise(() =>
          Electron.app.getFileIcon(path, { size: "normal" }).then(
            (icon) => (icon.isEmpty() ? null : icon.toDataURL()),
            () => null,
          ),
        ),
      ),
      run,
      // Only after the hotkey brought Master over another app; hiding returns focus to it.
      dismiss: Effect.sync(() => {
        if (previousPid !== undefined) Electron.app.hide();
      }),
      openAccessibilitySettings: Effect.promise(() =>
        Electron.shell.openExternal(ACCESSIBILITY_SETTINGS_URL),
      ).pipe(Effect.ignore),
    });
  }),
);

import type {
  DesktopGlobalDictationEvent,
  DesktopGlobalDictationSnapShot,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Electron from "electron";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The key helper is a long-lived line-protocol child, like the snapshot poller.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Existence check for the helper binary at startup.
import * as NodeFS from "node:fs";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { GLOBAL_DICTATION_EVENT_CHANNEL } from "../ipc/channels.ts";
import { activeWindow, type ActiveWindow } from "../snapShot/ActiveWindow.ts";
import { captureMacWindowSnapshot } from "../snapShot/MacSnapShot.ts";

/** Restoring the clipboard sooner can race the target app's paste. */
const CLIPBOARD_RESTORE_DELAY_MS = 600;
const SNAP_SHOT_MAX_SIZE = { width: 2_560, height: 1_600 };

export class GlobalDictation extends Context.Service<
  GlobalDictation,
  {
    /** Pastes a finished transcript into whichever app had focus, then restores the clipboard. */
    readonly deliver: (input: {
      readonly text: string;
      readonly submit: boolean;
    }) => Effect.Effect<void>;
    /** Captures the window that had focus when the current recording started. */
    readonly snapShot: Effect.Effect<typeof DesktopGlobalDictationSnapShot.Type>;
  }
>()("@t3tools/desktop/dictation/GlobalDictation") {}

const HELPER_EVENTS: Record<string, DesktopGlobalDictationEvent> = {
  "hold-start": { type: "start", mode: "hold" },
  "sticky-start": { type: "start", mode: "sticky" },
  "hold-stop": { type: "stop", submit: false },
  "sticky-stop": { type: "stop", submit: false },
  submit: { type: "stop", submit: true },
  cancel: { type: "cancel" },
  "permission-needed": { type: "unavailable", reason: "permission" },
};

export const layer = Layer.effect(
  GlobalDictation,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    const helperPath = environment.isPackaged
      ? environment.path.join(environment.resourcesPath, "master-keys", "master-keys")
      : environment.path.join(
          environment.rootDir,
          "native",
          "master-keys",
          "build",
          environment.processArch,
          "master-keys",
        );
    let helper: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
    // Looked up as recording starts, before anything can move focus to Master.
    let startWindow: Promise<ActiveWindow | undefined> = Promise.resolve(undefined);

    const send = (event: DesktopGlobalDictationEvent) =>
      runFork(
        Effect.gen(function* () {
          const main = yield* electronWindow.main;
          if (Option.isNone(main) || main.value.isDestroyed()) return;
          main.value.webContents.send(GLOBAL_DICTATION_EVENT_CHANNEL, event);
        }),
      );

    if (environment.platform === "darwin" && NodeFS.existsSync(helperPath)) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const child = NodeChildProcess.spawn(helperPath, [], { stdio: ["pipe", "pipe", "pipe"] });
          let buffered = "";
          child.stdout.on("data", (chunk: Buffer) => {
            buffered += chunk.toString();
            const lines = buffered.split("\n");
            buffered = lines.pop() ?? "";
            for (const line of lines) {
              const event = HELPER_EVENTS[line.trim()];
              if (event?.type === "start")
                startWindow = activeWindow(environment.platform).catch(() => undefined);
              if (event) send(event);
            }
          });
          child.on("error", () => undefined);
          child.stdin.on("error", () => undefined);
          helper = child;
          return child;
        }),
        (child) =>
          Effect.sync(() => {
            helper = undefined;
            child.kill();
          }),
      );
    }

    const deliver = Effect.fn("GlobalDictation.deliver")(function* (input: {
      readonly text: string;
      readonly submit: boolean;
    }) {
      const text = input.text.trim();
      const child = helper;
      if (!text || !child) return;
      const previous = yield* Effect.promise(() => Electron.clipboard.readText());
      yield* Effect.promise(() => Electron.clipboard.writeText(text));
      yield* Effect.sync(() => child.stdin.write(input.submit ? "paste-enter\n" : "paste\n"));
      yield* Effect.sleep(CLIPBOARD_RESTORE_DELAY_MS);
      if ((yield* Effect.promise(() => Electron.clipboard.readText())) === text)
        yield* Effect.promise(() => Electron.clipboard.writeText(previous));
    });

    const snapShot = Effect.gen(function* () {
      const active = yield* Effect.promise(() => startWindow);
      if (!active || environment.platform !== "darwin") return null;
      const outputPath = environment.path.join(environment.stateDir, "dictation-snap-shot.png");
      // Without Screen Recording access the capture fails; the command still goes through.
      const captured = yield* Effect.promise(() =>
        captureMacWindowSnapshot(active, outputPath, SNAP_SHOT_MAX_SIZE).then(
          (value) => Option.some(value),
          () => Option.none(),
        ),
      );
      yield* Effect.sync(() => NodeFS.rmSync(outputPath, { force: true }));
      if (Option.isNone(captured)) return null;
      const { png, source } = captured.value;
      const capturedAt = DateTime.formatIso(yield* DateTime.now);
      return {
        capturedAt,
        appName: active.owner.name.trim(),
        windowTitle: source.name.trim(),
        sizeBytes: png.byteLength,
        dataUrl: `data:image/png;base64,${png.toString("base64")}`,
      };
    }).pipe(Effect.withSpan("GlobalDictation.snapShot"));

    return GlobalDictation.of({ deliver, snapShot });
  }),
);

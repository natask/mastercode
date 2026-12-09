import {
  DesktopLauncherActionSchema,
  DesktopLauncherAppSchema,
  DesktopLauncherResultSchema,
  DesktopLauncherWindowsSchema,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Launcher from "../../launcher/Launcher.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const launcherListApps = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_LIST_APPS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(DesktopLauncherAppSchema),
  handler: Effect.fn("desktop.ipc.launcher.listApps")(function* () {
    return yield* (yield* Launcher.Launcher).listApps;
  }),
});

export const launcherListWindows = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_LIST_WINDOWS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(DesktopLauncherWindowsSchema),
  handler: Effect.fn("desktop.ipc.launcher.listWindows")(function* () {
    return yield* (yield* Launcher.Launcher).listWindows;
  }),
});

export const launcherAppIcon = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_APP_ICON_CHANNEL,
  // Only app bundles; the renderer must not read icons of arbitrary files.
  payload: Schema.String.check(Schema.isMaxLength(1024), Schema.isEndingWith(".app")),
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.launcher.appIcon")(function* (path) {
    return yield* (yield* Launcher.Launcher).appIcon(path);
  }),
});

export const launcherRun = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_RUN_CHANNEL,
  payload: DesktopLauncherActionSchema,
  result: DesktopLauncherResultSchema,
  handler: Effect.fn("desktop.ipc.launcher.run")(function* (action) {
    return yield* (yield* Launcher.Launcher).run(action);
  }),
});

export const launcherDismiss = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_DISMISS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.launcher.dismiss")(function* () {
    yield* (yield* Launcher.Launcher).dismiss;
  }),
});

export const launcherOpenAccessibilitySettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LAUNCHER_ACCESSIBILITY_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.launcher.openAccessibilitySettings")(function* () {
    yield* (yield* Launcher.Launcher).openAccessibilitySettings;
  }),
});

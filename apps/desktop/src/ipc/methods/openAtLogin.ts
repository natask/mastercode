import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

// Electron manages login items only on macOS and Windows.
const supportsLoginItems = (platform: NodeJS.Platform) =>
  platform === "darwin" || platform === "win32";

const readOpenAtLogin = Effect.fn("desktop.ipc.openAtLogin.read")(function* () {
  const platform = yield* HostProcess.Platform;
  if (!supportsLoginItems(platform)) return null;
  return yield* Effect.sync(() => Electron.app.getLoginItemSettings().openAtLogin);
});

export const getOpenAtLogin = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_OPEN_AT_LOGIN_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.Boolean),
  handler: () => readOpenAtLogin(),
});

export const setOpenAtLogin = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_OPEN_AT_LOGIN_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.NullOr(Schema.Boolean),
  handler: Effect.fn("desktop.ipc.openAtLogin.set")(function* (openAtLogin) {
    const platform = yield* HostProcess.Platform;
    if (!supportsLoginItems(platform)) return null;
    yield* Effect.sync(() => Electron.app.setLoginItemSettings({ openAtLogin }));
    return yield* readOpenAtLogin();
  }),
});

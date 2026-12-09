import { DesktopGlobalDictationDelivery, DesktopGlobalDictationSnapShot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as GlobalDictation from "../../dictation/GlobalDictation.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const globalDictationDeliver = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GLOBAL_DICTATION_DELIVER_CHANNEL,
  payload: DesktopGlobalDictationDelivery,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.globalDictation.deliver")(function* (input, event) {
    const main = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (event === undefined || Option.isNone(main) || main.value.webContents.id !== event.sender.id)
      return;
    yield* (yield* GlobalDictation.GlobalDictation).deliver(input);
  }),
});

export const globalDictationSnapShot = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GLOBAL_DICTATION_SNAP_SHOT_CHANNEL,
  payload: Schema.Void,
  result: DesktopGlobalDictationSnapShot,
  handler: Effect.fn("desktop.ipc.globalDictation.snapShot")(function* (_input, event) {
    const main = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (event === undefined || Option.isNone(main) || main.value.webContents.id !== event.sender.id)
      return null;
    return yield* (yield* GlobalDictation.GlobalDictation).snapShot;
  }),
});

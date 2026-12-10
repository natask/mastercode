import { TRY_WINDOW_SETTINGS_PARAM } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { getDesktopUrl } from "../../electron/ElectronProtocol.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronTheme from "../../electron/ElectronTheme.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import {
  getInitialWindowBackgroundColor,
  getWindowTitleBarOptions,
  isSameOriginRendererNavigation,
} from "../../window/DesktopWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Dev builds keep their pairing cookies apart from the installed app's own session.
const DEV_WINDOW_PARTITION = "persist:try-window-dev";
const WINDOW_OFFSET = 32;

const TryWindowInput = Schema.Struct({
  settings: Schema.Record(Schema.String, Schema.Boolean),
  devServerUrl: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
});

/** Only a dev server on this machine; anything else would hand the window to another host. */
function parseLoopbackDevServerUrl(raw: string): URL | null {
  const url = URL.parse(raw.trim());
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase()) ? url : null;
}

function buildTryWindowUrl(base: URL, settings: Readonly<Record<string, boolean>>): string {
  const url = new URL(base.href);
  if (Object.keys(settings).length > 0) {
    url.searchParams.set(TRY_WINDOW_SETTINGS_PARAM, JSON.stringify(settings));
  }
  return url.href;
}

/**
 * A second window for trying a change without relaunching. Without a dev URL it loads the
 * installed app with per-window setting overrides; with one it loads that Vite server as a plain
 * web client, so it uses the dev server's own backend and never this app's live state.
 */
export const openTryWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.OPEN_TRY_WINDOW_CHANNEL,
  payload: TryWindowInput,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.window.openTryWindow")(function* (input) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const electronShell = yield* ElectronShell.ElectronShell;
    const shouldUseDarkColors = yield* (yield* ElectronTheme.ElectronTheme).shouldUseDarkColors;

    const devServerUrl =
      input.devServerUrl === undefined ? null : parseLoopbackDevServerUrl(input.devServerUrl);
    if (input.devServerUrl !== undefined && devServerUrl === null) return false;
    const base = devServerUrl ?? new URL(getDesktopUrl(environment.isDevelopment));
    const url = buildTryWindowUrl(base, input.settings);

    const anchor = yield* electronWindow.focusedMainOrFirst;
    const anchorBounds = Option.isSome(anchor) ? anchor.value.getBounds() : null;
    const window = yield* electronWindow.create(
      {
        ...(anchorBounds === null
          ? { width: 1200, height: 800 }
          : {
              x: anchorBounds.x + WINDOW_OFFSET,
              y: anchorBounds.y + WINDOW_OFFSET,
              width: anchorBounds.width,
              height: anchorBounds.height,
            }),
        autoHideMenuBar: true,
        backgroundColor: getInitialWindowBackgroundColor(shouldUseDarkColors),
        title: environment.displayName,
        ...(devServerUrl === null
          ? getWindowTitleBarOptions(shouldUseDarkColors, environment.platform)
          : {}),
        webPreferences: {
          ...(devServerUrl === null
            ? { preload: environment.preloadPath }
            : { partition: DEV_WINDOW_PARTITION }),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          // Previews attach only to the main window, which vets each guest.
          webviewTag: false,
        },
      },
      { auxiliary: true },
    );

    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    const openExternal = (target: string) => {
      if (Option.isSome(ElectronShell.parseWebExternalUrl(target))) {
        void runPromise(electronShell.openExternal(target));
      }
    };
    window.webContents.setWindowOpenHandler(({ url: target }) => {
      openExternal(target);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, target) => {
      if (isSameOriginRendererNavigation({ applicationUrl: url, navigationUrl: target })) return;
      event.preventDefault();
      openExternal(target);
    });
    window.on("page-title-updated", (event, title) => {
      if (title.trim() !== "") return;
      event.preventDefault();
      window.setTitle(environment.displayName);
    });
    void window.loadURL(url).catch(() => undefined);
    return true;
  }),
});

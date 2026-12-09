import { create } from "zustand";

import { openCommandPalette } from "../commandPaletteBus";

/**
 * True while the palette was opened by the desktop launcher hotkey over another app. Closing
 * it then hands focus back to that app, unless the user picked something inside Master.
 */
export const useLauncherSession = create<boolean>(() => false);

export function openLauncher(): void {
  useLauncherSession.setState(true, true);
  openCommandPalette();
}

/** A Master row was picked: keep Master in front when the palette closes. */
export function keepMasterAfterLauncher(): void {
  useLauncherSession.setState(false, true);
}

export function endLauncherSession(): void {
  if (!useLauncherSession.getState()) return;
  useLauncherSession.setState(false, true);
  void window.desktopBridge?.launcher?.dismiss();
}

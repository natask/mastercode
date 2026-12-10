import { TRY_WINDOW_SETTINGS_PARAM } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-react";

type BooleanClientSettingKey = {
  [K in keyof ClientSettings]: ClientSettings[K] extends boolean ? K : never;
}[keyof ClientSettings];

/** Labs settings a try window can flip. Server settings are shared, so only device ones apply. */
export const TRY_WINDOW_FLAGS: ReadonlyArray<{
  readonly key: BooleanClientSettingKey;
  readonly label: string;
}> = [
  { key: "boringSidebarEnabled", label: msg("Boring sidebar") },
  { key: "boringSidebarMultilineRows", label: msg("Two-line folder rows") },
];

const DEFAULT_DEV_SERVER_URL = "http://127.0.0.1:5733";
const DEV_SERVER_URL_STORAGE_KEY = "t3code:try-window-dev-server-url";
// Per window, so a reload keeps the overrides after the router drops the search parameter.
const OVERRIDES_STORAGE_KEY = "t3code:try-window-settings";

function parseOverrides(raw: string | null): Partial<Record<BooleanClientSettingKey, boolean>> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null) return {};
  const overrides: Partial<Record<BooleanClientSettingKey, boolean>> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (
      typeof value === "boolean" &&
      typeof DEFAULT_CLIENT_SETTINGS[key as keyof ClientSettings] === "boolean"
    ) {
      overrides[key as BooleanClientSettingKey] = value;
    }
  }
  return overrides;
}

function readOverrides(): Partial<Record<BooleanClientSettingKey, boolean>> {
  if (typeof window === "undefined") return {};
  try {
    const fromUrl = new URLSearchParams(window.location.search).get(TRY_WINDOW_SETTINGS_PARAM);
    if (fromUrl !== null) window.sessionStorage.setItem(OVERRIDES_STORAGE_KEY, fromUrl);
    return parseOverrides(fromUrl ?? window.sessionStorage.getItem(OVERRIDES_STORAGE_KEY));
  } catch {
    return {};
  }
}

const overrides = readOverrides();

export function tryWindowOverrideKeys(): ReadonlyArray<BooleanClientSettingKey> {
  return Object.keys(overrides) as BooleanClientSettingKey[];
}

export function applyTryWindowOverrides(settings: ClientSettings): ClientSettings {
  return tryWindowOverrideKeys().length === 0 ? settings : { ...settings, ...overrides };
}

/** What to save: overridden keys keep their saved value, so other windows never see the override. */
export function withoutTryWindowOverrides(
  settings: ClientSettings,
  saved: ClientSettings,
): ClientSettings {
  const keys = tryWindowOverrideKeys();
  if (keys.length === 0) return settings;
  const next = { ...settings };
  for (const key of keys) next[key] = saved[key];
  return next;
}

/** A setting changed in this window is the user's choice, so it saves like anywhere else. */
export function releaseTryWindowOverrides(keys: ReadonlyArray<string>): void {
  let released = false;
  for (const key of keys) {
    if (key in overrides) {
      delete overrides[key as BooleanClientSettingKey];
      released = true;
    }
  }
  if (!released) return;
  try {
    window.sessionStorage.setItem(OVERRIDES_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Without session storage a reload brings the override back; nothing is saved either way.
  }
}

export const selectTryWindowFlagValues = (settings: ClientSettings) =>
  TRY_WINDOW_FLAGS.map((flag) => settings[flag.key]);

export function canOpenTryWindow(): boolean {
  return typeof window !== "undefined" && window.desktopBridge?.openTryWindow !== undefined;
}

export async function openTryWindowWithSetting(
  key: BooleanClientSettingKey,
  value: boolean,
): Promise<boolean> {
  return (await window.desktopBridge?.openTryWindow?.({ settings: { [key]: value } })) ?? false;
}

export function readDevServerUrl(): string {
  try {
    return window.localStorage.getItem(DEV_SERVER_URL_STORAGE_KEY) ?? DEFAULT_DEV_SERVER_URL;
  } catch {
    return DEFAULT_DEV_SERVER_URL;
  }
}

export async function openDevBuildWindow(devServerUrl: string): Promise<boolean> {
  const opened =
    (await window.desktopBridge?.openTryWindow?.({ settings: {}, devServerUrl })) ?? false;
  if (opened) {
    try {
      // The origin only: a pairing URL's token works once, and the window keeps its session.
      window.localStorage.setItem(DEV_SERVER_URL_STORAGE_KEY, new URL(devServerUrl.trim()).origin);
    } catch {
      // The next window falls back to the default URL.
    }
  }
  return opened;
}

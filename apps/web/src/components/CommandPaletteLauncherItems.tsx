import type {
  DesktopLauncherAction,
  DesktopLauncherApp,
  DesktopLauncherLayout,
  DesktopLauncherWindows,
} from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react";
import { AppWindowIcon, LayoutGridIcon, PanelsLeftRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { APP_BASE_NAME } from "../branding";
import { useLauncherSession } from "../launcher/launcherSession";
import {
  ITEM_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
} from "./CommandPalette.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

let installedApps: Promise<readonly DesktopLauncherApp[]> | null = null;
const appIcons = new Map<string, string | null>();

function LauncherAppIcon(props: { readonly path: string }) {
  const [icon, setIcon] = useState(() => appIcons.get(props.path));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Icons come from macOS through the desktop bridge, one per row as rows render.
  useEffect(() => {
    if (appIcons.has(props.path)) return;
    let cancelled = false;
    void window.desktopBridge?.launcher?.appIcon(props.path).then((url) => {
      appIcons.set(props.path, url);
      if (!cancelled) setIcon(url);
    });
    return () => {
      cancelled = true;
    };
  }, [props.path]);
  return icon ? (
    <img alt="" className="size-4 shrink-0" src={icon} />
  ) : (
    <AppWindowIcon className={ITEM_ICON_CLASS} />
  );
}

const NO_GROUPS: ReadonlyArray<CommandPaletteGroup> = [];

/**
 * macOS apps and window commands for the palette, read once per palette session.
 * Returns nothing off the desktop app, where there is no launcher bridge.
 */
export function useCommandPaletteLauncherItems(searching: boolean): {
  readonly searchGroups: ReadonlyArray<CommandPaletteGroup>;
  /** Shown before any search when the hotkey opened the palette. */
  readonly openGroups: ReadonlyArray<CommandPaletteGroup>;
} {
  const gt = useGT();
  const launcher = window.desktopBridge?.launcher;
  const [apps, setApps] = useState<readonly DesktopLauncherApp[]>([]);
  const [windows, setWindows] = useState<DesktopLauncherWindows | null>(null);
  const fromHotkey = useLauncherSession();

  // Each palette session mounts this anew, so counts are current whenever the palette opens.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Installed apps and open windows live in macOS; the desktop bridge reads them when the palette opens.
  useEffect(() => {
    if (!launcher) return;
    let cancelled = false;
    const pending =
      installedApps ??
      launcher.listApps().catch(() => {
        installedApps = null;
        return [];
      });
    installedApps = pending;
    void pending.then((list) => {
      if (!cancelled) setApps(list);
    });
    void launcher.listWindows().then((list) => {
      if (!cancelled) setWindows(list);
    });
    return () => {
      cancelled = true;
    };
  }, [launcher]);

  if (!launcher) return { searchGroups: NO_GROUPS, openGroups: NO_GROUPS };

  const target = fromHotkey ? "previous" : "self";
  const run = async (action: DesktopLauncherAction) => {
    const result = await launcher.run(action);
    if (result.ok) return;
    if (result.code === "permission-needed") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`${{ app: APP_BASE_NAME }} needs Accessibility access`,
          description: gt`Allow it in System Settings to open and arrange windows.`,
          actionProps: {
            children: gt`Open System Settings`,
            onClick: () => void launcher.openAccessibilitySettings(),
          },
        }),
      );
      return;
    }
    throw new Error(
      result.code === "unavailable"
        ? gt`This build has no window helper.`
        : gt`macOS could not complete the window action.`,
    );
  };

  const windowCounts = new Map<string, number>();
  for (const app of windows?.apps ?? []) {
    windowCounts.set(app.bundleId, (windowCounts.get(app.bundleId) ?? 0) + app.count);
  }

  const appsById = new Map(apps.map((app) => [app.bundleId, app]));
  const windowRows: CommandPaletteActionItem[] = (windows?.apps ?? []).flatMap((running) => {
    const app = appsById.get(running.bundleId);
    const appName = app?.name ?? running.bundleId;
    return running.windows
      .filter((window) => window.id !== 0)
      .map((window): CommandPaletteActionItem => ({
        kind: "action",
        value: `launcher:window:${running.pid}:${window.id}`,
        searchTerms: [window.title, appName],
        title: window.title || appName,
        description: window.minimized ? gt`${{ app: appName }} · Minimized` : appName,
        icon: app ? (
          <LauncherAppIcon path={app.path} />
        ) : (
          <AppWindowIcon className={ITEM_ICON_CLASS} />
        ),
        run: () => run({ kind: "focus-window", pid: running.pid, windowId: window.id }),
        runLabel: gt({ context: "bring a window to the front, verb" })`Switch`,
      }));
  });
  const openWindowsGroup = (): CommandPaletteGroup => ({
    value: "launcher-open-windows",
    label: gt`Open windows`,
    items: windowRows,
  });

  const appItem = (app: DesktopLauncherApp): CommandPaletteActionItem => {
    const count = windowCounts.get(app.bundleId) ?? 0;
    return {
      kind: "action",
      value: `launcher:app:${app.bundleId}`,
      searchTerms: [app.name],
      title: app.name,
      description: gt({ context: "macOS app" })`Application`,
      icon: <LauncherAppIcon path={app.path} />,
      ...(count > 0
        ? {
            titleTrailingContent: (
              <span
                aria-label={gt`${plural(
                  { count },
                  {
                    one: part`${{ count }} window open`,
                    other: part`${{ count }} windows open`,
                  },
                )}`}
                className="min-w-5 shrink-0 rounded-sm bg-muted px-1 text-center text-xs tabular-nums text-muted-foreground"
              >
                {count}
              </span>
            ),
          }
        : {}),
      run: () => run({ kind: "open", bundleId: app.bundleId, mode: "new-window" }),
      runLabel: gt`New window`,
      modifierRuns: {
        shift: {
          label: gt({ context: "bring an open window to the front, verb" })`Focus`,
          run: () => run({ kind: "open", bundleId: app.bundleId, mode: "focus" }),
        },
        alt: {
          label: gt`New instance`,
          run: () => run({ kind: "open", bundleId: app.bundleId, mode: "new-instance" }),
        },
        mod: {
          label: gt({ context: "put two windows side by side, verb" })`Split`,
          run: () => run({ kind: "split", bundleId: app.bundleId, target }),
        },
      },
    };
  };

  const layouts: ReadonlyArray<readonly [DesktopLauncherLayout, string]> = [
    ["left", gt`Left half`],
    ["right", gt`Right half`],
    ["top", gt`Top half`],
    ["bottom", gt`Bottom half`],
    ["left-third", gt`Left third`],
    ["center-third", gt`Center third`],
    ["right-third", gt`Right third`],
    ["left-two-thirds", gt`Left two thirds`],
    ["right-two-thirds", gt`Right two thirds`],
    ["maximize", gt({ context: "window size, verb" })`Maximize`],
    ["center", gt({ context: "window position, verb" })`Center`],
  ];
  const windowDescription = fromHotkey
    ? gt`Window · the app you came from`
    : gt`Window · ${{ app: APP_BASE_NAME }}`;
  const windowItems: CommandPaletteActionItem[] = [
    ...layouts.map(([layout, title]): CommandPaletteActionItem => ({
      kind: "action",
      value: `launcher:tile:${layout}`,
      searchTerms: [
        title,
        gt({ context: "app window, noun" })`window`,
        gt({ context: "arrange windows, verb" })`tile`,
        gt({ context: "move a window to a screen edge, verb" })`snap`,
      ],
      title,
      description: windowDescription,
      icon: <PanelsLeftRightIcon className={ITEM_ICON_CLASS} />,
      run: () => run({ kind: "tile", layout, target }),
    })),
    {
      kind: "action",
      value: "launcher:tile-app",
      searchTerms: [
        gt`Tile all windows`,
        gt({ context: "window layout, noun" })`grid`,
        gt({ context: "windows, verb" })`arrange`,
      ],
      title: gt`Tile all windows of this app`,
      description: windowDescription,
      icon: <LayoutGridIcon className={ITEM_ICON_CLASS} />,
      run: () => run({ kind: "tile-app", target }),
    },
  ];

  const openApps = apps.filter((app) => (windowCounts.get(app.bundleId) ?? 0) > 0).map(appItem);
  return {
    searchGroups: searching
      ? [
          { ...openWindowsGroup(), value: "launcher-windows-list" },
          {
            value: "launcher-apps",
            label: gt({ context: "macOS applications" })`Apps`,
            items: apps.map(appItem),
          },
          {
            value: "launcher-windows",
            label: gt({ context: "app windows on screen" })`Windows`,
            items: windowItems,
          },
        ]
      : NO_GROUPS,
    openGroups: fromHotkey
      ? [
          openWindowsGroup(),
          { value: "launcher-open-apps", label: gt`Open apps`, items: openApps },
        ].filter((group) => group.items.length > 0)
      : NO_GROUPS,
  };
}

import type { ModelSelection, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";

/** Marks a Claude selection as "Claude (auto)": the server picks the account for each turn. */
export const CLAUDE_ACCOUNT_POOL_OPTION_ID = "t3:accountPool";
const CLAUDE_DRIVER = "claudeAgent";

export function isAccountPoolSelection(selection: ModelSelection | null | undefined): boolean {
  return (
    selection?.options?.some(
      (option) => option.id === CLAUDE_ACCOUNT_POOL_OPTION_ID && option.value === true,
    ) ?? false
  );
}

export function withAccountPool(selection: ModelSelection, pooled: boolean): ModelSelection {
  const options = (selection.options ?? []).filter(
    (option) => option.id !== CLAUDE_ACCOUNT_POOL_OPTION_ID,
  );
  if (pooled) options.push({ id: CLAUDE_ACCOUNT_POOL_OPTION_ID, value: true });
  const { options: _dropped, ...base } = selection;
  return options.length > 0 ? { ...base, options } : base;
}

/** Trait pickers rebuild options from descriptors; this keeps "Claude (auto)" through the edit. */
export function keepAccountPoolOption<O extends { readonly id: string }>(
  previous: ReadonlyArray<O> | null | undefined,
  next: ReadonlyArray<O> | undefined,
): ReadonlyArray<O> | undefined {
  const flag = previous?.find((option) => option.id === CLAUDE_ACCOUNT_POOL_OPTION_ID);
  if (!flag || next?.some((option) => option.id === CLAUDE_ACCOUNT_POOL_OPTION_ID)) return next;
  return [...(next ?? []), flag];
}

export interface AccountPoolMember {
  readonly instanceId: ProviderInstanceId;
  readonly signedIn: boolean;
  /** Epoch ms the account is at its limit until; null when it has room. */
  readonly limitedUntilMs: number | null;
  /** Highest used percent across the windows that apply; lower means more room. */
  readonly usedPercent: number;
  /** Earliest reset among the windows at or over the switch threshold; null when none is. */
  readonly busyUntilMs: number | null;
}

/** Default percent of a 5-hour or 7-day window at which new turns move to another account. */
export const DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT = 90;

/**
 * The accounts a pooled thread on `instanceId` can move between: enabled Claude instances
 * whose chat history is shared, in registry order (the default account first).
 */
export function accountPoolMembers(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ProviderInstanceId,
  model: string,
  nowMs: number,
  marks: ReadonlyMap<string, number> = new Map(),
  switchPercent = DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT,
): ReadonlyArray<AccountPoolMember> {
  const anchor = providers.find((provider) => provider.instanceId === instanceId);
  const groupKey = anchor?.continuation?.groupKey;
  if (anchor === undefined || anchor.driver !== CLAUDE_DRIVER || groupKey === undefined) return [];
  return providers
    .filter(
      (provider) =>
        provider.driver === CLAUDE_DRIVER &&
        provider.enabled &&
        provider.continuation?.groupKey === groupKey,
    )
    .map((provider) => {
      const windows = (provider.usageLimits?.windows ?? []).filter(
        (window) => window.modelIds === undefined || window.modelIds.includes(model),
      );
      let limitedUntilMs: number | null = null;
      let busyUntilMs: number | null = null;
      let usedPercent = 0;
      for (const window of windows) {
        const resetMs = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
        // A window whose reset has passed is empty again, whatever the last reading said.
        if (Number.isFinite(resetMs) && resetMs <= nowMs) continue;
        usedPercent = Math.max(usedPercent, window.usedPercent);
        if (window.usedPercent >= switchPercent && Number.isFinite(resetMs)) {
          busyUntilMs = Math.min(busyUntilMs ?? Infinity, resetMs);
        }
        if (window.usedPercent >= 100 && Number.isFinite(resetMs)) {
          limitedUntilMs = Math.max(limitedUntilMs ?? 0, resetMs);
        }
      }
      const markedUntil = marks.get(provider.instanceId);
      if (markedUntil !== undefined && markedUntil > nowMs) {
        limitedUntilMs = Math.max(limitedUntilMs ?? 0, markedUntil);
        usedPercent = 100;
      }
      return {
        instanceId: provider.instanceId,
        signedIn: provider.auth.status !== "unauthenticated",
        limitedUntilMs,
        usedPercent,
        busyUntilMs,
      };
    });
}

export type AccountPoolPick =
  | { readonly type: "account"; readonly instanceId: ProviderInstanceId }
  | { readonly type: "wait"; readonly untilMs: number }
  | { readonly type: "none" };

export interface AccountPoolPickOptions {
  /** Percent of any window at which the thread moves off an account. */
  readonly switchPercent?: number;
  /** Accounts a thread moved to within the cooldown: they keep it until a hard limit. */
  readonly recentlyChosen?: ReadonlySet<string>;
}

/**
 * Keeps the thread's current account while it is under the switch threshold (Claude's prompt
 * cache stays warm), else the account with the most room, ties going to registry order. With
 * every account over the threshold, the one whose busy window resets soonest. With every
 * signed-in account at its limit, waits for the earliest reset.
 */
export function pickPoolAccount(
  members: ReadonlyArray<AccountPoolMember>,
  currentInstanceId: ProviderInstanceId,
  options: AccountPoolPickOptions = {},
): AccountPoolPick {
  const switchPercent = options.switchPercent ?? DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT;
  const signedIn = members.filter((member) => member.signedIn);
  const usable = signedIn.filter((member) => member.limitedUntilMs === null);
  const current = usable.find((member) => member.instanceId === currentInstanceId);
  // The cooldown stops a thread bouncing between accounts that hover near the threshold.
  if (
    current !== undefined &&
    (current.usedPercent < switchPercent || options.recentlyChosen?.has(current.instanceId))
  ) {
    return { type: "account", instanceId: current.instanceId };
  }
  const roomy = usable.filter((member) => member.usedPercent < switchPercent);
  const best = roomy.reduce<AccountPoolMember | undefined>(
    (best, member) => (best === undefined || member.usedPercent < best.usedPercent ? member : best),
    undefined,
  );
  if (best !== undefined) return { type: "account", instanceId: best.instanceId };
  const soonest = usable.reduce<AccountPoolMember | undefined>((best, member) => {
    if (best === undefined) return member;
    const memberReset = member.busyUntilMs ?? Infinity;
    const bestReset = best.busyUntilMs ?? Infinity;
    if (memberReset !== bestReset) return memberReset < bestReset ? member : best;
    // Equal resets: stay put, else the one with more room.
    if (best.instanceId === currentInstanceId) return best;
    if (member.instanceId === currentInstanceId) return member;
    return member.usedPercent < best.usedPercent ? member : best;
  }, undefined);
  if (soonest !== undefined) return { type: "account", instanceId: soonest.instanceId };
  const resets = signedIn.flatMap((member) =>
    member.limitedUntilMs === null ? [] : [member.limitedUntilMs],
  );
  return resets.length === 0 ? { type: "none" } : { type: "wait", untilMs: Math.min(...resets) };
}

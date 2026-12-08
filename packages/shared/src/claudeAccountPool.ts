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
  /** Epoch ms the account is at its limit until (its latest limited window); null when usable. */
  readonly limitedUntilMs: number | null;
}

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
      let limitedUntilMs: number | null = null;
      for (const window of provider.usageLimits?.windows ?? []) {
        if (window.modelIds !== undefined && !window.modelIds.includes(model)) continue;
        const resetMs = window.resetsAt === undefined ? NaN : Date.parse(window.resetsAt);
        if (window.usedPercent >= 100 && Number.isFinite(resetMs) && resetMs > nowMs) {
          limitedUntilMs = Math.max(limitedUntilMs ?? 0, resetMs);
        }
      }
      const markedUntil = marks.get(provider.instanceId);
      if (markedUntil !== undefined && markedUntil > nowMs) {
        limitedUntilMs = Math.max(limitedUntilMs ?? 0, markedUntil);
      }
      return {
        instanceId: provider.instanceId,
        signedIn: provider.auth.status !== "unauthenticated",
        limitedUntilMs,
      };
    });
}

export type AccountPoolPick =
  | { readonly type: "account"; readonly instanceId: ProviderInstanceId }
  | { readonly type: "wait"; readonly untilMs: number }
  | { readonly type: "none" };

/**
 * Failover, not balancing: the pool's active account keeps every turn until it is at its limit.
 * Then the next usable account in registry order after it takes over. With every signed-in
 * account at its limit, waits for the earliest one to be free.
 */
export function pickPoolAccount(
  members: ReadonlyArray<AccountPoolMember>,
  activeInstanceId: ProviderInstanceId | undefined,
): AccountPoolPick {
  const signedIn = members.filter((member) => member.signedIn);
  const activeIndex = members.findIndex((member) => member.instanceId === activeInstanceId);
  // Rotate so the search starts at the active account, then the ones after it.
  const start = activeIndex === -1 ? 0 : activeIndex;
  const order = [...members.slice(start), ...members.slice(0, start)];
  const next = order.find((member) => member.signedIn && member.limitedUntilMs === null);
  if (next !== undefined) return { type: "account", instanceId: next.instanceId };
  const resets = signedIn.flatMap((member) =>
    member.limitedUntilMs === null ? [] : [member.limitedUntilMs],
  );
  return resets.length === 0 ? { type: "none" } : { type: "wait", untilMs: Math.min(...resets) };
}

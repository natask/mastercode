import { ProviderInstanceId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import { isAccountPoolSelection } from "@t3tools/shared/claudeAccountPool";

import type { ProviderInstanceEntry } from "./providerInstances";

/** The picker's "Claude (auto)" row. Never dispatched: picking it selects an account plus the pool flag. */
export const CLAUDE_AUTO_INSTANCE_ID = ProviderInstanceId.make("t3code_claude_auto");

type PoolProvider = Pick<ServerProvider, "instanceId" | "driver" | "enabled" | "continuation">;

/** Enabled Claude accounts that share chat history, default first; empty unless there are two. */
export function claudePoolMemberIds(
  providers: ReadonlyArray<PoolProvider>,
  anchor?: ProviderInstanceId,
): ReadonlyArray<ProviderInstanceId> {
  const groups = new Map<string, Array<ProviderInstanceId>>();
  for (const provider of providers) {
    const key = provider.continuation?.groupKey;
    if (provider.driver !== "claudeAgent" || !provider.enabled || key === undefined) continue;
    groups.set(key, [...(groups.get(key) ?? []), provider.instanceId]);
  }
  const anchorKey = providers.find((provider) => provider.instanceId === anchor)?.continuation
    ?.groupKey;
  const members =
    anchorKey !== undefined && groups.has(anchorKey)
      ? groups.get(anchorKey)
      : [...groups.values()].find((group) => group.length >= 2);
  return members !== undefined && members.length >= 2 ? members : [];
}

/** The account a "Claude (auto)" pick starts on: the thread's own when it is in the pool. */
export function resolveClaudeAutoInstance(
  providers: ReadonlyArray<PoolProvider>,
  currentInstanceId: ProviderInstanceId,
): ProviderInstanceId | null {
  const members = claudePoolMemberIds(providers, currentInstanceId);
  if (members.length === 0) return null;
  return members.includes(currentInstanceId) ? currentInstanceId : members[0]!;
}

/** Adds the "Claude (auto)" row before the first pooled account, with that account's models. */
export function withClaudeAutoEntry<Option>(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  optionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<Option>>,
  selection: ModelSelection,
): {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly optionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<Option>>;
  readonly activeIsAuto: boolean;
} | null {
  const members = claudePoolMemberIds(entries.map((entry) => entry.snapshot));
  const firstIndex = entries.findIndex((entry) => entry.instanceId === members[0]);
  const first = entries[firstIndex];
  if (first === undefined) return null;
  const autoEntry: ProviderInstanceEntry = {
    ...first,
    instanceId: CLAUDE_AUTO_INSTANCE_ID,
    displayName: "Claude (auto)",
    isDefault: false,
  };
  const options = new Map(optionsByInstance);
  options.set(CLAUDE_AUTO_INSTANCE_ID, optionsByInstance.get(first.instanceId) ?? []);
  return {
    entries: [...entries.slice(0, firstIndex), autoEntry, ...entries.slice(firstIndex)],
    optionsByInstance: options,
    activeIsAuto: isAccountPoolSelection(selection) && members.includes(selection.instanceId),
  };
}

/** The account a thread on a pooled Claude account runs on, for the thread header. */
export function resolveActiveClaudeAccount(
  providers: ReadonlyArray<PoolProvider & Pick<ServerProvider, "displayName">>,
  instanceId: ProviderInstanceId,
  selection: ModelSelection,
): { readonly name: string; readonly auto: boolean } | null {
  if (!claudePoolMemberIds(providers, instanceId).includes(instanceId)) return null;
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return {
    name: provider?.displayName ?? instanceId,
    auto: isAccountPoolSelection(selection),
  };
}

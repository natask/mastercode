import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import {
  accountPoolMembers,
  isAccountPoolSelection,
  pickPoolAccount,
} from "@t3tools/shared/claudeAccountPool";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderRegistry from "./ProviderRegistry.ts";

export interface ClaudeAccountPoolShape {
  /** Moves a "Claude (auto)" selection to a usable account; other selections pass through. */
  readonly route: (selection: ModelSelection) => Effect.Effect<ModelSelection>;
  /** Records a usage-limit hit seen on a turn, before the account's own usage probe catches up. */
  readonly markLimited: (instanceId: ProviderInstanceId, untilMs: number) => Effect.Effect<void>;
  /** When a limited "Claude (auto)" thread can continue: now if an account has room, else the earliest reset. */
  readonly resumeAtMs: (selection: ModelSelection) => Effect.Effect<number | undefined>;
}

export class ClaudeAccountPool extends Context.Reference<ClaudeAccountPoolShape>(
  "t3/provider/ClaudeAccountPool",
  {
    defaultValue: () => ({
      route: Effect.succeed,
      markLimited: () => Effect.void,
      resumeAtMs: () => Effect.undefined,
    }),
  },
) {}

const make = Effect.gen(function* () {
  // Optional so runtimes without providers (tests) get the pass-through pool.
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  if (Option.isNone(registry)) return ClaudeAccountPool.defaultValue();
  const marks = new Map<string, number>();
  // The account every pooled thread runs on, per pool (keyed by the pool's first account).
  const active = new Map<string, ProviderInstanceId>();
  const pick = Effect.fnUntraced(function* (selection: ModelSelection) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [instanceId, untilMs] of marks) if (untilMs <= nowMs) marks.delete(instanceId);
    const members = accountPoolMembers(
      yield* registry.value.getProviders,
      selection.instanceId,
      selection.model,
      nowMs,
      marks,
    );
    const poolKey = members[0]?.instanceId;
    // One account is no pool: the thread follows the usual usage-limit settings.
    const picked =
      members.length < 2 || poolKey === undefined
        ? ({ type: "none" } as const)
        : pickPoolAccount(members, active.get(poolKey));
    return { nowMs, poolKey, pick: picked };
  });
  return ClaudeAccountPool.of({
    route: Effect.fn("ClaudeAccountPool.route")(function* (selection) {
      if (!isAccountPoolSelection(selection)) return selection;
      const { poolKey, pick: picked } = yield* pick(selection);
      if (picked.type !== "account" || poolKey === undefined) return selection;
      const previous = active.get(poolKey);
      active.set(poolKey, picked.instanceId);
      if (previous !== undefined && previous !== picked.instanceId) {
        yield* Effect.logInfo("claude-account-pool.failover", {
          from: previous,
          to: picked.instanceId,
        });
      }
      return picked.instanceId === selection.instanceId
        ? selection
        : { ...selection, instanceId: picked.instanceId };
    }),
    markLimited: Effect.fn("ClaudeAccountPool.markLimited")(function* (instanceId, untilMs) {
      yield* Effect.sync(() => {
        marks.set(instanceId, Math.max(marks.get(instanceId) ?? 0, untilMs));
      });
    }),
    resumeAtMs: Effect.fn("ClaudeAccountPool.resumeAtMs")(function* (selection) {
      if (!isAccountPoolSelection(selection)) return undefined;
      const { nowMs, pick: picked } = yield* pick(selection);
      switch (picked.type) {
        case "account":
          return nowMs;
        case "wait":
          return picked.untilMs;
        case "none":
          return undefined;
      }
    }),
  });
});

export const layer = Layer.effect(ClaudeAccountPool, make);

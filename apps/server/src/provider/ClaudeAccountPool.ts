import type { ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import {
  DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT,
  accountPoolMembers,
  isAccountPoolSelection,
  pickPoolAccount,
} from "@t3tools/shared/claudeAccountPool";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSettings from "../serverSettings.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

/** How long an account keeps threads it was just given, so they do not bounce near the threshold. */
const ACCOUNT_POOL_SWITCH_COOLDOWN_MS = 5 * 60 * 1000;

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
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const marks = new Map<string, number>();
  const chosenAt = new Map<string, number>();
  const readSwitchPercent = Option.isNone(settings)
    ? Effect.succeed(DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT)
    : settings.value.getSettings.pipe(
        Effect.map((current) => current.claudeAccountPoolSwitchPercent),
        Effect.orElseSucceed(() => DEFAULT_ACCOUNT_POOL_SWITCH_PERCENT),
      );
  const pick = Effect.fnUntraced(function* (selection: ModelSelection) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    for (const [instanceId, untilMs] of marks) if (untilMs <= nowMs) marks.delete(instanceId);
    for (const [instanceId, atMs] of chosenAt) {
      if (atMs + ACCOUNT_POOL_SWITCH_COOLDOWN_MS <= nowMs) chosenAt.delete(instanceId);
    }
    const switchPercent = yield* readSwitchPercent;
    const members = accountPoolMembers(
      yield* registry.value.getProviders,
      selection.instanceId,
      selection.model,
      nowMs,
      marks,
      switchPercent,
    );
    // One account is no pool: the thread follows the usual usage-limit settings.
    const picked =
      members.length < 2
        ? ({ type: "none" } as const)
        : pickPoolAccount(members, selection.instanceId, {
            switchPercent,
            recentlyChosen: new Set(chosenAt.keys()),
          });
    return { nowMs, pick: picked };
  });
  return ClaudeAccountPool.of({
    route: Effect.fn("ClaudeAccountPool.route")(function* (selection) {
      if (!isAccountPoolSelection(selection)) return selection;
      const { nowMs, pick: picked } = yield* pick(selection);
      if (picked.type !== "account" || picked.instanceId === selection.instanceId) return selection;
      chosenAt.set(picked.instanceId, nowMs);
      yield* Effect.logInfo("claude-account-pool.switch", {
        from: selection.instanceId,
        to: picked.instanceId,
      });
      return { ...selection, instanceId: picked.instanceId };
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

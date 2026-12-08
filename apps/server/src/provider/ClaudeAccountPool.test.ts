import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import { withAccountPool } from "@t3tools/shared/claudeAccountPool";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeAccountPool from "./ClaudeAccountPool.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const MAIN = ProviderInstanceId.make("claudeAgent");
const SECOND = ProviderInstanceId.make("claude_2");
const THIRD = ProviderInstanceId.make("claude_3");
const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const account = (
  instanceId: ProviderInstanceId,
  input: { usedPercent?: number; resetsAtMs?: number; signedOut?: boolean; groupKey?: string } = {},
) =>
  ({
    instanceId,
    driver: "claudeAgent",
    enabled: true,
    status: "ready",
    continuation: { groupKey: input.groupKey ?? "claude:home:/shared" },
    auth: { status: input.signedOut ? "unauthenticated" : "authenticated" },
    usageLimits: {
      checkedAt: DateTime.formatIso(DateTime.makeUnsafe(NOW)),
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "5h",
          usedPercent: input.usedPercent ?? 10,
          ...(input.resetsAtMs === undefined
            ? {}
            : { resetsAt: DateTime.formatIso(DateTime.makeUnsafe(input.resetsAtMs)) }),
        },
      ],
    },
  }) as unknown as ServerProvider;

const pooled = (instanceId: ProviderInstanceId): ModelSelection =>
  withAccountPool({ instanceId, model: "claude-sonnet-4-5" }, true);

const withPool =
  (providers: ReadonlyArray<ServerProvider>) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      return yield* effect;
    }).pipe(
      Effect.provide(
        ClaudeAccountPool.layer.pipe(
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
            }),
          ),
        ),
      ),
    );

describe("ClaudeAccountPool.route", () => {
  it.effect("keeps a new auto thread on Claude main while it has room", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      assert.equal((yield* pool.route(pooled(MAIN))).instanceId, MAIN);
    }).pipe(withPool([account(MAIN, { usedPercent: 60 }), account(SECOND, { usedPercent: 5 })])),
  );

  it.effect("sends the next turn to Claude 2 when Claude main is at its limit", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      const routed = yield* pool.route(pooled(MAIN));
      assert.equal(routed.instanceId, SECOND);
      assert.deepEqual(routed.options, pooled(MAIN).options);
    }).pipe(
      withPool([
        account(MAIN, { usedPercent: 100, resetsAtMs: NOW + HOUR }),
        account(SECOND, { usedPercent: 40 }),
      ]),
    ),
  );

  it.effect("treats a limit hit seen on a turn as a limit before the usage probe catches up", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      yield* pool.markLimited(MAIN, NOW + HOUR);
      assert.equal((yield* pool.route(pooled(MAIN))).instanceId, SECOND);
      yield* TestClock.adjust("2 hours");
      assert.equal((yield* pool.route(pooled(MAIN))).instanceId, MAIN);
    }).pipe(withPool([account(MAIN), account(SECOND)])),
  );

  it.effect("skips signed-out accounts and accounts with their own history", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      yield* pool.markLimited(MAIN, NOW + HOUR);
      assert.equal((yield* pool.route(pooled(MAIN))).instanceId, MAIN);
    }).pipe(
      withPool([
        account(MAIN),
        account(SECOND, { signedOut: true }),
        account(ProviderInstanceId.make("claude_work"), { groupKey: "claude:home:/work" }),
      ]),
    ),
  );

  it.effect("leaves a thread pinned to one account where it is", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      const pinned: ModelSelection = { instanceId: MAIN, model: "claude-sonnet-4-5" };
      assert.equal(yield* pool.route(pinned), pinned);
    }).pipe(
      withPool([account(MAIN, { usedPercent: 100, resetsAtMs: NOW + HOUR }), account(SECOND)]),
    ),
  );

  it.effect("prefers the account with the most room, then Claude main on a tie", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      yield* pool.markLimited(THIRD, NOW + HOUR);
      assert.equal((yield* pool.route(pooled(THIRD))).instanceId, MAIN);
    }).pipe(withPool([account(MAIN), account(SECOND), account(THIRD)])),
  );
});

describe("ClaudeAccountPool.resumeAtMs", () => {
  it.effect("continues now when another account has room", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      yield* pool.markLimited(MAIN, NOW + 3 * HOUR);
      assert.equal(yield* pool.resumeAtMs(pooled(MAIN)), NOW);
    }).pipe(withPool([account(MAIN), account(SECOND)])),
  );

  it.effect("waits for the earliest reset when every account is at its limit", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      yield* pool.markLimited(MAIN, NOW + 3 * HOUR);
      assert.equal(yield* pool.resumeAtMs(pooled(MAIN)), NOW + HOUR);
    }).pipe(
      withPool([account(MAIN), account(SECOND, { usedPercent: 100, resetsAtMs: NOW + HOUR })]),
    ),
  );

  it.effect("does not apply to a pinned thread", () =>
    Effect.gen(function* () {
      const pool = yield* ClaudeAccountPool.ClaudeAccountPool;
      assert.isUndefined(yield* pool.resumeAtMs({ instanceId: MAIN, model: "claude-sonnet-4-5" }));
    }).pipe(withPool([account(MAIN), account(SECOND)])),
  );
});

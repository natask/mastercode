import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import { withAccountPool } from "@t3tools/shared/claudeAccountPool";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeAccountPool from "../provider/ClaudeAccountPool.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { accountPoolRecoveryCommand, limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-5",
    },
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("Claude (auto) failover", () => {
  const MAIN = ProviderInstanceId.make("claudeAgent");
  const SECOND = ProviderInstanceId.make("claude_2");
  const startMs = Date.parse("2026-12-08T12:00:00.000Z");
  const account = (instanceId: ProviderInstanceId, limitedUntilMs?: number) =>
    ({
      instanceId,
      driver: "claudeAgent",
      enabled: true,
      continuation: { groupKey: "claude:home:/shared" },
      auth: { status: "authenticated" },
      usageLimits: {
        checkedAt: DateTime.formatIso(DateTime.makeUnsafe(startMs)),
        windows:
          limitedUntilMs === undefined
            ? []
            : [
                {
                  id: "five_hour",
                  kind: "session",
                  label: "5h",
                  usedPercent: 100,
                  resetsAt: DateTime.formatIso(DateTime.makeUnsafe(limitedUntilMs)),
                },
              ],
      },
    }) as never;
  // A turn on Claude main stopped by its limit, which resets in three hours.
  const limitedThread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    ...failedThread(0, -3 * HOUR_MS),
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 3 * HOUR_MS)),
    latestRunCompletedAt: DateTime.makeUnsafe(startMs),
    updatedAt: DateTime.makeUnsafe(startMs),
    modelSelection: withAccountPool({ instanceId: MAIN, model: "claude-sonnet-4-5" }, true),
  };

  const runWorker = (secondLimitedUntilMs: number | undefined) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(startMs);
      const dispatched = yield* Queue.unbounded<{
        readonly command: unknown;
        readonly atMs: number;
      }>();
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () => Effect.succeed([limitedThread]),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Clock.currentTimeMillis.pipe(
                  Effect.flatMap((atMs) => Queue.offer(dispatched, { command, atMs })),
                  Effect.as({ sequence: 0 } as never),
                ),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              // The pool continues on its own; the setting only governs pinned threads.
              getSettings: Effect.succeed({
                autoResumeLimitedThreads: false,
                snoozeLimitedThreads: false,
              } as never),
              streamChanges: Stream.never,
            }),
          ),
        ),
        Layer.provide(
          ClaudeAccountPool.layer.pipe(
            Layer.provide(
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed([
                  account(MAIN),
                  account(SECOND, secondLimitedUntilMs),
                ]),
              }),
            ),
          ),
        ),
      );
      return { dispatched, layer };
    });

  it.effect("continues a thread stopped mid-turn on the other account right away", () =>
    Effect.gen(function* () {
      const { dispatched, layer } = yield* runWorker(undefined);
      yield* Effect.gen(function* () {
        const { command, atMs } = yield* Queue.take(dispatched);
        assert.equal(atMs, startMs);
        assert.deepInclude(command as object, {
          type: "message.dispatch",
          threadId: limitedThread.id,
          usageLimitContinuationOfRunId: limitedThread.latestRunId,
          text: "continue",
        });
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("waits for the earliest reset when every account is at its limit", () =>
    Effect.gen(function* () {
      const { dispatched, layer } = yield* runWorker(startMs + HOUR_MS);
      yield* Effect.gen(function* () {
        yield* TestClock.adjust("59 minutes");
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        yield* TestClock.adjust("2 minutes");
        const { atMs } = yield* Queue.take(dispatched);
        // Claude 2 resets after one hour, two hours before Claude main.
        assert.isAtLeast(atMs, startMs + HOUR_MS);
        assert.isBelow(atMs, startMs + 2 * HOUR_MS);
      }).pipe(Effect.provide(layer));
    }),
  );

  it("leaves a stop older than a day alone", () => {
    const stale = {
      ...limitedThread,
      usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs - 2 * 24 * HOUR_MS)),
    };
    assert.isNull(accountPoolRecoveryCommand(stale, startMs, startMs));
  });
});

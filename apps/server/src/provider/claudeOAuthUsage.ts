import type { ProviderUsageLimitsUpdate, ServerProviderUsageWindow } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Keychain names are a pure function of the path.
import * as NodeCrypto from "node:crypto";

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_USAGE_POLL_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
/** An expired token is renewed by Claude Code itself; T3 asks it at most this often. */
const TOKEN_RENEW_INTERVAL_MS = 10 * 60_000;

const OAuthCredentials = Schema.fromJsonString(
  Schema.Struct({
    claudeAiOauth: Schema.optional(
      Schema.Struct({
        accessToken: Schema.optional(Schema.String),
        expiresAt: Schema.optional(Schema.Number),
      }),
    ),
  }),
);
const decodeCredentials = Schema.decodeUnknownOption(OAuthCredentials);

const UsageWindow = Schema.NullOr(
  Schema.Struct({
    utilization: Schema.optional(Schema.NullOr(Schema.Number)),
    resets_at: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeUsageBody = Schema.decodeUnknownOption(
  Schema.Struct({
    five_hour: Schema.optional(UsageWindow),
    seven_day: Schema.optional(UsageWindow),
  }),
);

/**
 * Claude Code's macOS Keychain item for a config dir: the default home has no suffix, any
 * CLAUDE_CONFIG_DIR adds the first 8 hex of its SHA-256.
 */
export function claudeKeychainService(configDir: string | undefined): string {
  if (configDir === undefined) return "Claude Code-credentials";
  const hash = NodeCrypto.createHash("sha256")
    .update(configDir.normalize("NFC"))
    .digest("hex")
    .slice(0, 8);
  return `Claude Code-credentials-${hash}`;
}

export interface ClaudeOAuthToken {
  readonly accessToken: string;
  readonly expiresAtMs: number | undefined;
}

export function parseClaudeCredentials(text: string): ClaudeOAuthToken | undefined {
  const oauth = Option.getOrUndefined(decodeCredentials(text.trim()))?.claudeAiOauth;
  const accessToken = oauth?.accessToken?.trim();
  return accessToken ? { accessToken, expiresAtMs: oauth?.expiresAt } : undefined;
}

const SESSION = { kind: "session", label: "Session", windowDurationMins: 5 * 60 } as const;
const WEEKLY = { kind: "weekly", label: "Weekly", windowDurationMins: 7 * 24 * 60 } as const;

/** `utilization` is 0-100. Window ids match the SDK probe, so both update the same rows. */
export function claudeOAuthUsageToUpdate(body: unknown): ProviderUsageLimitsUpdate | undefined {
  const decoded = Option.getOrUndefined(decodeUsageBody(body));
  if (decoded === undefined) return undefined;
  const windows: Array<ServerProviderUsageWindow> = [];
  for (const [id, shape, window] of [
    ["five_hour", SESSION, decoded.five_hour],
    ["seven_day", WEEKLY, decoded.seven_day],
  ] as const) {
    if (typeof window?.utilization !== "number" || !Number.isFinite(window.utilization)) continue;
    const resetsAt = window.resets_at ? DateTime.make(window.resets_at) : Option.none();
    windows.push({
      id,
      ...shape,
      usedPercent: clampPercent(window.utilization),
      ...(Option.isSome(resetsAt) ? { resetsAt: DateTime.formatIso(resetsAt.value) } : {}),
    });
  }
  return windows.length > 0 ? { windows } : undefined;
}

/** Reads the account's sign-in the way Claude Code stores it: Keychain on macOS, a file elsewhere. */
export const readClaudeOAuthToken = Effect.fn("readClaudeOAuthToken")(function* (
  configDir: string | undefined,
) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "darwin") {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = configDir ?? path.join(yield* HostProcess.HomeDirectory, ".claude");
    const text = yield* fileSystem
      .readFileString(path.join(home, ".credentials.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    return parseClaudeCredentials(text);
  }
  const environment = yield* HostProcess.Environment;
  const account = environment.USER?.trim() || (yield* HostProcess.Username) || "claude-code-user";
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const text = yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(
        "/usr/bin/security",
        ["find-generic-password", "-s", claudeKeychainService(configDir), "-a", account, "-w"],
        { forceKillAfter: "2 seconds" },
      ),
    );
    const [stdout, , exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1024 }),
        Stream.runDrain(child.stderr),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return Number(exitCode) === 0 ? stdout.text : "";
  }).pipe(
    Effect.scoped,
    Effect.timeoutOption("10 seconds"),
    Effect.map((result) => Option.getOrElse(result, () => "")),
    Effect.orElseSucceed(() => ""),
  );
  return parseClaudeCredentials(text);
});

export type ClaudeOAuthUsageReading =
  | { readonly type: "usage"; readonly update: ProviderUsageLimitsUpdate }
  | { readonly type: "signedOut" }
  | { readonly type: "expired" }
  | { readonly type: "failed" };

export const fetchClaudeOAuthUsage = Effect.fn("fetchClaudeOAuthUsage")(function* (
  configDir: string | undefined,
) {
  const token = yield* readClaudeOAuthToken(configDir);
  if (token === undefined) return { type: "signedOut" } as const;
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (token.expiresAtMs !== undefined && token.expiresAtMs <= nowMs + 60_000) {
    return { type: "expired" } as const;
  }
  const client = yield* HttpClient.HttpClient;
  const result = yield* client
    .execute(
      HttpClientRequest.get(USAGE_URL).pipe(
        HttpClientRequest.setHeaders({
          authorization: `Bearer ${token.accessToken}`,
          "anthropic-beta": "oauth-2025-04-20",
          "user-agent": "claude-code (t3-code usage)",
        }),
      ),
    )
    .pipe(
      Effect.flatMap((response) =>
        response.status === 401
          ? Effect.succeed({ type: "expired" } as const)
          : HttpClientResponse.filterStatusOk(response).pipe(
              Effect.flatMap((ok) => ok.json),
              Effect.map((body): ClaudeOAuthUsageReading => {
                const update = claudeOAuthUsageToUpdate(body);
                return update ? { type: "usage", update } : { type: "failed" };
              }),
            ),
      ),
      Effect.timeout("15 seconds"),
      Effect.orElseSucceed((): ClaudeOAuthUsageReading => ({ type: "failed" })),
    );
  return result;
});

/** Next delay after a reading: the normal interval, doubled per failure in a row up to 15 minutes. */
export function nextClaudeUsagePollDelayMs(failuresInARow: number): number {
  if (failuresInARow <= 0) return CLAUDE_USAGE_POLL_INTERVAL_MS;
  return Math.min(MAX_BACKOFF_MS, CLAUDE_USAGE_POLL_INTERVAL_MS * 2 ** failuresInARow);
}

/**
 * Polls one account's usage for as long as the calling scope lives, for Settings and so failover
 * skips accounts known to be at their limit. `renewToken` runs Claude Code to renew a sign-in.
 */
export const pollClaudeOAuthUsage = Effect.fn("pollClaudeOAuthUsage")(function* <R>(options: {
  readonly read: Effect.Effect<ClaudeOAuthUsageReading, never, R>;
  readonly apply: (
    update: ProviderUsageLimitsUpdate & { readonly checkedAt: string },
  ) => Effect.Effect<void>;
  readonly renewToken: Effect.Effect<void>;
  /** The user's "Usage access" choice for this account: without it T3 never reads the sign-in. */
  readonly allowed: Effect.Effect<boolean>;
}) {
  let failures = 0;
  let lastRenewMs = -Infinity;
  while (true) {
    if (!(yield* options.allowed)) {
      yield* Effect.sleep(Duration.millis(CLAUDE_USAGE_POLL_INTERVAL_MS));
      continue;
    }
    const reading = yield* options.read;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    switch (reading.type) {
      case "usage":
        failures = 0;
        yield* options.apply({
          ...reading.update,
          checkedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
        });
        break;
      case "expired":
        if (nowMs - lastRenewMs >= TOKEN_RENEW_INTERVAL_MS) {
          lastRenewMs = nowMs;
          yield* options.renewToken;
          // Read again at the normal pace with the renewed token, not after a backoff.
          failures = 0;
        } else {
          failures += 1;
        }
        break;
      case "signedOut":
        // Waiting for a sign-in: check at the normal pace, no log noise.
        failures = 0;
        break;
      case "failed":
        failures += 1;
        break;
    }
    yield* Effect.sleep(Duration.millis(nextClaudeUsagePollDelayMs(failures)));
  }
});

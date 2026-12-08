import { describe, expect, it } from "vite-plus/test";

import {
  claudeKeychainService,
  claudeOAuthUsageToUpdate,
  nextClaudeUsagePollDelayMs,
  parseClaudeCredentials,
} from "./claudeOAuthUsage.ts";

describe("claudeOAuthUsage", () => {
  it("names the Keychain item the way Claude Code does", () => {
    expect(claudeKeychainService(undefined)).toBe("Claude Code-credentials");
    expect(claudeKeychainService("/Users/me/.claude_2")).toMatch(
      /^Claude Code-credentials-[0-9a-f]{8}$/,
    );
    expect(claudeKeychainService("/Users/me/.claude_2")).not.toBe(
      claudeKeychainService("/Users/me/.claude_3"),
    );
  });

  it("reads the 5-hour and 7-day windows from /api/oauth/usage", () => {
    expect(
      claudeOAuthUsageToUpdate({
        five_hour: { utilization: 16, resets_at: "2026-12-09T00:29:59.671700+00:00" },
        seven_day: { utilization: 4, resets_at: "2026-12-14T08:59:59.671726+00:00" },
        seven_day_opus: null,
      }),
    ).toEqual({
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          windowDurationMins: 300,
          usedPercent: 16,
          resetsAt: "2026-12-09T00:29:59.671Z",
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          windowDurationMins: 10080,
          usedPercent: 4,
          resetsAt: "2026-12-14T08:59:59.671Z",
        },
      ],
    });
    expect(claudeOAuthUsageToUpdate({ five_hour: null, seven_day: null })).toBeUndefined();
  });

  it("reads the access token and its expiry from Claude's stored sign-in", () => {
    expect(
      parseClaudeCredentials(
        JSON.stringify({ claudeAiOauth: { accessToken: "tok", expiresAt: 5, refreshToken: "r" } }),
      ),
    ).toEqual({ accessToken: "tok", expiresAtMs: 5 });
    expect(parseClaudeCredentials("")).toBeUndefined();
  });

  it("polls every minute and backs off on failures", () => {
    expect(nextClaudeUsagePollDelayMs(0)).toBe(60_000);
    expect(nextClaudeUsagePollDelayMs(2)).toBe(240_000);
    expect(nextClaudeUsagePollDelayMs(10)).toBe(900_000);
  });
});

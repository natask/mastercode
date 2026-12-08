import { describe, expect, it } from "vite-plus/test";

import { nextClaudeAccountNumber } from "./ClaudeAccountPoolSettings";

const claude = (homePath?: string) =>
  ({ driver: "claudeAgent", config: homePath ? { homePath } : {} }) as never;

describe("nextClaudeAccountNumber", () => {
  it("picks the first ~/.claude_N no instance uses", () => {
    expect(nextClaudeAccountNumber({})).toBe(2);
    expect(
      nextClaudeAccountNumber({
        claudeAgent: claude(),
        claude_2: claude("~/.claude_2"),
        work: claude("/Users/me/.claude_3"),
        claude_4: claude("~/elsewhere"),
        codex_5: { driver: "codex", config: { homePath: "~/.claude_5" } },
      } as never),
    ).toBe(5);
  });

  it("skips a ~/.claude_N folder that exists on disk but no instance uses", () => {
    expect(
      nextClaudeAccountNumber({ claude_2: claude("~/.claude_2") } as never, [
        ".claude",
        ".claude_2",
        ".claude_3",
        ".claude-old",
      ]),
    ).toBe(4);
  });
});

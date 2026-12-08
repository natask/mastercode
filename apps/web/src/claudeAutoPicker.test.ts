import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { claudePoolMemberIds, resolveClaudeAutoInstance } from "./claudeAutoPicker";

const MAIN = ProviderInstanceId.make("claudeAgent");
const SECOND = ProviderInstanceId.make("claude_2");
const CODEX = ProviderInstanceId.make("codex");
const provider = (instanceId: ProviderInstanceId, driver = "claudeAgent", groupKey = "shared") =>
  ({ instanceId, driver, enabled: true, continuation: { groupKey } }) as unknown as ServerProvider;

describe("Claude (auto) picker", () => {
  it("offers the pool only with two accounts that share history", () => {
    expect(claudePoolMemberIds([provider(MAIN), provider(CODEX, "codex")])).toEqual([]);
    expect(claudePoolMemberIds([provider(MAIN), provider(SECOND, "claudeAgent", "other")])).toEqual(
      [],
    );
    expect(claudePoolMemberIds([provider(MAIN), provider(SECOND)])).toEqual([MAIN, SECOND]);
  });

  it("starts on the thread's own account, else the default account, never the picker row", () => {
    const providers = [provider(MAIN), provider(SECOND), provider(CODEX, "codex")];
    expect(resolveClaudeAutoInstance(providers, SECOND)).toBe(SECOND);
    expect(resolveClaudeAutoInstance(providers, CODEX)).toBe(MAIN);
    expect(resolveClaudeAutoInstance([provider(MAIN)], MAIN)).toBeNull();
  });
});

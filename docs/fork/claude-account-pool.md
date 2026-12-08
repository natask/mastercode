# Claude account pool

Status: built. Edit this file to change the design; the sections below say what exists.

How to edit: change any line. Each "Decide" line has a default after "Default:". Leave it to accept the default, or write your choice. Add notes anywhere. Delete what you don't want.

## Goal

Sign in to two or more Claude accounts in T3 Code. Pick one choice, "Claude (auto)", in the model picker. T3 sends each turn to an account that is under its usage limit. When an account hits its limit mid-thread, the thread continues on another account. I never pick an account by hand.

## What T3 Code does today

- Each Claude account is a separate "instance" with its own config folder (`CLAUDE_CONFIG_DIR`) and its own sign-in.
- T3 reads each account's usage limits and reset time from Claude's `rate_limit_event`.
- On a limit hit, T3 pauses the turn until the reset. It never moves to another account.
- A thread can only switch to an instance that uses the same config folder, because each folder keeps its own chat history.

## Accounts

| Name        | Config folder          | Sign-in                     |
| ----------- | ---------------------- | --------------------------- |
| Claude main | `~/.claude` (existing) | Your current account        |
| Claude 2    | `~/.claude_2` (new)    | Second account, you sign in |

Decide: more than two accounts? Default: two now, and the code supports any number.

## Shared history

Each account folder links these items to `~/.claude`, so any account can continue any thread and sees the same setup:

- `projects/` (chat history; needed for failover)
- `settings.json`
- `CLAUDE.md`, `AGENTS.md`
- `skills/`, `commands/`, `plugins/`, `agents/` if present
- `keybindings.json`

Each account keeps its own:

- sign-in (macOS Keychain entry tied to the folder)
- `.claude.json` (account state)
- `statsig/`, `cache/`, `session-env/`, `shell-snapshots/`

Decide: share `history.jsonl` (your prompt history for up-arrow)? Default: yes.

Decide: share plugins and MCP servers? Default: yes.

Risk: two accounts writing the same chat file at the same time. Only one account runs a given thread at once, so this should not happen. The build adds a check.

## Picking an account for a new turn

1. Skip accounts that are signed out or at their limit.
2. Of the rest, use the account the thread used last, so Claude's prompt cache stays warm.
3. If that account is not usable, use the account with the most room left before its limit.
4. If every account is at its limit, wait for the earliest reset, show "All Claude accounts at limit, resumes at TIME", and start then.

Decide: the order when room is equal? Default: Claude main first.

Decided: switch early. New turns leave an account once its 5-hour or 7-day window reaches the threshold (default 90 percent, set in Settings, Providers, Claude accounts).

## Failover mid-turn

1. A turn hits a usage limit on account A.
2. T3 stops the Claude process for account A.
3. T3 resumes the same Claude session on account B with `--resume SESSION_ID`. This works because both accounts share `projects/`.
4. T3 sends "continue" so Claude picks up where it stopped. The thread shows one line: "Switched from Claude main to Claude 2 (usage limit)".
5. A partly written answer from account A stays in the thread.

Decide: resend the original prompt, or send "continue"? Default: send "continue".

Decide: also fail over on errors other than usage limits (overloaded, 5xx)? Default: no, only on usage limits.

## Model picker

- Add "Claude (auto)" with the same model list as Claude (Opus, Sonnet, and so on).
- Keep each single account in the picker too, for when I want one on purpose.
- The thread header shows which account is running now.

Decide: hide the single accounts from the picker? Default: no, keep them.

## Old threads

- Threads imported from Claude Code history use the auto pool.
- Old T3 threads pinned to one account stay on it until I switch them to "Claude (auto)".

## Usage tracking

What is built:

- Each Claude account is a provider instance. Settings → Providers shows its usage bars (percent left and time to reset per window) on the account's card. The data is the same Claude reports in `rate_limit_event` and the usage probe.
- Accounts whose `projects/` resolves to the same folder share one continuation group, so a thread can move between them and resume the same Claude session. Sign-in stays per account folder.
- "Claude (auto)" is a flag on the thread's model choice (`t3:accountPool`). The thread still names the account it runs on, and the thread header shows it ("Claude 2 · auto"). Picking a single account clears the flag and pins the thread.
- When a turn is sent, the server keeps the thread's account while it has room, else picks the signed-in account with the most room (registry order on a tie). An account counts as at its limit when a usage window is at 100 percent with a reset ahead, or when a turn on it just stopped with a usage limit.
- When a turn stops with a usage limit, the limit recovery worker marks that account, then sends "continue" right away; the send moves the thread to an account with room and resumes the session there. With every account at its limit, it waits for the earliest reset. This ignores the "auto-resume limited threads" setting, which still governs pinned threads.
- The thread shows "Switched from Claude main to Claude 2" above the continue message.
- Claude Code history imported by the session importer starts on "Claude (auto)".

Proactive switching:

- Polling follows the account's "Usage access" choice in its card. Without it, T3 never reads that sign-in. "Add Claude account" turns it on for the new account. An account added another way needs it turned on once.
- Each enabled Claude instance polls Claude's usage endpoint (`api.anthropic.com/api/oauth/usage`, the one `/usage` in Claude Code reads) every 60 seconds. On errors it backs off, doubling up to 15 minutes. The reading updates the account's 5-hour and 7-day rows, so Settings shows live numbers and a "Checked" time.
- The token comes from where Claude Code keeps it: on macOS the Keychain item `Claude Code-credentials` for `~/.claude`, or `Claude Code-credentials-` plus the first 8 hex of the SHA-256 of the config dir for any other `CLAUDE_CONFIG_DIR`. Elsewhere it is `.credentials.json` in the config dir. The token is only sent to api.anthropic.com. T3 never refreshes it itself. When it has expired, T3 runs Claude's own usage probe at most every 10 minutes, which lets Claude Code renew it.
- Routing: a thread stays on its account while every window there is under the threshold. Over it, the next turn goes to the account with the most room under the threshold. If every account is over, it goes to the one whose busy window resets soonest. A window whose reset time has passed counts as empty.
- Cooldown: an account that was just given a thread keeps it for 5 minutes, unless it hits a real limit. This stops threads bouncing between two accounts near the threshold.

Not built: failover on errors other than usage limits, a Codex pool, separate thresholds per window or per account.

Code: `packages/shared/src/claudeAccountPool.ts` (rules), `apps/server/src/provider/ClaudeAccountPool.ts` (service), `UsageLimitRecoveryWorker.ts` (failover), `apps/web/src/claudeAutoPicker.ts` (picker and header). `apps/server/src/provider/claudeOAuthUsage.ts` (usage polling), `ClaudeHome.ts` (`ensureSharedClaudeHome`), `apps/web/src/components/settings/ClaudeAccountPoolSettings.tsx` (threshold and Add Claude account).

## Codex

Decide: build the same pool for Codex accounts? Default: not now. Claude first, then Codex with the same design.

## Out of scope

- Sharing one account between several people.
- Getting around Anthropic's limits on one account. Each account is used within its own limits.

## Done when

1. Both accounts show "Ready" in Settings → Providers.
2. A new thread on "Claude (auto)" runs on Claude main.
3. With Claude main marked at its limit (test hook), the next turn runs on Claude 2 with no prompt from me.
4. A turn that hits the limit mid-answer continues on Claude 2 in the same thread, with the full earlier history.
5. With both at their limit, the thread waits and resumes at the earliest reset.
6. Tests cover steps 2 to 5. Existing tests still pass.
7. The app is rebuilt, installed, and the change is pushed to natask/t3code `main`.
8. An independent reviewer (not the agent that built it) checks the change before it ships.

## Adding an account

Settings, Providers, Claude accounts, "Add Claude account":

1. Pick a name. T3 uses the first free `~/.claude_N` (N from 2).
2. T3 adds a Claude provider instance with that home and `linkSharedHome` on. When the instance starts, it creates the folder and links each shared item to `~/.claude`. It only adds missing links and never replaces a file already there.
3. The dialog shows the usual sign-in, which runs `claude auth login` with that `CLAUDE_CONFIG_DIR` and opens the browser.
4. Sign in to the other account in a private window, or switch accounts on claude.ai first. A window already signed in signs in the same account again.
5. Never run `/logout` in Claude Code to switch accounts. It revokes the saved sign-in.

The same works by hand:

```bash
CLAUDE_CONFIG_DIR=~/.claude_3 claude auth login
```

Ideas taken from open-source switchers: the 90 percent default, 60 second polling, cooldown, and "lands somewhere rather than stall" (realiti4/claude-swap, errhythm/ccswap); keep a thread on its account while the cache is warm (leeovery/switchboard); let Claude Code renew its own token instead of refreshing it outside (jnsdls/multi-claude); private window sign-in and the /logout warning (claude-swap).

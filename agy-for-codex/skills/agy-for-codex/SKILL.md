---
name: agy-for-codex
description: Delegate tasks, architecture reviews, second-opinion analysis, or multi-turn collaboration to local Google Antigravity (Gemini) subagents via the `agy_for_codex` MCP server. Use whenever the user asks to call Gemini, ask Antigravity, compare with Gemini, or steer/inspect a running Gemini subagent.
---

# Collaborating with Gemini (`agy_for_codex` MCP)

You have access to the local `agy_for_codex` MCP server, which bridges directly to official `agy acp` (Antigravity / Gemini) and streams live progress into Codex Desktop's right-side **Gemini** panel.

## Core Tools

| Tool | Purpose |
| :--- | :--- |
| `agy_run` | Start a new Gemini subagent or continue an existing one (`taskId`). |
| `agy_status` | Check a subagent's incremental progress summary (`phase`, `context`, brief `recentActions`, `plan`, visible `outputPreview`) or `wait: true` for the latest turn result. |
| `agy_steer` | Interrupt a running Gemini subagent mid-flight and immediately redirect it in the same session. |
| `agy_list` | List active and recent Gemini subagents (use to recover after disconnects or find `taskId`). |
| `agy_cancel` | Cancel a running Gemini subagent. |
| `agy_logs` | Read recent compact ACP/broker diagnostic logs when troubleshooting errors. |

## Best Practices

1. **Always pass `cwd` and a concise `title`**:
   - Set `cwd` to the current project root so Gemini reads the right repository.
   - Set `title` to a short 2–5 word task label (displayed in Codex's right panel and Summary drawer).
2. **Choose `wait` intentionally**:
   - **Default `wait: true`** (recommended) for Q&A, code review, architecture debates, and multi-turn back-and-forth.
   - Use **`wait: false`** when you want to do concurrent local work or manage multiple Gemini subagents manually, then call `agy_status({ taskId, wait: true })` when ready.
   - You can also launch multiple `agy_run` calls concurrently to fan out independent review angles (e.g. frontend / backend / tests).
3. **Reuse `taskId` for follow-ups**:
   - When continuing a conversation or asking follow-up questions to the same Gemini subagent, pass its `taskId` to `agy_run` instead of spawning a new session.
4. **Choose the right permission `mode`**:
   - `"plan"`: Read-only analysis, code review, architecture discussion, planning (recommended default for reviews).
   - `"default"` or `"accept-edits"`: When Gemini may edit files or run commands that should prompt the user in Codex Desktop's approval card.
   - `"auto"`: Only when the user explicitly asks for fully autonomous execution without approval prompts.
5. **Mid-flight steer & user intervention**:
   - To redirect a running Gemini subagent, call `agy_steer({ taskId, prompt })`. It cancels the current turn and immediately continues in the same session.
   - If a tool response includes `interventionCount > 0`, the user directly steered Gemini from the UI during execution — honor the user's steered direction instead of reverting to the original instruction.
6. **Incremental supervision & disconnect recovery**:
   - `agy_status({ taskId })` returns an incremental progress summary while running (`phase`, `elapsedSec`, `toolCalls`, `context`, plus only new/changed `recentActions`, `plan`, and visible `outputPreview` — never raw `thinking` or tool I/O dumps). If `unchanged: true`, avoid tight polling and use `wait: true` when ready.
   - Completed responses return only the latest turn's output (and deduplicate repeated `agy_status` reads of the same completed turn).
   - `agy_for_codex` runs on a persistent local broker (`127.0.0.1:18929`). If an MCP call times out (`status: "running"`) or disconnects, call `agy_list` + `agy_status({ taskId, wait: true })` to resume without restarting.

## Troubleshooting & Logs

When `agy_run` fails (e.g. `fetch failed`, `ENOENT`, or broker unreachable), inspect logs directly instead of guessing:

1. **Run diagnostics first**: `agy-for-codex doctor` — verifies `agy` CLI path/version, `~/.gemini/antigravity-cli`, `config.toml`, CDP (`:9229`), broker (`:18929`), and prints the exact log file path.
2. **In-session ACP protocol logs**: call MCP tool `agy_logs({ taskId })` (or `agy_logs({})` for global logs).
3. **Persistent broker log file (`broker.log`)** — records `cdp-host` startup, uncaught errors, and `agy acp` `stderr` / exit codes:
   - Windows: `%LOCALAPPDATA%\agy-for-codex\broker.log`
   - macOS: `~/Library/Application Support/agy-for-codex/broker.log`
   - Linux: `~/.local/state/agy-for-codex/broker.log`
4. **Persisted task state**: `tasks.json` in the same state directory as `broker.log`.

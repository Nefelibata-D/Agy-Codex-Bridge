---
name: codex-bridge
description: >-
  Bridge Antigravity to local OpenAI Codex via `codex app-server` (JSON-RPC 2.0),
  registered as a Powertools Companion Subagent Adapter (`mod:codex-appserver`)
  with direct MCP execution (`external_worker_run`, `external_steer_worker`,
  `external_wait_workers`) plus CLI/Dashboard for `review`, `adversarial-review`,
  `delete`, `threads`, and `transfer`.
---

# Codex App-Server Bridge

## 1. Fast Path: Direct MCP Calls (No Exploration Needed)

Do **not** inspect `mcp/agy-powertools_external/*.json`, `external-subagent/SKILL.md`, or `external_list_workers` before calling Codex unless you need to look up an existing `sessionId`. **NEVER call `external_ask`** (it is ephemeral and invisible in the Subagent UI) — always use `external_worker_run`, even for quick connectivity tests or simple Q&A. Call `call_mcp_tool` directly with `ServerName: "agy-powertools_external"`:

### Start or continue a Codex worker (`external_worker_run`)
```json
{
  "prompt": "Task description for Codex",
  "cwd": "<absolute workspace path>",
  "role": "Codex Worker",
  "permission": "read-only",
  "waitMs": 0
}
```
- Omit `target` and `reasoningEffort` to use the user's configured default (`mod:codex-appserver`) without hitting lock errors.
- Use `permission: "workspace-write"` only when the user wants Codex to edit files.
- Use `waitMs: 0` when you want immediate background launch (e.g. to steer mid-flight or run parallel workers); otherwise omit `waitMs` to wait synchronously up to the default timeout.
- To continue an existing conversation after a turn finishes, pass the previous `sessionId` alongside the new `prompt` (reuses the same persistent Codex thread via `thread/resume`).

### Mid-flight steer or in-place reply (`external_steer_worker`)
```json
{
  "sessionId": "<active sessionId>",
  "instruction": "Mid-flight course correction or answer to Codex's question"
}
```
- When Codex is waiting on a `notify_parent(needReply: true)` question (delivered to the parent Antigravity conversation as a `<SYSTEM_MESSAGE>`), calling `external_steer_worker` replies **in-place** without interrupting or restarting its turn.
- Otherwise, it injects live `turn/steer` into the running Codex turn.
- Running Codex workers have native dynamic tools `notify_parent` (one-way heads-up or up to 90s wait for parent reply) and `withdraw_question` (cancel a timed-out question).

### Wait for background worker(s) (`external_wait_workers`)
```json
{
  "members": [{ "sessionId": "<active sessionId>" }],
  "until": "all",
  "waitMs": 0
}
```
- When the response returns `wakeArmed: true`, **stop polling and end your turn immediately**; Antigravity will wake you automatically when Codex finishes.

### Discover existing workers (`external_list_workers`)
- Call with `{}` only when you need to find an active `sessionId` started earlier.

## 2. CLI-Only Operations (`codex-bridge.mjs`)

Use CLI directly (foreground mode, `BypassSandbox: true` on Windows) only for capabilities outside the Powertools subagent flow:
```bash
node "${PLUGIN_ROOT}/scripts/codex-bridge.mjs" <command> [options] [args...]
```
*(Fallback path if `${PLUGIN_ROOT}` is unset: `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver/scripts/codex-bridge.mjs`.)*

- `review [--base <ref>]` — native read-only Codex code review.
- `adversarial-review [--base <ref>] "<focus>"` — challenge review focusing on specific risks.
- `threads [--all] [--limit <n>]` — list native Codex threads.
- `delete <jobId|--completed|--all> [--keep-thread]` — cascade delete local job records + Codex native thread (`thread/delete`).
- `transfer --source <transcript.jsonl> [--title <name>]` — migrate an Antigravity transcript into a native Codex thread.
- `projects` / `models` / `doctor` (alias `setup`) — inspect registered Codex projects, models, and full Codex CLI / auth / Powertools readiness.

## 3. Project Alignment & Safety

- Subdirectories inside a registered Codex project are automatically aligned to that project's canonical root path; unregistered directories run cleanly against the workspace root (set `CODEX_BRIDGE_STRICT_PROJECT=1` to enforce strict project-only blocking).
- Read-only runs may execute concurrently; concurrent `--write` CLI runs trigger `PreToolUse` (`hooks.json`) confirmation.
- After `review` / `adversarial-review`, present findings ordered by severity with file paths and line numbers, then wait for the user to confirm before applying fixes.

## 4. Troubleshooting & Logs

When a Codex worker fails, hangs, or fails to appear, inspect these locations directly instead of guessing:

1. **Run full health check**: `node "${PLUGIN_ROOT}/scripts/codex-bridge.mjs" doctor` (or `codex-for-agy doctor`) to verify Codex CLI, `app-server` handshake, login status, companion plugin, and Powertools flags.
2. **Per-job execution logs**: `<workspace>/.codex-bridge/jobs/<jobId>.log` and `<workspace>/.codex-bridge/jobs/<jobId>.json` (also check `app-server-broker.json` in `<workspace>/.codex-bridge/`).
3. **Powertools external worker state & session records**:
   - `~/.gemini/antigravity/plugin_data/agy-powertools/external-workers/sessions/<sessionId>.json`
   - `~/.gemini/antigravity/plugin_data/agy-powertools/settings.json` (confirm `externalSubagents: true` and `trustedCompanionAdapters` includes `agy-powertools-mods-codex-appserver`)
4. **Powertools MCP registration**: confirm `~/.gemini/config/plugins/agy-powertools/mcp_config.json` exists (if missing, re-run `codex-for-agy install` and restart Antigravity).

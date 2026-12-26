# Antigravity (Gemini) Subagent Routing (`agy_for_codex` MCP)

Whenever the user asks to call Gemini, consult Antigravity, delegate work to Gemini, compare with Gemini, or inspect/steer a Gemini subagent:
1. **ALWAYS use the `agy_for_codex` MCP tools directly** (`agy_run`, `agy_status`, `agy_steer`, `agy_cancel`, `agy_list`, `agy_logs`).
2. **NEVER bypass MCP via shell, CLI, scripts, or HTTP**:
   - **NEVER** run `agy`, `agy acp`, `gemini`, `agy-for-codex`, or any wrapper command in a shell to talk to Gemini.
   - **NEVER** send direct HTTP requests (`curl`, `Invoke-RestMethod`, `fetch`, Node/Python scripts) to the local broker or inspect/edit its internal state/log files directly.
   - **NEVER** wrap Gemini calls inside Codex's own `spawn_agent` or subagent shell commands — bypassing MCP breaks Codex Desktop's live Gemini panel, interactive approval cards, and mid-flight UI steering.
3. **Call MCP directly without exploratory reads** — do NOT read skill files or bridge source code first:
   - Start / follow up: `agy_run({ prompt, cwd, title, taskId?, mode?, wait? })` (`mode: "plan"` for read-only reviews; default `wait: true`; reuse `taskId` for follow-ups).
   - Monitor / await: `agy_status({ taskId, wait? })` (incremental summary only; if `unchanged: true`, use `wait: true` instead of tight polling).
   - Steer mid-flight: `agy_steer({ taskId, prompt, wait? })`.
   - List / cancel: `agy_list({})`, `agy_cancel({ taskId })`.
   - Troubleshoot MCP errors: call `agy_logs({ taskId? })` first. If the `agy_for_codex` MCP server itself is unavailable or errors out, report the error to the user and stop — do **NOT** fall back to running `agy` CLI or HTTP requests in a shell.

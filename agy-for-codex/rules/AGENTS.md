# Antigravity (Gemini) Subagent Routing (`agy_for_codex` MCP)

Whenever the user asks to call Gemini, consult Antigravity, delegate work to Gemini, compare with Gemini, or inspect/steer a Gemini subagent:
1. **ALWAYS use the `agy_for_codex` MCP tools directly** (`agy_run`, `agy_status`, `agy_wait`, `agy_steer`, `agy_permission`, `agy_cancel`, `agy_list`, `agy_logs`).
2. **NEVER bypass MCP via shell, CLI, scripts, or HTTP**:
   - **NEVER** run `agy`, `agy acp`, `gemini`, `agy-for-codex`, or any wrapper command in a shell to talk to Gemini.
   - **NEVER** send direct HTTP requests (`curl`, `Invoke-RestMethod`, `fetch`, Node/Python scripts) to the local broker or inspect/edit its internal state/log files directly.
   - **NEVER** wrap Gemini calls inside Codex's own `spawn_agent` or subagent shell commands — bypassing MCP breaks Codex Desktop's live Gemini panel, interactive approval cards, and mid-flight UI steering.
3. **Call MCP directly without exploratory reads** — do NOT read skill files or bridge source code first:
   - Start / follow up: `agy_run({ prompt, cwd, name, taskId?, mode?, wait? })` (`mode: "plan"` for read-only reviews; default `wait: true`). **Invent a short, memorable subagent `name`** (1–3 words or 2–6 CJK chars, e.g. `"Window fix"`, `"Schema audit"`, `"索引核查"`) for every new session — avoid long full-sentence titles. **Manage sessions intentionally — do NOT cram unrelated tasks into one endless session**: reuse `taskId` only for tightly related follow-ups/re-checks on the same topic; **omit `taskId` to start a fresh session** (with a new short `name`) when switching to a new topic/phase, requesting an unbiased independent review, or when the existing session's `context` grows high (~40–50%+).
   - Monitor / await: `agy_status({ taskId, wait? })` (incremental summary only; if `unchanged: true`, use `wait: true` instead of tight polling) or `agy_wait({ taskIds? })` to wait for any running subagent to finish, raise a `pendingPermission`, or ask a `pendingQuestion`.
   - Review permissions proactively: when any tool returns `pendingPermission`, inspect its `title`, `kind`, `target`, and `options`, then call `agy_permission({ taskId, permId?, decision: "allow_once" | "allow_always" | "deny" | "deny_always" | "cancel", wait: true })` to approve safe/in-scope operations or deny unsafe/out-of-scope ones (or leave high-risk actions pending and notify the user to review in Codex UI).
   - Reply / steer mid-flight: `agy_steer({ taskId, prompt, wait? })` (replies in-place without interrupting when Gemini is waiting on `pendingQuestion`, otherwise steers mid-flight).
   - List / cancel: `agy_list({})`, `agy_cancel({ taskId })`.
   - Troubleshoot MCP errors: call `agy_logs({ taskId? })` first. If the `agy_for_codex` MCP server itself is unavailable or errors out, report the error to the user and stop — do **NOT** fall back to running `agy` CLI or HTTP requests in a shell.

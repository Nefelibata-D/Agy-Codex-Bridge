---
name: agy-for-codex
description: Delegate tasks, architecture reviews, second-opinion analysis, or multi-turn collaboration to local Google Antigravity (Gemini) subagents via the `agy_for_codex` MCP server. Use whenever the user asks to call Gemini, ask Antigravity, compare with Gemini, or steer/inspect a running Gemini subagent.
---

# Collaborating with Gemini (`agy_for_codex` MCP)

## Mandatory Routing Rules (NEVER Bypass MCP)

1. **ALWAYS** use the `agy_for_codex` MCP tools (`agy_run`, `agy_status`, `agy_wait`, `agy_steer`, `agy_permission`, `agy_cancel`, `agy_list`, `agy_logs`) for every Gemini / Antigravity request.
2. **NEVER** run `agy`, `agy acp`, `gemini`, or `agy-for-codex` commands in a shell to talk to Gemini.
3. **NEVER** send direct HTTP requests (`curl`, `Invoke-RestMethod`, `fetch`, Node/Python scripts) to the local broker or read/edit its internal state files directly.
4. **NEVER** wrap Gemini calls inside Codex `spawn_agent` or subagent shell wrappers — bypassing MCP breaks Codex Desktop's live Gemini panel, user approval cards, and mid-flight UI steering.
5. **If MCP fails or disconnects**, call `agy_logs` or report the error to the user and stop — do **NOT** work around it via shell or HTTP.

## Core Tools

| Tool | Purpose |
| :--- | :--- |
| `agy_run` | Start a new Gemini subagent (with a short custom `name`) or continue an existing one (`taskId`). |
| `agy_status` | Check a subagent's incremental progress summary (`phase`, `context`, brief `recentActions`, `plan`, visible `outputPreview`, `childMessages`, `pendingPermission`, `pendingQuestion`) or `wait: true` for completion/events. |
| `agy_wait` | Wait until any running Gemini subagent completes, raises a `pendingPermission` to review, or sends a `pendingQuestion` needing your reply. |
| `agy_permission` | Review and approve or deny a subagent's `pendingPermission` (`allow_once`, `allow_always`, `deny`, `deny_always`, `cancel`) and continue waiting. |
| `agy_steer` | Reply in-place to a waiting `pendingQuestion` (without cancelling the turn) or redirect a running Gemini subagent mid-flight. |
| `agy_list` | List active and recent Gemini subagents (use to recover after disconnects or find `taskId`). |
| `agy_cancel` | Cancel a running Gemini subagent. |
| `agy_logs` | Read recent compact ACP/broker diagnostic logs when troubleshooting errors. |

## Best Practices

1. **Always pass `cwd` and invent a short `name`**:
   - Set `cwd` to the current project root so Gemini reads the right repository.
   - Give every new subagent a crisp, memorable `name` (1–3 words or 2–6 CJK chars, e.g. `"Window fix"`, `"Schema audit"`, `"索引核查"`) rather than a full sentence — displayed prominently beside its icon in Codex's subagent list.
2. **Choose `wait` intentionally**:
   - **Default `wait: true`** (recommended) for Q&A, code review, architecture debates, and multi-turn back-and-forth.
   - Use **`wait: false`** when you want to do concurrent local work or manage multiple Gemini subagents manually, then call `agy_status({ taskId, wait: true })` when ready.
   - You can also launch multiple `agy_run` calls concurrently to fan out independent review angles (e.g. frontend / backend / tests).
3. **Balance session reuse vs. starting fresh (CRITICAL — do NOT pile every task into one endless session)**:
   - **Reuse `taskId` (continue the same session)** ONLY when:
     - Iterating on the **same narrow topic/module** (e.g., clarifying a finding, re-checking a fix for the issue Gemini just raised, or continuing a multi-turn debate where prior context is essential).
   - **Start a NEW session (omit `taskId` and give a clear new `title`)** whenever:
     - Switching to a **new subtask, different module/topic, or distinct phase** (e.g., moving from DB migration review to frontend/test review or a new feature).
     - You need a **fresh, unbiased independent review / second opinion** (reusing an old session causes anchoring bias from earlier conclusions).
     - The existing session has grown long or heavy (e.g., `context` > ~40–50% or many turns) — a clean session is faster, sharper, and avoids context drift.
     - Running parallel independent workstreams (each workstream gets its own fresh `agy_run`).
4. **Choose the right permission `mode` & review permissions proactively**:
   - `"plan"`: Read-only analysis, code review, architecture discussion, planning (recommended default for reviews).
   - `"default"` or `"accept-edits"`: When Gemini may edit files or run commands that require approval.
   - `"auto"`: Only when the user explicitly asks for fully autonomous execution without approval prompts.
   - **Proactive Codex permission review**: `agy_run(wait: true)`, `agy_status(wait: true)`, `agy_steer(wait: true)`, `agy_permission(wait: true)`, and `agy_wait()` wake immediately when Gemini raises a `pendingPermission`. Inspect `title`, `kind`, `target`, and `options`, then call `agy_permission({ taskId, permId?, decision, wait: true })` to approve safe, in-scope operations (`allow_once` / `allow_always`) or deny unsafe/out-of-scope ones (`deny` / `deny_always` / `cancel`). For high-risk or irreversible actions where human confirmation is safer, leave it pending and tell the user the approval card is waiting in Codex UI.
5. **Parent ↔ Child questions, mid-flight steer & user intervention**:
   - Gemini can proactively send important notices (`childMessages`) or ask a blocking question (`pendingQuestion`, waiting up to 90s). `agy_run(wait: true)`, `agy_status(wait: true)`, and `agy_wait()` wake immediately on `pendingQuestion`.
   - Reply via `agy_steer({ taskId, prompt })`: while Gemini is within the 90s wait window, your answer is delivered in-place without cancelling its turn; if 90s already elapsed and Gemini kept the question queued while doing other work, `agy_steer` delivers your answer and resumes.
   - To redirect a running Gemini subagent at any time, call `agy_steer({ taskId, prompt })`.
   - If a tool response includes `interventionCount > 0`, the user directly steered Gemini from the UI during execution — honor the user's steered direction instead of reverting to the original instruction.
6. **Incremental supervision & disconnect recovery**:
   - `agy_status({ taskId })` returns an incremental progress summary while running (`phase`, `elapsedSec`, `toolCalls`, `context`, plus only new/changed `recentActions`, `plan`, and visible `outputPreview` — never raw `thinking` or tool I/O dumps). If `unchanged: true`, avoid tight polling and use `wait: true` when ready.
   - Completed responses return only the latest turn's output (and deduplicate repeated `agy_status` reads of the same completed turn).
   - Tasks persist across MCP timeouts or disconnects: call `agy_list` + `agy_status({ taskId, wait: true })` to recover without restarting.

## Troubleshooting

When an MCP call fails:
1. Call MCP tool `agy_logs({ taskId })` (or `agy_logs({})` for global logs) to inspect recent diagnostic lines.
2. If the `agy_for_codex` MCP server itself is unreachable, report the exact error to the user and suggest running `agy-for-codex doctor` — do **NOT** bypass MCP via shell or direct HTTP requests.

---
name: agy-for-codex
description: Delegate a single coding, debugging or Q&A task to local Gemini (Antigravity) on request, or manage an existing Gemini task. Use dedicated skills for fresh independent reviews, parallel delegation and plugin setup. Exclude discussion of Gemini itself.
---

Use `agy_for_codex` MCP only for requested Gemini work. A plugin mention, an API question, or a request to inspect the bridge source alone does not authorize delegation. Never route Gemini through a shell, direct HTTP or `spawn_agent`. If MCP fails, diagnose with `agy_logs()` and report the error.

For an existing task, act on its ID. If the ID is missing, use `agy_list()` and disambiguate before steering, approving or cancelling. A status request never starts a new task.

**Starting & Naming Sessions (`agy_run`)**
- Start with `agy_run(prompt, cwd, name, mode?, wait?)`. Supply the absolute project root and a short name such as `"Window fix"` or `"索引核查"`.
- Continue with `agy_run(prompt, taskId, mode?, wait?)`. The existing task retains its directory. If the ID is unknown, check `agy_list()` before starting another task.
- Keep `wait: true` (default) for Q&A, reviews, and focused multi-turn tasks. Set `wait: false` when doing concurrent local work or launching parallel Gemini subagents, then coordinate with `agy_wait()`.

**Session Reuse vs. Fresh Sessions**
- Reuse an existing `taskId` only for closely related follow-ups on the same narrow topic (clarifying a finding, verifying a fix Gemini just suggested, or continuing an active debate).
- Start fresh for an independent opinion or unrelated work. Keep relevant context for follow-ups. A context percentage alone does not determine whether to restart.

**Modes & Proactive Permission Review (`agy_permission`)**
- Choose `mode`: `"plan"` for read-only analysis, audits, and planning; `"default"` or `"accept-edits"` when edits or commands need approval; `"auto"` only when the user explicitly requests autonomous execution.
- `agy_run(wait=true)`, `agy_status(wait=true)`, `agy_steer(wait=true)`, `agy_permission(wait=true)`, and `agy_wait()` wake immediately when Gemini raises a `pendingPermission`.
- Inspect `title`, `kind`, `target`, and `options`, then call `agy_permission(taskId, decision, permId, optionId?, wait?)`:
  - `decision`: `"allow_once" | "allow_always" | "deny" | "deny_always" | "cancel"` (use `optionId` to distinguish options of the same kind).
  - `permId`: required. Copy `pendingPermission.permId` from the request you reviewed. If no exact match exists, leave the request pending. Never substitute a persistent grant for a one-time grant.
  - `wait`: defaults to `true` (continues waiting for completion or the next event); pass `wait: false` when coordinating multiple background tasks via `agy_wait()`.
- Approve safe, in-scope operations or deny unsafe/out-of-scope ones. For high-risk or irreversible actions where human confirmation is safer, leave the request pending and tell the user the approval card is waiting in Codex UI.

**Mid-Flight Q&A, Steering & Cancellation (`agy_steer`, `agy_cancel`)**
- Signature: `agy_steer(taskId, prompt, wait?)` (`wait` defaults to `true`; pass `wait: false` in parallel `agy_wait` loops).
- When a tool result includes `pendingQuestion`, reply via `agy_steer(taskId=..., prompt=...)`. Within Gemini's 90s wait window, the reply is delivered in-place without cancelling its turn; after 90s, `agy_steer` delivers the answer and resumes.
- Call `agy_steer(taskId=..., prompt=...)` anytime to redirect a running Gemini subagent mid-flight (cancels the current turn and immediately continues in the same session).
- Call `agy_cancel(taskId=...)` when a running Gemini subagent is no longer needed or stuck on the wrong path.
- If a response includes `interventionCount > 0`, the user steered Gemini directly in Codex UI — respect the user's steered direction instead of overriding it back.

**Supervision, Waiting, Recovery & Diagnostics (`agy_status`, `agy_wait`, `agy_list`, `agy_logs`)**
- Read the structured result. Single-task tools return `taskId`, `status`, `turn`, `elapsedSec` and `event`. Read `output` on completion. A `timeout` event ends the wait only.
- Both `agy_list` and `agy_wait` return a `tasks` array. Inspect each task in a wait result for approvals and questions, even when multiple tasks wake together.
- `agy_status(taskId, wait?)` (`wait` defaults to `false`): returns incremental progress (`phase`, `elapsedSec`, `context`, new `recentActions`, `plan`, visible `outputPreview`, `childMessages`, `pendingPermission`, `pendingQuestion`). If `unchanged: true`, do not tight-poll; switch to `agy_status(taskId=..., wait=true)` or `agy_wait()`.
- `agy_wait(taskIds?, timeoutSec?)`: omit `taskIds` to monitor all running Gemini subagents; `timeoutSec` defaults to `120` (range `5`–`180`).
- `agy_list()`: lists active and recent subagents (`taskId`, `title`, `cwd`, `status`, `turn`, `elapsedSec`, `hasPendingPermission`, `hasPendingQuestion`). Tasks survive MCP timeouts and disconnects — call `agy_list()` + `agy_status(taskId=..., wait=true)` to recover without restarting.
- `agy_logs(taskId?, limit?)` returns task diagnostics or global environment checks. CLI initialization alone does not verify sign-in.

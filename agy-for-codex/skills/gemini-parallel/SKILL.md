---
name: gemini-parallel
description: Coordinate two or more independent Gemini or Antigravity agents when the user requests parallel Gemini work, including parallel reviews. Exclude single-agent multi-file tasks and generic requests to parallelize.
---

Use `agy_for_codex` MCP. Confirm the branches are independent and give each a distinct scope. Never assign overlapping edits. Multiple topics alone do not authorize extra Gemini sessions.

**Fan-Out Launch**
- Call `agy_run(prompt=..., cwd=..., name=..., mode=..., wait=false)` for each independent slice, omitting `taskId` so every workstream runs in its own isolated session.
- Give each subagent a distinct short `name` (such as `"Frontend trace"`, `"API audit"`, `"DB schema"`) so the user can tell them apart in Codex UI, and default to `mode="plan"` for read-only parallel research.

**Reactive Coordination Loop (`agy_wait`)**
- Process every object in `tasks`, including single-task results. Remove finished IDs from the next wait. A `timeout` event leaves unfinished tasks running.
- Collect the returned `taskId` values and wait with `agy_wait(taskIds=[...], timeoutSec=120)` (`timeoutSec` supports `5`–`180`; omit `taskIds` to monitor all running subagents) instead of polling `agy_status` in a loop. `agy_wait` wakes immediately on any completion, `pendingPermission`, or `pendingQuestion`.
- When woken by `pendingPermission`: inspect `title`, `kind`, `target`, and `options`, then respond via `agy_permission(taskId=..., decision=..., permId=pendingPermission.permId, optionId?, wait=false)` (or leave high-risk actions pending for the user) and return to `agy_wait` for the remaining tasks.
- When woken by `pendingQuestion`: reply in-place via `agy_steer(taskId=..., prompt=..., wait=false)` so Gemini continues without cancelling its turn, then resume `agy_wait`.
- If a branch is no longer needed, stop it cleanly with `agy_cancel(taskId=...)`.

**Synthesis & Recovery**
- Once all targeted subagents finish, cross-check their findings against the codebase and deliver one unified, deduplicated summary to the user.
- If a wait times out, resume waiting for the remaining IDs. On disconnect, recover with `agy_list()` and check each known ID before resuming.

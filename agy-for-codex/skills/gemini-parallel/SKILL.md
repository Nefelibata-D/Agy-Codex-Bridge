---
name: gemini-parallel
description: Fan out multiple independent background Gemini subagents with agy_run(wait=false) and coordinate completion, permissions, and Q&A via agy_wait.
---

# Gemini Parallel (Multi-Subagent Fan-Out)

Use this workflow when a task splits cleanly into 2 or more independent read-only investigations, module audits, or non-overlapping subtasks.

## Workflow

1. **Launch in parallel with `wait: false`**: Call `agy_run` for each independent slice with `wait: false`, `cwd`, an appropriate `mode` (`"plan"` for read-only research), and a distinct short `name` (e.g. `"Frontend audit"`, `"API trace"`, `"DB schema"`).
2. **Await reactively with `agy_wait`**: Call `agy_wait({ taskIds: [...] })` instead of polling `agy_status` in a tight loop. `agy_wait` wakes immediately whenever any subagent finishes, raises a `pendingPermission`, or asks a `pendingQuestion`.
3. **Handle wakeups cleanly**:
   - On `pendingPermission`: inspect `title`, `kind`, and `target`, then respond with `agy_permission({ taskId, decision, wait: false })` and resume `agy_wait`.
   - On `pendingQuestion`: reply in-place with `agy_steer({ taskId, prompt, wait: false })` without interrupting Gemini's turn, then resume `agy_wait`.
4. **Synthesize results**: Once all subagents complete, reconcile their outputs into one concise, verified summary for the user.

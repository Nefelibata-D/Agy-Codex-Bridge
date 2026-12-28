# Antigravity (Gemini) in Codex

Use `agy_for_codex` MCP when the user requests local Gemini work or management of an existing Gemini task. Discussing the Gemini API or reviewing plugin source alone does not authorize delegation. Never substitute CLI, direct HTTP, internal state files or `spawn_agent` for Gemini tools.

- For new tasks, call `agy_run` with `prompt`, absolute project `cwd` and a short `name`. Use `plan` for read-only work and `auto` only on explicit request. Continue related work with `taskId` and `prompt`. Use fresh sessions for independent reviews.
- For requested parallel Gemini agents, start separate tasks with `wait=false`, then use `agy_wait` with the remaining IDs. Inspect every object in `tasks`. Use `agy_status` for one task and `agy_list` to recover IDs.
- Answer `pendingQuestion` with `agy_steer`. Respect user interventions. Use `agy_cancel` to stop the requested task.
- Review the target and options of each pending approval. Pass the exact `taskId`, `permId` and `decision` to `agy_permission`. Never broaden authorization. Leave risky actions pending for the user.
- Diagnose failures with `agy_logs`. If MCP is unavailable, report the error and stop the delegation.

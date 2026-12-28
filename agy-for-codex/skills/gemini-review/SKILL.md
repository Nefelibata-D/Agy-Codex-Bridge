---
name: gemini-review
description: Get a fresh read-only review of code, a diff, a design or a plan when the user requests one independent Gemini or Antigravity opinion. Exclude ordinary Codex reviews, implementation tasks and parallel reviews.
---

Use `agy_for_codex` MCP when Gemini is the requested reviewer. Reviewing the Gemini plugin itself does not imply delegation.

**Fresh Read-Only Review Setup**
- Start a fresh `agy_run` without `taskId`. Pass `mode="plan"`, the absolute project `cwd`, and a concise `name` such as `"架构二审"`. Use `wait=true` unless background execution was requested.
- Handle questions via `agy_steer`. Do not grant write access or broaden authorization to complete a read-only review. If plan mode fails, report the failure.

**Writing an Effective Review Brief**
- State the exact scope up front: target file paths, changed modules, git diff summary, or the specific design question being evaluated.
- Ask Gemini to return severity-ranked findings (`High` / `Medium` / `Low`) with concrete file paths, line references, reproduction conditions, and minimal fix recommendations, while skipping style nitpicks unless requested.

**Reconciling & Follow-Ups**
- Verify each finding Gemini reports against the actual codebase before adopting or dismissing it.
- Reuse `taskId` only for a narrow clarification on an ambiguous finding from the same review; if you move on to implementing or auditing a different module, start a fresh session.
- If `agy_run` reports a missing `agy` CLI or login issue, call `agy_logs()` and share the exact install/login instruction with the user.

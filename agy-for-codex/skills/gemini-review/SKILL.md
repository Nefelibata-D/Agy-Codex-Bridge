---
name: gemini-review
description: Run unbiased read-only plan-mode code, git diff, or architecture second-opinion reviews using a fresh local Gemini subagent via agy_for_codex MCP.
---

# Gemini Review (Second-Opinion Plan-Mode Audit)

Use this workflow when you want an independent, unbiased review from local Google Antigravity (Gemini) without modifying workspace files.

## Rules

1. **Always start a fresh session**: Omit `taskId` when calling `agy_run` so Gemini evaluates the code without stale bias from earlier edits or unrelated discussions.
2. **Always use read-only `mode: "plan"`**: Pass `mode: "plan"` and `wait: true` with a crisp short `name` (e.g. `"Diff review"`, `"API audit"`, `"架构二审"`).
3. **Frame a concrete review brief**: Provide the target files, git diff scope, or design question, and ask Gemini to report severity-ranked findings (bugs, edge cases, regressions, missing tests) with file/line references.
4. **Never bypass MCP**: Always call `agy_run` directly — never shell out to `agy` or `gemini`.
5. **Reconcile findings**: Cross-check Gemini's findings against the actual code before accepting or rejecting each item, and summarize the actionable fixes cleanly for the user.

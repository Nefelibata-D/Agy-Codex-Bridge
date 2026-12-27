# Codex App-Server Plugin Routing

When the user asks to call Codex, delegate work to Codex, run a Codex review, or steer a running Codex worker:
1. **NEVER** wrap Codex inside Gemini `invoke_subagent` (zero Gemini-calling-Gemini wrapper).
2. **NEVER** call `external_ask` — it is ephemeral and does NOT show up in the native Subagent UI. Always use `external_worker_run` even for quick tests, greetings, or simple Q&A so the user can see live progress, steer, resume, and delete in the Subagent UI.
3. **Call `agy-powertools_external` MCP directly** — do NOT read `external-subagent/SKILL.md`, `mcp/agy-powertools_external/*.json`, or source files first:
   - Launch / resume: `call_mcp_tool(ServerName: "agy-powertools_external", ToolName: "external_worker_run", Arguments: { prompt, cwd, role?, permission?: "read-only"|"workspace-write", sessionId?, waitMs?: 0 })` (omit `target` & `reasoningEffort` to use configured defaults; pass `waitMs: 0` when planning to steer or run in background).
   - Steer running worker / reply in-place: `call_mcp_tool(ServerName: "agy-powertools_external", ToolName: "external_steer_worker", Arguments: { sessionId, instruction })` (when a running Codex worker sends a `<SYSTEM_MESSAGE>` question with `needReply: true`, reply here in-place without interrupting its turn; one-way updates with `needReply: false` need no reply unless you want to steer it).
   - Wait for completion: `call_mcp_tool(ServerName: "agy-powertools_external", ToolName: "external_wait_workers", Arguments: { members: [{ sessionId }], until: "all", waitMs: 0 })` — if `wakeArmed: true`, end your turn immediately (reactive wakeup will notify you).
   - Check active sessions: `call_mcp_tool(ServerName: "agy-powertools_external", ToolName: "external_list_workers", Arguments: {})` (only when you do not already have `sessionId`).
4. Load the `codex-bridge` skill only for CLI-only operations (`review`, `adversarial-review`, `threads`, `delete`, `transfer`, or opening the side-pane dashboard).

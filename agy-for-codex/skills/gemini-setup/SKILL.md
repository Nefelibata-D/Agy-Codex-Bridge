---
name: gemini-setup
description: Set up or diagnose the local Antigravity (Gemini) plugin in Codex, including MCP availability, CLI initialization, and the optional sidebar launcher. Exclude Gemini API development and individual task status.
---

# Gemini Setup

Use this workflow for the installed Codex plugin. Setup does not authorize a Gemini task, sign-in, desktop restart, or global Codex configuration changes.

1. Call `agy_logs()` without a task ID. Read `diagnostics` and `issues` without copying unrelated logs, paths or secrets. If the tool is unavailable, check `node --version` (Node 22+), plugin enablement and the bundled MCP entry. Report the actual error. Do not contact the broker directly or create a second global MCP registration.
2. Report Node, CLI detection, configuration directory presence and broker connectivity separately. A directory does not prove authentication. If the CLI is missing, direct the user to https://antigravity.google/download. If it needs initialization, explain that the user can sign in by opening the standalone CLI in their own terminal. Do not ask for credentials or invoke a subagent as a login test.
3. Treat sidebar attachment separately. Explain missing UI assets or an incompatible broker if reported. When CDP is disconnected, the optional launcher starts the desktop app with local remote debugging enabled. Missing shortcuts do not block MCP delegation.
4. Only if the user requests the launcher, run `node "<plugin-root>/scripts/setup.mjs" --shortcut-only` using the installed root two directories above this skill folder. This creates or refreshes desktop and Start menu shortcuts on Windows, an app in Applications on macOS, or a desktop entry on Linux. Do not run full npm setup, force changes, or close the app. Report a disabled or failed install accurately.
5. Recheck with `agy_logs()`. Compare `pluginVersion`, `brokerVersion`, `brokerProtocol` and `brokerAction`. For a deferred handoff, let tasks and pending approvals finish. For an unmanaged older broker, explain the one-time need to exit it after work finishes. Never stop processes without permission. If a legacy shortcut points at a versioned plugin cache, offer to migrate it once with step 4.
6. Distinguish CDP discovery, attachment, script loading and launcher visibility. If `cdpReachable` is true but `cdpConnected` is false, wait for the main window and focus it when multiple windows are open. Check `cdpTargetRole` and `sidebarInjected`. Only `launcherState: visible` confirms the Gemini card. For `waiting`, open the right-side New tab → Open panel and recheck. For `missing`, report that the panel was detected without a visible card. Treat absent or unknown fields as unverified.
7. A new broker can remount the sidebar in an open CDP window. If the new MCP has not been loaded or CDP is off, ask the user to save work, fully quit and reopen from the launcher. Never promise that Desktop reloads the plugin immediately.

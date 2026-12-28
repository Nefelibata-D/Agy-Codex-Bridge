<div align="center">

# Agy-Codex-Bridge

[简体中文](./README.md) | **English**

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#installation)
[![License](https://img.shields.io/badge/license-MIT-lightgrey.svg)](./LICENSE)

</div>

Cross-platform bidirectional bridge between Google Antigravity (Gemini) and OpenAI Codex Desktop. Uses official protocols (`agy acp` / `codex app-server`) and Light-DOM CDP mounting without modifying application binaries.

## Packages

| Package | Direction | Protocol & Integration | Setup Command |
| :--- | :--- | :--- | :--- |
| [`agy-for-codex`](./agy-for-codex) | Codex Desktop → Antigravity (Gemini) | `agy acp` (JSON-RPC 2.0) + MCP + Light-DOM CDP | Codex Marketplace |
| [`codex-for-agy`](./codex-for-agy) | Antigravity → OpenAI Codex | `codex app-server` (JSON-RPC 2.0) + Powertools adapter | `codex-for-agy install` |

Both packages are independent and can be installed individually or together.

## Prerequisites

- Node.js `>= 22.0.0`
- OpenAI Codex Desktop / CLI (authenticated)
- **Google Antigravity CLI (`agy`)** (required for `agy-for-codex`: install the standalone `agy` CLI from https://antigravity.google/download — installing only the Antigravity Desktop App/IDE does not include `agy`; run `agy` once to sign in and verify `agy --version`)
- Git (required when applying the `Agy Powertools` patch in `codex-for-agy`)

## Installation

### 1. Codex → Gemini (`agy-for-codex`)

#### Recommended installation through Codex Marketplace

Install the [Antigravity CLI](https://antigravity.google/download) and run `agy` once to sign in. The `agy --version` command only verifies CLI availability.

```bash
codex plugin marketplace add Nefelibata-D/Agy-Codex-Bridge
codex plugin add agy-for-codex@agy-codex-bridge
```

Use `$gemini-setup` to check your environment and optionally create a CDP launcher. Skip the global npm `setup` command for Marketplace installs. When migrating, finish pending work, exit the legacy broker and recreate the launcher once. See [upgrades and sidebar refresh](./agy-for-codex/README.md#升级和侧栏刷新).

For a Git source, run the following commands to upgrade. For a local source, update your checkout and skip the first command.

```bash
codex plugin marketplace upgrade agy-codex-bridge
codex plugin add agy-for-codex@agy-codex-bridge
```

#### Optional global npm installation

```bash
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/agy-for-codex-latest.tgz
agy-for-codex setup
agy-for-codex doctor
```

`setup` performs:
- Registers `[mcp_servers.agy_for_codex]` in `~/.codex/config.toml`
- Installs the Codex skill at `~/.codex/skills/agy-for-codex/SKILL.md`
- Creates a native launcher shortcut (`ChatGPT (cdp)` on Windows, `Codex (Gemini)` on macOS/Linux) with `--remote-debugging-port=9229`

### 2. Antigravity → Codex (`codex-for-agy`)

```bash
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/codex-for-agy-latest.tgz
codex-for-agy install
codex-for-agy setup
```

`install` performs:
- Installs the companion plugin to `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver`
- Clones and patches `Agy Powertools`, registering a `local-fork.json` rebase hook (pass `--plugin-only` to skip Powertools)

Restart Antigravity after installation.

## CLI Reference

### `agy-for-codex`

```bash
agy-for-codex setup [--no-shortcut]     # Register MCP, skill, and OS launcher shortcut
agy-for-codex launch [--restart]        # Launch Codex with CDP enabled. MCP manages the broker.
agy-for-codex doctor                    # Verify environment, paths, config, and ports
agy-for-codex uninstall [--purge]       # Remove config and shortcut (--purge deletes state dir)
```

### `codex-for-agy`

```bash
codex-for-agy install [--plugin-only]   # Install companion plugin and Powertools patch
codex-for-agy doctor                    # Check Codex, authentication, the companion plugin and Powertools
codex-for-agy update                    # Sync upstream Agy Powertools and replay patch
codex-for-agy uninstall [--with-powertools]
```

## Capabilities

### `agy-for-codex`
- **MCP tools** return structured results for `agy_run`, `agy_status`, `agy_wait`, `agy_permission`, `agy_steer`, `agy_cancel`, `agy_list`, and `agy_logs`. New tasks require `prompt`, `cwd`, and `name`. Follow-ups retain the original directory.
- **Permission checks** confirm the mode before dispatch and bind each decision to both `taskId` and `permId`. The bridge can automatically approve only a unique one-time grant.
- **Native UI Integration**: Mounts via Light-DOM inheriting Codex CSS tokens in the right-panel launcher and Summary drawer; includes automatic `zh`/`en` localization, context window & cache breakdown, timer countdowns, and background task output inspection.

### `codex-for-agy`
- **Direct Adapter**: Connects Antigravity directly to local `codex app-server` via `mod:codex-appserver` with zero wrapper overhead.
- **Streaming & Session Control**: Supports CDP WebSocket streaming, mid-flight `turn/steer`, multi-turn `thread/resume`, and cascade thread deletion.

## Agent Install Prompt

For terminal-capable AI agents (Antigravity / Codex / Claude Code):

```text
Install and configure https://github.com/Nefelibata-D/Agy-Codex-Bridge for the current OS:
1. Verify Node.js (>=22), codex, agy, and git availability.
2. Confirm which package(s) to install: agy-for-codex, codex-for-agy, or both.
3. For agy-for-codex, check codex plugin marketplace list. If agy-codex-bridge is missing, run codex plugin marketplace add Nefelibata-D/Agy-Codex-Bridge. Then run codex plugin add agy-for-codex@agy-codex-bridge. Skip global MCP registration.
4. For codex-for-agy: run npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/codex-for-agy-latest.tgz && codex-for-agy install && codex-for-agy setup.
5. Do not modify application installation binaries (WindowsApps / .app / app.asar). Report diagnostic output when done.
```

## Directories & Environment Variables

`agy-for-codex` persists runtime state in standard OS user directories outside `node_modules`:

| Platform | State Directory | Codex Config Directory |
| :--- | :--- | :--- |
| Windows | `%LOCALAPPDATA%\agy-for-codex\` | `%USERPROFILE%\.codex\` |
| macOS | `~/Library/Application Support/agy-for-codex/` | `~/.codex/` |
| Linux | `${XDG_STATE_HOME:-~/.local/state}/agy-for-codex/` | `~/.codex/` |

| Variable | Description | Default |
| :--- | :--- | :--- |
| `CODEX_DESKTOP_EXE` | Explicit path to Codex Desktop executable | Auto-detected |
| `AGY_BIN` | Explicit path to `agy` CLI binary | `agy` |
| `CODEX_CDP_PORT` | Codex CDP port | `9229` |
| `AGY_CODEX_BROKER_PORT` | Local broker HTTP port | `18929` |
| `CODEX_HOME` | Codex configuration directory | `~/.codex` |
| `GEMINI_HOME` | Antigravity configuration directory | `~/.gemini` |
| `AGY_FOR_CODEX_STATE_DIR` | Custom runtime state directory | Platform default |

## Development

```bash
git clone https://github.com/Nefelibata-D/Agy-Codex-Bridge.git
cd Agy-Codex-Bridge

# Build agy-for-codex UI and pack tarball
pnpm --dir agy-for-codex/ui install
npm run build:agy-for-codex
npm run pack:agy-for-codex
```

## Acknowledgements

- [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools) for the Antigravity external subagent adapter foundation and side-workspace UI reference.

## License

[MIT](./LICENSE)

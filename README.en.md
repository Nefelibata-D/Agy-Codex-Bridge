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
| [`agy-for-codex`](./agy-for-codex) | Codex Desktop → Antigravity (Gemini) | `agy acp` (JSON-RPC 2.0) + MCP + Light-DOM CDP | `agy-for-codex setup` |
| [`codex-for-agy`](./codex-for-agy) | Antigravity → OpenAI Codex | `codex app-server` (JSON-RPC 2.0) + Powertools adapter | `codex-for-agy install` |

Both packages are independent and can be installed individually or together.

## Prerequisites

- Node.js `>= 22.0.0`
- OpenAI Codex Desktop / CLI (authenticated)
- **Google Antigravity CLI (`agy`)** (required for `agy-for-codex`: install the standalone `agy` CLI from https://antigravity.google/download — installing only the Antigravity Desktop App/IDE does not include `agy`; run `agy` once to sign in and verify `agy --version`)
- Git (required when applying the `Agy Powertools` patch in `codex-for-agy`)

## Installation

### 1. Codex → Gemini (`agy-for-codex`)

> **Prerequisite check**: Verify `agy --version` works in your terminal first. If not installed, download the standalone Antigravity CLI from https://antigravity.google/download and run `agy` once to sign in.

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
agy-for-codex launch [--restart]        # Launch Codex with CDP enabled and start broker host
agy-for-codex update [--check]          # Check GitHub Releases and self-update
agy-for-codex doctor                    # Verify environment, paths, config, and ports
agy-for-codex uninstall [--purge]       # Remove config and shortcut (--purge deletes state dir)
```

### `codex-for-agy`

```bash
codex-for-agy install [--plugin-only]   # Install companion plugin and Powertools patch
codex-for-agy setup                     # Verify Codex binary and authentication status
codex-for-agy update                    # Sync upstream Agy Powertools and replay patch
codex-for-agy uninstall [--with-powertools]
```

## Capabilities

### `agy-for-codex`
- **MCP Toolset**: Exposes `agy_run`, `agy_status`, `agy_steer`, `agy_cancel`, `agy_list`, and `agy_logs` with lightweight progress supervision, mid-flight steering, and disconnect recovery.
- **Permission Flow**: Auto-approves in `auto` mode; suspends `session/request_permission` in `default` / `accept-edits` / `plan` modes with an interactive approval card and extended wait deadlines.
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
3. For agy-for-codex: run npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/agy-for-codex-latest.tgz && agy-for-codex setup && agy-for-codex doctor.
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

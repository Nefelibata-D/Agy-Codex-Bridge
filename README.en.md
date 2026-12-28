<div align="center">

# Agy-Codex-Bridge

[简体中文](./README.md) | **English**

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#installation)
[![License](https://img.shields.io/badge/license-MIT-lightgrey.svg)](./LICENSE)

</div>

Call Gemini from Codex or delegate to Codex from Antigravity. Each direction works independently. Pick the app where you start the task.

| Start in | Delegate to | Installation guide |
| --- | --- | --- |
| Codex | Gemini | [Codex → Gemini](#codex-to-gemini) · Codex Marketplace |
| Antigravity | Codex | [Gemini → Codex](#gemini-to-codex) · Companion plugin and Agy Powertools |

## Installation

<a id="codex-to-gemini"></a>

### Codex → Gemini

**1. Prepare your environment**

Install [Node.js](https://nodejs.org/) 22 or later, Git and the [Codex CLI](https://developers.openai.com/codex/cli/). Sign in to Codex and check that `codex plugin --help` works. Install the standalone [Antigravity CLI](https://antigravity.google/download) and run `agy` once in your terminal to sign in. Running `agy --version` only verifies that the command is available.

**2. Install and check the plugin from any directory**

```sh
codex plugin marketplace add Nefelibata-D/Agy-Codex-Bridge
codex plugin add agy-for-codex@agy-codex-bridge
codex plugin list --marketplace agy-codex-bridge
```

Look for `installed, enabled`. The Marketplace plugin bundles the MCP server, four skills and a prebuilt sidebar. You can skip cloning the repository and building the UI. Do not run the global `agy-for-codex setup` alongside this installation.

**3. Check the environment in a new Codex chat**

> Use `$gemini-setup` to check the Gemini plugin environment.

The tools are ready to use without the sidebar. For the optional Codex Desktop sidebar, ask the same chat to “Use `$gemini-setup` to create the CDP sidebar launcher.” Save your work, fully quit the app and reopen it with **ChatGPT (cdp)** on Windows or **Codex (Gemini)** on macOS or Linux. The launcher enables a local debugging port.

[Skills, sidebar and removal guide in Chinese](./agy-for-codex/README.md)

<a id="gemini-to-codex"></a>

### Gemini → Codex

**1. Prepare your environment**

Install Antigravity Desktop, **Node.js 22.13 or later**, npm, Git and the Codex CLI. Run `codex login` in a terminal to sign in.

**2. Install on a fresh system using PowerShell, Bash or Zsh**

> **Compatibility** · The patch shipped with `codex-for-agy` v1.1.0 conflicts with Agy Powertools v2.20.27. Install the companion and the tested Powertools v2.20.26 separately. Stop if any command fails.

```sh
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/download/v1.1.0/codex-for-agy-1.1.0.tgz
codex-for-agy install --plugin-only
node "$(npm root -g)/codex-for-agy/scripts/update-powertools.mjs" --version 2.20.26
codex-for-agy doctor
```

`--plugin-only` registers the Codex adapter, marks it as trusted and enables external subagents. The next command downloads Powertools, applies the patch and runs its tests. If a patch attempt already failed, preserve and rename the failed `agy-powertools` checkout under `$(npm root -g)/codex-for-agy/` before retrying the versioned step. An existing checkout takes the rebase path and can miss the patch.

**3. Check the results and restart Antigravity**

Look for `OK` next to `App Server`, `Companion Plugin` and `Agy Powertools`. Confirm both `Powertools Flags` are `true` and no login is required. Fully quit and reopen Antigravity.

## Upgrades and other installation methods

**Codex Marketplace** · Run the following commands for a GitHub source. For a local source, update your checkout and skip the first command.

```sh
codex plugin marketplace upgrade agy-codex-bridge
codex plugin add agy-for-codex@agy-codex-bridge
```

- **Migration** · Finish outstanding tasks and exit the old broker. If npm registered a global MCP server, run `agy-for-codex uninstall` before installing the Marketplace version. Recreate the sidebar launcher once if you use it. See [sidebar refresh details in Chinese](./agy-for-codex/README.md#升级和侧栏刷新).
- **Gemini → Codex** · Run `codex-for-agy update --check` to check for a new release. The split installation above skips the automatic patch replay hook. Keep Powertools on the tested version until a compatible patch is available. Running `codex-for-agy update` can pull upstream even when the bridge is up to date. [Details in Chinese](./codex-for-agy/README.md)
- [Local source and global npm alternatives for Codex → Gemini in Chinese](./agy-for-codex/README.md#其他安装方式)

## Capabilities

### `agy-for-codex`
- **MCP tools** return structured results for `agy_run`, `agy_status`, `agy_wait`, `agy_permission`, `agy_steer`, `agy_cancel`, `agy_list`, and `agy_logs`. New tasks require `prompt`, `cwd`, and `name`. Follow-ups retain the original directory.
- **Permission checks** confirm the mode before dispatch and bind each decision to both `taskId` and `permId`. The bridge can automatically approve only a unique one-time grant.
- **Native UI Integration**: Mounts via Light-DOM inheriting Codex CSS tokens in the right-panel launcher and Summary drawer; includes automatic `zh`/`en` localization, context window & cache breakdown, timer countdowns, and background task output inspection.

### `codex-for-agy`
- **Direct Adapter**: Connects Antigravity directly to local `codex app-server` via `mod:codex-appserver` with zero wrapper overhead.
- **Streaming & Session Control**: Supports CDP WebSocket streaming, mid-flight `turn/steer`, multi-turn `thread/resume`, and cascade thread deletion.

## Agent install prompt

Choose the direction you need and send this prompt to an assistant with terminal access.

> Follow the README at https://github.com/Nefelibata-D/Agy-Codex-Bridge to install “Codex → Gemini” or “Gemini → Codex”. Check existing installations and prerequisites first. Skip adding a marketplace that is already registered. Follow the version requirements for the chosen direction and run its diagnostics. Leave sign-in to me. Preserve sessions and client files, then report actual versions and any checks that failed.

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

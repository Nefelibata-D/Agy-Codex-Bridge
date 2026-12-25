<div align="center">

# Agy-Codex-Bridge

**简体中文** | [English](./README.en.md)

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#安装)
[![License](https://img.shields.io/badge/license-MIT-lightgrey.svg)](./LICENSE)

</div>

Google Antigravity (Gemini) 与 OpenAI Codex Desktop 的跨平台双向桥接套件。通过官方协议（`agy acp` / `codex app-server`）与 CDP 挂载实现原生子智能体互调，不修改任何客户端安装包。

## 组件概览

| 组件 | 方向 | 协议与机制 | 安装命令 |
| :--- | :--- | :--- | :--- |
| [`agy-for-codex`](./agy-for-codex) | Codex Desktop → Antigravity (Gemini) | `agy acp` (JSON-RPC 2.0) + MCP + Light-DOM CDP | `agy-for-codex setup` |
| [`codex-for-agy`](./codex-for-agy) | Antigravity → OpenAI Codex | `codex app-server` (JSON-RPC 2.0) + Powertools 适配器 | `codex-for-agy install` |

两个组件相互独立，可按需单独安装或同时安装。

## 环境要求

- Node.js `>= 22.0.0`
- OpenAI Codex Desktop / CLI（已登录）
- **Google Antigravity CLI (`agy`)**（`agy-for-codex` 必需：需单独安装命令行工具 `agy`，仅安装 Antigravity 桌面客户端不包含 `agy`；安装页 https://antigravity.google/download ，安装后在终端运行一次 `agy` 完成登录并确认 `agy --version` 有输出）
- Git（安装 `codex-for-agy` 的 `Agy Powertools` 补丁时需要）

## 安装

### 1. Codex → Gemini (`agy-for-codex`)

> **前置检查**：先在终端执行 `agy --version` 确认已安装并登录 Antigravity CLI（未安装请先从 https://antigravity.google/download 安装并运行 `agy` 登录）。

```bash
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/agy-for-codex-latest.tgz
agy-for-codex setup
agy-for-codex doctor
```

`setup` 执行内容：
- 在 `~/.codex/config.toml` 注册 `[mcp_servers.agy_for_codex]`
- 安装技能文档至 `~/.codex/skills/agy-for-codex/SKILL.md`
- 创建桌面/应用菜单启动入口（Windows 为 `ChatGPT (cdp)`，macOS/Linux 为 `Codex (Gemini)`，附带 `--remote-debugging-port=9229` 启动参数）

### 2. Antigravity → Codex (`codex-for-agy`)

```bash
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/codex-for-agy-latest.tgz
codex-for-agy install
codex-for-agy setup
```

`install` 执行内容：
- 部署插件至 `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver`
- 拉取并应用 `Agy Powertools` 补丁，写入 `local-fork.json` 更新重放钩子（追加 `--plugin-only` 可跳过 Powertools）

安装完成后重启 Antigravity 生效。

## CLI 参考

### `agy-for-codex`

```bash
agy-for-codex setup [--no-shortcut]     # 写入 MCP 配置、技能与系统快捷方式
agy-for-codex launch [--restart]        # 以 CDP 端口启动 Codex 并挂载后台宿主
agy-for-codex update [--check]          # 检查 GitHub Releases 并自动更新
agy-for-codex doctor                    # 诊断环境、路径、配置与端口状态
agy-for-codex uninstall [--purge]       # 移除配置与快捷方式（--purge 同时清理状态目录）
```

### `codex-for-agy`

```bash
codex-for-agy install [--plugin-only]   # 安装插件及 Powertools 补丁
codex-for-agy setup                     # 检查本地 Codex 可执行文件与登录状态
codex-for-agy update                    # 同步上游 Agy Powertools 并重放补丁
codex-for-agy uninstall [--with-powertools]
```

## 核心能力

### `agy-for-codex`
- **MCP 工具集**：向 Codex 暴露 `agy_run`、`agy_status`、`agy_steer`、`agy_cancel`、`agy_list`、`agy_set_config`、`agy_fork`，支持运行中插话纠偏与断线状态恢复。
- **权限审核流**：`auto` 模式自动放行；`default` / `accept-edits` / `plan` 模式挂起 `session/request_permission`，在 UI 弹出编号审批卡片并顺延等待超时。
- **原生界面集成**：以 Light-DOM 复用 Codex 主题变量，集成至右侧「打开」网格与「摘要」抽屉；支持中英文自动适配与手动切换、上下文缓存命中率统计、定时等待与后台任务输出查看。

### `codex-for-agy`
- **原生子智能体适配**：通过 `mod:codex-appserver` 直连本地 `codex app-server`，无中间代理层。
- **流式与会话控制**：支持 CDP WebSocket 实时推流、`turn/steer` 运行中纠偏、`thread/resume` 多轮续聊与级联删除。

## AI 代理安装指令

适用于支持终端工具的 AI 代理（Antigravity / Codex / Claude Code）：

```text
安装并配置 https://github.com/Nefelibata-D/Agy-Codex-Bridge（适配当前操作系统）：
1. 检查 Node.js (>=22)、codex、agy、git 可用性。
2. 确认需要安装的组件：agy-for-codex、codex-for-agy 或全部。
3. 安装 agy-for-codex：执行 npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/agy-for-codex-latest.tgz && agy-for-codex setup && agy-for-codex doctor。
4. 安装 codex-for-agy：执行 npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/codex-for-agy-latest.tgz && codex-for-agy install && codex-for-agy setup。
5. 禁止修改官方客户端安装目录（WindowsApps / .app / app.asar）。完成后输出检查结果。
```

## 数据目录与环境变量

`agy-for-codex` 运行时状态写入各平台标准用户目录，独立于安装包路径：

| 平台 | 状态目录 | Codex 配置目录 |
| :--- | :--- | :--- |
| Windows | `%LOCALAPPDATA%\agy-for-codex\` | `%USERPROFILE%\.codex\` |
| macOS | `~/Library/Application Support/agy-for-codex/` | `~/.codex/` |
| Linux | `${XDG_STATE_HOME:-~/.local/state}/agy-for-codex/` | `~/.codex/` |

| 变量 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `CODEX_DESKTOP_EXE` | Codex Desktop 可执行文件路径 | 自动探测 |
| `AGY_BIN` | `agy` CLI 可执行文件路径 | `agy` |
| `CODEX_CDP_PORT` | Codex CDP 监听端口 | `9229` |
| `AGY_CODEX_BROKER_PORT` | 本地 Broker HTTP 端口 | `18929` |
| `CODEX_HOME` | Codex 配置目录 | `~/.codex` |
| `GEMINI_HOME` | Antigravity 配置目录 | `~/.gemini` |
| `AGY_FOR_CODEX_STATE_DIR` | 自定义状态目录 | 见上表 |

## 源码开发

```bash
git clone https://github.com/Nefelibata-D/Agy-Codex-Bridge.git
cd Agy-Codex-Bridge

# 构建 agy-for-codex 前端并打包
pnpm --dir agy-for-codex/ui install
npm run build:agy-for-codex
npm run pack:agy-for-codex
```

## 致谢

- [WhiteBr1ck/agy-powertools](https://github.com/WhiteBr1ck/agy-powertools)：提供了 Antigravity 外部子智能体扩展底座与侧边工作区 UI 设计参考。

## License

[MIT](./LICENSE)

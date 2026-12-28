<div align="center">

# Agy-Codex-Bridge

**简体中文** | [English](./README.en.md)

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue.svg)](#安装)
[![License](https://img.shields.io/badge/license-MIT-lightgrey.svg)](./LICENSE)

</div>

在 Codex 里让 Gemini 帮忙，或在 Antigravity 里把任务交给 Codex。两个方向独立安装，只需选择你正在使用的客户端。

| 我想在… | 调用 | 安装指南 |
| --- | --- | --- |
| Codex | Gemini | [Codex → Gemini](#codex-to-gemini) · Codex Marketplace |
| Antigravity | Codex | [Gemini → Codex](#gemini-to-codex) · 伴生插件与 Agy Powertools |

## 安装

<a id="codex-to-gemini"></a>

### Codex → Gemini

**1. 准备环境**

安装 [Node.js](https://nodejs.org/) 22 或更高版本、Git 和 [Codex CLI](https://developers.openai.com/codex/cli/)。登录 Codex，确认终端能运行 `codex plugin --help`。另行安装 [Antigravity CLI](https://antigravity.google/download)，在终端运行一次 `agy` 完成登录。`agy --version` 只能确认命令可用。

**2. 在任意目录安装并检查插件**

```sh
codex plugin marketplace add Nefelibata-D/Agy-Codex-Bridge
codex plugin add agy-for-codex@agy-codex-bridge
codex plugin list --marketplace agy-codex-bridge
```

看到 `installed, enabled` 即表示插件已启用。Marketplace 包含 MCP、四个技能和预构建侧栏。无需克隆仓库、编译前端或运行全局 `agy-for-codex setup`。

**3. 在 Codex 新会话中检查环境**

> 用 `$gemini-setup` 检查 Gemini 插件环境。

只调用工具就到这里。需要 Codex Desktop 侧栏时，在聊天里再发「用 `$gemini-setup` 创建 CDP 侧栏启动器」。保存工作并完全退出桌面应用，用 Windows 的 **ChatGPT (cdp)** 或 macOS / Linux 的 **Codex (Gemini)** 重新打开。启动器会开启本地调试端口。

[查看技能、侧栏与卸载说明](./agy-for-codex/README.md)

<a id="gemini-to-codex"></a>

### Gemini → Codex

**1. 准备环境**

安装 Antigravity 桌面端、Node.js **22.13 或更高版本**、npm、Git 和 Codex CLI。在终端运行 `codex login` 登录 Codex。

**2. 在 PowerShell、Bash 或 Zsh 中全新安装**

> **版本兼容性** · `codex-for-agy` v1.1.0 的补丁与 Agy Powertools v2.20.27 冲突。全新安装时分两步安装伴生插件和已验证的 Powertools v2.20.26。每条命令成功后再执行下一条。

```sh
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/download/v1.1.0/codex-for-agy-1.1.0.tgz
codex-for-agy install --plugin-only
node "$(npm root -g)/codex-for-agy/scripts/update-powertools.mjs" --version 2.20.26
codex-for-agy doctor
```

`--plugin-only` 会注册并信任 Codex 适配器，开启外部子智能体。下一条命令下载 Powertools、应用补丁并运行测试。分步安装不会创建自动重放补丁的钩子，请保留已验证的 Powertools 版本。若之前已遇到补丁冲突，请先看[已有安装和故障排查](./codex-for-agy/README.md#已有安装和故障排查)。

**3. 检查结果，重启 Antigravity**

确认 `App Server`、`Companion Plugin` 和 `Agy Powertools` 都为 `OK`，两个 `Powertools Flags` 都为 `true`，且没有登录提示。完全退出并重新打开 Antigravity。

## 升级与其他安装方式

**Codex Marketplace** · 从 GitHub 安装时，在终端依次运行下面两条命令。若使用本地源码，先更新仓库，跳过第一条。

```sh
codex plugin marketplace upgrade agy-codex-bridge
codex plugin add agy-for-codex@agy-codex-bridge
```

- **旧版迁移** · 先完成旧任务并退出旧 Broker。若原来通过 npm 注册过 MCP，先用 `agy-for-codex uninstall` 移除全局注册，再安装 Marketplace 版。使用侧栏时重建一次启动器。详见[升级和侧栏刷新](./agy-for-codex/README.md#升级和侧栏刷新)。
- [Codex → Gemini 的本地源码和 npm 全局安装](./agy-for-codex/README.md#其他安装方式)
- [Gemini → Codex 的版本兼容性、更新与卸载](./codex-for-agy/README.md)

## 核心能力

### `agy-for-codex`
- **MCP 工具集**：`agy_run`、`agy_status`、`agy_wait`、`agy_permission`、`agy_steer`、`agy_cancel`、`agy_list` 和 `agy_logs` 均返回结构化结果。新任务需提供 `prompt`、`cwd` 和 `name`，续接任务沿用原目录。
- **权限审核流**：派发任务前确认权限模式。审批绑定 `taskId` 和 `permId`，桥接层自动审批仅限唯一的一次性允许选项。
- **原生界面集成**：以 Light-DOM 复用 Codex 主题变量，集成至右侧「打开」网格与「摘要」抽屉；支持中英文自动适配与手动切换、上下文缓存命中率统计、定时等待与后台任务输出查看。

### `codex-for-agy`
- **原生子智能体适配**：通过 `mod:codex-appserver` 直连本地 `codex app-server`，无中间代理层。
- **流式与会话控制**：支持 CDP WebSocket 实时推流、`turn/steer` 运行中纠偏、`thread/resume` 多轮续聊与级联删除。

## 让 AI 助手协助安装

将下面的提示发给有终端权限的助手，并保留你需要的方向。

> 按 https://github.com/Nefelibata-D/Agy-Codex-Bridge 的 README 安装「Codex → Gemini」或「Gemini → Codex」。先检查现有安装和依赖，已有 Marketplace 时跳过重复添加。按所选方向的版本要求安装并诊断。需要登录时由我操作。保留已有会话与客户端文件，报告实际版本和未通过的检查。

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

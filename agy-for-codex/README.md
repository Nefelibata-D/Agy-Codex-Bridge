# agy-for-codex

零侵入、跨平台（**Windows / macOS / Linux**）的 **Codex Desktop → Antigravity (`agy acp`) Gemini 子智能体桥接与原生集成 UI**。

## 核心能力
- **原生右侧面板与摘要集成**：零修改 Codex 安装包，通过原生 `--remote-debugging-port=9229` 以 Light-DOM 复用 Codex 全部原生 CSS 主题变量，在右侧「打开」入口与「摘要」抽屉中直接管理 Gemini 子智能体。
- **合规双向协作（MCP + ACP）**：通过官方 `agy acp`（JSON-RPC 2.0）与 Codex MCP（`agy_run` / `agy_status` / `agy_steer` / `agy_cancel` / `agy_list` / `agy_logs`）实现多轮对话、轻量进度监督、运行中插话纠偏与断线自动恢复。
- **交互式权限审核**：`Auto` 模式自动放行；非 `Auto` 模式（`Default` / `Accept edits` / `Plan`）遇到需确认操作时自动挂起并弹出 Antigravity 同款审核卡片（`1/2/3` 编号选项 + `确认 ↵`）。
- **状态持久化与级联清理**：会话与归属关系保存在系统标准用户数据目录，升级或重装包不会丢失；支持单条/批量级联清理 CLI 落盘会话。

---

## 安装与一键配置

### 前置依赖
- **Node.js >= 22**
- **Google Antigravity CLI (`agy`)（必需）**：需单独安装独立 CLI（仅安装 Antigravity 桌面客户端不包含 `agy`），从 https://antigravity.google/download 安装后在终端运行一次 `agy` 完成登录，并确认 `agy --version` 有输出
- **OpenAI Codex Desktop**

### 方式一：从压缩包（`.tgz`）全局安装（推荐分发方式）

```bash
# 1. 全局安装（压缩包已内置预构建 UI，零运行时依赖）
npm install -g ./agy-for-codex-1.0.0.tgz

# 2. 一键写入 ~/.codex/config.toml 并创建系统快捷方式
agy-for-codex setup

# 3. 检查环境与端口状态
agy-for-codex doctor
```

### 方式二：从源码目录本地安装

```bash
cd agy-for-codex
pnpm --dir ui install && npm run build:ui
npm link          # 注册全局命令 agy-for-codex
agy-for-codex setup
```

---

## 启动方式（Windows / macOS / Linux）

安装完 `agy-for-codex setup` 后，**不需要手动启动 MCP**（Codex 会按 `config.toml` 自动拉起 `mcp-server.mjs` 并自动守护后台 broker）：

| 平台 | 一键启动入口 | 命令行启动 |
| :--- | :--- | :--- |
| **Windows** | 桌面 / 开始菜单 **`ChatGPT (cdp)`** 快捷方式（无黑框） | `agy-for-codex launch` |
| **macOS** | `~/Applications/Codex (Gemini).app` | `agy-for-codex launch` |
| **Linux** | 应用菜单 **`Codex (Gemini)`**（`~/.local/share/applications/codex-gemini.desktop`） | `agy-for-codex launch` |

如需重启已打开但未带 CDP 端口的 Codex 窗口：

```bash
agy-for-codex launch --restart
```

---

## 目录与环境变量说明

所有运行时状态均存放在各操作系统标准用户目录，**不会写入安装目录**：

| 平台 | 运行时状态目录 (`tasks.json`) | Codex 配置 | Antigravity CLI 目录 |
| :--- | :--- | :--- | :--- |
| **Windows** | `%LOCALAPPDATA%\agy-for-codex\` | `%USERPROFILE%\.codex\config.toml` | `%USERPROFILE%\.gemini\antigravity-cli\` |
| **macOS** | `~/Library/Application Support/agy-for-codex/` | `~/.codex/config.toml` | `~/.gemini/antigravity-cli/` |
| **Linux** | `~/.local/state/agy-for-codex/` (`$XDG_STATE_HOME`) | `~/.codex/config.toml` | `~/.gemini/antigravity-cli/` |

可选环境变量覆盖：
- `CODEX_DESKTOP_EXE`：手动指定 Codex Desktop 可执行文件路径
- `CODEX_HOME`：自定义 Codex 配置目录（默认 `~/.codex`）
- `GEMINI_HOME`：自定义 Gemini 目录（默认 `~/.gemini`）
- `AGY_BIN`：手动指定 `agy` CLI 路径
- `AGY_FOR_CODEX_STATE_DIR`：自定义状态目录
- `AGY_FOR_CODEX_PROJECTS`：额外项目目录列表（用系统路径分隔符 `;` 或 `:` 分隔）
- `CODEX_CDP_PORT`（默认 `9229`） / `AGY_CODEX_BROKER_PORT`（默认 `18929`）

---

## 卸载

```bash
# 移除 ~/.codex/config.toml 中的 MCP 注册与系统快捷方式
agy-for-codex uninstall

# 如需同时清空运行时状态目录：
agy-for-codex uninstall --purge
```

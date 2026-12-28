# agy-for-codex

零侵入、跨平台（**Windows / macOS / Linux**）的 **Codex Desktop → Antigravity (`agy acp`) Gemini 子智能体桥接与原生集成 UI**。

## 核心能力
- **原生右侧面板与摘要集成**：零修改 Codex 安装包，通过原生 `--remote-debugging-port=9229` 以 Light-DOM 复用 Codex 全部原生 CSS 主题变量，在右侧「打开」入口与「摘要」抽屉中直接管理 Gemini 子智能体。
- **双向协作** 支持 `agy_run`、`agy_status`、`agy_wait`、`agy_permission`、`agy_steer`、`agy_cancel`、`agy_list`、`agy_logs` 八个 MCP 工具。
- **权限审批** 启动和续接任务前确认执行模式。桥接层只自动选择唯一的一次性允许选项，长期授权需要明确选择。
- **状态持久化与级联清理**：会话与归属关系保存在系统标准用户数据目录，升级或重装包不会丢失；支持单条/批量级联清理 CLI 落盘会话。

---

## 安装与一键配置

### 前置依赖
- **Node.js >= 22**
- **Google Antigravity CLI (`agy`)（必需）**：需单独安装独立 CLI（仅安装 Antigravity 桌面客户端不包含 `agy`），从 https://antigravity.google/download 安装后在终端运行一次 `agy` 完成登录，并确认 `agy --version` 有输出
- **OpenAI Codex Desktop**

### Codex Marketplace 安装

在仓库根目录执行以下命令。插件自带 MCP、三个任务技能、一个安装引导技能和预构建侧栏。无需再执行 npm 的 `setup`。

```sh
codex plugin marketplace add .
codex plugin add agy-for-codex@agy-codex-bridge
```

安装后从插件的设置入口启动引导，也可以直接输入「用 `$gemini-setup` 检查本机的 Gemini 插件」。引导通过 `agy_logs()` 分别检查 Node.js、CLI、配置目录、后台服务和侧栏连接。配置目录存在只表示本机已有配置，登录状态仍待确认。检查不会创建 Gemini 任务。

Marketplace 默认不创建桌面快捷方式。需要侧栏时，可以明确要求引导创建启动器，再用它启动 Codex Desktop。启动器会开启本地远程调试端口。仅使用 MCP 工具时无需连接侧栏。

| 需求 | 技能 |
| --- | --- |
| 让一个 Gemini 处理任务，或查询、续接、停止已有任务 | `$agy-for-codex` |
| 让 Gemini 在新会话里独立只读审查 | `$gemini-review` |
| 让多个 Gemini 分工并行处理独立任务 | `$gemini-parallel` |
| 检查插件环境或配置可选启动器 | `$gemini-setup` |

普通代码审查、Gemini API 咨询和检查插件源码本身都不应触发 Gemini 委派。

### 从压缩包（`.tgz`）全局安装

```bash
# 1. 全局安装（压缩包已内置预构建 UI，零运行时依赖）
npm install -g ./agy-for-codex-1.1.0.tgz

# 2. 注册全局 MCP、技能和 AGENTS.md 规则，并创建系统快捷方式（可加 --no-shortcut）
agy-for-codex setup

# 3. 检查环境与端口状态
agy-for-codex doctor
```

### 从源码目录本地安装

```bash
cd agy-for-codex
pnpm --dir ui install && npm run build:ui
npm link          # 注册全局命令 agy-for-codex
agy-for-codex setup
```

## MCP 调用约定

- 首次调用 `agy_run` 需要 `prompt`、绝对路径 `cwd` 和简短的 `name`，不再接受 `title`。续接只需 `taskId` 和 `prompt`，沿用原项目目录。
- 成功结果同时提供 `structuredContent` 和等价的 JSON 文本。单任务结果含 `taskId`、`status`、`turn`、`elapsedSec` 和 `event`。完成时读取 `output`，重复查询同一轮时检查 `alreadyDelivered`。
- `agy_wait` 和 `agy_list` 始终返回 `tasks` 数组。批量等待时逐项处理 `pendingQuestion` 和 `pendingPermission`。`timeout` 只结束等待，任务继续运行。
- `agy_permission` 需要 `taskId`、当前请求的 `permId` 和 `decision`。`optionId` 仅用于区分同类选项。遇到不匹配时保留待审批状态。
- 修改侧栏后，在 `agy-for-codex` 目录运行 `npm run build:ui`、`npm test` 和 `npm run verify:plugin`，并将 `ui/dist/index.html`、`ui/dist/assets/app.js`、`ui/dist/assets/app.css` 与源码一起提交。

### 开发时验证技能选择

在源码的 `agy-for-codex` 目录运行 `npm test`，检查引导行为、测试集结构和评分逻辑。该命令不会调用模型。要单独评估模型对技能和工具的选择，可以执行以下步骤。

1. 运行 `node scripts/eval-routing.mjs` 导出不含答案的中英文提示。
2. 只向评估者提供提示、插件技能与工具定义。逐题预测选择，不执行任务。将结果保存为 JSON 数组，每项包含 `id`、`skill`、`tool`（首个工具）。不调用插件时后两项填 `null`。按场景补充 `mode`、`wait`、`fresh`（是否新会话）、`count`（新任务数）和 `taskId`。
3. 运行 `node scripts/eval-routing.mjs observations.json` 与 `tests/skill-routing.json` 比对。漏答或选择错误时命令会列出对应题号并以非零状态退出。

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

## 升级和侧栏刷新

通过原安装渠道更新插件。Marketplace 版由 Codex 加载，npm 版使用新版本的压缩包重新安装。插件不再查询 GitHub、拉取代码或执行全局安装。侧栏的「关于与设置」显示正在运行的版本，并提供发布记录链接。

| 情况 | 处理方式 |
| --- | --- |
| 首次从旧版迁移 | 如果使用侧栏，请让 `$gemini-setup` 重新创建一次启动器。等旧任务结束后退出旧 Broker。旧版没有交接协议，完全退出应用后旧服务也可能继续运行。重启电脑可同时退出该服务。 |
| 新版 MCP 已加载，旧 Broker 支持交接 | 版本号升高时，MCP 在旧服务空闲后接管。CDP 可用时重新挂载 Gemini 侧栏，无需刷新 Codex 主窗口。 |
| 正在执行任务、等待审批或提问，或侧栏里有未发送的草稿 | 旧服务继续处理，待请求结束且草稿已发送或清空后自动重试交接。协议不兼容时，在原会话中完成旧任务。 |
| 只改了本地源码，或桌面仍在运行旧 MCP | 先更新 Marketplace 指向的文件并重新加载插件，必要时完全退出后再打开桌面应用。同版本覆盖不会触发 Broker 升级。 |
| 桌面启动时未开启 CDP | 保存工作并完全退出后，用 CDP 快捷方式重新打开。MCP 工具可独立使用。 |

快捷方式指向用户状态目录下的 `launcher/`，只负责启动桌面应用。可用 `agy_logs()` 核对 `pluginVersion`、`brokerVersion`、`brokerProtocol`、`brokerAction`、`cdpConnected` 和 `sidebarInjected`。最后一项表示脚本注入成功，界面是否可见还取决于桌面版本和面板状态。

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
- `AGY_FOR_CODEX_AUTO_SHORTCUT` 设为 `1` 时允许 MCP 启动时自动创建或更新快捷方式。默认不自动创建，设为 `0` 时也禁用引导的 `--shortcut-only` 操作。全局 npm 安装使用 `setup --no-shortcut` 跳过快捷方式。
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

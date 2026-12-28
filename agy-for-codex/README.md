# agy-for-codex

在 Codex 中调用 Gemini。插件通过 MCP 连接 `agy acp`，自带四个技能和预构建的 Codex Desktop 侧栏。[English quick start](../README.en.md#codex-to-gemini) · [反向安装](../codex-for-agy/README.md)

## 快速安装

**1. 准备环境**

安装 Node.js 22 或更高版本、Git 和 [Codex CLI](https://developers.openai.com/codex/cli/)。登录 Codex 并确认 `codex plugin --help` 可用。单独安装 [Antigravity CLI](https://antigravity.google/download)，在终端运行 `agy` 登录。`agy --version` 只能检查 CLI 是否可用。

**2. 在任意目录使用 Codex Marketplace 安装**

```sh
codex plugin marketplace add Nefelibata-D/Agy-Codex-Bridge
codex plugin add agy-for-codex@agy-codex-bridge
codex plugin list --marketplace agy-codex-bridge
```

确认插件状态为 `installed, enabled`。已添加过此市场时跳过第一条。只需一种安装渠道，重复运行 npm 版的 `setup` 会额外注册一个全局 MCP 服务。

**3. 在 Codex 新会话中发送以下消息**

> 用 `$gemini-setup` 检查 Gemini 插件环境。

引导会通过 `agy_logs()` 检查 Node.js、CLI、后台服务和侧栏连接。检查不会创建 Gemini 任务。已有配置目录不能证明登录有效。

如果需要侧栏，再发送「用 `$gemini-setup` 创建 CDP 侧栏启动器」。保存工作，完全退出 Codex Desktop，再用下表中的快捷方式重新打开。启动器会开启本地调试端口，默认端口为 `9229`。只用 MCP 时可跳过。

| 平台 | 启动器 |
| --- | --- |
| Windows | 桌面或开始菜单中的 `ChatGPT (cdp)` |
| macOS | `~/Applications/Codex (Gemini).app` |
| Linux | 应用菜单中的 `Codex (Gemini)` |

## 使用技能

侧栏新任务默认使用当前 Codex 会话的项目目录。悬停在项目名上可查看完整路径。手动选择只作用于当前草稿，切换项目或会话后会重置。未识别到目录时，请先打开项目或在下拉框中选择目录。续聊沿用原任务的工作目录。

Codex 自动启动 MCP 服务。使用侧栏时，可在右侧「打开」入口和「摘要」抽屉中查看任务。会话记录保存在用户状态目录，升级插件时保留。删除任务前请确认范围，侧栏支持级联清理关联的 CLI 会话。

| 需求 | 技能 |
| --- | --- |
| 让一个 Gemini 处理任务，或查询、续接、停止已有任务 | `$agy-for-codex` |
| 让 Gemini 在新会话里独立只读审查 | `$gemini-review` |
| 让多个 Gemini 分工并行处理独立任务 | `$gemini-parallel` |
| 检查插件环境或配置可选启动器 | `$gemini-setup` |

普通代码审查、Gemini API 咨询和检查插件源码本身都不应触发 Gemini 委派。

## 其他安装方式

### 本地源码作为 Marketplace 来源

仅适用于已下载完整仓库、希望从本机目录加载插件的开发者。在含有 `.agents/plugins/marketplace.json` 的**仓库根目录**执行，保留这个目录。GitHub 来源和本地来源共用同一个市场名，先用 `codex plugin marketplace list` 确认来源。

```sh
codex plugin marketplace add .
codex plugin add agy-for-codex@agy-codex-bridge
```

### npm 全局安装

仅在需要独立的 `agy-for-codex` 命令时选用。此方式会写入全局 MCP 配置、技能与 `AGENTS.md` 规则，并创建快捷方式。可用 `setup --no-shortcut` 跳过快捷方式。

```sh
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/agy-for-codex-latest.tgz
agy-for-codex setup
agy-for-codex doctor
```

全局版可用 `agy-for-codex launch` 启动桌面应用，保存工作后可用 `agy-for-codex launch --restart` 重启。Marketplace 版使用上面的启动器，无需安装全局 CLI。

## MCP 调用约定

- 工具包括 `agy_run`、`agy_status`、`agy_wait`、`agy_permission`、`agy_steer`、`agy_cancel`、`agy_list` 和 `agy_logs`。启动和续接任务前确认执行模式。自动审批仅限唯一的一次性允许选项，长期授权需要明确选择。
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

## 升级和侧栏刷新

从 GitHub 添加的 Marketplace 使用以下命令升级。本地来源先更新仓库，再只执行第二条。npm 全局版通过新版本压缩包重新安装。

```sh
codex plugin marketplace upgrade agy-codex-bridge
codex plugin add agy-for-codex@agy-codex-bridge
```

插件不再自行查询 GitHub 或安装更新。侧栏的「关于与设置」显示运行版本和发布记录链接。Codex 加载新 MCP 后才会开始后台服务交接。

从 npm 全局版迁移到 Marketplace 时，先等旧任务结束，运行 `agy-for-codex uninstall` 移除旧配置，再运行 `npm uninstall -g agy-for-codex`。不要加 `--purge`，以保留运行状态。

| 情况 | 处理方式 |
| --- | --- |
| 首次从旧版迁移 | 如果使用侧栏，请让 `$gemini-setup` 重新创建一次启动器。等旧任务结束后退出旧 Broker。旧版没有交接协议，完全退出应用后旧服务也可能继续运行。重启电脑可同时退出该服务。 |
| 新版 MCP 已加载，旧 Broker 支持交接 | 版本号升高时，MCP 在旧服务空闲后接管。CDP 可用时重新挂载 Gemini 侧栏，无需刷新 Codex 主窗口。 |
| 正在执行任务、等待审批或提问，或侧栏里有未发送的草稿 | 旧服务继续处理，待请求结束且草稿已发送或清空后自动重试交接。协议不兼容时，在原会话中完成旧任务。 |
| 只改了本地源码，或桌面仍在运行旧 MCP | 先更新 Marketplace 指向的文件并重新加载插件，必要时完全退出后再打开桌面应用。同版本覆盖不会触发 Broker 升级。 |
| 桌面启动时未开启 CDP | 保存工作并完全退出后，用 CDP 快捷方式重新打开。MCP 工具可独立使用。 |

快捷方式指向用户状态目录下的 `launcher/`，只负责启动桌面应用。可用 `agy_logs()` 核对 `pluginVersion`、`brokerVersion`、`brokerProtocol` 和 `brokerAction`。

### 找不到 Gemini 入口

打开右侧「新标签页 → 打开」，再用 `$gemini-setup` 检查。旧版缺少的字段表示尚未验证。

| 诊断结果 | 含义 |
| --- | --- |
| `cdpReachable=true`，`cdpConnected=false` | 调试端口可用，正在等待可识别的主窗口。多个主窗口同时打开时，请聚焦目标窗口。 |
| `cdpTargetRole=main`，`sidebarInjected=true` | 已在主窗口加载脚本。还需查看入口状态。 |
| `launcherState=waiting` | 等待打开右侧启动面板。 |
| `launcherState=visible` | 检测到可见的 Gemini 卡片。 |
| `launcherState=missing` | 已检测到启动面板，但卡片不可见。请反馈桌面端版本和上述诊断字段。 |

Broker 一次连接一个主窗口，连接后保持绑定。关闭该窗口或重新加载页面时会重新识别目标。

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
- `AGY_DEFAULT_CWD`：未检测到当前会话目录时使用的项目绝对路径
- `AGY_FOR_CODEX_PROJECTS`：在侧栏中额外列出的项目绝对路径（Windows 用 `;` 分隔，macOS 和 Linux 用 `:` 分隔）
- `CODEX_CDP_PORT`（默认 `9229`） / `AGY_CODEX_BROKER_PORT`（默认 `18929`）

---

## 卸载

**Marketplace 版**在任务结束后运行以下命令移除插件和缓存。单独创建的系统快捷方式可在确认不再使用后手动移除。

```sh
codex plugin remove agy-for-codex@agy-codex-bridge
```

**npm 全局版**先撤销全局配置和快捷方式，再卸载命令。默认保留运行状态。只有明确要删除任务记录等状态数据时，才在第一条命令末尾添加 `--purge`。

```sh
agy-for-codex uninstall
npm uninstall -g agy-for-codex
```

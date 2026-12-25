# Codex-Bridge 调研与架构梳理

> 基于 `openai/codex-plugin-cc`（`v1.0.6`，2026-07-07）源码、本机 `codex-cli 0.167.0` 导出的 `app-server` 协议定义，以及 Antigravity Plugin / Hooks 规范整理。

---

## 一、`codex app-server`（0.167.0）底层能力全貌

`codex app-server` 是 OpenAI Codex 的官方常驻后端（Rust 实现，位于 `openai/codex/codex-rs/app-server`），对外暴露双向 **JSON-RPC 2.0** 协议（支持 `stdio://`、`unix://`、`ws://IP:PORT`）。

通过本机 `codex app-server generate-ts --out .generated/app-server-types` 导出的最新协议包含三类消息：

### 1. Client → Server 请求（`ClientRequest`）
- **会话与线程生命周期**：
  - `initialize`：握手与能力协商
  - `thread/start` / `thread/resume` / `thread/fork` / `thread/revert` / `thread/archive` / `thread/delete`
  - `thread/list` / `thread/read` / `thread/turns/list` / `thread/items/list` / `thread/name/set`
  - `thread/compact/start`：上下文压缩
  - `thread/inject_items` / `thread/goal/set`：向线程注入上下文或目标
- **执行与控制（核心差异化能力）**：
  - `turn/start`：发起一轮 Agent 执行（支持指定 `model`、`effort`、`sandbox`、`approvalPolicy`、`cwd`）
  - **`turn/steer`**：**中途纠偏**——在 Codex 正在执行的 turn 中动态追加指令，不必打断重来
  - `turn/interrupt`：优雅中断当前正在跑的 turn
  - `review/start`：原生代码审查接口（支持未提交变更、对比基准分支等 `ReviewTarget`）
- **账号、模型与外部集成**：
  - `model/list`、`account/read`、`account/rateLimits/read`、`account/usage/read`、`getAuthStatus`
  - `externalAgentConfig/import`：外部 Agent 会话导入（`codex-plugin-cc` 的 `/codex:transfer` 依赖此接口）
  - `windowsSandbox/readiness`、`windowsSandbox/setupStart`：Windows 沙盒就绪检测与初始化
- **0.167.0 新增的原生守护进程子命令**：
  - `codex app-server daemon start|stop|restart|version`：官方内置的本地常驻 daemon 管理
  - `codex app-server proxy [--sock <path>]`：直接将 stdio 代理到运行中的 app-server control socket

### 2. Server → Client 反向请求（`ServerRequest`）
当 `approvalPolicy` 非 `"never"` 或 Codex 需要外部信息时，服务端会反向询问客户端：
- `item/commandExecution/requestApproval`：执行命令前请求审批
- `item/fileChange/requestApproval`：改文件前请求审批
- `item/permissions/requestApproval`：提权/额外权限请求
- `item/tool/requestUserInput`：向用户/上层 Agent 提问澄清
- `item/tool/call`：动态工具回调（`DynamicToolCallParams`，可让 Codex 反向调用宿主能力）

### 3. Server → Client 流式通知（`ServerNotification`）
覆盖完整执行过程：`turn/started`、`turn/completed`、`turn/diff/updated`、`turn/plan/updated`、`item/started`、`item/completed`、`item/agentMessage/delta`、`item/reasoning/summaryTextDelta`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`thread/tokenUsage/updated` 等。

---

## 二、官方 `openai/codex-plugin-cc` 功能结构拆解

`codex-plugin-cc` 采用**零第三方依赖的纯 Node.js ESM（`.mjs`）**，没有封装成 MCP Server，而是分成“底层通用运行时”和“Claude Code 宿主适配层”两层：

```text
codex-plugin-cc/plugins/codex/
├── scripts/                      # 【底层引擎，基本与宿主无关】
│   ├── codex-companion.mjs       # 统一 CLI 入口（setup / review / adversarial-review / task / status / result / cancel / transfer）
│   ├── app-server-broker.mjs     # 本地常驻 Broker（Windows 用 Named Pipe，Unix 用 Unix Socket）
│   ├── session-lifecycle-hook.mjs# SessionStart / SessionEnd 钩子
│   ├── stop-review-gate-hook.mjs # Stop 钩子（结束前强制 Codex 审查，BLOCK 则打回）
│   └── lib/
│       ├── app-server.mjs        # JSON-RPC 2.0 客户端（直连 spawn 或连 Broker）
│       ├── broker-endpoint.mjs   # 跨平台端点（win32 -> \\.\pipe\..., unix -> broker.sock）
│       ├── broker-lifecycle.mjs  # Broker 启动、复用与清理
│       ├── codex.mjs             # 业务封装：thread/turn/review 编排、进度提取、touchedFiles 汇总
│       ├── tracked-jobs.mjs      # 后台任务状态持久化与日志落盘
│       ├── job-control.mjs       # 任务查询、匹配、状态快照、取消
│       └── state.mjs / git.mjs / workspace.mjs / render.mjs / prompts.mjs
├── commands/                     # 【Claude Code 适配层】8 个斜杠命令
├── agents/codex-rescue.md        # 【Claude Code 适配层】轻量转发 Subagent
├── skills/                       # 【Prompt & 规则层】runtime 约定、结果呈现、GPT-5.4 提示词技巧
└── hooks/hooks.json              # 【Claude Code 适配层】SessionStart / SessionEnd / Stop
```

### 它的几个精妙设计
1. **常驻 Broker + 跨平台 IPC**：用 `app-server-broker.mjs` 持有唯一的 `codex app-server` 子进程，Windows 走 `\\.\pipe\...` 命名管道，Unix 走 `.sock`。多个 CLI 调用可以复用连接，且专门允许 `turn/interrupt` 在流式执行期间“插队”取消任务。
2. **后台 Detached Worker + 磁盘状态/日志**：长耗时任务（如 multi-file review 或复杂 debug）直接 detach 出后台 worker，立即返回 `jobId`，主 Agent 不被卡死、不触发工具超时；随时通过 `status` / `result` / `cancel` 管理。
3. **严格的职责边界（`codex-result-handling`）**：
   - Review 结果必须按严重程度展示，带准确文件路径和行号，**严禁宿主自动改代码**，必须停下来问用户改哪些。
   - Rescue 子 Agent 只是“薄转发器”，不自己读代码/抢活干，把任务原汁原味（或仅做 prompt 精炼）交给 Codex，失败就如实报错不自己瞎补。
4. **Stop Review Gate 闭环**：在 `Stop` 钩子里触发一次只读审查，要求 Codex 首行输出 `ALLOW:` 或 `BLOCK:`，一旦 `BLOCK:` 就阻止主 Agent 结束对话，逼着主 Agent 把问题修完。

### 官方版本目前的局限（我们正好可以超越的点）
- **未利用 `turn/steer`**：官方只接了 `turn/start` 和 `turn/interrupt`，任务跑偏了只能取消重来，不能中途纠偏。
- **不支持交互式审批透传**：官方默认 `approvalPolicy: "never"`（读模式配 `read-only` 沙盒，写模式配 `workspace-write`），没有把 `ServerRequest`（命令审批/文件审批/提问）透传给上层。
- **单活串行 Broker**：`app-server-broker.mjs` 同一时间只允许一个 `activeStreamSocket` 在跑，不支持多任务并发路由（其实完全可以按 `threadId` 多路复用）。
- **无 MCP 备选入口**：纯 CLI + Skill 很轻，但如果要同时支持没有自定义插件机制的 Gemini 客户端，缺少可选的瘦 MCP 封装。

---

## 三、移植到 Gemini / Antigravity 的对齐分析

Antigravity 原生支持 `plugins/<name>/` 插件打包（包含 `plugin.json`、`skills/`、`rules/`、`hooks.json`、`mcp_config.json`），和 Claude Code 的能力映射非常顺滑：

| 能力维度 | Claude Code (`codex-plugin-cc`) | Antigravity 原生对应 | 适配要点 |
| :--- | :--- | :--- | :--- |
| **插件包** | `.claude-plugin/plugin.json` | `plugin.json`（位于插件根目录） | 放入 `~/.gemini/config/plugins/codex-bridge/` 或项目 `.agents/plugins/` |
| **调用入口** | `commands/*.md` + `agents/codex-rescue.md` | `skills/codex-bridge/SKILL.md` + `rules/AGENTS.md` | Progressive Disclosure 按需加载，不占常驻上下文；也可在需要时由主 Agent 走 `invoke_subagent` 隔离上下文 |
| **后台任务** | Detached worker + `status`/`result`/`cancel` | 复用同款 worker + Antigravity 后台任务/命令行 | 兼容 Windows 沙盒（注意 `codex` 网络访问与 `BypassSandbox` 边界） |
| **Review Gate** | `Stop` hook 返回 `{"decision":"block","reason":...}` | `Stop` hook 返回 `{"decision":"continue","reason":...}` | Antigravity 原生支持 `continuationActive` 字段防止无限循环，且 `hooks.json` 必须放在插件根目录 |
| **会话环境** | `SessionStart` / `SessionEnd` | `SessionStart`（支持 `injectSteps`） | 注意 Antigravity 暂无 `SessionEnd`，Broker 可做空闲自动退出（idle timeout） |
| **通用兼容** | 无 | 可选的极简 `mcp_config.json`（只暴露 3~4 个核心工具） | 如需同时给 Gemini CLI 或其他 MCP 客户端使用，可共用同一套核心引擎 |

---

## 四、建议我们可以优先尝试的功能清单（分阶段）

### Phase 1：最小可用内核（MVP）——先跑通、测通 Windows 链路
1. **精简版 `codex-bridge` CLI（Node.js `.mjs`，零依赖）**：
   - 支持 `setup`（检查 `codex` 版本、登录态、Windows 沙盒状态）
   - 支持 `review`（调用原生 `review/start`，支持 `--base <ref>` / `--uncommitted`）和 `adversarial-review`（可自定义审查重点的挑战式审查）
   - 支持 `run` / `task`（调用 `thread/start` / `thread/resume` + `turn/start`，支持 `--write`、`--model`、`--effort`、`--resume`）
   - 支持 `--background` + `status` / `result` / `cancel`
2. **Antigravity Skill（`skills/codex-bridge/SKILL.md`）**：
   - 教会 Gemini 什么时候该调 Codex（复杂根因排查、第二视角 Code Review、跨模型对拍、重型修改委托）、怎么传参、以及严格的结果展示纪律（Review 后停下等用户确认）。
   - 顺便吸收 `gpt-5-4-prompting` 的提示词约束技巧。

### Phase 2：超越官方版的核心体验升级
3. **`turn/steer` 中途纠偏（`codex-bridge steer <jobId> "<补充指令>"`）**：
   - 当 Codex 在后台跑偏时，Gemini 看到 `status` 里的进度日志，可以直接发 `turn/steer` 把它拉回正轨，不用杀掉重跑。
4. **多路复用 Broker（按 `threadId` 路由）+ 空闲自动退出**：
   - 解决官方 Broker 单流阻塞问题，支持并行派发多个 Codex 任务（比如同时一个做 Review、一个查 Bug），且在无任务超时后自动清理进程，不依赖 `SessionEnd` hook。
5. **可选的 `Stop` Review Gate Hook（默认关闭，按需开启）**：
   - 适配 Antigravity `Stop` hook 的 `{"decision": "continue", "reason": "..."}` 与 `continuationActive` 防循环机制。

### Phase 3：跨客户端与高级玩法（可选）
6. **轻量 MCP 薄壳**：复用 Phase 1/2 的核心引擎，仅暴露 `codex_run` / `codex_review` / `codex_status` / `codex_steer` 等极简工具，让 Gemini CLI 或其他客户端也能零成本复用。
7. **双向交互（`ServerRequest` 透传）**：探索把 Codex 的 `requestUserInput` 或审批请求暂停并回传给 Gemini 决策，实现真正的双 Agent 协作闭环。
8. **Antigravity → Codex 会话交接（`transfer`）**：把 Antigravity 的 `transcript.jsonl` 摘要/转换后导入新 Codex 线程，打印 `codex resume <threadId>`，方便无缝切到 Codex TUI/App 接管。

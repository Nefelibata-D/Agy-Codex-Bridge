# codex-for-agy

在 Antigravity 中把任务交给 Codex。伴生插件通过 Agy Powertools 的 `mod:codex-appserver` 适配器连接本机 `codex app-server`。[English quick start](../README.en.md#gemini-to-codex) · [反向安装](../agy-for-codex/README.md)

## 全新安装

**1. 准备环境**

安装 Antigravity 桌面端、[Node.js](https://nodejs.org/) **22.13 或更高版本**、npm、Git 和 [Codex CLI](https://developers.openai.com/codex/cli/)。在终端运行 `codex login` 登录。完整安装需要 Git 下载 Powertools 并应用补丁。

**2. 在 PowerShell、Bash 或 Zsh 中执行**

`codex-for-agy` v1.1.0 的补丁基于 Powertools v2.20.26。上游 [v2.20.27 中的探测超时变更](https://github.com/WhiteBr1ck/agy-powertools/commit/b2aa7e176938ebe129b02810c569de1a9c69ec8d) 会引发补丁冲突。直接运行 `codex-for-agy install` 会跟随上游主分支。首次安装请按以下顺序指定已验证的版本，任一步失败就先停下检查。

```sh
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/download/v1.1.0/codex-for-agy-1.1.0.tgz
codex-for-agy install --plugin-only
node "$(npm root -g)/codex-for-agy/scripts/update-powertools.mjs" --version 2.20.26
codex-for-agy doctor
```

- `install --plugin-only` 将伴生插件安装到 `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver`，开启外部子智能体并将该适配器加入信任列表。未设置工作目标和权限时，默认使用 `mod:codex-appserver::default` 和 `workspace-write`。如需自行管理这些设置，可在该命令末尾添加 `--no-configure`。
- `update-powertools.mjs` 下载指定版本、应用补丁、运行语法检查和伴生插件测试，再安装 Powertools。确认输出显示已在 `v2.20.26` 上应用补丁并安装成功。
- 这种分步安装不会创建完整安装流程中的 `local-fork.json` 自动重放钩子。请先保持 Powertools 版本不变，单独升级上游可能覆盖补丁。

**3. 检查结果并重启 Antigravity**

`codex-for-agy doctor` 和 `codex-for-agy setup` 执行相同的诊断。逐项检查输出，最后完全退出并重新打开 Antigravity。

| 检查项 | 预期结果 |
| --- | --- |
| `Codex CLI`、`App Server` | 都显示 `OK`，表明本机 CLI 可用且握手成功 |
| `Account` 或 `Auth` | 已识别账号或认证方式，未提示 `LOGIN REQUIRED` |
| `Companion Plugin`、`Agy Powertools` | 都显示 `OK`，表示检测到了对应文件或目录 |
| `Powertools Flags` | `externalSubagents=true, trustedAdapter=true` |

诊断不会派发任务，也不会验证补丁内容。可以在 Antigravity 中明确让 Gemini 请 Codex 只读查看一个项目文件，确认实际委派和回传。

## 已有安装和故障排查

- **已有正常安装** · 先运行 `codex-for-agy doctor`。仅需同步伴生插件、已有兼容补丁时，可使用 `codex-for-agy install --plugin-only`。这条命令也会配置开关，除非同时指定 `--no-configure`。
- **首次安装出现 `Failed to apply`** · 失败可能留下未打补丁的 Git 工作区。重跑时脚本会对已有工作区执行 rebase，无法保证重新应用补丁。运行 `npm root -g`，在输出目录的 `codex-for-agy` 下确认 `agy-powertools` 是此次失败创建的副本。将该副本改名备份，再从上面的 `node` 命令开始执行。保留原有开发仓库和 `~/.gemini` 下的用户数据。
- **找不到全局命令** · 从源码维护的安装可在仓库根目录运行 `node codex-for-agy/bin/codex-for-agy.mjs doctor` 检查。无需为了诊断额外安装一份全局包。

## 更新和卸载

- `codex-for-agy update --check` 仅检查桥接包版本。`codex-for-agy update` 会安装可用的新版本，在桥接包已是最新版时也可能拉取 Powertools 上游。请先确认目标版本与补丁兼容。
- `codex-for-agy uninstall --dry-run` 预览卸载。默认卸载会移除伴生插件、补丁重放钩子和相关信任设置，保留 Powertools。若同时卸载由该包管理的 Powertools，在下面第一条命令末尾加上 `--with-powertools`。

```sh
codex-for-agy uninstall
npm uninstall -g codex-for-agy
```

# codex-for-agy

在 Antigravity 中把任务交给 Codex。伴生插件通过 Agy Powertools 的 `mod:codex-appserver` 适配器连接本机 `codex app-server`。[English quick start](../README.en.md#gemini-to-codex) · [反向安装](../agy-for-codex/README.md)

## 全新安装

**1. 准备环境**

安装 Antigravity 桌面端、[Node.js](https://nodejs.org/) **22.13 或更高版本**、npm、Git 和 [Codex CLI](https://developers.openai.com/codex/cli/)。在终端运行 `codex login` 登录。完整安装需要 Git 下载 Powertools 并应用补丁。

**2. 在 PowerShell、Bash 或 Zsh 中执行**

`codex-for-agy` v1.1.3 的补丁已在 Agy Powertools `v2.20.27` 上验证。直接执行完整安装即可。若上游版本与补丁不兼容，脚本会中止安装，清理新建的副本或回滚已有副本。

```sh
npm install -g https://github.com/Nefelibata-D/Agy-Codex-Bridge/releases/latest/download/codex-for-agy-latest.tgz
codex-for-agy install
codex-for-agy doctor
```

- `codex-for-agy install` 会将伴生插件安装到 `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver`，开启外部子智能体并将适配器加入信任列表，然后拉取 Powertools、应用补丁、运行语法检查和伴生插件测试，并写入 `local-fork.json` 自动重放钩子。
- 若本机已安装兼容的 Powertools、仅需同步伴生插件，可使用 `codex-for-agy install --plugin-only`（追加 `--no-configure` 可跳过自动写入开关）。
- 如需锁定特定 Powertools 版本，可运行 `node "$(npm root -g)/codex-for-agy/scripts/update-powertools.mjs" --version 2.20.27`。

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
- **首次安装出现补丁不兼容** · 新版脚本会在失败时自动清理临时克隆目录并中止。如果此前使用旧版安装器留下了未打补丁的 `agy-powertools` 目录，运行 `npm root -g`，在输出目录的 `codex-for-agy` 下将该目录改名备份后再重新安装即可。
- **找不到全局命令** · 从源码维护的安装可在仓库根目录运行 `node codex-for-agy/bin/codex-for-agy.mjs doctor` 检查。无需为了诊断额外安装一份全局包。

## 更新和卸载

- **面板更新** · 在 Antigravity 的 Codex Bridge 卡片中点击 **Check** 检查已安装版本。发现新版后点击 **Update** 更新伴生插件。如果提示 Powertools 补丁待安装，再用下面的终端命令完成更新，最后重启 Antigravity。
- **终端更新** · `codex-for-agy update --check` 只检查版本。`codex-for-agy update` 更新伴生插件，并在补丁有变化时重放补丁。即使伴生插件已是最新版，也会处理待安装的补丁。源码安装请在仓库根目录运行 `node codex-for-agy/bin/codex-for-agy.mjs update`。
- **旧版按钮报错** · 若点击 Check 出现 `spawn is not defined`，旧版 Powertools 无法启动更新程序。请先从终端完成更新并重启 Antigravity。单独更新 Powertools 可用 `codex-for-agy update --powertools-only`。
- `codex-for-agy uninstall --dry-run` 预览卸载。默认卸载会移除伴生插件、补丁重放钩子和相关信任设置，保留 Powertools。若同时卸载由该包管理的 Powertools，在下面第一条命令末尾加上 `--with-powertools`。

```sh
codex-for-agy uninstall
npm uninstall -g codex-for-agy
```

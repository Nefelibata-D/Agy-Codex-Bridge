#!/usr/bin/env node
/**
 * Clean uninstaller for Codex-Bridge.
 *
 * Removes:
 * - `~/.gemini/antigravity/plugin_data/agy-powertools/local-fork.json` (auto-update rebase hook)
 * - `~/.gemini/config/plugins/agy-powertools-mods-codex-appserver` (Codex-Bridge companion plugin)
 *
 * Optional flags:
 * - `--with-powertools`: also run `agy-powertools/scripts/uninstall.mjs` to uninstall Agy Powertools
 * - `--home <dir>`: override target user home directory
 * - `--dry-run`: preview actions without deleting files
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = { withPowertools: false, dryRun: false, home: os.homedir() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--with-powertools") out.withPowertools = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--home" && i + 1 < argv.length) out.home = path.resolve(argv[++i]);
  }
  return out;
}

function removePath(targetPath, label, dryRun) {
  if (!fs.existsSync(targetPath)) {
    console.log(`  - [跳过] ${label} 不存在: ${targetPath}`);
    return false;
  }
  if (dryRun) {
    console.log(`  - [预览删除] ${label}: ${targetPath}`);
    return true;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
  console.log(`  - [已删除] ${label}: ${targetPath}`);
  return true;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const localForkPath = path.join(
    opts.home,
    ".gemini",
    "antigravity",
    "plugin_data",
    "agy-powertools",
    "local-fork.json"
  );
  const patchStatePath = path.join(
    opts.home,
    ".gemini",
    "antigravity",
    "plugin_data",
    "agy-powertools",
    "codex-bridge-patch-state.json"
  );
  const pluginDir = path.join(
    opts.home,
    ".gemini",
    "config",
    "plugins",
    "agy-powertools-mods-codex-appserver"
  );

  console.log(`Codex-Bridge 卸载${opts.dryRun ? "（预览模式）" : ""}:`);
  removePath(localForkPath, "Powertools 自动更新重放钩子 (local-fork.json)", opts.dryRun);
  removePath(patchStatePath, "Powertools 补丁状态记录 (codex-bridge-patch-state.json)", opts.dryRun);
  removePath(pluginDir, "Codex-Bridge 伴生插件目录", opts.dryRun);

  const settingsPath = path.join(opts.home, ".gemini", "antigravity", "plugin_data", "agy-powertools", "settings.json");
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      const modId = "agy-powertools-mods-codex-appserver";
      let changed = false;
      if (Array.isArray(parsed.trustedCompanionAdapters) && parsed.trustedCompanionAdapters.includes(modId)) {
        parsed.trustedCompanionAdapters = parsed.trustedCompanionAdapters.filter((id) => id !== modId);
        changed = true;
      }
      if (typeof parsed.externalWorkerTarget === "string" && parsed.externalWorkerTarget.startsWith("mod:codex-appserver")) {
        parsed.externalWorkerTarget = "";
        changed = true;
      }
      if (changed) {
        if (opts.dryRun) {
          console.log(`  - [预览清理] Powertools 设置中的 Codex App-Server 信任项与默认目标: ${settingsPath}`);
        } else {
          fs.writeFileSync(settingsPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
          console.log(`  - [已清理] Powertools 设置中的 Codex App-Server 信任项与默认目标: ${settingsPath}`);
        }
      }
    } catch {
      // ignore malformed settings.json
    }
  }

  if (opts.withPowertools) {
    const ptUninstall = path.join(BRIDGE_ROOT, "agy-powertools", "scripts", "uninstall.mjs");
    if (fs.existsSync(ptUninstall)) {
      if (opts.dryRun) {
        console.log(`  - [预览执行] node ${ptUninstall} --home ${opts.home}`);
      } else {
        console.log("\n==> 正在卸载 Agy Powertools...");
        const res = spawnSync(process.execPath, [ptUninstall, "--home", opts.home], {
          cwd: path.join(BRIDGE_ROOT, "agy-powertools"),
          stdio: "inherit",
          windowsHide: true
        });
        if (res.status !== 0) {
          throw new Error(`Agy Powertools 卸载失败（退出码 ${res.status}）`);
        }
      }
    } else {
      console.log("  - [跳过] 未找到 agy-powertools/scripts/uninstall.mjs");
    }
  }

  console.log("\n卸载完成！请重新打开 Antigravity 生效。");
  if (!opts.withPowertools) {
    console.log("提示：自动更新钩子已清除，下次 Agy Powertools 更新时会自动恢复为官方原版（或加 --with-powertools 一并卸载）。");
  }
}

try {
  main();
} catch (err) {
  console.error(`\n卸载失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

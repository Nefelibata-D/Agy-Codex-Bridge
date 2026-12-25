#!/usr/bin/env node
/**
 * Cross-platform zero-hardcode installer for Codex-Bridge.
 *
 * Automatically detects:
 * - Current user home directory & Antigravity plugin paths
 * - Local OpenAI Codex binary (Codex Desktop bundle, npm vendor exe, or PATH)
 * - Current repository location (for self-rebasing Powertools auto-updates)
 *
 * Usage:
 *   node scripts/install.mjs                 # Install Codex-Bridge plugin + patched Agy Powertools
 *   node scripts/install.mjs --plugin-only   # Install Codex-Bridge companion plugin only
 *   node scripts/install.mjs --skip-fetch    # Skip git fetch when rebasing existing agy-powertools clone
 *   node scripts/install.mjs --home <dir>    # Override target user home directory
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { binaryAvailable, resolveCodexBinary } from "./lib/process.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ROOT = path.resolve(__dirname, "..");

function parseArgs(argv) {
  const out = { pluginOnly: false, skipFetch: false, noConfigure: false, home: os.homedir() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--plugin-only") out.pluginOnly = true;
    else if (a === "--skip-fetch") out.skipFetch = true;
    else if (a === "--no-configure") out.noConfigure = true;
    else if (a === "--home" && i + 1 < argv.length) out.home = path.resolve(argv[++i]);
  }
  return out;
}

function configurePowertoolsSettings(home) {
  const settingsPath = path.join(home, ".gemini", "antigravity", "plugin_data", "agy-powertools", "settings.json");
  let existing = {};
  if (fs.existsSync(settingsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = parsed;
      }
    } catch {
      console.log(`  - [警告] 无法解析现有 ${settingsPath}，跳过自动开关配置`);
      return;
    }
  }
  const modId = "agy-powertools-mods-codex-appserver";
  const trusted = Array.isArray(existing.trustedCompanionAdapters)
    ? [...existing.trustedCompanionAdapters]
    : [];
  if (!trusted.includes(modId)) {
    trusted.push(modId);
  }
  const next = {
    ...existing,
    externalSubagents: true,
    trustedCompanionAdapters: trusted,
    ...(existing.externalWorkerTarget ? {} : { externalWorkerTarget: "mod:codex-appserver::default" }),
    ...(existing.externalPermission ? {} : { externalPermission: "workspace-write" })
  };
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  console.log(`\n==> 已自动配置 Powertools 开关: ${settingsPath}`);
  console.log(`  - externalSubagents: true`);
  console.log(`  - trustedCompanionAdapters: +${modId}`);
  console.log(`  - externalWorkerTarget: ${next.externalWorkerTarget}`);
}

function runStep(label, cmd, args, cwd) {
  console.log(`\n==> ${label}`);
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit", windowsHide: true });
  if (res.status !== 0) {
    throw new Error(`${label} 失败（退出码 ${res.status}）`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const [major, minor] = process.versions.node.split(".").map(Number);

  console.log("Codex-Bridge 环境检测:");
  console.log(`  - Node.js: ${process.versions.node}`);
  console.log(`  - Home:    ${opts.home}`);
  console.log(`  - Repo:    ${BRIDGE_ROOT}`);

  const codexBin = resolveCodexBinary();
  const codexProbe = binaryAvailable(codexBin.command, ["--version"], { shell: !codexBin.directExe });
  if (codexProbe.available) {
    console.log(`  - Codex:   ${codexProbe.detail} (${codexBin.command})`);
  } else {
    console.log("  - Codex:   未检测到（安装仍可继续，使用前请先安装并执行 codex login）");
  }

  // 1. Sync Codex-Bridge companion plugin
  const pluginTarget = path.join(opts.home, ".gemini", "config", "plugins", "agy-powertools-mods-codex-appserver");
  runStep(
    "安装 Codex-Bridge 伴生插件",
    process.execPath,
    [path.join(BRIDGE_ROOT, "scripts", "sync-plugin.mjs"), "--target", pluginTarget],
    BRIDGE_ROOT
  );

  if (opts.pluginOnly) {
    if (!opts.noConfigure) {
      configurePowertoolsSettings(opts.home);
    }
    console.log("\n已完成 Codex-Bridge 插件安装（未改动 Agy Powertools）。");
    console.log("重新打开 Antigravity 即可直接使用 mod:codex-appserver。");
    return;
  }

  // 2. Pre-configure Powertools settings BEFORE installing Powertools so its installer
  //    immediately syncs optional external-subagent assets (mcp_config.json, hooks.json, SKILL.md).
  if (!opts.noConfigure) {
    configurePowertoolsSettings(opts.home);
  }

  // 3. Patch & install Agy Powertools
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error(`安装 Agy Powertools 补丁需要 Node.js >= 22.13（当前为 ${process.versions.node}），或改用 --plugin-only。`);
  }

  const updaterScript = path.join(BRIDGE_ROOT, "scripts", "update-powertools.mjs");
  const updateArgs = [updaterScript, "--home", opts.home];
  if (opts.skipFetch) updateArgs.push("--skip-fetch");
  runStep("拉取并安装带补丁的 Agy Powertools", process.execPath, updateArgs, BRIDGE_ROOT);

  // 4. Dynamically register local-fork.json (zero hardcoded paths)
  const localForkPath = path.join(
    opts.home,
    ".gemini",
    "antigravity",
    "plugin_data",
    "agy-powertools",
    "local-fork.json"
  );
  fs.mkdirSync(path.dirname(localForkPath), { recursive: true });
  fs.writeFileSync(
    localForkPath,
    `${JSON.stringify({ enabled: true, updaterScript }, null, 2)}\n`,
    "utf8"
  );
  console.log(`\n==> 已写入自动更新重放钩子: ${localForkPath}`);

  console.log("\n全部安装完成！重新打开 Antigravity 即可直接让 Gemini 委派任务给 Codex（无需手动翻设置开开关）。");
}

try {
  main();
} catch (err) {
  console.error(`\n安装失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

#!/usr/bin/env node
/**
 * Sync upstream `WhiteBr1ck/agy-powertools`, apply/rebase our `codex-bridge-patch`,
 * run syntax & companion tests, refresh `patches/agy-powertools.patch`, and install locally.
 *
 * Works both on fresh machines (auto-clones upstream and applies `patches/agy-powertools.patch`)
 * and on existing setups (rebases `codex-bridge-patch` onto upstream).
 * Also invoked automatically by our patched `update-manager.mjs` via `local-fork.json`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ROOT = path.resolve(__dirname, "..");
const LOCAL_PT_DIR = path.join(BRIDGE_ROOT, "agy-powertools");
const MONOREPO_PT_DIR = path.resolve(BRIDGE_ROOT, "..", "agy-powertools");
const PT_DIR = fs.existsSync(path.join(LOCAL_PT_DIR, ".git"))
  ? LOCAL_PT_DIR
  : fs.existsSync(path.join(MONOREPO_PT_DIR, ".git"))
    ? MONOREPO_PT_DIR
    : LOCAL_PT_DIR;
const PATCH_FILE = path.join(BRIDGE_ROOT, "patches", "agy-powertools.patch");
const UPSTREAM_REPO = "https://github.com/WhiteBr1ck/agy-powertools.git";
const PATCH_BRANCH = "codex-bridge-patch";

const CHECK_FILES = [
  "lib/companion-mods.mjs",
  "lib/companion-adapter-bridge.mjs",
  "lib/external-agent.mjs",
  "lib/native-host.mjs",
  "lib/native-ui.js",
  "lib/native-panels.js",
  "lib/update-manager.mjs",
  "scripts/external-agent-mcp.mjs"
];

function parseArgs(argv) {
  const out = { version: "", home: "", skipFetch: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--version" && i + 1 < argv.length) out.version = argv[++i];
    else if (a === "--home" && i + 1 < argv.length) out.home = argv[++i];
    else if (a === "--skip-fetch") out.skipFetch = true;
    else if (a === "--dry-run") out.dryRun = true;
  }
  return out;
}

function run(cmd, args, cwd, { allowFail = false } = {}) {
  const res = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  if (res.status !== 0 && !allowFail) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`${cmd} ${args.join(" ")} failed (code ${res.status}): ${detail}`);
  }
  return res;
}

function resolveTargetRef(version) {
  if (version) {
    const tag = `v${version.replace(/^v/i, "")}`;
    const hasTag = run("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], PT_DIR, { allowFail: true });
    if (hasTag.status === 0) return tag;
  }
  return "origin/main";
}

function bootstrapFreshClone(opts) {
  if (!fs.existsSync(PATCH_FILE)) {
    throw new Error(`Patch file not found: ${PATCH_FILE}`);
  }
  console.log(`[powertools:update] Cloning upstream agy-powertools into ${PT_DIR}...`);
  run("git", ["clone", UPSTREAM_REPO, PT_DIR], BRIDGE_ROOT);

  const targetRef = resolveTargetRef(opts.version);
  run("git", ["checkout", "-B", PATCH_BRANCH, targetRef], PT_DIR);

  console.log(`[powertools:update] Applying ${path.basename(PATCH_FILE)} onto ${targetRef}...`);
  const apply = run("git", ["apply", "--3way", "--whitespace=nowarn", PATCH_FILE], PT_DIR, { allowFail: true });
  if (apply.status !== 0) {
    run("git", ["reset", "--hard", targetRef], PT_DIR, { allowFail: true });
    throw new Error(
      `Failed to apply ${PATCH_FILE} onto ${targetRef}:\n${(apply.stderr || apply.stdout || "").trim()}`
    );
  }
  run("git", ["add", "-A"], PT_DIR);
  run(
    "git",
    [
      "-c", "user.name=Codex-Bridge",
      "-c", "user.email=codex-bridge@local",
      "commit", "-m", "feat(codex-bridge): apply local powertools patch"
    ],
    PT_DIR
  );
  return targetRef;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let targetRef = "origin/main";

  if (!fs.existsSync(path.join(PT_DIR, ".git"))) {
    targetRef = bootstrapFreshClone(opts);
  } else {
    const dirty = run("git", ["status", "--porcelain"], PT_DIR).stdout.trim();
    if (dirty) {
      throw new Error("agy-powertools 工作区有未提交改动，已中止自动更新以免覆盖本地修改。请先提交或暂存。");
    }

    if (!opts.skipFetch) {
      console.log("[powertools:update] Fetching upstream origin...");
      run("git", ["fetch", "origin", "--tags"], PT_DIR);
    }

    targetRef = resolveTargetRef(opts.version);
    console.log(`[powertools:update] Rebasing local patch onto ${targetRef}...`);
    const rebase = run("git", ["rebase", targetRef], PT_DIR, { allowFail: true });
    if (rebase.status !== 0) {
      run("git", ["rebase", "--abort"], PT_DIR, { allowFail: true });
      throw new Error(
        `上游 ${targetRef} 与本地补丁存在代码冲突，已自动回滚 rebase（当前已安装版本不受影响）。\n` +
        `请手动在 ${PT_DIR} 中执行 git rebase ${targetRef} 解决冲突后运行 npm run powertools:update。`
      );
    }
  }

  console.log("[powertools:update] Running syntax & companion tests...");
  for (const rel of CHECK_FILES) {
    run(process.execPath, ["--check", rel], PT_DIR);
  }
  run(process.execPath, ["--test", "tests/companion-adapter.test.mjs", "tests/companion-mods.test.mjs", "tests/external-parent-message.test.mjs"], PT_DIR);

  const diffRes = run("git", ["diff", `${targetRef}..HEAD`], PT_DIR);
  fs.mkdirSync(path.dirname(PATCH_FILE), { recursive: true });
  fs.writeFileSync(PATCH_FILE, diffRes.stdout, "utf8");
  console.log(`[powertools:update] Updated patch backup -> ${PATCH_FILE}`);

  if (opts.dryRun) {
    console.log("[powertools:update] Dry run complete (skipped install).");
    return;
  }

  const installArgs = ["scripts/install.mjs"];
  if (opts.home) installArgs.push("--home", opts.home);
  console.log("[powertools:update] Installing patched agy-powertools...");
  const installed = run(process.execPath, installArgs, PT_DIR);
  if (installed.stdout.trim()) console.log(installed.stdout.trim());
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

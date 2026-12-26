#!/usr/bin/env node
/**
 * Self-updater for codex-for-agy (checks GitHub Releases for codex-for-agy-latest.tgz,
 * updates package + replays install/patch, and optionally syncs upstream Agy Powertools).
 *
 * Usage:
 *   node scripts/self-update.mjs [--check] [--json] [--force] [--self-only] [--powertools-only] [--home <dir>]
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = {
    check: false,
    json: false,
    force: false,
    selfOnly: false,
    powertoolsOnly: false,
    home: os.homedir()
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') out.check = true;
    else if (a === '--json') out.json = true;
    else if (a === '--force') out.force = true;
    else if (a === '--self-only') out.selfOnly = true;
    else if (a === '--powertools-only') out.powertoolsOnly = true;
    else if (a === '--home' && i + 1 < argv.length) out.home = path.resolve(argv[++i]);
  }
  return out;
}

function getPackageMeta() {
  try {
    return JSON.parse(fs.readFileSync(path.join(BRIDGE_ROOT, 'package.json'), 'utf8'));
  } catch {
    return { name: 'codex-for-agy', version: '1.0.0' };
  }
}

function getRepoSlug() {
  if (process.env.CODEX_FOR_AGY_REPO) return process.env.CODEX_FOR_AGY_REPO.trim();
  const meta = getPackageMeta();
  const raw = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url || '';
  const m = raw.match(/github\.com[/:]([^/]+\/[^/.]+)/i);
  return m ? m[1] : 'Nefelibata-D/Agy-Codex-Bridge';
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function runNpm(args, opts = {}) {
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    return execFileSync(comspec, ['/d', '/s', '/c', 'npm', ...args], {
      windowsHide: true,
      stdio: 'pipe',
      ...opts
    });
  }
  return execFileSync('npm', args, { stdio: 'pipe', ...opts });
}

async function checkLatestRelease() {
  const meta = getPackageMeta();
  const currentVersion = meta.version || '1.0.0';
  const repo = getRepoSlug();
  const repoUrl = `https://github.com/${repo}`;

  const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'codex-for-agy-updater' },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}`);
  }
  const rel = await res.json();
  const latestVersion = String(rel.tag_name || '').replace(/^v/, '');
  const tgzAsset =
    (rel.assets || []).find((a) => /codex-for-agy-latest\.tgz$/i.test(a.name)) ||
    (rel.assets || []).find((a) => /^codex-for-agy-.*\.tgz$/i.test(a.name));
  const downloadUrl =
    tgzAsset?.browser_download_url ||
    `https://github.com/${repo}/releases/latest/download/codex-for-agy-latest.tgz`;
  const hasUpdate = Boolean(latestVersion && compareSemver(latestVersion, currentVersion) > 0);
  return {
    ok: true,
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    hasUpdate,
    repoUrl,
    releaseUrl: rel.html_url || `${repoUrl}/releases/latest`,
    downloadUrl,
    notes: String(rel.body || '').trim().slice(0, 4000)
  };
}

async function applySelfUpdate(info, opts) {
  const isGitCheckout =
    fs.existsSync(path.join(BRIDGE_ROOT, '..', '.git')) || fs.existsSync(path.join(BRIDGE_ROOT, '.git'));

  if (isGitCheckout) {
    const gitRoot = fs.existsSync(path.join(BRIDGE_ROOT, '.git'))
      ? BRIDGE_ROOT
      : path.resolve(BRIDGE_ROOT, '..');
    execFileSync('git', ['-C', gitRoot, 'pull', '--rebase'], { stdio: 'pipe', windowsHide: true });
    const installRes = spawnSync(
      process.execPath,
      [path.join(BRIDGE_ROOT, 'scripts', 'install.mjs'), '--home', opts.home],
      { cwd: BRIDGE_ROOT, stdio: opts.json ? 'pipe' : 'inherit', windowsHide: true }
    );
    if (installRes.status !== 0) {
      throw new Error(`codex-for-agy install failed (exit ${installRes.status})`);
    }
    const nextVersion = getPackageMeta().version || info.latestVersion;
    return {
      ok: true,
      updated: true,
      mode: 'git',
      currentVersion: nextVersion,
      latestVersion: info.latestVersion,
      restartRequired: true
    };
  }

  const res = await fetch(info.downloadUrl, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const tmpTgz = path.join(os.tmpdir(), `codex-for-agy-${Date.now()}.tgz`);
  fs.writeFileSync(tmpTgz, buf);
  try {
    runNpm(['install', '-g', tmpTgz]);
  } finally {
    try {
      fs.unlinkSync(tmpTgz);
    } catch {}
  }

  const cliCmd = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'codex-for-agy';
  const cliArgs =
    process.platform === 'win32'
      ? ['/d', '/s', '/c', 'codex-for-agy', 'install', '--home', opts.home]
      : ['install', '--home', opts.home];
  const installRes = spawnSync(cliCmd, cliArgs, {
    stdio: opts.json ? 'pipe' : 'inherit',
    windowsHide: true
  });
  if (installRes.status !== 0) {
    throw new Error(`codex-for-agy install failed (exit ${installRes.status})`);
  }

  return {
    ok: true,
    updated: true,
    mode: 'npm',
    currentVersion: info.latestVersion,
    latestVersion: info.latestVersion,
    restartRequired: true
  };
}

function runPowertoolsUpdate(opts) {
  const res = spawnSync(
    process.execPath,
    [path.join(BRIDGE_ROOT, 'scripts', 'update-powertools.mjs'), '--home', opts.home],
    { cwd: BRIDGE_ROOT, stdio: opts.json ? 'pipe' : 'inherit', windowsHide: true }
  );
  if (res.status !== 0) {
    throw new Error(`update-powertools failed (exit ${res.status})`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.powertoolsOnly) {
    runPowertoolsUpdate(opts);
    return;
  }

  const info = await checkLatestRelease();
  if (opts.check) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(info)}\n`);
    } else if (info.hasUpdate) {
      console.log(`发现新版本: v${info.currentVersion} -> v${info.latestVersion}`);
      console.log(`发布页: ${info.releaseUrl}`);
      if (info.notes) console.log(`\n${info.notes}`);
    } else {
      console.log(`codex-for-agy 已是最新版本 (v${info.currentVersion})。`);
    }
    return;
  }

  if (info.hasUpdate || opts.force) {
    if (!opts.json) {
      console.log(`==> 正在更新 codex-for-agy: v${info.currentVersion} -> v${info.latestVersion} ...`);
    }
    const result = await applySelfUpdate(info, opts);
    if (opts.json) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      console.log(`\n已更新至 v${result.currentVersion}，重启 Antigravity 生效。`);
    }
    return;
  }

  if (!opts.selfOnly) {
    if (!opts.json) {
      console.log(`codex-for-agy 已是最新 (v${info.currentVersion})，继续检查上游 Agy Powertools 更新…`);
    }
    runPowertoolsUpdate(opts);
  }
  if (opts.json) {
    process.stdout.write(`${JSON.stringify({ ...info, updated: false })}\n`);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: msg })}\n`);
  } else {
    console.error(`[codex-for-agy update] 失败: ${msg}`);
  }
  process.exit(1);
});

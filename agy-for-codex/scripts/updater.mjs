import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PKG_ROOT, getStateDir } from './paths.mjs';

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function getPackageMeta() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
  } catch {
    return { name: 'agy-for-codex', version: '1.0.0' };
  }
}

export function getRepoSlug() {
  if (process.env.AGY_FOR_CODEX_REPO) return process.env.AGY_FOR_CODEX_REPO.trim();
  const meta = getPackageMeta();
  const raw = typeof meta.repository === 'string' ? meta.repository : meta.repository?.url || '';
  const m = raw.match(/github\.com[/:]([^/]+\/[^/.]+)/i);
  return m ? m[1] : '';
}

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function getCacheFile() {
  return path.join(getStateDir(), 'update-check.json');
}

function getSettingsFile() {
  return path.join(getStateDir(), 'settings.json');
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(getSettingsFile(), 'utf8'));
  } catch {
    return {};
  }
}

function writeSettings(patch) {
  try {
    const file = getSettingsFile();
    const next = { ...readSettings(), ...patch };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    return next;
  } catch {
    return patch;
  }
}

function readCache() {
  try {
    return JSON.parse(fs.readFileSync(getCacheFile(), 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(data) {
  try {
    const file = getCacheFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch {}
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

export class UpdateManager {
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    const meta = getPackageMeta();
    const repo = getRepoSlug();
    const settings = readSettings();
    this.state = {
      currentVersion: meta.version || '1.0.0',
      latestVersion: null,
      status: 'idle', // idle | checking | available | downloading | installing | updated | error
      repoUrl: repo ? `https://github.com/${repo}` : '',
      autoCheck: settings.autoCheck !== false,
      releaseUrl: '',
      downloadUrl: '',
      notes: '',
      progress: 0,
      error: null,
      dismissedVersion: null,
      simulated: false,
      checkedAt: null
    };
  }

  getState() {
    return { ...this.state };
  }

  setAutoCheck(enabled) {
    const autoCheck = Boolean(enabled);
    writeSettings({ autoCheck });
    this.#set({ autoCheck });
    return this.getState();
  }

  #set(patch) {
    Object.assign(this.state, patch);
    this.onChange(this.getState());
  }

  dismiss() {
    this.#set({
      dismissedVersion: this.state.latestVersion,
      status: 'idle',
      simulated: false
    });
    return this.getState();
  }

  async check({ force = false } = {}) {
    if (!force && !this.state.autoCheck) {
      return this.getState();
    }
    const repo = getRepoSlug();
    if (!repo) {
      return this.getState();
    }
    const cache = readCache();
    if (!force && cache && Date.now() - (cache.checkedAt || 0) < CHECK_INTERVAL_MS) {
      if (cache.latestVersion && compareSemver(cache.latestVersion, this.state.currentVersion) > 0) {
        this.#set({
          latestVersion: cache.latestVersion,
          releaseUrl: cache.releaseUrl || '',
          downloadUrl: cache.downloadUrl || '',
          notes: cache.notes || '',
          status: this.state.dismissedVersion === cache.latestVersion ? 'idle' : 'available',
          checkedAt: cache.checkedAt
        });
      }
      return this.getState();
    }

    this.#set({ status: 'checking', error: null });
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'agy-for-codex-updater' },
        signal: AbortSignal.timeout(5000)
      });
      if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
      const rel = await res.json();
      const latestVersion = String(rel.tag_name || '').replace(/^v/, '');
      const tgzAsset = (rel.assets || []).find((a) => /agy-for-codex-latest\.tgz$/i.test(a.name))
        || (rel.assets || []).find((a) => /^agy-for-codex-.*\.tgz$/i.test(a.name));
      const downloadUrl =
        tgzAsset?.browser_download_url ||
        `https://github.com/${repo}/releases/latest/download/agy-for-codex-latest.tgz`;
      const checkedAt = Date.now();
      const notes = String(rel.body || '').trim().slice(0, 4000);

      writeCache({ latestVersion, releaseUrl: rel.html_url || '', downloadUrl, notes, checkedAt });
      const hasNew = latestVersion && compareSemver(latestVersion, this.state.currentVersion) > 0;
      this.#set({
        latestVersion: latestVersion || null,
        releaseUrl: rel.html_url || '',
        downloadUrl,
        notes,
        checkedAt,
        simulated: false,
        status: hasNew ? 'available' : 'idle'
      });
    } catch (err) {
      this.#set({ status: 'idle', error: err.message });
    }
    return this.getState();
  }

  simulate(phase = 'available') {
    if (phase === 'reset') {
      this.#set({
        status: 'idle',
        latestVersion: null,
        progress: 0,
        error: null,
        simulated: false
      });
      return this.getState();
    }
    const base = {
      latestVersion: '1.1.0',
      releaseUrl: 'https://github.com/releases/tag/v1.1.0',
      downloadUrl: '',
      notes: [
        '- **中英文界面自适应**：自动跟随 Codex Desktop 语言，顶栏支持 `EN / 中` 一键切换。',
        '- **交互式权限审核卡片**：非 `Auto` 模式自动挂起 `session/request_permission`，弹出编号审批卡片并顺延 GPT 等待超时。',
        '- **后台任务与定时卡片**：支持查看运行中的后台命令输出与 `schedule` 实时倒计时。'
      ].join('\n'),
      simulated: true,
      error: null
    };
    if (phase === 'available') {
      this.#set({ ...base, status: 'available', progress: 0 });
    } else if (phase === 'downloading') {
      this.#set({ ...base, status: 'downloading', progress: 48 });
    } else if (phase === 'installing') {
      this.#set({ ...base, status: 'installing', progress: 84 });
    } else if (phase === 'updated') {
      this.#set({ ...base, status: 'updated', progress: 100 });
    } else if (phase === 'error') {
      this.#set({ ...base, status: 'error', progress: 0, error: 'Network timeout while downloading release' });
    }
    return this.getState();
  }

  async applyUpdate({ onReloadUi } = {}) {
    if (this.state.simulated) {
      // Smooth live simulation for UI preview
      this.#set({ status: 'downloading', progress: 30, error: null });
      await new Promise((r) => setTimeout(r, 700));
      this.#set({ status: 'downloading', progress: 68 });
      await new Promise((r) => setTimeout(r, 700));
      this.#set({ status: 'installing', progress: 92 });
      await new Promise((r) => setTimeout(r, 700));
      this.#set({ status: 'updated', progress: 100 });
      setTimeout(() => {
        if (this.state.simulated && this.state.status === 'updated') {
          this.#set({ status: 'idle', simulated: false, progress: 0 });
        }
      }, 3200);
      return this.getState();
    }

    const isGitCheckout = fs.existsSync(path.join(PKG_ROOT, '..', '.git')) || fs.existsSync(path.join(PKG_ROOT, '.git'));
    try {
      if (isGitCheckout) {
        const gitRoot = fs.existsSync(path.join(PKG_ROOT, '.git')) ? PKG_ROOT : path.resolve(PKG_ROOT, '..');
        this.#set({ status: 'downloading', progress: 35, error: null });
        execFileSync('git', ['-C', gitRoot, 'pull', '--rebase'], { stdio: 'pipe' });
        this.#set({ status: 'installing', progress: 75 });
        runNpm(['run', 'build:ui'], { cwd: PKG_ROOT });
        const nextVer = getPackageMeta().version || this.state.latestVersion || this.state.currentVersion;
        this.#set({ status: 'updated', currentVersion: nextVer, progress: 100 });
        if (typeof onReloadUi === 'function') await onReloadUi();
        setTimeout(() => {
          if (this.state.status === 'updated') {
            this.#set({ status: 'idle', progress: 0 });
          }
        }, 2500);
        return this.getState();
      }

      if (!this.state.downloadUrl) {
        await this.check({ force: true });
      }
      if (!this.state.downloadUrl) {
        throw new Error('No release download URL configured. Set AGY_FOR_CODEX_REPO=owner/repo.');
      }

      this.#set({ status: 'downloading', progress: 25, error: null });
      const res = await fetch(this.state.downloadUrl, { signal: AbortSignal.timeout(60000) });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const tmpTgz = path.join(os.tmpdir(), `agy-for-codex-${Date.now()}.tgz`);
      fs.writeFileSync(tmpTgz, buf);

      this.#set({ status: 'installing', progress: 75 });
      runNpm(['install', '-g', tmpTgz]);
      try {
        fs.unlinkSync(tmpTgz);
      } catch {}

      const nextVer = this.state.latestVersion || getPackageMeta().version || this.state.currentVersion;
      this.#set({ status: 'updated', currentVersion: nextVer, progress: 100 });
      // Refresh setup & reload
      const child = spawn(process.execPath, [path.join(PKG_ROOT, 'bin', 'agy-for-codex.mjs'), 'setup'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
      if (typeof onReloadUi === 'function') await onReloadUi();
      setTimeout(() => {
        if (this.state.status === 'updated') {
          this.#set({ status: 'idle', progress: 0 });
        }
      }, 2500);
      return this.getState();
    } catch (err) {
      this.#set({ status: 'error', error: err.message || String(err), progress: 0 });
      return this.getState();
    }
  }
}

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(__dirname, '..');

export function getStateDir() {
  if (process.env.AGY_FOR_CODEX_STATE_DIR) {
    return path.resolve(process.env.AGY_FOR_CODEX_STATE_DIR);
  }
  const home = os.homedir();
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(base, 'agy-for-codex');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'agy-for-codex');
  }
  const xdg = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return path.join(xdg, 'agy-for-codex');
}

export function getStateFile() {
  const target = path.join(getStateDir(), 'tasks.json');
  const legacy = path.join(PKG_ROOT, '.state', 'tasks.json');
  try {
    if (!fs.existsSync(target) && fs.existsSync(legacy)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(legacy, target);
    }
  } catch {
    // Non-fatal migration fallback
  }
  return target;
}

export function getBrokerLogFile() {
  return path.join(getStateDir(), 'broker.log');
}

export function getCodexConfigPath() {
  const codexHome = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'config.toml');
}

// Marketplace versions are siblings. Exclude the entire installation, including
// older versions recorded in task history, without filtering by folder name.
export function projectDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return '';
  const dir = path.resolve(value);
  const cache = path.join(path.dirname(getCodexConfigPath()), 'plugins', 'cache', 'agy-codex-bridge', 'agy-for-codex');
  for (const root of [PKG_ROOT, cache]) {
    const rel = path.relative(root, dir);
    if (!rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep))) return '';
  }
  try {
    return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : '';
  } catch (err) {
    if (['EACCES', 'EPERM', 'ENOTDIR'].includes(err.code)) return '';
    throw err;
  }
}

export function getAgyCliDir() {
  const geminiHome = process.env.GEMINI_HOME
    ? path.resolve(process.env.GEMINI_HOME)
    : path.join(os.homedir(), '.gemini');
  return path.join(geminiHome, 'antigravity-cli');
}

export function whichBinary(name) {
  if (process.platform === 'win32') {
    const pathEnv = process.env.PATH || process.env.Path || '';
    const dirs = pathEnv.split(';').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
    const hasExt = /\.[A-Za-z0-9]+$/.test(name);
    const exts = hasExt
      ? ['']
      : (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean);
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = path.join(dir, hasExt ? name : `${name}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch {}
      }
    }
    return null;
  }
  try {
    const out = execFileSync('which', [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

export function resolveAgyBin() {
  if (process.env.AGY_BIN) return process.env.AGY_BIN;
  const fromPath = whichBinary('agy');
  if (fromPath) return fromPath;
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'bin', 'agy.exe'),
          path.join(home, '.local', 'bin', 'agy.exe')
        ]
      : [
          '/usr/local/bin/agy',
          '/opt/homebrew/bin/agy',
          path.join(home, '.local', 'bin', 'agy')
        ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return 'agy';
}

export function probeAgyCli() {
  const bin = resolveAgyBin();
  try {
    const out = execFileSync(bin, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
      windowsHide: true
    }).trim();
    const version = out.split(/\r?\n/)[0]?.trim() || 'installed';
    return { ok: true, bin, version };
  } catch (err) {
    return {
      ok: false,
      bin,
      version: null,
      error: err?.code === 'ENOENT' ? 'not found on PATH' : err?.message || 'failed to run'
    };
  }
}

export function findCodexDesktopExecutable() {
  if (process.env.CODEX_DESKTOP_EXE && fs.existsSync(process.env.CODEX_DESKTOP_EXE)) {
    return { kind: 'exe', path: process.env.CODEX_DESKTOP_EXE };
  }

  const home = os.homedir();

  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '(Get-AppxPackage -Name "OpenAI.Codex" | Select-Object -First 1 -ExpandProperty InstallLocation)'
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (out) {
        const candidate = path.join(out, 'app', 'ChatGPT.exe');
        if (fs.existsSync(candidate)) return { kind: 'exe', path: candidate };
      }
    } catch {
      // Fallback below
    }
    const localBase = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    for (const c of [
      path.join(localBase, 'Programs', 'Codex', 'Codex.exe'),
      path.join(localBase, 'Programs', 'ChatGPT', 'ChatGPT.exe')
    ]) {
      if (fs.existsSync(c)) return { kind: 'exe', path: c };
    }
    return null;
  }

  if (process.platform === 'darwin') {
    const appBundles = [
      '/Applications/Codex.app',
      path.join(home, 'Applications', 'Codex.app'),
      '/Applications/ChatGPT.app',
      path.join(home, 'Applications', 'ChatGPT.app')
    ];
    for (const bundle of appBundles) {
      if (!fs.existsSync(bundle)) continue;
      const base = path.basename(bundle, '.app');
      const bin = path.join(bundle, 'Contents', 'MacOS', base);
      if (fs.existsSync(bin)) {
        return { kind: 'mac-app', path: bin, appBundle: bundle };
      }
    }
    return null;
  }

  // Linux
  for (const binName of ['codex-desktop', 'codex-app', 'chatgpt-desktop']) {
    const found = whichBinary(binName);
    if (found) return { kind: 'exe', path: found };
  }
  for (const c of [
    '/opt/Codex/codex',
    '/opt/codex/codex',
    '/usr/bin/codex-desktop',
    path.join(home, '.local', 'bin', 'codex-desktop')
  ]) {
    if (fs.existsSync(c)) return { kind: 'exe', path: c };
  }
  return null;
}

export function findCodexNotificationSound() {
  const exe = findCodexDesktopExecutable();
  if (!exe) return null;
  const resourceDirs = [];
  if (exe.kind === 'mac-app' && exe.appBundle) {
    resourceDirs.push(path.join(exe.appBundle, 'Contents', 'Resources'));
  } else if (exe.path) {
    const dir = path.dirname(exe.path);
    resourceDirs.push(path.join(dir, 'resources'), dir);
  }
  for (const dir of resourceDirs) {
    for (const name of ['codex-notification.wav', 'codex-classic.wav']) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
  }
  return null;
}

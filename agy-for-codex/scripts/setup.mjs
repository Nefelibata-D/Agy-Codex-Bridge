#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PKG_ROOT,
  findCodexDesktopExecutable,
  getAgyCliDir,
  getCodexConfigPath,
  getStateDir,
  resolveAgyBin
} from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SCRIPT = path.resolve(__dirname, 'mcp-server.mjs');
const LAUNCHER_SCRIPT = path.resolve(__dirname, 'launcher.mjs');
const UI_BUNDLE = path.join(PKG_ROOT, 'ui', 'dist', 'assets', 'app.js');
const SKILL_SRC = path.join(PKG_ROOT, 'skills', 'agy-for-codex', 'SKILL.md');

function getCodexSkillDir() {
  return path.join(path.dirname(getCodexConfigPath()), 'skills', 'agy-for-codex');
}

function syncCodexSkill() {
  if (!fs.existsSync(SKILL_SRC)) return null;
  const targetDir = getCodexSkillDir();
  fs.mkdirSync(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, 'SKILL.md');
  fs.copyFileSync(SKILL_SRC, targetFile);
  return targetFile;
}

function escapeTomlString(str) {
  return str.replace(/\\/g, '/').replace(/"/g, '\\"');
}

function buildMcpBlock() {
  // Use absolute node path on macOS/Linux so GUI apps without nvm/homebrew PATH can still launch it
  const nodeCmd = process.platform === 'win32' ? 'node' : escapeTomlString(process.execPath);
  return [
    '[mcp_servers.agy_for_codex]',
    `command = "${nodeCmd}"`,
    `args = ["${escapeTomlString(MCP_SCRIPT)}"]`
  ].join('\n');
}

function upsertMcpConfig(configPath) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const block = buildMcpBlock();
  const sectionRe = /^\s*\[mcp_servers\.agy_for_codex\][\s\S]*?(?=^\s*\[|\Z)/m;
  const lines = existing.split(/\r?\n/);

  const startIdx = lines.findIndex((l) => /^\s*\[mcp_servers\.agy_for_codex\]\s*$/.test(l));
  if (startIdx >= 0) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) {
        endIdx = i;
        break;
      }
    }
    const nextLines = [...lines.slice(0, startIdx), ...block.split('\n'), '', ...lines.slice(endIdx)];
    fs.writeFileSync(configPath, nextLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', 'utf8');
    return 'updated';
  }

  void sectionRe;
  const prefix = existing.trimEnd();
  const content = (prefix ? prefix + '\n\n' : '') + block + '\n';
  fs.writeFileSync(configPath, content, 'utf8');
  return 'added';
}

function removeMcpConfig(configPath) {
  if (!fs.existsSync(configPath)) return false;
  const lines = fs.readFileSync(configPath, 'utf8').split(/\r?\n/);
  const startIdx = lines.findIndex((l) => /^\s*\[mcp_servers\.agy_for_codex\]\s*$/.test(l));
  if (startIdx < 0) return false;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  const nextLines = [...lines.slice(0, startIdx), ...lines.slice(endIdx)];
  fs.writeFileSync(configPath, nextLines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', 'utf8');
  return true;
}

function installOsShortcut() {
  const home = os.homedir();

  if (process.platform === 'win32') {
    const ps1 = path.join(__dirname, 'install-shortcut.ps1');
    if (!fs.existsSync(ps1)) return ['Skipped: install-shortcut.ps1 not found'];
    const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
      encoding: 'utf8'
    }).trim();
    return out ? out.split(/\r?\n/) : ['Created Windows shortcuts'];
  }

  if (process.platform === 'darwin') {
    const appDir = path.join(home, 'Applications', 'Codex (Gemini).app');
    const macOsDir = path.join(appDir, 'Contents', 'MacOS');
    const resDir = path.join(appDir, 'Contents', 'Resources');
    fs.mkdirSync(macOsDir, { recursive: true });
    fs.mkdirSync(resDir, { recursive: true });

    let iconKey = '';
    const foundCodex = findCodexDesktopExecutable();
    if (foundCodex?.appBundle) {
      const codexRes = path.join(foundCodex.appBundle, 'Contents', 'Resources');
      try {
        const icns = fs.readdirSync(codexRes).find((f) => f.endsWith('.icns'));
        if (icns) {
          fs.copyFileSync(path.join(codexRes, icns), path.join(resDir, 'AppIcon.icns'));
          iconKey = '  <key>CFBundleIconFile</key>\n  <string>AppIcon</string>\n';
        }
      } catch {}
    }

    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>Codex (Gemini)</string>
  <key>CFBundleIdentifier</key>
  <string>local.agy-for-codex.launcher</string>
  <key>CFBundleVersion</key>
  <string>1.0</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
${iconKey}  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
    fs.writeFileSync(path.join(appDir, 'Contents', 'Info.plist'), plist, 'utf8');

    const launchSh = `#!/bin/sh
exec "${process.execPath}" "${LAUNCHER_SCRIPT}" >/dev/null 2>&1 &
`;
    const launchPath = path.join(macOsDir, 'launch');
    fs.writeFileSync(launchPath, launchSh, { mode: 0o755 });
    return [`Created macOS launcher app: ${appDir}`];
  }

  // Linux XDG Desktop Entry
  const appsDir = path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications');
  fs.mkdirSync(appsDir, { recursive: true });
  const desktopFile = path.join(appsDir, 'codex-gemini.desktop');
  const entry = `[Desktop Entry]
Type=Application
Name=Codex (Gemini)
Comment=Launch Codex Desktop with CDP port 9229 and Gemini subagent bridge
Exec="${process.execPath}" "${LAUNCHER_SCRIPT}"
Terminal=false
Categories=Development;Utility;
`;
  fs.writeFileSync(desktopFile, entry, 'utf8');
  return [`Created Linux desktop entry: ${desktopFile}`];
}

function removeOsShortcut() {
  const home = os.homedir();
  const removed = [];
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, 'Desktop', 'Codex (Gemini).lnk'),
          path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Codex (Gemini).lnk')
        ]
      : process.platform === 'darwin'
        ? [path.join(home, 'Applications', 'Codex (Gemini).app')]
        : [path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'codex-gemini.desktop')];

  for (const target of candidates) {
    try {
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {}
  }
  return removed;
}

export async function runSetup({ skipShortcut = false } = {}) {
  const configPath = getCodexConfigPath();
  const status = upsertMcpConfig(configPath);
  console.log(`[setup] ${status === 'added' ? 'Added' : 'Updated'} [mcp_servers.agy_for_codex] in ${configPath}`);

  const skillInstalled = syncCodexSkill();
  if (skillInstalled) {
    console.log(`[setup] Installed Codex skill: ${skillInstalled}`);
  }

  if (!fs.existsSync(UI_BUNDLE)) {
    console.warn(`[setup] Warning: UI bundle not found at ${UI_BUNDLE}. Run "npm run build:ui" to build it.`);
  } else {
    console.log(`[setup] UI bundle ready: ${UI_BUNDLE}`);
  }

  if (!skipShortcut) {
    try {
      for (const line of installOsShortcut()) {
        console.log(`[setup] ${line}`);
      }
    } catch (err) {
      console.warn(`[setup] Shortcut creation skipped: ${err.message}`);
    }
  }

  const agyBin = resolveAgyBin();
  console.log(`[setup] Antigravity CLI: ${agyBin}`);
  console.log(`[setup] State directory: ${getStateDir()}`);
  console.log('[setup] Done! Launch Codex via the "Codex (Gemini)" shortcut or run "agy-for-codex launch".');
}

export async function runUninstall({ purge = false } = {}) {
  const configPath = getCodexConfigPath();
  const removedCfg = removeMcpConfig(configPath);
  console.log(
    removedCfg
      ? `[uninstall] Removed [mcp_servers.agy_for_codex] from ${configPath}`
      : `[uninstall] No [mcp_servers.agy_for_codex] entry found in ${configPath}`
  );
  const shortcuts = removeOsShortcut();
  for (const s of shortcuts) console.log(`[uninstall] Removed shortcut: ${s}`);
  const skillDir = getCodexSkillDir();
  if (fs.existsSync(skillDir)) {
    fs.rmSync(skillDir, { recursive: true, force: true });
    console.log(`[uninstall] Removed Codex skill: ${skillDir}`);
  }
  if (purge) {
    const stateDir = getStateDir();
    if (fs.existsSync(stateDir)) {
      fs.rmSync(stateDir, { recursive: true, force: true });
      console.log(`[uninstall] Purged state directory: ${stateDir}`);
    }
  }
}

export async function runDoctor() {
  const cdpPort = Number(process.env.CODEX_CDP_PORT || 9229);
  const brokerPort = Number(process.env.AGY_CODEX_BROKER_PORT || 18929);
  const configPath = getCodexConfigPath();
  const configExists = fs.existsSync(configPath) && /^\s*\[mcp_servers\.agy_for_codex\]/m.test(fs.readFileSync(configPath, 'utf8'));
  const codex = findCodexDesktopExecutable();
  const agyBin = resolveAgyBin();

  let cdpOk = false;
  try {
    cdpOk = (await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {}

  let brokerHealth = null;
  try {
    const r = await fetch(`http://127.0.0.1:${brokerPort}/health`, { signal: AbortSignal.timeout(1000) });
    if (r.ok) brokerHealth = await r.json();
  } catch {}

  const rows = [
    ['Platform', `${process.platform} (${process.arch})`],
    ['Node.js', `${process.version} (${process.execPath})`],
    ['Package root', PKG_ROOT],
    ['UI bundle', fs.existsSync(UI_BUNDLE) ? 'OK' : 'MISSING (run npm run build:ui)'],
    ['Antigravity CLI', agyBin],
    ['Antigravity CLI dir', getAgyCliDir()],
    ['Codex Desktop', codex ? codex.appBundle || codex.path : 'NOT FOUND (set CODEX_DESKTOP_EXE)'],
    ['Codex config.toml', configExists ? `OK (${configPath})` : `NOT CONFIGURED (${configPath})`],
    ['State dir', getStateDir()],
    [`Codex CDP (:${cdpPort})`, cdpOk ? 'CONNECTED' : 'NOT LISTENING'],
    [`Broker (:${brokerPort})`, brokerHealth ? `RUNNING (cdpConnected=${brokerHealth.cdpConnected}, tasks=${brokerHealth.taskCount})` : 'STOPPED']
  ];

  const pad = Math.max(...rows.map(([k]) => k.length)) + 2;
  for (const [k, v] of rows) {
    console.log(`${k.padEnd(pad)}${v}`);
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--uninstall')) {
    runUninstall({ purge: args.has('--purge') });
  } else if (args.has('--doctor')) {
    runDoctor();
  } else {
    runSetup({ skipShortcut: args.has('--no-shortcut') });
  }
}

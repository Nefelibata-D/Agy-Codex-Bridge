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
  getBrokerLogFile,
  getCodexConfigPath,
  getStateDir,
  probeAgyCli
} from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SCRIPT = path.resolve(__dirname, 'mcp-server.mjs');
const launcherDir = path.join(getStateDir(), 'launcher');
const LAUNCHER_SCRIPT = path.join(launcherDir, 'launcher.mjs');
const launcherFiles = ['paths.mjs', 'launcher.mjs'];
if (process.platform === 'win32') launcherFiles.push('launch-codex.vbs');
const UI_BUNDLE = path.join(PKG_ROOT, 'ui', 'dist', 'assets', 'app.js');
const SKILL_SRC = path.join(PKG_ROOT, 'skills', 'agy-for-codex', 'SKILL.md');
const AGENTS_RULE_SRC = path.join(PKG_ROOT, 'rules', 'AGENTS.md');
const AGENTS_START_MARK = '<!-- agy-for-codex:start -->';
const AGENTS_END_MARK = '<!-- agy-for-codex:end -->';

function getCodexSkillDir() {
  return path.join(path.dirname(getCodexConfigPath()), 'skills', 'agy-for-codex');
}

function getCodexAgentsPath() {
  return path.join(path.dirname(getCodexConfigPath()), 'AGENTS.md');
}

function syncCodexSkill() {
  if (!fs.existsSync(SKILL_SRC)) return null;
  const targetDir = getCodexSkillDir();
  fs.mkdirSync(targetDir, { recursive: true });
  const targetFile = path.join(targetDir, 'SKILL.md');
  fs.copyFileSync(SKILL_SRC, targetFile);
  return targetFile;
}

function upsertCodexAgentsRule() {
  if (!fs.existsSync(AGENTS_RULE_SRC)) return null;
  const targetPath = getCodexAgentsPath();
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const ruleBody = fs.readFileSync(AGENTS_RULE_SRC, 'utf8').trim();
  const block = `${AGENTS_START_MARK}\n${ruleBody}\n${AGENTS_END_MARK}`;
  const existing = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8') : '';
  const blockRe = new RegExp(`${AGENTS_START_MARK}[\\s\\S]*?${AGENTS_END_MARK}`, 'm');

  let next;
  let status;
  if (blockRe.test(existing)) {
    next = existing.replace(blockRe, block);
    status = 'updated';
  } else {
    const prefix = existing.trimEnd();
    next = (prefix ? `${prefix}\n\n` : '') + `${block}\n`;
    status = 'added';
  }
  fs.writeFileSync(targetPath, next.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n', 'utf8');
  return { path: targetPath, status };
}

function removeCodexAgentsRule() {
  const targetPath = getCodexAgentsPath();
  if (!fs.existsSync(targetPath)) return false;
  const existing = fs.readFileSync(targetPath, 'utf8');
  const blockRe = new RegExp(`\\n?${AGENTS_START_MARK}[\\s\\S]*?${AGENTS_END_MARK}\\n?`, 'm');
  if (!blockRe.test(existing)) return false;
  const cleaned = existing.replace(blockRe, '\n').replace(/\n{3,}/g, '\n\n').trim();
  fs.writeFileSync(targetPath, cleaned ? `${cleaned}\n` : '', 'utf8');
  return true;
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

export function getPrimaryShortcutPath() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const desktop = execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('Desktop')"
    ], { encoding: 'utf8', windowsHide: true }).trim();
    if (!desktop) throw new Error('Windows desktop folder is unavailable');
    return path.join(desktop, 'ChatGPT (cdp).lnk');
  }
  if (process.platform === 'darwin') return path.join(home, 'Applications', 'Codex (Gemini).app');
  return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'codex-gemini.desktop');
}

const shortcutMeta = path.join(getStateDir(), 'shortcut-meta.json');

export function hasStableLauncher() {
  if (!fs.existsSync(shortcutMeta)) return false;
  const meta = JSON.parse(fs.readFileSync(shortcutMeta, 'utf8'));
  return meta.launcher === LAUNCHER_SCRIPT && meta.platform === process.platform &&
    launcherFiles.every((name) => fs.existsSync(path.join(launcherDir, name)));
}

export function ensureDesktopShortcut({ force = false } = {}) {
  if (!force && process.env.AGY_FOR_CODEX_AUTO_SHORTCUT === '0') {
    return { skipped: true, reason: 'disabled' };
  }
  const shortcutPath = getPrimaryShortcutPath();
  fs.mkdirSync(launcherDir, { recursive: true });
  // The launcher has no dependencies on the versioned plugin cache or broker.
  const installed = !force && fs.existsSync(shortcutPath) && hasStableLauncher();
  for (const name of launcherFiles) {
    const source = fs.readFileSync(path.join(__dirname, name));
    const target = path.join(launcherDir, name);
    if (installed && fs.readFileSync(target).equals(source)) continue;
    const staged = target + '.' + process.pid + '.tmp';
    fs.writeFileSync(staged, source);
    fs.renameSync(staged, target);
  }
  if (installed && process.platform === 'win32') {
    return { skipped: true, reason: 'up-to-date', shortcutPath };
  }
  if (installed && JSON.parse(fs.readFileSync(shortcutMeta, 'utf8')).node === process.execPath) {
    return { skipped: true, reason: 'up-to-date', shortcutPath };
  }
  const lines = installOsShortcut({ keepLegacy: !force });
  if (!fs.existsSync(shortcutPath)) throw new Error(`Launcher was not created at ${shortcutPath}`);
  const meta = { launcher: LAUNCHER_SCRIPT, node: process.execPath, platform: process.platform };
  fs.writeFileSync(shortcutMeta, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  return { skipped: false, lines, shortcutPath };
}

function installOsShortcut({ keepLegacy = false } = {}) {
  const home = os.homedir();

  if (process.platform === 'win32') {
    const ps1 = path.join(__dirname, 'install-shortcut.ps1');
    if (!fs.existsSync(ps1)) throw new Error('Missing install-shortcut.ps1');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-LauncherDir', launcherDir];
    if (keepLegacy) args.push('-KeepLegacy');
    const out = execFileSync('powershell.exe', args, {
      encoding: 'utf8',
      windowsHide: true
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
          path.join(home, 'Desktop', 'ChatGPT (cdp).lnk'),
          path.join(home, 'Desktop', 'Codex (Gemini).lnk'),
          path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'ChatGPT (cdp).lnk'),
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

  const agentsRule = upsertCodexAgentsRule();
  if (agentsRule) {
    console.log(
      `[setup] ${agentsRule.status === 'added' ? 'Added' : 'Updated'} mandatory MCP routing rule in ${agentsRule.path}`
    );
  }

  if (!fs.existsSync(UI_BUNDLE)) {
    console.warn(`[setup] Warning: UI bundle not found at ${UI_BUNDLE}. Run "npm run build:ui" to build it.`);
  } else {
    console.log(`[setup] UI bundle ready: ${UI_BUNDLE}`);
  }

  if (!skipShortcut) {
    try {
      for (const line of ensureDesktopShortcut({ force: true }).lines) {
        console.log(`[setup] ${line}`);
      }
    } catch (err) {
      console.warn(`[setup] Shortcut creation skipped: ${err.message}`);
    }
  }

  const agyProbe = probeAgyCli();
  if (agyProbe.ok) {
    console.log(`[setup] Antigravity CLI: OK (v${agyProbe.version}, ${agyProbe.bin})`);
  } else {
    console.warn(`[setup] WARNING: Antigravity CLI ("agy") was NOT found (${agyProbe.error}).`);
    console.warn('[setup]   agy-for-codex requires the standalone Antigravity CLI (`agy`) in addition to Antigravity App/IDE.');
    console.warn('[setup]   Install it from https://antigravity.google/download, then run `agy` once to sign in and verify `agy --version`.');
  }
  console.log(`[setup] State directory: ${getStateDir()}`);
  const shortcutName = process.platform === 'win32' ? 'ChatGPT (cdp)' : 'Codex (Gemini)';
  console.log(`[setup] Done! Launch via the "${shortcutName}" shortcut or run "agy-for-codex launch".`);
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
  for (const name of launcherFiles) fs.rmSync(path.join(launcherDir, name), { force: true });
  fs.rmSync(path.join(getStateDir(), 'shortcut-meta.json'), { force: true });
  for (const s of shortcuts) console.log(`[uninstall] Removed shortcut: ${s}`);
  const skillDir = getCodexSkillDir();
  if (fs.existsSync(skillDir)) {
    fs.rmSync(skillDir, { recursive: true, force: true });
    console.log(`[uninstall] Removed Codex skill: ${skillDir}`);
  }
  if (removeCodexAgentsRule()) {
    console.log(`[uninstall] Removed agy-for-codex routing rule from ${getCodexAgentsPath()}`);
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
  const agentsPath = getCodexAgentsPath();
  const agentsRuleExists = fs.existsSync(agentsPath) && fs.readFileSync(agentsPath, 'utf8').includes(AGENTS_START_MARK);
  const codex = findCodexDesktopExecutable();
  const agyProbe = probeAgyCli();
  const agyCliDir = getAgyCliDir();
  const agyCliDirExists = fs.existsSync(agyCliDir);

  let cdpOk = false;
  try {
    cdpOk = (await fetch(`http://127.0.0.1:${cdpPort}/json/version`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {}

  let brokerHealth = null;
  try {
    const r = await fetch(`http://127.0.0.1:${brokerPort}/health`, { signal: AbortSignal.timeout(1000) });
    if (r.ok) brokerHealth = await r.json();
  } catch {}

  const uiBundleOk = fs.existsSync(UI_BUNDLE);
  const issues = [];
  if (!uiBundleOk) issues.push('UI bundle is missing (run "npm run build:ui")');
  if (!agyProbe.ok) {
    issues.push(
      'Antigravity CLI ("agy") is missing — install standalone Antigravity CLI from https://antigravity.google/download, run "agy" once to sign in, and verify "agy --version" (or set AGY_BIN).'
    );
  } else if (!agyCliDirExists) {
    issues.push(`Antigravity CLI config dir not initialized (${agyCliDir}) — run "agy" once to complete sign-in.`);
  }
  if (!codex) issues.push('Codex Desktop executable not found (set CODEX_DESKTOP_EXE)');
  if (!configExists) issues.push(`MCP server not registered in ${configPath} (run "agy-for-codex setup")`);

  const rows = [
    ['Platform', `${process.platform} (${process.arch})`],
    ['Node.js', `${process.version} (${process.execPath})`],
    ['Package root', PKG_ROOT],
    ['UI bundle', uiBundleOk ? 'OK' : 'MISSING (run npm run build:ui)'],
    [
      'Antigravity CLI',
      agyProbe.ok
        ? `OK (v${agyProbe.version}, ${agyProbe.bin})`
        : `MISSING (${agyProbe.error}; install from https://antigravity.google/download)`
    ],
    [
      'Antigravity CLI dir',
      agyCliDirExists ? `OK (${agyCliDir})` : `NOT INITIALIZED (${agyCliDir}; run "agy" once to sign in)`
    ],
    ['Codex Desktop', codex ? codex.appBundle || codex.path : 'NOT FOUND (set CODEX_DESKTOP_EXE)'],
    ['Codex config.toml', configExists ? `OK (${configPath})` : `NOT CONFIGURED (${configPath})`],
    ['Codex AGENTS.md', agentsRuleExists ? `OK (${agentsPath})` : `MISSING RULE (${agentsPath}; run "agy-for-codex setup")`],
    ['State dir', getStateDir()],
    ['Broker log', getBrokerLogFile()],
    [`Codex CDP (:${cdpPort})`, cdpOk ? 'CONNECTED' : 'NOT LISTENING'],
    [`Broker (:${brokerPort})`, brokerHealth ? `RUNNING (cdpConnected=${brokerHealth.cdpConnected}, tasks=${brokerHealth.taskCount})` : 'STOPPED']
  ];

  const pad = Math.max(...rows.map(([k]) => k.length)) + 2;
  for (const [k, v] of rows) {
    console.log(`${k.padEnd(pad)}${v}`);
  }

  if (issues.length > 0) {
    console.error(`\n[doctor] Found ${issues.length} issue(s):`);
    for (const msg of issues) console.error(`  - ${msg}`);
    process.exitCode = 1;
  } else {
    console.log('\n[doctor] All required dependencies and configs look good.');
  }
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--uninstall')) {
    runUninstall({ purge: args.has('--purge') });
  } else if (args.has('--doctor')) {
    runDoctor();
  } else if (args.has('--shortcut-only')) {
    try {
      const result = ensureDesktopShortcut({ force: args.has('--force') });
      console.log(JSON.stringify(result));
    } catch (err) {
      console.error(`[shortcut] ${err.message}`);
      process.exitCode = 1;
    }
  } else {
    runSetup({ skipShortcut: args.has('--no-shortcut') });
  }
}

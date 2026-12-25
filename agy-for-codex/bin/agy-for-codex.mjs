#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDoctor, runSetup, runUninstall } from '../scripts/setup.mjs';
import { UpdateManager } from '../scripts/updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(__dirname, '..', 'scripts');

const [cmd = 'help', ...rest] = process.argv.slice(2);
const flags = new Set(rest);

function runScript(scriptName, extraArgs = []) {
  const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, scriptName), ...extraArgs], {
    stdio: 'inherit'
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function printHelp() {
  console.log(`agy-for-codex — Cross-platform Gemini (Antigravity ACP) bridge & native UI for Codex Desktop

Usage:
  agy-for-codex setup [--no-shortcut]     Register MCP in ~/.codex/config.toml & create OS shortcut
  agy-for-codex uninstall [--purge]       Remove MCP config & OS shortcut (--purge also deletes state)
  agy-for-codex launch [--restart]        Launch Codex Desktop with CDP port + background UI host
  agy-for-codex host                      Run CDP host + HTTP broker in foreground
  agy-for-codex mcp                       Run stdio MCP server (used automatically by Codex)
  agy-for-codex update [--check]          Check GitHub Releases and auto-update
  agy-for-codex doctor                    Check environment, paths, ports, and installation status

Environment variables:
  CODEX_DESKTOP_EXE          Explicit path to Codex Desktop executable
  CODEX_HOME                 Custom Codex config directory (default: ~/.codex)
  GEMINI_HOME                Custom Gemini/Antigravity directory (default: ~/.gemini)
  AGY_BIN                    Explicit path to agy CLI binary (default: agy)
  AGY_FOR_CODEX_STATE_DIR    Custom runtime state directory
  CODEX_CDP_PORT             Codex CDP port (default: 9229)
  AGY_CODEX_BROKER_PORT      Local broker HTTP port (default: 18929)
`);
}

switch (cmd) {
  case 'setup':
  case 'install':
    await runSetup({ skipShortcut: flags.has('--no-shortcut') });
    break;
  case 'uninstall':
  case 'remove':
    await runUninstall({ purge: flags.has('--purge') });
    break;
  case 'update':
  case 'upgrade': {
    const updater = new UpdateManager();
    const state = await updater.check({ force: true });
    if (flags.has('--check')) {
      console.log(JSON.stringify(state, null, 2));
      break;
    }
    if (state.status !== 'available' && !flags.has('--force')) {
      console.log(`[update] Already up to date (v${state.currentVersion}).`);
      break;
    }
    console.log(`[update] Updating v${state.currentVersion} -> v${state.latestVersion || 'latest'}...`);
    const next = await updater.applyUpdate();
    if (next.status === 'error') {
      console.error(`[update] Failed: ${next.error}`);
      process.exit(1);
    }
    console.log(`[update] Updated successfully to v${next.latestVersion || next.currentVersion}.`);
    break;
  }
  case 'doctor':
  case 'status':
    await runDoctor();
    break;
  case 'launch':
  case 'start':
    runScript('launcher.mjs', rest);
    break;
  case 'host':
    runScript('cdp-host.mjs', rest);
    break;
  case 'mcp':
    runScript('mcp-server.mjs', rest);
    break;
  case '-h':
  case '--help':
  case 'help':
  default:
    printHelp();
    break;
}

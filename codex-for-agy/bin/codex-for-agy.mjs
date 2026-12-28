#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(__dirname, '..', 'scripts');

const [cmd = 'help', ...rest] = process.argv.slice(2);

function run(script, args = []) {
  const child = spawn(process.execPath, [path.join(SCRIPTS_DIR, script), ...args], {
    stdio: 'inherit'
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

switch (cmd) {
  case 'install':
    run('install.mjs', rest);
    break;
  case 'uninstall':
    run('uninstall.mjs', rest);
    break;
  case 'setup':
  case 'doctor':
    run('codex-bridge.mjs', ['setup', ...rest]);
    break;
  case 'update':
    run('self-update.mjs', rest);
    break;
  case 'sync':
    run('sync-plugin.mjs', rest);
    break;
  default:
    console.log(`codex-for-agy: Antigravity (Gemini) -> OpenAI Codex companion bridge

Usage:
  codex-for-agy install [--plugin-only]   Install companion plugin + patched Agy Powertools
  codex-for-agy doctor                    Full health check (Codex CLI, login, plugin, Powertools)
  codex-for-agy setup                     Alias for doctor
  codex-for-agy update [--check]          Check/install latest codex-for-agy release & replay patch
  codex-for-agy uninstall [--with-powertools]
`);
    break;
}

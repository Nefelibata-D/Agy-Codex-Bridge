#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { findCodexDesktopExecutable } from './paths.mjs';

const CDP_PORT = Number(process.env.CODEX_CDP_PORT || 9229);
async function isPortAlive(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch {
    return false;
  }
}

function stopExistingCodex() {
  try {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', 'Stop-Process -Name ChatGPT,Codex -Force -ErrorAction SilentlyContinue'],
        { stdio: 'ignore' }
      );
    } else if (process.platform === 'darwin') {
      execFileSync('pkill', ['-x', 'Codex'], { stdio: 'ignore' });
    } else {
      execFileSync('pkill', ['-f', 'codex-desktop|Codex'], { stdio: 'ignore' });
    }
  } catch {
    // Ignore if not running
  }
}

function launchCodexDesktop(found) {
  const cdpArg = `--remote-debugging-port=${CDP_PORT}`;
  if (found.kind === 'mac-app' && found.appBundle) {
    const child = spawn('open', ['-a', found.appBundle, '--args', cdpArg], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    return;
  }
  const child = spawn(found.path, [cdpArg], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  child.unref();
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const restart = args.has('--restart');
  const found = findCodexDesktopExecutable();
  if (!found) {
    throw new Error(
      'Could not locate Codex Desktop executable. Set CODEX_DESKTOP_EXE=/path/to/Codex and try again.'
    );
  }
  console.log(`[launcher] Codex Desktop (${process.platform}): ${found.appBundle || found.path}`);

  const cdpReady = await isPortAlive(`http://127.0.0.1:${CDP_PORT}/json/version`);
  if (cdpReady && !restart) {
    console.log(`[launcher] Codex CDP already active on 127.0.0.1:${CDP_PORT}`);
  } else {
    if (restart) {
      stopExistingCodex();
      await new Promise((r) => setTimeout(r, 900));
    }
    launchCodexDesktop(found);
    console.log(`[launcher] Launched Codex with --remote-debugging-port=${CDP_PORT}`);
  }
}

main().catch((err) => {
  console.error('[launcher] Error:', err.message);
  process.exit(1);
});

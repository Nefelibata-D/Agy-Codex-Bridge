import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../scripts/self-update.mjs', import.meta.url));

test('check uses the installed companion even when the checkout already has the release', t => {
  const home = mkdtempSync(join(tmpdir(), 'bridge update '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const plugins = join(home, '.gemini', 'config', 'plugins');
  const mod = join(plugins, 'agy-powertools-mods-codex-appserver');
  const root = join(home, 'checkout');
  const state = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
  const write = (file, value) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  };
  const stub = join(home, 'release.mjs');
  writeFileSync(stub, "globalThis.fetch = async () => Response.json({tag_name:'v1.1.2'});");
  const check = dir => {
    const script = join(dir, 'scripts', 'self-update.mjs');
    mkdirSync(dirname(script), { recursive: true });
    copyFileSync(source, script);
    return JSON.parse(execFileSync(process.execPath, [
      '--import', './release.mjs', script, '--check', '--json', '--home', home
    ], { cwd: home, encoding: 'utf8', windowsHide: true }));
  };

  write(join(root, 'package.json'), { version: '1.1.2' });
  write(join(root, 'patches', 'agy-powertools.patch'), 'new patch');
  write(join(mod, 'plugin.json'), { version: '1.1.1' });
  write(join(plugins, 'agy-powertools', 'plugin.json'), { version: '2.20.27' });
  write(join(state, 'codex-bridge-patch-state.json'), { patchSha256: 'previous' });
  for (const dir of [root, mod]) {
    const result = check(dir);
    assert.equal(result.currentVersion, '1.1.1');
    assert.equal(result.latestVersion, '1.1.2');
    assert.equal(result.hasUpdate, true);
  }
  write(join(mod, 'plugin.json'), { version: '1.1.2' });
  const result = check(root);
  assert.equal(result.hasUpdate, false);
  assert.equal(result.patchPending, true);
});

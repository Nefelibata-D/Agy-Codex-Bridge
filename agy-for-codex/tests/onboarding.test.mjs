import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cases, scoreRouting } from '../scripts/eval-routing.mjs';
import { TOOLS } from '../scripts/mcp-tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const stub = new URL('./fixtures/onboarding-host.mjs', import.meta.url).href;
const manifest = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin/plugin.json'), 'utf8'));

function isolated(t, shortcut) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-onboarding-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = {
    ...process.env, CODEX_HOME: cwd, GEMINI_HOME: cwd, HOME: cwd, USERPROFILE: cwd, XDG_DATA_HOME: cwd,
    AGY_FOR_CODEX_STATE_DIR: cwd, AGY_BIN: 'test-cli', CODEX_DESKTOP_EXE: process.execPath
  };
  delete env.AGY_FOR_CODEX_AUTO_SHORTCUT;
  delete env.TEST_BROKER_HEALTH;
  if (shortcut !== undefined) env.AGY_FOR_CODEX_AUTO_SHORTCUT = shortcut;
  return { cwd, env, encoding: 'utf8', timeout: 10000, windowsHide: true };
}

function diagnose(options) {
  const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agy_logs' } }) + '\n';
  const run = spawnSync(process.execPath, ['--import', stub, path.join(root, 'scripts/mcp-server.mjs')], { ...options, input });
  assert.equal(run.status, 0, run.stderr);
  const { result } = JSON.parse(run.stdout);
  assert.ok(!result.isError, result.content[0].text);
  const lines = run.stderr.trim() ? run.stderr.trim().split(/\r?\n/) : [];
  const spawned = lines.filter((line) => !line.startsWith('[broker] ')).map((line) => JSON.parse(line));
  return { spawned, diagnostics: result.structuredContent.diagnostics, stderr: run.stderr };
}

test('Marketplace startup and diagnosis leave launcher and global Codex files alone', (t) => {
  const options = isolated(t);
  const first = diagnose(options);
  assert.deepEqual(first.spawned, []);
  assert.equal(first.diagnostics.nodeVersion, process.versions.node);
  assert.equal(first.diagnostics.agyInitialized, false);
  assert.equal(first.diagnostics.agySignedIn, null);
  assert.equal(first.diagnostics.cdpConnected, false);
  assert.equal(first.diagnostics.uiBuilt, true);
  assert.equal(first.diagnostics.strictPermissions, true);
  assert.deepEqual(fs.readdirSync(options.cwd), []);
  fs.mkdirSync(path.join(options.cwd, 'antigravity-cli'));
  const second = diagnose(options);
  assert.equal(second.diagnostics.agyInitialized, true);
  assert.equal(second.diagnostics.agySignedIn, null);
});

test('missing health fields do not imply a disconnected sidebar or a verified broker', (t) => {
  const options = isolated(t);
  options.env.TEST_BROKER_HEALTH = '{}';
  const { diagnostics, stderr } = diagnose(options);
  assert.match(stderr, /Invalid broker health response/);
  assert.equal(diagnostics.broker, 'UNVERIFIED');
  assert.equal(diagnostics.cdpConnected, null);
  assert.equal(diagnostics.uiBuilt, null);
  assert.ok(diagnostics.issues.some((message) => message.includes('health check failed')));
  assert.ok(!diagnostics.issues.some((message) => message.includes('disconnected')));
});

test('waiting for a Codex main window is distinct from a disconnected debugging port', (t) => {
  const options = isolated(t);
  options.env.TEST_BROKER_HEALTH = JSON.stringify({
    ok: true, service: 'agy-for-codex', version: manifest.version, protocol: 1, strictPermissions: true,
    cdpReachable: true, cdpConnected: false, sidebarInjected: false
  });
  const { diagnostics } = diagnose(options);
  assert.equal(diagnostics.cdpReachable, true);
  assert.equal(diagnostics.cdpTargetRole, null);
  assert.ok(diagnostics.issues.some((issue) => issue.includes('main window')));
  assert.ok(!diagnostics.issues.some((issue) => issue.includes('disconnected')));
});

test('an injected script only reports a missing card when the launcher panel is open', (t) => {
  const options = isolated(t);
  for (const launcherState of ['waiting', 'visible', 'missing']) {
    options.env.TEST_BROKER_HEALTH = JSON.stringify({
      ok: true, service: 'agy-for-codex', version: manifest.version, protocol: 1, strictPermissions: true,
      cdpConnected: true, cdpTargetRole: 'main', sidebarInjected: true, launcherState
    });
    const { diagnostics } = diagnose(options);
    assert.equal(diagnostics.cdpTargetRole, 'main');
    assert.equal(diagnostics.launcherState, launcherState);
    assert.equal(diagnostics.issues.some((issue) => issue.includes('Gemini card')), launcherState === 'missing');
  }
});

test('only explicit opt-in launches the shortcut-only helper', (t) => {
  assert.deepEqual(diagnose(isolated(t, '0')).spawned, []);
  const enabled = diagnose(isolated(t, '1'));
  assert.deepEqual(enabled.spawned, [{
    file: process.execPath, args: [path.join(root, 'scripts/setup.mjs'), '--shortcut-only']
  }]);
});

test('MCP replaces an idle older broker using the installed host and reports the new version', (t) => {
  const options = isolated(t);
  options.env.AGY_CODEX_BROKER_PORT = '18929';
  options.env.TEST_BROKER_HEALTH = JSON.stringify({
    ok: true, service: 'agy-for-codex', version: '0.1.0', protocol: 1, handoff: 1, busy: false
  });
  fs.writeFileSync(path.join(options.cwd, 'broker-18929.key'), 'fixture-only');
  const { spawned, diagnostics } = diagnose(options);
  assert.deepEqual(spawned, [{ file: process.execPath, args: [path.join(root, 'scripts/cdp-host.mjs')] }]);
  assert.equal(diagnostics.pluginVersion, manifest.version);
  assert.equal(diagnostics.brokerVersion, manifest.version);
  assert.equal(diagnostics.brokerAction, 'reuse');
  assert.ok(!JSON.stringify(diagnostics).includes('fixture-only'));
});

test('MCP reports legacy and incompatible brokers without replacing them', (t) => {
  const options = isolated(t);
  for (const [expected, fields] of [
    ['unmanaged', {}],
    ['incompatible', { service: 'agy-for-codex', version: manifest.version, protocol: 2 }]
  ]) {
    options.env.TEST_BROKER_HEALTH = JSON.stringify({ ok: true, strictPermissions: true, ...fields });
    const { spawned, diagnostics } = diagnose(options);
    assert.deepEqual(spawned, []);
    assert.equal(diagnostics.brokerAction, expected);
  }
});

function runLauncher(options) {
  const run = spawnSync(process.execPath, ['--import', stub, path.join(root, 'scripts/setup.mjs'), '--shortcut-only'], options);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('shortcut-only respects a disabled launcher without registering the global MCP', (t) => {
  const options = isolated(t, '0');
  assert.deepEqual(runLauncher(options), { skipped: true, reason: 'disabled' });
  assert.deepEqual(fs.readdirSync(options.cwd), []);
});

test('explicit launcher setup is repeatable and leaves Codex configuration alone', (t) => {
  const options = isolated(t);
  const meta = path.join(options.cwd, 'shortcut-meta.json');
  fs.writeFileSync(meta, JSON.stringify({ pkgRoot: root, platform: process.platform }));
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(options.cwd, 'ChatGPT (cdp).lnk'), path.join(root, 'scripts'));
  }
  const result = runLauncher(options);
  assert.equal(result.skipped, false);
  assert.ok(result.shortcutPath.startsWith(options.cwd + path.sep));
  assert.ok(fs.existsSync(result.shortcutPath));
  const stable = path.join(options.cwd, 'launcher');
  assert.equal(JSON.parse(fs.readFileSync(meta, 'utf8')).launcher, path.join(stable, 'launcher.mjs'));
  if (process.platform === 'win32') {
    assert.equal(fs.readFileSync(result.shortcutPath, 'utf8'), stable);
    assert.ok(fs.existsSync(path.join(stable, 'launch-codex.vbs')));
  }
  for (const name of ['launcher.mjs', 'paths.mjs']) {
    assert.deepEqual(fs.readFileSync(path.join(stable, name)), fs.readFileSync(path.join(root, 'scripts', name)));
  }
  assert.doesNotMatch(fs.readFileSync(path.join(stable, 'launcher.mjs'), 'utf8'), /broker|cdp-host/i);
  assert.deepEqual(runLauncher(options), { skipped: true, reason: 'up-to-date', shortcutPath: result.shortcutPath });
  for (const file of ['config.toml', 'AGENTS.md', 'skills']) {
    assert.ok(!fs.existsSync(path.join(options.cwd, file)));
  }
});

test('the blind prompt set covers every packaged skill and only available tools', () => {
  const folder = path.join(root, manifest.skills);
  const skills = fs.readdirSync(folder).filter((s) => fs.existsSync(path.join(folder, s, 'SKILL.md')));
  assert.equal(manifest.onboardingSkill, './skills/gemini-setup/SKILL.md');
  assert.deepEqual(new Set(cases.map((c) => c.expected.skill)), new Set([...skills, null]));
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  assert.equal(new Set(cases.map((c) => c.prompt)).size, cases.length);
  for (const { expected } of cases) {
    if (expected.skill === null) assert.equal(expected.tool, null);
    else assert.ok(TOOLS.some((t) => t.name === expected.tool));
  }
});

test('routing scorer detects accidental activation, wrong permissions and missing cases', () => {
  const observations = cases.map(({ id, expected }) => ({ id, ...expected }));
  const negative = observations.find((o) => o.skill === null);
  const review = observations.find((o) => o.skill === 'gemini-review');
  negative.tool = 'agy_run';
  review.mode = 'auto';
  const missing = observations.pop();
  const report = scoreRouting(observations);
  assert.deepEqual(new Set(report.failures.map((f) => f.id)), new Set([negative.id, review.id, missing.id]));
  assert.throws(() => scoreRouting([...observations, negative]), /Duplicate/);
  assert.throws(() => scoreRouting([{ id: 'invented' }]), /Unknown case/);
});

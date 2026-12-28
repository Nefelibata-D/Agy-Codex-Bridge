import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { brokerAction, busyManager, createBrokerController, handoffStatus } from '../scripts/broker-lifecycle.mjs';

const old = { ok: true, service: 'agy-for-codex', version: '1.0.9', protocol: 1, handoff: 1, busy: false };
const next = { ...old, version: '1.0.10' };

test('isolated host reinjects the sidebar without reloading Desktop and releases only when idle', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-handoff-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const fixture = fileURLToPath(new URL('./fixtures/host-handoff.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [fixture], {
    cwd, windowsHide: true, timeout: 8000, encoding: 'utf8',
    env: { ...process.env, AGY_DEFAULT_CWD: '', AGY_FOR_CODEX_PROJECTS: '', AGY_FOR_CODEX_STATE_DIR: cwd, GEMINI_HOME: cwd, AGY_BIN: 'fixture-only', CODEX_CDP_PORT: '9229', AGY_CODEX_BROKER_PORT: '18929' }
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Handoff verified/);
});

test('only a strictly newer plugin can replace a recognized broker, never downgrade', () => {
  assert.equal(brokerAction(old, next), 'replace');
  assert.equal(brokerAction(next, old), 'reuse');
  assert.equal(brokerAction(next, next), 'reuse');
  assert.equal(brokerAction({ ...next, protocol: 2 }, old), 'incompatible');
  assert.equal(brokerAction({ ...old, handoff: 2 }, next), 'incompatible');
  assert.equal(brokerAction({ ...old, service: 'other' }, next), 'unmanaged');
  assert.equal(brokerAction({ ok: true }, next), 'unmanaged');
  assert.equal(brokerAction({ ...old, version: 'bad' }, next), 'unmanaged');
});

test('the listener checks identity, credential, requested version and idle state at handoff', () => {
  const req = { ...next, key: 'test-only' };
  const check = (data, busy = false) => handoffStatus(data, req.key, busy, old);
  assert.equal(check({ ...req, key: 'stale' }), 403);
  assert.equal(check({ ...req, handoff: 2 }), 409);
  assert.equal(check({ ...req, version: old.version }), 409);
  assert.equal(check(req, true), 423);
  assert.equal(check(req), 200);
});

test('unfinished requests, steering, approvals and questions prevent handoff', () => {
  const task = { status: 'completed' };
  const manager = {
    pending: new Map(), pendingPermissions: new Map(), questionWaiters: new Map(),
    tasks: new Map([['id', task]]), getPendingQuestion: (t) => t.question
  };
  assert.equal(busyManager(manager), false);
  for (const field of ['pending', 'pendingPermissions', 'questionWaiters']) {
    manager[field].set('request', {});
    assert.equal(busyManager(manager), true);
    manager[field].clear();
  }
  for (const patch of [{ status: 'running' }, { steering: true }, { pendingPermission: {} }, { question: {} }]) {
    manager.tasks.set('id', { ...task, ...patch });
    assert.equal(busyManager(manager), true);
  }
});

test('an idle race defers replacement, retries automatically and coalesces simultaneous clients', async () => {
  let current = { ...old, busy: true };
  let launches = 0;
  let releases = 0;
  const done = Promise.withResolvers();
  const ensure = createBrokerController({
    target: next, retryMs: 10,
    probe: async () => current,
    release: async () => ++releases === 1 ? 423 : 200,
    launch: async () => { launches++; current = next; done.resolve(); }
  });
  const initial = ensure();
  assert.equal(ensure(), initial);
  assert.equal((await initial).busy, true);
  assert.equal(releases, 0);
  current = old;
  const limit = setTimeout(() => done.reject(new Error('idle handoff did not run')), 3000);
  try {
    await done.promise;
    assert.equal((await ensure()).version, next.version);
    assert.equal(releases, 2);
    assert.equal(launches, 1);
  } finally {
    clearTimeout(limit);
  }
});

test('refused handoff and failed health probes do not launch another daemon', async () => {
  const options = { target: next, probe: async () => old, release: async () => 403, launch: () => assert.fail('unexpected launch') };
  await assert.rejects(createBrokerController(options)(), /refused/);
  await assert.rejects(createBrokerController({ ...options, probe: async () => { throw Error('timeout'); } })(), /timeout/);
});

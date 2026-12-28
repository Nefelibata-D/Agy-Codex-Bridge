import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'agy-permissions-'));
process.env.AGY_FOR_CODEX_STATE_DIR = dir;
process.env.AGY_BIN = 'mock-acp-only';
const { AgyAcpManager } = await import('../scripts/agy-acp.mjs');
const { PKG_ROOT } = await import('../scripts/paths.mjs');
after(() => rmSync(dir, { recursive: true, force: true }));

test('sidebar projects follow the active workspace and exclude installed versions, including history', (t) => {
  const { manager } = fixture(t);
  const cache = join(dir, 'plugins', 'cache', 'agy-codex-bridge', 'agy-for-codex', '1.1.0');
  const project = join(dir, 'work', '1.1.0');
  const other = join(dir, 'other');
  for (const path of [cache, project, other]) mkdirSync(path, { recursive: true });
  const env = { CODEX_HOME: dir, AGY_FOR_CODEX_PROJECTS: [cache, project].join(delimiter) };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  manager.tasks.set('old', { id: 'old', cwd: cache, status: 'completed', timeline: [] });
  const initial = manager.getSnapshot();
  assert.equal(initial.defaultCwd, '');
  assert.deepEqual(initial.projects, [project]);
  assert.equal(initial.tasks[0].cwd, cache);
  assert.equal(manager.getSnapshot(PKG_ROOT).defaultCwd, '');
  assert.equal(manager.getSnapshot(project).defaultCwd, project);
  const switched = manager.getSnapshot(other);
  assert.equal(switched.defaultCwd, other);
  assert.deepEqual(switched.projects, [other, project]);
  assert.equal(manager.getSnapshot('').defaultCwd, '');
});

test('new sidebar tasks require a real workspace and send the chosen cwd to ACP', async (t) => {
  const { manager, messages } = fixture(t);
  const start = (cwd) => manager.startTask({ source: 'ui', prompt: 'test', cwd });
  for (const cwd of [undefined, '.', PKG_ROOT, join(PKG_ROOT, 'scripts'), join(dir, 'missing')]) {
    await assert.rejects(start(cwd), /project directory/);
  }
  assert.equal(messages.length, 0);
  const task = await start(dir);
  assert.equal(task.cwd, dir);
  assert.equal(messages.find((m) => m.method === 'session/new').params.cwd, dir);
});

// Exercise the real JSON-RPC client, replacing only the child process.
function fixture(t, { session = {}, rpc = {} } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdin = new EventEmitter();
  proc.stdin.writable = true;
  proc.kill = () => {};
  const messages = [];
  let nextRequest = 100;
  const receive = (msg) => proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  proc.stdin.write = (line) => {
    const msg = JSON.parse(line);
    messages.push(msg);
    if (!msg.method || msg.id === undefined || msg.method === 'session/prompt') return;
    const result = msg.method === 'session/new'
      ? { sessionId: 's', modes: { currentModeId: 'default' }, ...session }
      : {};
    if (rpc[msg.method] === 'hold') return;
    queueMicrotask(() => receive({ id: msg.id, ...(rpc[msg.method] ?? { result }) }));
  };
  const spawn = t.mock.method(childProcess, 'spawn', () => proc);
  syncBuiltinESMExports();
  const manager = new AgyAcpManager({ stateFile: join(dir, t.name + '.json'), brokerPort: 1234 });
  manager.availableModels = [{ modelId: 'test-model' }];
  t.after(() => {
    manager.shutdown();
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  return {
    manager, receive, messages,
    start: (mode = 'plan') => manager.startTask({ prompt: 'test', mode, cwd: dir, name: 'test' }),
    request(options, toolCall = { title: 'Edit' }) {
      receive({ id: nextRequest++, method: 'session/request_permission', params: { sessionId: 's', toolCall, options } });
      return manager.listTasks()[0].pendingPermission?.id;
    },
    replies: () => messages.filter((m) => m.result?.outcome).map((m) => m.result.outcome),
    prompts: () => messages.filter((m) => m.method === 'session/prompt')
  };
}

const option = (kind, optionId = kind) => ({ kind, optionId, name: kind });
const rejected = { error: { code: -32602, message: 'mode rejected' } };

test('missing permission kind never changes scope or consumes the request', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  const permId = f.request([option('allow_always', 'allow-once'), option('reject_once')]);
  for (const decision of ['allow_once', 'deny_always']) {
    assert.throws(() => f.manager.resolveTaskPermission(id, { permId, decision }), /allow_always.*reject_once/);
  }
  assert.deepEqual(f.replies(), []);
  assert.equal(f.manager.getTask(id).pendingPermission.id, permId);
  f.manager.resolveTaskPermission(id, { permId, decision: 'deny' });
  assert.deepEqual(f.replies(), [{ outcome: 'selected', optionId: 'reject_once' }]);
});

test('approval binds task, permission, decision and exact option', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  const permId = f.request([option('allow_once', 'a'), option('allow_once', 'b'), option('allow_always')]);
  for (const args of [
    { decision: 'allow_once', optionId: 'a' },
    { permId: 'stale', decision: 'allow_always' },
    { permId, decision: 'allow_once' },
    { permId, decision: 'allow_once', optionId: 'allow_always' },
    { permId, decision: 'cancel', optionId: 'a' },
    { permId, optionId: 'a' }
  ]) assert.throws(() => f.manager.resolveTaskPermission(id, args));
  assert.throws(() => f.manager.resolvePermission(permId, 'missing'));
  assert.deepEqual(f.replies(), []);
  f.manager.resolveTaskPermission(id, { permId, decision: 'allow_once', optionId: 'b' });
  assert.deepEqual(f.replies(), [{ outcome: 'selected', optionId: 'b' }]);
  assert.equal(f.manager.getTask(id).pendingPermission, null);
});

test('auto only selects an unambiguous one-time grant', async (t) => {
  const f = fixture(t);
  const { id } = await f.start('auto');
  f.request([option('allow_always'), option('allow_once')]);
  const permId = f.request([option('allow_always')]);
  assert.deepEqual(f.replies(), [{ outcome: 'selected', optionId: 'allow_once' }]);
  f.manager.resolveTaskPermission(id, { permId, decision: 'cancel' });
  assert.deepEqual(f.replies().at(-1), { outcome: 'cancelled' });
});

test('a tool title alone cannot trigger internal approval', async (t) => {
  const f = fixture(t);
  await f.start();
  assert.ok(f.request([option('allow_once')], { title: 'notify_parent' }));
  assert.deepEqual(f.replies(), []);
});

test('rejected mode fails the turn without sending a prompt or claiming plan', async (t) => {
  const f = fixture(t, { rpc: { 'session/set_mode': rejected, 'session/set_config_option': rejected } });
  await assert.rejects(f.start(), /plan.*mode rejected/);
  const [task] = f.manager.listTasks();
  assert.equal(task.status, 'failed');
  assert.notEqual(task.mode, 'plan');
  assert.ok(task.finishedAt && task.timeline[0].finishedAt);
  assert.equal(f.prompts().length, 0);
});

test('mode uses the advertised config option and verifies the returned value', async (t) => {
  const configOptions = [{ category: 'mode', id: 'execution', currentValue: 'default' }];
  const f = fixture(t, { session: { configOptions }, rpc: { 'session/set_config_option': { result: { configOptions } } } });
  await assert.rejects(f.start(), /plan/);
  assert.equal(f.prompts().length, 0);
  assert.equal(f.messages.find((m) => m.method === 'session/set_config_option').params.configId, 'execution');
});

test('confirmed plan survives follow-ups and failed reconfiguration stops dispatch', async (t) => {
  const rpc = {};
  const f = fixture(t, { rpc });
  const { id, mode } = await f.start();
  assert.equal(mode, 'plan');
  f.receive({ id: f.prompts()[0].id, result: { stopReason: 'end_turn' } });
  await f.manager.waitTask(id);
  rpc['session/set_mode'] = rejected;
  await assert.rejects(f.manager.startTask({ taskId: id, prompt: 'continue' }), /plan/);
  assert.equal(f.prompts().length, 1);
  assert.equal(f.manager.getTask(id).status, 'failed');
});

test('persistent decisions require explicit matches and cannot be replayed', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  const permId = f.request([option('allow_always', 'remember')]);
  f.request([option('reject_always', 'never')]);
  f.manager.resolveTaskPermission(id, { permId, decision: 'allow_always' });
  const next = f.manager.getTask(id).pendingPermission.id;
  assert.notEqual(next, permId);
  assert.throws(() => f.manager.resolveTaskPermission(id, { permId, decision: 'deny_always' }));
  f.manager.resolveTaskPermission(id, { permId: next, decision: 'deny_always' });
  assert.deepEqual(f.replies(), [
    { outcome: 'selected', optionId: 'remember' }, { outcome: 'selected', optionId: 'never' }
  ]);
});

test('cancellation retires every outstanding approval including queued ones', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  const permId = f.request([option('allow_once')]);
  f.request([option('allow_once')]);
  await f.manager.cancelTask(id);
  assert.deepEqual(f.replies(), [{ outcome: 'cancelled' }, { outcome: 'cancelled' }]);
  assert.equal(f.manager.getTask(id).pendingPermission, null);
  assert.throws(() => f.manager.resolvePermission(permId, 'allow_once'));
});

test('registered parent tools can use one-time grants only', async (t) => {
  const f = fixture(t);
  await f.start();
  const tool = { rawInput: { ServerName: 'parent_bridge', ToolName: 'notify_parent' } };
  f.request([option('allow_always'), option('allow_once')], tool);
  assert.ok(f.request([option('allow_always')], tool));
  assert.deepEqual(f.replies(), [{ outcome: 'selected', optionId: 'allow_once' }]);
});

test('a config-mode success confirms the chosen value and permits dispatch', async (t) => {
  const configOptions = [{ id: 'mode', currentValue: 'plan' }];
  const f = fixture(t, {
    session: { configOptions: [{ id: 'mode', currentValue: 'default' }] },
    rpc: { 'session/set_config_option': { result: { configOptions } } }
  });
  assert.equal((await f.start()).mode, 'plan');
  assert.equal(f.prompts().length, 1);
  assert.equal(f.messages.some((m) => m.method === 'session/set_mode'), false);
});

test('a failed plan request stays mandatory on retry until confirmed', async (t) => {
  const rpc = { 'session/set_mode': rejected };
  const f = fixture(t, { rpc });
  await assert.rejects(f.start(), /mode rejected/);
  const [{ id }] = f.manager.listTasks();
  assert.equal(f.messages.some((m) => m.method === 'session/set_config_option'), false);
  delete rpc['session/set_mode'];
  const task = await f.manager.startTask({ taskId: id, prompt: 'retry' });
  assert.equal(task.mode, 'plan');
  assert.equal(f.prompts().length, 1);
  assert.equal(f.messages.at(-2).params.modeId, 'plan');
  assert.match(f.prompts()[0].params.prompt[0].text, /^\[Subagent Policy\]/);
});

test('cannot steer around a pending mode change or dispatch after cancellation', async (t) => {
  const f = fixture(t, { rpc: { 'session/set_mode': 'hold' } });
  const start = f.start();
  await new Promise((resolve) => setImmediate(resolve));
  const [{ id }] = f.manager.listTasks();
  const modeCall = f.messages.find((m) => m.method === 'session/set_mode');
  await assert.rejects(f.manager.steerTask(id, 'interrupt'), /configuration/);
  await assert.rejects(f.manager.setTaskConfig(id, { mode: 'auto' }), /configuration/);
  await f.manager.cancelTask(id);
  f.receive({ id: modeCall.id, result: {} });
  assert.equal((await start).status, 'cancelled');
  assert.equal(f.prompts().length, 0);
});

test('steering cancels pending grants and requires mode confirmation again', async (t) => {
  const rpc = {};
  const f = fixture(t, { rpc });
  const { id } = await f.start();
  f.request([option('allow_once')]);
  rpc['session/set_mode'] = rejected;
  const steer = f.manager.steerTask(id, 'redirect');
  f.receive({ id: f.prompts()[0].id, result: { stopReason: 'cancelled' } });
  await assert.rejects(steer, /plan.*mode rejected/);
  assert.deepEqual(f.replies(), [{ outcome: 'cancelled' }]);
  assert.equal(f.prompts().length, 1);
  assert.equal(f.manager.getTask(id).status, 'failed');
});

test('a successful redirection and follow-up each confirm the original mode', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  const steer = f.manager.steerTask(id, 'redirect');
  f.receive({ id: f.prompts()[0].id, result: { stopReason: 'cancelled' } });
  await steer;
  assert.equal(f.prompts()[1].params.prompt[0].text, 'redirect');
  f.receive({ id: f.prompts()[1].id, result: { stopReason: 'end_turn' } });
  await f.manager.waitTask(id);
  await f.manager.startTask({ taskId: id, prompt: 'continue' });
  assert.equal(f.prompts().length, 3);
  assert.deepEqual(f.messages.filter((m) => m.method === 'session/set_mode').map((m) => m.params.modeId),
    ['plan', 'plan', 'plan']);
});

test('a missing acknowledgement blocks launch and cannot silently enable auto', async (t) => {
  const f = fixture(t, { rpc: { 'session/set_mode': { result: null } } });
  await assert.rejects(f.start('auto'), /auto.*missing acknowledgement/);
  assert.equal(f.manager.listTasks()[0].mode, 'default');
  assert.equal(f.prompts().length, 0);
});

test('duplicate option identifiers cannot authorize via either approval path', async (t) => {
  const f = fixture(t);
  const { id } = await f.start('auto');
  const permId = f.request([option('allow_once', 'x'), option('allow_always', 'x')]);
  assert.throws(() => f.manager.resolvePermission(permId, 'x'));
  assert.throws(() => f.manager.resolveTaskPermission(id, { permId, decision: 'allow_once', optionId: 'x' }));
  assert.deepEqual(f.replies(), []);
  assert.equal(f.manager.getTask(id).pendingPermission.id, permId);
});

test('unknown task IDs never create a session or silently narrow a wait', async (t) => {
  const f = fixture(t);
  await assert.rejects(f.manager.startTask({ taskId: 'missing', prompt: 'continue' }), /Unknown task/);
  assert.deepEqual(f.messages, []);
  const { id } = await f.start();
  await assert.rejects(f.manager.waitAnyTasks([id, 'missing']), /Unknown task/);
  assert.throws(() => f.manager.getLogs('missing'), /Unknown task/);
  assert.equal(f.prompts().length, 1);
});

test('follow-ups inherit the original project and reject directory changes', async (t) => {
  const f = fixture(t);
  const { id } = await f.start();
  f.receive({ id: f.prompts()[0].id, result: { stopReason: 'end_turn' } });
  await f.manager.waitTask(id);
  await assert.rejects(f.manager.startTask({ taskId: id, prompt: 'redirect', cwd: tmpdir() }), /original project/);
  const followup = await f.manager.startTask({ taskId: id, prompt: 'continue' });
  assert.equal(followup.cwd, dir);
  assert.equal(f.messages.filter((msg) => msg.method === 'session/new').length, 1);
  const timed = await f.manager.waitTask(id, 0);
  assert.equal(timed.timedOut, true);
  assert.equal(timed.status, 'running');
  assert.equal(f.manager.getTask(id).timedOut, undefined);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolHandler, MCP_INSTRUCTIONS, TOOLS } from '../scripts/mcp-tools.mjs';

const taskId = 'agy-test';
const start = { prompt: 'review', name: 'Review', cwd: process.cwd(), wait: false };
const running = () => ({
  id: taskId, status: 'running', contextUsed: 5, contextSize: 10,
  timeline: [{ output: 'visible', thought: 'private', tools: [
    { title: 'Inspect', status: 'running', rawInput: 'private', rawOutput: 'private' }
  ] }]
});
function fixture() {
  const requests = [];
  let response;
  const call = createToolHandler({
    checkAgy() {},
    collectEnvDiagnostics: async () => ({ issues: [] }),
    brokerFetch: async (url, options) => {
      requests.push({ url, ...options });
      return response;
    }
  });
  return {
    requests,
    async run(name, args, reply) {
      response = reply;
      const { structuredContent, content } = await call(name, args);
      assert.deepEqual(structuredContent, JSON.parse(content[0].text));
      assert.doesNotMatch(content[0].text, /private/);
      for (const key of TOOLS.find((tool) => tool.name === name).outputSchema.required) {
        assert.ok(Object.hasOwn(structuredContent, key), `${name}: missing ${key}`);
      }
      return structuredContent;
    }
  };
}

test('eight tools advertise closed inputs, required approvals, and accurate side effects', () => {
  assert.equal(TOOLS.length, 8);
  assert.match(MCP_INSTRUCTIONS, /never expand permission scope/);
  for (const { name, annotations, inputSchema } of TOOLS) {
    const delegate = ['agy_run', 'agy_steer', 'agy_permission'].includes(name);
    const writes = delegate || name === 'agy_cancel';
    assert.equal(annotations.destructiveHint, writes);
    assert.equal(annotations.readOnlyHint, !writes);
    assert.equal(annotations.openWorldHint, delegate);
    assert.equal(inputSchema.additionalProperties, false);
    if (name === 'agy_permission') assert.ok(inputSchema.required.includes('permId'));
  }
});

test('invalid inputs fail before contacting a broker', async () => {
  const { requests, run } = fixture();
  for (const [name, args] of [
    ['agy_run', { prompt: 'x', name: 'test' }], ['agy_run', { prompt: 'x', cwd: start.cwd }],
    ['agy_run', { ...start, cwd: '.' }], ['agy_run', { ...start, cwd: import.meta.filename }],
    ['agy_run', { ...start, name: '  ' }], ['agy_run', { ...start, mode: 'invalid' }],
    ['agy_run', { ...start, prompt: '\t' }], ['agy_run', { ...start, title: 'alias' }],
    ['agy_run', { ...start, wait: 'false' }], ['agy_wait', { taskIds: [] }],
    ['agy_wait', { taskIds: ['a', 'a'] }], ['agy_wait', { timeoutSec: 181 }],
    ['agy_wait', { taskIds: ['   '] }], ['agy_logs', { limit: 1.5 }], ['agy_logs', { limit: 0 }],
    ['agy_status', { taskId: '..' }], ['agy_permission', { taskId, decision: 'allow_once' }],
    ['agy_permission', { taskId, permId: 'p', decision: 'cancel', optionId: 'o' }],
    ['agy_cancel', {}], ['agy_steer', { taskId }], ['agy_list', { extra: true }]
  ]) await assert.rejects(run(name, args));
  assert.equal(requests.length, 0);
});

test('launch, incremental progress, completion, and same-session continuation', async () => {
  const { requests, run } = fixture();
  const task = running();
  const first = await run('agy_run', start, task);
  assert.equal(first.event, 'started');
  assert.equal(first.context, '50.0%');
  assert.equal(first.outputPreview, 'visible');
  assert.equal(requests[0].requireStrictPermissions, true);
  assert.equal(requests[0].body.cwd, start.cwd);
  assert.equal((await run('agy_status', { taskId }, task)).unchanged, true);
  task.timeline[0].output += ' next';
  const progress = await run('agy_status', { taskId }, task);
  assert.equal(progress.outputPreview, 'next');
  assert.equal(progress.recentActions, undefined);
  task.timeline[0].blocks = [{ type: 'thought', text: 'private' }, { type: 'text', text: 'final' }];
  task.status = 'completed';
  const done = await run('agy_status', { taskId }, task);
  assert.equal(done.output, 'final');
  assert.equal(done.event, 'completed');
  assert.equal((await run('agy_status', { taskId }, task)).alreadyDelivered, true);
  await run('agy_run', { taskId, prompt: 'continue' }, running());
  assert.equal(requests.at(-1).body.cwd, undefined);
  assert.equal(requests.at(-1).body.wait, true);
});

test('approval and question events survive status deduplication and nonblocking decisions', async () => {
  const { requests, run } = fixture();
  const task = running();
  task.pendingPermission = { id: 'perm', title: 'edit', options: [{ optionId: 'o', kind: 'allow_once' }] };
  const pending = await run('agy_status', { taskId }, task);
  assert.equal(pending.event, 'permission_required');
  assert.equal((await run('agy_status', { taskId }, task)).pendingPermission.permId, 'perm');
  delete task.pendingPermission;
  task.pendingQuestion = { id: 'q', status: 'waiting', message: 'which file?' };
  const approved = await run('agy_permission', { taskId, permId: 'perm', decision: 'allow_once', wait: false },
    { task, ok: true, optionId: 'o' });
  assert.equal(approved.event, 'question_required');
  assert.equal(approved.pendingQuestion.msgId, 'q');
  assert.equal(requests.at(-1).body.permId, 'perm');
  assert.equal(requests.at(-1).requireStrictPermissions, true);
  delete task.pendingQuestion;
  const reply = await run('agy_steer', { taskId, prompt: 'main', wait: false },
    { ...task, repliedInPlace: true, answeredMsgId: 'q' });
  assert.equal(reply.answeredMsgId, 'q');
  assert.equal(requests.at(-1).requireStrictPermissions, true);
});

test('wait returns objects for zero, one or multiple tasks and preserves timeout', async () => {
  const { requests, run } = fixture();
  const task = running();
  assert.equal((await run('agy_wait', {}, { wokenBy: 'none', tasks: [] })).event, 'idle');
  const timed = await run('agy_wait', { taskIds: [taskId], timeoutSec: 5 }, { wokenBy: 'timeout', tasks: [task] });
  assert.equal(timed.event, 'timeout');
  assert.equal(timed.tasks[0].status, 'running');
  assert.equal(requests.at(-1).body.timeoutMs, 5000);
  assert.equal((await run('agy_status', { taskId, wait: true }, { ...task, timedOut: true })).event, 'timeout');
  const group = await run('agy_wait', {}, { wokenBy: 'completed', tasks: [
    { ...task, status: 'completed' }, { ...task, id: 'agy-other', status: 'failed', error: 'failed' }
  ] });
  assert.deepEqual(group.tasks.map((t) => t.event), ['completed', 'failed']);
  assert.equal(group.tasks[0].output, 'visible');
  assert.equal(group.tasks[1].error, 'failed');
  assert.equal((await run('agy_cancel', { taskId }, { ...task, status: 'cancelled' })).event, 'cancelled');
});

test('listing and diagnostics contain no raw prompts or RPC payloads', async () => {
  const { run } = fixture();
  const list = await run('agy_list', {}, { tasks: [{ ...running(), prompt: 'private', title: 'Review', cwd: start.cwd }] });
  assert.equal(list.tasks[0].taskId, taskId);
  const logs = [{ dir: 'send', text: 'private' }, { dir: 'warn', text: 'warning' }];
  assert.equal((await run('agy_logs', {}, { logs })).logs.length, 1);
  assert.equal((await run('agy_logs', { taskId }, { logs })).taskId, taskId);
});

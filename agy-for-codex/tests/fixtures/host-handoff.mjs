// Entirely in-memory broker transport. Never bind a port, launch agy or attach to Desktop.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import { Script } from 'node:vm';
import { AgyAcpManager } from '../../scripts/agy-acp.mjs';
import { readHandoffKey } from '../../scripts/broker-lifecycle.mjs';

let manager;
AgyAcpManager.prototype.warmupMetadata = async function () { manager = this; };
let handler;
let socket;
let listening = false;
http.createServer = (fn) => {
  handler = fn;
  return Object.assign(new EventEmitter(), {
    listen(port, host, ready) { listening = true; ready(); },
    close() { listening = false; }
  });
};
globalThis.fetch = async (url) => {
  assert.equal(url, 'http://127.0.0.1:9229/json/list');
  return { ok: true, json: async () => [{ type: 'page', id: 'fixture', url: 'app://test', webSocketDebuggerUrl: 'ws://fixture' }] };
};
const calls = [];
globalThis.WebSocket = class extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  constructor() {
    super();
    socket = this;
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(message) {
    const { id, method, params } = JSON.parse(message);
    calls.push(method);
    if (params.expression) new Script(params.expression);
    if (params.source) new Script(params.source);
    const result = method === 'Runtime.evaluate' ? { result: { value: true } } : { identifier: 'script-1' };
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })));
  }
  close() { this.dispatchEvent(new Event('close')); }
};

async function request(url, data = null, origin) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  Object.assign(req, { url, method: data ? 'POST' : 'GET', headers: { 'content-type': 'application/json', origin } });
  const res = Object.assign(new EventEmitter(), {
    setHeader() {},
    writeHead(status) { this.status = status; return this; },
    end(body) { this.body = body && JSON.parse(body); }
  });
  await handler(req, res);
  return res;
}
await import('../../scripts/cdp-host.mjs');
await new Promise((resolve) => setImmediate(resolve));
try {
  const info = (await request('/health')).body;
  assert.equal(info.busy, false);
  assert.equal(info.sidebarInjected, true);
  assert.equal(info.cdpConnected, true);
  assert.ok(!('key' in info));
  const sidebar = (await request('/snapshot')).body;
  assert.equal(sidebar.pluginVersion, info.version);
  assert.equal(sidebar.defaultCwd, '');
  assert.ok(!sidebar.projects.includes(process.cwd()));
  const cwd = process.env.AGY_FOR_CODEX_STATE_DIR;
  const payload = JSON.stringify({ path: '/active-conversation', method: 'POST', body: { conversationId: 'test', cwd } });
  const event = JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__agyEmbedAction', payload } });
  socket.dispatchEvent(new MessageEvent('message', { data: event }));
  const updated = (await request('/snapshot')).body;
  assert.equal(updated.defaultCwd, cwd);
  assert.equal(updated.projects[0], cwd);
  assert.ok(!('updateState' in sidebar));
  for (const action of ['check', 'apply', 'config', 'dismiss', 'simulate']) {
    assert.equal((await request('/update/' + action, {})).status, 404);
  }
  assert.equal((await request('/reload-ui', {})).status, 200);
  assert.equal(calls.filter((m) => m === 'Page.addScriptToEvaluateOnNewDocument').length, 2);
  assert.ok(calls.includes('Page.removeScriptToEvaluateOnNewDocument'));
  assert.ok(!calls.includes('Page.reload'));
  const key = readHandoffKey(18929);
  const handoff = { version: '999.0.0', handoff: 1, key };
  const route = '/broker/handoff';
  async function draft(hasDraft) {
    const payload = JSON.stringify({ path: '/sidebar/draft', method: 'POST', body: { hasDraft } });
    const data = JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__agyEmbedAction', payload } });
    socket.dispatchEvent(new MessageEvent('message', { data }));
    await new Promise((resolve) => setImmediate(resolve));
  }
  await draft(true);
  assert.equal((await request(route, handoff)).status, 423);
  await draft(false);
  assert.equal((await request(route, { ...handoff, key: 'wrong' })).status, 403);
  assert.equal((await request(route, handoff, 'https://example.org')).status, 403);
  manager.pendingPermissions.set('pending', {});
  assert.equal((await request(route, handoff)).status, 423);
  assert.ok(listening);
  manager.pendingPermissions.clear();
  const released = await request(route, handoff);
  assert.equal(released.status, 200);
  assert.equal(released.body.released, true);
  assert.equal(listening, false);
  assert.equal((await request('/tasks', {})).status, 503);
  console.log('Handoff verified');
  process.exit(0);
} catch (err) {
  console.error(err);
  process.exit(1);
}

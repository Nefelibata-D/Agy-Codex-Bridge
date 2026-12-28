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
let reconnect;
globalThis.setInterval = (fn, ms) => {
  if (ms === 2500) reconnect = fn;
};
const target = (id, url, main = false, focused = false) => ({
  type: 'page', id, url, webSocketDebuggerUrl: 'ws://fixture/' + id, main, focused
});
const main = target('main', 'app://-/index.html?restoreLastRoute=1#thread', true);
const overlay = target('overlay', 'app://-/index.html?initialRoute=%2Favatar-overlay');
const other = target('other', 'https://example.invalid/');
const excluded = [
  overlay, other,
  target('hash', 'app://-/index.html#initialRoute=%2Favatar-overlay', true),
  { ...main, type: 'webview' }, { ...main, type: 'shared_worker' },
  { ...main, webSocketDebuggerUrl: '' }, { ...main, url: 'malformed' }
];
const second = target('second', 'app://-/index.html', true, true);
const loading = target('loading', 'app://-/index.html');
let targets = excluded;
http.createServer = (fn) => {
  handler = fn;
  return Object.assign(new EventEmitter(), {
    listen(port, host, ready) { listening = true; ready(); },
    close() { listening = false; }
  });
};
globalThis.fetch = async (url) => {
  assert.equal(url, 'http://127.0.0.1:9229/json/list');
  return { ok: true, json: async () => targets };
};
const calls = [];
const attached = [];
const probed = [];
globalThis.WebSocket = class extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  constructor(url) {
    super();
    this.page = targets.find((t) => t.webSocketDebuggerUrl === url);
    probed.push(this.page.id);
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(message) {
    const { id, method, params } = JSON.parse(message);
    calls.push(method);
    const script = params.expression && new Script(params.expression);
    let result = {};
    if (id === 0) {
      const window = {};
      window.top = window;
      const document = {
        querySelector: (selector) => selector === '[data-app-shell-main-surface]' && this.page.main,
        hasFocus: () => this.page.focused
      };
      const value = script.runInNewContext({ document, window, location: { href: this.page.url }, URL, URLSearchParams });
      result = { result: { value } };
    } else if (method === 'Runtime.addBinding') {
      socket = this;
      attached.push(this.page.id);
    } else if (method === 'Runtime.evaluate') {
      result = { result: { value: true } };
    }
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })));
  }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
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
  async function retry(pages) {
    targets = pages;
    await reconnect();
    await new Promise((resolve) => setImmediate(resolve));
    return (await request('/health')).body;
  }
  assert.deepEqual(probed, []);
  const waiting = (await request('/health')).body;
  assert.equal(waiting.cdpReachable, true);
  assert.equal(waiting.cdpConnected, false);
  assert.equal(waiting.sidebarInjected, false);
  assert.equal(waiting.launcherState, 'unknown');
  assert.equal((await retry([other])).cdpConnected, false);
  assert.deepEqual(probed, []);
  assert.equal((await retry([loading, overlay])).cdpConnected, false);
  assert.deepEqual(attached, []);
  assert.equal((await retry([main, { ...second, focused: false }])).cdpConnected, false);
  assert.deepEqual(attached, []);
  assert.equal((await retry([other, overlay, main])).cdpTargetRole, 'main');
  assert.deepEqual(attached, ['main']);
  socket.close();
  assert.equal((await retry([overlay])).sidebarInjected, false);
  assert.equal((await retry([overlay, main])).cdpTargetRole, 'main');
  socket.close();
  assert.equal((await retry([main, second])).sidebarInjected, true);
  assert.deepEqual(attached, ['main', 'main', 'second']);
  socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method: 'Runtime.executionContextsCleared' }) }));
  assert.equal((await retry([])).cdpTargetRole, null);
  assert.equal((await retry([main])).sidebarInjected, true);
  socket.close();
  await retry([main, overlay]);
  assert.deepEqual(attached, ['main', 'main', 'second', 'main', 'main']);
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
  assert.equal(attached.length, 6);
  assert.ok(!calls.includes('Page.addScriptToEvaluateOnNewDocument'));
  assert.ok(!calls.includes('Page.reload'));
  const key = readHandoffKey(18929);
  const handoff = { version: '999.0.0', handoff: 1, key };
  const route = '/broker/handoff';
  async function sidebarEvent(path, body) {
    const payload = JSON.stringify({ path, method: 'POST', body });
    const data = JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: '__agyEmbedAction', payload } });
    socket.dispatchEvent(new MessageEvent('message', { data }));
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const state of ['waiting', 'missing', 'visible', 'waiting']) {
    await sidebarEvent('/sidebar/launcher', { state });
    const health = (await request('/health')).body;
    assert.equal(health.launcherState, state);
    assert.equal(health.sidebarInjected, true);
    assert.ok(!JSON.stringify(health).includes('app://'));
  }
  await sidebarEvent('/sidebar/draft', { hasDraft: true });
  assert.equal((await request(route, handoff)).status, 423);
  await sidebarEvent('/sidebar/draft', { hasDraft: false });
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

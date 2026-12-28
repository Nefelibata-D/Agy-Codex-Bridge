#!/usr/bin/env node
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgyAcpManager } from './agy-acp.mjs';
import { mainDocument, connectMainWindow } from './cdp-target.mjs';
import { brokerIdentity, busyManager, createHandoffKey, handoffStatus } from './broker-lifecycle.mjs';
import { findCodexNotificationSound, getBrokerLogFile } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CDP_PORT = Number(process.env.CODEX_CDP_PORT || 9229);
const BROKER_PORT = Number(process.env.AGY_CODEX_BROKER_PORT || 18929);
let handoffKey;
let draining = false;
let inFlight = 0;
let hasDraft = false;
const busy = () => hasDraft || inFlight > 0 || busyManager(manager);
const BROKER_LOG_FILE = getBrokerLogFile();
const MAX_BROKER_LOG_BYTES = 2 * 1024 * 1024;

function appendBrokerLog(level, args) {
  try {
    fs.mkdirSync(path.dirname(BROKER_LOG_FILE), { recursive: true });
    if (fs.existsSync(BROKER_LOG_FILE) && fs.statSync(BROKER_LOG_FILE).size > MAX_BROKER_LOG_BYTES) {
      const tail = fs.readFileSync(BROKER_LOG_FILE, 'utf8').slice(-256 * 1024);
      fs.writeFileSync(BROKER_LOG_FILE, tail, 'utf8');
    }
    const line = `${new Date().toISOString()} [${level}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    fs.appendFileSync(BROKER_LOG_FILE, line, 'utf8');
  } catch {}
}

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origErr = console.error.bind(console);
console.log = (...args) => { appendBrokerLog('INFO', args); origLog(...args); };
console.warn = (...args) => { appendBrokerLog('WARN', args); origWarn(...args); };
console.error = (...args) => { appendBrokerLog('ERROR', args); origErr(...args); };

process.on('uncaughtException', (err) => {
  console.error('[cdp-host] Uncaught exception:', err?.stack || err?.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[cdp-host] Unhandled rejection:', reason?.stack || reason?.message || reason);
});
const EMBED_SCRIPT_PATH = path.join(__dirname, 'client-embed.js');
const UI_DIST_DIR = path.resolve(__dirname, '..', 'ui', 'dist');
const UI_JS = path.join(UI_DIST_DIR, 'assets', 'app.js');
const UI_CSS = path.join(UI_DIST_DIR, 'assets', 'app.css');
const UI_FILES = [path.join(UI_DIST_DIR, 'index.html'), UI_JS, UI_CSS, EMBED_SCRIPT_PATH];

function missingUiFiles() {
  return UI_FILES.filter((file) => {
    const info = fs.statSync(file, { throwIfNoEntry: false });
    return !info?.isFile() || info.size === 0;
  });
}

const manager = new AgyAcpManager({
  defaultCwd: process.env.AGY_DEFAULT_CWD,
  autoApprove: process.env.AGY_AUTO_APPROVE !== 'false',
  brokerPort: BROKER_PORT
});
manager.on('stderr', (text) => console.warn('[agy-acp stderr]', text));
manager.on('exit', ({ code, signal }) => console.warn(`[agy-acp exit] code=${code} signal=${signal}`));

/** @type {Set<http.ServerResponse>} */
const sseClients = new Set();
let sseTimer = null;
let sseDirty = false;
let activeConversation = { id: null, title: '', cwd: '', project: '' };
let cachedApprovalSound = undefined;

function getApprovalSoundPayload() {
  if (cachedApprovalSound !== undefined) return cachedApprovalSound;
  try {
    const soundPath = findCodexNotificationSound();
    if (soundPath && fs.existsSync(soundPath)) {
      const buf = fs.readFileSync(soundPath);
      if (buf.length > 0 && buf.length <= 2 * 1024 * 1024) {
        cachedApprovalSound = {
          ok: true,
          mime: 'audio/wav',
          name: path.basename(soundPath),
          dataBase64: buf.toString('base64')
        };
        return cachedApprovalSound;
      }
    }
  } catch {}
  cachedApprovalSound = { ok: false };
  return cachedApprovalSound;
}

function normalizeCwdKey(cwd) {
  if (!cwd || typeof cwd !== 'string') return '';
  return path.resolve(cwd).replace(/[\\/]+$/, '').toLowerCase();
}

function resolveParentConversationForTask(body) {
  const explicitId = body.parentConversationId || null;
  const explicitTitle = body.parentConversationTitle || '';
  if (explicitId) return { id: explicitId, title: explicitTitle };

  const taskCwdKey = normalizeCwdKey(body.cwd);
  const existingTasks = manager.listTasks();
  const activeId = activeConversation.id || null;
  const activeTitle = activeConversation.title || '';
  const activeCwdKey = normalizeCwdKey(activeConversation.cwd);
  const activeProject = (activeConversation.project || '').trim().toLowerCase();

  // Protect background chats from being misattributed when the user switches to a different project in Codex Desktop
  if (taskCwdKey) {
    const activeKnownTask = existingTasks.find(
      (t) =>
        ((activeId && t.parentConversationId === activeId) ||
          (!activeId && activeTitle && t.parentConversationTitle === activeTitle)) &&
        normalizeCwdKey(t.cwd)
    );
    const effectiveActiveCwd = activeCwdKey || (activeKnownTask ? normalizeCwdKey(activeKnownTask.cwd) : '');
    const sameCwdTask = existingTasks.find(
      (t) =>
        normalizeCwdKey(t.cwd) === taskCwdKey &&
        (t.parentConversationId || t.parentConversationTitle)
    );
    const cwdBase = path.basename(taskCwdKey).toLowerCase();
    const activeIsDifferentProject =
      Boolean(effectiveActiveCwd && effectiveActiveCwd !== taskCwdKey) ||
      Boolean(!effectiveActiveCwd && activeProject && cwdBase && activeProject !== cwdBase);

    if (activeIsDifferentProject) {
      if (sameCwdTask) {
        return {
          id: sameCwdTask.parentConversationId || null,
          title: sameCwdTask.parentConversationTitle || ''
        };
      }
      return { id: null, title: '' };
    }

    if (sameCwdTask) {
      const activeMentionsProject = Boolean(cwdBase && activeTitle.toLowerCase().includes(cwdBase));
      if (!activeId && !activeMentionsProject && sameCwdTask.parentConversationId) {
        return {
          id: sameCwdTask.parentConversationId,
          title: sameCwdTask.parentConversationTitle || ''
        };
      }
      if (!activeId && activeTitle && sameCwdTask.parentConversationTitle === activeTitle && sameCwdTask.parentConversationId) {
        return {
          id: sameCwdTask.parentConversationId,
          title: activeTitle
        };
      }
    }
  }

  return { id: activeId, title: activeTitle };
}

function buildSnapshot() {
  return {
    ...manager.getSnapshot(activeConversation.cwd),
    activeConversation,
    pluginVersion: brokerIdentity.version
  };
}

/** @type {WebSocket | null} */
let cdpWs = null;
let discovering = false;
let cdpReachable = null;
let launcherState = 'unknown';
let sidebarInjected = false;
let cdpMsgId = 1;
const cdpPending = new Map();
let cdpPushTimer = null;
let cdpPushDirty = false;

function broadcastSse() {
  if (sseClients.size === 0) return;
  const payload = `event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function scheduleBroadcast() {
  sseDirty = true;
  if (!sseTimer) {
    sseTimer = setTimeout(() => {
      sseTimer = null;
      if (!sseDirty) return;
      sseDirty = false;
      broadcastSse();
    }, 50);
  }
  cdpPushDirty = true;
  if (!cdpPushTimer) {
    cdpPushTimer = setTimeout(() => {
      cdpPushTimer = null;
      if (!cdpPushDirty) return;
      cdpPushDirty = false;
      pushSummaryToPage().catch(() => {});
    }, 120);
  }
}

function cdpCall(method, params = {}) {
  if (!cdpWs || cdpWs.readyState !== WebSocket.OPEN) {
    return Promise.reject(new Error('CDP not connected'));
  }
  const id = cdpMsgId++;
  return new Promise((resolve, reject) => {
    cdpPending.set(id, { resolve, reject });
    cdpWs.send(JSON.stringify({ id, method, params }));
  });
}

async function pushSummaryToPage() {
  if (!sidebarInjected || !cdpWs || cdpWs.readyState !== WebSocket.OPEN) return;
  const payload = JSON.stringify(buildSnapshot());
  await cdpCall('Runtime.evaluate', {
    expression: `window.__agyEmbedSync && window.__agyEmbedSync(${payload});`,
    silent: true
  });
}

async function injectEmbedShell() {
  const ws = cdpWs;
  sidebarInjected = false;
  launcherState = 'unknown';
  const missing = missingUiFiles();
  if (missing.length) throw new Error(`Missing or empty sidebar files: ${missing.join(', ')}`);
  const uiCss = fs.readFileSync(UI_CSS, 'utf8');
  const uiJs = fs.readFileSync(UI_JS, 'utf8');
  const embedJs = fs.readFileSync(EMBED_SCRIPT_PATH, 'utf8');
  const bundle = `window.__AGY_UI_CSS__ = ${JSON.stringify(uiCss)};\n${uiJs}\n${embedJs}`;

  await cdpCall('Runtime.enable');
  if (ws !== cdpWs) return;
  await cdpCall('Runtime.addBinding', { name: '__agyEmbedAction' });
  if (ws !== cdpWs) return;
  // Bind to this document only. A navigation must pass discovery again.
  const mounted = await cdpCall('Runtime.evaluate', {
    expression: `(() => {
      if (!(${mainDocument})) return false;
      ${bundle}
      return typeof window.__agyEmbedSync === 'function';
    })()`, returnByValue: true
  });
  if (ws !== cdpWs) return;
  if (mounted.exceptionDetails || mounted.result?.value !== true) {
    throw new Error(mounted.exceptionDetails?.exception?.description || 'Sidebar injection failed');
  }
  sidebarInjected = true;
  await pushSummaryToPage();
  console.log('[cdp-host] Loaded sidebar script in the Codex main window');
}

function openExternalTarget(target) {
  if (!target || typeof target !== 'string') throw new Error('Missing target');
  let clean = target.trim();
  if (/^file:\/\//i.test(clean)) {
    clean = clean.split('#')[0];
    try {
      clean = fileURLToPath(clean);
    } catch {
      clean = decodeURIComponent(clean.replace(/^file:\/\/\/?/i, ''));
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(clean)) clean = clean.slice(1);
    }
  }
  if (process.platform === 'win32') {
    const escaped = clean.replace(/'/g, "''");
    const p = spawn('powershell.exe', ['-NoProfile', '-Command', `Start-Process -FilePath '${escaped}'`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    p.unref();
  } else if (process.platform === 'darwin') {
    const p = spawn('open', [clean], { detached: true, stdio: 'ignore' });
    p.unref();
  } else {
    const p = spawn('xdg-open', [clean], { detached: true, stdio: 'ignore' });
    p.unref();
  }
  return { ok: true, target: clean };
}

function readLocalFilePreview(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') throw new Error('Missing path');
  let clean = rawPath.trim();
  let startLine = null;
  let endLine = null;
  const hashIdx = clean.indexOf('#');
  if (hashIdx >= 0) {
    const frag = clean.slice(hashIdx + 1);
    clean = clean.slice(0, hashIdx);
    const lm = frag.match(/^L(\d+)(?:-L?(\d+))?$/i);
    if (lm) {
      startLine = Number(lm[1]);
      endLine = lm[2] ? Number(lm[2]) : startLine;
    }
  }
  if (/^file:\/\//i.test(clean)) {
    try {
      clean = fileURLToPath(clean);
    } catch {
      clean = decodeURIComponent(clean.replace(/^file:\/\/\/?/i, ''));
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(clean)) clean = clean.slice(1);
    }
  } else {
    try {
      clean = decodeURIComponent(clean);
    } catch {}
    if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(clean)) clean = clean.slice(1);
  }
  if (!fs.existsSync(clean)) throw new Error(`File not found: ${clean}`);
  const stat = fs.statSync(clean);
  if (stat.isDirectory()) throw new Error(`Path is a directory: ${clean}`);
  const maxBytes = 128 * 1024;
  const fd = fs.openSync(clean, 'r');
  try {
    const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const content = buf.subarray(0, bytesRead).toString('utf8');
    return {
      path: clean,
      name: path.basename(clean),
      ext: path.extname(clean).replace(/^\./, '').toLowerCase(),
      size: stat.size,
      truncated: stat.size > maxBytes,
      startLine,
      endLine,
      content
    };
  } finally {
    fs.closeSync(fd);
  }
}

async function handleEmbedAction(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  const { reqId, path: apiPath = '', method = 'GET', body = {} } = msg || {};
  const reply = async (ok, data, error) => {
    if (!reqId) return;
    await cdpCall('Runtime.evaluate', {
      expression: `window.__agyEmbedReply && window.__agyEmbedReply(${JSON.stringify({ reqId, ok, data, error })});`,
      silent: true
    }).catch(() => {});
  };
  try {
    const url = new URL(apiPath, 'http://127.0.0.1');
    const p = url.pathname;
    if (method === 'POST' && p === '/sidebar/launcher') {
      if (['waiting', 'visible', 'missing'].includes(body.state)) launcherState = body.state;
      return;
    }
    if (method === 'POST' && p === '/sidebar/draft') {
      hasDraft = body.hasDraft === true;
      return;
    }
    if (method === 'GET' && p === '/snapshot') return reply(true, buildSnapshot());
    if (method === 'GET' && p === '/sound/approval') return reply(true, getApprovalSoundPayload());
    if (method === 'POST' && p === '/active-conversation') {
      const nextId = typeof body?.conversationId === 'string' ? body.conversationId : null;
      const nextTitle = typeof body?.title === 'string' ? body.title : '';
      const nextCwd = typeof body?.cwd === 'string' ? body.cwd : '';
      const nextProject = typeof body?.project === 'string' ? body.project : '';
      if (
        nextId !== activeConversation.id ||
        nextTitle !== activeConversation.title ||
        nextCwd !== activeConversation.cwd ||
        nextProject !== activeConversation.project
      ) {
        activeConversation = { id: nextId, title: nextTitle, cwd: nextCwd, project: nextProject };
        scheduleBroadcast();
      }
      return reply(true, activeConversation);
    }
    if (method === 'POST' && p === '/warmup') {
      await manager.warmupMetadata();
      scheduleBroadcast();
      return reply(true, buildSnapshot());
    }
    if (method === 'GET' && p === '/sessions') {
      return reply(true, { sessions: await manager.listRemoteSessions(url.searchParams.get('cwd') || undefined) });
    }
    if (method === 'DELETE' && p.startsWith('/sessions/')) {
      const sid = decodeURIComponent(p.slice('/sessions/'.length));
      return reply(true, await manager.deleteRemoteSession(sid));
    }
    if (method === 'POST' && p === '/sessions/load') {
      return reply(true, await manager.loadSession(body || {}));
    }
    if (method === 'POST' && p === '/tasks') {
      const parentConv = resolveParentConversationForTask(body || {});
      const task = await manager.startTask({
        prompt: body.prompt,
        name: body.name,
        title: body.title,
        cwd: body.cwd,
        additionalDirectories: body.additionalDirectories,
        model: body.model,
        mode: body.mode,
        thoughtLevel: body.thoughtLevel,
        taskId: body.taskId,
        sessionId: body.sessionId,
        parentConversationId: parentConv.id,
        parentConversationTitle: parentConv.title,
        source: body.source || 'ui'
      });
      return reply(true, task);
    }
    if (method === 'POST' && p === '/file/read') {
      return reply(true, readLocalFilePreview(body?.path || ''));
    }
    if (method === 'POST' && p === '/open-external') {
      return reply(true, openExternalTarget(body?.target || ''));
    }
    if (method === 'POST' && p.startsWith('/permissions/') && p.endsWith('/resolve')) {
      const permId = decodeURIComponent(p.slice('/permissions/'.length, -'/resolve'.length));
      return reply(true, manager.resolvePermission(permId, body?.optionId ?? null, { resolvedBy: 'ui' }));
    }
    if (method === 'DELETE' && p === '/tasks') {
      return reply(true, await manager.clearAllTasks());
    }
    if (p.startsWith('/tasks/')) {
      const [rawId, sub] = p.slice('/tasks/'.length).split('/');
      const id = decodeURIComponent(rawId || '');
      if (method === 'DELETE' && !sub) return reply(true, await manager.closeTask(id));
      if (method === 'POST' && sub === 'cancel') return reply(true, await manager.cancelTask(id));
      if (method === 'POST' && sub === 'steer') return reply(true, await manager.steerTask(id, body.prompt));
      if (method === 'POST' && sub === 'fork') return reply(true, await manager.forkTask(id, body.cwd));
      if (method === 'POST' && sub === 'config') return reply(true, await manager.setTaskConfig(id, body || {}));
    }
    return reply(false, null, `Unsupported API: ${method} ${p}`);
  } catch (err) {
    return reply(false, null, err.message || String(err));
  }
}

async function tryConnectCdp() {
  if (draining || discovering || cdpWs) return;
  discovering = true;
  let ws;
  try {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(1500) });
    const pages = res.ok ? await res.json() : null;
    cdpReachable = Array.isArray(pages);
    if (!cdpReachable) return;
    ws = await connectMainWindow(pages);
    if (!ws) return;
    if (draining) return ws.close();
  } catch {
    cdpReachable = false;
    return;
  } finally {
    discovering = false;
  }
  cdpWs = ws;

  ws.addEventListener('message', (ev) => {
    let data;
    try {
      data = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (data.id !== undefined) {
      const pending = cdpPending.get(data.id);
      if (pending) {
        cdpPending.delete(data.id);
        if (data.error) pending.reject(new Error(data.error.message || 'CDP error'));
        else pending.resolve(data.result);
      }
      return;
    }
    if (data.method === 'Runtime.executionContextsCleared') {
      ws.close();
      return;
    }
    if (data.method === 'Runtime.bindingCalled' && data.params?.name === '__agyEmbedAction') {
      if (draining) return;
      inFlight++;
      handleEmbedAction(data.params.payload).finally(() => { inFlight--; });
    }
  });
  ws.addEventListener('close', () => {
    if (cdpWs !== ws) return;
    cdpWs = null;
    cdpReachable = null;
    launcherState = 'unknown';
    sidebarInjected = false;
    hasDraft = false;
    activeConversation = { id: null, title: '', cwd: '', project: '' };
    for (const { reject } of cdpPending.values()) reject(new Error('CDP closed'));
    cdpPending.clear();
  });
  ws.addEventListener('error', () => ws.close());
  injectEmbedShell().catch((err) => {
    console.error('[cdp-host] Inject failed:', err.message);
    ws.close();
  });
}

manager.on('task', () => {
  scheduleBroadcast();
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8'
};

function serveStatic(reqPath, res) {
  const safePath = reqPath === '/' || reqPath === '/ui' || reqPath === '/ui/' ? '/index.html' : reqPath.replace(/^\/ui/, '');
  const fullPath = path.resolve(UI_DIST_DIR, '.' + safePath);
  if (!fullPath.startsWith(UI_DIST_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    const indexHtml = path.join(UI_DIST_DIR, 'index.html');
    if (fs.existsSync(indexHtml)) {
      const buf = fs.readFileSync(indexHtml);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length });
      res.end(buf);
      return true;
    }
    return false;
  }
  const ext = path.extname(fullPath);
  const buf = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': buf.length
  });
  res.end(buf);
  return true;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${BROKER_PORT}`);
  const p = url.pathname;

  if (draining) return sendJson(res, 503, { error: 'Broker is switching versions' });
  if (p === '/broker/handoff') {
    if (req.method !== 'POST' || req.headers.origin || req.headers['content-type'] !== 'application/json') {
      res.writeHead(403).end();
      return;
    }
    try {
      const request = await readBody(req);
      // Check again after reading the body. No await between the idle check and shutdown.
      const status = draining ? 409 : handoffStatus(request, handoffKey, busy());
      if (status !== 200) return sendJson(res, status, { released: false });
      manager.shutdown({ requireSave: true });
      draining = true;
      server.close();
      for (const client of sseClients) client.end();
      cdpWs?.close();
      res.setHeader('Connection', 'close');
      res.once('close', () => process.exit(0));
      return sendJson(res, 200, { released: true });
    } catch (err) {
      return sendJson(res, 500, { error: err.message });
    }
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS'
    });
    return res.end();
  }

  try {
    if (req.method === 'GET' && p === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      sseClients.add(res);
      res.write(`event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
      // Warm up available models/modes once in background if empty
      if (manager.availableModels.length === 0) {
        manager
          .warmupMetadata()
          .then(() => scheduleBroadcast())
          .catch(() => {});
      }
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (req.method === 'GET' && p === '/health') {
      return sendJson(res, 200, {
        ok: true,
        ...brokerIdentity,
        busy: busy(),
        hasDraft,
        strictPermissions: true,
        cdpReachable,
        cdpConnected: Boolean(cdpWs && cdpWs.readyState === WebSocket.OPEN),
        cdpTargetRole: cdpWs?.readyState === WebSocket.OPEN ? 'main' : null,
        sidebarInjected,
        launcherState,
        cdpPort: CDP_PORT,
        agentInfo: manager.agentInfo,
        taskCount: manager.tasks.size,
        uiBuilt: missingUiFiles().length === 0
      });
    }
    inFlight++;
    try {
      return await handleRequest(req, res, url, p);
    } finally {
      inFlight--;
    }
  } catch (err) {
    return sendJson(res, 500, { error: err.message || String(err) });
  }
});

async function handleRequest(req, res, url, p) {
  if (req.method === 'POST' && p === '/reload-ui') {
    await injectEmbedShell();
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/codex/insert') {
    const body = await readBody(req);
    const text = JSON.stringify(String(body.text || ''));
    await cdpCall('Runtime.evaluate', {
      expression: `window.__agyEmbedInsert && window.__agyEmbedInsert(${text});`,
      silent: true
    }).catch(() => {});
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/codex/close') {
    await cdpCall('Runtime.evaluate', {
      expression: `window.__agyEmbedClose && window.__agyEmbedClose();`,
      silent: true
    }).catch(() => {});
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/snapshot') {
    return sendJson(res, 200, buildSnapshot());
  }
  if (req.method === 'GET' && p === '/sound/approval') {
    return sendJson(res, 200, getApprovalSoundPayload());
  }
  if (req.method === 'POST' && p === '/warmup') {
    return sendJson(res, 200, await manager.warmupMetadata());
  }
  if (req.method === 'GET' && p === '/logs') {
    return sendJson(res, 200, { logs: manager.getLogs() });
  }
  if (req.method === 'GET' && p === '/sessions') {
    const cwd = url.searchParams.get('cwd') || undefined;
    return sendJson(res, 200, { sessions: await manager.listRemoteSessions(cwd) });
  }
  if (req.method === 'POST' && p === '/sessions/load') {
    const body = await readBody(req);
    return sendJson(res, 200, await manager.loadSession(body));
  }
  if (req.method === 'GET' && p === '/tasks') {
    return sendJson(res, 200, { tasks: manager.listTasks() });
  }
  if (req.method === 'POST' && p === '/tasks') {
    const body = await readBody(req);
    const parentConv = resolveParentConversationForTask(body);
    const task = await manager.startTask({
      prompt: body.prompt,
      name: body.name,
      title: body.title,
      cwd: body.cwd,
      additionalDirectories: body.additionalDirectories,
      model: body.model,
      mode: body.mode,
      thoughtLevel: body.thoughtLevel,
      systemPromptAppend: body.systemPromptAppend,
      embeddedContext: body.embeddedContext,
      taskId: body.taskId,
      sessionId: body.sessionId,
      parentConversationId: parentConv.id,
      parentConversationTitle: parentConv.title,
      source: body.source || 'mcp'
    });
    if (body.wait) {
      return sendJson(res, 200, await manager.waitTask(task.id, Number(body.timeoutMs) || 180000));
    }
    return sendJson(res, 200, task);
  }
  if (req.method === 'POST' && p === '/file/read') {
    const body = await readBody(req);
    return sendJson(res, 200, readLocalFilePreview(body?.path || ''));
  }
  if (req.method === 'POST' && p === '/open-external') {
    const body = await readBody(req);
    return sendJson(res, 200, openExternalTarget(body?.target || ''));
  }
  if (req.method === 'POST' && p.startsWith('/permissions/') && p.endsWith('/resolve')) {
    const permId = decodeURIComponent(p.slice('/permissions/'.length, -'/resolve'.length));
    const body = await readBody(req);
    return sendJson(res, 200, manager.resolvePermission(permId, body?.optionId ?? null, { resolvedBy: body?.resolvedBy || 'ui' }));
  }
  if (req.method === 'DELETE' && p === '/tasks') {
    return sendJson(res, 200, await manager.clearAllTasks());
  }
  if (req.method === 'POST' && p === '/tasks/wait') {
    const body = await readBody(req);
    return sendJson(res, 200, await manager.waitAnyTasks(body?.taskIds || null, Number(body?.timeoutMs) || 120000));
  }
  if (p.startsWith('/tasks/')) {
    const rest = p.slice('/tasks/'.length);
    const [rawId, sub, rawThird, fourth] = rest.split('/');
    const id = decodeURIComponent(rawId || '');
    if (req.method === 'GET' && !sub) {
      const task = manager.getTask(id);
      return task ? sendJson(res, 200, task) : sendJson(res, 404, { error: `Unknown task: ${id}` });
    }
    if (req.method === 'DELETE' && !sub) {
      return sendJson(res, 200, await manager.closeTask(id));
    }
    if (req.method === 'GET' && sub === 'logs') {
      return sendJson(res, 200, { logs: manager.getLogs(id) });
    }
    if (req.method === 'POST' && sub === 'messages' && !rawThird) {
      const body = await readBody(req);
      return sendJson(res, 200, await manager.postChildMessage(id, body || {}));
    }
    if (req.method === 'POST' && sub === 'messages' && rawThird && fourth === 'withdraw') {
      const msgId = decodeURIComponent(rawThird);
      return sendJson(res, 200, manager.withdrawChildQuestion(id, msgId));
    }
    if (req.method === 'POST' && sub === 'wait') {
      const body = await readBody(req);
      return sendJson(res, 200, await manager.waitTask(id, Number(body.timeoutMs) || 120000));
    }
    if (req.method === 'POST' && sub === 'cancel') {
      return sendJson(res, 200, await manager.cancelTask(id));
    }
    if (req.method === 'POST' && sub === 'steer') {
      const body = await readBody(req);
      const steered = await manager.steerTask(id, body.prompt, { source: body.source || 'mcp' });
      if (body.wait) {
        return sendJson(res, 200, await manager.waitTask(id, Number(body.timeoutMs || 180000)));
      }
      return sendJson(res, 200, steered);
    }
    if (req.method === 'POST' && sub === 'permission') {
      const body = await readBody(req);
      const result = manager.resolveTaskPermission(id, {
        permId: body?.permId || null,
        decision: body?.decision || null,
        optionId: body?.optionId ?? null,
        resolvedBy: body?.resolvedBy || 'codex'
      });
      if (body?.wait && result.task?.status === 'running') {
        const awaited = await manager.waitTask(id, Number(body?.timeoutMs || 180000));
        return sendJson(res, 200, { ...result, task: awaited });
      }
      return sendJson(res, 200, result);
    }
    if (req.method === 'POST' && sub === 'fork') {
      const body = await readBody(req);
      return sendJson(res, 200, await manager.forkTask(id, body.cwd));
    }
    if (req.method === 'POST' && sub === 'config') {
      const body = await readBody(req);
      return sendJson(res, 200, await manager.setTaskConfig(id, body));
    }
  }

  if (req.method === 'GET' && serveStatic(p, res)) return;
  return sendJson(res, 404, { error: 'Not found' });
}

server.once('error', (err) => {
  // Concurrent Codex sessions may race to bind. Only the listener owns task state.
  if (err.code !== 'EADDRINUSE') console.error('[cdp-host]', err.message);
  process.exit(1);
});

server.listen(BROKER_PORT, '127.0.0.1', () => {
  try {
    handoffKey = createHandoffKey(BROKER_PORT);
  } catch (err) {
    console.error('[cdp-host] Cannot initialize handoff:', err.message);
    process.exit(1);
  }
  console.log(`[cdp-host] Broker + UI server on http://127.0.0.1:${BROKER_PORT}`);
  console.log(`[cdp-host] Watching Codex CDP on http://127.0.0.1:${CDP_PORT}`);
  manager.warmupMetadata().catch(() => {});
  tryConnectCdp();
  setInterval(tryConnectCdp, 2500);
});

process.on('SIGINT', () => {
  manager.shutdown();
  process.exit(0);
});
process.on('SIGTERM', () => {
  manager.shutdown();
  process.exit(0);
});

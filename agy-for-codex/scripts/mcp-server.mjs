#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createToolHandler, MCP_INSTRUCTIONS, TOOLS } from './mcp-tools.mjs';
import { findCodexDesktopExecutable, getAgyCliDir, probeAgyCli } from './paths.mjs';
import { getPrimaryShortcutPath, hasStableLauncher } from './setup.mjs';
import { brokerAction, brokerIdentity, createBrokerController, readHandoffKey } from './broker-lifecycle.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BROKER_PORT = Number(process.env.AGY_CODEX_BROKER_PORT || 18929);
const BROKER_URL = `http://127.0.0.1:${BROKER_PORT}`;

function loopbackJson(pathname, { method = 'GET', body, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: BROKER_PORT,
        path: pathname,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) }
          : undefined
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch {}
          resolve({ ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, status: res.statusCode || 0, data });
        });
      }
    );
    req.on('error', reject);
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Broker request timed out after ${timeoutMs}ms`));
      });
    }
    if (payload) req.write(payload);
    req.end();
  });
}

async function probeBroker() {
  let res;
  try {
    res = await loopbackJson('/health', { timeoutMs: 1000 });
  } catch (err) {
    if (err.code === 'ECONNREFUSED') return null;
    throw err;
  }
  if (!res.ok || res.data?.ok !== true) throw new Error('Invalid broker health response at ' + BROKER_URL);
  return res.data;
}

const ensureBroker = createBrokerController({
  probe: probeBroker,
  async release({ version, handoff }) {
    const res = await loopbackJson('/broker/handoff', {
      method: 'POST', timeoutMs: 5000,
      body: { key: readHandoffKey(BROKER_PORT), version, handoff }
    });
    if (res.status === 200 && res.data?.released !== true) throw new Error('Broker did not confirm handoff');
    return res.status;
  },
  launch() {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'cdp-host.mjs')], {
        detached: true, stdio: 'ignore', windowsHide: true
      });
      child.once('error', reject);
      child.once('spawn', resolve);
      child.unref();
    });
  }
});

// A connected desktop needs the broker immediately. Creating a launcher is opt-in.
const startup = ensureBroker().catch((err) => {
  console.error('[broker]', err.message);
  return { startupError: err.message };
});
if (process.env.AGY_FOR_CODEX_AUTO_SHORTCUT === '1') {
  const child = spawn(process.execPath, [path.join(__dirname, 'setup.mjs'), '--shortcut-only'], {
    detached: true, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true
  });
  child.on('error', (err) => console.error('[shortcut]', err.message));
  child.unref();
}

async function brokerFetch(pathname, options = {}) {
  const health = await ensureBroker();
  if (options.requireStrictPermissions && health?.strictPermissions !== true) {
    throw new Error('The running agy-for-codex broker lacks strict permission checks. Restart the broker with the updated plugin before continuing.');
  }
  const action = brokerAction(health);
  if (action === 'incompatible' || (health.protocol != null && health.protocol !== brokerIdentity.protocol)) {
    throw new Error('Broker protocol mismatch. Finish active tasks in the original session and reload the plugin.');
  }
  if (action === 'unmanaged' && pathname === '/tasks' && options.method === 'POST') {
    throw new Error('Legacy broker has no handoff protocol. Finish active tasks and restart the broker once before launching new work.');
  }
  const res = await loopbackJson(pathname, {
    method: options.method || 'GET',
    body: options.body,
    timeoutMs: options.timeoutMs || 0
  });
  if (!res.ok) throw new Error(res.data?.error || `Broker HTTP ${res.status}`);
  return res.data;
}

async function collectEnvDiagnostics() {
  const agy = probeAgyCli();
  const agyCliDir = getAgyCliDir();
  const agyInitialized = fs.statSync(agyCliDir, { throwIfNoEntry: false })?.isDirectory() === true;
  const codexExe = findCodexDesktopExecutable();
  let desktopShortcut;
  try {
    const shortcutPath = getPrimaryShortcutPath();
    const status = !fs.existsSync(shortcutPath) ? 'MISSING' : hasStableLauncher() ? 'OK' : 'UNVERIFIED';
    desktopShortcut = `${status} (${shortcutPath})`;
  } catch (err) {
    desktopShortcut = `UNVERIFIED (${err.message})`;
  }
  const initial = await startup;
  let broker = null;
  try {
    const res = await loopbackJson('/health', { timeoutMs: 1000 });
    if (res.ok && res.data.ok === true) broker = res.data;
  } catch {}
  const issues = [];
  if (desktopShortcut.startsWith('UNVERIFIED')) issues.push('Stable launcher not verified. Run optional shortcut setup to migrate a legacy launcher.');
  if (!agy.ok) {
    issues.push(
      'Missing Antigravity CLI (`agy`). Install from https://antigravity.google/download, then run `agy` once to sign in and verify `agy --version` (or set AGY_BIN).'
    );
  } else if (!agyInitialized) {
    issues.push(`Antigravity CLI is installed (v${agy.version}) but not initialized (${agyCliDir}). Run \`agy\` once in a terminal to complete sign-in.`);
  }
  if (broker?.uiBuilt === false) {
    issues.push('Sidebar files are missing or empty. Reinstall the complete plugin or run npm run build:ui in the source package.');
  }
  const action = broker && brokerAction(broker);
  if (!broker) issues.push('Broker health check failed. Verify the MCP plugin and broker startup.');
  else if (action === 'unmanaged') issues.push('Legacy or unknown broker. Finish active tasks and restart the broker once.');
  else if (action === 'incompatible') issues.push('Incompatible broker. Reload the plugin after active tasks finish.');
  else if (action === 'defer') issues.push(broker.hasDraft
    ? 'Broker upgrade deferred while there is an unsent sidebar draft.'
    : 'Broker upgrade deferred until tasks and requests finish.');
  if (action !== 'reuse' && initial?.startupError) issues.push(initial.startupError);
  if (broker && broker.strictPermissions !== true) issues.push('Restart the outdated broker with the updated plugin before delegating.');
  if (broker?.cdpReachable && broker.cdpConnected === false) {
    issues.push('CDP is reachable. Waiting for a Codex main window. If multiple windows are open, focus the desired one.');
  } else if (broker?.cdpConnected === false) {
    issues.push(`Optional sidebar disconnected from CDP port ${broker.cdpPort ?? process.env.CODEX_CDP_PORT ?? 9229}. Use the desktop launcher if you want sidebar integration.`);
  } else if (broker?.cdpConnected && broker.sidebarInjected === false) {
    issues.push('CDP connected, but sidebar injection has not been confirmed.');
  } else if (broker?.launcherState === 'missing') {
    issues.push('Codex launcher panel detected, but the Gemini card is not visible.');
  }
  return {
    nodeVersion: process.versions.node,
    pluginVersion: brokerIdentity.version,
    brokerVersion: broker?.version ?? null,
    brokerProtocol: broker?.protocol ?? null,
    brokerAction: action,
    agyCli: agy.ok ? `OK (v${agy.version}, ${agy.bin})` : `UNAVAILABLE (${agy.error})`,
    agyInitialized,
    agySignedIn: null,
    cdpReachable: broker?.cdpReachable ?? null,
    cdpConnected: broker?.cdpConnected ?? null,
    cdpTargetRole: broker?.cdpTargetRole ?? null,
    sidebarInjected: broker?.sidebarInjected ?? null,
    launcherState: broker?.launcherState ?? null,
    uiBuilt: broker?.uiBuilt ?? null,
    strictPermissions: broker?.strictPermissions === true,
    codexDesktop: codexExe ? codexExe.appBundle || codexExe.path : 'NOT FOUND',
    desktopShortcut,
    broker: broker ? 'RUNNING' : 'UNVERIFIED',
    issues
  };
}

function checkAgy() {
  const agyProbe = probeAgyCli();
  if (!agyProbe.ok) {
    throw new Error(
      `Antigravity CLI (\`agy\`) was not found (${agyProbe.error}). Install the standalone Antigravity CLI from https://antigravity.google/download, run \`agy\` once to sign in, and verify \`agy --version\` (or set AGY_BIN).`
    );
  }
  const agyCliDir = getAgyCliDir();
  if (!fs.existsSync(agyCliDir)) {
    throw new Error(
      `Antigravity CLI (v${agyProbe.version}) is installed, but its config directory (${agyCliDir}) is not initialized yet. Run \`agy\` once in a terminal to sign in, then retry.`
    );
  }
}

const handleToolCall = createToolHandler({ brokerFetch, checkAgy, collectEnvDiagnostics });

function writeMessage(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

let stdinBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  stdinBuf += chunk;
  let nl;
  while ((nl = stdinBuf.indexOf('\n')) >= 0) {
    const line = stdinBuf.slice(0, nl).trim();
    stdinBuf = stdinBuf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }

    const { id, method, params } = msg;
    if (method === 'notifications/initialized' || id === undefined) continue;

    try {
      if (method === 'initialize') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'agy-for-codex', version: '1.1.2' },
            instructions: MCP_INSTRUCTIONS
          }
        });
      } else if (method === 'ping') {
        writeMessage({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: await handleToolCall(params?.name, params?.arguments)
        });
      } else {
        writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` }
        });
      }
    } catch (err) {
      if (method === 'tools/call') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: err.message || String(err) }] }
        });
      } else {
        writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: err.message || String(err) }
        });
      }
    }
  }
});

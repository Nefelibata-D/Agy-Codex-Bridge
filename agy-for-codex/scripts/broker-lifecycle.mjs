import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getStateDir } from './paths.mjs';

export const pluginVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
// Increment only when the broker API becomes incompatible. The handoff has its own wire version.
export const brokerIdentity = { service: 'agy-for-codex', version: pluginVersion, protocol: 1, handoff: 1 };

function versionParts(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return null;
  const parts = version.split('.').map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

function newer(next, current) {
  const a = versionParts(next);
  const b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

export function brokerAction(health, target = brokerIdentity) {
  if (!health?.ok || health.service !== target.service || !versionParts(health.version)) return 'unmanaged';
  if (newer(target.version, health.version)) {
    if (health.handoff !== target.handoff) return 'incompatible';
    return health.busy ? 'defer' : 'replace';
  }
  return health.protocol === target.protocol ? 'reuse' : 'incompatible';
}

export function busyManager(manager) {
  if (manager.pending.size || manager.pendingPermissions.size || manager.questionWaiters.size) return true;
  for (const task of manager.tasks.values()) {
    if (task.status === 'running' || task.steering || task.pendingPermission || manager.getPendingQuestion(task)) return true;
  }
  return false;
}

// This private, per-process credential is never included in /health or plugin output.
function controlFile(port) {
  return path.join(getStateDir(), 'broker-' + port + '.key');
}

export function createHandoffKey(port) {
  const key = randomUUID();
  const file = controlFile(port);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid;
  fs.writeFileSync(temp, key, { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, file);
  return key;
}

export function readHandoffKey(port) {
  return fs.readFileSync(controlFile(port), 'utf8');
}

export function handoffStatus(request, key, busy, identity = brokerIdentity) {
  if (!key || request.key !== key) return 403;
  if (request.handoff !== identity.handoff || !newer(request.version, identity.version)) return 409;
  return busy ? 423 : 200;
}

// Only the MCP process that has loaded the new package may start its own broker.
// A previous MCP client can reuse a compatible newer broker, never downgrade it.
export function createBrokerController({ probe, release, launch, target = brokerIdentity, retryMs = 2500 }) {
  let pending;
  let retry;
  function defer(health) {
    if (!retry) {
      retry = setTimeout(() => {
        retry = undefined;
        ensure().catch((err) => console.error('[broker]', err.message));
      }, retryMs);
      retry.unref();
    }
    return health;
  }
  async function reconcile() {
    let health = await probe();
    if (health) {
      const action = brokerAction(health, target);
      if (action === 'defer') return defer(health);
      if (action !== 'replace') return health;
      const status = await release(target);
      if (status === 423) return defer({ ...health, busy: true });
      if (status !== 200) throw new Error('Broker handoff refused (HTTP ' + status + ')');
    }
    await launch();
    for (let attempt = 0; attempt < 20; attempt++) {
      await delay(250);
      health = await probe();
      if (!health) continue;
      const action = brokerAction(health, target);
      if (action === 'replace' || action === 'defer') return defer(health);
      return health;
    }
    throw new Error('Broker failed to start. Check the configured broker port.');
  }
  function ensure() {
    pending ??= reconcile().finally(() => { pending = undefined; });
    return pending;
  }
  return ensure;
}

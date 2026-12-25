import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { createBrokerEndpoint, parseBrokerEndpoint } from "./broker-endpoint.mjs";
import { isProcessAlive, resolveCodexBinary, resolveSpawnCommand, terminateProcessTree } from "./process.mjs";
import { getBrokerMetaPath, getStateDir, readJsonFile } from "./workspace.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const BROKER_SCRIPT = path.resolve(SCRIPT_DIR, "..", "app-server-broker.mjs");

export const DEFAULT_CLIENT_INFO = {
  name: "codex-bridge",
  title: "Antigravity Codex Bridge",
  version: "0.2.0"
};

export const DEFAULT_CAPABILITIES = {
  experimentalApi: true
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createProtocolError(message, rpcCode = null) {
  const err = new Error(message);
  if (rpcCode !== null) {
    err.rpcCode = rpcCode;
  }
  return err;
}

class AppServerClientBase {
  constructor(cwd, options = {}) {
    this.cwd = cwd;
    this.options = options;
    this.nextId = 1;
    this.pending = new Map();
    this.notificationHandlers = new Set();
    this.serverRequestHandler = null;
    this.closed = false;
    this.buffer = "";
    this.stderr = "";
    this.exitResolved = false;
    this.exitError = null;
    this.exitPromise = new Promise((resolve) => {
      this.resolveExit = resolve;
    });
  }

  onNotification(handler) {
    this.notificationHandlers.add(handler);
    return () => this.notificationHandlers.delete(handler);
  }

  setServerRequestHandler(handler) {
    this.serverRequestHandler = handler;
  }

  respondServerRequest(id, result) {
    if (this.closed) {
      throw new Error("Client is closed; cannot respond to server request.");
    }
    this.sendMessage({ jsonrpc: "2.0", id, result });
  }

  rejectServerRequest(id, code, message) {
    if (this.closed) {
      return;
    }
    this.sendMessage({ jsonrpc: "2.0", id, error: { code, message } });
  }

  request(method, params = {}) {
    if (this.closed) {
      return Promise.reject(new Error(`Client is closed; cannot send ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      try {
        this.sendMessage({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params = {}) {
    if (this.closed) {
      return;
    }
    this.sendMessage({ jsonrpc: "2.0", method, params });
  }

  handleChunk(chunk) {
    this.buffer += chunk;
    let idx = this.buffer.indexOf("\n");
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      this.handleLine(line);
      idx = this.buffer.indexOf("\n");
    }
  }

  handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }

    // Response to our request
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) {
        return;
      }
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(
          createProtocolError(
            message.error.message || `RPC error (${pending.method})`,
            message.error.code ?? -32000
          )
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    // Server -> Client request (e.g. approval / user input)
    if (message.id !== undefined && message.method !== undefined) {
      this.handleServerRequest(message);
      return;
    }

    // Notification
    if (message.method) {
      for (const handler of this.notificationHandlers) {
        try {
          handler(message);
        } catch {
          // Keep stream healthy even if one listener throws
        }
      }
    }
  }

  handleServerRequest(message) {
    if (this.serverRequestHandler) {
      try {
        this.serverRequestHandler(message);
        return;
      } catch (error) {
        this.rejectServerRequest(message.id, -32000, error?.message || "Server request handler failed.");
        return;
      }
    }
    try {
      this.rejectServerRequest(
        message.id,
        -32601,
        `Server request ${message.method} is not supported in non-interactive mode.`
      );
    } catch {
      // Ignore write failures during shutdown
    }
  }

  handleExit(error) {
    if (this.exitResolved) {
      return;
    }
    this.exitResolved = true;
    this.exitError = error ?? null;
    const failure = error ?? createProtocolError("codex app-server connection closed.");
    for (const [, pending] of this.pending) {
      pending.reject(failure);
    }
    this.pending.clear();
    this.resolveExit();
  }

  sendMessage() {
    throw new Error("sendMessage not implemented");
  }
}

export class SpawnedAppServerClient extends AppServerClientBase {
  constructor(cwd, options = {}) {
    super(cwd, options);
    this.transport = "direct";
  }

  async initialize() {
    const bin = resolveCodexBinary();
    const resolved = bin.directExe
      ? { command: bin.command, args: ["app-server"] }
      : resolveSpawnCommand(bin.command, ["app-server"], true);
    const baseEnv = this.options.env ?? process.env;
    const childEnv = {
      ...baseEnv,
      LANG: baseEnv.LANG || "en_US.UTF-8",
      LC_ALL: baseEnv.LC_ALL || "en_US.UTF-8",
      PYTHONUTF8: "1",
      PYTHONIOENCODING: "utf-8"
    };
    this.proc = spawn(resolved.command, resolved.args, {
      cwd: this.cwd,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true
    });

    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.proc.on("error", (error) => {
      this.handleExit(error);
    });
    this.proc.on("exit", (code, signal) => {
      const detail =
        code === 0
          ? null
          : createProtocolError(
              `codex app-server exited (${signal ? `signal ${signal}` : `code ${code}`}).${
                this.stderr.trim() ? `\n${this.stderr.trim()}` : ""
              }`
            );
      this.handleExit(detail);
    });

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on("line", (line) => this.handleLine(line));

    await this.request("initialize", {
      clientInfo: this.options.clientInfo ?? DEFAULT_CLIENT_INFO,
      capabilities: this.options.capabilities ?? DEFAULT_CAPABILITIES
    });
    this.notify("initialized", {});
  }

  sendMessage(message) {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) {
      throw new Error("codex app-server stdin is closed.");
    }
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async close() {
    if (this.closed) {
      await this.exitPromise;
      return;
    }
    this.closed = true;
    this.rl?.close();
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.end();
      } catch {
        // ignore
      }
      const pid = this.proc.pid;
      const killTimer = setTimeout(() => {
        if (this.proc && this.proc.exitCode === null) {
          terminateProcessTree(pid);
        }
      }, 120);
      await Promise.race([this.exitPromise, sleep(1500)]);
      clearTimeout(killTimer);
      return;
    }
    await this.exitPromise;
  }
}

export class BrokerAppServerClient extends AppServerClientBase {
  constructor(cwd, endpoint, options = {}) {
    super(cwd, options);
    this.transport = "broker";
    this.endpoint = endpoint;
  }

  async initialize() {
    const target = parseBrokerEndpoint(this.endpoint);
    await new Promise((resolve, reject) => {
      let settled = false;
      this.socket = net.createConnection({ path: target.path });
      this.socket.setEncoding("utf8");
      this.socket.on("connect", () => {
        settled = true;
        resolve();
      });
      this.socket.on("data", (chunk) => this.handleChunk(chunk));
      this.socket.on("error", (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
        this.handleExit(error);
      });
      this.socket.on("close", () => {
        this.handleExit(this.exitError);
      });
    });

    await this.request("initialize", {
      clientInfo: this.options.clientInfo ?? DEFAULT_CLIENT_INFO,
      capabilities: this.options.capabilities ?? DEFAULT_CAPABILITIES
    });
    this.notify("initialized", {});
  }

  sendMessage(message) {
    if (!this.socket || this.socket.destroyed) {
      throw new Error("Broker socket is closed.");
    }
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  async close() {
    if (this.closed) {
      await this.exitPromise;
      return;
    }
    this.closed = true;
    if (this.socket && !this.socket.destroyed) {
      this.socket.end();
    }
    await this.exitPromise;
  }
}

async function canConnectBroker(endpoint) {
  const target = parseBrokerEndpoint(endpoint);
  return new Promise((resolve) => {
    const sock = net.createConnection({ path: target.path });
    const timer = setTimeout(() => {
      sock.destroy();
      resolve(false);
    }, 800);
    sock.on("connect", () => {
      clearTimeout(timer);
      sock.end();
      resolve(true);
    });
    sock.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export async function ensureBroker(workspaceRoot, options = {}) {
  const stateDir = getStateDir(workspaceRoot);
  const metaPath = getBrokerMetaPath(workspaceRoot);
  const existing = readJsonFile(metaPath, null);
  if (existing?.endpoint && existing?.pid && isProcessAlive(existing.pid)) {
    if (await canConnectBroker(existing.endpoint)) {
      return existing;
    }
  }

  const endpoint = createBrokerEndpoint(workspaceRoot, stateDir);
  const target = parseBrokerEndpoint(endpoint);
  if (target.kind === "unix" && fs.existsSync(target.path)) {
    try {
      fs.unlinkSync(target.path);
    } catch {
      // ignore
    }
  }

  const brokerLog = path.join(stateDir, "broker.log");
  const outFd = fs.openSync(brokerLog, "a");
  const child = spawn(
    process.execPath,
    [BROKER_SCRIPT, "serve", "--endpoint", endpoint, "--cwd", workspaceRoot, "--meta", metaPath],
    {
      cwd: workspaceRoot,
      env: options.env ?? process.env,
      detached: true,
      stdio: ["ignore", outFd, outFd],
      windowsHide: true
    }
  );
  child.unref();
  fs.closeSync(outFd);

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (await canConnectBroker(endpoint)) {
      const meta = readJsonFile(metaPath, { pid: child.pid, endpoint, workspaceRoot });
      return meta;
    }
    await sleep(150);
  }

  throw new Error(`Timed out waiting for Codex broker at ${endpoint} (see ${brokerLog}).`);
}

export async function connectAppServer(cwd, workspaceRoot, options = {}) {
  if (options.direct) {
    const client = new SpawnedAppServerClient(cwd, options);
    await client.initialize();
    return client;
  }

  try {
    const meta = await ensureBroker(workspaceRoot, options);
    const client = new BrokerAppServerClient(cwd, meta.endpoint, options);
    await client.initialize();
    return client;
  } catch (error) {
    if (options.requireBroker) {
      throw error;
    }
    const client = new SpawnedAppServerClient(cwd, options);
    await client.initialize();
    return client;
  }
}

export async function stopBrokerIfRunning(workspaceRoot) {
  const metaPath = getBrokerMetaPath(workspaceRoot);
  const meta = readJsonFile(metaPath, null);
  if (!meta?.endpoint) {
    return false;
  }
  if (await canConnectBroker(meta.endpoint)) {
    const client = new BrokerAppServerClient(workspaceRoot, meta.endpoint);
    try {
      await client.initialize();
      await client.request("broker/shutdown", {});
      await client.close();
      return true;
    } catch {
      await client.close().catch(() => {});
    }
  }
  if (meta.pid && isProcessAlive(meta.pid)) {
    terminateProcessTree(meta.pid);
  }
  try {
    fs.unlinkSync(metaPath);
  } catch {
    // ignore
  }
  return true;
}

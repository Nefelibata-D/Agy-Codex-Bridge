#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";

import { SpawnedAppServerClient } from "./lib/app-server.mjs";
import { parseBrokerEndpoint } from "./lib/broker-endpoint.mjs";
import { writeJsonAtomic } from "./lib/workspace.mjs";

const IDLE_TIMEOUT_MS = Number(process.env.CODEX_BRIDGE_BROKER_IDLE_MS) || 20 * 1000;

function parseBrokerArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--") && i + 1 < argv.length) {
      out[token.slice(2)] = argv[++i];
    }
  }
  return out;
}

function send(socket, payload) {
  if (!socket || socket.destroyed) {
    return;
  }
  socket.write(`${JSON.stringify(payload)}\n`);
}

function extractThreadId(message) {
  return message?.params?.threadId ?? message?.params?.thread?.id ?? null;
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand !== "serve") {
    throw new Error("Usage: node scripts/app-server-broker.mjs serve --endpoint <endpoint> --cwd <cwd> [--meta <path>]");
  }

  const args = parseBrokerArgs(rest);
  const endpoint = args.endpoint;
  const cwd = args.cwd ? path.resolve(args.cwd) : process.cwd();
  const metaPath = args.meta ? path.resolve(args.meta) : null;
  const listenTarget = parseBrokerEndpoint(endpoint);

  if (listenTarget.kind === "unix" && fs.existsSync(listenTarget.path)) {
    fs.unlinkSync(listenTarget.path);
  }

  const upstream = new SpawnedAppServerClient(cwd);
  await upstream.initialize();

  const sockets = new Set();
  const threadSubscribers = new Map(); // threadId -> Set<net.Socket>
  const socketThreads = new Map(); // net.Socket -> Set<string>
  const pendingServerRequests = new Map(); // pendingId -> { pendingId, upstreamId, threadId, method, params, createdAt }
  let idleTimer = null;
  let shuttingDown = false;

  function subscribeThread(socket, threadId) {
    if (!threadId || !socket || socket.destroyed) {
      return;
    }
    let subs = threadSubscribers.get(threadId);
    if (!subs) {
      subs = new Set();
      threadSubscribers.set(threadId, subs);
    }
    subs.add(socket);

    let owned = socketThreads.get(socket);
    if (!owned) {
      owned = new Set();
      socketThreads.set(socket, owned);
    }
    owned.add(threadId);
  }

  function cleanupSocket(socket) {
    sockets.delete(socket);
    const owned = socketThreads.get(socket);
    if (owned) {
      for (const threadId of owned) {
        const subs = threadSubscribers.get(threadId);
        if (subs) {
          subs.delete(socket);
          if (subs.size === 0) {
            threadSubscribers.delete(threadId);
          }
        }
      }
      socketThreads.delete(socket);
    }
    scheduleIdleCheck();
  }

  function scheduleIdleCheck() {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (sockets.size > 0 || pendingServerRequests.size > 0 || shuttingDown) {
      return;
    }
    idleTimer = setTimeout(() => {
      if (sockets.size === 0 && pendingServerRequests.size === 0) {
        shutdown(server).finally(() => process.exit(0));
      }
    }, IDLE_TIMEOUT_MS);
    idleTimer.unref?.();
  }

  function routeToThread(threadId, payload) {
    if (threadId && threadSubscribers.has(threadId)) {
      for (const sock of threadSubscribers.get(threadId)) {
        send(sock, payload);
      }
      return true;
    }
    if (!threadId) {
      for (const sock of sockets) {
        send(sock, payload);
      }
      return sockets.size > 0;
    }
    return false;
  }

  // Forward upstream server requests (approvals / user input) as broker/serverRequest notifications
  upstream.setServerRequestHandler((message) => {
    const threadId = extractThreadId(message);
    const pendingId = `req-${crypto.randomBytes(4).toString("hex")}`;
    const entry = {
      pendingId,
      upstreamId: message.id,
      threadId,
      method: message.method,
      params: message.params ?? {},
      createdAt: new Date().toISOString()
    };
    pendingServerRequests.set(pendingId, entry);
    routeToThread(threadId, {
      jsonrpc: "2.0",
      method: "broker/serverRequest",
      params: {
        pendingId,
        threadId,
        method: message.method,
        params: message.params ?? {},
        createdAt: entry.createdAt
      }
    });
  });

  // Route upstream notifications to subscribed client sockets by threadId
  upstream.onNotification((message) => {
    const threadId = extractThreadId(message);
    if (message.method === "serverRequest/resolved") {
      const resolvedId = message.params?.requestId;
      for (const [pendingId, entry] of pendingServerRequests) {
        if (String(entry.upstreamId) === String(resolvedId)) {
          pendingServerRequests.delete(pendingId);
          break;
        }
      }
    }
    routeToThread(threadId, message);
  });

  async function shutdown(server) {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    if (idleTimer) {
      clearTimeout(idleTimer);
    }
    for (const sock of sockets) {
      sock.end();
    }
    await upstream.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    if (listenTarget.kind === "unix" && fs.existsSync(listenTarget.path)) {
      try {
        fs.unlinkSync(listenTarget.path);
      } catch {
        // ignore
      }
    }
    if (metaPath && fs.existsSync(metaPath)) {
      try {
        fs.unlinkSync(metaPath);
      } catch {
        // ignore
      }
    }
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    socket.setEncoding("utf8");
    let buffer = "";

    socket.on("data", (chunk) => {
      buffer += chunk;
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
        if (!line) {
          continue;
        }
        handleClientLine(socket, line);
      }
    });

    socket.on("close", () => cleanupSocket(socket));
    socket.on("error", () => cleanupSocket(socket));
  });

  async function handleClientLine(socket, line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      send(socket, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: `Invalid JSON: ${error.message}` }
      });
      return;
    }

    if (message.method === "initialize" && message.id !== undefined) {
      send(socket, {
        jsonrpc: "2.0",
        id: message.id,
        result: { userAgent: "codex-bridge-broker" }
      });
      return;
    }

    if (message.method === "initialized" && message.id === undefined) {
      return;
    }

    if (message.method === "broker/shutdown" && message.id !== undefined) {
      send(socket, { jsonrpc: "2.0", id: message.id, result: { ok: true } });
      await shutdown(server);
      process.exit(0);
    }

    if (message.method === "broker/ping" && message.id !== undefined) {
      send(socket, {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          pid: process.pid,
          clients: sockets.size,
          threads: threadSubscribers.size,
          pendingRequests: pendingServerRequests.size
        }
      });
      return;
    }

    if (message.method === "broker/pending" && message.id !== undefined) {
      const list = [...pendingServerRequests.values()].map(({ upstreamId, ...rest }) => rest);
      send(socket, { jsonrpc: "2.0", id: message.id, result: { pending: list } });
      return;
    }

    if (message.method === "broker/respond" && message.id !== undefined) {
      const pendingId = message.params?.pendingId;
      const entry = pendingServerRequests.get(pendingId);
      if (!entry) {
        send(socket, {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32004, message: `Pending server request not found: ${pendingId}` }
        });
        return;
      }
      pendingServerRequests.delete(pendingId);
      try {
        if (message.params?.error) {
          upstream.rejectServerRequest(
            entry.upstreamId,
            message.params.error.code ?? -32000,
            message.params.error.message || "Rejected by client"
          );
        } else {
          upstream.respondServerRequest(entry.upstreamId, message.params?.result ?? {});
        }
        routeToThread(entry.threadId, {
          jsonrpc: "2.0",
          method: "broker/serverRequestResolved",
          params: { pendingId, threadId: entry.threadId }
        });
        send(socket, { jsonrpc: "2.0", id: message.id, result: { ok: true, pendingId } });
      } catch (error) {
        send(socket, {
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: error?.message || "Failed to send response upstream" }
        });
      }
      return;
    }

    if (message.id === undefined) {
      return;
    }

    if (message.params?.threadId) {
      subscribeThread(socket, message.params.threadId);
    }

    try {
      const result = await upstream.request(message.method, message.params ?? {});
      if (result?.thread?.id) {
        subscribeThread(socket, result.thread.id);
      }
      if (result?.reviewThreadId) {
        subscribeThread(socket, result.reviewThreadId);
      }
      send(socket, { jsonrpc: "2.0", id: message.id, result });
    } catch (error) {
      send(socket, {
        jsonrpc: "2.0",
        id: message.id,
        error: {
          code: error.rpcCode ?? -32000,
          message: error.message || "Upstream RPC error"
        }
      });
    }
  }

  upstream.exitPromise.then(() => {
    if (!shuttingDown) {
      shutdown(server).finally(() => process.exit(1));
    }
  });

  process.on("SIGINT", () => {
    shutdown(server).finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    shutdown(server).finally(() => process.exit(0));
  });

  server.listen(listenTarget.path, () => {
    if (metaPath) {
      writeJsonAtomic(metaPath, {
        pid: process.pid,
        endpoint,
        workspaceRoot: cwd,
        startedAt: new Date().toISOString()
      });
    }
    scheduleIdleCheck();
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack || error.message : String(error)}\n`);
  process.exit(1);
});

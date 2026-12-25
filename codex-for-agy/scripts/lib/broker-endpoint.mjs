import os from "node:os";
import path from "node:path";
import process from "node:process";

import { workspaceSlug } from "./workspace.mjs";

export function createBrokerEndpoint(workspaceRoot, stateDir, platform = process.platform) {
  if (platform === "win32") {
    const pipeName = `codex-bridge-${workspaceSlug(workspaceRoot)}`;
    return `pipe:\\\\.\\pipe\\${pipeName}`;
  }
  const preferred = path.join(stateDir, "broker.sock");
  if (Buffer.byteLength(preferred, "utf8") <= 95) {
    return `unix:${preferred}`;
  }
  return `unix:${path.join(os.tmpdir(), `cb-${workspaceSlug(workspaceRoot)}.sock`)}`;
}

export function parseBrokerEndpoint(endpoint) {
  if (typeof endpoint !== "string" || !endpoint) {
    throw new Error("Missing broker endpoint.");
  }
  if (endpoint.startsWith("pipe:")) {
    const pipePath = endpoint.slice("pipe:".length);
    if (!pipePath) {
      throw new Error("Broker pipe endpoint is missing its path.");
    }
    return { kind: "pipe", path: pipePath };
  }
  if (endpoint.startsWith("unix:")) {
    const socketPath = endpoint.slice("unix:".length);
    if (!socketPath) {
      throw new Error("Broker Unix socket endpoint is missing its path.");
    }
    return { kind: "unix", path: socketPath };
  }
  throw new Error(`Unsupported broker endpoint: ${endpoint}`);
}

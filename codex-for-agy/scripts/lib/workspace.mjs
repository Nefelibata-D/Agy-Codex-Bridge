import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { runCommand } from "./process.mjs";

export function normalizeWindowsDrive(targetPath) {
  const resolved = path.resolve(targetPath);
  if (process.platform === "win32" && /^[a-z]:/.test(resolved)) {
    return `${resolved[0].toUpperCase()}${resolved.slice(1)}`;
  }
  return resolved;
}

export function resolveWorkspaceRoot(cwd = process.cwd()) {
  const resolved = normalizeWindowsDrive(cwd);
  const gitRoot = runCommand("git", ["rev-parse", "--show-toplevel"], {
    cwd: resolved,
    shell: false
  });
  if (!gitRoot.error && gitRoot.status === 0) {
    const candidate = gitRoot.stdout.trim();
    if (candidate) {
      return normalizeWindowsDrive(candidate);
    }
  }
  return resolved;
}

export function workspaceSlug(workspaceRoot) {
  const normalized = path.resolve(workspaceRoot).toLowerCase();
  const base = path.basename(workspaceRoot).replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 24) || "ws";
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return `${base}-${hash}`;
}

export function getStateDir(workspaceRoot) {
  const slug = workspaceSlug(workspaceRoot);
  if (process.env.CODEX_BRIDGE_STATE_DIR) {
    const dir = path.join(path.resolve(process.env.CODEX_BRIDGE_STATE_DIR), slug);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  if (process.env.PLUGIN_DATA) {
    const dir = path.join(path.resolve(process.env.PLUGIN_DATA), "workspaces", slug);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  // Keep lightweight state inside workspace .codex-bridge to avoid polluting C: temp on Windows.
  try {
    const localDir = path.join(path.resolve(workspaceRoot), ".codex-bridge");
    fs.mkdirSync(localDir, { recursive: true });
    return localDir;
  } catch {
    const fallback = path.join(os.tmpdir(), "codex-bridge", slug);
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

export function getJobsDir(workspaceRoot) {
  const dir = path.join(getStateDir(workspaceRoot), "jobs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getBrokerMetaPath(workspaceRoot) {
  return path.join(getStateDir(workspaceRoot), "broker.json");
}

export function readJsonFile(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tempPath, filePath);
}

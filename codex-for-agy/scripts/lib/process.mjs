import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

let cachedCodexBin = undefined;

export function resolveCodexBinary() {
  if (cachedCodexBin !== undefined) {
    return cachedCodexBin;
  }
  if (process.env.CODEX_BRIDGE_CODEX_BIN && fs.existsSync(process.env.CODEX_BRIDGE_CODEX_BIN)) {
    cachedCodexBin = { command: process.env.CODEX_BRIDGE_CODEX_BIN, directExe: true };
    return cachedCodexBin;
  }
  if (process.platform === "win32") {
    // 1. Prefer Codex Desktop bundled codex.exe (newest version, native binary, avoids 0.167.0 250K token spike)
    try {
      const appx = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "$p = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue; if ($p) { Join-Path $p.InstallLocation 'app\\resources\\codex.exe' }"
        ],
        { encoding: "utf8", windowsHide: true, timeout: 2500 }
      );
      const exePath = (appx.stdout || "").trim().split(/\r?\n/)[0]?.trim();
      if (exePath && fs.existsSync(exePath)) {
        cachedCodexBin = { command: exePath, directExe: true };
        return cachedCodexBin;
      }
    } catch {
      // ignore and fall through
    }
    // 2. Fallback to global npm native vendor codex.exe if present (scan PATH directly to avoid where.exe GBK mojibake)
    try {
      const pathEnv = process.env.PATH || process.env.Path || "";
      const dirs = pathEnv.split(";").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
      let cmdPath = "";
      for (const dir of dirs) {
        const candidate = path.join(dir, "codex.cmd");
        if (fs.existsSync(candidate)) {
          cmdPath = candidate;
          break;
        }
      }
      if (cmdPath) {
        const vendorExe = path.join(
          path.dirname(cmdPath),
          "node_modules",
          "@openai",
          "codex",
          "node_modules",
          "@openai",
          "codex-win32-x64",
          "vendor",
          "x86_64-pc-windows-msvc",
          "bin",
          "codex.exe"
        );
        if (fs.existsSync(vendorExe)) {
          cachedCodexBin = { command: vendorExe, directExe: true };
          return cachedCodexBin;
        }
      }
    } catch {
      // ignore
    }
  } else if (process.platform === "darwin") {
    const macCandidates = [
      "/Applications/Codex.app/Contents/Resources/codex",
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      path.join(os.homedir(), ".local", "bin", "codex")
    ];
    for (const candidate of macCandidates) {
      if (fs.existsSync(candidate)) {
        cachedCodexBin = { command: candidate, directExe: true };
        return cachedCodexBin;
      }
    }
  }
  cachedCodexBin = { command: "codex", directExe: false };
  return cachedCodexBin;
}

export function resolveSpawnCommand(command, args = [], useShellOnWin32 = true) {
  if (process.platform === "win32" && useShellOnWin32) {
    return {
      command: process.env.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", command, ...args]
    };
  }
  return { command, args };
}

export function runCommand(command, args = [], options = {}) {
  const useShellOnWin32 = options.shell ?? true;
  const resolved = resolveSpawnCommand(command, args, useShellOnWin32);
  const result = spawnSync(resolved.command, resolved.args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: "utf8",
    input: options.input,
    maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024,
    stdio: options.stdio ?? "pipe",
    shell: false,
    windowsHide: true
  });

  return {
    command,
    args,
    status: result.status ?? (result.error ? 1 : 0),
    signal: result.signal ?? null,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null
  };
}

export function binaryAvailable(command, versionArgs = ["--version"], options = {}) {
  const result = runCommand(command, versionArgs, options);
  if (result.error && result.error.code === "ENOENT") {
    return { available: false, detail: "not found" };
  }
  if (result.error) {
    return { available: false, detail: result.error.message };
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
    return { available: false, detail };
  }
  const lines = (result.stdout || result.stderr || "ok")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("WARNING: proceeding, even though we could not"));
  return { available: true, detail: lines[lines.length - 1] || "ok" };
}

export function isProcessAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export function terminateProcessTree(pid) {
  if (!Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  if (process.platform === "win32") {
    const result = runCommand("taskkill", ["/PID", String(pid), "/T", "/F"], { shell: false });
    return !result.error && result.status === 0;
  }
  try {
    process.kill(-pid, "SIGTERM");
    return true;
  } catch {
    try {
      process.kill(pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  }
}

#!/usr/bin/env node
/**
 * Antigravity PreToolUse Hook for Codex-Bridge.
 * Policy:
 * - Read-only tasks (review / adversarial-review / task without --write): always allow concurrent runs.
 * - Single --write task: allow.
 * - Concurrent --write task in the same workspace: return decision="force_ask" to trigger Antigravity's native approval dialog.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { listActiveWriteJobs } from "./lib/jobs.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, "utf8").trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function extractCwdFromCommand(cmd, fallbackCwd) {
  const match = cmd.match(/--cwd(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const raw = match?.[1] || match?.[2] || match?.[3];
  return raw ? path.resolve(fallbackCwd, raw) : fallbackCwd;
}

function main() {
  const input = readStdinJson();
  const cmd = String(input?.toolCall?.args?.CommandLine ?? "");

  // Only inspect codex-bridge.mjs task invocations that request --write
  if (!/codex-bridge\.mjs\b/.test(cmd) || !/\btask\b/.test(cmd) || !/(^|\s)--write(\s|$)/.test(cmd)) {
    process.stdout.write("{}\n");
    return;
  }

  const baseCwd = input?.cwd || process.cwd();
  const targetCwd = extractCwdFromCommand(cmd, baseCwd);
  const workspaceRoot = resolveWorkspaceRoot(targetCwd);
  const activeWrites = listActiveWriteJobs(workspaceRoot);

  if (activeWrites.length === 0) {
    process.stdout.write(JSON.stringify({ decision: "allow" }) + "\n");
    return;
  }

  const runningSummary = activeWrites.map((j) => `${j.id} (${j.phase || j.status})`).join(", ");
  process.stdout.write(
    JSON.stringify({
      decision: "force_ask",
      reason: `当前工作区已有正在执行的 Codex 写入任务：${runningSummary}。并发运行多个 --write 任务可能导致文件冲突，确认要放行吗？`
    }) + "\n"
  );
}

main();

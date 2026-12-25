#!/usr/bin/env node
/**
 * Antigravity Native MCP App Server for Codex-Bridge.
 * Exposes `open_codex_dashboard` to Antigravity's `aux_pane` (Plugins > side pane)
 * and `global` (left sidebar) entrypoints.
 * All data/control tools use visibility: ["app"] so they add zero model token overhead.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import {
  deleteThread,
  interruptTurn,
  listModels,
  listThreads,
  respondPendingRequest,
  steerTurn
} from "./lib/codex-client.mjs";
import {
  appendJobLog,
  deleteJobFiles,
  formatElapsed,
  isActiveJobStatus,
  listJobs,
  nowIso,
  readJob,
  readJobLogTail,
  updateJob
} from "./lib/jobs.mjs";
import { terminateProcessTree } from "./lib/process.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML_PATH = path.resolve(__dirname, "..", "ui", "dashboard.html");
const APP_URI = "ui://codex-bridge/dashboard.html";

const PANE_META = {
  ui: { resourceUri: APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Codex Bridge", hideFloatingComposer: true },
      { type: "global", title: "Codex Bridge" }
    ]
  }
};

const APP_ONLY_META = { ui: { visibility: ["app"] } };

const TOOLS = [
  {
    name: "open_codex_dashboard",
    title: "Codex Bridge",
    description: "Open the Codex Bridge side-pane dashboard to monitor Codex jobs, live logs, steering, approvals, and native threads.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Optional workspace path" }
      }
    },
    _meta: PANE_META
  },
  {
    name: "codex_ui_overview",
    description: "Fetch workspace jobs and broker status for the dashboard UI.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" } }
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_job_detail",
    description: "Fetch full job record and log tail.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" }, jobId: { type: "string" } },
      required: ["jobId"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_steer",
    description: "Send live turn/steer instruction to a running Codex job.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        jobId: { type: "string" },
        instruction: { type: "string" }
      },
      required: ["jobId", "instruction"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_respond",
    description: "Respond to a waiting_input question or approval request.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        jobId: { type: "string" },
        answer: { type: "string" }
      },
      required: ["jobId", "answer"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_cancel",
    description: "Cancel a running Codex job.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" }, jobId: { type: "string" } },
      required: ["jobId"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_delete",
    description: "Cascade delete a job (local files + optional Codex native thread).",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string" },
        jobId: { type: "string" },
        keepThread: { type: "boolean" }
      },
      required: ["jobId"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_threads",
    description: "List native Codex threads for this workspace.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" }, limit: { type: "number" } }
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_delete_thread",
    description: "Delete a native Codex thread by threadId.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" }, threadId: { type: "string" } },
      required: ["threadId"]
    },
    _meta: APP_ONLY_META
  },
  {
    name: "codex_ui_models",
    description: "List available Codex models.",
    inputSchema: {
      type: "object",
      properties: { cwd: { type: "string" } }
    },
    _meta: APP_ONLY_META
  }
];

function getWorkspace(args = {}) {
  const cwd = args.cwd ? path.resolve(args.cwd) : process.cwd();
  const workspaceRoot = resolveWorkspaceRoot(cwd);
  return { cwd, workspaceRoot };
}

function buildOverview(args = {}) {
  const { cwd, workspaceRoot } = getWorkspace(args);
  const jobs = listJobs(workspaceRoot).map((j) => ({
    ...j,
    elapsed: formatElapsed(j.createdAt, j.completedAt)
  }));
  const activeCount = jobs.filter((j) => isActiveJobStatus(j.status)).length;
  const waitingCount = jobs.filter((j) => j.status === "waiting_input").length;
  return {
    cwd,
    workspaceRoot,
    activeCount,
    waitingCount,
    totalCount: jobs.length,
    jobs
  };
}

async function callTool(name, args = {}) {
  switch (name) {
    case "open_codex_dashboard": {
      const overview = buildOverview(args);
      return {
        content: [
          {
            type: "text",
            text: `Codex Bridge 面板已打开（工作区：${overview.workspaceRoot}，活跃任务 ${overview.activeCount}，总任务 ${overview.totalCount}）。`
          }
        ],
        structuredContent: overview
      };
    }
    case "codex_ui_overview": {
      const overview = buildOverview(args);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: overview
      };
    }
    case "codex_ui_job_detail": {
      const { workspaceRoot } = getWorkspace(args);
      const job = readJob(workspaceRoot, args.jobId);
      if (!job) {
        throw new Error(`未找到任务 ${args.jobId}`);
      }
      const logTail = readJobLogTail(job.logFile, 120);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          job: { ...job, elapsed: formatElapsed(job.createdAt, job.completedAt) },
          logTail
        }
      };
    }
    case "codex_ui_steer": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const job = readJob(workspaceRoot, args.jobId);
      if (!job || !job.threadId || !job.turnId) {
        throw new Error("任务未运行或尚未分配活跃 turnId");
      }
      await steerTurn({
        cwd,
        workspaceRoot,
        threadId: job.threadId,
        turnId: job.turnId,
        instruction: String(args.instruction || "").trim()
      });
      updateJob(workspaceRoot, job.id, (cur) => ({
        ...cur,
        steers: [...(cur.steers ?? []), { at: nowIso(), instruction: String(args.instruction).trim() }],
        lastProgress: `已插话：${String(args.instruction).trim().slice(0, 60)}`
      }));
      appendJobLog(job.logFile, `STEER (UI) -> ${args.instruction}`);
      return { content: [{ type: "text", text: "steered" }], structuredContent: { ok: true } };
    }
    case "codex_ui_respond": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const job = readJob(workspaceRoot, args.jobId);
      if (!job?.pendingRequest) {
        throw new Error("该任务当前没有待回复的提问或审批请求");
      }
      await respondPendingRequest({
        cwd,
        workspaceRoot,
        pendingRequest: job.pendingRequest,
        answer: args.answer
      });
      updateJob(workspaceRoot, job.id, {
        status: "running",
        phase: "running",
        pendingRequest: null,
        lastProgress: `已回复：${String(args.answer).slice(0, 60)}`
      });
      appendJobLog(job.logFile, `RESPOND (UI) -> ${args.answer}`);
      return { content: [{ type: "text", text: "responded" }], structuredContent: { ok: true } };
    }
    case "codex_ui_cancel": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const job = readJob(workspaceRoot, args.jobId);
      if (!job) {
        throw new Error(`未找到任务 ${args.jobId}`);
      }
      let rpcOk = false;
      if (job.threadId && job.turnId) {
        try {
          await interruptTurn({ cwd, workspaceRoot, threadId: job.threadId, turnId: job.turnId });
          rpcOk = true;
        } catch {
          // fallback
        }
      }
      if (!rpcOk && job.workerPid) {
        terminateProcessTree(job.workerPid);
      }
      updateJob(workspaceRoot, job.id, {
        status: "cancelled",
        phase: "cancelled",
        pendingRequest: null,
        completedAt: nowIso(),
        lastProgress: "已取消"
      });
      appendJobLog(job.logFile, `Cancelled from UI (rpc=${rpcOk})`);
      return { content: [{ type: "text", text: "cancelled" }], structuredContent: { ok: true } };
    }
    case "codex_ui_delete": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const job = readJob(workspaceRoot, args.jobId);
      if (!job) {
        throw new Error(`未找到任务 ${args.jobId}`);
      }
      if (isActiveJobStatus(job.status)) {
        if (job.threadId && job.turnId) {
          await interruptTurn({ cwd, workspaceRoot, threadId: job.threadId, turnId: job.turnId }).catch(() => {});
        }
        if (job.workerPid) {
          terminateProcessTree(job.workerPid);
        }
      }
      let threadDeleted = false;
      if (!args.keepThread && job.threadId) {
        try {
          await deleteThread({ cwd, workspaceRoot, threadId: job.threadId });
          threadDeleted = true;
        } catch {
          // ignore if already gone
        }
      }
      deleteJobFiles(workspaceRoot, job.id);
      return {
        content: [{ type: "text", text: "deleted" }],
        structuredContent: { ok: true, jobId: job.id, threadDeleted }
      };
    }
    case "codex_ui_threads": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const res = await listThreads({ cwd, workspaceRoot, limit: Number(args.limit) || 20 });
      const threads = res?.data ?? res?.threads ?? [];
      return { content: [{ type: "text", text: "ok" }], structuredContent: { threads } };
    }
    case "codex_ui_delete_thread": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      await deleteThread({ cwd, workspaceRoot, threadId: args.threadId });
      return { content: [{ type: "text", text: "deleted" }], structuredContent: { ok: true } };
    }
    case "codex_ui_models": {
      const { cwd, workspaceRoot } = getWorkspace(args);
      const res = await listModels({ cwd, workspaceRoot });
      const models = res?.data ?? res?.models ?? [];
      return { content: [{ type: "text", text: "ok" }], structuredContent: { models } };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req) {
  const { id, method, params } = req;
  if (id === undefined) {
    return;
  }
  try {
    if (method === "initialize") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "codex-bridge", version: "0.2.0" }
        }
      });
      return;
    }
    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    if (method === "tools/list") {
      writeMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }
    if (method === "tools/call") {
      const result = await callTool(params?.name, params?.arguments || {});
      writeMessage({ jsonrpc: "2.0", id, result });
      return;
    }
    if (method === "resources/list") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: "Codex Bridge Dashboard",
              mimeType: "text/html;profile=mcp-app",
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      });
      return;
    }
    if (method === "resources/read") {
      if (params?.uri !== APP_URI) {
        writeMessage({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown resource: ${params?.uri}` } });
        return;
      }
      const html = fs.existsSync(HTML_PATH)
        ? fs.readFileSync(HTML_PATH, "utf8")
        : "<!doctype html><html><body>Codex Bridge UI not found.</body></html>";
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: html,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      });
      return;
    }
    writeMessage({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    writeMessage({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: err?.message || String(err) }]
      }
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  try {
    handleRequest(JSON.parse(trimmed));
  } catch (err) {
    process.stderr.write(`Parse error: ${err?.message}\n`);
  }
});

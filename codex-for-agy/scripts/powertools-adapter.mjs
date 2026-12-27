#!/usr/bin/env node
/**
 * Agy Powertools Companion Subagent Adapter v1 (NDJSON Stdio)
 * Bridges Powertools native Subagent UI directly to local `codex app-server`
 * via our shared Named Pipe Broker, preserving Project alignment, live turn/steer,
 * job persistence for the Codex Bridge dashboard, and cascade delete.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";

import { connectAppServer } from "./lib/app-server.mjs";
import { deleteThread, normalizeEffort, normalizeModel } from "./lib/codex-client.mjs";
import { matchRegisteredCodexProject } from "./lib/codex-projects.mjs";
import { appendJobLog, createJobRecord, nowIso, updateJob } from "./lib/jobs.mjs";
import { binaryAvailable, resolveCodexBinary } from "./lib/process.mjs";
import { normalizeWindowsDrive, resolveWorkspaceRoot } from "./lib/workspace.mjs";

const SERVICE_NAME = "antigravity_codex_appserver_adapter";
const DEFAULT_EFFORTS = ["low", "medium", "high", "xhigh"];

const PARENT_BRIDGE_DYNAMIC_TOOLS = [
  {
    type: "function",
    name: "notify_parent",
    description:
      "Send an important finding, blocker, or question to the parent Antigravity (Gemini) agent. Leave needReply false for one-way notifications. Set needReply true only when you need a decision or clarification from the parent (waits up to 90s for an in-place reply; if it times out, the question remains queued and you can either continue independent work or call withdraw_question to cancel it). Do NOT use this for routine step-by-step progress.",
    inputSchema: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Concise finding, blocker, or question for the parent Antigravity agent."
        },
        needReply: {
          type: "boolean",
          description: "Wait up to 90s for an in-place reply from the parent agent (default false)."
        },
        waitSec: {
          type: "number",
          description: "Optional wait timeout in seconds when needReply is true (default 90, range 5-90)."
        }
      },
      required: ["message"]
    }
  },
  {
    type: "function",
    name: "withdraw_question",
    description:
      "Withdraw a previously sent pending question (for example after a 90s wait timeout when you no longer need a parent reply) so the parent agent does not act on an obsolete question.",
    inputSchema: {
      type: "object",
      properties: {
        msgId: {
          type: "string",
          description: "The msgId returned by notify_parent."
        }
      },
      required: ["msgId"]
    }
  }
];

const PARENT_BRIDGE_DEVELOPER_INSTRUCTIONS =
  "You are running as a Codex subagent for a parent Antigravity (Gemini) agent. " +
  "You have dynamic tools `notify_parent` and `withdraw_question` to message the parent agent mid-run. " +
  "Only call `notify_parent` for genuinely important findings, blockers, or decisions (`needReply: true` to wait up to 90s for an in-place reply, `needReply: false` for a one-way heads-up). " +
  "Never call `notify_parent` for routine progress updates.";

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function createStdinReader() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const queued = [];
  let lineWaiter = null;
  let extraHandler = null;
  let closed = false;

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (lineWaiter) {
      const resolve = lineWaiter;
      lineWaiter = null;
      resolve(trimmed);
    } else if (extraHandler) {
      extraHandler(trimmed);
    } else {
      queued.push(trimmed);
    }
  });
  rl.on("close", () => {
    closed = true;
    if (lineWaiter) {
      const resolve = lineWaiter;
      lineWaiter = null;
      resolve("");
    }
  });

  return {
    async readFirstJson() {
      if (queued.length > 0) {
        return JSON.parse(queued.shift());
      }
      if (closed) return {};
      const first = await new Promise((resolve) => {
        lineWaiter = resolve;
      });
      return first ? JSON.parse(first) : {};
    },
    onExtraLine(fn) {
      extraHandler = fn;
      while (queued.length > 0) {
        fn(queued.shift());
      }
    },
    close() {
      extraHandler = null;
      try { rl.close(); } catch {}
      try { process.stdin.pause(); } catch {}
    }
  };
}

function loadCachedCodexModels() {
  const cachePath = path.join(os.homedir(), ".codex", "models_cache.json");
  try {
    if (!fs.existsSync(cachePath)) {
      return [];
    }
    const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    const rawList = Array.isArray(parsed?.models)
      ? parsed.models
      : Array.isArray(parsed)
        ? parsed
        : [];
    const models = [];
    for (const item of rawList) {
      const slug = item?.slug || item?.id || item?.model;
      if (!slug || typeof slug !== "string") continue;
      if (item?.visibility === "hide") continue;
      const efforts = Array.isArray(item?.supported_reasoning_levels)
        ? item.supported_reasoning_levels.map((r) => r?.effort || r).filter(Boolean)
        : DEFAULT_EFFORTS;
      models.push({
        model: slug,
        displayName: item?.display_name || slug,
        description: item?.description || "",
        contextWindow: Number(item?.context_window) || undefined,
        supportedEfforts: efforts.length ? efforts : DEFAULT_EFFORTS,
        defaultEffort: item?.default_reasoning_level || "medium"
      });
    }
    return models;
  } catch {
    return [];
  }
}

async function handleProbe() {
  const bin = resolveCodexBinary();
  const cli = binaryAvailable(bin.command, ["--version"], { shell: !bin.directExe });
  if (!cli.available) {
    emit({
      available: false,
      version: "",
      error: "Codex CLI not found in PATH."
    });
    return;
  }
  const versionMatch = cli.detail.match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/);
  const version = versionMatch ? versionMatch[0] : cli.detail;

  let models = loadCachedCodexModels();
  if (models.length === 0) {
    models = [
      {
        model: "gpt-6.3-astra",
        displayName: "gpt-6.3-astra",
        supportedEfforts: DEFAULT_EFFORTS,
        defaultEffort: "medium"
      }
    ];
  }
  const defaultModel = models[0]?.model || "gpt-6.3-astra";
  emit({
    available: true,
    version,
    defaultModel,
    models
  });
}

function mapPermissionToSandbox(permission) {
  switch (permission) {
    case "full-access":
      return "danger-full-access";
    case "workspace-write":
    case "workspace-exec":
      return "workspace-write";
    default:
      return "read-only";
  }
}

function shorten(text, limit = 80) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  return s.length <= limit ? s : `${s.slice(0, limit - 3)}...`;
}

function cleanShellCommand(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  return s
    .replace(/^["']?[^"']*?(?:pwsh|powershell|cmd|bash|sh)(?:\.exe)?["']?\s+(?:-NoProfile\s+)?(?:-Command|-c|\/c)\s+/i, "")
    .replace(/^['"]|['"]$/g, "")
    .trim();
}

function extractReasoningText(value) {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value.map((v) => extractReasoningText(v)).filter(Boolean).join("\n\n").trim();
  }
  if (typeof value === "object") {
    if (typeof value.text === "string") return value.text.trim();
    if (value.summary) return extractReasoningText(value.summary);
    if (value.content) return extractReasoningText(value.content);
    if (value.parts) return extractReasoningText(value.parts);
  }
  return "";
}

function normalizeExtractedPath(raw) {
  return String(raw || "")
    .trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/\\\\+/g, "/")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
}

function extractPathFromCommand(cmd) {
  const cleaned = cleanShellCommand(cmd);
  if (!cleaned) return "";
  // Match PowerShell -LiteralPath / -Path <target>
  const psPathMatch = cleaned.match(/-(?:LiteralPath|Path)\s+["']?([^\s"'|;>]+)["']?/i);
  if (psPathMatch?.[1]) {
    return normalizeExtractedPath(psPathMatch[1]);
  }
  // Match common read/list commands (Get-Content, Get-ChildItem, cat, head, tail, type, ls)
  const readMatch = cleaned.match(
    /(?:Get-Content|gc|Get-ChildItem|gci|cat|type|head|tail|more|ls|dir)\s+(?:-[A-Za-z]+(?:\s+\S+)?\s+)*["']?([^\s"'|;>]+)["']?/i
  );
  if (readMatch?.[1] && !readMatch[1].startsWith("-")) {
    return normalizeExtractedPath(readMatch[1]);
  }
  return "";
}

function classifyCommandExecution(item) {
  const actions = Array.isArray(item?.commandActions) ? item.commandActions : [];
  for (const act of actions) {
    const t = String(act?.type || "").toLowerCase();
    const p = normalizeExtractedPath(act?.path || act?.filePath || "");
    if (t === "read" || t === "readfile" || t === "view") {
      return { name: "read_file", path: p };
    }
    if (t === "search" || t === "grep" || t === "find" || t === "listfiles" || t === "glob") {
      return { name: "search_files", path: p };
    }
  }
  const cleaned = cleanShellCommand(item?.command || "");
  if (/^(?:Get-Content|gc|cat|head|tail|type)\b/i.test(cleaned)) {
    const p = extractPathFromCommand(cleaned);
    if (p) return { name: "read_file", path: p };
  }
  if (/^(?:rg|grep|Select-String|Get-ChildItem|gci|ls|dir|find)\b/i.test(cleaned)) {
    const p = extractPathFromCommand(cleaned);
    return { name: "search_files", path: p };
  }
  return { name: "run_command", path: "" };
}

function countDiffLines(diffText) {
  let added = 0;
  let removed = 0;
  for (const line of String(diffText || "").split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return { added, removed };
}

function appendJobStep(workspaceRoot, jobId, step) {
  updateJob(workspaceRoot, jobId, (cur) => ({
    ...cur,
    steps: [...(cur.steps ?? []), { at: nowIso(), ...step }].slice(-120)
  }));
}

async function handleDelete(req) {
  const sessionId = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
  if (!sessionId) {
    emit({ ok: false, error: "sessionId is required" });
    process.exitCode = 1;
    return;
  }
  const rawCwd = req.cwd ? normalizeWindowsDrive(req.cwd) : normalizeWindowsDrive(process.cwd());
  const projectCheck = matchRegisteredCodexProject(rawCwd);
  const alignedCwd = projectCheck.matched ? projectCheck.alignedCwd : rawCwd;
  const workspaceRoot = resolveWorkspaceRoot(alignedCwd);
  try {
    await deleteThread({ cwd: alignedCwd, workspaceRoot, threadId: sessionId });
    emit({ ok: true, sessionId });
  } catch (err) {
    emit({ ok: false, error: err instanceof Error ? err.message : String(err) });
    process.exitCode = 1;
  }
}

async function handleRun(req, stdinReader) {
  const rawCwd = req.cwd ? normalizeWindowsDrive(req.cwd) : normalizeWindowsDrive(process.cwd());
  const projectCheck = matchRegisteredCodexProject(rawCwd);
  if (!projectCheck.matched && process.env.CODEX_BRIDGE_STRICT_PROJECT === "1") {
    const known = (projectCheck.registered || []).slice(0, 6).join(", ");
    emit({
      type: "error",
      code: "unregistered-project",
      message: `Directory "${rawCwd}" is not registered in Codex (CODEX_BRIDGE_STRICT_PROJECT=1).${known ? ` Registered: ${known}` : ""}`
    });
    process.exitCode = 1;
    return;
  }

  const alignedCwd = projectCheck.matched ? projectCheck.alignedCwd : resolveWorkspaceRoot(rawCwd);
  const workspaceRoot = resolveWorkspaceRoot(alignedCwd);
  const sandbox = mapPermissionToSandbox(req.permission);
  const isWrite = sandbox !== "read-only";
  const model = req.model && req.model !== "auto" && req.model !== "default" ? normalizeModel(req.model) : null;
  const effort = req.reasoningEffort ? normalizeEffort(req.reasoningEffort) : null;
  const promptText = req.systemPrompt
    ? `${String(req.systemPrompt).trim()}\n\n${String(req.prompt || "").trim()}`
    : String(req.prompt || "").trim();

  if (!promptText) {
    emit({ type: "error", code: "invalid-request", message: "Empty prompt." });
    process.exitCode = 1;
    return;
  }

  const job = createJobRecord(workspaceRoot, {
    kind: "task",
    cwd: alignedCwd,
    prompt: String(req.prompt || "").trim(),
    model,
    effort,
    write: isWrite,
    threadId: req.sessionId || null,
    status: "running",
    phase: "starting",
    lastProgress: "Connecting to codex app-server (Powertools)"
  });

  emit({ type: "phase", phase: "starting" });

  const cachedModels = loadCachedCodexModels();
  let client = null;
  let finalAnswer = "";
  const finalDeltas = [];
  let threadId = req.sessionId || null;
  let currentTurnId = null;
  let activeModel = model || cachedModels[0]?.model || "gpt-6.3-astra";
  const matchedModelMeta = cachedModels.find((m) => m.model === activeModel) || null;
  const contextWindow = matchedModelMeta?.contextWindow || undefined;
  let lastUsage = null;
  let totalUsage = null;
  let touchedFiles = [];
  let inAnswering = false;
  const itemPhases = new Map();
  const reasoningBuffers = new Map();
  const cmdOutputBuffers = new Map();
  const activeTools = new Map();
  const pendingQuestions = new Map();

  function clearAllPendingQuestions(reason = "turn-ended") {
    for (const [, entry] of pendingQuestions) {
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (entry.resolveWait) {
        const resolve = entry.resolveWait;
        entry.resolveWait = null;
        resolve({
          ok: false,
          msgId: entry.msgId,
          status: reason
        });
      }
    }
    pendingQuestions.clear();
  }

  function findOldestPendingQuestion(statusFilter) {
    for (const [, entry] of pendingQuestions) {
      if (entry.status === statusFilter) {
        return entry;
      }
    }
    return null;
  }

  async function executeDynamicTool(toolName, rawArgs) {
    let args = rawArgs;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      args = {};
    }

    if (toolName === "notify_parent") {
      const message = typeof args.message === "string" ? args.message.trim() : "";
      if (!message) {
        return {
          success: false,
          contentItems: [{ type: "inputText", text: JSON.stringify({ ok: false, error: "message is required" }) }]
        };
      }
      const needReply = args.needReply === true;
      const waitSec = Math.min(90, Math.max(5, Number(args.waitSec) || 90));
      const msgId = `pm-${crypto.randomBytes(4).toString("hex")}`;
      const at = nowIso();

      emit({
        type: "parent_message",
        msgId,
        message,
        needReply,
        waitSec: needReply ? waitSec : 0,
        at
      });
      appendJobStep(workspaceRoot, job.id, {
        type: "parent_message",
        msgId,
        message,
        needReply
      });
      updateJob(workspaceRoot, job.id, {
        lastProgress: needReply
          ? `等待主会话回复：${shorten(message, 60)}`
          : `已汇报主会话：${shorten(message, 60)}`
      });
      appendJobLog(job.logFile, `NOTIFY_PARENT (${msgId}, needReply=${needReply}): ${shorten(message, 160)}`);

      if (!needReply) {
        return {
          success: true,
          contentItems: [
            {
              type: "inputText",
              text: JSON.stringify({ ok: true, msgId, delivered: true, needReply: false })
            }
          ]
        };
      }

      const waitResult = await new Promise((resolve) => {
        const entry = {
          msgId,
          message,
          createdAt: at,
          status: "waiting",
          resolveWait: resolve,
          timer: null
        };
        entry.timer = setTimeout(() => {
          entry.timer = null;
          if (entry.status !== "waiting") return;
          entry.status = "pending_timeout";
          entry.resolveWait = null;
          appendJobLog(job.logFile, `NOTIFY_PARENT (${msgId}) wait timed out after ${waitSec}s; kept queued`);
          resolve({
            ok: true,
            msgId,
            status: "timeout",
            pending: true,
            note: "Parent did not reply within the wait window. The question remains queued; you can continue independent work or call withdraw_question(msgId) if no longer needed."
          });
        }, waitSec * 1000);
        entry.timer.unref?.();
        pendingQuestions.set(msgId, entry);
      });

      return {
        success: true,
        contentItems: [{ type: "inputText", text: JSON.stringify(waitResult) }]
      };
    }

    if (toolName === "withdraw_question") {
      const msgId = typeof args.msgId === "string" ? args.msgId.trim() : "";
      if (!msgId) {
        return {
          success: false,
          contentItems: [{ type: "inputText", text: JSON.stringify({ ok: false, error: "msgId is required" }) }]
        };
      }
      const entry = pendingQuestions.get(msgId);
      if (entry) {
        if (entry.timer) {
          clearTimeout(entry.timer);
          entry.timer = null;
        }
        entry.status = "withdrawn";
        if (entry.resolveWait) {
          const resolve = entry.resolveWait;
          entry.resolveWait = null;
          resolve({ ok: true, msgId, status: "withdrawn" });
        }
        pendingQuestions.delete(msgId);
      }
      emit({ type: "parent_question_withdrawn", msgId, at: nowIso() });
      appendJobLog(job.logFile, `WITHDRAW_QUESTION (${msgId})`);
      return {
        success: true,
        contentItems: [{ type: "inputText", text: JSON.stringify({ ok: true, msgId, withdrawn: true }) }]
      };
    }

    return {
      success: false,
      contentItems: [{ type: "inputText", text: JSON.stringify({ ok: false, error: `Unsupported dynamic tool: ${toolName}` }) }]
    };
  }

  try {
    client = await connectAppServer(alignedCwd, workspaceRoot);

    if (typeof client.setServerRequestHandler === "function") {
      client.setServerRequestHandler((message) => {
        if (message?.method === "item/tool/call") {
          const params = message.params || {};
          executeDynamicTool(params.tool, params.arguments)
            .then((result) => {
              client.respondServerRequest(message.id, result);
            })
            .catch((err) => {
              client.respondServerRequest(message.id, {
                success: false,
                contentItems: [{ type: "inputText", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }]
              });
            });
          return;
        }
        client.rejectServerRequest(
          message.id,
          -32601,
          `Server request ${message.method} is not supported in non-interactive mode.`
        );
      });
    }

    if (threadId) {
      const resumed = await client.request("thread/resume", {
        threadId,
        cwd: alignedCwd,
        model,
        approvalPolicy: "never",
        sandbox
      });
      threadId = resumed?.thread?.id ?? threadId;
    } else {
      const startParams = {
        cwd: alignedCwd,
        model,
        approvalPolicy: "never",
        sandbox,
        serviceName: SERVICE_NAME,
        ephemeral: Boolean(req.ephemeral),
        dynamicTools: PARENT_BRIDGE_DYNAMIC_TOOLS,
        developerInstructions: PARENT_BRIDGE_DEVELOPER_INSTRUCTIONS
      };
      let started;
      try {
        started = await client.request("thread/start", startParams);
      } catch (startErr) {
        const errMsg = String(startErr?.message || "");
        if (startErr?.rpcCode === -32602 || /dynamicTools|developerInstructions|unknown field/i.test(errMsg)) {
          appendJobLog(job.logFile, `thread/start dynamicTools fallback: ${shorten(errMsg, 120)}`);
          started = await client.request("thread/start", {
            cwd: alignedCwd,
            model,
            approvalPolicy: "never",
            sandbox,
            serviceName: SERVICE_NAME,
            ephemeral: Boolean(req.ephemeral)
          });
        } else {
          throw startErr;
        }
      }
      threadId = started?.thread?.id;
      if (!threadId) {
        throw new Error("codex app-server did not return a threadId.");
      }
      await client
        .request("thread/name/set", {
          threadId,
          name: `Codex Bridge: ${shorten(req.prompt, 56)}`
        })
        .catch(() => {});
    }

    updateJob(workspaceRoot, job.id, { threadId, phase: "started", lastProgress: `Thread ready (${threadId})` });
    appendJobLog(job.logFile, `Thread ready (${threadId})`);
    emit({
      type: "init",
      sessionId: threadId,
      model: activeModel,
      ...(contextWindow ? { contextWindow } : {})
    });
    emit({ type: "phase", phase: "thinking" });

    let resolveTurn;
    let rejectTurn;
    const turnDone = new Promise((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });

    const unsubscribe = client.onNotification((msg) => {
      const msgThreadId = msg?.params?.threadId ?? null;
      if (msgThreadId && msgThreadId !== threadId) {
        return;
      }

      switch (msg.method) {
        case "turn/started": {
          const turnId = msg.params?.turn?.id ?? msg.params?.turnId ?? null;
          if (turnId) {
            currentTurnId = turnId;
            updateJob(workspaceRoot, job.id, { turnId, status: "running", phase: "running", lastProgress: `Turn started (${turnId})` });
            appendJobLog(job.logFile, `Turn started (${turnId})`);
          }
          break;
        }
        case "item/reasoning/summaryTextDelta":
        case "item/reasoning/textDelta":
        case "item/plan/delta": {
          const itemId = msg.params?.itemId || "__default__";
          const text = msg.params?.delta ?? "";
          if (text) {
            reasoningBuffers.set(itemId, `${reasoningBuffers.get(itemId) || ""}${text}`);
          }
          break;
        }
        case "item/commandExecution/outputDelta": {
          const itemId = msg.params?.itemId || "";
          const delta = msg.params?.delta ?? "";
          if (itemId && delta) {
            const prev = cmdOutputBuffers.get(itemId) || "";
            if (prev.length < 3600) {
              cmdOutputBuffers.set(itemId, (prev + delta).slice(0, 3600));
            }
          }
          break;
        }
        case "item/started": {
          const item = msg.params?.item;
          if (!item) break;
          if (item.type === "agentMessage" && item.id) {
            itemPhases.set(item.id, item.phase || "final_answer");
            if (item.phase === "commentary") {
              emit({ type: "phase", phase: "thinking" });
            }
          } else if (item.type === "reasoning") {
            emit({ type: "phase", phase: "thinking" });
          } else if (item.type === "commandExecution") {
            const toolId = item.id || `cmd-${Date.now()}`;
            const { name, path: filePath } = classifyCommandExecution(item);
            const cleanedCmd = cleanShellCommand(item.command || "");
            activeTools.set(toolId, { name, path: filePath, command: cleanedCmd });
            emit({ type: "phase", phase: "tool" });
            emit({
              type: "tool_start",
              id: toolId,
              name,
              ...(filePath ? { path: filePath } : {})
            });
            updateJob(workspaceRoot, job.id, {
              phase: "command",
              lastProgress: filePath ? `Reading ${filePath}` : `Running: ${shorten(cleanedCmd)}`
            });
            appendJobLog(job.logFile, `Running (${name}): ${shorten(cleanedCmd)}`);
          } else if (item.type === "fileChange") {
            const toolId = item.id || `edit-${Date.now()}`;
            const filePath = item.changes?.[0]?.path || "";
            activeTools.set(toolId, { name: "apply_patch", path: filePath });
            emit({ type: "phase", phase: "tool" });
            emit({
              type: "tool_start",
              id: toolId,
              name: "apply_patch",
              ...(filePath ? { path: filePath } : {})
            });
            updateJob(workspaceRoot, job.id, { phase: "editing", lastProgress: filePath ? `Editing ${filePath}` : "Applying file changes" });
          } else if (item.type === "webSearch") {
            const toolId = item.id || `web-${Date.now()}`;
            activeTools.set(toolId, { name: "web_search", query: item.query || "" });
            emit({ type: "phase", phase: "tool" });
            emit({ type: "tool_start", id: toolId, name: "web_search" });
            updateJob(workspaceRoot, job.id, { phase: "tool", lastProgress: `Searching web: ${shorten(item.query || "")}` });
          } else if (item.type === "mcpToolCall") {
            const toolId = item.id || `mcp-${Date.now()}`;
            const toolName = item.tool || item.name || "mcp_tool";
            activeTools.set(toolId, { name: toolName });
            emit({ type: "phase", phase: "tool" });
            emit({ type: "tool_start", id: toolId, name: toolName });
            updateJob(workspaceRoot, job.id, { phase: "tool", lastProgress: `Calling ${toolName}` });
          }
          break;
        }
        case "item/completed": {
          const item = msg.params?.item;
          if (!item) break;
          if (item.type === "reasoning" || item.type === "plan") {
            const buffered = reasoningBuffers.get(item.id || "__default__") || "";
            reasoningBuffers.delete(item.id || "__default__");
            const thought = extractReasoningText(item) || buffered.trim();
            if (thought) {
              emit({ type: "thinking", text: thought });
              appendJobStep(workspaceRoot, job.id, { type: "thinking", text: thought });
              appendJobLog(job.logFile, `Thinking: ${shorten(thought, 120)}`);
            }
          } else if (item.type === "commandExecution") {
            const toolId = item.id || "";
            const meta = activeTools.get(toolId) || classifyCommandExecution(item);
            activeTools.delete(toolId);
            const cleanedCmd = cleanShellCommand(item.command || meta.command || "");
            const rawOut = (item.aggregatedOutput ?? item.output ?? cmdOutputBuffers.get(toolId) ?? "").trim();
            cmdOutputBuffers.delete(toolId);
            const ok = (item.exitCode ?? 0) === 0;
            const outputParts = [];
            if (cleanedCmd) outputParts.push(`[CMD]\n${cleanedCmd}\n[/CMD]`);
            if (rawOut) outputParts.push(rawOut);
            if (!ok && item.exitCode !== undefined && item.exitCode !== null) {
              outputParts.push(`[exit ${item.exitCode}]`);
            }
            const outputText = outputParts.join("\n").slice(0, 3800);
            emit({
              type: "tool_end",
              id: toolId,
              name: meta.name || "run_command",
              ok,
              ...(meta.path ? { path: meta.path } : {}),
              ...(outputText ? { output: outputText } : {})
            });
            appendJobStep(workspaceRoot, job.id, {
              type: "tool",
              name: meta.name || "run_command",
              path: meta.path || "",
              command: cleanedCmd,
              ok,
              output: outputText
            });
          } else if (item.type === "fileChange") {
            const toolId = item.id || "";
            activeTools.delete(toolId);
            const changes = Array.isArray(item.changes) ? item.changes : [];
            const paths = changes.map((c) => c?.path).filter(Boolean);
            touchedFiles.push(...paths);
            let added = 0;
            let removed = 0;
            const diffChunks = [];
            for (const c of changes) {
              if (c?.diff) {
                const counts = countDiffLines(c.diff);
                added += counts.added;
                removed += counts.removed;
                diffChunks.push(`${c.path || ""}\n${c.diff}`);
              }
            }
            const outputText = diffChunks.join("\n\n").slice(0, 3800);
            emit({
              type: "tool_end",
              id: toolId,
              name: "apply_patch",
              ok: item.status !== "failed",
              ...(paths[0] ? { path: paths[0] } : {}),
              ...(added ? { added } : {}),
              ...(removed ? { removed } : {}),
              ...(outputText ? { output: outputText } : {})
            });
            appendJobStep(workspaceRoot, job.id, {
              type: "tool",
              name: "apply_patch",
              path: paths[0] || "",
              ok: item.status !== "failed",
              added,
              removed,
              output: outputText
            });
          } else if (item.type === "webSearch") {
            const toolId = item.id || "";
            const meta = activeTools.get(toolId) || {};
            activeTools.delete(toolId);
            const q = item.query || meta.query || "";
            emit({
              type: "tool_end",
              id: toolId,
              name: "web_search",
              ok: true,
              ...(q ? { output: `Query: ${q}` } : {})
            });
            appendJobStep(workspaceRoot, job.id, { type: "tool", name: "web_search", ok: true, output: q });
          } else if (item.type === "mcpToolCall") {
            const toolId = item.id || "";
            const meta = activeTools.get(toolId) || {};
            activeTools.delete(toolId);
            const toolName = item.tool || item.name || meta.name || "mcp_tool";
            const ok = !item.error;
            const outText = item.error
              ? String(item.error?.message || item.error)
              : typeof item.result === "string"
                ? item.result
                : item.result
                  ? JSON.stringify(item.result).slice(0, 2000)
                  : "";
            emit({
              type: "tool_end",
              id: toolId,
              name: toolName,
              ok,
              ...(outText ? { output: outText } : {})
            });
            appendJobStep(workspaceRoot, job.id, { type: "tool", name: toolName, ok, output: outText });
          } else if (item.type === "agentMessage" && typeof item.text === "string") {
            const phase = item.phase || itemPhases.get(item.id) || "final_answer";
            itemPhases.delete(item.id);
            if (phase === "commentary") {
              const commentary = item.text.trim();
              if (commentary) {
                emit({ type: "thinking", text: commentary });
                appendJobStep(workspaceRoot, job.id, { type: "commentary", text: commentary });
                appendJobLog(job.logFile, `Commentary: ${shorten(commentary, 120)}`);
              }
            } else {
              finalAnswer = item.text;
            }
          }
          break;
        }
        case "item/agentMessage/delta": {
          const itemId = msg.params?.itemId || "";
          const phase = itemPhases.get(itemId) || "final_answer";
          if (phase === "commentary") {
            break;
          }
          const delta = msg.params?.delta ?? "";
          if (delta) {
            if (!inAnswering) {
              inAnswering = true;
              emit({ type: "phase", phase: "answering" });
            }
            finalDeltas.push(delta);
            emit({ type: "delta", text: delta });
          }
          break;
        }
        case "thread/tokenUsage/updated": {
          const u = msg.params?.tokenUsage ?? msg.params;
          const total = u?.total ?? u;
          const last = u?.last ?? null;
          if (total && typeof total === "object") {
            totalUsage = {
              inputTokens: Number(total.inputTokens ?? total.input_tokens ?? 0),
              outputTokens: Number(total.outputTokens ?? total.output_tokens ?? 0),
              cachedInputTokens: Number(total.cachedInputTokens ?? total.cached_input_tokens ?? 0),
              totalTokens: Number(total.totalTokens ?? total.total_tokens ?? 0)
            };
          }
          if (last && typeof last === "object") {
            lastUsage = {
              inputTokens: Number(last.inputTokens ?? last.input_tokens ?? 0),
              outputTokens: Number(last.outputTokens ?? last.output_tokens ?? 0),
              cachedInputTokens: Number(last.cachedInputTokens ?? last.cached_input_tokens ?? 0),
              totalTokens: Number(last.totalTokens ?? last.total_tokens ?? 0)
            };
          }
          if (totalUsage) {
            emit({ type: "usage", ...totalUsage, ...(lastUsage ? { lastUsage } : {}) });
          }
          break;
        }
        case "broker/serverRequest": {
          const pendingId = msg.params?.pendingId;
          const reqMethod = msg.params?.method;
          const reqParams = msg.params?.params || {};
          if (!pendingId) break;
          if (reqMethod === "item/tool/call") {
            executeDynamicTool(reqParams.tool, reqParams.arguments)
              .then((result) => client.request("broker/respond", { pendingId, result }))
              .catch((err) =>
                client
                  .request("broker/respond", {
                    pendingId,
                    result: {
                      success: false,
                      contentItems: [{ type: "inputText", text: JSON.stringify({ ok: false, error: err?.message || String(err) }) }]
                    }
                  })
                  .catch(() => {})
              );
          } else {
            client
              .request("broker/respond", {
                pendingId,
                error: { code: -32601, message: `Unsupported server request in adapter: ${reqMethod}` }
              })
              .catch(() => {});
          }
          break;
        }
        case "turn/completed": {
          const turn = msg.params?.turn;
          resolveTurn(turn || { status: "completed" });
          break;
        }
      }
    });

    if (stdinReader) {
      stdinReader.onExtraLine((rawLine) => {
        let cmd;
        try {
          cmd = JSON.parse(rawLine);
        } catch {
          return;
        }
        if (cmd?.action !== "steer") return;
        const instruction = typeof cmd.instruction === "string" ? cmd.instruction.trim() : "";
        if (!instruction || !threadId || !client) return;

        // 1. If Codex is currently waiting on a pending notify_parent(needReply: true), reply in-place without turn/steer!
        const waitingQ = findOldestPendingQuestion("waiting");
        if (waitingQ) {
          if (waitingQ.timer) {
            clearTimeout(waitingQ.timer);
            waitingQ.timer = null;
          }
          waitingQ.status = "replied";
          const resolve = waitingQ.resolveWait;
          waitingQ.resolveWait = null;
          pendingQuestions.delete(waitingQ.msgId);
          emit({ type: "steer", text: instruction, replyToMsgId: waitingQ.msgId });
          appendJobStep(workspaceRoot, job.id, { type: "steer", text: instruction, replyToMsgId: waitingQ.msgId });
          updateJob(workspaceRoot, job.id, (cur) => ({
            ...cur,
            steers: [...(cur.steers ?? []), { at: nowIso(), instruction, replyToMsgId: waitingQ.msgId }],
            lastProgress: `已原地回复：${shorten(instruction, 60)}`
          }));
          appendJobLog(job.logFile, `PARENT_REPLY (${waitingQ.msgId}) -> ${instruction}`);
          if (resolve) {
            resolve({ ok: true, msgId: waitingQ.msgId, status: "replied", reply: instruction });
          }
          return;
        }

        // 2. If a previous question timed out and remained queued, mark it resolved and deliver via turn/steer.
        const timedOutQ = findOldestPendingQuestion("pending_timeout");
        let resolvedTimedOutMsgId = "";
        if (timedOutQ) {
          resolvedTimedOutMsgId = timedOutQ.msgId;
          pendingQuestions.delete(timedOutQ.msgId);
          emit({ type: "parent_question_resolved", msgId: resolvedTimedOutMsgId });
        }

        if (!currentTurnId) return;
        client
          .request("turn/steer", {
            threadId,
            expectedTurnId: currentTurnId,
            input: [{ type: "text", text: instruction, text_elements: [] }]
          })
          .then(() => {
            emit({
              type: "steer",
              text: instruction,
              ...(resolvedTimedOutMsgId ? { replyToMsgId: resolvedTimedOutMsgId } : {})
            });
            appendJobStep(workspaceRoot, job.id, {
              type: "steer",
              text: instruction,
              ...(resolvedTimedOutMsgId ? { replyToMsgId: resolvedTimedOutMsgId } : {})
            });
            updateJob(workspaceRoot, job.id, (cur) => ({
              ...cur,
              steers: [...(cur.steers ?? []), { at: nowIso(), instruction }],
              lastProgress: `已插话：${shorten(instruction, 60)}`
            }));
            appendJobLog(job.logFile, `STEER (Powertools) -> ${instruction}`);
          })
          .catch((err) => {
            appendJobLog(job.logFile, `STEER failed: ${err?.message || err}`);
          });
      });
    }

    try {
      const startRes = await client.request("turn/start", {
        threadId,
        input: [{ type: "text", text: promptText, text_elements: [] }],
        cwd: alignedCwd,
        model,
        effort,
        approvalPolicy: "never"
      });
      if (startRes?.turn?.id) {
        currentTurnId = startRes.turn.id;
        updateJob(workspaceRoot, job.id, { turnId: startRes.turn.id });
      }

      const completedTurn = await Promise.race([
        turnDone,
        client.exitPromise.then(() => {
          throw new Error(client.exitError?.message || "codex app-server closed before turn completed.");
        })
      ]);

      const output = (finalAnswer || finalDeltas.join("")).trim();
      const failed = completedTurn?.status === "failed" || Boolean(completedTurn?.error?.message);
      const uniqueFiles = [...new Set(touchedFiles)];

      updateJob(workspaceRoot, job.id, {
        status: failed ? "failed" : "completed",
        phase: failed ? "failed" : "completed",
        output,
        touchedFiles: uniqueFiles,
        usage: totalUsage,
        error: completedTurn?.error?.message || null,
        lastProgress: failed ? completedTurn?.error?.message || "Failed" : "Completed",
        completedAt: nowIso()
      });
      appendJobLog(job.logFile, `Finished (${failed ? "failed" : "completed"})`);

      if (failed) {
        emit({
          type: "error",
          code: "turn-failed",
          message: completedTurn?.error?.message || "Codex turn failed."
        });
        process.exitCode = 1;
        return;
      }

      emit({
        type: "done",
        text: output,
        sessionId: threadId,
        model: activeModel,
        resumeCommand: `codex resume ${threadId}`,
        ...(totalUsage ? { usage: totalUsage } : {}),
        ...(lastUsage ? { lastUsage } : {})
      });
    } finally {
      clearAllPendingQuestions("turn-ended");
      unsubscribe();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    updateJob(workspaceRoot, job.id, {
      status: "failed",
      phase: "failed",
      error: message,
      lastProgress: `Failed: ${message}`,
      completedAt: nowIso()
    });
    appendJobLog(job.logFile, `Error: ${message}`);
    emit({ type: "error", code: "adapter-error", message });
    process.exitCode = 1;
  } finally {
    if (client) {
      if (threadId) {
        await client.request("thread/unsubscribe", { threadId }).catch(() => {});
      }
      await client.close().catch(() => {});
    }
  }
}

async function main() {
  const action = process.argv[2];
  const stdinReader = createStdinReader();
  try {
    const req = await stdinReader.readFirstJson();
    if (action === "probe" || req.action === "probe") {
      await handleProbe();
      return;
    }
    if (action === "delete" || req.action === "delete") {
      await handleDelete(req);
      return;
    }
    if (action === "run" || req.action === "run") {
      await handleRun(req, stdinReader);
      return;
    }
    emit({ type: "error", code: "invalid-action", message: `Unsupported action: ${action}` });
    process.exitCode = 1;
  } finally {
    stdinReader.close();
  }
}

main().catch((error) => {
  emit({ type: "error", code: "fatal", message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});

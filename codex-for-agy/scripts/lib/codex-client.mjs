import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { connectAppServer } from "./app-server.mjs";
import { binaryAvailable } from "./process.mjs";

const SERVICE_NAME = "antigravity_codex_bridge";

export function normalizeModel(model) {
  if (!model) {
    return null;
  }
  const trimmed = String(model).trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase() === "spark") {
    return "gpt-5.3-codex-spark";
  }
  return trimmed;
}

export function normalizeEffort(effort) {
  if (!effort) {
    return null;
  }
  const value = String(effort).trim().toLowerCase();
  const allowed = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);
  if (!allowed.has(value)) {
    throw new Error(`Unsupported --effort "${effort}". Allowed: none, minimal, low, medium, high, xhigh.`);
  }
  return value;
}

function buildTextInput(text) {
  return [{ type: "text", text, text_elements: [] }];
}

function shorten(text, limit = 80) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 3)}...`;
}

function collectTouchedFiles(fileChanges) {
  const paths = new Set();
  for (const item of fileChanges) {
    for (const change of item?.changes ?? []) {
      if (change?.path) {
        paths.add(change.path);
      }
    }
  }
  return [...paths];
}

function summarizePendingRequest(req) {
  if (!req) {
    return "";
  }
  if (req.method === "item/tool/requestUserInput") {
    const qs = req.params?.questions ?? [];
    const first = qs[0]?.question || qs[0]?.header || "Codex requested user input";
    return `Codex question: ${shorten(first, 100)}`;
  }
  if (req.method === "item/commandExecution/requestApproval") {
    return `Approval needed for command: ${shorten(req.params?.command || req.params?.reason || "shell command", 90)}`;
  }
  if (req.method === "item/fileChange/requestApproval") {
    return `Approval needed for file change: ${shorten(req.params?.reason || "workspace edit", 90)}`;
  }
  return `Waiting for response (${req.method})`;
}

export async function checkSetup(cwd, workspaceRoot) {
  const cli = binaryAvailable("codex", ["--version"], { cwd });
  const report = {
    codexInstalled: cli.available,
    codexVersion: cli.detail,
    appServerReachable: false,
    authStatus: null,
    account: null,
    windowsSandbox: null,
    error: null
  };

  if (!cli.available) {
    report.error = "Codex CLI not found in PATH. Install via `npm i -g @openai/codex` and run `codex login`.";
    return report;
  }

  let client = null;
  try {
    client = await connectAppServer(cwd, workspaceRoot, { direct: true });
    report.appServerReachable = true;

    try {
      report.authStatus = await client.request("getAuthStatus", {
        includeToken: false,
        refreshToken: false
      });
    } catch {
      // Optional
    }

    try {
      report.account = await client.request("account/read", { refreshToken: false });
    } catch {
      // Optional
    }

    if (process.platform === "win32") {
      try {
        report.windowsSandbox = await client.request("windowsSandbox/readiness", {});
      } catch {
        // Optional
      }
    }
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  } finally {
    if (client) {
      await client.close().catch(() => {});
    }
  }

  return report;
}

async function runAndCaptureTurn(client, targetThreadIds, startFn, onProgress) {
  const state = {
    threadIds: new Set(targetThreadIds),
    turnId: null,
    completed: false,
    finalStatus: null,
    error: null,
    deltas: [],
    finalAgentMessage: "",
    reviewText: "",
    fileChanges: [],
    commandExecutions: []
  };

  let resolveDone;
  let rejectDone;
  const donePromise = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const unsubscribe = client.onNotification((msg) => {
    const threadId = msg?.params?.threadId ?? null;
    if (threadId && state.threadIds.size > 0 && !state.threadIds.has(threadId)) {
      return;
    }

    switch (msg.method) {
      case "broker/serverRequest": {
        const pendingRequest = {
          pendingId: msg.params?.pendingId,
          method: msg.params?.method,
          params: msg.params?.params ?? {},
          createdAt: msg.params?.createdAt ?? new Date().toISOString()
        };
        onProgress?.({
          status: "waiting_input",
          phase: "waiting_input",
          pendingRequest,
          message: summarizePendingRequest(pendingRequest)
        });
        break;
      }
      case "broker/serverRequestResolved": {
        onProgress?.({
          status: "running",
          phase: "running",
          pendingRequest: null,
          message: `Resolved pending request (${msg.params?.pendingId})`
        });
        break;
      }
      case "turn/started": {
        const turnId = msg.params?.turn?.id ?? msg.params?.turnId ?? null;
        if (turnId) {
          state.turnId = turnId;
          onProgress?.({ status: "running", phase: "running", turnId, message: `Turn started (${turnId})` });
        }
        break;
      }
      case "item/agentMessage/delta": {
        const delta = msg.params?.delta ?? "";
        if (delta) {
          state.deltas.push(delta);
        }
        break;
      }
      case "item/started": {
        const item = msg.params?.item;
        if (item?.type === "commandExecution" && item.command) {
          onProgress?.({ phase: "command", message: `Running: ${shorten(item.command)}` });
        } else if (item?.type === "fileChange") {
          onProgress?.({ phase: "editing", message: "Applying file changes" });
        }
        break;
      }
      case "item/completed": {
        const item = msg.params?.item;
        if (!item) {
          break;
        }
        if (item.type === "agentMessage" && typeof item.text === "string") {
          state.finalAgentMessage = item.text;
        } else if (item.type === "exitedReviewMode" && typeof item.review === "string") {
          state.reviewText = item.review;
        } else if (item.type === "fileChange") {
          state.fileChanges.push(item);
        } else if (item.type === "commandExecution") {
          state.commandExecutions.push(item);
        }
        break;
      }
      case "error": {
        const errMsg = msg.params?.error?.message || msg.params?.message || "Unknown app-server error";
        if (msg.params?.willRetry) {
          onProgress?.({ phase: "retrying", message: `Retrying after error: ${shorten(errMsg)}` });
        } else {
          state.error = errMsg;
        }
        break;
      }
      case "turn/completed": {
        const turn = msg.params?.turn;
        state.finalStatus = turn?.status ?? "completed";
        if (turn?.error?.message) {
          state.error = turn.error.message;
        }
        state.completed = true;
        resolveDone(state);
        break;
      }
    }
  });

  try {
    const startResult = await startFn();
    if (startResult?.reviewThreadId) {
      state.threadIds.add(startResult.reviewThreadId);
    }
    if (startResult?.turn?.id && !state.turnId) {
      state.turnId = startResult.turn.id;
      onProgress?.({ status: "running", phase: "running", turnId: state.turnId, message: `Turn started (${state.turnId})` });
    }
    await Promise.race([
      donePromise,
      client.exitPromise.then(() => {
        if (!state.completed) {
          throw new Error(client.exitError?.message || "Connection closed before turn completed.");
        }
      })
    ]);
  } catch (error) {
    rejectDone?.(error);
    throw error;
  } finally {
    unsubscribe();
  }

  const output = (state.reviewText || state.finalAgentMessage || state.deltas.join("")).trim();
  return {
    turnId: state.turnId,
    status: state.finalStatus,
    error: state.error,
    output,
    touchedFiles: collectTouchedFiles(state.fileChanges),
    commandCount: state.commandExecutions.length
  };
}

export async function runTask(options) {
  const {
    cwd,
    workspaceRoot,
    prompt,
    model = null,
    effort = null,
    write = false,
    interactive = false,
    resumeThreadId = null,
    direct = false,
    onProgress = null
  } = options;

  const client = await connectAppServer(cwd, workspaceRoot, { direct });
  let threadId = resumeThreadId;
  try {
    const sandbox = write ? "workspace-write" : "read-only";
    const approvalPolicy = interactive ? "on-request" : "never";

    if (threadId) {
      onProgress?.({ phase: "resuming", message: `Resuming thread ${threadId}` });
      const resumed = await client.request("thread/resume", {
        threadId,
        cwd,
        model: normalizeModel(model),
        approvalPolicy,
        sandbox
      });
      threadId = resumed?.thread?.id ?? threadId;
    } else {
      onProgress?.({ phase: "starting", message: "Starting Codex thread" });
      const started = await client.request("thread/start", {
        cwd,
        model: normalizeModel(model),
        approvalPolicy,
        sandbox,
        serviceName: SERVICE_NAME,
        ephemeral: false
      });
      threadId = started?.thread?.id;
      if (!threadId) {
        throw new Error("codex app-server did not return a threadId.");
      }
      await client
        .request("thread/name/set", {
          threadId,
          name: `Codex Bridge: ${shorten(prompt, 56)}`
        })
        .catch(() => {});
    }

    onProgress?.({ phase: "started", threadId, message: `Thread ready (${threadId})` });

    const turnResult = await runAndCaptureTurn(
      client,
      [threadId],
      () =>
        client.request("turn/start", {
          threadId,
          input: buildTextInput(prompt),
          cwd,
          model: normalizeModel(model),
          effort: normalizeEffort(effort),
          approvalPolicy
        }),
      onProgress
    );

    return {
      threadId,
      ...turnResult
    };
  } finally {
    if (threadId) {
      await client.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
    await client.close().catch(() => {});
  }
}

export async function runReview(options) {
  const {
    cwd,
    workspaceRoot,
    base = null,
    focus = null,
    adversarial = false,
    model = null,
    effort = null,
    direct = false,
    onProgress = null
  } = options;

  const client = await connectAppServer(cwd, workspaceRoot, { direct });
  let threadId = null;
  try {
    onProgress?.({ phase: "starting", message: "Starting Codex review thread" });
    const started = await client.request("thread/start", {
      cwd,
      model: normalizeModel(model),
      approvalPolicy: "never",
      sandbox: "read-only",
      serviceName: SERVICE_NAME,
      ephemeral: false
    });
    threadId = started?.thread?.id;
    if (!threadId) {
      throw new Error("codex app-server did not return a threadId for review.");
    }

    onProgress?.({ phase: "started", threadId, message: `Review thread ready (${threadId})` });

    if (adversarial) {
      const targetDesc = base ? `changes on this branch relative to ${base}` : "current uncommitted git changes";
      const adversarialPrompt = [
        `Perform a strict, adversarial, read-only code review of ${targetDesc}.`,
        "Challenge the design, assumptions, tradeoffs, edge cases, race conditions, error handling, and rollback safety.",
        focus ? `Specific focus requested by the user: ${focus}` : "",
        "Do NOT edit any files. Return findings ordered by severity (Critical / High / Medium / Low) with exact file paths, line numbers, concrete evidence, and minimal safe fix suggestions. If there are no material issues, say so explicitly."
      ]
        .filter(Boolean)
        .join("\n\n");

      const turnResult = await runAndCaptureTurn(
        client,
        [threadId],
        () =>
          client.request("turn/start", {
            threadId,
            input: buildTextInput(adversarialPrompt),
            cwd,
            model: normalizeModel(model),
            effort: normalizeEffort(effort),
            approvalPolicy: "never"
          }),
        onProgress
      );

      return { threadId, ...turnResult };
    }

    const target = base ? { type: "baseBranch", branch: base } : { type: "uncommittedChanges" };
    const turnResult = await runAndCaptureTurn(
      client,
      [threadId],
      () =>
        client.request("review/start", {
          threadId,
          target,
          delivery: "inline"
        }),
      onProgress
    );

    return { threadId, ...turnResult };
  } finally {
    if (threadId) {
      await client.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
    await client.close().catch(() => {});
  }
}

export async function steerTurn(options) {
  const { cwd, workspaceRoot, threadId, turnId, instruction } = options;
  const client = await connectAppServer(cwd, workspaceRoot, { requireBroker: true });
  try {
    return await client.request("turn/steer", {
      threadId,
      expectedTurnId: turnId,
      input: buildTextInput(instruction)
    });
  } finally {
    await client.close().catch(() => {});
  }
}

export async function interruptTurn(options) {
  const { cwd, workspaceRoot, threadId, turnId } = options;
  const client = await connectAppServer(cwd, workspaceRoot, { requireBroker: true });
  try {
    return await client.request("turn/interrupt", {
      threadId,
      turnId
    });
  } finally {
    await client.close().catch(() => {});
  }
}

export async function respondPendingRequest(options) {
  const { cwd, workspaceRoot, pendingRequest, answer } = options;
  const client = await connectAppServer(cwd, workspaceRoot, { requireBroker: true });
  try {
    let result;
    const method = pendingRequest.method;
    const normalized = String(answer ?? "").trim().toLowerCase();

    if (method === "item/tool/requestUserInput") {
      const questions = pendingRequest.params?.questions ?? [];
      const answers = {};
      if (questions.length > 0) {
        for (const q of questions) {
          answers[q.id] = { answers: [String(answer ?? "").trim()] };
        }
      }
      result = { answers };
    } else if (
      method === "item/commandExecution/requestApproval" ||
      method === "item/fileChange/requestApproval" ||
      method === "item/permissions/requestApproval"
    ) {
      const accept = ["allow", "accept", "approve", "yes", "y", "true"].includes(normalized);
      result = { decision: accept ? "accept" : "decline" };
    } else {
      result = { response: String(answer ?? "") };
    }

    return await client.request("broker/respond", {
      pendingId: pendingRequest.pendingId,
      result
    });
  } finally {
    await client.close().catch(() => {});
  }
}

export async function deleteThread(options) {
  const { cwd, workspaceRoot, threadId } = options;
  const client = await connectAppServer(cwd, workspaceRoot);
  try {
    await client.request("thread/unsubscribe", { threadId }).catch(() => {});
    try {
      return await client.request("thread/delete", { threadId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already has an active writer/i.test(msg)) {
        const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
        const lockPath = path.join(codexHome, "thread-writer-locks", `${threadId}.lock`);
        try {
          if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
        } catch {}
        await client.request("thread/unsubscribe", { threadId }).catch(() => {});
        return await client.request("thread/delete", { threadId });
      }
      throw err;
    }
  } finally {
    await client.close().catch(() => {});
  }
}

export async function listThreads(options) {
  const { cwd, workspaceRoot, limit = 20, allWorkspaces = false } = options;
  const client = await connectAppServer(cwd, workspaceRoot);
  try {
    const params = { limit };
    if (!allWorkspaces) {
      params.cwd = cwd;
    }
    return await client.request("thread/list", params);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function listModels(options) {
  const { cwd, workspaceRoot } = options;
  const client = await connectAppServer(cwd, workspaceRoot);
  try {
    return await client.request("model/list", {});
  } finally {
    await client.close().catch(() => {});
  }
}

function parseAntigravityTranscript(transcriptPath, maxTurns = 16) {
  const resolved = path.resolve(transcriptPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Transcript file not found: ${resolved}`);
  }
  const lines = fs.readFileSync(resolved, "utf8").split(/\r?\n/).filter(Boolean);
  const items = [];
  for (const line of lines) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.type === "USER_INPUT" && typeof row.content === "string") {
      const match = row.content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
      const text = (match ? match[1] : row.content).trim();
      if (text) {
        items.push({
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: text.slice(0, 4000) }]
        });
      }
    } else if (row.type === "PLANNER_RESPONSE" && typeof row.content === "string") {
      const text = row.content.trim();
      if (text) {
        items.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: text.slice(0, 4000) }]
        });
      }
    }
  }
  return items.slice(-maxTurns * 2);
}

export async function transferTranscript(options) {
  const { cwd, workspaceRoot, transcriptPath, title = null } = options;
  const items = parseAntigravityTranscript(transcriptPath);
  if (items.length === 0) {
    throw new Error("No user/assistant turns found in transcript.");
  }

  const client = await connectAppServer(cwd, workspaceRoot);
  try {
    const started = await client.request("thread/start", {
      cwd,
      approvalPolicy: "never",
      sandbox: "workspace-write",
      serviceName: SERVICE_NAME,
      ephemeral: false
    });
    const threadId = started?.thread?.id;
    if (!threadId) {
      throw new Error("codex app-server did not return a threadId.");
    }
    const name = title || `Antigravity Transfer (${path.basename(cwd)})`;
    await client.request("thread/name/set", { threadId, name }).catch(() => {});
    await client.request("thread/inject_items", { threadId, items });
    return {
      threadId,
      injectedCount: items.length,
      resumeCommand: `codex resume ${threadId}`
    };
  } finally {
    await client.close().catch(() => {});
  }
}

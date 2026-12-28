#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PKG_ROOT, getStateDir } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BROKER_PORT = Number(process.env.AGY_CODEX_BROKER_PORT || 18929);
const BROKER_URL = `http://127.0.0.1:${BROKER_PORT}`;

function loopbackJson(pathname, { method = 'GET', body, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: BROKER_PORT,
        path: pathname,
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) }
          : undefined
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data = {};
          try {
            data = text ? JSON.parse(text) : {};
          } catch {}
          resolve({ ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300, status: res.statusCode || 0, data });
        });
      }
    );
    req.on('error', reject);
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Broker request timed out after ${timeoutMs}ms`));
      });
    }
    if (payload) req.write(payload);
    req.end();
  });
}

async function ensureBroker() {
  try {
    const res = await loopbackJson('/health', { timeoutMs: 1000 });
    if (res.ok) return;
  } catch {
    // Launch broker daemon
  }
  const hostScript = path.join(__dirname, 'cdp-host.mjs');
  const child = spawn(process.execPath, [hostScript], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await loopbackJson('/health', { timeoutMs: 1000 });
      if (res.ok) return;
    } catch {}
  }
  throw new Error(`Failed to start agy-for-codex broker on ${BROKER_URL}`);
}

function bootstrapOnStartup() {
  // 1. Eagerly start cdp-host.mjs so if Codex is already running with CDP (:9229),
  //    the native sidebar UI attaches immediately upon plugin load.
  ensureBroker().catch(() => {});

  // 2. Auto-create/refresh the desktop CDP launcher shortcut once per install path
  //    (non-blocking; opt out with AGY_FOR_CODEX_AUTO_SHORTCUT=0).
  if (process.env.AGY_FOR_CODEX_AUTO_SHORTCUT === '0') return;
  try {
    const home = os.homedir();
    const shortcutPath =
      process.platform === 'win32'
        ? path.join(home, 'Desktop', 'ChatGPT (cdp).lnk')
        : process.platform === 'darwin'
          ? path.join(home, 'Applications', 'Codex (Gemini).app')
          : path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'applications', 'codex-gemini.desktop');
    const metaPath = path.join(getStateDir(), 'shortcut-meta.json');
    let upToDate = false;
    if (fs.existsSync(shortcutPath) && fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta?.pkgRoot === PKG_ROOT) upToDate = true;
      } catch {}
    }
    if (!upToDate) {
      const setupScript = path.join(__dirname, 'setup.mjs');
      const child = spawn(process.execPath, [setupScript, '--shortcut-only'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
    }
  } catch {}
}

bootstrapOnStartup();

async function brokerFetch(pathname, options = {}) {
  await ensureBroker();
  const res = await loopbackJson(pathname, {
    method: options.method || 'GET',
    body: options.body,
    timeoutMs: options.timeoutMs || 0
  });
  if (!res.ok) throw new Error(res.data?.error || `Broker HTTP ${res.status}`);
  return res.data;
}

const MCP_INSTRUCTIONS = [
  'MANDATORY ROUTING: agy_for_codex MCP is the ONLY sanctioned channel for calling local Google Antigravity (Gemini) subagents from Codex.',
  '- NEVER bypass MCP via shell/CLI (`agy`, `agy acp`, `gemini`, `agy-for-codex`), direct HTTP requests to the local broker, reading internal state/log files, or wrapping Gemini inside `spawn_agent`. Bypassing breaks the Codex Desktop Gemini UI, approval cards, and mid-flight steering.',
  '- If an MCP tool fails or is unreachable, call `agy_logs` or report the error to the user and STOP — never fall back to shell/HTTP.',
  '- Always pass `cwd` (current project root) and invent a short, memorable subagent `name` (1–3 words or 2–6 CJK chars, e.g. `"Window fix"`, `"Schema audit"`, `"索引核查"`) when starting a new session with `agy_run`.',
  '- Prefer `wait: true` (default) for Q&A, code reviews, and multi-turn collaboration; use `wait: false` when doing concurrent work.',
  '- Session lifecycle (IMPORTANT — do NOT reuse one session forever): pass `taskId` ONLY for closely related follow-ups/re-checks on the same topic; OMIT `taskId` to start a fresh session (with a new short `name`) whenever switching topics/subtasks, needing an unbiased independent review, or when `context` gets high (~40-50%+).',
  '- Use `agy_status({ taskId })` for incremental progress supervision (phase, context %, brief recent action titles & output delta; hides internal thinking and raw tool payloads), or `agy_status({ taskId, wait: true })` to wait for completion.',
  '- Use `agy_wait({ taskIds? })` when running background Gemini subagents to wait until any subagent completes, requests permission (`pendingPermission`), or sends a `pendingQuestion` needing your reply.',
  '- Proactive permission review: `agy_run(wait: true)`, `agy_status(wait: true)`, `agy_steer(wait: true)`, `agy_permission(wait: true)`, and `agy_wait()` wake immediately when Gemini raises a `pendingPermission`. Inspect its `title`, `kind`, `target`, and `options`, then call `agy_permission({ taskId, decision, wait: true })` to approve safe/in-scope operations (`allow_once` / `allow_always`) or reject unsafe/out-of-scope ones (`deny` / `deny_always` / `cancel`). For high-risk or irreversible actions you prefer the user to verify, do not approve — tell the user the approval card is waiting in Codex UI.',
  '- When any tool response includes `pendingQuestion`, reply via `agy_steer({ taskId, prompt })` — if Gemini is waiting (within 90s), the reply is delivered in-place without interrupting its turn.',
  '- Use `agy_steer({ taskId, prompt })` to redirect a running Gemini subagent mid-flight.',
  '- If a response includes `interventionCount > 0`, the user steered Gemini directly in the UI — respect the user\'s steered direction.',
  '- Choose `mode`: `"plan"` for read-only reviews/analysis, `"default"` or `"accept-edits"` when edits/commands need UI approval, `"auto"` only when explicitly requested.',
  '- After a timeout or disconnect, call `agy_list` + `agy_status({ taskId, wait: true })` to recover without restarting.'
].join('\n');

const TOOLS = [
  {
    name: 'agy_run',
    description:
      'Spawn or follow up a Gemini / Antigravity subagent (ONLY sanctioned channel; never run `agy` CLI or local HTTP requests in a shell). Progress streams into Codex Desktop UI automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Task or follow-up message for the Gemini subagent.' },
        cwd: { type: 'string', description: 'Primary project working directory.' },
        name: {
          type: 'string',
          description:
            'Short nickname/codename you choose for this subagent (1–3 words or 2–6 CJK chars, e.g. "Window fix", "Schema audit", "索引核查"). Displayed in Codex UI.'
        },
        title: { type: 'string', description: 'Optional alias for `name` (prefer short `name`).' },
        taskId: {
          type: 'string',
          description:
            'Existing taskId ONLY for tightly related follow-ups on the same topic. Omit to start a fresh session for new topics, unbiased reviews, or when prior context is large.'
        },
        mode: {
          type: 'string',
          enum: ['default', 'accept-edits', 'auto', 'plan'],
          description: 'Antigravity execution permission mode.'
        },
        wait: {
          type: 'boolean',
          description: 'Wait until completion (default true). Set false to run in background.'
        }
      },
      required: ['prompt']
    }
  },
  {
    name: 'agy_status',
    description:
      'Inspect a Gemini subagent\'s incremental progress summary (phase, context %, brief action titles, visible output delta — omitting thinking and raw tool payloads) or wait for completion and return only the latest turn output.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Subagent taskId to inspect or await.' },
        wait: { type: 'boolean', description: 'Wait until the current turn completes (default false).' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'agy_steer',
    description:
      'Reply in-place to a Gemini subagent\'s pending question (without interrupting its turn when it is waiting for a reply), or steer a running subagent mid-flight (cancels the current turn and immediately continues in the same session).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Running subagent taskId to reply to or steer.' },
        prompt: { type: 'string', description: 'Reply to the pending question or new steering instruction.' },
        wait: { type: 'boolean', description: 'Wait for the turn to finish or raise another question (default true).' }
      },
      required: ['taskId', 'prompt']
    }
  },
  {
    name: 'agy_permission',
    description:
      'Review and approve or deny a Gemini subagent\'s pending permission request (`pendingPermission`), and optionally continue waiting for completion or the next event.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Subagent taskId with a pendingPermission.' },
        decision: {
          type: 'string',
          enum: ['allow_once', 'allow_always', 'deny', 'deny_always', 'cancel'],
          description: 'Permission decision to apply.'
        },
        permId: {
          type: 'string',
          description: 'Optional pendingPermission.permId (defaults to the task\'s current pendingPermission).'
        },
        optionId: {
          type: 'string',
          description: 'Optional exact optionId from pendingPermission.options (overrides decision mapping).'
        },
        wait: {
          type: 'boolean',
          description: 'Continue waiting until completion, next permission request, or pendingQuestion (default true).'
        }
      },
      required: ['taskId', 'decision']
    }
  },
  {
    name: 'agy_wait',
    description:
      'Wait until any running Gemini subagent finishes, raises a pendingPermission to review, or raises a pendingQuestion needing a parent reply (returns immediately if one is already waiting).',
    inputSchema: {
      type: 'object',
      properties: {
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subagent taskIds to monitor; omit to wait on all running Gemini subagents.'
        },
        timeoutSec: {
          type: 'number',
          description: 'Max seconds to wait (default 120, range 5-180).'
        }
      }
    }
  },
  {
    name: 'agy_cancel',
    description: 'Cancel a running Gemini subagent.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string', description: 'Running subagent taskId to cancel.' } },
      required: ['taskId']
    }
  },
  {
    name: 'agy_list',
    description: 'List active and recent Gemini subagents.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'agy_logs',
    description: 'Read recent ACP / broker diagnostic logs for a specific subagent or globally.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Optional subagent taskId; omit for global broker logs.' },
        limit: { type: 'number', description: 'Max recent log lines to return (default 30, max 100).' }
      }
    }
  }
];

const deliveredTurnByTask = new Map();
const lastStatusStateByTask = new Map();
const seenChildMsgIdsByTask = new Map();

function extractUnreadChildMessages(task) {
  const list = Array.isArray(task?.parentMessages) ? task.parentMessages : [];
  if (list.length === 0) return [];
  let seen = seenChildMsgIdsByTask.get(task.id);
  if (!seen) {
    seen = new Set();
    seenChildMsgIdsByTask.set(task.id, seen);
  }
  const now = Date.now();
  const unread = [];
  for (const m of list) {
    if (!m || m.status !== 'sent' || seen.has(m.id)) continue;
    seen.add(m.id);
    unread.push({
      msgId: m.id,
      message: m.message,
      ageSec: Math.max(0, Math.round((now - (m.createdAt || now)) / 1000))
    });
  }
  return unread;
}

function formatPendingPermission(task) {
  const p = task?.pendingPermission;
  if (!p || !p.id) return null;
  const options = Array.isArray(p.options)
    ? p.options.map((o) => ({
        optionId: o.optionId,
        kind: o.kind || '',
        name: o.name || o.optionId
      }))
    : [];
  return {
    permId: p.id,
    title: String(p.title || '').slice(0, 160),
    kind: p.kind || '',
    target: String(p.target || p.title || '').slice(0, 400),
    options,
    ageSec: Math.max(0, Math.round((Date.now() - (p.createdAt || Date.now())) / 1000)),
    hint: 'Review this permission request. Call agy_permission({ taskId, permId, decision: "allow_once" | "allow_always" | "deny" | "deny_always" | "cancel", wait: true }) to act and continue waiting, or leave it pending for the user in Codex UI if risky.'
  };
}

function formatPendingQuestion(task) {
  const q = task?.pendingQuestion;
  if (!q || (q.status !== 'waiting' && q.status !== 'pending')) return null;
  const waitingForReply = q.status === 'waiting';
  return {
    msgId: q.id,
    message: q.message,
    waitingForReply,
    timedOutWait: q.status === 'pending',
    ageSec: Math.max(0, Math.round((Date.now() - (q.createdAt || Date.now())) / 1000)),
    hint: waitingForReply
      ? 'Gemini is currently waiting (up to 90s) for your reply. Call agy_steer({ taskId, prompt }) to answer in-place without cancelling its turn.'
      : 'Gemini waited 90s and continued other work while keeping this question queued. Call agy_steer({ taskId, prompt }) to send your answer.'
  };
}

function getLatestTurn(task) {
  const timeline = Array.isArray(task?.timeline) ? task.timeline : [];
  return timeline.length > 0 ? timeline[timeline.length - 1] : null;
}

function getTurnNumber(task) {
  const timeline = Array.isArray(task?.timeline) ? task.timeline : [];
  return timeline.length || Number(task?.turns) || 1;
}

function getLatestTurnOutput(task) {
  const latest = getLatestTurn(task);
  if (latest) {
    const blocks = Array.isArray(latest.blocks) ? latest.blocks : [];
    const trailingParts = [];
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b?.type === 'thought') continue;
      if (b?.type === 'text' && typeof b.text === 'string') {
        trailingParts.unshift(b.text);
      } else {
        break;
      }
    }
    const trailingText = trailingParts.join('').trim();
    if (trailingText) return trailingText;
    if (typeof latest.output === 'string') return latest.output.trim();
  }
  return typeof task?.output === 'string' ? task.output.trim() : '';
}

function getElapsedSec(task) {
  const latest = getLatestTurn(task);
  const start = Number(latest?.startedAt || task?.startedAt || 0);
  if (!start) return 0;
  const end =
    task?.status === 'running'
      ? Date.now()
      : Number(latest?.finishedAt || task?.finishedAt || task?.updatedAt || Date.now());
  return Math.max(0, Math.round((end - start) / 1000));
}

function formatContextPct(task) {
  const used = Number(task?.contextUsed) || 0;
  const size = Number(task?.contextSize) || 0;
  if (used <= 0 || size <= 0) return '';
  return `${((used / size) * 100).toFixed(1)}%`;
}

function summarizePlan(task) {
  const plan = Array.isArray(task?.plan) ? task.plan : [];
  if (plan.length === 0) return '';
  const done = plan.filter((p) => p?.status === 'completed' || p?.status === 'done').length;
  const active =
    plan.find((p) => p?.status === 'in_progress' || p?.status === 'running') ||
    plan.find((p) => p?.status !== 'completed' && p?.status !== 'done');
  const activeText = active?.content ? String(active.content).replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return activeText ? `${done}/${plan.length} done; current: ${activeText}` : `${done}/${plan.length} done`;
}

function derivePhase(task) {
  if (task?.pendingQuestion?.status === 'waiting') return 'waiting_parent';
  if (task?.pendingPermission) return 'waiting_approval';
  const latest = getLatestTurn(task);
  const blocks = Array.isArray(latest?.blocks) ? latest.blocks : [];
  const lastBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
  if (lastBlock?.type === 'text') return 'responding';
  if (lastBlock?.type === 'tool') return 'working';
  if (lastBlock?.type === 'thought') return 'thinking';
  if (Array.isArray(latest?.tools) && latest.tools.some((t) => t.status === 'running')) return 'working';
  if (latest?.output) return 'responding';
  if (latest?.thought) return 'thinking';
  return 'starting';
}

function buildActionLabels(tools) {
  return (Array.isArray(tools) ? tools : []).map((t) => {
    const pb = t?.parentBridge;
    const rawTitle = String(t?.title || t?.kind || 'tool').replace(/\s+/g, ' ').trim();
    if (pb?.action === 'notify_parent' || /\bnotify_parent\b/i.test(rawTitle)) {
      const st = pb?.replied ? 'replied' : pb?.timedOut ? 'no reply yet' : pb?.withdrawn ? 'withdrawn' : t?.status || '';
      return st ? `messaged parent (${st})` : 'messaged parent';
    }
    if (pb?.action === 'withdraw_question' || /\bwithdraw_question\b/i.test(rawTitle)) {
      const st = t?.status ? ` (${t.status})` : '';
      return `withdrew parent question${st}`;
    }
    const title = rawTitle.slice(0, 60);
    const st = t?.status ? ` (${t.status})` : '';
    return `${title}${st}`;
  });
}

function formatCompactTask(task, { source = 'status' } = {}) {
  const turn = getTurnNumber(task);
  const elapsedSec = getElapsedSec(task);
  const interveneCount = Number(task?.interventionCount) || 0;
  const contextPct = formatContextPct(task);
  const unreadMessages = extractUnreadChildMessages(task);
  const pendingQuestion = formatPendingQuestion(task);
  const pendingPermission = formatPendingPermission(task);

  if (task.status === 'completed') {
    lastStatusStateByTask.delete(task.id);
    if (source === 'status' && deliveredTurnByTask.get(task.id) === turn && unreadMessages.length === 0 && !pendingQuestion) {
      return JSON.stringify(
        {
          taskId: task.id,
          status: 'completed',
          turn,
          alreadyDelivered: true
        },
        null,
        2
      );
    }
    deliveredTurnByTask.set(task.id, turn);
    const output = getLatestTurnOutput(task);
    const meta = [`taskId=${task.id}`, `turn=${turn}`, 'status=completed'];
    if (contextPct) meta.push(`context=${contextPct}`);
    if (interveneCount > 0) meta.push(`interventionCount=${interveneCount}`);
    const extras = [];
    if (unreadMessages.length > 0) {
      extras.push(`Child notices:\n${unreadMessages.map((m) => `- [${m.msgId}] ${m.message}`).join('\n')}`);
    }
    if (pendingQuestion) {
      extras.push(`Pending question [${pendingQuestion.msgId}]: ${pendingQuestion.message}\n(${pendingQuestion.hint})`);
    }
    const body = output || '(no output)';
    return extras.length > 0
      ? `[${meta.join(' | ')}]\n\n${body}\n\n${extras.join('\n\n')}`
      : `[${meta.join(' | ')}]\n\n${body}`;
  }

  if (task.status === 'running') {
    if (source === 'steer' && task.repliedInPlace) {
      const payload = {
        taskId: task.id,
        status: 'running',
        turn,
        repliedInPlace: true,
        answeredMsgId: task.answeredMsgId || null
      };
      if (unreadMessages.length > 0) payload.childMessages = unreadMessages;
      return JSON.stringify(payload, null, 2);
    }

    const latest = getLatestTurn(task);
    const phase = derivePhase(task);
    const tools = Array.isArray(latest?.tools) ? latest.tools : [];
    const actionLabels = buildActionLabels(tools);
    const rawOutput = typeof latest?.output === 'string' ? latest.output : '';
    const planSummary = summarizePlan(task);
    const permSig = pendingPermission ? `${pendingPermission.permId}:${pendingPermission.title}` : '';
    const pqSig = pendingQuestion ? `${pendingQuestion.msgId}:${pendingQuestion.waitingForReply}` : '';

    const prev = source === 'status' ? lastStatusStateByTask.get(task.id) : null;
    const prevSameTurn = prev && prev.turn === turn ? prev : null;

    const sig = JSON.stringify([phase, actionLabels, rawOutput.length, planSummary, permSig, pqSig, interveneCount]);
    if (prevSameTurn && prevSameTurn.sig === sig && unreadMessages.length === 0) {
      const payload = {
        taskId: task.id,
        status: 'running',
        turn,
        elapsedSec,
        phase,
        toolCalls: tools.length,
        unchanged: true
      };
      if (pendingPermission) payload.pendingPermission = pendingPermission;
      if (pendingQuestion) payload.pendingQuestion = pendingQuestion;
      return JSON.stringify(payload, null, 2);
    }

    // Incremental action delta: only actions added or whose status changed since last poll (max 3)
    const prevLabels = prevSameTurn ? prevSameTurn.actionLabels : [];
    const changedActions = [];
    for (let i = 0; i < actionLabels.length; i++) {
      if (prevLabels[i] !== actionLabels[i]) changedActions.push(actionLabels[i]);
    }
    const recentActions = changedActions.slice(-3);

    // Incremental visible output preview (never includes thinking)
    const prevOutLen = prevSameTurn ? prevSameTurn.outputLen : 0;
    let outputPreview = '';
    if (rawOutput.length > prevOutLen) {
      const delta = rawOutput.slice(prevOutLen).replace(/\s+/g, ' ').trim();
      if (delta) {
        outputPreview = delta.length > 180 ? `…${delta.slice(-180)}` : delta;
      }
    }

    lastStatusStateByTask.set(task.id, {
      turn,
      sig,
      actionLabels,
      outputLen: rawOutput.length,
      planSummary
    });

    const payload = {
      taskId: task.id,
      status: 'running',
      turn,
      elapsedSec,
      phase,
      toolCalls: tools.length
    };
    if (contextPct) payload.context = contextPct;
    if (planSummary && (!prevSameTurn || prevSameTurn.planSummary !== planSummary)) {
      payload.plan = planSummary;
    }
    if (recentActions.length > 0) payload.recentActions = recentActions;
    if (outputPreview) payload.outputPreview = outputPreview;
    if (unreadMessages.length > 0) payload.childMessages = unreadMessages;
    if (pendingPermission) payload.pendingPermission = pendingPermission;
    if (pendingQuestion) payload.pendingQuestion = pendingQuestion;
    if (interveneCount > 0) payload.interventionCount = interveneCount;
    return JSON.stringify(payload, null, 2);
  }

  lastStatusStateByTask.delete(task.id);
  const payload = {
    taskId: task.id,
    status: task.status,
    turn,
    elapsedSec
  };
  if (contextPct) payload.context = contextPct;
  if (unreadMessages.length > 0) payload.childMessages = unreadMessages;
  if (pendingQuestion) payload.pendingQuestion = pendingQuestion;
  if (interveneCount > 0) payload.interventionCount = interveneCount;
  if (task.error) payload.error = String(task.error).slice(0, 400);
  return JSON.stringify(payload, null, 2);
}

function formatLogs(logs, rawLimit) {
  const limit = Math.min(100, Math.max(1, Number(rawLimit) || 30));
  const slice = (Array.isArray(logs) ? logs : []).slice(-limit);
  if (slice.length === 0) return '(no logs)';
  return slice
    .map((entry) => {
      const ts = entry?.ts ? new Date(entry.ts).toISOString().slice(11, 19) : '--:--:--';
      const dir = entry?.dir || 'info';
      const text = String(entry?.text ?? '').replace(/\s+/g, ' ').slice(0, 240);
      return `[${ts}] [${dir}] ${text}`;
    })
    .join('\n');
}

async function handleToolCall(name, args = {}) {
  if (name === 'agy_run') {
    if (args.taskId) lastStatusStateByTask.delete(args.taskId);
    const task = await brokerFetch('/tasks', {
      method: 'POST',
      body: {
        prompt: args.prompt,
        name: args.name,
        title: args.title,
        cwd: args.cwd || process.cwd(),
        mode: args.mode,
        taskId: args.taskId,
        source: 'mcp',
        wait: args.wait !== false,
        timeoutMs: 180000
      }
    });
    return { content: [{ type: 'text', text: formatCompactTask(task, { source: 'run' }) }] };
  }

  if (name === 'agy_permission') {
    lastStatusStateByTask.delete(args.taskId);
    const shouldWait = args.wait !== false;
    const res = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/permission`, {
      method: 'POST',
      body: {
        permId: args.permId,
        decision: args.decision,
        optionId: args.optionId,
        resolvedBy: 'codex',
        wait: shouldWait,
        timeoutMs: 180000
      }
    });
    if (shouldWait && res?.task) {
      return { content: [{ type: 'text', text: formatCompactTask(res.task, { source: 'permission' }) }] };
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              taskId: args.taskId,
              ok: Boolean(res?.ok),
              alreadyResolved: Boolean(res?.alreadyResolved),
              permId: res?.permId || args.permId || null,
              decision: res?.decision || args.decision || null,
              status: res?.task?.status || 'running'
            },
            null,
            2
          )
        }
      ]
    };
  }

  if (name === 'agy_status') {
    const task = args.wait
      ? await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/wait`, {
          method: 'POST',
          body: { timeoutMs: 180000 }
        })
      : await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}`);
    return { content: [{ type: 'text', text: formatCompactTask(task, { source: 'status' }) }] };
  }

  if (name === 'agy_steer') {
    lastStatusStateByTask.delete(args.taskId);
    const task = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/steer`, {
      method: 'POST',
      body: {
        prompt: args.prompt,
        source: 'mcp',
        wait: args.wait !== false,
        timeoutMs: 180000
      }
    });
    return { content: [{ type: 'text', text: formatCompactTask(task, { source: 'steer' }) }] };
  }

  if (name === 'agy_wait') {
    const waitSec = Math.min(180, Math.max(5, Number(args.timeoutSec) || 120));
    const res = await brokerFetch('/tasks/wait', {
      method: 'POST',
      body: {
        taskIds: Array.isArray(args.taskIds) && args.taskIds.length > 0 ? args.taskIds : undefined,
        timeoutMs: waitSec * 1000
      }
    });
    const list = Array.isArray(res?.tasks) ? res.tasks : [];
    if (list.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { wokenBy: res?.wokenBy || 'none', message: 'No running Gemini subagents or pending questions.' },
              null,
              2
            )
          }
        ]
      };
    }
    if (list.length === 1) {
      return { content: [{ type: 'text', text: formatCompactTask(list[0], { source: 'wait' }) }] };
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              wokenBy: res?.wokenBy || 'completed',
              tasks: list.map((t) => ({
                taskId: t.id,
                status: t.status,
                summary: formatCompactTask(t, { source: 'wait' })
              }))
            },
            null,
            2
          )
        }
      ]
    };
  }

  if (name === 'agy_cancel') {
    lastStatusStateByTask.delete(args.taskId);
    const task = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/cancel`, {
      method: 'POST',
      body: {}
    });
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              taskId: task.id || args.taskId,
              status: task.status || 'cancelled'
            },
            null,
            2
          )
        }
      ]
    };
  }

  if (name === 'agy_list') {
    const data = await brokerFetch('/tasks');
    const list = (data.tasks || []).map((t) => {
      const item = {
        taskId: t.id,
        title: t.title,
        cwd: t.cwd,
        status: t.status,
        turn: getTurnNumber(t),
        elapsedSec: getElapsedSec(t)
      };
      if (t.pendingPermission) {
        item.hasPendingPermission = true;
        item.pendingPermissionTitle = String(t.pendingPermission.title || '').slice(0, 80);
      }
      if (t.pendingQuestion) item.hasPendingQuestion = true;
      return item;
    });
    return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
  }

  if (name === 'agy_logs') {
    const endpoint = args.taskId ? `/tasks/${encodeURIComponent(args.taskId)}/logs` : '/logs';
    const data = await brokerFetch(endpoint);
    return { content: [{ type: 'text', text: formatLogs(data.logs, args.limit) }] };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function writeMessage(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

let stdinBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  stdinBuf += chunk;
  let nl;
  while ((nl = stdinBuf.indexOf('\n')) >= 0) {
    const line = stdinBuf.slice(0, nl).trim();
    stdinBuf = stdinBuf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }

    const { id, method, params } = msg;
    if (method === 'notifications/initialized' || id === undefined) continue;

    try {
      if (method === 'initialize') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'agy-for-codex', version: '1.0.9' },
            instructions: MCP_INSTRUCTIONS
          }
        });
      } else if (method === 'ping') {
        writeMessage({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'tools/list') {
        writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      } else if (method === 'tools/call') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: await handleToolCall(params?.name, params?.arguments)
        });
      } else {
        writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` }
        });
      }
    } catch (err) {
      if (method === 'tools/call') {
        writeMessage({
          jsonrpc: '2.0',
          id,
          result: { isError: true, content: [{ type: 'text', text: err.message || String(err) }] }
        });
      } else {
        writeMessage({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: err.message || String(err) }
        });
      }
    }
  }
});

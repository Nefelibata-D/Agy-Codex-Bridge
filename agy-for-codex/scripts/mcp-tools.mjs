import fs from 'node:fs';
import path from 'node:path';

export const MCP_INSTRUCTIONS = [
  'Delegate only on request via agy_for_codex MCP. Mentioning Gemini alone is insufficient. Never bypass via CLI, HTTP, state files or spawn_agent.',
  'Use plan for reviews and auto only on explicit request. Respect user steering and never expand permission scope.',
  'Leave risky approvals to the user. Diagnose failures with agy_logs and report unresolved errors.'
].join(' ');

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const delegate = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const cancel = { ...delegate, idempotentHint: true, openWorldHint: false };
const taskId = { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', description: 'Exact taskId returned by the bridge.' };
const prompt = { type: 'string', pattern: '\\S', description: 'Task, follow-up or reply for Gemini.' };
const wait = { type: 'boolean', default: true, description: 'Wait for completion, permission, question or timeout. Set false for background work.' };
const taskOutput = {
  type: 'object',
  required: ['taskId', 'status', 'event', 'turn', 'elapsedSec'],
  properties: {
    taskId, status: { type: 'string', enum: ['running', 'completed', 'failed', 'cancelled'] },
    event: { type: 'string', enum: ['started', 'progress', 'permission_required', 'question_required', 'completed', 'failed', 'cancelled', 'timeout'] },
    turn: { type: 'integer' }, elapsedSec: { type: 'integer' }, context: { type: 'string' },
    output: { type: 'string' }, error: { type: 'string' },
    pendingPermission: { type: 'object' }, pendingQuestion: { type: 'object' }
  }
};

function tool(name, description, annotations, properties, required = [], outputSchema = taskOutput, constraints = {}) {
  return {
    name, description, annotations,
    inputSchema: { type: 'object', properties, required, additionalProperties: false, ...constraints },
    outputSchema
  };
}

export const TOOLS = [
  tool('agy_run', 'Start requested Gemini work with cwd and name, or continue with taskId. Exclude plugin setup, ordinary reviews and Gemini API questions.', delegate, {
    prompt,
    cwd: { type: 'string', pattern: '\\S', description: 'Absolute project directory. Follow-ups inherit the original directory.' },
    name: { type: 'string', pattern: '\\S', maxLength: 60, description: 'Short session name for a new task, e.g. "索引核查".' },
    taskId,
    mode: { type: 'string', enum: ['default', 'accept-edits', 'auto', 'plan'], description: 'Use plan for reviews. Only request auto with explicit authorization.' },
    wait
  }, ['prompt'], taskOutput, { anyOf: [{ required: ['taskId'] }, { required: ['cwd', 'name'] }] }),
  tool('agy_status', 'Read incremental progress or the latest completed turn. If unchanged, wait instead of polling.', read, {
    taskId, wait: { ...wait, default: false, description: 'Wait for a task event instead of returning immediately.' }
  }, ['taskId']),
  tool('agy_steer', 'Answer pendingQuestion in place while waiting, or interrupt and redirect an active turn.', delegate,
    { taskId, prompt, wait }, ['taskId', 'prompt']),
  tool('agy_permission', 'Resolve the exact reviewed pendingPermission. Leave risky requests pending for user review.', delegate, {
    taskId,
    permId: { type: 'string', pattern: '\\S', description: 'Copy pendingPermission.permId.' },
    decision: { type: 'string', enum: ['allow_once', 'allow_always', 'deny', 'deny_always', 'cancel'] },
    optionId: { type: 'string', pattern: '\\S', description: 'Disambiguate options of the same kind. Must match decision.' },
    wait
  }, ['taskId', 'permId', 'decision']),
  tool('agy_wait', 'Wait for any selected background task to finish, ask a question or request permission.', read, {
    taskIds: { type: 'array', items: taskId, uniqueItems: true, minItems: 1, description: 'Omit to wait on all active tasks.' },
    timeoutSec: { type: 'integer', default: 120, minimum: 5, maximum: 180 }
  }, [], {
    type: 'object', required: ['event', 'wokenBy', 'tasks'],
    properties: { event: { type: 'string' }, wokenBy: { type: 'string' }, tasks: { type: 'array', items: taskOutput } }
  }),
  tool('agy_cancel', 'Stop a running Gemini task and cancel its pending approvals.', cancel, { taskId }, ['taskId']),
  tool('agy_list', 'Find active and recent tasks to recover after disconnects.', read, {}, [], {
    type: 'object', required: ['event', 'tasks'],
    properties: { event: { type: 'string' }, tasks: { type: 'array', items: { type: 'object' } } }
  }),
  tool('agy_logs', 'Diagnose a specific task or omit taskId for broker and environment diagnostics.', read, {
    taskId, limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 }
  }, [], {
    type: 'object', required: ['event', 'logs'],
    properties: { event: { type: 'string' }, logs: { type: 'array', items: { type: 'string' } }, diagnostics: { type: 'object' } }
  })
];

// Enforce the constraints used in this tool catalog even for clients that skip schema validation.
function checkValue(key, value, schema) {
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems || (schema.uniqueItems && new Set(value).size !== value.length)) {
      throw new Error(`${key} must be a non-empty array of unique task IDs`);
    }
    value.forEach((item, i) => checkValue(`${key}[${i}]`, item, schema.items));
    return;
  }
  if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) {
      throw new Error(`${key} must be an integer from ${schema.minimum} to ${schema.maximum}`);
    }
    return;
  }
  if (typeof value !== schema.type) throw new Error(`${key} must be a ${schema.type}`);
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) throw new Error(`Invalid ${key}`);
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${key} must be one of ${schema.enum.join(', ')}`);
  if (schema.maxLength && [...value].length > schema.maxLength) throw new Error(`${key} exceeds ${schema.maxLength} characters`);
}

function validateArguments(name, args) {
  const schema = TOOLS.find((t) => t.name === name)?.inputSchema;
  if (!schema) throw new Error(`Unknown tool: ${name}`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected an arguments object');
  for (const key of schema.required) {
    if (!Object.hasOwn(args, key)) throw new Error(`${key} is required`);
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument for ${name}: ${key}`);
    checkValue(key, value, schema.properties[key]);
  }
  if (schema.anyOf && !schema.anyOf.some((branch) => branch.required.every((key) => Object.hasOwn(args, key)))) {
    throw new Error('New sessions require cwd and name. To continue a session pass its taskId.');
  }
  if (args.cwd !== undefined && (!path.isAbsolute(args.cwd) || !fs.statSync(args.cwd, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error('cwd must be an existing absolute project directory');
  }
  if (args.decision === 'cancel' && args.optionId !== undefined) throw new Error('cancel cannot select an optionId');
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
    hint: 'Use agy_permission with this permId or leave it pending for the user.'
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
    hint: 'Reply via agy_steer with this taskId.'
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

function formatLogs(logs, limit = 30) {
  const visible = new Set(['error', 'sys', 'warn', 'recv', 'perm', 'tool', 'plan', 'child-ask-timeout', 'child-withdraw']);
  return logs.filter((entry) => visible.has(entry.dir)).slice(-limit).map((entry) => {
    const ts = entry.ts ? new Date(entry.ts).toISOString().slice(11, 19) : '--:--:--';
    return `[${ts}] [${entry.dir}] ${String(entry.text ?? '').replace(/\s+/g, ' ').slice(0, 240)}`;
  });
}

function taskEvent(task, source, permission, question) {
  if (permission) return 'permission_required';
  if (question) return 'question_required';
  if (task.status !== 'running') return task.status;
  if (task.timedOut) return 'timeout';
  return source === 'run' ? 'started' : 'progress';
}

function createTaskFormatter() {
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

  return function formatTask(task, source) {
    const turn = getTurnNumber(task);
    const pendingPermission = formatPendingPermission(task);
    const pendingQuestion = formatPendingQuestion(task);
    const unread = extractUnreadChildMessages(task);
    const payload = {
      taskId: task.id, status: task.status, turn, elapsedSec: getElapsedSec(task),
      event: taskEvent(task, source, pendingPermission, pendingQuestion)
    };
    const context = formatContextPct(task);
    if (context) payload.context = context;
    if (unread.length) payload.childMessages = unread;
    if (pendingPermission) payload.pendingPermission = pendingPermission;
    if (pendingQuestion) payload.pendingQuestion = pendingQuestion;
    if (task.interventionCount > 0) payload.interventionCount = task.interventionCount;
    if (task.repliedInPlace) {
      payload.repliedInPlace = true;
      payload.answeredMsgId = task.answeredMsgId;
    }
    if (task.status !== 'running') {
      lastStatusStateByTask.delete(task.id);
      if (task.status === 'completed') {
        if (source === 'status' && deliveredTurnByTask.get(task.id) === turn) {
          payload.alreadyDelivered = true;
        } else {
          payload.output = getLatestTurnOutput(task);
          deliveredTurnByTask.set(task.id, turn);
        }
      }
      if (task.error) payload.error = String(task.error).slice(0, 400);
      return payload;
    }

    const latest = getLatestTurn(task);
    const labels = buildActionLabels(latest?.tools);
    const output = latest?.output || '';
    const plan = summarizePlan(task);
    payload.phase = derivePhase(task);
    payload.toolCalls = labels.length;
    const prev = lastStatusStateByTask.get(task.id);
    const previous = prev?.turn === turn ? prev : null;
    const sig = JSON.stringify([payload.phase, labels, plan, pendingPermission?.permId, pendingQuestion?.msgId,
      pendingQuestion?.waitingForReply, payload.interventionCount, context]);
    if (previous?.sig === sig && previous.output === output && !unread.length && !task.repliedInPlace) {
      payload.unchanged = true;
      return payload;
    }

    const recent = labels.filter((label, i) => label !== previous?.labels[i]).slice(-3);
    if (recent.length) payload.recentActions = recent;
    const delta = (previous && output.startsWith(previous.output) ? output.slice(previous.output.length) : output)
      .replace(/\s+/g, ' ').trim();
    if (delta) payload.outputPreview = delta.length > 180 ? `…${delta.slice(-180)}` : delta;
    if (plan && plan !== previous?.plan) payload.plan = plan;
    lastStatusStateByTask.set(task.id, { turn, sig, output, labels, plan });
    return payload;
  };
}

function result(data) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

export function createToolHandler({ brokerFetch, checkAgy, collectEnvDiagnostics }) {
  const formatTask = createTaskFormatter();
  return async function handleToolCall(name, args = {}) {
    validateArguments(name, args);
    const endpoint = args.taskId && `/tasks/${encodeURIComponent(args.taskId)}`;
    const post = (url, body, requireStrictPermissions = false) =>
      brokerFetch(url, { method: 'POST', body, requireStrictPermissions });
    const waitOptions = { wait: args.wait !== false, timeoutMs: 180000 };

    switch (name) {
      case 'agy_run': {
        checkAgy();
        const task = await post('/tasks', { ...args, source: 'mcp', ...waitOptions }, true);
        return result(formatTask(task, 'run'));
      }
      case 'agy_status': {
        const task = args.wait ? await post(`${endpoint}/wait`, { timeoutMs: 180000 }) : await brokerFetch(endpoint);
        return result(formatTask(task, 'status'));
      }
      case 'agy_steer': {
        const task = await post(`${endpoint}/steer`, { prompt: args.prompt, source: 'mcp', ...waitOptions }, true);
        return result(formatTask(task, 'steer'));
      }
      case 'agy_permission': {
        const { permId, decision, optionId } = args;
        const res = await post(`${endpoint}/permission`, { permId, decision, optionId, resolvedBy: 'codex', ...waitOptions }, true);
        return result({ ...formatTask(res.task, 'permission'), ok: res.ok, permId, decision, optionId: res.optionId });
      }
      case 'agy_wait': {
        const { tasks, wokenBy } = await post('/tasks/wait', {
          taskIds: args.taskIds, timeoutMs: (args.timeoutSec ?? 120) * 1000
        });
        const event = wokenBy === 'timeout' ? 'timeout' : wokenBy === 'none' ? 'idle' : 'tasks_ready';
        return result({ event, wokenBy, tasks: tasks.map((t) => formatTask(t, 'wait')) });
      }
      case 'agy_cancel':
        return result(formatTask(await post(`${endpoint}/cancel`, {}), 'cancel'));
      case 'agy_list': {
        const data = await brokerFetch('/tasks');
        const tasks = data.tasks.map((t) => ({
          taskId: t.id, title: t.title, cwd: t.cwd, status: t.status, turn: getTurnNumber(t),
          elapsedSec: getElapsedSec(t), hasPendingPermission: Boolean(t.pendingPermission),
          hasPendingQuestion: Boolean(t.pendingQuestion),
          ...(t.pendingPermission && { pendingPermissionTitle: String(t.pendingPermission.title || '').slice(0, 80) })
        }));
        return result({ event: 'listed', tasks });
      }
      case 'agy_logs': {
        if (endpoint) {
          const data = await brokerFetch(`${endpoint}/logs`);
          return result({ event: 'logs', taskId: args.taskId, logs: formatLogs(data.logs, args.limit) });
        }
        const diagnostics = await collectEnvDiagnostics();
        const data = { event: 'logs', diagnostics, logs: [] };
        try {
          const response = await brokerFetch('/logs');
          data.logs = formatLogs(response.logs, args.limit);
        } catch (err) {
          data.error = err.message;
        }
        return result(data);
      }
    }
  };
}

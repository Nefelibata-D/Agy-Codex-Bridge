import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgyCliDir, getStateFile, resolveAgyBin } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PARENT_BRIDGE_MCP = path.join(__dirname, 'parent-bridge-mcp.mjs');
const AGY_BIN = resolveAgyBin();
const MAX_RPC_LOGS = 200;
const DEFAULT_STATE_FILE = getStateFile();
const AGY_CLI_DIR = getAgyCliDir();

/**
 * Full-featured Antigravity ACP (Agent Client Protocol) JSON-RPC 2.0 client & session pool.
 * Supports:
 * - Real-time interleaved streaming blocks (thought / tool / text) per turn
 * - Exact token usage (input, output, cachedRead, cachedWrite, thought, total) & context window (used / size)
 * - Dynamic config options (model, thought_level, mode) & available slash commands
 * - Session lifecycle: new (cwd + additionalDirectories), list, load, fork, close, cancel
 */
export class AgyAcpManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.defaultCwd = options.defaultCwd || process.cwd();
    this.autoApprove = options.autoApprove !== false;
    this.brokerPort = Number(options.brokerPort) || null;
    this.stateFile = options.stateFile || DEFAULT_STATE_FILE;
    this.saveTimer = null;
    this.proc = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stdoutBuf = '';

    this.agentInfo = null;
    this.agentCapabilities = null;
    this.availableModels = [];
    this.availableModes = [];
    this.configOptions = [];
    this.availableCommands = [];
    this.currentModelId = null;
    this.currentModeId = 'default';

    /** @type {Map<string, any>} */
    this.tasks = new Map();
    /** @type {Map<string, any>} */
    this.pendingPermissions = new Map();
    /** @type {Map<string, string>} */
    this.sessionToTask = new Map();
    /** @type {Set<string>} */
    this.knownBridgeSessionIds = new Set();
    /** @type {Set<string>} */
    this.deletedSessionIds = new Set();
    /** @type {Array<{ts:number, dir:string, text:string}>} */
    this.globalLogs = [];
    /** @type {Map<string, {taskId:string, resolve:(v:any)=>void, timer:any}>} */
    this.questionWaiters = new Map();
    /** @type {Map<string, Set<(reason:string)=>void>>} */
    this.taskWakeListeners = new Map();
    /** @type {Set<(info:{taskId:string, reason:string})=>void>} */
    this.anyWakeListeners = new Set();

    this.#loadState();
  }

  #loadState() {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      for (const sid of Array.isArray(raw?.knownBridgeSessionIds) ? raw.knownBridgeSessionIds : []) {
        if (typeof sid === 'string') this.knownBridgeSessionIds.add(sid);
      }
      for (const sid of Array.isArray(raw?.deletedSessionIds) ? raw.deletedSessionIds : []) {
        if (typeof sid === 'string') this.deletedSessionIds.add(sid);
      }
      const list = Array.isArray(raw?.tasks) ? raw.tasks : [];
      for (const item of list) {
        if (!item?.id || !item?.sessionId) continue;
        this.knownBridgeSessionIds.add(item.sessionId);
        const restored = {
          ...item,
          status: item.status === 'running' ? 'cancelled' : item.status || 'completed',
          lastSummary: item.status === 'running' ? '服务已重启，可继续追问' : item.lastSummary || '',
          needsLoad: true,
          steering: false,
          runSeq: 0,
          mcpWaiting: 0,
          interventionCount: Number(item.interventionCount) || 0,
          lastIntervention: item.lastIntervention || '',
          parentMessages: Array.isArray(item.parentMessages)
            ? item.parentMessages.map((m) => (m?.status === 'waiting' ? { ...m, status: 'pending' } : m))
            : [],
          donePromise: null
        };
        this.tasks.set(restored.id, restored);
        this.sessionToTask.set(restored.sessionId, restored.id);
      }
    } catch {
      // Ignore corrupt state file
    }
  }

  #scheduleSave(immediate = false) {
    const flush = () => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
        const serialized = [...this.tasks.values()]
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
          .slice(0, 40)
          .map((t) => ({
            ...this.serializeTask(t),
            logs: (t.logs || []).slice(-60)
          }));
        const tmp = `${this.stateFile}.tmp`;
        fs.writeFileSync(
          tmp,
          JSON.stringify(
            {
              updatedAt: Date.now(),
              knownBridgeSessionIds: [...this.knownBridgeSessionIds].slice(-200),
              deletedSessionIds: [...this.deletedSessionIds].slice(-500),
              tasks: serialized
            },
            null,
            2
          ),
          'utf8'
        );
        fs.renameSync(tmp, this.stateFile);
      } catch {
        // Ignore disk errors
      }
    };
    if (immediate) {
      if (this.saveTimer) clearTimeout(this.saveTimer);
      flush();
      return;
    }
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(flush, 250);
  }

  #pushGlobalLog(dir, text) {
    this.globalLogs.push({ ts: Date.now(), dir, text: String(text).slice(0, 800) });
    if (this.globalLogs.length > MAX_RPC_LOGS) {
      this.globalLogs.splice(0, this.globalLogs.length - MAX_RPC_LOGS);
    }
  }

  #pushTaskLog(task, dir, text) {
    if (!task) return;
    task.logs.push({ ts: Date.now(), dir, text: String(text).slice(0, 800) });
    if (task.logs.length > MAX_RPC_LOGS) {
      task.logs.splice(0, task.logs.length - MAX_RPC_LOGS);
    }
  }

  async ensureReady() {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = this.#startProcess();
    try {
      await this.readyPromise;
    } catch (err) {
      this.readyPromise = null;
      throw err;
    }
    return this.readyPromise;
  }

  async #startProcess() {
    const proc = spawn(AGY_BIN, ['acp'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.proc = proc;
    this.stdoutBuf = '';

    proc.stdin?.on('error', () => {});

    proc.on('error', (err) => {
      const hint =
        err?.code === 'ENOENT'
          ? `Antigravity CLI ("${AGY_BIN}") not found. Install standalone agy CLI from https://antigravity.google/download and run "agy" to sign in.`
          : `Failed to start agy acp (${err?.message || err})`;
      this.#pushGlobalLog('error', hint);
      for (const { reject } of this.pending.values()) {
        reject(new Error(hint));
      }
      this.pending.clear();
      this.proc = null;
      this.readyPromise = null;
      for (const task of this.tasks.values()) {
        if (task.status === 'running') {
          task.status = 'failed';
          task.error = hint;
          task.updatedAt = Date.now();
          this.#emitChange(task);
        }
      }
    });

    proc.stdout.on('data', (chunk) => {
      this.stdoutBuf += chunk.toString('utf8');
      let nl;
      while ((nl = this.stdoutBuf.indexOf('\n')) >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          this.#handleMessage(JSON.parse(line));
        } catch {
          this.#pushGlobalLog('stdout', line);
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) {
        this.#pushGlobalLog('stderr', text);
        this.emit('stderr', text);
      }
    });

    proc.on('exit', (code, signal) => {
      const reason = `agy acp exited (code=${code}, signal=${signal})`;
      this.#pushGlobalLog('sys', reason);
      for (const { reject } of this.pending.values()) {
        reject(new Error(reason));
      }
      this.pending.clear();
      this.proc = null;
      this.readyPromise = null;
      for (const task of this.tasks.values()) {
        if (task.status === 'running') {
          task.status = 'failed';
          task.error = reason;
          task.updatedAt = Date.now();
          this.#emitChange(task);
        }
      }
      this.emit('exit', { code, signal });
    });

    const initResult = await this.#request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {}
    });
    this.agentInfo = initResult?.agentInfo || { name: 'Antigravity ACP', version: 'unknown' };
    this.agentCapabilities = initResult?.agentCapabilities || {};
    return initResult;
  }

  #send(payload, task = null) {
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('agy acp process is not running');
    }
    const raw = JSON.stringify(payload);
    this.#pushGlobalLog('send', `${payload.method || 'reply'} ${raw.slice(0, 300)}`);
    if (task) this.#pushTaskLog(task, 'send', `${payload.method || 'reply'} ${raw.slice(0, 300)}`);
    this.proc.stdin.write(raw + '\n');
  }

  #request(method, params, task = null) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method, task });
      try {
        this.#send({ jsonrpc: '2.0', id, method, params }, task);
      } catch (err) {
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  #notify(method, params, task = null) {
    this.#send({ jsonrpc: '2.0', method, params }, task);
  }

  #captureSessionMetadata(result) {
    if (!result || typeof result !== 'object') return;
    if (Array.isArray(result?.models?.availableModels)) {
      this.availableModels = result.models.availableModels;
      this.currentModelId = result.models.currentModelId || this.currentModelId;
    }
    if (Array.isArray(result?.modes?.availableModes)) {
      this.availableModes = result.modes.availableModes;
      this.currentModeId = result.modes.currentModeId || this.currentModeId;
    }
    if (Array.isArray(result?.configOptions)) {
      this.configOptions = result.configOptions;
    }
  }

  #handleMessage(msg) {
    if (msg.id !== undefined && !msg.method) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      const summary = msg.error ? `ERROR ${msg.error.message}` : `OK ${entry.method}`;
      this.#pushGlobalLog('recv', summary);
      if (entry.task) this.#pushTaskLog(entry.task, 'recv', summary);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && msg.method) {
      this.#handleServerRequest(msg);
      return;
    }

    if (msg.method === 'session/update') {
      this.#handleSessionUpdate(msg.params || {});
    }
  }

  #handleServerRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const params = msg.params || {};
      const options = Array.isArray(params.options) ? params.options : [];
      const taskId = this.sessionToTask.get(params.sessionId);
      const task = taskId ? this.tasks.get(taskId) : null;
      const tc = params.toolCall || {};
      const title = tc.title || tc.name || tc.kind || '权限请求';
      const rawObj =
        tc.rawInput && typeof tc.rawInput === 'object'
          ? tc.rawInput
          : typeof tc.rawInput === 'string'
            ? (() => {
                try {
                  return JSON.parse(tc.rawInput);
                } catch {
                  return null;
                }
              })()
            : null;
      const isInternalParentBridgeTool =
        rawObj?.ServerName === 'parent_bridge' &&
        (rawObj?.ToolName === 'notify_parent' || rawObj?.ToolName === 'withdraw_question');
      const shouldAutoApprove = task?.mode === 'auto' || isInternalParentBridgeTool;

      const rawInputStr = tc.rawInput
        ? typeof tc.rawInput === 'string'
          ? tc.rawInput
          : tc.rawInput.CommandLine || tc.rawInput.command || tc.rawInput.Path || tc.rawInput.path || truncateJson(tc.rawInput, 260)
        : '';
      const targetText = String(rawInputStr || title).trim();

      if (shouldAutoApprove) {
        const chosen = options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always') || options[0];
        if (task) {
          const decision = chosen?.name || chosen?.optionId || 'auto';
          if (!isInternalParentBridgeTool) {
            const turn = this.#currentTurn(task);
            turn.permissions.push({ title, decision, ts: Date.now() });
          }
          this.#pushTaskLog(task, 'perm', `${title} -> ${isInternalParentBridgeTool ? 'auto(parent_bridge)' : decision}`);
          task.updatedAt = Date.now();
          this.#emitChange(task);
        }
        this.#send(
          {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' }
            }
          },
          task
        );
        return;
      }

      const permId = `perm-${crypto.randomBytes(4).toString('hex')}`;
      const perm = {
        id: permId,
        taskId: task?.id || null,
        rpcId: msg.id,
        title,
        kind: tc.kind || '',
        target: targetText,
        options: options.map((o) => ({
          optionId: o.optionId,
          kind: o.kind || '',
          name: o.name || o.optionId
        })),
        createdAt: Date.now()
      };
      this.pendingPermissions.set(permId, perm);
      if (task) {
        task.pendingPermission = {
          id: perm.id,
          title: perm.title,
          kind: perm.kind,
          target: perm.target,
          options: perm.options,
          createdAt: perm.createdAt
        };
        task.lastSummary = `等待审核: ${title}`;
        this.#pushTaskLog(task, 'perm', `等待用户审核: ${title}`);
        task.updatedAt = Date.now();
        this.#emitChange(task);
      }
      return;
    }

    this.#send({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: `Method not implemented: ${msg.method}` }
    });
  }

  #currentTurn(task) {
    if (!task.timeline.length) {
      task.timeline.push({
        index: 1,
        prompt: task.prompt,
        thought: '',
        output: '',
        blocks: [],
        tools: [],
        touchedFiles: [],
        permissions: [],
        usage: null,
        parentConversationId: task.parentConversationId || null,
      parentConversationTitle: task.parentConversationTitle || '',
      mcpWaiting: Number(task.mcpWaiting) || 0,
      interventionCount: Number(task.interventionCount) || 0,
      lastIntervention: task.lastIntervention || '',
      startedAt: task.startedAt,
        finishedAt: null
      });
    }
    return task.timeline[task.timeline.length - 1];
  }

  #appendBlock(turn, type, text) {
    const last = turn.blocks[turn.blocks.length - 1];
    if (last && last.type === type) {
      last.text += text;
      last.updatedAt = Date.now();
    } else {
      turn.blocks.push({
        id: `blk-${turn.blocks.length + 1}`,
        type,
        text,
        startedAt: Date.now(),
        updatedAt: Date.now()
      });
    }
  }

  #handleSessionUpdate(params) {
    const sessionId = params.sessionId;
    const taskId = this.sessionToTask.get(sessionId);
    const task = taskId ? this.tasks.get(taskId) : null;
    if (!task) return;

    const u = params.update || params;
    const kind = u.sessionUpdate || u.type || '';
    const turn = this.#currentTurn(task);

    const textChunk =
      typeof u.content === 'string'
        ? u.content
        : u.content?.type === 'text'
          ? u.content.text
          : typeof u.text === 'string'
            ? u.text
            : '';

    if (kind === 'user_message_chunk') {
      if (textChunk && !turn.prompt) turn.prompt += textChunk;
    } else if (kind === 'agent_message_chunk' || kind === 'message_chunk') {
      if (textChunk) {
        turn.output += textChunk;
        this.#appendBlock(turn, 'text', textChunk);
        task.output = task.timeline.map((t) => t.output).filter(Boolean).join('\n\n---\n\n');
        task.lastSummary = tailLine(turn.output);
      }
    } else if (kind === 'agent_thought_chunk' || kind === 'thought_chunk') {
      if (textChunk) {
        turn.thought += textChunk;
        this.#appendBlock(turn, 'thought', textChunk);
        task.thought = turn.thought;
        task.lastSummary = `思考中: ${tailLine(turn.thought)}`;
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolId = u.toolCallId || u.id || `tool-${turn.tools.length + 1}`;
      let entry = turn.tools.find((t) => t.id === toolId);
      const title = u.title || u.name || u.kind || '工具调用';
      const status = u.status || (kind === 'tool_call' ? 'running' : 'completed');
      const rawInput = u.rawInput ? truncateJson(u.rawInput, 500) : '';
      const rawOutput = u.rawOutput
        ? truncateJson(u.rawOutput, 800)
        : Array.isArray(u.content)
          ? u.content
              .map((c) => (typeof c === 'string' ? c : c?.content?.text || c?.text || ''))
              .filter(Boolean)
              .join('\n')
              .slice(0, 800)
          : '';
      const extractedChanges = extractFileChangesFromToolUpdate(u);
      if (entry) {
        entry.status = status;
        if (u.title) entry.title = u.title;
        if (rawInput) entry.input = rawInput;
        if (rawOutput) entry.output = rawOutput;
        if (extractedChanges.length) entry.fileChanges = extractedChanges;
        entry.updatedAt = Date.now();
      } else {
        entry = {
          id: toolId,
          title,
          kind: u.kind || '',
          status,
          input: rawInput,
          output: rawOutput,
          ...(extractedChanges.length ? { fileChanges: extractedChanges } : {}),
          startedAt: Date.now(),
          updatedAt: Date.now()
        };
        turn.tools.push(entry);
        turn.blocks.push({ id: `blk-tool-${toolId}`, type: 'tool', toolId });
      }
      if (extractedChanges.length) {
        turn.touchedFiles = mergeTurnTouchedFiles(turn.tools);
      }
      task.lastSummary = `${entry.title} (${entry.status})`;
      this.#pushTaskLog(task, 'tool', `${entry.title} [${entry.status}]`);
    } else if (kind === 'plan' && Array.isArray(u.entries)) {
      task.plan = u.entries.map((e) => ({
        content: e.content || '',
        status: e.status || 'pending',
        priority: e.priority || ''
      }));
      this.#pushTaskLog(task, 'plan', `${task.plan.length} steps`);
    } else if (kind === 'usage_update') {
      if (typeof u.used === 'number') task.contextUsed = u.used;
      if (typeof u.size === 'number' && u.size > 0) task.contextSize = u.size;
    } else if (kind === 'config_option_update' && Array.isArray(u.configOptions)) {
      this.configOptions = u.configOptions;
      for (const opt of u.configOptions) {
        if (opt.id === 'thought_level' && opt.currentValue) task.thoughtLevel = opt.currentValue;
        if (opt.id === 'mode' && opt.currentValue) task.mode = opt.currentValue;
      }
    } else if (kind === 'available_commands_update' && Array.isArray(u.availableCommands)) {
      this.availableCommands = u.availableCommands;
    } else if (kind === 'current_mode_update' && u.currentModeId) {
      task.mode = u.currentModeId;
    } else if (kind === 'session_info_update' && u.title) {
      task.title = String(u.title).slice(0, 80);
    }

    task.updatedAt = Date.now();
    this.#emitChange(task);
  }

  #emitChange(task) {
    this.#scheduleSave(false);
    this.emit('task', this.serializeTask(task));
  }

  #buildTaskMcpServers(taskId, source) {
    if (!this.brokerPort || !taskId || source !== 'mcp') return [];
    return [
      {
        name: 'parent_bridge',
        command: process.execPath,
        args: [PARENT_BRIDGE_MCP],
        env: [
          { name: 'AGY_BRIDGE_BROKER_PORT', value: String(this.brokerPort) },
          { name: 'AGY_BRIDGE_TASK_ID', value: String(taskId) }
        ]
      }
    ];
  }

  #notifyWaiters(taskId, reason = 'update') {
    const perTask = this.taskWakeListeners.get(taskId);
    if (perTask) {
      for (const fn of [...perTask]) {
        try {
          fn(reason);
        } catch {}
      }
    }
    for (const fn of [...this.anyWakeListeners]) {
      try {
        fn({ taskId, reason });
      } catch {}
    }
  }

  #waitForTaskWake(taskId, ms) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (reason) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const set = this.taskWakeListeners.get(taskId);
        if (set) {
          set.delete(onWake);
          if (set.size === 0) this.taskWakeListeners.delete(taskId);
        }
        resolve(reason);
      };
      const onWake = (reason) => finish(reason);
      let set = this.taskWakeListeners.get(taskId);
      if (!set) {
        set = new Set();
        this.taskWakeListeners.set(taskId, set);
      }
      set.add(onWake);
      const timer = setTimeout(() => finish('timeout'), Math.max(25, ms));
    });
  }

  #clearTaskWaiters(taskId, reason = 'cancelled') {
    const task = this.tasks.get(taskId);
    for (const [msgId, waiter] of [...this.questionWaiters.entries()]) {
      if (waiter.taskId !== taskId) continue;
      clearTimeout(waiter.timer);
      this.questionWaiters.delete(msgId);
      if (task && Array.isArray(task.parentMessages)) {
        const entry = task.parentMessages.find((m) => m.id === msgId);
        if (entry && entry.status === 'waiting') {
          entry.status = reason === 'done' ? 'pending' : 'withdrawn';
          if (entry.status === 'withdrawn') entry.withdrawnAt = Date.now();
        }
      }
      try {
        waiter.resolve({ ok: false, msgId, replied: false, reason });
      } catch {}
    }
  }

  getPendingQuestion(task) {
    const list = Array.isArray(task?.parentMessages) ? task.parentMessages : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i];
      if (m && (m.status === 'waiting' || m.status === 'pending')) return m;
    }
    return null;
  }

  #markPendingQuestionsAnswered(task, replyText) {
    if (!Array.isArray(task?.parentMessages)) return 0;
    let count = 0;
    const now = Date.now();
    for (const m of task.parentMessages) {
      if (m && m.status === 'pending') {
        m.status = 'answered';
        m.reply = replyText;
        m.answeredAt = now;
        count++;
      }
    }
    return count;
  }

  async postChildMessage(taskId, { message, needReply = false, timeoutMs = 90000 } = {}) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    const text = String(message || '').trim();
    if (!text) throw new Error('message is required');

    if (!Array.isArray(task.parentMessages)) task.parentMessages = [];
    const now = Date.now();
    const entry = {
      id: `msg-${crypto.randomBytes(3).toString('hex')}`,
      turn: task.timeline?.length || 1,
      message: text.slice(0, 4000),
      needReply: Boolean(needReply),
      status: needReply ? 'waiting' : 'sent',
      reply: null,
      createdAt: now,
      answeredAt: null,
      withdrawnAt: null
    };
    task.parentMessages.push(entry);
    if (task.parentMessages.length > 50) {
      task.parentMessages.splice(0, task.parentMessages.length - 50);
    }

    this.#pushTaskLog(task, needReply ? 'child-ask' : 'child-msg', text.slice(0, 240));
    if (needReply) {
      task.lastSummary = '等待父代理回复…';
    }
    task.updatedAt = now;
    this.#emitChange(task);

    if (!needReply) {
      return { ok: true, msgId: entry.id, delivered: true };
    }

    const waitMs = Math.min(90000, Math.max(5000, Number(timeoutMs) || 90000));
    const resultPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.questionWaiters.delete(entry.id);
        if (entry.status === 'waiting') {
          entry.status = 'pending';
          task.updatedAt = Date.now();
          if (task.lastSummary === '等待父代理回复…') {
            task.lastSummary = '等待父代理处理挂起提问…';
          }
          this.#pushTaskLog(task, 'child-ask-timeout', `${entry.id} waited ${Math.round(waitMs / 1000)}s`);
          this.#emitChange(task);
        }
        resolve({
          ok: true,
          msgId: entry.id,
          replied: false,
          timedOut: true,
          stillPending: true,
          hint:
            'Parent did not reply within the wait window. The question remains queued and will be surfaced when the parent next checks in. Continue independent work if possible, or call withdraw_question({ msgId }) if you no longer need a reply.'
        });
      }, waitMs);
      this.questionWaiters.set(entry.id, { taskId, resolve, timer });
    });

    this.#notifyWaiters(taskId, 'question');
    return resultPromise;
  }

  withdrawChildQuestion(taskId, msgId) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    const list = Array.isArray(task.parentMessages) ? task.parentMessages : [];
    const entry = list.find((m) => m.id === msgId);
    if (!entry) throw new Error(`Unknown message: ${msgId}`);

    const waiter = this.questionWaiters.get(msgId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.questionWaiters.delete(msgId);
    }

    if (entry.status === 'waiting' || entry.status === 'pending') {
      entry.status = 'withdrawn';
      entry.withdrawnAt = Date.now();
      task.updatedAt = Date.now();
      if (task.lastSummary === '等待父代理回复…' || task.lastSummary === '等待父代理处理挂起提问…') {
        task.lastSummary = '已撤回向父代理的提问，继续执行…';
      }
      this.#pushTaskLog(task, 'child-withdraw', msgId);
      this.#emitChange(task);
    }

    if (waiter) {
      try {
        waiter.resolve({ ok: true, msgId, replied: false, withdrawn: true });
      } catch {}
    }

    return { ok: true, msgId, withdrawn: entry.status === 'withdrawn', status: entry.status };
  }

  serializeTask(task) {
    return {
      id: task.id,
      sessionId: task.sessionId,
      title: task.title,
      prompt: task.prompt,
      cwd: task.cwd,
      additionalDirectories: task.additionalDirectories || [],
      model: task.model,
      mode: task.mode,
      thoughtLevel: task.thoughtLevel,
      source: task.source,
      status: task.status,
      parentConversationId: task.parentConversationId || null,
      parentConversationTitle: task.parentConversationTitle || '',
      mcpWaiting: Number(task.mcpWaiting) || 0,
      interventionCount: Number(task.interventionCount) || 0,
      lastIntervention: task.lastIntervention || '',
      pendingPermission: task.pendingPermission || null,
      pendingQuestion: this.getPendingQuestion(task),
      parentMessages: (task.parentMessages || []).slice(-20),
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
      finishedAt: task.finishedAt,
      output: task.output,
      thought: task.thought,
      lastSummary: task.lastSummary,
      contextUsed: task.contextUsed || 0,
      contextSize: task.contextSize || 1048576,
      usage: task.usage || {
        inputTokens: 0,
        outputTokens: 0,
        cachedReadTokens: 0,
        cachedWriteTokens: 0,
        thoughtTokens: 0,
        totalTokens: 0
      },
      plan: task.plan || [],
      timeline: task.timeline || [],
      logs: (task.logs || []).slice(-80),
      error: task.error || null,
      turns: task.timeline?.length || 1
    };
  }

  listTasks() {
    return [...this.tasks.values()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((t) => this.serializeTask(t));
  }

  getTask(taskId) {
    const t = this.tasks.get(taskId);
    return t ? this.serializeTask(t) : null;
  }

  listProjects() {
    const roots = new Set([this.defaultCwd]);
    for (const t of this.tasks.values()) {
      if (t.cwd) roots.add(t.cwd);
    }
    const extra = process.env.AGY_FOR_CODEX_PROJECTS || '';
    for (const raw of extra.split(path.delimiter)) {
      const p = raw.trim();
      if (p && fs.existsSync(p)) roots.add(path.resolve(p));
    }
    return [...roots].slice(0, 30);
  }

  getSnapshot() {
    return {
      agentInfo: this.agentInfo,
      availableModels: this.availableModels,
      availableModes: this.availableModes,
      configOptions: this.configOptions,
      availableCommands: this.availableCommands,
      currentModelId: this.currentModelId,
      currentModeId: this.currentModeId,
      defaultCwd: this.defaultCwd,
      projects: this.listProjects(),
      tasks: this.listTasks()
    };
  }

  getLogs(taskId) {
    if (taskId) {
      const t = this.tasks.get(taskId);
      return t ? t.logs : [];
    }
    return this.globalLogs;
  }

  async warmupMetadata() {
    await this.ensureReady();
    if (this.availableModels.length > 0) return this.getSnapshot();
    const probe = await this.#request('session/new', { cwd: this.defaultCwd, mcpServers: [] });
    this.#captureSessionMetadata(probe);
    if (probe?.sessionId) {
      await this.#request('session/close', { sessionId: probe.sessionId }).catch(() => {});
    }
    return this.getSnapshot();
  }

  async listRemoteSessions(cwd) {
    await this.ensureReady();
    try {
      const res = await this.#request('session/list', { cwd: cwd || this.defaultCwd });
      const raw = Array.isArray(res?.sessions) ? res.sessions : [];
      return raw
        .filter((s) => s?.sessionId && !this.deletedSessionIds.has(s.sessionId))
        .map((s) => {
          let cleanCwd = String(s.cwd || '');
          try {
            cleanCwd = decodeURIComponent(cleanCwd);
          } catch {}
          cleanCwd = cleanCwd.replace(/^\/([A-Za-z]:)/, '$1');
          const isBridge =
            this.sessionToTask.has(s.sessionId) || this.knownBridgeSessionIds.has(s.sessionId);
          return {
            ...s,
            cwd: cleanCwd,
            origin: isBridge ? 'codex-bridge' : 'other'
          };
        });
    } catch {
      return [];
    }
  }

  async deleteRemoteSession(sessionId) {
    if (!sessionId) throw new Error('Missing sessionId');
    const existingTaskId = this.sessionToTask.get(sessionId);
    if (existingTaskId && this.tasks.has(existingTaskId)) {
      return this.closeTask(existingTaskId);
    }
    try {
      await this.#request('session/close', { sessionId });
    } catch {}
    const purged = this.#purgeCliSessionFiles(sessionId);
    this.deletedSessionIds.add(sessionId);
    this.knownBridgeSessionIds.delete(sessionId);
    this.#scheduleSave(true);
    return { deleted: true, sessionId, purgedCount: purged.length };
  }

  async loadSession({ sessionId, cwd, title }) {
    if (!sessionId) throw new Error('sessionId is required');
    await this.ensureReady();
    const workdir = cwd || this.defaultCwd;

    let taskId = this.sessionToTask.get(sessionId);
    let task = taskId ? this.tasks.get(taskId) : null;
    if (!task) {
      const id = `agy-${crypto.randomBytes(4).toString('hex')}`;
      const now = Date.now();
      task = {
        id,
        sessionId,
        title: (title || `会话 ${sessionId.slice(0, 8)}`).slice(0, 60),
        prompt: '',
        cwd: workdir,
        additionalDirectories: [],
        model: this.currentModelId || 'gemini-4-neon-medium',
        mode: this.currentModeId || 'default',
        thoughtLevel: 'medium',
        source: 'loaded',
        status: 'completed',
        startedAt: now,
        updatedAt: now,
        finishedAt: now,
        output: '',
        thought: '',
        lastSummary: '已加载历史会话',
        contextUsed: 0,
        contextSize: 1048576,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        plan: [],
        timeline: [],
        logs: [],
        error: null,
        needsLoad: false,
        steering: false,
        runSeq: 0,
        mcpWaiting: 0,
        interventionCount: 0,
        lastIntervention: '',
        donePromise: null
      };
      this.tasks.set(id, task);
      this.sessionToTask.set(sessionId, id);
    }

    const res = await this.#request('session/load', { sessionId, cwd: workdir, mcpServers: [] }, task);
    this.#captureSessionMetadata(res);
    task.updatedAt = Date.now();
    this.#emitChange(task);
    return this.serializeTask(task);
  }

  async forkTask(taskId, cwd) {
    const src = this.tasks.get(taskId);
    if (!src) throw new Error(`Unknown task: ${taskId}`);
    await this.ensureReady();
    const res = await this.#request('session/fork', { sessionId: src.sessionId, cwd: cwd || src.cwd });
    this.#captureSessionMetadata(res);

    const id = `agy-${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const forked = {
      ...structuredClone(src),
      id,
      sessionId: res.sessionId,
      title: `${src.title} (分支)`.slice(0, 60),
      cwd: cwd || src.cwd,
      source: 'fork',
      status: 'completed',
      startedAt: now,
      updatedAt: now,
      finishedAt: now,
      donePromise: null
    };
    this.tasks.set(id, forked);
    this.sessionToTask.set(forked.sessionId, id);
    this.#emitChange(forked);
    return this.serializeTask(forked);
  }

  #purgeCliSessionFiles(sessionId) {
    if (!sessionId || !/^[a-zA-Z0-9_-]{8,128}$/.test(sessionId)) return [];
    const removed = [];
    const targets = [
      path.join(AGY_CLI_DIR, 'conversations', `${sessionId}.pb`),
      path.join(AGY_CLI_DIR, 'brain', sessionId),
      path.join(AGY_CLI_DIR, 'annotations', `${sessionId}.pbtxt`),
      path.join(AGY_CLI_DIR, 'annotations', `${sessionId}.pb`)
    ];
    for (const target of targets) {
      try {
        if (fs.existsSync(target)) {
          fs.rmSync(target, { recursive: true, force: true });
          removed.push(target);
        }
      } catch {}
    }
    return removed;
  }

  async closeTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    this.#clearTaskWaiters(taskId, 'closed');
    if (task.status === 'running') await this.cancelTask(taskId);
    try {
      await this.#request('session/close', { sessionId: task.sessionId }, task);
    } catch {}
    const purged = this.#purgeCliSessionFiles(task.sessionId);
    this.deletedSessionIds.add(task.sessionId);
    this.knownBridgeSessionIds.delete(task.sessionId);
    this.sessionToTask.delete(task.sessionId);
    this.tasks.delete(taskId);
    this.#scheduleSave(true);
    this.emit('task', { deleted: true, id: taskId, purged });
    return { closed: true, id: taskId, purgedCount: purged.length };
  }

  async clearAllTasks() {
    const ids = [...this.tasks.keys()];
    let purgedCount = 0;
    for (const id of ids) {
      const res = await this.closeTask(id).catch(() => null);
      if (res?.purgedCount) purgedCount += res.purgedCount;
    }
    return { cleared: ids.length, purgedCount };
  }

  async setTaskConfig(taskId, { model, mode, thoughtLevel }) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    await this.ensureReady();

    if (task.needsLoad) {
      await this.#request(
        'session/load',
        { sessionId: task.sessionId, cwd: task.cwd || this.defaultCwd, mcpServers: this.#buildTaskMcpServers(task.id, task.source) },
        task
      ).catch(() => {});
      task.needsLoad = false;
    }

    if (model) {
      await this.#request('session/set_model', { sessionId: task.sessionId, modelId: model }, task).catch(async () => {
        await this.#request('session/set_config_option', { sessionId: task.sessionId, configId: 'model', value: model }, task);
      });
      task.model = model;
    }
    if (mode) {
      await this.#request('session/set_mode', { sessionId: task.sessionId, modeId: mode }, task).catch(async () => {
        await this.#request('session/set_config_option', { sessionId: task.sessionId, configId: 'mode', value: mode }, task);
      });
      task.mode = mode;
    }
    if (thoughtLevel) {
      await this.#request(
        'session/set_config_option',
        { sessionId: task.sessionId, configId: 'thought_level', value: thoughtLevel },
        task
      );
      task.thoughtLevel = thoughtLevel;
    }

    task.updatedAt = Date.now();
    this.#emitChange(task);
    return this.serializeTask(task);
  }

  async startTask({
    prompt,
    title,
    cwd,
    additionalDirectories,
    model,
    mode,
    thoughtLevel,
    systemPromptAppend,
    embeddedContext,
    taskId,
    sessionId,
    parentConversationId,
    parentConversationTitle,
    source = 'mcp'
  }) {
    if (!prompt || !String(prompt).trim()) throw new Error('prompt is required');
    await this.ensureReady();

    let task = taskId ? this.tasks.get(taskId) : null;
    if (task && task.status === 'running') throw new Error(`Task ${task.id} is already running`);

    const workdir = cwd || task?.cwd || this.defaultCwd;
    const effectiveSource = task?.source || source;
    const pendingTaskId = task ? task.id : `agy-${crypto.randomBytes(4).toString('hex')}`;
    const taskMcpServers = this.#buildTaskMcpServers(pendingTaskId, effectiveSource);
    let activeSessionId = sessionId || task?.sessionId || null;

    if (!activeSessionId) {
      const newParams = { cwd: workdir, mcpServers: taskMcpServers };
      if (Array.isArray(additionalDirectories) && additionalDirectories.length > 0) {
        newParams.additionalDirectories = additionalDirectories;
      }
      const progressDirective =
        'During this task, communicate brief visible progress updates in the user-facing response alongside tool calls. Before the first substantial tool action, write one concise sentence explaining the immediate next action and its purpose. After a meaningful finding, change of direction, or a few execution steps, write one or two concise sentences stating the result and next action. These are intermediate updates, not final answers: continue executing the task after each update. Do not narrate every command. Do not put updates only in private thinking or tool summaries. Use the user language. Never invent progress or expose private reasoning.';
      const parentBridgeDirective =
        taskMcpServers.length > 0
          ? 'Parent collaboration channel: You have MCP tools `notify_parent` and `withdraw_question` to communicate directly with the parent Codex agent. Use `notify_parent({ message })` sparingly for high-value discoveries or blockers (never for routine progress). Use `notify_parent({ message, needReply: true })` only when you genuinely need a decision or clarification from the parent (it waits up to 90s; if it times out, the question stays queued for the parent\'s next check so you may continue independent work, or call `withdraw_question({ msgId })` if you no longer need a reply).'
          : '';
      const appendParts = [progressDirective, parentBridgeDirective, systemPromptAppend ? String(systemPromptAppend) : ''].filter(Boolean);
      newParams._meta = { antigravity: { systemPrompt: { append: appendParts.join('\n\n') } } };
      const created = await this.#request('session/new', newParams);
      activeSessionId = created.sessionId;
      this.#captureSessionMetadata(created);
    } else if (task?.needsLoad) {
      await this.#request('session/load', { sessionId: activeSessionId, cwd: workdir, mcpServers: taskMcpServers }, task).catch(() => {});
      task.needsLoad = false;
    }

    const now = Date.now();
    const resolvedModel =
      model ||
      this.currentModelId ||
      this.availableModels.find((m) => /neon-medium/i.test(m.modelId))?.modelId ||
      this.availableModels[0]?.modelId ||
      'gemini-4-neon-medium';

    if (!task) {
      const id = pendingTaskId;
      task = {
        id,
        sessionId: activeSessionId,
        title: (title || prompt.trim().split('\n')[0]).slice(0, 60),
        prompt: prompt.trim(),
        cwd: workdir,
        additionalDirectories: Array.isArray(additionalDirectories) ? additionalDirectories : [],
        model: resolvedModel,
        mode: mode || this.currentModeId || 'default',
        thoughtLevel: thoughtLevel || 'high',
        parentConversationId: parentConversationId || null,
        parentConversationTitle: parentConversationTitle || '',
        source,
        status: 'running',
        startedAt: now,
        updatedAt: now,
        finishedAt: null,
        output: '',
        thought: '',
        lastSummary: '已派发给 Gemini 子代理...',
        contextUsed: 0,
        contextSize: 1048576,
        usage: { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 0 },
        plan: [],
        timeline: [],
        logs: [],
        error: null,
        needsLoad: false,
        steering: false,
        runSeq: 0,
        mcpWaiting: 0,
        interventionCount: 0,
        lastIntervention: '',
        parentMessages: [],
        donePromise: null
      };
      this.tasks.set(id, task);
    } else {
      this.#markPendingQuestionsAnswered(task, prompt.trim());
      task.status = 'running';
      task.prompt = prompt.trim();
      task.updatedAt = now;
      task.finishedAt = null;
      task.error = null;
      task.lastSummary = '继续对话中...';
    }

    this.sessionToTask.set(activeSessionId, task.id);
    this.knownBridgeSessionIds.add(activeSessionId);
    this.deletedSessionIds.delete(activeSessionId);

    task.timeline.push({
      index: task.timeline.length + 1,
      prompt: prompt.trim(),
      thought: '',
      output: '',
      blocks: [],
      tools: [],
      permissions: [],
      usage: null,
      startedAt: now,
      finishedAt: null
    });
    this.#emitChange(task);

    const effectiveModel = model || (task.model && task.model !== 'default' ? task.model : resolvedModel);
    await this.setTaskConfig(task.id, {
      model: effectiveModel,
      mode: mode || undefined,
      thoughtLevel: thoughtLevel || undefined
    }).catch((err) => {
      this.#pushTaskLog(task, 'warn', `Config update skipped: ${err.message}`);
    });

    const promptBlocks = [];
    if (Array.isArray(embeddedContext)) {
      for (const ctx of embeddedContext) {
        if (ctx?.uri && typeof ctx?.text === 'string') {
          promptBlocks.push({
            type: 'resource',
            resource: { uri: ctx.uri, text: ctx.text, mimeType: ctx.mimeType || 'text/plain' }
          });
        }
      }
    }
    const guardrail =
      task.timeline.length === 1
        ? '[Subagent Policy] You are executing as a delegated Gemini subagent inside Codex Desktop. Complete this task directly yourself: do NOT spawn nested subagents (never call invoke_subagent, define_subagent, or swarm) and do NOT call back to Codex (never call codex-bridge or external_worker_run).\n\n'
        : '';
    promptBlocks.push({ type: 'text', text: guardrail + prompt.trim() });

    const mySeq = (task.runSeq = (task.runSeq || 0) + 1);
    task.donePromise = this.#request(
      'session/prompt',
      { sessionId: activeSessionId, prompt: promptBlocks },
      task
    )
      .then((res) => {
        const turn = this.#currentTurn(task);
        turn.finishedAt = Date.now();
        if (res?.usage) {
          turn.usage = res.usage;
          task.usage = {
            inputTokens: (task.usage.inputTokens || 0) + (res.usage.inputTokens || 0),
            outputTokens: (task.usage.outputTokens || 0) + (res.usage.outputTokens || 0),
            cachedReadTokens: (task.usage.cachedReadTokens || 0) + (res.usage.cachedReadTokens || 0),
            cachedWriteTokens: (task.usage.cachedWriteTokens || 0) + (res.usage.cachedWriteTokens || 0),
            thoughtTokens: (task.usage.thoughtTokens || 0) + (res.usage.thoughtTokens || 0),
            totalTokens: (task.usage.totalTokens || 0) + (res.usage.totalTokens || 0)
          };
          if (res.usage.inputTokens && (!task.contextUsed || res.usage.inputTokens > task.contextUsed)) {
            task.contextUsed = res.usage.inputTokens + (res.usage.outputTokens || 0);
          }
        }
        if (task.runSeq === mySeq && !task.steering && task.status === 'running') {
          this.#clearTaskWaiters(task.id, 'done');
          task.status = res?.stopReason === 'cancelled' ? 'cancelled' : 'completed';
          task.finishedAt = turn.finishedAt;
          task.updatedAt = task.finishedAt;
          if (!task.lastSummary || task.lastSummary === '已派发给 Gemini 子代理...' || task.lastSummary === '插话纠偏中…') {
            task.lastSummary = tailLine(turn.output) || '已完成';
          }
          this.#emitChange(task);
          this.#notifyWaiters(task.id, 'done');
        }
        return this.serializeTask(task);
      })
      .catch((err) => {
        const turn = this.#currentTurn(task);
        turn.finishedAt = Date.now();
        if (task.runSeq === mySeq && !task.steering && task.status === 'running') {
          this.#clearTaskWaiters(task.id, 'failed');
          task.status = 'failed';
          task.error = err.message;
          task.lastSummary = `出错: ${err.message.slice(0, 80)}`;
          task.finishedAt = turn.finishedAt;
          task.updatedAt = task.finishedAt;
          this.#emitChange(task);
          this.#notifyWaiters(task.id, 'done');
        }
        return this.serializeTask(task);
      });

    return this.serializeTask(task);
  }

  async steerTask(taskId, prompt, { source = 'ui' } = {}) {
    if (!prompt || !String(prompt).trim()) throw new Error('prompt is required');
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    const steerText = String(prompt).trim();

    if (task.status !== 'running') {
      this.#markPendingQuestionsAnswered(task, steerText);
      return this.startTask({ taskId, prompt: steerText, source });
    }

    // In-place reply: if Gemini is currently blocked inside notify_parent(needReply: true), answer it directly without cancelling the turn
    const list = Array.isArray(task.parentMessages) ? task.parentMessages : [];
    const waitingEntry = [...list].reverse().find((m) => m?.status === 'waiting' && this.questionWaiters.has(m.id));
    if (waitingEntry) {
      const waiter = this.questionWaiters.get(waitingEntry.id);
      clearTimeout(waiter.timer);
      this.questionWaiters.delete(waitingEntry.id);
      waitingEntry.status = 'answered';
      waitingEntry.reply = steerText;
      waitingEntry.answeredAt = Date.now();
      this.#markPendingQuestionsAnswered(task, steerText);
      if (source === 'ui') {
        task.interventionCount = (task.interventionCount || 0) + 1;
        task.lastIntervention = steerText.slice(0, 200);
      }
      task.lastSummary = '已收到父代理回复，继续执行…';
      task.updatedAt = Date.now();
      this.#pushTaskLog(task, 'parent-reply', `${waitingEntry.id}: ${steerText.slice(0, 200)}`);
      this.#emitChange(task);
      waiter.resolve({ ok: true, msgId: waitingEntry.id, replied: true, reply: steerText });
      return {
        ...this.serializeTask(task),
        repliedInPlace: true,
        answeredMsgId: waitingEntry.id
      };
    }

    this.#markPendingQuestionsAnswered(task, steerText);
    task.steering = true;
    if (source === 'ui') {
      task.interventionCount = (task.interventionCount || 0) + 1;
      task.lastIntervention = steerText.slice(0, 200);
    }
    task.lastSummary = '插话纠偏中…';
    task.updatedAt = Date.now();
    this.#pushTaskLog(task, 'steer', steerText);
    this.#emitChange(task);

    const prevPromise = task.donePromise;
    try {
      this.#notify('session/cancel', { sessionId: task.sessionId }, task);
    } catch {}
    if (prevPromise) {
      await Promise.race([prevPromise.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    }

    const now = Date.now();
    task.status = 'running';
    task.prompt = steerText;
    task.error = null;
    task.finishedAt = null;
    task.updatedAt = now;
    task.timeline.push({
      index: task.timeline.length + 1,
      prompt: steerText,
      thought: '',
      output: '',
      blocks: [],
      tools: [],
      permissions: [],
      usage: null,
      startedAt: now,
      finishedAt: null
    });
    const mySeq = (task.runSeq = (task.runSeq || 0) + 1);
    task.steering = false;
    this.#emitChange(task);

    task.donePromise = this.#request(
      'session/prompt',
      { sessionId: task.sessionId, prompt: [{ type: 'text', text: steerText }] },
      task
    )
      .then((res) => {
        const turn = this.#currentTurn(task);
        turn.finishedAt = Date.now();
        if (res?.usage) {
          turn.usage = res.usage;
          task.usage = {
            inputTokens: (task.usage.inputTokens || 0) + (res.usage.inputTokens || 0),
            outputTokens: (task.usage.outputTokens || 0) + (res.usage.outputTokens || 0),
            cachedReadTokens: (task.usage.cachedReadTokens || 0) + (res.usage.cachedReadTokens || 0),
            cachedWriteTokens: (task.usage.cachedWriteTokens || 0) + (res.usage.cachedWriteTokens || 0),
            thoughtTokens: (task.usage.thoughtTokens || 0) + (res.usage.thoughtTokens || 0),
            totalTokens: (task.usage.totalTokens || 0) + (res.usage.totalTokens || 0)
          };
          if (res.usage.inputTokens && (!task.contextUsed || res.usage.inputTokens > task.contextUsed)) {
            task.contextUsed = res.usage.inputTokens + (res.usage.outputTokens || 0);
          }
        }
        if (task.runSeq === mySeq && !task.steering && task.status === 'running') {
          this.#clearTaskWaiters(task.id, 'done');
          task.status = res?.stopReason === 'cancelled' ? 'cancelled' : 'completed';
          task.finishedAt = turn.finishedAt;
          task.updatedAt = task.finishedAt;
          task.lastSummary = tailLine(turn.output) || '已完成';
          this.#emitChange(task);
          this.#notifyWaiters(task.id, 'done');
        }
        return this.serializeTask(task);
      })
      .catch((err) => {
        const turn = this.#currentTurn(task);
        turn.finishedAt = Date.now();
        if (task.runSeq === mySeq && !task.steering && task.status === 'running') {
          this.#clearTaskWaiters(task.id, 'failed');
          task.status = 'failed';
          task.error = err.message;
          task.lastSummary = `出错: ${err.message.slice(0, 80)}`;
          task.finishedAt = turn.finishedAt;
          task.updatedAt = task.finishedAt;
          this.#emitChange(task);
          this.#notifyWaiters(task.id, 'done');
        }
        return this.serializeTask(task);
      });

    return this.serializeTask(task);
  }

  async waitTask(taskId, timeoutMs = 120000) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if ((task.status !== 'running' && !task.steering) || this.getPendingQuestion(task)) {
      return this.serializeTask(task);
    }

    task.mcpWaiting = (task.mcpWaiting || 0) + 1;
    this.#emitChange(task);
    let seenInterventions = task.interventionCount || 0;
    let deadline = Date.now() + timeoutMs;
    try {
      while ((task.status === 'running' || task.steering) && Date.now() < deadline) {
        if (this.getPendingQuestion(task)) break;
        if ((task.interventionCount || 0) > seenInterventions) {
          seenInterventions = task.interventionCount || 0;
          deadline = Date.now() + timeoutMs;
        }
        if (task.pendingPermission) {
          deadline = Date.now() + timeoutMs;
        }
        const remaining = Math.max(50, deadline - Date.now());
        await this.#waitForTaskWake(taskId, Math.min(remaining, 1500));
      }
      return this.serializeTask(task);
    } finally {
      task.mcpWaiting = Math.max(0, (task.mcpWaiting || 1) - 1);
      this.#emitChange(task);
    }
  }

  async waitAnyTasks(taskIds = null, timeoutMs = 120000) {
    const requested = Array.isArray(taskIds) ? taskIds.map((x) => String(x || '').trim()).filter(Boolean) : [];
    let targets = [];
    if (requested.length > 0) {
      targets = requested.map((id) => this.tasks.get(id)).filter(Boolean);
      if (targets.length === 0) throw new Error(`No matching tasks found: ${requested.join(', ')}`);
    } else {
      targets = [...this.tasks.values()].filter((t) => t.status === 'running' || Boolean(this.getPendingQuestion(t)));
    }
    if (targets.length === 0) {
      return { wokenBy: 'none', tasks: [] };
    }

    const targetIds = new Set(targets.map((t) => t.id));
    const findReady = () =>
      targets.filter((t) => (!t.steering && t.status !== 'running') || Boolean(this.getPendingQuestion(t)));

    let ready = findReady();
    if (ready.length > 0) {
      const hasQuestion = ready.some((t) => Boolean(this.getPendingQuestion(t)));
      return {
        wokenBy: hasQuestion ? 'question' : 'completed',
        tasks: ready.map((t) => this.serializeTask(t))
      };
    }

    const runningTargets = targets.filter((t) => t.status === 'running' || t.steering);
    for (const t of runningTargets) {
      t.mcpWaiting = (t.mcpWaiting || 0) + 1;
      this.#emitChange(t);
    }

    const waitMs = Math.min(180000, Math.max(5000, Number(timeoutMs) || 120000));
    let deadline = Date.now() + waitMs;
    try {
      while (Date.now() < deadline) {
        ready = findReady();
        if (ready.length > 0) {
          const hasQuestion = ready.some((t) => Boolean(this.getPendingQuestion(t)));
          return {
            wokenBy: hasQuestion ? 'question' : 'completed',
            tasks: ready.map((t) => this.serializeTask(t))
          };
        }
        if (runningTargets.some((t) => t.pendingPermission)) {
          deadline = Date.now() + waitMs;
        }
        const remaining = Math.max(50, deadline - Date.now());
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            this.anyWakeListeners.delete(onWake);
            resolve();
          };
          const onWake = ({ taskId }) => {
            if (targetIds.has(taskId)) finish();
          };
          this.anyWakeListeners.add(onWake);
          const timer = setTimeout(finish, Math.min(remaining, 1500));
        });
      }
      return {
        wokenBy: 'timeout',
        tasks: targets.map((t) => this.serializeTask(t))
      };
    } finally {
      for (const t of runningTargets) {
        t.mcpWaiting = Math.max(0, (t.mcpWaiting || 1) - 1);
        this.#emitChange(t);
      }
    }
  }

  resolvePermission(permId, optionId = null) {
    const perm = this.pendingPermissions.get(permId);
    if (!perm) throw new Error(`Unknown or expired permission: ${permId}`);
    this.pendingPermissions.delete(permId);
    const task = perm.taskId ? this.tasks.get(perm.taskId) : null;
    const chosen = optionId ? perm.options.find((o) => o.optionId === optionId) : null;
    if (task) {
      if (task.pendingPermission?.id === permId) task.pendingPermission = null;
      const turn = this.#currentTurn(task);
      const decision = chosen?.name || chosen?.optionId || 'cancelled';
      turn.permissions.push({ title: perm.title, decision, ts: Date.now() });
      this.#pushTaskLog(task, 'perm', `${perm.title} -> ${decision}`);
      task.lastSummary = chosen ? `已审核: ${decision}` : '已跳过审核';
      task.updatedAt = Date.now();
      this.#emitChange(task);
    }
    this.#send(
      {
        jsonrpc: '2.0',
        id: perm.rpcId,
        result: {
          outcome: chosen ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' }
        }
      },
      task
    );
    return { ok: true, permId, optionId: chosen?.optionId || null };
  }

  async cancelTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    this.#clearTaskWaiters(taskId, 'cancelled');
    if (task.pendingPermission) {
      try {
        this.resolvePermission(task.pendingPermission.id, null);
      } catch {}
    }
    if (task.status !== 'running') return this.serializeTask(task);
    try {
      this.#notify('session/cancel', { sessionId: task.sessionId }, task);
    } catch {}
    task.status = 'cancelled';
    task.lastSummary = '已取消';
    task.finishedAt = Date.now();
    task.updatedAt = task.finishedAt;
    this.#emitChange(task);
    this.#notifyWaiters(taskId, 'done');
    return this.serializeTask(task);
  }

  shutdown() {
    this.#scheduleSave(true);
    if (this.proc && !this.proc.killed) this.proc.kill();
  }
}

function tailLine(text) {
  if (!text) return '';
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return (lines[lines.length - 1] || '').slice(0, 90);
}

function truncateJson(val, maxLen) {
  try {
    const s = typeof val === 'string' ? val : JSON.stringify(val);
    return s.length > maxLen ? s.slice(0, maxLen) + '…' : s;
  } catch {
    return '';
  }
}

function normalizeTouchedPath(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, ''));
    } catch {
      s = s.replace(/^file:\/\/\/?/i, '');
    }
  }
  s = s.replace(/^\/([A-Za-z]:[\\/])/, '$1');
  return s.replace(/\\/g, '/');
}

function splitLines(text) {
  if (typeof text !== 'string' || !text.length) return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!trimmed.length) return [];
  return trimmed.split('\n');
}

function diffLineCounts(oldText, newText) {
  const a = splitLines(oldText || '');
  const b = splitLines(newText || '');
  if (!a.length) return { added: b.length, removed: 0 };
  if (!b.length) return { added: 0, removed: a.length };

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (!aMid.length) return { added: bMid.length, removed: 0 };
  if (!bMid.length) return { added: 0, removed: aMid.length };

  if (aMid.length * bMid.length <= 250000) {
    let prev = new Uint32Array(bMid.length + 1);
    let curr = new Uint32Array(bMid.length + 1);
    for (let i = 0; i < aMid.length; i++) {
      for (let j = 0; j < bMid.length; j++) {
        if (aMid[i] === bMid[j]) {
          curr[j + 1] = prev[j] + 1;
        } else {
          curr[j + 1] = prev[j + 1] >= curr[j] ? prev[j + 1] : curr[j];
        }
      }
      const tmp = prev;
      prev = curr;
      curr = tmp;
      curr.fill(0);
    }
    const lcs = prev[bMid.length];
    return { added: bMid.length - lcs, removed: aMid.length - lcs };
  }

  const counts = new Map();
  for (const line of aMid) counts.set(line, (counts.get(line) || 0) + 1);
  let common = 0;
  for (const line of bMid) {
    const c = counts.get(line) || 0;
    if (c > 0) {
      common++;
      counts.set(line, c - 1);
    }
  }
  return { added: bMid.length - common, removed: aMid.length - common };
}

function extractFileChangesFromToolUpdate(u) {
  const results = [];
  const push = (rawPath, added, removed) => {
    const p = normalizeTouchedPath(rawPath);
    if (!p) return;
    results.push({ path: p, added: Number(added) || 0, removed: Number(removed) || 0 });
  };

  if (Array.isArray(u.content)) {
    for (const c of u.content) {
      if (c && typeof c === 'object' && c.type === 'diff' && c.path) {
        const { added, removed } = diffLineCounts(c.oldText || '', c.newText || '');
        push(c.path, added, removed);
      }
    }
    if (results.length) return results;
  }

  let inputObj = null;
  if (u.rawInput && typeof u.rawInput === 'object') {
    inputObj = u.rawInput;
  } else if (typeof u.rawInput === 'string' && u.rawInput.trim().startsWith('{')) {
    try {
      inputObj = JSON.parse(u.rawInput);
    } catch {}
  }

  const kindStr = String(u.kind || '').toLowerCase();
  const titleStr = String(u.title || u.name || '');
  const isWriteKind =
    kindStr === 'edit' ||
    kindStr === 'write' ||
    kindStr === 'delete' ||
    /\b(write_file|edit_file|apply_edits|replace_file_content|multi_replace_file_content|create_file|patch)\b/i.test(titleStr);

  if (inputObj) {
    if (Array.isArray(inputObj.edits)) {
      for (const item of inputObj.edits) {
        if (!item || typeof item !== 'object') continue;
        const p = item.path || item.Path;
        if (!p) continue;
        if (typeof item.create === 'string') {
          push(p, splitLines(item.create).length, 0);
        } else if (Array.isArray(item.hunks)) {
          let added = 0;
          let removed = 0;
          for (const h of item.hunks) {
            const d = diffLineCounts(h?.target || '', h?.replacement || '');
            added += d.added;
            removed += d.removed;
          }
          push(p, added, removed);
        }
      }
      if (results.length) return results;
    }

    const filePath =
      inputObj.Path ||
      inputObj.path ||
      inputObj.file_path ||
      inputObj.filePath ||
      inputObj.TargetFile ||
      inputObj.targetFile ||
      '';

    if (filePath) {
      if (Array.isArray(inputObj.Edits)) {
        let added = 0;
        let removed = 0;
        for (const e of inputObj.Edits) {
          const d = diffLineCounts(e?.Target || e?.target || '', e?.Replacement || e?.replacement || '');
          added += d.added;
          removed += d.removed;
        }
        push(filePath, added, removed);
        return results;
      }
      const oldStr =
        inputObj.Target ??
        inputObj.target ??
        inputObj.TargetContent ??
        inputObj.old_string ??
        inputObj.oldText;
      const newStr =
        inputObj.Replacement ??
        inputObj.replacement ??
        inputObj.ReplacementContent ??
        inputObj.new_string ??
        inputObj.newText;
      if (typeof oldStr === 'string' || typeof newStr === 'string') {
        const d = diffLineCounts(typeof oldStr === 'string' ? oldStr : '', typeof newStr === 'string' ? newStr : '');
        push(filePath, d.added, d.removed);
        return results;
      }
      const contentStr = inputObj.Content ?? inputObj.content ?? inputObj.CodeContent;
      if (typeof contentStr === 'string' && isWriteKind) {
        push(filePath, splitLines(contentStr).length, 0);
        return results;
      }
    }
  }

  if (isWriteKind) {
    if (Array.isArray(u.locations)) {
      for (const loc of u.locations) {
        if (loc?.path) push(loc.path, 0, 0);
      }
    }
    if (!results.length) {
      const m = titleStr.match(/^File\s+(.+)$/i);
      if (m) push(m[1], 0, 0);
    }
  }
  return results;
}

function mergeTurnTouchedFiles(tools) {
  const byKey = new Map();
  for (const t of tools || []) {
    if (!Array.isArray(t?.fileChanges)) continue;
    for (const fc of t.fileChanges) {
      const p = normalizeTouchedPath(fc?.path);
      if (!p) continue;
      const key = process.platform === 'win32' ? p.toLowerCase() : p;
      const prev = byKey.get(key);
      if (prev) {
        prev.added += Number(fc.added) || 0;
        prev.removed += Number(fc.removed) || 0;
      } else {
        byKey.set(key, {
          path: p,
          added: Number(fc.added) || 0,
          removed: Number(fc.removed) || 0
        });
      }
    }
  }
  return Array.from(byKey.values());
}

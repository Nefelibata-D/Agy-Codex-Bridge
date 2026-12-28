import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAgyCliDir, getStateFile, projectDirectory, resolveAgyBin } from './paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PARENT_BRIDGE_MCP = path.join(__dirname, 'parent-bridge-mcp.mjs');
const AGY_BIN = resolveAgyBin();
const MAX_RPC_LOGS = 200;
const DEFAULT_STATE_FILE = getStateFile();
const AGY_CLI_DIR = getAgyCliDir();

const PERMISSION_KINDS = new Map([
  ['allow_once', 'allow_once'],
  ['allow_always', 'allow_always'],
  ['deny', 'reject_once'],
  ['deny_always', 'reject_always']
]);

function uniqueOption(options, id) {
  if (typeof id !== 'string' || !id) return null;
  const matches = options.filter((o) => o.optionId === id);
  return matches.length === 1 ? matches[0] : null;
}

function permissionView({ id, title, kind, target, options, createdAt }) {
  return { id, title, kind, target, options, createdAt };
}

function sessionMode(result) {
  const option = result?.configOptions?.find((o) => o.category === 'mode' || o.id === 'mode');
  return {
    modeConfigId: option?.id,
    mode: option ? option.currentValue : result?.modes?.currentModeId
  };
}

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
    this.defaultCwd = projectDirectory(options.defaultCwd);
    // ACP metadata probes need a cwd even before Codex has supplied a project.
    this.probeCwd = this.defaultCwd || process.cwd();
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
          pendingPermission: null,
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

  #scheduleSave(immediate = false, requireSave = false) {
    const flush = () => {
      this.saveTimer = null;
      try {
        fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
        const serialized = [...this.tasks.values()]
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
          .slice(0, 40)
          .map((t) => ({
            ...this.serializeTask(t),
            requestedMode: t.requestedMode,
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
      } catch (err) {
        if (requireSave) throw err;
        this.emit('stderr', 'Could not save task state: ' + err.message);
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
          this.#clearTaskWaiters(task.id, 'failed');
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
          this.#clearTaskWaiters(task.id, 'failed');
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
    if (Array.isArray(result?.models?.availableModels) && result.models.availableModels.length > 0) {
      this.availableModels = result.models.availableModels;
    }
    if (result?.models?.currentModelId) {
      this.currentModelId = result.models.currentModelId;
    }
    if (Array.isArray(result?.modes?.availableModes) && result.modes.availableModes.length > 0) {
      this.availableModes = result.modes.availableModes;
    }
    if (result?.modes?.currentModeId) {
      this.currentModeId = result.modes.currentModeId;
    }
    if (Array.isArray(result?.configOptions) && result.configOptions.length > 0) {
      this.configOptions = result.configOptions;
    }
  }

  #resolveValidModel(preferred) {
    const models = Array.isArray(this.availableModels) ? this.availableModels : [];
    const pref = preferred && preferred !== 'default' ? String(preferred).trim() : '';
    if (models.length > 0) {
      if (pref && models.some((m) => m.modelId === pref)) return pref;
      if (this.currentModelId && models.some((m) => m.modelId === this.currentModelId)) {
        return this.currentModelId;
      }
      return (
        models.find((m) => /neon-high/i.test(m.modelId))?.modelId ||
        models.find((m) => /neon-medium/i.test(m.modelId))?.modelId ||
        models.find((m) => /^gemini/i.test(m.modelId) && !/orchestrator/i.test(m.modelId))?.modelId ||
        models[0].modelId
      );
    }
    return pref || this.currentModelId || '';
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
      if (!task || task.status !== 'running' || task.steering || task.starting) {
        this.#send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
        return;
      }
      // Require the registered bridge identity. Display titles cannot authorize a call.
      const input = parseJsonSafe(tc.rawInput);
      const isInternalParentBridgeTool = task.source === 'mcp' && this.brokerPort &&
        (input?.ServerName || input?.serverName) === 'parent_bridge' &&
        Boolean(parseParentBridgeToolCall(input));
      const shouldAutoApprove = (this.autoApprove && task.mode === 'auto' && task.requestedMode === 'auto') ||
        isInternalParentBridgeTool;
      const once = options.filter((o) => o.kind === 'allow_once');
      const chosen = shouldAutoApprove && once.length === 1 && uniqueOption(options, once[0].optionId);

      const rawInputStr = tc.rawInput
        ? typeof tc.rawInput === 'string'
          ? tc.rawInput
          : tc.rawInput.CommandLine || tc.rawInput.command || tc.rawInput.Path || tc.rawInput.path || truncateJson(tc.rawInput, 260)
        : '';
      const targetText = String(rawInputStr || title).trim();

      if (chosen) {
        const decision = chosen.name || chosen.optionId;
        this.#send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { outcome: { outcome: 'selected', optionId: chosen.optionId } }
        }, task);
        if (!isInternalParentBridgeTool) {
          this.#currentTurn(task).permissions.push({ title, decision, ts: Date.now() });
        }
        this.#pushTaskLog(task, 'perm', `${title} -> ${isInternalParentBridgeTool ? 'auto(parent_bridge)' : decision}`);
        task.updatedAt = Date.now();
        this.#emitChange(task);
        return;
      }

      const permId = `perm-${crypto.randomUUID()}`;
      const perm = {
        id: permId,
        taskId: task.id,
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
      if (task.pendingPermission) return;
      task.pendingPermission = permissionView(perm);
      task.lastSummary = `等待审核: ${title}`;
      this.#pushTaskLog(task, 'perm', `等待审核: ${title}`);
      task.updatedAt = Date.now();
      this.#emitChange(task);
      this.#notifyWaiters(task.id, 'permission');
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
        const plain = stripMarkdownFirstLine(extractTurnFinalText(turn) || turn.output);
        if (plain) task.lastSummary = plain;
      }
    } else if (kind === 'agent_thought_chunk' || kind === 'thought_chunk') {
      if (textChunk) {
        turn.thought += textChunk;
        this.#appendBlock(turn, 'thought', textChunk);
        task.thought = turn.thought;
        if (!turn.output && (!turn.tools || turn.tools.length === 0)) {
          task.lastSummary = '思考中…';
        }
      }
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      const toolId = u.toolCallId || u.id || `tool-${turn.tools.length + 1}`;
      let entry = turn.tools.find((t) => t.id === toolId);
      const title = u.title || u.name || u.kind || '工具调用';
      const status = u.status || (kind === 'tool_call' ? 'running' : 'completed');
      const rawInput = u.rawInput ? truncateJson(u.rawInput, 500) : '';
      const rawOutputFull = u.rawOutput
        ? typeof u.rawOutput === 'string'
          ? u.rawOutput
          : (() => {
              try {
                return JSON.stringify(u.rawOutput);
              } catch {
                return '';
              }
            })()
        : Array.isArray(u.content)
          ? u.content
              .map((c) => (typeof c === 'string' ? c : c?.content?.text || c?.text || ''))
              .filter(Boolean)
              .join('\n')
          : '';
      const rawOutput = rawOutputFull.length > 800 ? rawOutputFull.slice(0, 800) + '…' : rawOutputFull;
      const parsedPbIn = parseParentBridgeToolCall(u.rawInput, title, task?.source === 'mcp');
      const parsedPbOut = parseParentBridgeOutput(rawOutputFull);
      const extractedChanges = extractFileChangesFromToolUpdate(u);
      if (entry) {
        entry.status = status;
        if (u.title) entry.title = u.title;
        if (rawInput) entry.input = rawInput;
        if (rawOutput) entry.output = rawOutput;
        if (parsedPbIn || entry.parentBridge) {
          entry.parentBridge = {
            ...(entry.parentBridge || {}),
            ...(parsedPbIn || {}),
            ...(parsedPbOut || {})
          };
        }
        if (extractedChanges.length) entry.fileChanges = extractedChanges;
        entry.updatedAt = Date.now();
      } else {
        const parentBridge = parsedPbIn ? { ...parsedPbIn, ...(parsedPbOut || {}) } : null;
        entry = {
          id: toolId,
          title,
          kind: u.kind || '',
          status,
          input: rawInput,
          output: rawOutput,
          ...(parentBridge ? { parentBridge } : {}),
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
      if (entry.parentBridge) {
        const pbSummary = formatParentBridgeSummary(entry.parentBridge, entry.status);
        task.lastSummary = pbSummary;
        this.#pushTaskLog(task, 'tool', `${pbSummary} [${entry.status}]`);
      } else {
        task.lastSummary = `${entry.title} (${entry.status})`;
        this.#pushTaskLog(task, 'tool', `${entry.title} [${entry.status}]`);
      }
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
      const current = sessionMode(u);
      if (current.modeConfigId) Object.assign(task, current);
      for (const opt of u.configOptions) {
        if (opt.id === 'thought_level' && opt.currentValue) task.thoughtLevel = opt.currentValue;
      }
    } else if (kind === 'available_commands_update' && Array.isArray(u.availableCommands)) {
      this.availableCommands = u.availableCommands;
    } else if (kind === 'current_mode_update' && u.currentModeId && !task.modeConfigId) {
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

  #cancelPermissions(task) {
    if (!task?.pendingPermission) return;
    task.pendingPermission = null;
    for (const [id, perm] of this.pendingPermissions) {
      if (perm.taskId !== task.id) continue;
      this.pendingPermissions.delete(id);
      if (this.proc?.stdin.writable) {
        this.#send({ jsonrpc: '2.0', id: perm.rpcId, result: { outcome: { outcome: 'cancelled' } } }, task);
      }
    }
  }

  #clearTaskWaiters(taskId, reason = 'cancelled') {
    const task = this.tasks.get(taskId);
    this.#cancelPermissions(task);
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

  listProjects(defaultCwd = this.defaultCwd) {
    const roots = new Map();
    const seen = new Set();
    const add = (raw) => {
      if (!raw || seen.has(raw)) return;
      seen.add(raw);
      const dir = projectDirectory(raw);
      if (!dir) return;
      const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
      if (!roots.has(key)) roots.set(key, dir);
    };
    add(defaultCwd);
    add(this.defaultCwd);
    for (const raw of (process.env.AGY_FOR_CODEX_PROJECTS || '').split(path.delimiter)) add(raw.trim());
    for (const task of this.tasks.values()) {
      if (roots.size >= 30) break;
      add(task.cwd);
    }
    return [...roots.values()].slice(0, 30);
  }

  getSnapshot(activeCwd) {
    const defaultCwd = projectDirectory(activeCwd || this.defaultCwd);
    return {
      agentInfo: this.agentInfo,
      availableModels: this.availableModels,
      availableModes: this.availableModes,
      configOptions: this.configOptions,
      availableCommands: this.availableCommands,
      currentModelId: this.currentModelId,
      currentModeId: this.currentModeId,
      defaultCwd,
      projects: this.listProjects(defaultCwd),
      tasks: this.listTasks()
    };
  }

  getLogs(taskId) {
    if (taskId) {
      const t = this.tasks.get(taskId);
      if (!t) throw new Error(`Unknown task: ${taskId}`);
      return t.logs;
    }
    return this.globalLogs;
  }

  async warmupMetadata({ maxAttempts = 6 } = {}) {
    await this.ensureReady();
    if (this.availableModels.length > 0) return this.getSnapshot();
    if (this.warmupPromise) {
      await this.warmupPromise;
      return this.getSnapshot();
    }
    this.warmupPromise = (async () => {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (this.availableModels.length > 0) break;
        const probe = await this.#request('session/new', { cwd: this.probeCwd, mcpServers: [] }).catch(() => null);
        this.#captureSessionMetadata(probe);
        if (probe?.sessionId) {
          await this.#request('session/close', { sessionId: probe.sessionId }).catch(() => {});
        }
        if (this.availableModels.length > 0) break;
        const delayMs = Math.min(2000, 400 + attempt * 400);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    })();
    try {
      await this.warmupPromise;
    } finally {
      this.warmupPromise = null;
    }
    return this.getSnapshot();
  }

  async listRemoteSessions(cwd) {
    await this.ensureReady();
    try {
      const res = await this.#request('session/list', { cwd: cwd || this.defaultCwd || undefined });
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
    let taskId = this.sessionToTask.get(sessionId);
    let task = taskId ? this.tasks.get(taskId) : null;
    const workdir = task?.cwd || projectDirectory(cwd || this.defaultCwd);
    if (!workdir) throw new Error('Session requires a project directory');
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
        mode: undefined,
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
    Object.assign(task, sessionMode(res));
    task.needsLoad = false;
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
      ...sessionMode(res),
      pendingPermission: null,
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

  async setTaskConfig(taskId, config) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if (task.starting || task.configuring || task.steering) throw new Error('Task configuration in progress');
    task.configuring = true;
    try {
      return await this.#applyTaskConfig(task, config);
    } finally {
      task.configuring = false;
    }
  }

  async #applyTaskConfig(task, { model, mode, thoughtLevel }) {
    await this.ensureReady();
    if (task.needsLoad) {
      const loaded = await this.#request(
        'session/load',
        { sessionId: task.sessionId, cwd: task.cwd || this.defaultCwd, mcpServers: this.#buildTaskMcpServers(task.id, task.source) },
        task
      );
      Object.assign(task, sessionMode(loaded));
      task.needsLoad = false;
    }

    const errors = [];
    if (model) {
      const validModel = this.#resolveValidModel(model);
      if (validModel) {
        try {
          await this.#request('session/set_model', { sessionId: task.sessionId, modelId: validModel }, task).catch(async () => {
            await this.#request('session/set_config_option', { sessionId: task.sessionId, configId: 'model', value: validModel }, task);
          });
          task.model = validModel;
        } catch (err) {
          errors.push(`model(${validModel}): ${err.message}`);
        }
      }
    }
    if (thoughtLevel) {
      try {
        await this.#request(
          'session/set_config_option',
          { sessionId: task.sessionId, configId: 'thought_level', value: thoughtLevel },
          task
        );
        task.thoughtLevel = thoughtLevel;
      } catch (err) {
        errors.push(`thought_level(${thoughtLevel}): ${err.message}`);
      }
    }
    if (errors.length > 0) {
      this.#pushTaskLog(task, 'warn', `Config update partial: ${errors.join('; ')}`);
    }

    // Apply permissions last. A rejected mode must never be retried via a different API.
    if (mode !== undefined) {
      const { sessionId, modeConfigId: configId } = task;
      try {
        if (typeof mode !== 'string' || !mode.trim()) throw new Error('invalid mode');
        if (configId) {
          const result = await this.#request('session/set_config_option', { sessionId, configId, value: mode }, task);
          const actual = result?.configOptions?.find((o) => o.id === configId)?.currentValue;
          if (actual !== mode) throw new Error(`agent confirmed ${actual ?? 'no mode'}`);
        } else {
          const result = await this.#request('session/set_mode', { sessionId, modeId: mode }, task);
          if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('missing acknowledgement');
        }
        task.mode = mode;
        task.requestedMode = mode;
      } catch (err) {
        throw new Error(`Cannot set permission mode "${mode}": ${err.message}`, { cause: err });
      }
    }

    task.updatedAt = Date.now();
    this.#emitChange(task);
    return this.serializeTask(task);
  }

  async startTask({
    prompt,
    name,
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
    let task = taskId != null ? this.tasks.get(taskId) : null;
    if (taskId != null && !task) throw new Error(`Unknown task: ${taskId}`);
    if (task && sessionId && sessionId !== task.sessionId) throw new Error('Session does not belong to task');
    if (task && cwd != null && path.relative(task.cwd, cwd) !== '') {
      throw new Error('Follow-ups must use the original project directory');
    }
    if (!task && source === 'mcp') {
      if (typeof name !== 'string' || !name.trim()) throw new Error('New sessions require a name');
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error('New sessions require an existing absolute project directory');
      }
    }
    if (!task && source === 'ui' && !projectDirectory(cwd)) {
      throw new Error('Select an existing project directory before starting a task');
    }
    await this.ensureReady();
    if (task && this.tasks.get(taskId) !== task) throw new Error(`Unknown task: ${taskId}`);
    if (task?.configuring || task?.starting || task?.steering) throw new Error('Task configuration in progress');
    if (task && task.status === 'running') throw new Error(`Task ${task.id} is already running`);
    const requestedMode = mode ?? task?.requestedMode ?? task?.mode ?? 'default';

    const workdir = task?.cwd || cwd;
    const effectiveSource = task?.source || source;
    const pendingTaskId = task ? task.id : `agy-${crypto.randomBytes(4).toString('hex')}`;
    const taskMcpServers = this.#buildTaskMcpServers(pendingTaskId, effectiveSource);
    let activeSessionId = sessionId || task?.sessionId || null;
    let initialMode;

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
      if (this.availableModels.length === 0) {
        await this.warmupMetadata({ maxAttempts: 5 }).catch(() => {});
      }
      let created = await this.#request('session/new', newParams);
      this.#captureSessionMetadata(created);
      // Cold-start guard: if agy acp returned a session before its model catalog finished booting,
      // wait briefly for models and recreate a clean session so executor has a valid model.
      if (this.availableModels.length === 0 && !created?.models?.currentModelId) {
        if (created?.sessionId) {
          await this.#request('session/close', { sessionId: created.sessionId }).catch(() => {});
        }
        await this.warmupMetadata({ maxAttempts: 6 }).catch(() => {});
        created = await this.#request('session/new', newParams);
        this.#captureSessionMetadata(created);
      }
      activeSessionId = created.sessionId;
      initialMode = sessionMode(created);
    }

    const now = Date.now();
    const resolvedModel = this.#resolveValidModel(model);

    if (!task) {
      const id = pendingTaskId;
      const customLabel = String(name || title || '').replace(/\s+/g, ' ').trim();
      const derivedLabel = customLabel || stripMarkdownFirstLine(prompt) || prompt.trim().split('\n')[0];
      task = {
        id,
        sessionId: activeSessionId,
        title: derivedLabel.slice(0, 60),
        prompt: prompt.trim(),
        cwd: workdir,
        additionalDirectories: Array.isArray(additionalDirectories) ? additionalDirectories : [],
        model: resolvedModel,
        ...initialMode,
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

    const effectiveModel = this.#resolveValidModel(model || (task.model && task.model !== 'default' ? task.model : resolvedModel));
    return this.#dispatchTurn(task, {
      model: effectiveModel || undefined,
      mode: requestedMode,
      thoughtLevel: thoughtLevel || undefined
    }, embeddedContext);
  }

  async #dispatchTurn(task, config, embeddedContext) {
    const { prompt, sessionId } = task;
    const now = Date.now();
    const mySeq = ++task.runSeq;
    const firstDispatch = task.timeline.every((turn) => turn.dispatched === false);
    task.starting = true;
    task.requestedMode = config.mode;
    task.donePromise = null;
    task.timeline.push({
      index: task.timeline.length + 1,
      prompt: prompt.trim(),
      dispatched: false,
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

    const turn = this.#currentTurn(task);
    try {
      await this.#applyTaskConfig(task, config);
      if (task.mode !== config.mode) throw new Error(`Permission mode changed before dispatch: ${config.mode}`);
    } catch (err) {
      if (task.status !== 'cancelled') {
        this.#clearTaskWaiters(task.id, 'failed');
        task.status = 'failed';
        task.error = task.lastSummary = err.message;
        task.updatedAt = task.finishedAt = turn.finishedAt = Date.now();
        this.#emitChange(task);
        this.#notifyWaiters(task.id, 'failed');
      }
      throw err;
    } finally {
      task.starting = false;
    }
    if (task.status !== 'running' || !this.tasks.has(task.id)) return this.serializeTask(task);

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
      firstDispatch
        ? '[Subagent Policy] You are executing as a delegated Gemini subagent inside Codex Desktop. Complete this task directly yourself: do NOT spawn nested subagents (never call invoke_subagent, define_subagent, or swarm) and do NOT call back to Codex (never call codex-bridge or external_worker_run).\n\n'
        : '';
    promptBlocks.push({ type: 'text', text: guardrail + prompt.trim() });

    turn.dispatched = true;
    task.donePromise = this.#request('session/prompt', { sessionId, prompt: promptBlocks }, task)
      .then((res) => {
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
          const rawFinal = (extractTurnFinalText(turn) || turn.output || '').trim();
          const isExecutorFailure =
            (turn.tools?.length || 0) === 0 && /^⚠️?\s*failed to construct executor:/i.test(rawFinal);
          if (isExecutorFailure) {
            task.status = 'failed';
            task.error = rawFinal;
            task.lastSummary = stripMarkdownFirstLine(rawFinal) || '出错';
          } else {
            task.status = res?.stopReason === 'cancelled' ? 'cancelled' : 'completed';
            task.lastSummary =
              task.status === 'cancelled'
                ? '已取消'
                : stripMarkdownFirstLine(rawFinal) || '已完成';
          }
          task.finishedAt = turn.finishedAt;
          task.updatedAt = task.finishedAt;
          this.#emitChange(task);
          this.#notifyWaiters(task.id, 'done');
        }
        return this.serializeTask(task);
      })
      .catch((err) => {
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
    if (task.starting || task.configuring || task.steering) throw new Error('Task configuration in progress');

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
    this.#cancelPermissions(task);
    if (source === 'ui') {
      task.interventionCount = (task.interventionCount || 0) + 1;
      task.lastIntervention = steerText.slice(0, 200);
    }
    task.lastSummary = '插话纠偏中…';
    task.updatedAt = Date.now();
    this.#pushTaskLog(task, 'steer', steerText);
    this.#emitChange(task);

    const prevPromise = task.donePromise;
    let cancelTimer;
    try {
      this.#notify('session/cancel', { sessionId: task.sessionId }, task);
      if (prevPromise) {
        await Promise.race([
          prevPromise,
          new Promise((_, reject) => {
            cancelTimer = setTimeout(() => reject(new Error('Previous turn has not stopped. Steering prompt was not sent.')), 3000);
          })
        ]);
      }
    } finally {
      clearTimeout(cancelTimer);
      task.steering = false;
    }
    if (task.status !== 'running' || !this.tasks.has(task.id)) return this.serializeTask(task);
    task.prompt = steerText;
    task.updatedAt = Date.now();
    return this.#dispatchTurn(task, { mode: task.requestedMode ?? task.mode });
  }

  async waitTask(taskId, timeoutMs = 120000) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if ((task.status !== 'running' && !task.steering) || this.getPendingQuestion(task) || task.pendingPermission) {
      return this.serializeTask(task);
    }

    task.mcpWaiting = (task.mcpWaiting || 0) + 1;
    this.#emitChange(task);
    let seenInterventions = task.interventionCount || 0;
    let deadline = Date.now() + timeoutMs;
    try {
      while ((task.status === 'running' || task.steering) && Date.now() < deadline) {
        if (this.getPendingQuestion(task) || task.pendingPermission) break;
        if ((task.interventionCount || 0) > seenInterventions) {
          seenInterventions = task.interventionCount || 0;
          deadline = Date.now() + timeoutMs;
        }
        const remaining = Math.max(50, deadline - Date.now());
        await this.#waitForTaskWake(taskId, Math.min(remaining, 1500));
      }
      const result = this.serializeTask(task);
      if (task.status === 'running' && !result.pendingQuestion && !result.pendingPermission) result.timedOut = true;
      return result;
    } finally {
      task.mcpWaiting = Math.max(0, (task.mcpWaiting || 1) - 1);
      this.#emitChange(task);
    }
  }

  async waitAnyTasks(taskIds = null, timeoutMs = 120000) {
    const requested = Array.isArray(taskIds) ? taskIds.map((x) => String(x || '').trim()).filter(Boolean) : [];
    let targets = [];
    if (requested.length > 0) {
      targets = requested.map((id) => {
        const task = this.tasks.get(id);
        if (!task) throw new Error(`Unknown task: ${id}`);
        return task;
      });
    } else {
      targets = [...this.tasks.values()].filter(
        (t) => t.status === 'running' || Boolean(this.getPendingQuestion(t)) || Boolean(t.pendingPermission)
      );
    }
    if (targets.length === 0) {
      return { wokenBy: 'none', tasks: [] };
    }

    const targetIds = new Set(targets.map((t) => t.id));
    const findReady = () =>
      targets.filter(
        (t) =>
          (!t.steering && t.status !== 'running') ||
          Boolean(this.getPendingQuestion(t)) ||
          Boolean(t.pendingPermission)
      );
    const classifyWake = (readyList) =>
      readyList.some((t) => Boolean(t.pendingPermission))
        ? 'permission'
        : readyList.some((t) => Boolean(this.getPendingQuestion(t)))
          ? 'question'
          : 'completed';

    let ready = findReady();
    if (ready.length > 0) {
      return {
        wokenBy: classifyWake(ready),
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
          return {
            wokenBy: classifyWake(ready),
            tasks: ready.map((t) => this.serializeTask(t))
          };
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

  resolvePermission(permId, optionId = null, { resolvedBy = 'ui' } = {}) {
    const perm = this.pendingPermissions.get(permId);
    if (!perm) throw new Error(`Unknown or expired permission: ${permId}`);
    const task = this.tasks.get(perm.taskId);
    if (!task || task.pendingPermission?.id !== permId || task.status !== 'running') {
      throw new Error(`Permission is no longer active: ${permId}`);
    }
    const chosen = optionId === null ? null : uniqueOption(perm.options, optionId);
    if (optionId !== null && !chosen) throw new Error(`Invalid or ambiguous optionId: ${optionId}`);
    this.#send({
      jsonrpc: '2.0',
      id: perm.rpcId,
      result: { outcome: chosen ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
    }, task);
    this.pendingPermissions.delete(permId);
    const actor = resolvedBy === 'codex' ? 'codex' : 'ui';
    const next = [...this.pendingPermissions.values()].find((p) => p.taskId === task.id);
    task.pendingPermission = next ? permissionView(next) : null;
    const turn = this.#currentTurn(task);
    const decision = chosen?.name || chosen?.optionId || 'cancelled';
    turn.permissions.push({ title: perm.title, decision, resolvedBy: actor, ts: Date.now() });
    this.#pushTaskLog(task, 'perm', `${perm.title} -> ${decision} (${actor})`);
    task.lastSummary = next ? `等待审核: ${next.title}` : chosen ? `已审核: ${decision}` : '已跳过审核';
    task.updatedAt = Date.now();
    this.#emitChange(task);
    if (next) this.#notifyWaiters(task.id, 'permission');
    return { ok: true, permId, optionId, decision, resolvedBy: actor };
  }

  resolveTaskPermission(taskId, { permId = null, decision = null, optionId = null, resolvedBy = 'codex' } = {}) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    if (!permId) throw new Error('permId is required. Review pendingPermission before deciding.');
    const activePerm = this.pendingPermissions.get(permId);
    if (!activePerm || activePerm.taskId !== taskId || task.pendingPermission?.id !== permId) {
      throw new Error(`Unknown or expired permission for task ${taskId}: ${permId}`);
    }

    let targetOptionId = null;
    if (decision === 'cancel') {
      if (optionId !== null) throw new Error('cancel cannot select an optionId');
    } else {
      const kind = PERMISSION_KINDS.get(decision);
      if (!kind) throw new Error(`Unsupported permission decision: ${decision}`);
      const matches = activePerm.options.filter((o) =>
        o.kind === kind && (optionId === null || o.optionId === optionId)
      );
      if (matches.length !== 1 || !uniqueOption(activePerm.options, matches[0].optionId)) {
        const available = activePerm.options.map((o) => `${o.kind} (${o.optionId})`).join(', ');
        throw new Error(`No unique match for ${decision}. Permission remains pending. Available: ${available || 'none'}`);
      }
      targetOptionId = matches[0].optionId;
    }

    const resolved = this.resolvePermission(activePerm.id, targetOptionId, { resolvedBy });
    return {
      ...resolved,
      alreadyResolved: false,
      task: this.serializeTask(task)
    };
  }

  async cancelTask(taskId) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Unknown task: ${taskId}`);
    this.#clearTaskWaiters(taskId, 'cancelled');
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

  shutdown({ requireSave = false } = {}) {
    this.#scheduleSave(true, requireSave);
    if (this.proc && !this.proc.killed) this.proc.kill();
  }
}

function extractTurnFinalText(turn) {
  if (!turn) return '';
  const blocks = Array.isArray(turn.blocks) ? turn.blocks : [];
  const trailing = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b?.type === 'thought') continue;
    if (b?.type === 'text' && typeof b.text === 'string') {
      trailing.unshift(b.text);
    } else {
      break;
    }
  }
  const joined = trailing.join('').trim();
  return joined || (typeof turn.output === 'string' ? turn.output.trim() : '');
}

function stripMarkdownFirstLine(text, maxLen = 140) {
  if (!text) return '';
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let picked = '';
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) continue;
    if (/^```/.test(t) || /^[-*_]{3,}$/.test(t)) continue;
    picked = t;
    break;
  }
  if (!picked) return '';
  let s = picked
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:>\s*)+/, '')
    .replace(/^\s*(?:[-*+•]\s+(?:\[[ xX]\]\s+)?|\d+[.)、]\s+)/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*$/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^\w])\*([^*\s][^*]*?)\*(?=[^\w]|$)/g, '$1$2')
    .replace(/(^|[^\w])_([^_\s][^_]*?)_(?=[^\w]|$)/g, '$1$2')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/[*`]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

const PARENT_BRIDGE_SERVER_RE = /^parent[_-]bridge(?:_[a-z0-9-]+)?$/i;
const PARENT_BRIDGE_TOOL_TITLE_RE =
  /^(?:MCP\s+Tool\s+)?(?:mcp_)?(?:parent[_-]bridge(?:_[a-z0-9-]+)?[_./:])?(notify_parent|withdraw_question)$/i;

function parseJsonSafe(val) {
  if (!val) return null;
  if (typeof val === 'object') return val;
  if (typeof val !== 'string') return null;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

function parseParentBridgeToolCall(rawInput, title = '', allowBareTitle = false) {
  const obj = parseJsonSafe(rawInput);
  if (obj && typeof obj === 'object') {
    const serverName = String(obj.ServerName || obj.serverName || '').trim();
    const toolName = String(obj.ToolName || obj.toolName || '').trim();
    if (serverName || toolName) {
      if (
        PARENT_BRIDGE_SERVER_RE.test(serverName) &&
        (toolName === 'notify_parent' || toolName === 'withdraw_question')
      ) {
        const args =
          obj.Arguments && typeof obj.Arguments === 'object'
            ? obj.Arguments
            : obj.arguments && typeof obj.arguments === 'object'
              ? obj.arguments
              : {};
        return {
          action: toolName,
          message: typeof args.message === 'string' ? args.message.slice(0, 4000) : '',
          needReply: args.needReply === true,
          msgId: typeof args.msgId === 'string' ? args.msgId : ''
        };
      }
      return null;
    }
  }
  if (allowBareTitle) {
    const m = String(title || '').trim().match(PARENT_BRIDGE_TOOL_TITLE_RE);
    if (m) {
      const action = m[1].toLowerCase();
      const args = obj && typeof obj === 'object' ? obj : {};
      return {
        action,
        message: typeof args.message === 'string' ? args.message.slice(0, 4000) : '',
        needReply: args.needReply === true,
        msgId: typeof args.msgId === 'string' ? args.msgId : ''
      };
    }
  }
  return null;
}

function parseParentBridgeOutput(rawOutput) {
  const obj = parseJsonSafe(rawOutput);
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  if (typeof obj.msgId === 'string') out.msgId = obj.msgId;
  if (typeof obj.replied === 'boolean') out.replied = obj.replied;
  if (typeof obj.reply === 'string') out.reply = obj.reply.slice(0, 4000);
  if (typeof obj.timedOut === 'boolean') out.timedOut = obj.timedOut;
  if (typeof obj.withdrawn === 'boolean') out.withdrawn = obj.withdrawn;
  if (typeof obj.delivered === 'boolean') out.delivered = obj.delivered;
  return Object.keys(out).length > 0 ? out : null;
}

function formatParentBridgeSummary(pb, status) {
  const running = status === 'running' || status === 'in_progress' || status === 'pending';
  const failed = status === 'failed' || status === 'error';
  if (pb.action === 'withdraw_question') {
    if (running) return '正在撤回向父代理的提问…';
    if (failed) return '撤回向父代理的提问失败';
    return '已撤回向父代理的提问';
  }
  if (running) return pb.needReply ? '已向父代理发送消息，等待回复…' : '正在向父代理发送消息…';
  if (failed) return '向父代理发送消息失败';
  if (pb.replied) return '已收到父代理回复';
  if (pb.withdrawn) return '已撤回向父代理的提问';
  if (pb.timedOut) return '父代理暂未回复，继续执行…';
  return '已向父代理发送消息';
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

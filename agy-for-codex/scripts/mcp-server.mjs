#!/usr/bin/env node
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  'agy_for_codex bridges Codex to local Google Antigravity (Gemini) subagents via official `agy acp` and streams live progress into Codex Desktop.',
  '- Always pass `cwd` (current project root) and a short descriptive `title`.',
  '- Prefer `wait: true` (default) for Q&A, code reviews, and multi-turn debates; use `wait: false` when doing concurrent work or managing multiple subagents manually.',
  '- Reuse `taskId` in `agy_run` for follow-up turns in the same session instead of spawning duplicates.',
  '- Use `agy_steer({ taskId, prompt })` to redirect a running Gemini subagent mid-flight (cancels the current turn and continues in the same session, resetting the wait timeout).',
  '- If a response includes `interventionCount > 0`, the user directly steered Gemini in the UI — respect the user\'s steered direction.',
  '- Choose `mode`: `"plan"` for read-only reviews/analysis, `"default"` or `"accept-edits"` when edits/commands should prompt user approval in the UI, `"auto"` only when explicitly requested.',
  '- Tasks run on a persistent local broker: if an MCP call times out (`status: "running"`) or disconnects, call `agy_list` + `agy_status({ taskId, wait: true })` to recover without restarting.'
].join('\n');

const TOOLS = [
  {
    name: 'agy_run',
    description:
      'Spawn or follow up a Gemini / Antigravity subagent via official `agy acp`. Progress streams into Codex Desktop UI automatically.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Task or follow-up message for the Gemini subagent.' },
        title: { type: 'string', description: 'Short subagent label shown in Codex UI.' },
        cwd: { type: 'string', description: 'Primary project working directory.' },
        additionalDirectories: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional workspace directories accessible to the subagent.'
        },
        model: { type: 'string', description: 'Optional model ID (e.g. gemini-4-neon-medium, gemini-4-carbon-high).' },
        mode: {
          type: 'string',
          enum: ['default', 'accept-edits', 'auto', 'plan'],
          description: 'Antigravity execution permission mode.'
        },
        thoughtLevel: {
          type: 'string',
          enum: ['low', 'medium', 'high', 'xhigh'],
          description: 'Thinking depth level.'
        },
        systemPromptAppend: { type: 'string', description: 'Extra system instructions appended for a new session.' },
        embeddedContext: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              uri: { type: 'string' },
              text: { type: 'string' },
              mimeType: { type: 'string' }
            },
            required: ['uri', 'text']
          },
          description: 'Optional structured file/snippet context blocks.'
        },
        taskId: { type: 'string', description: 'Existing subagent taskId to continue in the same session.' },
        sessionId: { type: 'string', description: 'Existing Antigravity ACP sessionId to resume.' },
        wait: {
          type: 'boolean',
          description: 'Wait until completion (default true). Set false to run in background.'
        },
        timeoutMs: { type: 'number', description: 'Wait timeout in milliseconds (default 180000).' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'agy_status',
    description: 'Inspect a Gemini subagent status, timeline, and output (optionally waiting for completion).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        wait: { type: 'boolean' },
        timeoutMs: { type: 'number' },
        includeTimeline: { type: 'boolean', description: 'Include detailed turns, thoughts, and tool calls.' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'agy_cancel',
    description: 'Cancel a running Gemini subagent.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] }
  },
  {
    name: 'agy_list',
    description: 'List active and recent Gemini subagents.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'agy_fork',
    description: 'Fork an existing Gemini subagent session into a new independent branch.',
    inputSchema: {
      type: 'object',
      properties: { taskId: { type: 'string' }, cwd: { type: 'string' } },
      required: ['taskId']
    }
  },
  {
    name: 'agy_close',
    description: 'Close and release a Gemini subagent session.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] }
  },
  {
    name: 'agy_set_config',
    description: 'Update model, mode, or thinking level for an active Gemini subagent session.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        model: { type: 'string' },
        mode: { type: 'string', enum: ['default', 'accept-edits', 'auto', 'plan'] },
        thoughtLevel: { type: 'string', enum: ['low', 'medium', 'high', 'xhigh'] }
      },
      required: ['taskId']
    }
  },
  {
    name: 'agy_list_sessions',
    description: 'List saved Antigravity sessions for a project directory via ACP session/list.',
    inputSchema: { type: 'object', properties: { cwd: { type: 'string' } } }
  },
  {
    name: 'agy_load_session',
    description: 'Load a saved Antigravity session by sessionId so Codex and the UI can inspect or continue it.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        cwd: { type: 'string' },
        title: { type: 'string' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'agy_steer',
    description:
      'Steer a running Gemini subagent mid-flight (cancels the current turn and immediately continues in the same session with the new instruction).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Running subagent taskId to steer.' },
        prompt: { type: 'string', description: 'New steering/correction instruction.' },
        wait: { type: 'boolean', description: 'Wait for the steered turn to finish (default true).' },
        timeoutMs: { type: 'number', description: 'Max wait time in ms (default 180000).' }
      },
      required: ['taskId', 'prompt']
    }
  },
  {
    name: 'agy_logs',
    description: 'Read ACP JSON-RPC and tool execution logs for a specific subagent or globally.',
    inputSchema: { type: 'object', properties: { taskId: { type: 'string' } } }
  }
];

async function handleToolCall(name, args = {}) {
  if (name === 'agy_run') {
    const task = await brokerFetch('/tasks', {
      method: 'POST',
      body: {
        prompt: args.prompt,
        title: args.title,
        cwd: args.cwd || process.cwd(),
        additionalDirectories: args.additionalDirectories,
        model: args.model,
        mode: args.mode,
        thoughtLevel: args.thoughtLevel,
        systemPromptAppend: args.systemPromptAppend,
        embeddedContext: args.embeddedContext,
        taskId: args.taskId,
        sessionId: args.sessionId,
        source: 'mcp',
        wait: args.wait !== false,
        timeoutMs: args.timeoutMs || 180000
      }
    });
    const interveneTag =
      task.interventionCount > 0 ? ` | interventionCount=${task.interventionCount}` : '';
    const text =
      task.status === 'completed'
        ? `[taskId=${task.id} | sessionId=${task.sessionId} | status=completed${interveneTag}]\n\n${task.output || '(no output)'}`
        : JSON.stringify(
            {
              taskId: task.id,
              sessionId: task.sessionId,
              status: task.status,
              lastSummary: task.lastSummary,
              error: task.error
            },
            null,
            2
          );
    return { content: [{ type: 'text', text }] };
  }

  if (name === 'agy_status') {
    const task = args.wait
      ? await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/wait`, {
          method: 'POST',
          body: { timeoutMs: args.timeoutMs || 120000 }
        })
      : await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}`);
    if (!args.includeTimeline && task.status === 'completed') {
      return {
        content: [
          {
            type: 'text',
            text: `[taskId=${task.id} | status=completed]\n\n${task.output || '(no output)'}`
          }
        ]
      };
    }
    return { content: [{ type: 'text', text: JSON.stringify(task, null, 2) }] };
  }

  if (name === 'agy_cancel') {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/cancel`, { method: 'POST', body: {} }),
            null,
            2
          )
        }
      ]
    };
  }

  if (name === 'agy_list') {
    const data = await brokerFetch('/tasks');
    const list = (data.tasks || []).map((t) => ({
      id: t.id,
      sessionId: t.sessionId,
      title: t.title,
      cwd: t.cwd,
      status: t.status,
      model: t.model,
      mode: t.mode,
      turns: t.turns,
      lastSummary: t.lastSummary
    }));
    return { content: [{ type: 'text', text: JSON.stringify(list, null, 2) }] };
  }

  if (name === 'agy_fork') {
    const forked = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/fork`, {
      method: 'POST',
      body: { cwd: args.cwd }
    });
    return { content: [{ type: 'text', text: JSON.stringify(forked, null, 2) }] };
  }

  if (name === 'agy_close') {
    const res = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}`, { method: 'DELETE' });
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }

  if (name === 'agy_set_config') {
    const res = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/config`, {
      method: 'POST',
      body: { model: args.model, mode: args.mode, thoughtLevel: args.thoughtLevel }
    });
    return { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] };
  }

  if (name === 'agy_list_sessions') {
    const qs = args.cwd ? `?cwd=${encodeURIComponent(args.cwd)}` : '';
    const data = await brokerFetch(`/sessions${qs}`);
    return { content: [{ type: 'text', text: JSON.stringify(data.sessions || [], null, 2) }] };
  }

  if (name === 'agy_load_session') {
    const data = await brokerFetch('/sessions/load', {
      method: 'POST',
      body: { sessionId: args.sessionId, cwd: args.cwd || process.cwd(), title: args.title }
    });
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  }

  if (name === 'agy_steer') {
    const task = await brokerFetch(`/tasks/${encodeURIComponent(args.taskId)}/steer`, {
      method: 'POST',
      body: {
        prompt: args.prompt,
        wait: args.wait !== false,
        timeoutMs: args.timeoutMs || 180000
      }
    });
    const interveneTag =
      task.interventionCount > 0 ? ` | interventionCount=${task.interventionCount}` : '';
    const text =
      task.status === 'completed'
        ? `[taskId=${task.id} | sessionId=${task.sessionId} | status=completed${interveneTag}]\n\n${task.output || '(no output)'}`
        : JSON.stringify(task, null, 2);
    return { content: [{ type: 'text', text }] };
  }
  if (name === 'agy_logs') {
    const endpoint = args.taskId ? `/tasks/${encodeURIComponent(args.taskId)}/logs` : '/logs';
    const data = await brokerFetch(endpoint);
    return { content: [{ type: 'text', text: JSON.stringify(data.logs || [], null, 2) }] };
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
            serverInfo: { name: 'agy-for-codex', version: '1.0.0' },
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

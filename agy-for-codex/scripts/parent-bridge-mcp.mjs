#!/usr/bin/env node
import http from 'node:http';

const BROKER_PORT = Number(process.env.AGY_BRIDGE_BROKER_PORT || process.env.AGY_CODEX_BROKER_PORT || 18929);
const TASK_ID = String(process.env.AGY_BRIDGE_TASK_ID || '').trim();

const TOOLS = [
  {
    name: 'notify_parent',
    description:
      'Send an important finding, blocker, or question to the parent Codex agent. Leave needReply false for one-way notifications. Set needReply true only when you need a decision or clarification from the parent (waits up to 90s for a reply; if it times out, the question remains queued for the parent\'s next check and you can either continue independent work or call withdraw_question to cancel it).',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: 'Concise finding, blocker, or question for the parent Codex agent.'
        },
        needReply: {
          type: 'boolean',
          description: 'Wait up to 90s for the parent agent to reply (default false).'
        },
        waitSec: {
          type: 'number',
          description: 'Optional wait timeout in seconds when needReply is true (default 90, range 5-90).'
        }
      },
      required: ['message']
    }
  },
  {
    name: 'withdraw_question',
    description:
      'Withdraw a previously sent pending question (for example after a 90s wait timeout when you no longer need a parent reply) so the parent agent does not act on an obsolete question.',
    inputSchema: {
      type: 'object',
      properties: {
        msgId: {
          type: 'string',
          description: 'The msgId returned by notify_parent.'
        }
      },
      required: ['msgId']
    }
  }
];

function brokerPost(pathname, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body || {}), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: BROKER_PORT,
        path: pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(payload.length)
        }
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
          if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) {
            resolve(data);
          } else {
            reject(new Error(data?.error || `Broker HTTP ${res.statusCode || 0}`));
          }
        });
      }
    );
    req.on('error', reject);
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Broker request timed out after ${timeoutMs}ms`));
      });
    }
    req.write(payload);
    req.end();
  });
}

async function handleToolCall(name, args = {}) {
  if (!TASK_ID) {
    throw new Error('Missing AGY_BRIDGE_TASK_ID environment variable');
  }

  if (name === 'notify_parent') {
    const message = String(args.message || '').trim();
    if (!message) throw new Error('message is required');
    const needReply = args.needReply === true;
    const waitSec = Math.min(90, Math.max(5, Number(args.waitSec) || 90));
    const waitMs = waitSec * 1000;
    const result = await brokerPost(
      `/tasks/${encodeURIComponent(TASK_ID)}/messages`,
      { message, needReply, timeoutMs: waitMs },
      needReply ? waitMs + 15000 : 15000
    );
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
    };
  }

  if (name === 'withdraw_question') {
    const msgId = String(args.msgId || '').trim();
    if (!msgId) throw new Error('msgId is required');
    const result = await brokerPost(
      `/tasks/${encodeURIComponent(TASK_ID)}/messages/${encodeURIComponent(msgId)}/withdraw`,
      {},
      15000
    );
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

function writeMessage(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function processRequest(msg) {
  const { id, method, params } = msg || {};
  if (!method || id === undefined) return;

  try {
    if (method === 'initialize') {
      writeMessage({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'parent-bridge', version: '1.0.8' }
        }
      });
    } else if (method === 'ping') {
      writeMessage({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'resources/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { resources: [] } });
    } else if (method === 'prompts/list') {
      writeMessage({ jsonrpc: '2.0', id, result: { prompts: [] } });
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

let stdinBuf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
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
    void processRequest(msg);
  }
});
process.stdin.on('end', () => process.exit(0));

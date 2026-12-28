// Preloaded only in the isolated MCP subprocess. No network, real CLI or launcher.
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { brokerIdentity } from '../../scripts/broker-lifecycle.mjs';

const ready = JSON.stringify({ ok: true, ...brokerIdentity, strictPermissions: true, uiBuilt: true, cdpConnected: false });
let health = process.env.TEST_BROKER_HEALTH ?? ready;
let released = false;

childProcess.spawn = (file, args) => {
  process.stderr.write(JSON.stringify({ file, args }) + '\n');
  const child = Object.assign(new EventEmitter(), { unref() {} });
  if (args[0].endsWith('cdp-host.mjs')) {
    if (!released) throw new Error('Broker launched before successful handoff');
    health = ready;
  }
  queueMicrotask(() => child.emit('spawn'));
  return child;
};
childProcess.execFileSync = (file, args) => {
  if (file === process.env.AGY_BIN && args[0] === '--version') return 'test-cli';
  if (file === 'powershell.exe' && args.at(-1).includes("GetFolderPath('Desktop')")) return process.cwd();
  if (file === 'powershell.exe' && args.at(-4).endsWith('install-shortcut.ps1') && args.at(-1) === '-KeepLegacy' && args.at(-3) === '-LauncherDir') {
    fs.writeFileSync('ChatGPT (cdp).lnk', args.at(-2));
    return 'Fixture shortcut created';
  }
  throw new Error(`Unexpected subprocess: ${file}`);
};
syncBuiltinESMExports();

http.request = (options, callback) => {
  const req = new EventEmitter();
  req.setTimeout = () => {};
  req.write = (buf) => { req.body = JSON.parse(buf.toString()); };
  req.end = () => {
    const response = new PassThrough();
    response.statusCode = 200;
    callback(response);
    if (options.path === '/health') {
      response.end(health);
    } else if (options.path === '/broker/handoff') {
      released = req.body.key === 'fixture-only' && req.body.version === brokerIdentity.version &&
        req.body.handoff === brokerIdentity.handoff && options.method === 'POST';
      response.statusCode = released ? 200 : 403;
      response.end(JSON.stringify({ released }));
    } else if (options.path === '/logs') {
      response.end(JSON.stringify({ logs: [] }));
    } else {
      throw new Error(`Unexpected path: ${options.path}`);
    }
  };
  return req;
};

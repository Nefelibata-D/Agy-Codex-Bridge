#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { stopBrokerIfRunning } from "./lib/app-server.mjs";
import {
  checkSetup,
  deleteThread,
  interruptTurn,
  listModels,
  listThreads,
  normalizeEffort,
  normalizeModel,
  respondPendingRequest,
  runReview,
  runTask,
  steerTurn,
  transferTranscript
} from "./lib/codex-client.mjs";
import {
  appendJobLog,
  createJobRecord,
  deleteJobFiles,
  findLatestThreadId,
  formatElapsed,
  isActiveJobStatus,
  listJobs,
  nowIso,
  readJob,
  resolveJob,
  updateJob
} from "./lib/jobs.mjs";
import { terminateProcessTree } from "./lib/process.mjs";
import { loadRegisteredCodexProjects, matchRegisteredCodexProject } from "./lib/codex-projects.mjs";
import { normalizeWindowsDrive, resolveWorkspaceRoot } from "./lib/workspace.mjs";

const SELF_SCRIPT = fileURLToPath(import.meta.url);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function printUsage() {
  process.stdout.write(
    [
      "Usage: node scripts/codex-bridge.mjs <command> [options] [args...]",
      "",
      "Commands:",
      "  doctor / setup                     Check Codex CLI, app-server handshake, auth, plugin & Powertools readiness",
      "  review [--base <ref>] [--background] [--model <m>] [--effort <e>] [--json]",
      "                                     Run native read-only Codex code review",
      "  adversarial-review [--base <ref>] [--background] [--model <m>] [--effort <e>] [--json] [focus...]",
      "                                     Run steerable adversarial read-only review",
      "  task [--write] [--interactive] [--resume] [--thread <id>] [--background] [--model <m>] [--effort <e>] [--json] <prompt...>",
      "                                     Delegate a diagnosis, planning, or coding task to Codex",
      "  watch <jobId> [--timeout <sec>]    Wait until a background job finishes OR enters waiting_input",
      "  respond <jobId> <answer...>        Reply to a waiting_input question/approval from Codex",
      "  steer <jobId> <instruction...>     Inject a live turn/steer instruction into a running job",
      "  status [jobId] [--json]            Show running and recent Codex jobs",
      "  result [jobId] [--json]            Print full output and session resume command for a finished job",
      "  cancel [jobId]                     Interrupt and cancel a running job",
      "  delete [jobId|--all|--completed] [--keep-thread]",
      "                                     Cascade delete job(s), logs, and Codex native thread(s)",
      "  threads [--all] [--limit <n>] [--json]",
      "                                     List native Codex threads for this workspace",
      "  projects [--json]                  List registered Codex project directories on this machine",
      "  models [--json]                    List available Codex models",
      "  transfer --source <transcript.jsonl> [--title <name>] [--json]",
      "                                     Migrate an Antigravity transcript into a native Codex thread",
      "  broker-stop                        Stop the local workspace Codex broker",
      "",
      "Common options:",
      "  --cwd <path>                       Target working directory (defaults to current directory)",
      "  --allow-unregistered               Allow running in a directory not yet registered in Codex",
      "  --direct                           Bypass shared broker and spawn a one-off app-server",
      "  --json                             Emit structured JSON output"
    ].join("\n") + "\n"
  );
}

function parseCliArgs(argv) {
  const valueFlags = new Set(["cwd", "base", "model", "effort", "thread", "job", "timeout", "limit", "source", "title"]);
  const boolFlags = new Set([
    "background",
    "wait",
    "write",
    "interactive",
    "resume",
    "fresh",
    "json",
    "direct",
    "help",
    "all",
    "completed",
    "keep-thread",
    "allow-unregistered"
  ]);
  const options = {};
  const positionals = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token === "-h") {
      options.help = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const key = eq !== -1 ? token.slice(2, eq) : token.slice(2);
      if (valueFlags.has(key)) {
        options[key] = eq !== -1 ? token.slice(eq + 1) : argv[++i];
        continue;
      }
      if (boolFlags.has(key)) {
        options[key] = true;
        continue;
      }
    }
    positionals.push(token);
  }

  return { options, positionals };
}

function emitOutput(data, text, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  } else {
    process.stdout.write(`${text}\n`);
  }
}

function spawnBackgroundWorker(workspaceRoot, jobId) {
  const child = spawn(process.execPath, [SELF_SCRIPT, "_worker", "--cwd", workspaceRoot, "--job", jobId], {
    cwd: workspaceRoot,
    env: process.env,
    detached: true,
    stdio: "ignore",
    windowsHide: true
  });
  child.unref();
  updateJob(workspaceRoot, jobId, { workerPid: child.pid });
  return child.pid;
}

async function handleSetup(cwd, workspaceRoot, options) {
  const report = await checkSetup(cwd, workspaceRoot);
  const home = os.homedir();
  const pluginPath = path.join(home, ".gemini", "config", "plugins", "agy-powertools-mods-codex-appserver", "plugin.json");
  const powertoolsDir = path.join(home, ".gemini", "config", "plugins", "agy-powertools");
  const settingsPath = path.join(home, ".gemini", "antigravity", "plugin_data", "agy-powertools", "settings.json");

  const pluginInstalled = fs.existsSync(pluginPath);
  const powertoolsInstalled = fs.existsSync(powertoolsDir);
  let settings = null;
  let settingsError;
  if (fs.existsSync(settingsPath)) {
    try {
      settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    } catch (err) {
      settingsError = err.message;
    }
  }
  const externalEnabled = settings?.externalSubagents === true;
  const adapterTrusted =
    Array.isArray(settings?.trustedCompanionAdapters) &&
    settings.trustedCompanionAdapters.includes("agy-powertools-mods-codex-appserver");
  const authRequired = Boolean(report.authStatus?.requiresOpenaiAuth && !report.account?.account);

  const nextSteps = [];
  if (!report.codexInstalled) {
    nextSteps.push("Install OpenAI Codex Desktop or `npm i -g @openai/codex`, then run `codex login`.");
  } else if (authRequired) {
    nextSteps.push("Run `codex login` to authenticate your local Codex CLI.");
  }
  if (settingsError) {
    nextSteps.push(`Check the Powertools settings file at ${settingsPath} (${settingsError}).`);
  } else if (!pluginInstalled || !powertoolsInstalled || !externalEnabled || !adapterTrusted) {
    nextSteps.push("Run `codex-for-agy install` to install/repair the companion plugin, Agy Powertools patch, and adapter settings.");
  }

  const fullReport = {
    ...report,
    antigravity: {
      pluginInstalled,
      powertoolsInstalled,
      externalSubagentsEnabled: externalEnabled,
      adapterTrusted,
      settingsPath
    },
    nextSteps
  };

  const lines = [
    `Codex CLI:        ${report.codexInstalled ? `OK (${report.codexVersion})` : `MISSING (${report.codexVersion})`}`,
    `App Server:       ${report.appServerReachable ? "OK (JSON-RPC 2.0 handshake succeeded)" : "FAILED"}`
  ];
  if (report.account?.account?.email || report.account?.account?.type) {
    lines.push(`Account:          ${report.account.account.email || report.account.account.type}`);
  } else if (report.authStatus) {
    lines.push(`Auth:             ${report.authStatus.authMethod || (authRequired ? "LOGIN REQUIRED (run `codex login`)" : "ok")}`);
  }
  if (report.windowsSandbox) {
    lines.push(`Windows Sandbox:  ${JSON.stringify(report.windowsSandbox)}`);
  }
  lines.push(
    `Companion Plugin: ${pluginInstalled ? "OK" : "MISSING"}`,
    `Agy Powertools:   ${powertoolsInstalled ? "OK" : "MISSING"}`,
    `Powertools Flags: externalSubagents=${externalEnabled}, trustedAdapter=${adapterTrusted}`
  );
  if (report.error) {
    lines.push(`Error:            ${report.error}`);
  }
  if (nextSteps.length > 0) {
    lines.push("", "Next steps:");
    for (const step of nextSteps) {
      lines.push(`  - ${step}`);
    }
  }
  emitOutput(fullReport, lines.join("\n"), options.json);
  if (!report.codexInstalled || !report.appServerReachable || authRequired) {
    process.exitCode = 1;
  }
}

async function executeJob(workspaceRoot, job) {
  updateJob(workspaceRoot, job.id, { status: "running", phase: "starting", lastProgress: "Connecting to codex app-server" });
  appendJobLog(job.logFile, "Connecting to codex app-server...");

  const onProgress = (evt) => {
    updateJob(workspaceRoot, job.id, (cur) => ({
      ...cur,
      status: evt.status ?? cur.status,
      phase: evt.phase ?? cur.phase,
      lastProgress: evt.message ?? cur.lastProgress,
      threadId: evt.threadId ?? cur.threadId,
      turnId: evt.turnId ?? cur.turnId,
      pendingRequest: evt.pendingRequest !== undefined ? evt.pendingRequest : cur.pendingRequest
    }));
    if (evt.message) {
      appendJobLog(job.logFile, evt.message);
    }
  };

  try {
    let result;
    if (job.kind === "review" || job.kind === "adversarial-review") {
      result = await runReview({
        cwd: job.cwd,
        workspaceRoot,
        base: job.base,
        focus: job.prompt || null,
        adversarial: job.kind === "adversarial-review",
        model: job.model,
        effort: job.effort,
        direct: job.direct,
        onProgress
      });
    } else {
      result = await runTask({
        cwd: job.cwd,
        workspaceRoot,
        prompt: job.prompt,
        model: job.model,
        effort: job.effort,
        write: job.write,
        interactive: job.interactive,
        resumeThreadId: job.threadId,
        direct: job.direct,
        onProgress
      });
    }

    const failed = result.status === "failed" || Boolean(result.error);
    const cancelled = result.status === "interrupted";
    const finalStatus = cancelled ? "cancelled" : failed ? "failed" : "completed";

    const updated = updateJob(workspaceRoot, job.id, {
      status: finalStatus,
      phase: finalStatus,
      pendingRequest: null,
      threadId: result.threadId ?? job.threadId,
      turnId: result.turnId ?? job.turnId,
      output: result.output,
      touchedFiles: result.touchedFiles ?? [],
      error: result.error ?? null,
      lastProgress: finalStatus === "completed" ? "Completed" : result.error || finalStatus,
      completedAt: nowIso()
    });
    appendJobLog(job.logFile, `Finished with status=${finalStatus}`);
    return updated;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const updated = updateJob(workspaceRoot, job.id, {
      status: "failed",
      phase: "failed",
      pendingRequest: null,
      error: message,
      lastProgress: `Failed: ${message}`,
      completedAt: nowIso()
    });
    appendJobLog(job.logFile, `Error: ${message}`);
    return updated;
  }
}

function formatCompletedJob(job) {
  const lines = [];
  if (job.status !== "completed") {
    lines.push(`[${job.status.toUpperCase()}] Job ${job.id}`);
    if (job.error) {
      lines.push(`Error: ${job.error}`);
    }
  }
  if (job.output) {
    lines.push(job.output);
  }
  const meta = [];
  if (job.threadId) {
    meta.push(`Resume in Codex: codex resume ${job.threadId}`);
  }
  if (job.touchedFiles?.length) {
    meta.push(`Touched files (${job.touchedFiles.length}): ${job.touchedFiles.join(", ")}`);
  }
  meta.push(`Job: ${job.id} | Elapsed: ${formatElapsed(job.createdAt, job.completedAt)} | Log: ${job.logFile}`);
  if (meta.length) {
    lines.push("", "---", ...meta);
  }
  return lines.join("\n");
}

function enforceRegisteredCodexProject(cwd, options) {
  const check = matchRegisteredCodexProject(cwd);
  if (check.matched) {
    return check.alignedCwd;
  }
  if (options["allow-unregistered"]) {
    return cwd;
  }
  const listText = (check.available || [])
    .map((p) => `  - ${p.name}: ${p.path} (${p.source})`)
    .join("\n");
  throw new Error(
    [
      `Blocked: "${cwd}" is not a registered Codex project directory.`,
      "Add this folder in Codex first so project boundaries stay consistent, or pass --allow-unregistered explicitly.",
      listText ? `Registered Codex projects:\n${listText}` : "No registered Codex projects found under ~/.codex."
    ].join("\n")
  );
}

async function handleRunCommand(kind, cwd, workspaceRoot, options, positionals) {
  const alignedCwd = enforceRegisteredCodexProject(cwd, options);
  const alignedRoot = resolveWorkspaceRoot(alignedCwd);
  const prompt = positionals.join(" ").trim();
  if (kind === "task" && !prompt) {
    throw new Error("Missing task prompt. Example: node scripts/codex-bridge.mjs task \"investigate test failure\"");
  }

  const model = normalizeModel(options.model);
  const effort = normalizeEffort(options.effort);

  let resumeThreadId = options.thread || null;
  if (kind === "task" && options.resume && !options.fresh && !resumeThreadId) {
    resumeThreadId = findLatestThreadId(alignedRoot);
    if (!resumeThreadId) {
      throw new Error("No previous Codex task thread found for this workspace to resume.");
    }
  }

  const job = createJobRecord(alignedRoot, {
    kind,
    cwd: alignedCwd,
    prompt,
    model,
    effort,
    write: kind === "task" ? Boolean(options.write) : false,
    interactive: kind === "task" ? Boolean(options.interactive) : false,
    base: options.base || null,
    threadId: resumeThreadId,
    direct: Boolean(options.direct)
  });

  if (options.background) {
    const pid = spawnBackgroundWorker(alignedRoot, job.id);
    const payload = {
      jobId: job.id,
      kind: job.kind,
      status: "queued",
      workerPid: pid,
      logFile: job.logFile
    };
    const text = [
      `Started background Codex ${job.kind} job: ${job.id}`,
      `Log: ${job.logFile}`,
      `Watch event:  node scripts/codex-bridge.mjs watch ${job.id}`,
      `Steer live:   node scripts/codex-bridge.mjs steer ${job.id} "<instruction>"`,
      `Fetch result: node scripts/codex-bridge.mjs result ${job.id}`
    ].join("\n");
    emitOutput(payload, text, options.json);
    return;
  }

  const finished = await executeJob(alignedRoot, job);
  emitOutput(finished, formatCompletedJob(finished), options.json);
  if (finished.status !== "completed") {
    process.exitCode = 1;
  }
}

async function handleWatch(workspaceRoot, options, positionals) {
  const jobRef = positionals[0] || null;
  const initial = resolveJob(workspaceRoot, jobRef);
  if (!initial) {
    throw new Error(jobRef ? `Job not found: ${jobRef}` : "No Codex jobs found.");
  }
  const timeoutSec = Number(options.timeout) || 600;
  const deadline = Date.now() + timeoutSec * 1000;

  while (Date.now() < deadline) {
    const job = readJob(workspaceRoot, initial.id);
    if (!job) {
      throw new Error(`Job ${initial.id} was deleted while watching.`);
    }
    if (job.status === "waiting_input" && job.pendingRequest) {
      const payload = { event: "waiting_input", job };
      const text = [
        `[WAITING_INPUT] Job ${job.id} needs a response from Gemini/User`,
        `Method: ${job.pendingRequest.method}`,
        `Details: ${JSON.stringify(job.pendingRequest.params)}`,
        `Reply via: node scripts/codex-bridge.mjs respond ${job.id} "<answer or allow/deny>"`
      ].join("\n");
      emitOutput(payload, text, options.json);
      return;
    }
    if (!isActiveJobStatus(job.status)) {
      emitOutput({ event: job.status, job }, formatCompletedJob(job), options.json);
      return;
    }
    await sleep(600);
  }

  const latest = readJob(workspaceRoot, initial.id);
  emitOutput(
    { event: "timeout", job: latest },
    `Watch timed out after ${timeoutSec}s. Job ${initial.id} is still ${latest?.status} (${latest?.lastProgress}).`,
    options.json
  );
}

async function handleRespond(cwd, workspaceRoot, options, positionals) {
  const [jobRef, ...rest] = positionals;
  const answer = rest.join(" ").trim();
  if (!jobRef || !answer) {
    throw new Error("Usage: node scripts/codex-bridge.mjs respond <jobId> <answer or allow/deny>");
  }
  const job = resolveJob(workspaceRoot, jobRef);
  if (!job) {
    throw new Error(`Job not found: ${jobRef}`);
  }
  if (!job.pendingRequest) {
    throw new Error(`Job ${job.id} has no pending question/approval (status: ${job.status}).`);
  }

  await respondPendingRequest({
    cwd,
    workspaceRoot,
    pendingRequest: job.pendingRequest,
    answer
  });

  updateJob(workspaceRoot, job.id, {
    status: "running",
    phase: "running",
    pendingRequest: null,
    lastProgress: `Responded: ${answer.slice(0, 72)}`
  });
  appendJobLog(job.logFile, `RESPOND -> ${answer}`);
  emitOutput({ ok: true, jobId: job.id, answer }, `Sent response to job ${job.id}: ${answer}`, options.json);
}

async function handleSteer(cwd, workspaceRoot, options, positionals) {
  const [jobRef, ...rest] = positionals;
  const instruction = rest.join(" ").trim();
  if (!jobRef || !instruction) {
    throw new Error("Usage: node scripts/codex-bridge.mjs steer <jobId> <instruction>");
  }
  const job = resolveJob(workspaceRoot, jobRef);
  if (!job) {
    throw new Error(`Job not found: ${jobRef}`);
  }
  if (!isActiveJobStatus(job.status)) {
    throw new Error(`Job ${job.id} is not active (current status: ${job.status}).`);
  }
  if (!job.threadId || !job.turnId) {
    throw new Error(`Job ${job.id} does not have an active turnId yet. Retry in a second.`);
  }

  const res = await steerTurn({
    cwd,
    workspaceRoot,
    threadId: job.threadId,
    turnId: job.turnId,
    instruction
  });

  updateJob(workspaceRoot, job.id, (cur) => ({
    ...cur,
    steers: [...(cur.steers ?? []), { at: nowIso(), instruction }],
    lastProgress: `Steered: ${instruction.slice(0, 72)}`
  }));
  appendJobLog(job.logFile, `STEER -> ${instruction}`);

  emitOutput(
    { ok: true, jobId: job.id, threadId: job.threadId, turnId: res?.turnId ?? job.turnId, instruction },
    `Steered job ${job.id} (turn ${res?.turnId ?? job.turnId}): ${instruction}`,
    options.json
  );
}

async function handleStatus(workspaceRoot, options, positionals) {
  const jobRef = positionals[0] || null;
  if (jobRef) {
    const job = resolveJob(workspaceRoot, jobRef);
    if (!job) {
      throw new Error(`Job not found: ${jobRef}`);
    }
    const lines = [
      `Job:      ${job.id} (${job.kind}${job.write ? ", write" : ", read-only"})`,
      `Status:   ${job.status} | Phase: ${job.phase} | Elapsed: ${formatElapsed(job.createdAt, job.completedAt)}`,
      `Thread:   ${job.threadId || "-"} | Turn: ${job.turnId || "-"}`,
      `Progress: ${job.lastProgress || "-"}`,
      `Log:      ${job.logFile}`
    ];
    if (job.pendingRequest) {
      lines.push(`Pending:  ${job.pendingRequest.method} (${job.pendingRequest.pendingId})`);
    }
    emitOutput(job, lines.join("\n"), options.json);
    return;
  }

  const jobs = listJobs(workspaceRoot).slice(0, 15);
  if (jobs.length === 0) {
    emitOutput({ jobs: [] }, "No Codex jobs recorded for this workspace.", options.json);
    return;
  }
  const lines = jobs.map(
    (j) =>
      `${j.id}  [${j.status}]  ${j.kind}${j.write ? ":write" : ""}  ${formatElapsed(j.createdAt, j.completedAt)}  ${j.lastProgress || ""}`.trimEnd()
  );
  emitOutput({ jobs }, lines.join("\n"), options.json);
}

async function handleResult(workspaceRoot, options, positionals) {
  const jobRef = positionals[0] || null;
  const job = resolveJob(workspaceRoot, jobRef);
  if (!job) {
    throw new Error(jobRef ? `Job not found: ${jobRef}` : "No Codex jobs found for this workspace.");
  }
  if (isActiveJobStatus(job.status)) {
    emitOutput(
      job,
      `Job ${job.id} is still ${job.status} (${job.lastProgress || job.phase}).`,
      options.json
    );
    return;
  }
  emitOutput(job, formatCompletedJob(job), options.json);
}

async function cancelSingleJob(cwd, workspaceRoot, job) {
  let interruptedViaRpc = false;
  if (job.threadId && job.turnId) {
    try {
      await interruptTurn({ cwd, workspaceRoot, threadId: job.threadId, turnId: job.turnId });
      interruptedViaRpc = true;
    } catch {
      // Fallback to killing worker
    }
  }
  if (!interruptedViaRpc && job.workerPid) {
    terminateProcessTree(job.workerPid);
  }
  return interruptedViaRpc;
}

async function handleCancel(cwd, workspaceRoot, options, positionals) {
  const jobRef = positionals[0] || null;
  const job = resolveJob(workspaceRoot, jobRef, (j) => isActiveJobStatus(j.status));
  if (!job) {
    throw new Error(jobRef ? `Active job not found: ${jobRef}` : "No running Codex job to cancel.");
  }

  const interruptedViaRpc = await cancelSingleJob(cwd, workspaceRoot, job);
  const updated = updateJob(workspaceRoot, job.id, {
    status: "cancelled",
    phase: "cancelled",
    pendingRequest: null,
    lastProgress: interruptedViaRpc ? "Interrupted via turn/interrupt" : "Terminated worker process",
    completedAt: nowIso()
  });
  appendJobLog(job.logFile, `Cancelled (rpc=${interruptedViaRpc})`);
  emitOutput(updated, `Cancelled job ${job.id}.`, options.json);
}

async function handleDelete(cwd, workspaceRoot, options, positionals) {
  const keepThread = Boolean(options["keep-thread"]);
  const jobRef = positionals[0] || null;
  let targets = [];

  if (options.all) {
    targets = listJobs(workspaceRoot);
  } else if (options.completed) {
    targets = listJobs(workspaceRoot).filter((j) => !isActiveJobStatus(j.status));
  } else if (jobRef) {
    const found = resolveJob(workspaceRoot, jobRef);
    if (!found) {
      throw new Error(`Job not found: ${jobRef}`);
    }
    targets = [found];
  } else {
    throw new Error("Specify a <jobId>, --completed, or --all.");
  }

  const deleted = [];
  for (const job of targets) {
    if (isActiveJobStatus(job.status)) {
      await cancelSingleJob(cwd, workspaceRoot, job).catch(() => {});
    }
    let threadDeleted = false;
    let threadDeleteError = null;
    if (!keepThread && job.threadId) {
      try {
        await deleteThread({ cwd, workspaceRoot, threadId: job.threadId });
        threadDeleted = true;
      } catch (err) {
        threadDeleteError = err?.message || String(err);
      }
    }
    deleteJobFiles(workspaceRoot, job.id);
    deleted.push({
      jobId: job.id,
      threadId: job.threadId,
      threadDeleted,
      threadDeleteError
    });
  }

  const text =
    deleted.length === 0
      ? "No matching jobs to delete."
      : deleted
          .map(
            (d) =>
              `Deleted ${d.jobId}` +
              (d.threadId
                ? d.threadDeleted
                  ? ` + Codex thread ${d.threadId}`
                  : keepThread
                    ? ` (kept Codex thread ${d.threadId})`
                    : ` (local deleted; thread delete skipped: ${d.threadDeleteError})`
                : "")
          )
          .join("\n");
  emitOutput({ deleted }, text, options.json);
}

async function handleThreads(cwd, workspaceRoot, options) {
  const limit = Number(options.limit) || 20;
  const res = await listThreads({ cwd, workspaceRoot, limit, allWorkspaces: Boolean(options.all) });
  const threads = res?.data ?? res?.threads ?? [];
  const text =
    threads.length === 0
      ? "No Codex threads found for this workspace."
      : threads
          .map((t) => `${t.id}  ${t.name || t.preview || "(untitled)"}  [${t.cwd || "-"}]`)
          .join("\n");
  emitOutput({ threads }, text, options.json);
}

async function handleModels(cwd, workspaceRoot, options) {
  const res = await listModels({ cwd, workspaceRoot });
  const models = res?.data ?? res?.models ?? [];
  const text =
    models.length === 0
      ? "No models returned."
      : models.map((m) => `${m.id || m.model}${m.isDefault ? " (default)" : ""}`).join("\n");
  emitOutput({ models }, text, options.json);
}

async function handleProjects(options) {
  const projects = loadRegisteredCodexProjects();
  const text =
    projects.length === 0
      ? "No registered Codex projects found under ~/.codex."
      : projects.map((p) => `${p.name} -> ${p.path} [${p.source}]`).join("\n");
  emitOutput({ projects }, text, options.json);
}

async function handleTransfer(cwd, workspaceRoot, options) {
  const alignedCwd = enforceRegisteredCodexProject(cwd, options);
  const alignedRoot = resolveWorkspaceRoot(alignedCwd);
  if (!options.source) {
    throw new Error("Missing --source <path-to-antigravity-transcript.jsonl>.");
  }
  const res = await transferTranscript({
    cwd: alignedCwd,
    workspaceRoot: alignedRoot,
    transcriptPath: options.source,
    title: options.title || null
  });
  const text = [
    `Transferred ${res.injectedCount} message items into new Codex thread: ${res.threadId}`,
    `Resume in Codex: ${res.resumeCommand}`
  ].join("\n");
  emitOutput(res, text, options.json);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h" || command === "help") {
    printUsage();
    return;
  }

  const { options, positionals } = parseCliArgs(rest);
  if (options.help) {
    printUsage();
    return;
  }

  const cwd = options.cwd ? normalizeWindowsDrive(options.cwd) : normalizeWindowsDrive(process.cwd());
  const workspaceRoot = resolveWorkspaceRoot(cwd);

  switch (command) {
    case "setup":
    case "doctor":
      await handleSetup(cwd, workspaceRoot, options);
      break;
    case "review":
      await handleRunCommand("review", cwd, workspaceRoot, options, positionals);
      break;
    case "adversarial-review":
      await handleRunCommand("adversarial-review", cwd, workspaceRoot, options, positionals);
      break;
    case "task":
      await handleRunCommand("task", cwd, workspaceRoot, options, positionals);
      break;
    case "watch":
      await handleWatch(workspaceRoot, options, positionals);
      break;
    case "respond":
      await handleRespond(cwd, workspaceRoot, options, positionals);
      break;
    case "steer":
      await handleSteer(cwd, workspaceRoot, options, positionals);
      break;
    case "status":
      await handleStatus(workspaceRoot, options, positionals);
      break;
    case "result":
      await handleResult(workspaceRoot, options, positionals);
      break;
    case "cancel":
      await handleCancel(cwd, workspaceRoot, options, positionals);
      break;
    case "delete":
      await handleDelete(cwd, workspaceRoot, options, positionals);
      break;
    case "threads":
      await handleThreads(cwd, workspaceRoot, options);
      break;
    case "projects":
      await handleProjects(options);
      break;
    case "models":
      await handleModels(cwd, workspaceRoot, options);
      break;
    case "transfer":
      await handleTransfer(cwd, workspaceRoot, options);
      break;
    case "broker-stop": {
      const stopped = await stopBrokerIfRunning(workspaceRoot);
      emitOutput({ stopped }, stopped ? "Stopped Codex broker." : "No running broker found.", options.json);
      break;
    }
    case "_worker": {
      const job = readJob(workspaceRoot, options.job);
      if (!job) {
        process.exit(1);
      }
      await executeJob(workspaceRoot, job);
      break;
    }
    default:
      throw new Error(`Unknown command: ${command}. Run with --help to see usage.`);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isProcessAlive } from "./process.mjs";
import { getJobsDir, readJsonFile, writeJsonAtomic } from "./workspace.mjs";

export function nowIso() {
  return new Date().toISOString();
}

export function generateJobId(prefix = "job") {
  const short = crypto.randomBytes(4).toString("hex");
  return `${prefix}-${short}`;
}

export function getJobFilePath(workspaceRoot, jobId) {
  return path.join(getJobsDir(workspaceRoot), `${jobId}.json`);
}

export function getJobLogPath(workspaceRoot, jobId) {
  return path.join(getJobsDir(workspaceRoot), `${jobId}.log`);
}

export function createJobRecord(workspaceRoot, fields) {
  const id = fields.id ?? generateJobId(fields.kind === "review" ? "rev" : "task");
  const logFile = getJobLogPath(workspaceRoot, id);
  const record = {
    id,
    kind: fields.kind ?? "task",
    status: fields.status ?? "queued",
    cwd: fields.cwd ?? workspaceRoot,
    workspaceRoot,
    prompt: fields.prompt ?? "",
    model: fields.model ?? null,
    effort: fields.effort ?? null,
    write: Boolean(fields.write),
    interactive: Boolean(fields.interactive),
    base: fields.base ?? null,
    threadId: fields.threadId ?? null,
    turnId: fields.turnId ?? null,
    workerPid: fields.workerPid ?? null,
    phase: fields.phase ?? "queued",
    lastProgress: fields.lastProgress ?? "Queued",
    pendingRequest: null,
    steers: [],
    steps: [],
    touchedFiles: [],
    usage: null,
    output: null,
    error: null,
    logFile,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    completedAt: null
  };
  writeJsonAtomic(getJobFilePath(workspaceRoot, id), record);
  fs.writeFileSync(logFile, `[${record.createdAt}] Job ${id} (${record.kind}) created\n`, "utf8");
  return record;
}

export function readJob(workspaceRoot, jobId) {
  return readJsonFile(getJobFilePath(workspaceRoot, jobId), null);
}

export function updateJob(workspaceRoot, jobId, patch) {
  const current = readJob(workspaceRoot, jobId);
  if (!current) {
    return null;
  }
  const next = {
    ...current,
    ...(typeof patch === "function" ? patch(current) : patch),
    updatedAt: nowIso()
  };
  writeJsonAtomic(getJobFilePath(workspaceRoot, jobId), next);
  return next;
}

export function appendJobLog(logFile, line) {
  if (!logFile || !line) {
    return;
  }
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, `[${nowIso()}] ${line}\n`, "utf8");
}

export function readJobLogTail(logFile, maxLines = 80) {
  if (!logFile || !fs.existsSync(logFile)) {
    return "";
  }
  try {
    const lines = fs.readFileSync(logFile, "utf8").split(/\r?\n/);
    return lines.slice(-maxLines).join("\n").trim();
  } catch {
    return "";
  }
}

export function deleteJobFiles(workspaceRoot, jobId) {
  const jsonPath = getJobFilePath(workspaceRoot, jobId);
  const logPath = getJobLogPath(workspaceRoot, jobId);
  let removed = false;
  for (const filePath of [jsonPath, logPath]) {
    if (fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
        removed = true;
      } catch {
        // ignore
      }
    }
  }
  return removed;
}

export function isActiveJobStatus(status) {
  return status === "queued" || status === "running" || status === "waiting_input";
}

export function listJobs(workspaceRoot) {
  const dir = getJobsDir(workspaceRoot);
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  const jobs = [];
  for (const name of files) {
    const job = readJsonFile(path.join(dir, name), null);
    if (!job || !job.id) {
      continue;
    }
    if (isActiveJobStatus(job.status) && job.workerPid && !isProcessAlive(job.workerPid)) {
      job.status = "failed";
      job.phase = "failed";
      job.pendingRequest = null;
      job.error = job.error || "Background worker exited unexpectedly.";
      job.completedAt = job.completedAt || nowIso();
      writeJsonAtomic(path.join(dir, name), job);
    }
    jobs.push(job);
  }
  return jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export function listActiveWriteJobs(workspaceRoot) {
  return listJobs(workspaceRoot).filter((job) => job.write && isActiveJobStatus(job.status));
}

export function resolveJob(workspaceRoot, jobRef = null, filterFn = null) {
  const jobs = listJobs(workspaceRoot);
  const candidates = filterFn ? jobs.filter(filterFn) : jobs;
  if (!jobRef) {
    return candidates[0] ?? null;
  }
  const exact = candidates.find((job) => job.id === jobRef);
  if (exact) {
    return exact;
  }
  return candidates.find((job) => job.id.startsWith(jobRef)) ?? null;
}

export function findLatestThreadId(workspaceRoot) {
  const jobs = listJobs(workspaceRoot);
  const match = jobs.find((job) => job.kind === "task" && job.threadId);
  return match?.threadId ?? null;
}

export function formatElapsed(createdAt, completedAt = null) {
  const start = Date.parse(createdAt);
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    return "-";
  }
  const sec = Math.floor((end - start) / 1000);
  if (sec < 60) {
    return `${sec}s`;
  }
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m${rem}s`;
}

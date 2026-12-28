#!/usr/bin/env node
/**
 * Package and sync the clean Codex-Bridge plugin bundle to Antigravity's
 * global plugins directory (~/.gemini/config/plugins/codex-bridge).
 *
 * Usage:
 *   node scripts/sync-plugin.mjs [--target <dir>] [--dry-run]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_TARGET = path.join(os.homedir(), ".gemini", "config", "plugins", "agy-powertools-mods-codex-appserver");

// Whitelist of files and directories that belong in the deployed plugin bundle
const INCLUDE_FILES = ["plugin.json", "subagent-adapter.json", "mcp_config.json", "hooks.json", "README.md"];
const INCLUDE_DIRS = ["assets", "rules", "skills", "ui", "scripts"];
const EXCLUDE_REL_PATHS = new Set(["scripts/sync-plugin.mjs", "scripts/update-powertools.mjs", "scripts/install.mjs", "scripts/uninstall.mjs"]);

function parseArgs(argv) {
  let target = DEFAULT_TARGET;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--dry-run") {
      dryRun = true;
    } else if (token === "--target" && i + 1 < argv.length) {
      target = path.resolve(argv[++i]);
    }
  }
  return { target, dryRun };
}

function collectFiles(rootDir) {
  const files = [];

  for (const rel of INCLUDE_FILES) {
    const abs = path.join(rootDir, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      files.push(rel);
    }
  }

  function walkDir(relDir) {
    const absDir = path.join(rootDir, relDir);
    if (!fs.existsSync(absDir)) {
      return;
    }
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const relPath = `${relDir}/${entry.name}`;
      if (EXCLUDE_REL_PATHS.has(relPath)) {
        continue;
      }
      if (entry.isDirectory()) {
        walkDir(relPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  }

  for (const dir of INCLUDE_DIRS) {
    walkDir(dir);
  }

  return files.sort();
}

function listExistingFiles(dir, prefix = "") {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listExistingFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) {
    return;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const sub = path.join(dir, entry.name);
      removeEmptyDirs(sub);
      if (fs.readdirSync(sub).length === 0) {
        fs.rmdirSync(sub);
      }
    }
  }
}

function main() {
  const { target, dryRun } = parseArgs(process.argv.slice(2));
  const bundleFiles = collectFiles(REPO_ROOT);
  const bundleSet = new Set(bundleFiles);

  // Guard against accidentally targeting repo root itself
  if (path.resolve(target).toLowerCase() === path.resolve(REPO_ROOT).toLowerCase()) {
    throw new Error("Target directory cannot be the repository root itself.");
  }

  const existingFiles = listExistingFiles(target);
  const staleFiles = existingFiles.filter((rel) => !bundleSet.has(rel));

  if (dryRun) {
    process.stdout.write(`[DRY-RUN] Target: ${target}\n`);
    process.stdout.write(`Would sync ${bundleFiles.length} file(s):\n`);
    for (const rel of bundleFiles) {
      process.stdout.write(`  + ${rel}\n`);
    }
    if (staleFiles.length > 0) {
      process.stdout.write(`Would remove ${staleFiles.length} stale file(s):\n`);
      for (const rel of staleFiles) {
        process.stdout.write(`  - ${rel}\n`);
      }
    }
    return;
  }

  fs.mkdirSync(target, { recursive: true });

  for (const rel of bundleFiles) {
    const src = path.join(REPO_ROOT, ...rel.split("/"));
    const dst = path.join(target, ...rel.split("/"));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }

  for (const rel of staleFiles) {
    const dst = path.join(target, ...rel.split("/"));
    if (fs.existsSync(dst)) {
      fs.unlinkSync(dst);
    }
  }
  removeEmptyDirs(target);

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin.json"), "utf8"));
  process.stdout.write(
    [
      `Synced ${pkg.displayName || pkg.name} v${pkg.version || "0.0.0"} -> ${target}`,
      `Files synced: ${bundleFiles.length}${staleFiles.length ? ` | Stale removed: ${staleFiles.length}` : ""}`,
      "Excluded dev artifacts: codex-plugin-cc/, .generated/, .codex-bridge/, docs/, scripts/sync-plugin.mjs"
    ].join("\n") + "\n"
  );
}

main();

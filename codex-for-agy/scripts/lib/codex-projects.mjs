import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { normalizeWindowsDrive } from "./workspace.mjs";

const CODEX_HOME = path.join(os.homedir(), ".codex");
const GLOBAL_STATE_PATH = path.join(CODEX_HOME, ".codex-global-state.json");
const CONFIG_TOML_PATH = path.join(CODEX_HOME, "config.toml");

function normKey(p) {
  const n = normalizeWindowsDrive(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? n.toLowerCase() : n;
}

export function loadRegisteredCodexProjects() {
  const byKey = new Map();

  // 1. Read Codex Desktop local-projects (higher priority for display name)
  try {
    if (fs.existsSync(GLOBAL_STATE_PATH)) {
      const state = JSON.parse(fs.readFileSync(GLOBAL_STATE_PATH, "utf8"));
      const localProjects = state?.["local-projects"] ?? {};
      for (const proj of Object.values(localProjects)) {
        for (const root of proj?.rootPaths ?? []) {
          if (!root || typeof root !== "string") continue;
          const normalized = normalizeWindowsDrive(root);
          const key = normKey(normalized);
          byKey.set(key, {
            name: proj.name || path.basename(normalized),
            path: normalized,
            source: "codex-desktop"
          });
        }
      }
    }
  } catch {
    // Ignore unreadable global state
  }

  // 2. Read ~/.codex/config.toml [projects.'...']
  try {
    if (fs.existsSync(CONFIG_TOML_PATH)) {
      const text = fs.readFileSync(CONFIG_TOML_PATH, "utf8");
      const re = /^\[projects\.['"]([^'"]+)['"]\]/gm;
      let match;
      while ((match = re.exec(text)) !== null) {
        const rawPath = match[1];
        if (!rawPath) continue;
        const normalized = normalizeWindowsDrive(rawPath);
        const key = normKey(normalized);
        if (!byKey.has(key)) {
          byKey.set(key, {
            name: path.basename(normalized),
            path: normalized,
            source: "config.toml"
          });
        }
      }
    }
  } catch {
    // Ignore unreadable config.toml
  }

  return [...byKey.values()].sort((a, b) => b.path.length - a.path.length);
}

/**
 * Find the most specific registered Codex project that contains `targetCwd`.
 * Longest registered root wins (e.g. `Final Design\yqy` beats `Final Design`).
 */
export function matchRegisteredCodexProject(targetCwd) {
  const projects = loadRegisteredCodexProjects();
  const targetKey = normKey(targetCwd);

  for (const proj of projects) {
    const projKey = normKey(proj.path);
    if (targetKey === projKey) {
      return { matched: true, project: proj, alignedCwd: proj.path };
    }
    const prefix = projKey.endsWith(path.sep) ? projKey : `${projKey}${path.sep}`;
    if (targetKey.startsWith(prefix)) {
      return { matched: true, project: proj, alignedCwd: proj.path };
    }
  }

  return { matched: false, project: null, alignedCwd: normalizeWindowsDrive(targetCwd), available: projects };
}

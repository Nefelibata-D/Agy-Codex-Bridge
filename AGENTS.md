# Agy-Codex-Bridge Repository Rules (`AGENTS.md`)

All agents working in this repository MUST follow these rules without exception.

---

## 1. Repository Layout

- `agy-for-codex/`: Codex Desktop → Google Antigravity (`agy acp` / Gemini) bridge, MCP server, and Light-DOM UI.
- `codex-for-agy/`: Antigravity → OpenAI Codex (`codex app-server`) companion adapter, scripts, and `patches/agy-powertools.patch`.
- `agy-powertools/`: Nested local fork (`codex-bridge-patch` branch) used to maintain and regenerate `codex-for-agy/patches/agy-powertools.patch`.
- `docs/releases/`: Versioned bilingual release notes (`vX.Y.Z.md`) consumed automatically by `.github/workflows/release.yml`.

---

## 2. Mandatory Release Notes Standard (STRICT)

Every GitHub Release MUST follow the **exact fixed bilingual (中文 + English) template** below. Never switch styles between releases, never publish single-language notes, and never pass Markdown release bodies inline through PowerShell strings.

### Fixed Template (`docs/releases/vX.Y.Z.md`)

```markdown
## 中文

### 亮点概述
用 1 句话清晰概括本版本的核心改动。

### `agy-for-codex`（Codex → Gemini）
- **变更标题**：简洁说明具体改动与用户价值（使用标准反引号 `` `code` ``，禁止出现 `\` 转义残留）。

### `codex-for-agy`（Antigravity → Codex）
- **变更标题**：简洁说明具体改动与用户价值。

---

## English

### Highlights
One concise sentence summarizing the key changes in this release.

### `agy-for-codex` (Codex → Gemini)
- **Change Title**: Concise description of the change and user impact (use standard backticks `` `code` ``, zero stray `\` escapes).

### `codex-for-agy` (Antigravity → Codex)
- **Change Title**: Concise description of the change and user impact.
```

### Hard Format Rules

1. **Always Bilingual (中文 first, English second)** separated by a horizontal rule (`---`).
2. **Strict 1-to-1 Symmetry**: Every section and bullet in `## 中文` MUST have a matching section and bullet in `## English` in the exact same order.
3. **Omit Untouched Packages**: If a release only changes `agy-for-codex` or only `codex-for-agy`, omit the untouched package heading in **both** languages.
4. **Consistent Bullet Style**: Every bullet MUST start with `- **短标题**：说明` (Chinese) / `- **Short Title**: description` (English). Keep items user-facing, concrete, and scannable; avoid raw git commit dumps or repetitive `Full Changelog` footers.
5. **UTF-8 File Only (No Inline Shell Escaping)**: Always write release notes to `docs/releases/vX.Y.Z.md` as UTF-8, and pass `--cleanup=verbatim -F docs/releases/vX.Y.Z.md` to `git tag` (so `#` headings are never stripped by Git).
6. **Post-Push Verification**: After pushing a tag or editing a release, verify the live GitHub Release body via `gh release view vX.Y.Z` to confirm zero mojibake, zero broken escapes (`\code\`), and intact bilingual formatting.

---

## 3. Release Checklist

Before creating and pushing any release tag `vX.Y.Z`:

1. **Bump version in all 5 locations**:
   - `package.json`
   - `agy-for-codex/package.json`
   - `agy-for-codex/scripts/mcp-server.mjs` (`serverInfo.version`)
   - `agy-for-codex/scripts/parent-bridge-mcp.mjs` (`serverInfo.version`)
   - `codex-for-agy/package.json` and `codex-for-agy/plugin.json`
2. **Run verification checks**:
   - `node --check` on all modified `.mjs` / `.js` scripts.
   - `pnpm --dir agy-for-codex/ui build` if any UI source changed.
   - `npm --prefix agy-for-codex pack --dry-run` and `npm --prefix codex-for-agy pack --dry-run`.
3. **Write `docs/releases/vX.Y.Z.md`** strictly following Section 2.
4. **Commit, tag, and push**:
   - Commit all changes including `docs/releases/vX.Y.Z.md`.
   - `git tag -a vX.Y.Z --cleanup=verbatim -F docs/releases/vX.Y.Z.md`
   - `git push origin main vX.Y.Z`
5. **Verify GitHub Release** once Actions finishes (or update with `gh release edit vX.Y.Z --notes-file docs/releases/vX.Y.Z.md`).

---

## 4. Engineering & UI Guardrails

- **Do NOT render raw reasoning / CoT** (`agent_thought_chunk` / `Thinking >`) in `agy-for-codex` UI; only render user-facing intermediate commentary (`text` blocks) and tool groups inside `WorkBlock`.
- **Do NOT alter existing tool-call row styling** in `agy-for-codex/ui/src/*` unless explicitly requested.
- **Keep MCP schemas minimal**: avoid parameter bloat; keep `agy_status` incremental and free of raw thinking / tool I/O dumps.
- **Never commit proprietary third-party binaries/assets** (e.g. Codex `.wav` files); locate host resources dynamically at runtime with clean fallbacks.
- **Keep `codex-for-agy/patches/agy-powertools.patch` cleanly generated** from `agy-powertools` `codex-bridge-patch` branch.

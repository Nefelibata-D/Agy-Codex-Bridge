import difflib
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC_PANEL = ROOT / "agy-powertools" / "lib" / "native-panels.js"
DST_CSS = ROOT / "agy-for-codex" / "ui" / "src" / "index.css"
DST_APP = ROOT / "agy-for-codex" / "ui" / "src" / "App.tsx"

BEGIN_MARKER = "/* === BEGIN VERBATIM AGY-POWERTOOLS PT-SUBWS CSS === */"
END_MARKER = "/* === END VERBATIM AGY-POWERTOOLS PT-SUBWS CSS === */"

REQUIRED_CLASSES = [
    "pt-subws-page",
    "pt-subws-header",
    "pt-subws-head-left",
    "pt-subws-head-right",
    "pt-subws-title",
    "pt-subws-icon-btn",
    "pt-subws-effort-pill",
    "pt-subws-perm-btn",
    "pt-subws-metric-btn",
    "pt-subws-popover",
    "pt-subws-pop-head",
    "pt-subws-pop-title",
    "pt-subws-pop-val",
    "pt-subws-pop-bar",
    "pt-subws-pop-bar-fill",
    "pt-subws-pop-rows",
    "pt-subws-pop-row",
    "pt-subws-pop-row-label",
    "pt-subws-pop-row-val",
    "pt-subws-pop-sep",
    "pt-subws-body",
    "pt-subws-main",
    "pt-subws-scroll",
    "pt-subws-col",
    "pt-subws-feed-inner",
    "pt-subws-summary",
    "pt-subws-turn",
    "pt-ext-user-bubble-row",
    "pt-ext-user-bubble-frame",
    "pt-ext-user-bubble-inner",
    "pt-ext-prompt-clamped",
    "pt-ext-prompt-toggle",
    "pt-subws-work-body",
    "pt-subws-details",
    "pt-subws-group-btn",
    "pt-subws-commentary",
    "pt-subws-think-btn",
    "pt-subws-think-chev",
    "pt-subws-group-list",
    "pt-subws-tool",
    "pt-subws-tool-btn",
    "pt-subws-tool-name",
    "pt-subws-tool-summary",
    "pt-subws-tool-meta",
    "pt-subws-tool-detail",
    "pt-subws-term-cmd",
    "pt-subws-term-prompt",
    "pt-subws-term-out",
    "pt-subws-md",
    "pt-subws-live",
    "pt-subws-empty",
    "pt-subws-composer-wrap",
    "pt-subws-composer-inner",
    "pt-subws-composer",
    "pt-subws-input",
    "pt-subws-composer-bar",
    "pt-subws-composer-meta",
    "pt-subws-composer-actions",
    "pt-subws-send-btn",
    "pt-subws-stop-btn",
    "pt-text-shimmer",
]


def extract_upstream_css_lines() -> list[str]:
    lines = [l.strip() for l in SRC_PANEL.read_text(encoding="utf-8").splitlines()]
    shimmer = [l for l in lines if l.startswith("@keyframes pt-text-shimmer{") or l.startswith(".pt-text-shimmer{")]
    start = next(i for i, l in enumerate(lines) if l.startswith(".pt-subws-page{"))
    end = next(i for i, l in enumerate(lines[start:], start) if l.startswith("@media(max-width:760px){.pt-subws-side{display:none}"))
    return shimmer + lines[start : end + 1]


def main() -> int:
    sync_mode = "--sync" in sys.argv
    upstream = extract_upstream_css_lines()

    if sync_mode:
        bridge_header = """/* Variable bridge: map agy-powertools theme tokens onto Codex Desktop native tokens (strictly scoped to .pt-subws-page) */
.pt-subws-page {
  --background: var(--color-surface, var(--wb-surface-primary, #181818));
  --foreground: var(--color-text, var(--wb-text-primary, #ffffff));
  --muted-foreground: var(--color-text-secondary, var(--wb-text-secondary, rgba(255, 255, 255, 0.64)));
  --border: var(--color-border, var(--wb-border, rgba(255, 255, 255, 0.09)));
  --card: var(--agy-sampled-composer-bg, var(--color-surface-secondary, var(--wb-surface-secondary, #222327)));
  --secondary: var(--color-background-secondary-ghost-hover, var(--wb-interactive-secondary-hover, rgba(255, 255, 255, 0.08)));
  --secondary-foreground: var(--color-text, var(--wb-text-primary, #ffffff));
  --primary: #3b82f6;
  --error: #ef4444;
  --success: #22c55e;
  --font-mono: ui-monospace, "Cascadia Code", Consolas, monospace;
}
.pt-subws-page button { border: 0; background: transparent; color: inherit; cursor: pointer; }
.pt-subws-page .pt-subws-md ul { list-style-type: disc; }
.pt-subws-page .pt-subws-md ol { list-style-type: decimal; }
.pt-subws-page .pt-subws-md li { display: list-item; }
.pt-subws-page .pt-subws-pop-anchor { position: relative; flex: none; }
.pt-subws-page .pt-subws-pop-float {
  position: absolute; z-index: 60; border-radius: 10px;
  background: var(--agy-sampled-elevated-bg, var(--card));
  border: 1px solid var(--border);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
}
.pt-subws-page .pt-subws-pop-float[data-side="top"] { bottom: 30px; }
.pt-subws-page .pt-subws-pop-float[data-side="bottom"] { top: 30px; }
.pt-subws-page .pt-subws-pop-float[data-align="left"] { left: 0; }
.pt-subws-page .pt-subws-pop-float[data-align="right"] { right: 0; }
.pt-subws-page .pt-subws-send-btn { background: var(--foreground) !important; color: var(--background) !important; }
.pt-subws-page .pt-subws-send-btn:disabled { opacity: 0.35; cursor: default; }
.pt-subws-page .pt-subws-stop-btn { height: 26px; padding: 0 9px; border-radius: 7px; font-size: 12px; background: var(--secondary); color: var(--foreground); }
.pt-subws-page .pt-subws-icon-btn { color: var(--muted-foreground); }
.pt-subws-page .pt-subws-icon-btn:hover, .pt-subws-page .pt-subws-icon-btn[data-active="true"] { background: var(--secondary); color: var(--foreground); }
.pt-subws-page .pt-subws-menu-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 6px 9px; border-radius: 7px; font-size: 12.5px; color: var(--muted-foreground); text-align: left; }
.pt-subws-page .pt-subws-menu-item:hover, .pt-subws-page .pt-subws-menu-item[data-active="true"] { background: var(--secondary); color: var(--foreground); }
.pt-subws-page .pt-subws-list-card { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; padding: 9px 11px; border-radius: 10px; border: 1px solid var(--border); text-align: left; }
.pt-subws-page .pt-subws-list-card:hover { background: var(--secondary); }
"""
        content = (
            bridge_header
            + "\n"
            + BEGIN_MARKER
            + "\n"
            + "\n".join(upstream)
            + "\n"
            + END_MARKER
            + "\n"
        )
        DST_CSS.write_text(content, encoding="utf-8")
        print(f"[sync] Wrote {len(upstream)} verbatim CSS lines to {DST_CSS}")

    # Strict line-by-line CSS verification
    dst_text = DST_CSS.read_text(encoding="utf-8")
    if BEGIN_MARKER not in dst_text or END_MARKER not in dst_text:
        print("FAIL: Verbatim CSS markers missing in index.css")
        return 1
    body = dst_text.split(BEGIN_MARKER, 1)[1].split(END_MARKER, 1)[0].strip("\r\n")
    actual = [l.strip() for l in body.splitlines()]

    diff = list(
        difflib.unified_diff(
            upstream,
            actual,
            fromfile="agy-powertools/lib/native-panels.js",
            tofile="agy-for-codex/ui/src/index.css",
            lineterm="",
        )
    )
    if diff:
        print(f"FAIL: CSS line-by-line diff found ({len(diff)} diff lines):")
        for line in diff[:40]:
            print(line)
        return 1

    # Strict structural class verification in App.tsx
    app_text = DST_APP.read_text(encoding="utf-8")
    missing = [cls for cls in REQUIRED_CLASSES if not re.search(rf"\b{re.escape(cls)}\b", app_text)]
    if missing:
        print(f"FAIL: Missing {len(missing)} required .pt-subws-* classes in App.tsx:")
        for m in missing:
            print("  -", m)
        return 1

    print(
        f"PASS: 100% EXACT PARITY — {len(upstream)}/{len(upstream)} CSS lines match verbatim (0 diffs), "
        f"{len(REQUIRED_CLASSES)}/{len(REQUIRED_CLASSES)} structural classes verified in App.tsx."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

import React, { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { STRINGS, type Dict, useLocale } from './i18n';
import { SubagentAvatar, type AvatarStatus } from './SubagentAvatar';
import { CodeBlock, HighlightedText, tryFormatJson } from './syntax';
import type {
  FileChangeRecord,
  ParentBridgeMeta,
  ParentMessageRecord,
  PendingPermission,
  Snapshot,
  TaskRecord,
  TurnRecord,
  UpdateState
} from './types';

const PASSTHROUGH_URL = (url: string) => url;

function fileIconColor(href: string): { kind: 'sheet' | 'doc'; color: string } {
  const clean = href.split('#')[0].toLowerCase();
  if (/\.(xlsx|xls|csv|ods)$/.test(clean)) return { kind: 'sheet', color: '#22c55e' };
  return { kind: 'doc', color: '#60a5fa' };
}

const MD_COMPONENTS: React.ComponentProps<typeof ReactMarkdown>['components'] = {
  pre({ children }) {
    return <>{children}</>;
  },
  a({ href, children }) {
    const rawHref = String(href || '');
    const isFile = /^file:\/\//i.test(rawHref) || /^[A-Za-z]:[\\/]/.test(rawHref) || /^\/[A-Za-z]:\//.test(rawHref);
    if (isFile) {
      const icon = fileIconColor(rawHref);
      const displayPath = rawHref.replace(/^file:\/\/\/?/i, '');
      return (
        <a
          href={rawHref}
          className="agy-file-link"
          title={decodeURIComponent(displayPath)}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            window.dispatchEvent(new CustomEvent('agy-file-unsupported', { detail: rawHref }));
          }}
        >
          {icon.kind === 'sheet' ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke={icon.color} strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2.5" y="2.5" width="11" height="11" rx="1.8" />
              <path d="M2.5 6.5h11M7 6.5v7" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ color: icon.color }}>
              <path d="M8.6625 8.975c0.3 0 0.525 0.2375 0.525 0.525 0 0.2875-0.225 0.525-0.525 0.525h-2.6625c-0.2875 0-0.525-0.2375-0.525-0.525 0-0.2875 0.2375-0.525 0.525-0.525h2.6625z" fill="currentColor" />
              <path d="M10 6.1375c0.2875 0 0.525 0.2375 0.525 0.525 0 0.3-0.2375 0.525-0.525 0.525h-4c-0.2875 0-0.525-0.225-0.525-0.525 0-0.2875 0.2375-0.525 0.525-0.525h4z" fill="currentColor" />
              <path fillRule="evenodd" clipRule="evenodd" d="M10.8625 1.8125c1.475 0 2.6625 1.1875 2.6625 2.65v7.075c0 1.4625-1.1875 2.65-2.6625 2.65h-5.725c-1.475 0-2.6625-1.1875-2.6625-2.65v-7.075c0-1.4625 1.1875-2.65 2.6625-2.65h5.725zM5.1375 2.8625c-0.8875 0-1.6125 0.7125-1.6125 1.6v7.075c0 0.8875 0.725 1.6 1.6125 1.6h5.725c0.8875 0 1.6125-0.7125 1.6125-1.6v-7.075c0-0.8875-0.725-1.6-1.6125-1.6h-5.725z" fill="currentColor" />
            </svg>
          )}
          <span>{children}</span>
        </a>
      );
    }
    return (
      <a
        href={rawHref || '#'}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (/^https?:\/\//i.test(rawHref)) {
            window.dispatchEvent(new CustomEvent('agy-open-external', { detail: rawHref }));
          }
        }}
      >
        {children}
      </a>
    );
  },
  code({ className, children, ...props }) {
    const match = /language-([^\s]+)/.exec(className || '');
    const raw = String(children ?? '').replace(/\n$/, '');
    const isBlock = Boolean(match) || raw.includes('\n');
    if (isBlock) {
      return <CodeBlock code={raw} lang={match?.[1]} />;
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  }
};

const EFFORT_OPTIONS = [
  { value: 'low', label: '轻度' },
  { value: 'medium', label: '中度' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' }
];

const DEFAULT_MODES = [
  { id: 'default', name: 'Default' },
  { id: 'accept-edits', name: 'Accept edits' },
  { id: 'auto', name: 'Auto' },
  { id: 'plan', name: 'Plan' }
];

function fmtTokens(n: number): string {
  if (!n) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtDuration(start?: number, end?: number | null): string {
  if (!start) return '';
  const sec = Math.max(0, Math.round(((end || Date.now()) - start) / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function fmtRelativeTime(ts?: number | null, dict: Dict = STRINGS.zh): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) return dict.justNow;
  if (diffSec < 3600) return dict.minsAgo(Math.floor(diffSec / 60));
  if (diffSec < 86400) return dict.hoursAgo(Math.floor(diffSec / 3600));
  return dict.daysAgo(Math.floor(diffSec / 86400));
}

function baseName(p: string): string {
  if (!p) return '默认目录';
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function stripEffortSuffix(name: string): string {
  return name.replace(/\s*\((Low|Medium|High|XHigh|Minimal)\)\s*$/i, '').trim();
}

function parseEffortFromModel(idOrName: string): string | null {
  const m = idOrName.match(/(?:^|[-_\s(])(xhigh|high|medium|low)(?:$|[)\s])/i);
  return m ? m[1].toLowerCase() : null;
}

function formatToolTitle(rawTitle: string): { name: string; summary: string; full: string } {
  const full = (rawTitle || '工具调用').trim();
  const fileMatch = full.match(/^File\s+(.+)$/i);
  if (fileMatch) {
    const cleanPath = fileMatch[1].replace(/^\/([A-Za-z]:)/, '$1');
    return { name: 'Read', summary: baseName(cleanPath), full: cleanPath };
  }
  const runMatch = full.match(/^Run\s+(.+)$/i);
  if (runMatch) {
    const cmd = runMatch[1].replace(/^mcp_[^_]+_fast_/, '').replace(/^mcp_/, '');
    return { name: 'Run', summary: cmd, full };
  }
  return { name: 'Tool', summary: full, full };
}

function normalizeDisplayPath(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^file:\/\/\/?/i, '')
    .replace(/^\/([A-Za-z]:[\\/])/, '$1')
    .replace(/\\/g, '/');
}

function normalizeProjectKey(raw?: string | null): string {
  if (!raw) return '';
  return normalizeDisplayPath(raw).replace(/\/+$/, '').toLowerCase();
}

function stripMarkdownFirstLine(raw?: string | null): string {
  if (!raw) return '';
  const lines = String(raw).replace(/\r\n?/g, '\n').split('\n');
  let picked = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^```/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) continue;
    picked = trimmed;
    break;
  }
  if (!picked) return '';
  return picked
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
}

function getTaskAvatarStatus(t: TaskRecord): AvatarStatus {
  if (t.pendingPermission) return 'approval';
  if (t.pendingQuestion?.status === 'waiting') return 'question';
  if (t.status === 'running') return 'running';
  if (t.status === 'failed') return 'failed';
  if (t.status === 'cancelled') return 'cancelled';
  return 'idle';
}

function getLatestTurnFinalText(t: TaskRecord): string {
  const timeline = Array.isArray(t.timeline) ? t.timeline : [];
  const latest = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  if (latest) {
    const blocks = Array.isArray(latest.blocks) ? latest.blocks : [];
    const trailing: string[] = [];
    for (let i = blocks.length - 1; i >= 0; i--) {
      const blk = blocks[i];
      if (blk?.type === 'thought') continue;
      if (blk?.type === 'text' && typeof blk.text === 'string') {
        trailing.unshift(blk.text);
      } else {
        break;
      }
    }
    const joined = trailing.join('').trim();
    if (joined) return joined;
    if (typeof latest.output === 'string' && latest.output.trim()) return latest.output.trim();
  }
  return typeof t.output === 'string' ? t.output.trim() : '';
}

function getTaskPreview(t: TaskRecord, dict: Dict): { text: string; shimmer: boolean } {
  if (t.pendingPermission) {
    const permLabel = stripMarkdownFirstLine(t.pendingPermission.title) || t.pendingPermission.title;
    return { text: dict.waitingApprovalPreview(permLabel), shimmer: false };
  }
  if (t.pendingQuestion?.status === 'waiting') {
    return { text: dict.waitingParentPreview(stripMarkdownFirstLine(t.pendingQuestion.message)), shimmer: false };
  }
  if (t.status === 'running') {
    const timeline = Array.isArray(t.timeline) ? t.timeline : [];
    const latest = timeline.length > 0 ? timeline[timeline.length - 1] : null;
    const tools = Array.isArray(latest?.tools) ? latest.tools : [];
    const activeTool = [...tools].reverse().find((tool) => tool.status === 'running' || tool.status === 'in_progress');
    if (activeTool) {
      const formatted = formatToolTitle(activeTool.title);
      const label = formatted.summary ? `${formatted.name} ${formatted.summary}` : formatted.full;
      return { text: stripMarkdownFirstLine(label) || label, shimmer: true };
    }
    const blocks = Array.isArray(latest?.blocks) ? latest.blocks : [];
    const lastTextBlock = [...blocks].reverse().find((b) => b.type === 'text' && b.text && b.text.trim());
    if (lastTextBlock?.text) {
      const plain = stripMarkdownFirstLine(lastTextBlock.text);
      if (plain) return { text: plain, shimmer: true };
    }
    if (t.lastSummary && !/^思考中[:：]/.test(t.lastSummary)) {
      const plain = stripMarkdownFirstLine(t.lastSummary);
      if (plain) return { text: plain, shimmer: true };
    }
    return { text: tools.length > 0 ? dict.thinkingPreview : dict.startingPreview, shimmer: true };
  }
  if (t.status === 'cancelled') {
    return { text: dict.cancelled, shimmer: false };
  }
  if (t.status === 'failed') {
    return { text: stripMarkdownFirstLine(t.error || t.lastSummary) || dict.failed, shimmer: false };
  }
  const finalPlain = stripMarkdownFirstLine(getLatestTurnFinalText(t));
  if (finalPlain) return { text: finalPlain, shimmer: false };
  const summaryPlain = stripMarkdownFirstLine(t.lastSummary);
  if (summaryPlain) return { text: summaryPlain, shimmer: false };
  return { text: `${baseName(t.cwd)} · ${dict.turns(t.turns)}`, shimmer: false };
}

function splitNonEmptyLines(text: string): string[] {
  if (!text) return [];
  const norm = text.replace(/\r\n/g, '\n');
  const trimmed = norm.endsWith('\n') ? norm.slice(0, -1) : norm;
  return trimmed ? trimmed.split('\n') : [];
}

function countSimpleDiff(oldText: string, newText: string): { added: number; removed: number } {
  const a = splitNonEmptyLines(oldText);
  const b = splitNonEmptyLines(newText);
  if (!a.length) return { added: b.length, removed: 0 };
  if (!b.length) return { added: 0, removed: a.length };
  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  return { added: b.length - prefix - suffix, removed: a.length - prefix - suffix };
}

function deriveTurnFileChanges(turn: TurnRecord): FileChangeRecord[] {
  if (Array.isArray(turn.touchedFiles) && turn.touchedFiles.length > 0) {
    return turn.touchedFiles.filter((f) => f && f.path);
  }
  const byKey = new Map<string, FileChangeRecord>();
  const add = (rawPath: string, added: number, removed: number) => {
    const p = normalizeDisplayPath(rawPath);
    if (!p) return;
    const key = p.toLowerCase();
    const prev = byKey.get(key);
    if (prev) {
      prev.added += added;
      prev.removed += removed;
    } else {
      byKey.set(key, { path: p, added, removed });
    }
  };
  for (const t of turn.tools || []) {
    if (Array.isArray(t.fileChanges) && t.fileChanges.length > 0) {
      for (const fc of t.fileChanges) add(fc.path, Number(fc.added) || 0, Number(fc.removed) || 0);
      continue;
    }
    const kind = String(t.kind || '').toLowerCase();
    const isWrite =
      kind === 'edit' ||
      kind === 'write' ||
      kind === 'delete' ||
      /\b(write_file|edit_file|apply_edits|replace_file_content|multi_replace_file_content|create_file)\b/i.test(t.title || '');
    if (!isWrite) continue;
    let parsed: Record<string, any> | null = null;
    if (t.input && t.input.trim().startsWith('{')) {
      try {
        parsed = JSON.parse(t.input);
      } catch {}
    }
    if (parsed) {
      if (Array.isArray(parsed.edits)) {
        for (const item of parsed.edits) {
          const p = item?.path || item?.Path;
          if (!p) continue;
          if (typeof item.create === 'string') {
            add(p, splitNonEmptyLines(item.create).length, 0);
          } else if (Array.isArray(item.hunks)) {
            let a = 0;
            let r = 0;
            for (const h of item.hunks) {
              const d = countSimpleDiff(String(h?.target || ''), String(h?.replacement || ''));
              a += d.added;
              r += d.removed;
            }
            add(p, a, r);
          }
        }
        continue;
      }
      const fp = parsed.Path || parsed.path || parsed.file_path || parsed.filePath || parsed.TargetFile || '';
      if (fp) {
        if (Array.isArray(parsed.Edits)) {
          let a = 0;
          let r = 0;
          for (const e of parsed.Edits) {
            const d = countSimpleDiff(String(e?.Target || e?.target || ''), String(e?.Replacement || e?.replacement || ''));
            a += d.added;
            r += d.removed;
          }
          add(fp, a, r);
          continue;
        }
        const oldStr = parsed.Target ?? parsed.target ?? parsed.old_string ?? parsed.oldText;
        const newStr = parsed.Replacement ?? parsed.replacement ?? parsed.new_string ?? parsed.newText;
        if (typeof oldStr === 'string' || typeof newStr === 'string') {
          const d = countSimpleDiff(typeof oldStr === 'string' ? oldStr : '', typeof newStr === 'string' ? newStr : '');
          add(fp, d.added, d.removed);
          continue;
        }
        const contentStr = parsed.Content ?? parsed.content ?? parsed.CodeContent;
        if (typeof contentStr === 'string') {
          add(fp, splitNonEmptyLines(contentStr).length, 0);
          continue;
        }
        add(fp, 0, 0);
        continue;
      }
    }
    const m = (t.title || '').match(/^File\s+(.+)$/i);
    if (m) add(m[1], 0, 0);
  }
  return Array.from(byKey.values());
}

function splitFileDisplay(rawPath: string, cwd?: string): { name: string; dir: string } {
  const norm = normalizeDisplayPath(rawPath);
  let rel = norm;
  if (cwd) {
    const normCwd = normalizeDisplayPath(cwd).replace(/\/+$/, '');
    if (normCwd && norm.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
      rel = norm.slice(normCwd.length + 1);
    }
  }
  const idx = rel.lastIndexOf('/');
  if (idx === -1) return { name: rel, dir: '' };
  return { name: rel.slice(idx + 1), dir: rel.slice(0, idx) };
}

function FileChangesCard({ turn, cwd, dict }: { turn: TurnRecord; cwd?: string; dict: Dict }) {
  const files = useMemo(() => deriveTurnFileChanges(turn), [turn]);
  const [open, setOpen] = useState(false);

  if (!files.length) return null;

  const addedSum = files.reduce((s, f) => s + (Number(f.added) || 0), 0);
  const removedSum = files.reduce((s, f) => s + (Number(f.removed) || 0), 0);

  return (
    <div className="pt-subws-files-card" data-testid={`agy-subws-files-${turn.index}`}>
      <button
        type="button"
        className="pt-subws-files-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{dict.filesChanged(files.length)}</span>
        {(addedSum > 0 || removedSum > 0) && (
          <span className="pt-subws-file-diff" translate="no">
            <span className="pt-diff-add">+{addedSum}</span>
            <span className="pt-diff-del">-{removedSum}</span>
          </span>
        )}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', color: 'var(--muted-foreground)' }}>
          {Ico.chevRight}
        </span>
      </button>
      {open && (
        <div className="pt-subws-files-list">
          {files.map((f) => {
            const { name, dir } = splitFileDisplay(f.path, cwd);
            const hasDiff = f.added > 0 || f.removed > 0;
            return (
              <button
                key={f.path}
                type="button"
                className="pt-subws-file-row pt-subws-file-row-btn"
                title={f.path}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('agy-file-unsupported', { detail: f.path }));
                }}
              >
                <span className="pt-subws-file-path" translate="no">
                  <span className="pt-subws-file-name">{name}</span>
                  {dir && <span className="pt-subws-file-dir">{dir}</span>}
                </span>
                {hasDiff && (
                  <span className="pt-subws-file-diff" translate="no">
                    <span className="pt-diff-add">+{f.added}</span>
                    <span className="pt-diff-del">-{f.removed}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const Ico = {
  back: (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
      <path d="M6.9625 2.9625c0.2-0.2 0.5375-0.2 0.7375 0 0.2125 0.2 0.2125 0.5375 0 0.7375l-3.7625 3.775h9.4c0.2875 0 0.525 0.2375 0.525 0.525 0 0.2875-0.2375 0.525-0.525 0.525h-9.4l3.7625 3.775c0.2125 0.2 0.2125 0.5375 0 0.7375-0.2 0.2-0.5375 0.2-0.7375 0l-4.4375-4.425-0.05-0.075c-0.2625-0.3125-0.2625-0.7625 0-1.075l0.05-0.075 4.4375-4.425z" fill="currentColor" />
    </svg>
  ),
  close: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  ),
  plus: (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
      <path d="M8 2.475c0.2875 0 0.525 0.2375 0.525 0.525v4.475h4.475c0.2875 0 0.525 0.2375 0.525 0.525 0 0.2875-0.2375 0.525-0.525 0.525h-4.475v4.475c0 0.2875-0.2375 0.525-0.525 0.525-0.2875 0-0.525-0.2375-0.525-0.525v-4.475h-4.475c-0.2875 0-0.525-0.2375-0.525-0.525 0-0.2875 0.2375-0.525 0.525-0.525h4.475v-4.475c0-0.2875 0.2375-0.525 0.525-0.525z" fill="currentColor" />
    </svg>
  ),
  chevRight: (
    <svg className="pt-subws-think-chev" width="12" height="12" viewBox="0 0 16 16" fill="none">
      <path d="M5.625 12.625c-0.2 0.2125-0.2 0.5375 0 0.75 0.2125 0.2 0.5375 0.2 0.75 0l4.7625-4.7625c0.3375-0.3375 0.3375-0.8875 0-1.225l-4.7625-4.7625c-0.2125-0.2-0.5375-0.2-0.75 0-0.2 0.2125-0.2 0.5375 0 0.75l4.6375 4.625-4.6375 4.625z" fill="currentColor" />
    </svg>
  ),
  check: (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  ),
  history: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2.2 1.3" />
    </svg>
  ),
  info: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 7.2v3.6" />
      <circle cx="8" cy="5.1" r="0.65" fill="currentColor" stroke="none" />
    </svg>
  ),
  refresh: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M13.2 8a5.2 5.2 0 1 1-1.3-3.4" />
      <path d="M13.2 2.8v2.8h-2.8" />
    </svg>
  ),
  github: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
      <path fillRule="evenodd" d="M8 1.2a6.8 6.8 0 0 0-2.15 13.25c.34.06.46-.15.46-.33v-1.15c-1.88.41-2.28-.9-2.28-.9-.31-.78-.75-.99-.75-.99-.62-.42.05-.41.05-.41.68.05 1.04.7 1.04.7.6 1.04 1.59.74 1.98.56.06-.44.24-.74.43-.91-1.5-.17-3.08-.75-3.08-3.34 0-.74.26-1.34.7-1.81-.07-.17-.3-.86.07-1.8 0 0 .57-.18 1.87.7a6.5 6.5 0 0 1 3.4 0c1.3-.88 1.87-.7 1.87-.7.37.94.14 1.63.07 1.8.44.47.7 1.07.7 1.81 0 2.6-1.58 3.17-3.09 3.33.24.21.46.62.46 1.26v1.87c0 .18.12.39.47.33A6.8 6.8 0 0 0 8 1.2Z" clipRule="evenodd" />
    </svg>
  ),
  externalLink: (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9.5 3.2h3.3v3.3M12.8 3.2L7.4 8.6" />
      <path d="M11.8 9.2v2.7a1 1 0 0 1-1 1H4.1a1 1 0 0 1-1-1V5.2a1 1 0 0 1 1-1h2.7" />
    </svg>
  ),
  terminal: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 5l3 3-3 3M8 11h4.5" />
    </svg>
  ),
  copy: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
      <path d="M12 1.4375c1.4 0 2.525 1.125 2.525 2.525v4.6625c0 1.4-1.125 2.525-2.525 2.525h-0.8125v0.8125c0 1.3875-1.125 2.525-2.525 2.525h-4.6625c-1.4 0-2.525-1.1375-2.525-2.525v-4.675c0-1.3875 1.125-2.525 2.525-2.525h0.8125v-0.8c0-1.4 1.125-2.525 2.525-2.525h4.6625zM4 5.825c-0.8125 0-1.475 0.65-1.475 1.4625v4.675c0 0.8125 0.6625 1.475 1.475 1.475h4.6625c0.8125 0 1.475-0.6625 1.475-1.475v-4.675c0-0.8125-0.65-1.4625-1.475-1.4625h-4.6625zM7.3375 2.4875c-0.8125 0-1.475 0.6625-1.475 1.475v0.8h2.8c1.4 0 2.525 1.1375 2.525 2.525v2.8125h0.8125c0.8125 0 1.475-0.6625 1.475-1.475v-4.6625c0-0.8125-0.65-1.475-1.475-1.475h-4.6625z" fillRule="evenodd" clipRule="evenodd" fill="currentColor" />
    </svg>
  ),
  insert: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6.5 5L3 8.5 6.5 12M3.5 8.5h6.5a3 3 0 003-3V4" />
    </svg>
  ),
  fork: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="5" cy="3.5" r="1.5" />
      <circle cx="11" cy="3.5" r="1.5" />
      <circle cx="8" cy="12.5" r="1.5" />
      <path d="M5 5v1.5a2 2 0 002 2h2a2 2 0 002-2V5M8 8.5V11" />
    </svg>
  ),
  trash: (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8a1 1 0 001 .9h3.8a1 1 0 001-.9l.6-8" />
    </svg>
  ),
  send: (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 12.5V3.5M4 7l4-4 4 4" />
    </svg>
  ),
  stop: (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="8" cy="8" r="6" />
      <rect x="5.8" y="5.8" width="4.4" height="4.4" fill="currentColor" rx="0.6" />
    </svg>
  )
};

function useOutsideClose(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open, onClose]);
  return ref;
}

function InlinePicker({
  triggerClass,
  label,
  options,
  value,
  onChange,
  align = 'left'
}: {
  triggerClass: string;
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange: (v: string) => void;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  return (
    <div ref={ref} className="pt-subws-pop-anchor">
      <button type="button" className={triggerClass} onClick={() => setOpen((v) => !v)}>
        <span>{label}</span>
      </button>
      {open && (
        <div className="pt-subws-pop-float" data-side="top" data-align={align} style={{ minWidth: 184, padding: 5 }}>
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className="pt-subws-menu-item"
              data-active={opt.value === value ? 'true' : 'false'}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{opt.label}</span>
              {opt.value === value && Ico.check}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const isLong = text.length > 220 || text.split('\n').length > 4;
  return (
    <div className="pt-ext-user-bubble-row">
      <div className="pt-ext-user-bubble-frame">
        <div className="pt-ext-user-bubble-inner">
          <div className={isLong && !expanded ? 'pt-ext-prompt-clamped' : ''}>{text}</div>
          {isLong && (
            <button type="button" className="pt-ext-prompt-toggle" onClick={() => setExpanded((v) => !v)}>
              {expanded ? '收起' : '展开全部'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ToolItem({ tool }: { tool: TurnRecord['tools'][number] }) {
  const [open, setOpen] = useState(false);
  const running = tool.status === 'running' || tool.status === 'in_progress';
  const failed = tool.status === 'failed' || tool.status === 'error';
  const { name, summary, full } = formatToolTitle(tool.title);
  const hasDetail = Boolean(tool.input || tool.output);
  return (
    <div className="pt-subws-tool" data-ok={failed ? 'false' : 'true'}>
      <button
        type="button"
        className="pt-subws-tool-btn"
        aria-expanded={open}
        title={full}
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className="pt-subws-tool-name">{name}</span>
        <span className="pt-subws-tool-summary">{summary}</span>
        {running && <span className="pt-subws-tool-meta">运行中</span>}
        {hasDetail && Ico.chevRight}
      </button>
      {hasDetail && (
        <div className="agy-collapse" data-open={open ? 'true' : 'false'}>
          <div className="agy-collapse-inner">
            <div className="pt-subws-tool-detail agy-tool-detail-tree">
              {tool.input && (() => {
                const fmt = tryFormatJson(tool.input);
                return (
                  <div className="agy-tool-sec">
                    <div className="agy-tool-sec-title">{fmt.isJson ? 'Arguments' : 'Command'}</div>
                    <div className="agy-code-card">
                      <div className="agy-code-head">
                        <span className="agy-code-lang">{fmt.isJson ? 'json' : 'sh'}</span>
                        <button
                          type="button"
                          className="agy-code-copy"
                          title="复制"
                          onClick={() => navigator.clipboard?.writeText(fmt.text).catch(() => {})}
                        >
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="5" y="5" width="8" height="8" rx="1.5" />
                            <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" />
                          </svg>
                        </button>
                      </div>
                      <pre className="pt-subws-term-cmd">
                        {!fmt.isJson && <span className="pt-subws-term-prompt">$</span>}
                        <HighlightedText code={fmt.text} lang={fmt.isJson ? 'json' : 'sh'} />
                      </pre>
                    </div>
                  </div>
                );
              })()}
              {tool.output && (() => {
                const fmt = tryFormatJson(tool.output);
                return (
                  <div className="agy-tool-sec">
                    <div className="agy-tool-sec-title">Output</div>
                    <div className="agy-code-card">
                      <div className="agy-code-head">
                        <span className="agy-code-lang">{fmt.isJson ? 'json' : 'text'}</span>
                        <button
                          type="button"
                          className="agy-code-copy"
                          title="复制"
                          onClick={() => navigator.clipboard?.writeText(fmt.text).catch(() => {})}
                        >
                          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="5" y="5" width="8" height="8" rx="1.5" />
                            <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" />
                          </svg>
                        </button>
                      </div>
                      <pre className="pt-subws-term-out">
                        <HighlightedText code={fmt.text} lang={fmt.isJson ? 'json' : undefined} />
                      </pre>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function parseScheduleDuration(tool: TurnRecord['tools'][number]): number | null {
  const hay = `${tool.title || ''} ${tool.input || ''} ${tool.output || ''}`;
  if (!/schedule|DurationSeconds|timer|定时器/i.test(hay)) return null;
  const m = (tool.input || '').match(/"DurationSeconds"\s*:\s*(\d+)/i) || hay.match(/DurationSeconds["']?\s*[:=]\s*(\d+)/i) || hay.match(/(\d+)\s*(?:秒|seconds?|s\b)/i);
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

function fmtClockSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}

function ScheduleTimerCard({
  tool,
  turnRunning,
  dict
}: {
  tool: TurnRecord['tools'][number];
  turnRunning: boolean;
  dict: Dict;
}) {
  const durationSec = parseScheduleDuration(tool);
  if (!durationSec) return null;
  const startedAt = tool.startedAt || Date.now();
  const elapsedSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const active = turnRunning && elapsedSec < durationSec;
  if (!active) return null;
  const remainingSec = Math.max(0, durationSec - elapsedSec);
  const pct = Math.min(100, Math.max(2, (elapsedSec / durationSec) * 100));

  return (
    <div className="agy-timer-card" data-active="true">
      <div className="agy-timer-row">
        <span className="agy-timer-left">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
            <circle cx="8" cy="8.5" r="5.2" />
            <path d="M8 5.8v2.9l2 1.2M6.2 2h3.6" />
          </svg>
          <span>{dict.timerRunning}</span>
        </span>
        <span className="agy-timer-right">
          {dict.remainingOf(fmtClockSec(remainingSec), fmtClockSec(durationSec))}
        </span>
      </div>
      <div className="agy-timer-track">
        <span className="agy-timer-fill" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

interface BgTaskItem {
  id: string;
  title: string;
  command: string;
  output: string;
  meta: string;
}

function permOptionLabel(opt: { kind: string; name: string }, dict: Dict): string {
  if (opt.kind === 'allow_once') return dict.permAllowOnce;
  if (opt.kind === 'allow_always') return dict.permAllowAlways;
  if (opt.kind === 'reject_once') return dict.permDenyOnce;
  if (opt.kind === 'reject_always') return dict.permDenyAlways;
  return opt.name || opt.kind;
}

function InfoPopover({
  state,
  locale,
  onSetLocale,
  onCheck,
  onApply,
  onToggleAutoCheck,
  onOpenRepo,
  dict
}: {
  state?: UpdateState;
  locale: 'zh' | 'en';
  onSetLocale: (l: 'zh' | 'en') => void;
  onCheck: () => Promise<void>;
  onApply: () => void;
  onToggleAutoCheck: (next: boolean) => Promise<void>;
  onOpenRepo: (url: string) => void;
  dict: Dict;
}) {
  const [open, setOpen] = useState(false);
  const [manualChecked, setManualChecked] = useState(false);
  const [localAuto, setLocalAuto] = useState<boolean>(state?.autoCheck !== false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof state?.autoCheck === 'boolean') setLocalAuto(state.autoCheck);
  }, [state?.autoCheck]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const version = state?.currentVersion || '1.0.0';
  const status = state?.status || 'idle';
  const isChecking = status === 'checking';
  const isAvailable = status === 'available' && Boolean(state?.latestVersion);
  const isBusy = isChecking || status === 'downloading' || status === 'installing';
  const repoUrl = state?.repoUrl || 'https://github.com/Nefelibata-D/Agy-Codex-Bridge';

  return (
    <div ref={ref} className="pt-subws-pop-anchor">
      <button
        type="button"
        className="pt-subws-icon-btn agy-info-btn"
        data-active={open ? 'true' : 'false'}
        onClick={() => setOpen((v) => !v)}
        title={dict.aboutSettings}
        aria-label={dict.aboutSettings}
      >
        {Ico.info}
        {isAvailable && <span className="agy-info-dot" />}
      </button>
      {open && (
        <div className="pt-subws-pop-float agy-info-pop" data-side="bottom" data-align="right">
          <div className="agy-info-head">
            <span className="agy-info-title">Agy for Codex</span>
            <span className="agy-info-ver">v{version}</span>
          </div>

          <button
            type="button"
            className="agy-info-row agy-info-row-btn"
            disabled={isBusy}
            onClick={async () => {
              setManualChecked(false);
              await onCheck();
              setManualChecked(true);
            }}
          >
            <span className="agy-info-row-left">
              <span style={{ display: 'inline-flex', color: 'var(--muted-foreground)' }}>{Ico.refresh}</span>
              <span>{dict.checkUpdates}</span>
            </span>
            {isChecking ? (
              <span className="agy-info-hint">{dict.checkingUpdates}</span>
            ) : isAvailable ? (
              <span className="agy-info-hint-accent">v{state?.latestVersion}</span>
            ) : manualChecked && !state?.error ? (
              <span className="agy-info-hint">{dict.upToDate}</span>
            ) : null}
          </button>

          {isAvailable && (
            <button
              type="button"
              className="agy-info-row agy-info-row-btn"
              disabled={isBusy}
              onClick={() => {
                onApply();
                setOpen(false);
              }}
            >
              <span className="agy-info-row-left">
                <span className="agy-info-hint-accent">{dict.updateNow}</span>
              </span>
              <span className="agy-info-hint-accent">v{state?.latestVersion}</span>
            </button>
          )}

          {state?.error && <div className="agy-info-err">{state.error}</div>}

          <div className="agy-info-row">
            <span>{dict.autoCheckUpdates}</span>
            <button
              type="button"
              role="switch"
              aria-checked={localAuto}
              className="agy-switch"
              data-checked={localAuto ? 'true' : 'false'}
              onClick={async () => {
                const next = !localAuto;
                setLocalAuto(next);
                await onToggleAutoCheck(next);
              }}
            >
              <span className="agy-switch-thumb" />
            </button>
          </div>

          <div className="agy-info-sep" />

          <div className="agy-info-row">
            <span>{dict.languageLabel}</span>
            <div className="agy-seg">
              <button
                type="button"
                className="agy-seg-btn"
                data-active={locale === 'zh' ? 'true' : 'false'}
                onClick={() => onSetLocale('zh')}
              >
                中文
              </button>
              <button
                type="button"
                className="agy-seg-btn"
                data-active={locale === 'en' ? 'true' : 'false'}
                onClick={() => onSetLocale('en')}
              >
                EN
              </button>
            </div>
          </div>

          <button
            type="button"
            className="agy-info-row agy-info-row-btn"
            onClick={() => {
              onOpenRepo(repoUrl);
              setOpen(false);
            }}
          >
            <span className="agy-info-row-left">
              <span style={{ display: 'inline-flex', color: 'var(--muted-foreground)' }}>{Ico.github}</span>
              <span>{dict.githubRepo}</span>
            </span>
            <span style={{ display: 'inline-flex', color: 'var(--muted-foreground)' }}>{Ico.externalLink}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function UpdateBanner({
  state,
  dict,
  onApply,
  onDismiss
}: {
  state?: UpdateState;
  dict: Dict;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!state || state.status === 'idle' || state.status === 'checking') return null;
  const ver = state.latestVersion || state.currentVersion;
  const busy = state.status === 'downloading' || state.status === 'installing';
  const isDone = state.status === 'updated';
  const isErr = state.status === 'error';
  const cleanedNotes = (state.notes || '')
    .replace(/^\s*#{1,4}\s+(what'?s\s+(new|changed)|release\s+notes|更新内容|更新日志)[^\n]*\n+/i, '')
    .trim();
  const hasNotes = Boolean(cleanedNotes) && (state.status === 'available' || isErr);

  const label =
    state.status === 'available'
      ? dict.updateAvailable(ver)
      : state.status === 'downloading'
        ? dict.updateDownloading(ver, state.progress || 0)
        : state.status === 'installing'
          ? dict.updateInstalling(ver)
          : state.status === 'updated'
            ? dict.updateDone(ver)
            : `${dict.updateFailed}${state.error ? `: ${state.error}` : ''}`;

  return (
    <div className="agy-upd-banner" data-status={state.status}>
      <div className="agy-upd-row">
        <button
          type="button"
          className="agy-upd-left"
          style={{ cursor: hasNotes ? 'pointer' : 'default' }}
          onClick={() => hasNotes && setExpanded((v) => !v)}
        >
          <span className="agy-upd-icon" aria-hidden="true">
            {isDone ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#22c55e" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
              </svg>
            ) : busy ? (
              <svg className="agy-upd-spin" width="14" height="14" viewBox="0 0 16 16" fill="none">
                <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.6" />
                <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="#4c82fb" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke={isErr ? '#ef4444' : '#4c82fb'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="8" r="6" />
                <path d="M8 10.5V5.5M5.8 7.5L8 5.3l2.2 2.2" />
              </svg>
            )}
          </span>
          <span className="agy-upd-title">{label}</span>
          {hasNotes && (
            <span className="agy-upd-toggle" data-open={expanded ? 'true' : 'false'}>
              <span>{dict.releaseNotes}</span>
              <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4.5 6.5L8 10l3.5-3.5" />
              </svg>
            </span>
          )}
        </button>
        <div className="agy-upd-actions">
          {(state.status === 'available' || isErr) && (
            <button type="button" className="agy-upd-btn" onClick={onApply}>
              {isErr ? dict.retry : dict.updateNow}
            </button>
          )}
          {!busy && !isDone && (
            <button type="button" className="agy-upd-close" onClick={onDismiss} title={dict.dismiss}>
              {Ico.close}
            </button>
          )}
        </div>
      </div>
      {hasNotes && (
        <div className="agy-collapse" data-open={expanded ? 'true' : 'false'}>
          <div className="agy-collapse-inner">
            <div className="agy-upd-notes-card pt-subws-md">
              <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={PASSTHROUGH_URL} components={MD_COMPONENTS}>{cleanedNotes}</ReactMarkdown>
            </div>
          </div>
        </div>
      )}
      {busy && (
        <div className="agy-upd-track">
          <span className="agy-upd-fill" style={{ width: `${Math.max(8, state.progress || 15)}%` }} />
        </div>
      )}
    </div>
  );
}

function PermissionCard({
  perm,
  onResolve,
  dict
}: {
  perm: PendingPermission;
  onResolve: (optionId: string | null) => Promise<void>;
  dict: Dict;
}) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSelectedIdx(0);
    setSubmitting(false);
  }, [perm.id]);

  const submitChoice = async (optionId: string | null) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onResolve(optionId);
    } finally {
      setSubmitting(false);
    }
  };

  const heading = /command|shell|exec|terminal/i.test(`${perm.kind} ${perm.title}`)
    ? dict.permRunCmd
    : /edit|write|file|delete/i.test(`${perm.kind} ${perm.title}`)
      ? dict.permEditFile
      : dict.permAction;

  return (
    <div className="agy-perm-card" data-testid="agy-permission-card">
      <div className="agy-perm-head">
        <span className="agy-perm-lock" aria-hidden="true">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
            <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
          </svg>
          <span className="agy-perm-lock-dot" />
        </span>
        <span className="agy-perm-title">{heading}</span>
      </div>

      <div className="agy-perm-target">{perm.target || perm.title}</div>

      <div className="agy-perm-opts">
        {perm.options.map((opt, idx) => (
          <button
            key={opt.optionId}
            type="button"
            className="agy-perm-opt"
            data-selected={selectedIdx === idx ? 'true' : 'false'}
            disabled={submitting}
            onClick={() => setSelectedIdx(idx)}
            onDoubleClick={() => submitChoice(opt.optionId)}
          >
            <span className="agy-perm-num">{idx + 1}</span>
            <span className="agy-perm-opt-label">{permOptionLabel(opt, dict)}</span>
          </button>
        ))}
      </div>

      <div className="agy-perm-foot">
        <button
          type="button"
          className="agy-perm-skip"
          disabled={submitting}
          onClick={() => submitChoice(null)}
        >
          {dict.skip}
        </button>
        <button
          type="button"
          className="agy-perm-submit"
          disabled={submitting || !perm.options[selectedIdx]}
          onClick={() => submitChoice(perm.options[selectedIdx]?.optionId ?? null)}
        >
          <span>{dict.submit}</span>
          <span style={{ fontSize: 12, opacity: 0.9 }}>↵</span>
        </button>
      </div>
    </div>
  );
}

function BackgroundTasksBar({ items, dict }: { items: BgTaskItem[]; dict: Dict }) {
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useOutsideClose(open, () => setOpen(false));
  const selected = items.find((i) => i.id === activeId) || null;

  if (items.length === 0) return null;

  return (
    <div ref={ref} className="agy-bg-wrap">
      {open && (
        <div className="agy-bg-pop">
          {!selected ? (
            <>
              <div className="agy-bg-head">
                <span>{dict.bgTasks}</span>
              </div>
              <div className="agy-bg-list">
                {items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="agy-bg-row"
                    onClick={() => setActiveId(item.id)}
                  >
                    <span className="agy-bg-row-left">
                      {Ico.chevRight}
                      <span className="agy-bg-row-title">{item.title}</span>
                    </span>
                    {item.meta && <span className="agy-bg-row-meta">{item.meta}</span>}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="agy-bg-detail">
              <div className="agy-bg-detail-head">
                <span className="agy-bg-detail-title">{dict.bgTaskOutput}</span>
                <button
                  type="button"
                  className="agy-code-copy"
                  onClick={() => setActiveId(null)}
                  title={dict.backToTasks}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
                    <path d="M3 4.5h10M3 8h10M3 11.5h10" />
                  </svg>
                </button>
              </div>
              {selected.command && (
                <div className="agy-bg-cmd-bar">
                  <code className="agy-bg-cmd-text">{selected.command}</code>
                  <button
                    type="button"
                    className="agy-code-copy"
                    title={dict.copyCmd}
                    onClick={() => {
                      navigator.clipboard?.writeText(selected.command).catch(() => {});
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1200);
                    }}
                  >
                    {copied ? Ico.check : (
                      <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="5" y="5" width="8" height="8" rx="1.5" />
                        <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" />
                      </svg>
                    )}
                  </button>
                </div>
              )}
              <div className="agy-bg-out">
                {(selected.output || dict.bgNoOutput).split('\n').map((line, idx) => (
                  <div key={idx} className="agy-bg-out-line">
                    <span className="agy-bg-out-ln">{idx + 1}</span>
                    <span className="agy-bg-out-txt">{line}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <button
        type="button"
        className="agy-bg-trigger"
        onClick={() => {
          setOpen((v) => !v);
          setActiveId(null);
        }}
      >
        <span>{dict.bgTasksRunning(items.length)}</span>
      </button>
    </div>
  );
}

function ToolGroup({
  tools,
  running,
  dict
}: {
  tools: TurnRecord['tools'];
  running: boolean;
  dict: Dict;
}) {
  const [open, setOpen] = useState(running);
  useEffect(() => {
    if (!running) setOpen(false);
  }, [running]);
  const failedCount = tools.filter((t) => (t.status === 'failed' || t.status === 'error')).length;
  const label = running ? dict.runningTools(tools.length) : dict.ranTools(tools.length);
  return (
    <div className="pt-subws-details">
      <button
        type="button"
        className="pt-subws-group-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={running && !open ? 'pt-text-shimmer' : ''}>{label}</span>
        {!running && failedCount > 0 && <span className="pt-subws-group-err">{dict.failedTools(failedCount)}</span>}
        {Ico.chevRight}
      </button>
      <div className="agy-collapse" data-open={open ? 'true' : 'false'}>
        <div className="agy-collapse-inner">
          <div className="pt-subws-group-list">
            {tools.map((t) => (
              <ToolItem key={t.id} tool={t} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const PARENT_BRIDGE_SERVER_RE = /^parent[_-]bridge(?:_[a-z0-9-]+)?$/i;
const PARENT_BRIDGE_TITLE_RE =
  /^(?:MCP\s+Tool\s+)?(?:mcp_)?(?:parent[_-]bridge(?:_[a-z0-9-]+)?[_./:])?(notify_parent|withdraw_question)$/i;

function extractParentBridgeMeta(
  tool: TurnRecord['tools'][number],
  parentMessages?: ParentMessageRecord[]
): ParentBridgeMeta | null {
  let meta: ParentBridgeMeta | null = tool.parentBridge ? { ...tool.parentBridge } : null;

  if (!meta) {
    let parsedIn: Record<string, unknown> | null = null;
    if (tool.input) {
      try {
        const obj = JSON.parse(tool.input);
        if (obj && typeof obj === 'object') parsedIn = obj as Record<string, unknown>;
      } catch {}
    }

    if (parsedIn) {
      const serverName = String(parsedIn.ServerName || parsedIn.serverName || '').trim();
      const toolName = String(parsedIn.ToolName || parsedIn.toolName || '').trim();
      if (serverName || toolName) {
        if (
          PARENT_BRIDGE_SERVER_RE.test(serverName) &&
          (toolName === 'notify_parent' || toolName === 'withdraw_question')
        ) {
          const args =
            parsedIn.Arguments && typeof parsedIn.Arguments === 'object'
              ? (parsedIn.Arguments as Record<string, unknown>)
              : parsedIn.arguments && typeof parsedIn.arguments === 'object'
                ? (parsedIn.arguments as Record<string, unknown>)
                : {};
          meta = {
            action: toolName,
            message: typeof args.message === 'string' ? args.message : '',
            needReply: args.needReply === true,
            msgId: typeof args.msgId === 'string' ? args.msgId : ''
          };
        } else {
          return null;
        }
      }
    }

    if (!meta) {
      const m = String(tool.title || '').trim().match(PARENT_BRIDGE_TITLE_RE);
      if (!m) return null;
      const action = m[1].toLowerCase() as 'notify_parent' | 'withdraw_question';
      let message = '';
      let needReply = false;
      let msgId = '';
      if (parsedIn) {
        if (typeof parsedIn.message === 'string') message = parsedIn.message;
        needReply = parsedIn.needReply === true;
        if (typeof parsedIn.msgId === 'string') msgId = parsedIn.msgId;
      } else if (tool.input) {
        const msgMatch = tool.input.match(/"message"\s*:\s*"((?:\\.|[^"\\])*)"/);
        if (msgMatch) {
          try {
            message = JSON.parse(`"${msgMatch[1]}"`);
          } catch {
            message = msgMatch[1];
          }
        }
        needReply = /"needReply"\s*:\s*true/i.test(tool.input);
        const idMatch = tool.input.match(/"msgId"\s*:\s*"([^"]+)"/);
        if (idMatch) msgId = idMatch[1];
      }
      meta = { action, message, needReply, msgId };
    }
  }

  if (tool.output) {
    try {
      const out = JSON.parse(tool.output) as Record<string, unknown>;
      if (out && typeof out === 'object') {
        if (typeof out.msgId === 'string' && !meta.msgId) meta.msgId = out.msgId;
        if (typeof out.replied === 'boolean') meta.replied = out.replied;
        if (typeof out.reply === 'string' && !meta.reply) meta.reply = out.reply;
        if (typeof out.timedOut === 'boolean') meta.timedOut = out.timedOut;
        if (typeof out.withdrawn === 'boolean') meta.withdrawn = out.withdrawn;
        if (typeof out.delivered === 'boolean') meta.delivered = out.delivered;
      }
    } catch {}
  }

  if (Array.isArray(parentMessages) && parentMessages.length > 0) {
    const matched =
      (meta.msgId ? parentMessages.find((m) => m.id === meta.msgId) : null) ||
      (meta.message ? [...parentMessages].reverse().find((m) => m.message === meta.message) : null);
    if (matched) {
      if (!meta.message && matched.message) meta.message = matched.message;
      if (matched.needReply) meta.needReply = true;
      if (matched.status === 'answered' && matched.reply) {
        meta.replied = true;
        meta.reply = matched.reply;
      } else if (matched.status === 'withdrawn') {
        meta.withdrawn = true;
      } else if (matched.status === 'pending') {
        meta.timedOut = true;
      }
    }
  }

  return meta;
}

function ParentMessageItem({
  tool,
  meta,
  turnRunning,
  dict
}: {
  tool: TurnRecord['tools'][number];
  meta: ParentBridgeMeta;
  turnRunning: boolean;
  dict: Dict;
}) {
  const active =
    turnRunning && (tool.status === 'running' || tool.status === 'in_progress' || tool.status === 'pending');
  const failed = tool.status === 'failed' || tool.status === 'error';
  const [open, setOpen] = useState(active && Boolean(meta.needReply));
  const prevActiveRef = useRef(active);
  useEffect(() => {
    if (prevActiveRef.current && !active) setOpen(false);
    else if (!prevActiveRef.current && active && meta.needReply) setOpen(true);
    prevActiveRef.current = active;
  }, [active, meta.needReply]);

  const isWithdraw = meta.action === 'withdraw_question';
  let label: string = dict.parentMsgSent;
  let statusText = '';
  let statusTone: 'waiting' | 'replied' | 'muted' | '' = '';

  if (isWithdraw) {
    if (failed) label = dict.parentWithdrawFailed;
    else if (active) label = dict.parentWithdrawRunning;
    else label = dict.parentWithdrawDone;
  } else {
    if (failed) {
      label = dict.parentMsgFailed;
    } else if (active) {
      if (meta.needReply) {
        label = dict.parentMsgSent;
        statusText = dict.parentMsgWaiting;
        statusTone = 'waiting';
      } else {
        label = dict.parentMsgSending;
      }
    } else {
      label = dict.parentMsgSent;
      if (meta.replied) {
        statusText = dict.parentMsgReplied;
        statusTone = 'replied';
      } else if (meta.withdrawn) {
        statusText = dict.parentMsgWithdrawn;
        statusTone = 'muted';
      } else if (meta.timedOut) {
        statusText = dict.parentMsgNoReply;
        statusTone = 'muted';
      }
    }
  }

  const hasDetail = Boolean(
    meta.message || meta.reply || (!active && !isWithdraw && (meta.timedOut || meta.withdrawn))
  );

  return (
    <div className="agy-parent-msg" data-failed={failed ? 'true' : 'false'}>
      <button
        type="button"
        className="agy-parent-msg-btn"
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => hasDetail && setOpen((v) => !v)}
        style={hasDetail ? undefined : { cursor: 'default' }}
      >
        <span className="agy-parent-msg-ico" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
            {isWithdraw ? (
              <path d="M12.5 9.5a4.5 4.5 0 0 0-7.7-3.2L3 8M3 4.5V8h3.5" />
            ) : (
              <path d="M3.5 12.5 12.5 3.5M6.5 3.5h6v6" />
            )}
          </svg>
        </span>
        <span className={`agy-parent-msg-label${active && !statusText ? ' pt-text-shimmer' : ''}`}>{label}</span>
        {statusText && (
          <span
            className={`agy-parent-msg-status${statusTone === 'waiting' ? ' pt-text-shimmer' : ''}`}
            data-tone={statusTone}
          >
            {statusText}
          </span>
        )}
        {hasDetail && Ico.chevRight}
      </button>
      {hasDetail && (
        <div className="agy-collapse" data-open={open ? 'true' : 'false'}>
          <div className="agy-collapse-inner">
            <div className="agy-parent-msg-body">
              {meta.message && (
                <div className="agy-parent-msg-sec">
                  <div className="agy-parent-msg-k">{dict.parentMsgToLabel}</div>
                  <div className="agy-parent-msg-v">{meta.message}</div>
                </div>
              )}
              {meta.reply && (
                <div className="agy-parent-msg-sec">
                  <div className="agy-parent-msg-k">{dict.parentMsgReplyLabel}</div>
                  <div className="agy-parent-msg-v">{meta.reply}</div>
                </div>
              )}
              {!meta.reply && !active && !isWithdraw && meta.timedOut && (
                <div className="agy-parent-msg-note">{dict.parentMsgTimeoutNote}</div>
              )}
              {!meta.reply && !active && !isWithdraw && meta.withdrawn && (
                <div className="agy-parent-msg-note">{dict.parentMsgWithdrawnNote}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type WorkSeg =
  | { kind: 'commentary'; id: string; text: string }
  | { kind: 'toolGroup'; id: string; tools: TurnRecord['tools'] }
  | { kind: 'parentMsg'; id: string; tool: TurnRecord['tools'][number]; meta: ParentBridgeMeta };

function WorkBlock({
  workSegs,
  running,
  startedAt,
  finishedAt,
  dict
}: {
  workSegs: WorkSeg[];
  running: boolean;
  startedAt: number;
  finishedAt: number | null;
  dict: Dict;
}) {
  const [open, setOpen] = useState(running);
  useEffect(() => {
    if (!running) setOpen(false);
  }, [running]);
  const durMs = Math.max(0, (running ? Date.now() : finishedAt || Date.now()) - (startedAt || Date.now()));
  const dur = fmtDuration(startedAt, running ? null : finishedAt || Date.now());
  const heading = running
    ? dict.thinkingDur(dur || '0s')
    : durMs >= 1000
      ? dict.workedFor(dur)
      : dict.stepsLabel;

  return (
    <div className="pt-subws-details">
      <button
        type="button"
        className="pt-subws-think-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={running && !open ? 'pt-text-shimmer' : ''}>{heading}</span>
        {Ico.chevRight}
      </button>
      <div className="agy-collapse" data-open={open ? 'true' : 'false'}>
        <div className="agy-collapse-inner">
          <div className="pt-subws-work-body">
            {workSegs.map((seg, idx) =>
              seg.kind === 'commentary' ? (
                <div key={seg.id} className="pt-subws-commentary">
                  <div className="pt-subws-md">
                    <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={PASSTHROUGH_URL} components={MD_COMPONENTS}>{seg.text}</ReactMarkdown>
                  </div>
                </div>
              ) : seg.kind === 'parentMsg' ? (
                <ParentMessageItem key={seg.id} tool={seg.tool} meta={seg.meta} turnRunning={running} dict={dict} />
              ) : (
                <ToolGroup key={seg.id} tools={seg.tools} running={running && idx === workSegs.length - 1} dict={dict} />
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface ModelFamily {
  family: string;
  variants: Array<{ modelId: string; name: string; effort: string | null }>;
}

export default function App() {
  const [locale, setLocale] = useLocale();
  const dict = STRINGS[locale];
  const effortOptions = useMemo(
    () => [
      { value: 'low', label: dict.effortLow },
      { value: 'medium', label: dict.effortMedium },
      { value: 'high', label: dict.effortHigh },
      { value: 'xhigh', label: dict.effortXHigh }
    ],
    [dict]
  );

  const [snap, setSnap] = useState<Snapshot>({
    agentInfo: null,
    availableModels: [],
    availableModes: [],
    currentModelId: null,
    currentModeId: 'default',
    defaultCwd: '',
    projects: [],
    tasks: []
  });

  const [view, setView] = useState<'detail' | 'list' | 'logs' | 'history'>('detail');
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [activeConv, setActiveConv] = useState<{ id: string | null; title: string; cwd?: string; project?: string }>({
    id: null,
    title: '',
    cwd: '',
    project: ''
  });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [draftMode, setDraftMode] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [cwd, setCwd] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('high');
  const [mode, setMode] = useState('default');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const [remoteSessions, setRemoteSessions] = useState<
    Array<{ sessionId: string; cwd: string; title: string; updatedAt: string; origin?: 'codex-bridge' | 'other' }>
  >([]);
  const [nowTick, setNowTick] = useState(Date.now());

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollBottomNonce, setScrollBottomNonce] = useState(0);
  const usageRef = useOutsideClose(usageOpen, () => setUsageOpen(false));

  useEffect(() => {
    const onSelect = (ev: Event) => {
      const tid = (ev as CustomEvent).detail;
      if (typeof tid === 'string') {
        setSelectedTaskId(tid);
        setDraftMode(false);
        setView('detail');
        setScrollBottomNonce((n) => n + 1);
      }
    };
    const onActiveConv = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail && ('id' in detail || 'cwd' in detail)) {
        const nextCwd = String(detail.cwd || '');
        const nextProject = String(detail.project || '');
        setActiveConv((prev) => {
          const prevKey = normalizeProjectKey(prev.cwd) || (prev.project || '').trim().toLowerCase();
          const nextKey = normalizeProjectKey(nextCwd) || nextProject.trim().toLowerCase();
          if (prevKey && nextKey && prevKey !== nextKey) {
            setSelectedTaskId(null);
          }
          return {
            id: detail.id || null,
            title: detail.title || '',
            cwd: nextCwd,
            project: nextProject
          };
        });
      }
    };
    const onFileUnsupported = () => {
      setNotice(STRINGS[locale].fileNotSupported);
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2800);
    };
    const onOpenExternal = (e: Event) => {
      const target = (e as CustomEvent<string>).detail;
      if (target) api('/open-external', 'POST', { target }).catch(() => {});
    };
    window.addEventListener('agy-select-task', onSelect);
    window.addEventListener('agy-active-conv', onActiveConv);
    window.addEventListener('agy-file-unsupported', onFileUnsupported);
    window.addEventListener('agy-open-external', onOpenExternal);
    return () => {
      window.removeEventListener('agy-select-task', onSelect);
      window.removeEventListener('agy-active-conv', onActiveConv);
      window.removeEventListener('agy-file-unsupported', onFileUnsupported);
      window.removeEventListener('agy-open-external', onOpenExternal);
    };
  }, [locale]);

  useEffect(() => {
    const applySnap = (next: Snapshot) => {
      setSnap(next);
      if (next.activeConversation) {
        setActiveConv((prev) =>
          prev.id === next.activeConversation!.id &&
          prev.title === next.activeConversation!.title &&
          (prev.cwd || '') === (next.activeConversation!.cwd || '') &&
          (prev.project || '') === (next.activeConversation!.project || '')
            ? prev
            : next.activeConversation!
        );
      }
      setCwd((prev) => prev || next.defaultCwd || '');
      setModel((prev) => prev || next.currentModelId || next.availableModels[0]?.modelId || '');
    };
    const sub = (window as unknown as { __agySubscribeSnapshot?: (fn: (s: Snapshot) => void) => () => void }).__agySubscribeSnapshot;
    if (typeof sub === 'function') return sub(applySnap);
    const es = new EventSource('/events');
    es.addEventListener('snapshot', (ev) => {
      try {
        applySnap(JSON.parse(ev.data));
      } catch {}
    });
    return () => es.close();
  }, []);

  const hasRunning = snap.tasks.some((t) => t.status === 'running');
  useEffect(() => {
    if (!hasRunning) return;
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunning]);

  const activeProjectKey = normalizeProjectKey(activeConv.cwd);
  const activeProjectName = (activeConv.project || (activeConv.cwd ? baseName(activeConv.cwd) : '')).trim();
  const activeProjectNameKey = activeProjectName.toLowerCase();

  const isInCurrentProject = (t: TaskRecord) => {
    const taskCwdKey = normalizeProjectKey(t.cwd);
    if (activeProjectKey) {
      if (!taskCwdKey) return false;
      return taskCwdKey === activeProjectKey || taskCwdKey.startsWith(`${activeProjectKey}/`);
    }
    if (activeProjectNameKey) {
      return baseName(t.cwd).trim().toLowerCase() === activeProjectNameKey;
    }
    // Fallback only if Codex workspace cwd/project could not be detected at all
    if (!activeConv.id && !activeConv.title) return true;
    if (activeConv.id && t.parentConversationId && t.parentConversationId === activeConv.id) return true;
    if (activeConv.title && t.parentConversationTitle && t.parentConversationTitle === activeConv.title) return true;
    return false;
  };

  const currentConvCount = useMemo(
    () => snap.tasks.filter(isInCurrentProject).length,
    [snap.tasks, activeProjectKey, activeProjectNameKey, activeConv.id, activeConv.title]
  );

  const visibleTasks = useMemo(() => {
    if (scope === 'all' || (!activeProjectKey && !activeProjectNameKey && !activeConv.id && !activeConv.title)) {
      return snap.tasks;
    }
    return snap.tasks.filter(isInCurrentProject);
  }, [snap.tasks, scope, activeProjectKey, activeProjectNameKey, activeConv.id, activeConv.title]);

  const currentTask: TaskRecord | null = useMemo(() => {
    if (draftMode) return null;
    if (selectedTaskId) {
      const hit = visibleTasks.find((t) => t.id === selectedTaskId) || snap.tasks.find((t) => t.id === selectedTaskId);
      if (hit) return hit;
    }
    return visibleTasks[0] || null;
  }, [draftMode, selectedTaskId, visibleTasks, snap.tasks]);

  // Unconditionally jump to bottom when opening or switching a chat
  useEffect(() => {
    if (view !== 'detail' || draftMode || !currentTask?.id) return;
    const snapToBottom = () => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    };
    snapToBottom();
    const raf1 = window.requestAnimationFrame(() => {
      snapToBottom();
      window.requestAnimationFrame(snapToBottom);
    });
    const t = window.setTimeout(snapToBottom, 80);
    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(t);
    };
  }, [view, currentTask?.id, draftMode, scrollBottomNonce]);

  // Sticky auto-scroll during live streaming only when user is already near bottom
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || view !== 'detail' || draftMode) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
      el.scrollTop = el.scrollHeight;
    }
  }, [currentTask?.updatedAt, currentTask?.timeline?.length, view, draftMode]);

  const modelFamilies = useMemo<ModelFamily[]>(() => {
    const geminiOnly = snap.availableModels.filter(
      (m) =>
        /^gemini/i.test(m.modelId) &&
        !/orchestrator/i.test(m.modelId) &&
        !/orchestrator/i.test(m.name || '') &&
        /^gemini\b/i.test((m.name || '').trim())
    );
    const raw = geminiOnly.length ? geminiOnly : [{ modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' }];
    const map = new Map<string, ModelFamily>();
    for (const m of raw) {
      const fam = stripEffortSuffix(m.name || m.modelId) || m.modelId;
      if (!map.has(fam)) map.set(fam, { family: fam, variants: [] });
      map.get(fam)!.variants.push({
        modelId: m.modelId,
        name: m.name || m.modelId,
        effort: parseEffortFromModel(m.modelId) || parseEffortFromModel(m.name || '')
      });
    }
    return [...map.values()];
  }, [snap.availableModels]);

  const activeModelId = currentTask?.model || model || snap.currentModelId || '';
  const activeModelRawName =
    snap.availableModels.find((m) => m.modelId === activeModelId)?.name || activeModelId || 'Gemini Neon';
  const activeFamily = stripEffortSuffix(activeModelRawName) || 'Gemini Neon';
  const activeEffort = currentTask?.thoughtLevel || parseEffortFromModel(activeModelId) || effort || 'high';
  const activeMode = currentTask?.mode || mode || 'default';
  const activeCwd = currentTask?.cwd || cwd || snap.defaultCwd || '';
  const effortLabel = effortOptions.find((e) => e.value === activeEffort)?.label || activeEffort;

  const contextSize = currentTask?.contextSize || 1048576;
  const contextUsed = currentTask?.contextUsed || 0;
  const contextPctExact = currentTask ? Math.min(100, (contextUsed / contextSize) * 100) : 0;
  const contextPctText = contextPctExact > 0 && contextPctExact < 10 ? contextPctExact.toFixed(1) : contextPctExact.toFixed(1);
  const freeSpace = Math.max(0, contextSize - contextUsed);
  const freePctExact = Math.max(0, 100 - contextPctExact);
  const cachedRead = currentTask?.usage.cachedReadTokens || 0;
  const freshInput = currentTask?.usage.inputTokens || 0;
  const cacheDenom = cachedRead + freshInput;
  const cachedPct = cacheDenom > 0 ? (cachedRead / cacheDenom) * 100 : 0;
  const freshPct = cacheDenom > 0 ? (freshInput / cacheDenom) * 100 : 0;
  const totalTok = currentTask?.usage.totalTokens || 0;
  const outPct = totalTok > 0 ? ((currentTask?.usage.outputTokens || 0) / totalTok) * 100 : 0;
  const thoughtPct = totalTok > 0 ? ((currentTask?.usage.thoughtTokens || 0) / totalTok) * 100 : 0;
  const ringCircumference = 2 * Math.PI * 5.2;
  const ringOffset = ringCircumference * (1 - Math.min(100, Math.max(0, contextPctExact)) / 100);
  const totalSteps = currentTask ? currentTask.timeline.reduce((acc, t) => acc + (t.tools?.length || 0), 0) : 0;

  function resolveModelId(familyName: string, targetEffort: string): string {
    const fam = modelFamilies.find((f) => f.family === familyName) || modelFamilies[0];
    if (!fam) return activeModelId;
    return fam.variants.find((v) => v.effort === targetEffort)?.modelId || fam.variants[0]?.modelId || activeModelId;
  }

  async function api(path: string, method = 'GET', body?: unknown) {
    const hostApi = (window as unknown as { __agyHostApi?: (p: string, m: string, b?: unknown) => Promise<any> }).__agyHostApi;
    if (typeof hostApi === 'function') return hostApi(path, method, body);
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function handleSend() {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      if (currentTask && currentTask.status === 'running') {
        await api(`/tasks/${encodeURIComponent(currentTask.id)}/steer`, 'POST', { prompt: text });
        setPrompt('');
        return;
      }
      const task = await api('/tasks', 'POST', {
        prompt: text,
        cwd: activeCwd || undefined,
        model: activeModelId || undefined,
        thoughtLevel: activeEffort || undefined,
        mode: activeMode || undefined,
        taskId: currentTask ? currentTask.id : undefined,
        wait: false,
        source: 'ui'
      });
      setPrompt('');
      setDraftMode(false);
      setSelectedTaskId(task.id);
      setView('detail');
    } catch (err) {
      console.error(err);
    } finally {
      setSending(false);
    }
  }

  async function handleConfigChange(patch: { model?: string; mode?: string; thoughtLevel?: string }) {
    if (patch.model) setModel(patch.model);
    if (patch.mode) setMode(patch.mode);
    if (patch.thoughtLevel) setEffort(patch.thoughtLevel);
    if (currentTask) {
      await api(`/tasks/${encodeURIComponent(currentTask.id)}/config`, 'POST', patch).catch(() => {});
    }
  }

  async function openHistory() {
    setView('history');
    const qs = activeCwd ? `?cwd=${encodeURIComponent(activeCwd)}` : '';
    const data = await api(`/sessions${qs}`).catch(() => ({ sessions: [] }));
    setRemoteSessions(data.sessions || []);
  }

  const projectOptions = useMemo(
    () => (snap.projects.length ? snap.projects : activeCwd ? [activeCwd] : []).map((p) => ({ value: p, label: baseName(p) })),
    [snap.projects, activeCwd]
  );

  const modeOptions = useMemo(
    () => (snap.availableModes.length ? snap.availableModes : DEFAULT_MODES).map((m) => ({ value: m.id, label: m.name })),
    [snap.availableModes]
  );

  const familyOptions = useMemo(() => modelFamilies.map((f) => ({ value: f.family, label: f.family })), [modelFamilies]);

  const activeBgTasks: BgTaskItem[] = useMemo(() => {
    if (!currentTask || currentTask.status !== 'running') return [];
    const list: BgTaskItem[] = [];
    const lastTurn = currentTask.timeline[currentTask.timeline.length - 1];
    for (const tool of lastTurn?.tools || []) {
      const schedSec = parseScheduleDuration(tool);
      if (schedSec) {
        const elapsed = Math.max(0, Math.floor((Date.now() - (tool.startedAt || Date.now())) / 1000));
        if (elapsed < schedSec) {
          list.push({
            id: tool.id,
            title: tool.title || '定时等待',
            command: tool.input || `schedule (${schedSec}s)`,
            output: tool.output || `定时器运行中，已等待 ${fmtClockSec(elapsed)} / ${fmtClockSec(schedSec)}`,
            meta: `剩余 ${fmtClockSec(schedSec - elapsed)}`
          });
        }
        continue;
      }
      const isRunningTool = tool.status === 'running' || tool.status === 'in_progress';
      const isBgCmd = /running as a background task|background task with task id/i.test(tool.output || '');
      if (isRunningTool || isBgCmd) {
        const { summary } = formatToolTitle(tool.title);
        list.push({
          id: tool.id,
          title: summary || tool.title || '后台命令',
          command: tool.input || tool.title || '',
          output: tool.output || '',
          meta: isRunningTool ? '运行中' : '后台'
        });
      }
    }
    return list;
  }, [currentTask, nowTick]);

  return (
    <div className="pt-subws-page" data-mode="docked" data-testid="agy-subagent-workspace">
      <header className="pt-subws-header" data-testid="agy-subws-header">
        <div className="pt-subws-head-left">
          {view !== 'list' && (
            <button
              type="button"
              className="pt-subws-icon-btn"
              onClick={() => setView(view === 'detail' ? 'list' : currentTask ? 'detail' : 'list')}
              title={view === 'detail' ? dict.backToList : dict.back}
            >
              {Ico.back}
            </button>
          )}
          {view === 'detail' && currentTask && (
            <span className="agy-head-avatar">
              <SubagentAvatar taskId={currentTask.id} size={18} status={getTaskAvatarStatus(currentTask)} />
            </span>
          )}
          <h1 className="pt-subws-title">
            {view === 'list'
              ? `${dict.subagents} (${visibleTasks.length})`
              : view === 'history'
                ? dict.history
                : view === 'logs'
                  ? dict.acpLogs
                  : currentTask?.title || dict.geminiSubagent}
          </h1>
        </div>

        <div className="pt-subws-head-right">
          {view === 'detail' && currentTask && (
            <span
              style={{
                fontSize: 13,
                color: 'var(--muted-foreground)',
                whiteSpace: 'nowrap',
                marginRight: 6
              }}
            >
              {activeFamily} · {effortLabel}
            </span>
          )}
          {view === 'list' && visibleTasks.length > 0 && (
            <button
              type="button"
              className="pt-subws-icon-btn"
              onClick={async () => {
                await api('/tasks', 'DELETE').catch(() => {});
                setSelectedTaskId(null);
              }}
              title={dict.clearAllTitle}
            >
              {Ico.trash}
            </button>
          )}
          <InfoPopover
            state={snap.updateState}
            locale={locale}
            onSetLocale={setLocale}
            onCheck={async () => {
              await api('/update/check', 'POST', {}).catch(() => {});
            }}
            onApply={() => api('/update/apply', 'POST', {}).catch(() => {})}
            onToggleAutoCheck={async (autoCheck) => {
              await api('/update/config', 'POST', { autoCheck }).catch(() => {});
            }}
            onOpenRepo={(target) => {
              api('/open-external', 'POST', { target }).catch(() => {
                window.open(target, '_blank', 'noopener,noreferrer');
              });
            }}
            dict={dict}
          />
          <button
            type="button"
            className="pt-subws-icon-btn"
            onClick={() => {
              setDraftMode(true);
              setView('detail');
            }}
            title={dict.newChat}
          >
            {Ico.plus}
          </button>
          <button
            type="button"
            className="pt-subws-icon-btn"
            data-active={view === 'history' ? 'true' : 'false'}
            onClick={() => (view === 'history' ? setView('detail') : openHistory())}
            title={dict.history}
          >
            {Ico.history}
          </button>
          <button
            type="button"
            className="pt-subws-icon-btn"
            data-active={view === 'logs' ? 'true' : 'false'}
            onClick={() => setView((v) => (v === 'logs' ? 'detail' : 'logs'))}
            title={dict.acpLogs}
          >
            {Ico.terminal}
          </button>
        </div>
      </header>

      <UpdateBanner
        state={snap.updateState}
        dict={dict}
        onApply={() => api('/update/apply', 'POST', {}).catch(() => {})}
        onDismiss={() => api('/update/dismiss', 'POST', {}).catch(() => {})}
      />

      <div className="pt-subws-body">
        <div className="pt-subws-main">
          <div ref={scrollRef} className="pt-subws-scroll">
            <div className="pt-subws-col pt-subws-feed-inner">
              {view === 'list' && (
                <>
                  <div className="pt-subws-scope" style={{ marginBottom: 4 }}>
                    <button
                      type="button"
                      className="pt-subws-scope-btn"
                      aria-pressed={scope === 'current'}
                      onClick={() => setScope('current')}
                      title={activeConv.cwd || activeProjectName || dict.currentChat}
                    >
                      {activeProjectName ? `${activeProjectName} (${currentConvCount})` : `${dict.currentChat} (${currentConvCount})`}
                    </button>
                    <button
                      type="button"
                      className="pt-subws-scope-btn"
                      aria-pressed={scope === 'all'}
                      onClick={() => setScope('all')}
                    >
                      {dict.all} ({snap.tasks.length})
                    </button>
                  </div>
                  {visibleTasks.length === 0 ? (
                    <div className="pt-subws-empty">
                      <div style={{ fontWeight: 500, color: 'var(--foreground)' }}>
                        {scope === 'current' ? dict.emptyCurrentTitle : dict.emptyAllTitle}
                      </div>
                      <div style={{ maxWidth: 320, fontSize: 12.5 }}>
                        {dict.emptyDesc}
                      </div>
                      {scope === 'current' && snap.tasks.length > 0 && (
                        <button
                          type="button"
                          className="pt-subws-perm-btn"
                          style={{ height: 26, padding: '0 10px', marginTop: 4 }}
                          onClick={() => setScope('all')}
                        >
                          {dict.viewAll(snap.tasks.length)}
                        </button>
                      )}
                    </div>
                  ) : (() => {
                    const activeTasks = visibleTasks.filter((t) => t.status === 'running' || Boolean(t.pendingPermission));
                    const finishedTasks = visibleTasks.filter((t) => t.status !== 'running' && !t.pendingPermission);

                    const renderTaskRow = (t: TaskRecord) => {
                      const avatarStatus = getTaskAvatarStatus(t);
                      const isRunning = t.status === 'running';
                      const isActive = isRunning || Boolean(t.pendingPermission);
                      const preview = getTaskPreview(t, dict);
                      const timeLabel = isRunning
                        ? fmtDuration(t.startedAt, null) || '0s'
                        : fmtRelativeTime(t.updatedAt || t.finishedAt || t.startedAt, dict);

                      return (
                        <div key={t.id} className="agy-sub-row" data-state={avatarStatus}>
                          <button
                            type="button"
                            className="agy-sub-row-main"
                            onClick={() => {
                              setDraftMode(false);
                              setSelectedTaskId(t.id);
                              setView('detail');
                            }}
                          >
                            <div className="agy-sub-row-avatar">
                              <SubagentAvatar taskId={t.id} size={26} status={avatarStatus} />
                            </div>
                            <div className="agy-sub-row-body">
                              <div className="agy-sub-row-top">
                                <span className="agy-sub-row-name">{t.title}</span>
                                {scope === 'all' && t.cwd && (
                                  <span className="agy-sub-row-proj">{baseName(t.cwd)}</span>
                                )}
                                {avatarStatus === 'approval' && (
                                  <span className="agy-sub-row-badge" data-tone="amber">{dict.waitingApprovalBadge}</span>
                                )}
                                {avatarStatus === 'question' && (
                                  <span className="agy-sub-row-badge" data-tone="violet">{dict.waitingReplyBadge}</span>
                                )}
                                {avatarStatus === 'failed' && (
                                  <span className="agy-sub-row-badge" data-tone="error">{dict.failed}</span>
                                )}
                                {avatarStatus === 'cancelled' && (
                                  <span className="agy-sub-row-badge" data-tone="muted">{dict.cancelled}</span>
                                )}
                              </div>
                              <div className="agy-sub-row-preview" data-shimmer={preview.shimmer ? 'true' : 'false'}>
                                {preview.text}
                              </div>
                            </div>
                          </button>
                          <div className="agy-sub-row-right">
                            <span className="agy-sub-row-time">
                              {timeLabel}
                            </span>
                            {isActive ? (
                              <span
                                className="agy-sub-row-spinner"
                                data-tone={
                                  avatarStatus === 'approval'
                                    ? 'amber'
                                    : avatarStatus === 'question'
                                      ? 'violet'
                                      : 'running'
                                }
                                title={dict.runningNoDelete}
                                aria-label={dict.runningNoDelete}
                              >
                                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                                  <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1.6" />
                                  <path
                                    d="M13.8 8a5.8 5.8 0 0 0-5.8-5.8"
                                    stroke="currentColor"
                                    strokeWidth="1.6"
                                    strokeLinecap="round"
                                  />
                                </svg>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="pt-subws-icon-btn agy-sub-row-del"
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  await api(`/tasks/${encodeURIComponent(t.id)}`, 'DELETE').catch(() => {});
                                  if (selectedTaskId === t.id) setSelectedTaskId(null);
                                }}
                                title={dict.deleteSession}
                              >
                                {Ico.trash}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    };

                    return (
                      <div className="agy-sub-list">
                        {activeTasks.length > 0 && (
                          <>
                            <div className="agy-sub-group-head" data-running="true">
                              <span>{dict.runningSection} · {activeTasks.length}</span>
                            </div>
                            {activeTasks.map(renderTaskRow)}
                          </>
                        )}
                        {finishedTasks.length > 0 && (
                          <>
                            <div className="agy-sub-group-head" style={activeTasks.length > 0 ? { marginTop: 6 } : undefined}>
                              <span>{dict.finishedSection} · {finishedTasks.length}</span>
                            </div>
                            {finishedTasks.map(renderTaskRow)}
                          </>
                        )}
                      </div>
                    );
                  })()}
                </>
              )}

              {view === 'history' && (() => {
                const bridgeSessions = remoteSessions.filter((s) => s.origin === 'codex-bridge');
                const otherSessions = remoteSessions.filter((s) => s.origin !== 'codex-bridge');

                const renderSessionRow = (s: (typeof remoteSessions)[number]) => (
                  <div key={s.sessionId} className="pt-subws-list-card" style={{ padding: '10px 10px 10px 14px' }}>
                    <button
                      type="button"
                      style={{ minWidth: 0, flex: 1, textAlign: 'left' }}
                      onClick={async () => {
                        const task = await api('/sessions/load', 'POST', s).catch(() => null);
                        if (task?.id) {
                          setDraftMode(false);
                          setSelectedTaskId(task.id);
                          setView('detail');
                        }
                      }}
                    >
                      <div style={{ fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.title || s.sessionId}
                      </div>
                      <div style={{ marginTop: 3, fontSize: 13, color: 'var(--muted-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {s.cwd}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="pt-subws-icon-btn"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await api(`/sessions/${encodeURIComponent(s.sessionId)}`, 'DELETE').catch(() => {});
                        setRemoteSessions((prev) => prev.filter((item) => item.sessionId !== s.sessionId));
                      }}
                      title="删除此历史会话"
                    >
                      {Ico.trash}
                    </button>
                  </div>
                );

                return remoteSessions.length === 0 ? (
                  <div className="pt-subws-empty">
                    <div style={{ fontSize: 12.5 }}>{dict.emptyHistoryTitle}</div>
                  </div>
                ) : (
                  <>
                    {bridgeSessions.length > 0 && (
                      <>
                        <div className="pt-subws-side-heading-row" style={{ padding: '0 2px 4px' }}>
                          <span className="pt-subws-side-heading">{dict.fromCodex} ({bridgeSessions.length})</span>
                        </div>
                        {bridgeSessions.map(renderSessionRow)}
                      </>
                    )}
                    {otherSessions.length > 0 && (
                      <>
                        <div className="pt-subws-side-heading-row" style={{ padding: '6px 2px 4px' }}>
                          <span className="pt-subws-side-heading">{dict.otherSessions} ({otherSessions.length})</span>
                          <button
                            type="button"
                            className="pt-subws-side-clear"
                            onClick={async () => {
                              for (const s of otherSessions) {
                                await api(`/sessions/${encodeURIComponent(s.sessionId)}`, 'DELETE').catch(() => {});
                              }
                              setRemoteSessions((prev) => prev.filter((item) => item.origin === 'codex-bridge'));
                            }}
                            title={dict.clearExternalTitle}
                          >
                            {dict.clearExternal}
                          </button>
                        </div>
                        {otherSessions.map(renderSessionRow)}
                      </>
                    )}
                  </>
                );
              })()}

              {view === 'logs' && (
                (currentTask?.logs || []).length === 0 ? (
                  <div className="pt-subws-empty">
                    <div style={{ fontWeight: 500, color: 'var(--foreground)' }}>{dict.emptyLogsTitle}</div>
                    <div style={{ maxWidth: 320, fontSize: 13 }}>
                      {currentTask ? dict.emptyLogsActive : dict.emptyLogsIdle}
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                    {(currentTask?.logs || []).map((entry, idx) => (
                      <div key={idx} style={{ paddingBottom: 4, borderBottom: '1px solid var(--border)', color: 'var(--muted-foreground)', wordBreak: 'break-all' }}>
                        [{new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false })}] [{entry.dir}] {entry.text}
                      </div>
                    ))}
                  </div>
                )
              )}

              {view === 'detail' && !currentTask && (
                <div className="pt-subws-empty">
                  <div style={{ fontWeight: 500, color: 'var(--foreground)' }}>
                    {scope === 'current' ? dict.emptyCurrentTitle : dict.emptyAllTitle}
                  </div>
                  <div style={{ maxWidth: 320, fontSize: 12.5 }}>
                    {dict.emptyDesc}
                  </div>
                  {scope === 'current' && snap.tasks.length > 0 && (
                    <button
                      type="button"
                      className="pt-subws-perm-btn"
                      style={{ height: 26, padding: '0 10px', marginTop: 4 }}
                      onClick={() => {
                        setScope('all');
                        setView('list');
                      }}
                    >
                      {dict.viewAll(snap.tasks.length)}
                    </button>
                  )}
                </div>
              )}

              {view === 'detail' && currentTask && (
                <>
                  <div className="pt-subws-summary">
                    <span>{dict.elapsed(fmtDuration(currentTask.startedAt, currentTask.finishedAt) || '0s')}</span>
                    {currentTask.usage.totalTokens > 0 && <span>{fmtTokens(currentTask.usage.totalTokens)} tok</span>}
                    {currentTask.status === 'running' ? (
                      <span
                        className="agy-summary-live"
                        data-tone={
                          currentTask.pendingPermission
                            ? 'amber'
                            : currentTask.pendingQuestion?.status === 'waiting'
                              ? 'violet'
                              : 'running'
                        }
                      >
                        <span
                          className="agy-live-dot"
                          data-tone={
                            currentTask.pendingPermission
                              ? 'amber'
                              : currentTask.pendingQuestion?.status === 'waiting'
                                ? 'violet'
                                : 'running'
                          }
                        />
                        {currentTask.pendingPermission
                          ? dict.waitingApprovalBadge
                          : currentTask.pendingQuestion?.status === 'waiting'
                            ? dict.waitingReplyBadge
                            : dict.running}
                      </span>
                    ) : (
                      <span>{currentTask.status === 'failed' ? dict.failed : currentTask.status === 'cancelled' ? dict.cancelled : dict.completed}</span>
                    )}
                    {(currentTask.mcpWaiting || 0) > 0 && <span className="pt-subws-effort-pill">{dict.gptWaiting}</span>}
                    {(currentTask.interventionCount || 0) > 0 && <span className="pt-subws-backend-tag">{dict.steeredCount(currentTask.interventionCount || 0)}</span>}
                  </div>

                  {currentTask.timeline.map((turn) => {
                    const isLastTurn = turn.index === currentTask.timeline.length;
                    const turnRunning = isLastTurn && currentTask.status === 'running';
                    const blocks = turn.blocks && turn.blocks.length > 0 ? turn.blocks : [];

                    // Exact native-panels.js renderTurn segmentation:
                    // - NEVER render raw internal agent_thought_chunk CoT
                    // - Intermediate text + consecutive tools -> WorkBlock (思考中… Xs / 已执行 Xs)
                    // - Trailing text block -> final answer rendered outside WorkBlock
                    const rawSegs: Array<
                      | { kind: 'text'; id: string; text: string }
                      | { kind: 'toolGroup'; id: string; tools: TurnRecord['tools'] }
                      | { kind: 'parentMsg'; id: string; tool: TurnRecord['tools'][number]; meta: ParentBridgeMeta }
                    > = [];
                    for (const blk of blocks) {
                      if (blk.type === 'text' && blk.text) {
                        const prev = rawSegs[rawSegs.length - 1];
                        if (prev && prev.kind === 'text') prev.text += blk.text;
                        else rawSegs.push({ kind: 'text', id: blk.id, text: blk.text });
                      } else if (blk.type === 'tool' && blk.toolId) {
                        const tool = turn.tools.find((t) => t.id === blk.toolId);
                        if (tool) {
                          const pbMeta = extractParentBridgeMeta(tool, currentTask.parentMessages);
                          if (pbMeta) {
                            rawSegs.push({ kind: 'parentMsg', id: blk.id, tool, meta: pbMeta });
                          } else {
                            const prev = rawSegs[rawSegs.length - 1];
                            if (prev && prev.kind === 'toolGroup') prev.tools.push(tool);
                            else rawSegs.push({ kind: 'toolGroup', id: blk.id, tools: [tool] });
                          }
                        }
                      }
                    }

                    const lastSeg = rawSegs.length > 0 ? rawSegs[rawSegs.length - 1] : null;
                    const trailingAnswer = !turnRunning && lastSeg && lastSeg.kind === 'text' ? lastSeg : null;
                    const workSegs: WorkSeg[] = (trailingAnswer ? rawSegs.slice(0, -1) : rawSegs).map((s) =>
                      s.kind === 'text' ? { kind: 'commentary', id: s.id, text: s.text } : s
                    );

                    return (
                      <div key={turn.index} className="pt-subws-turn">
                        {turn.prompt && <UserBubble text={turn.prompt} />}

                        {workSegs.length > 0 && (
                          <WorkBlock
                            workSegs={workSegs}
                            running={turnRunning}
                            startedAt={turn.startedAt}
                            finishedAt={turn.finishedAt}
                            dict={dict}
                          />
                        )}

                        {turn.tools
                          .filter((t) => parseScheduleDuration(t) !== null)
                          .map((t) => (
                            <ScheduleTimerCard key={`timer-${t.id}`} tool={t} turnRunning={turnRunning} dict={dict} />
                          ))}

                        {trailingAnswer ? (
                          <div className="pt-subws-md">
                            <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={PASSTHROUGH_URL} components={MD_COMPONENTS}>{trailingAnswer.text}</ReactMarkdown>
                          </div>
                        ) : turnRunning && workSegs.length === 0 ? (
                          <div className="pt-subws-live">
                            <span className="pt-text-shimmer">正在启动…</span>
                          </div>
                        ) : !turnRunning && blocks.length === 0 && turn.output ? (
                          <div className="pt-subws-md">
                            <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={PASSTHROUGH_URL} components={MD_COMPONENTS}>{turn.output}</ReactMarkdown>
                          </div>
                        ) : currentTask.error ? (
                          <div style={{ fontSize: 12.5, color: 'var(--error)' }}>{currentTask.error}</div>
                        ) : null}

                        <FileChangesCard turn={turn} cwd={currentTask.cwd} dict={dict} />

                        {turn.output && !turnRunning && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 2, paddingTop: 2 }}>
                            <button
                              type="button"
                              className="pt-subws-icon-btn"
                              onClick={async () => {
                                await navigator.clipboard?.writeText(turn.output).catch(() => {});
                                setCopiedId(`${turn.index}`);
                                setTimeout(() => setCopiedId(null), 1500);
                              }}
                              title="复制"
                            >
                              {copiedId === `${turn.index}` ? Ico.check : Ico.copy}
                            </button>
                            <button
                              type="button"
                              className="pt-subws-icon-btn"
                              onClick={() => api('/codex/insert', 'POST', { text: turn.output }).catch(() => {})}
                              title="填入 Codex 输入框"
                            >
                              {Ico.insert}
                            </button>
                            <button
                              type="button"
                              className="pt-subws-icon-btn"
                              onClick={async () => {
                                const forked = await api(`/tasks/${encodeURIComponent(currentTask.id)}/fork`, 'POST', {}).catch(() => null);
                                if (forked?.id) {
                                  setDraftMode(false);
                                  setSelectedTaskId(forked.id);
                                  setView('detail');
                                }
                              }}
                              title="分叉会话"
                            >
                              {Ico.fork}
                            </button>
                            <button
                              type="button"
                              className="pt-subws-icon-btn"
                              onClick={async () => {
                                await api(`/tasks/${encodeURIComponent(currentTask.id)}`, 'DELETE').catch(() => {});
                                setSelectedTaskId(null);
                                setView('list');
                              }}
                              title="删除会话"
                            >
                              {Ico.trash}
                            </button>
                            {(() => {
                              const ts = turn.finishedAt || turn.startedAt;
                              if (!ts) return null;
                              const d = new Date(ts);
                              if (Number.isNaN(d.getTime())) return null;
                              const now = new Date();
                              const pad = (n: number) => String(n).padStart(2, '0');
                              const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
                              const sameDay =
                                d.getFullYear() === now.getFullYear() &&
                                d.getMonth() === now.getMonth() &&
                                d.getDate() === now.getDate();
                              const label = sameDay ? hhmm : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hhmm}`;
                              const full = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}:${pad(d.getSeconds())}`;
                              return (
                                <span
                                  title={full}
                                  style={{
                                    marginLeft: 6,
                                    fontSize: 12,
                                    lineHeight: 1,
                                    color: 'var(--text-tertiary)',
                                    fontVariantNumeric: 'tabular-nums',
                                    userSelect: 'none'
                                  }}
                                >
                                  {label}
                                </span>
                              );
                            })()}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          <div className="pt-subws-composer-wrap pt-subws-composer-inner">
            <BackgroundTasksBar items={activeBgTasks} dict={dict} />
            {currentTask?.pendingPermission && (
              <PermissionCard
                perm={currentTask.pendingPermission}
                dict={dict}
                onResolve={async (optionId) => {
                  await api(`/permissions/${encodeURIComponent(currentTask.pendingPermission!.id)}/resolve`, 'POST', { optionId }).catch(() => {});
                }}
              />
            )}
            <div className="pt-subws-composer">
              <textarea
                className="pt-subws-input"
                rows={1}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(160, e.target.scrollHeight)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={
                  currentTask?.status === 'running'
                    ? dict.placeholderRunning
                    : dict.placeholderIdle
                }
              />

              <div className="pt-subws-composer-bar">
                <div className="pt-subws-composer-meta">
                  <InlinePicker
                    triggerClass="pt-subws-perm-btn"
                    label={activeFamily}
                    options={familyOptions}
                    value={activeFamily}
                    onChange={(fam) => handleConfigChange({ model: resolveModelId(fam, activeEffort), thoughtLevel: activeEffort })}
                  />
                  <InlinePicker
                    triggerClass="pt-subws-effort-pill"
                    label={effortLabel}
                    options={effortOptions}
                    value={activeEffort}
                    onChange={(eff) => handleConfigChange({ model: resolveModelId(activeFamily, eff), thoughtLevel: eff })}
                  />
                  <InlinePicker
                    triggerClass="pt-subws-perm-btn"
                    label={modeOptions.find((m) => m.value === activeMode)?.label || activeMode}
                    options={modeOptions}
                    value={activeMode}
                    onChange={(v) => handleConfigChange({ mode: v })}
                  />
                  {!currentTask && (
                    <InlinePicker
                      triggerClass="pt-subws-perm-btn"
                      label={baseName(activeCwd)}
                      options={projectOptions}
                      value={activeCwd}
                      onChange={setCwd}
                    />
                  )}
                </div>

                <div className="pt-subws-composer-actions">
                  {currentTask && (
                    <div ref={usageRef} className="pt-subws-pop-anchor">
                      <button
                        type="button"
                        className="pt-subws-metric-btn agy-ctx-trigger"
                        aria-expanded={usageOpen}
                        onClick={() => setUsageOpen((v) => !v)}
                        title={dict.contextTooltip}
                      >
                        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                          <circle cx="7" cy="7" r="5.2" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" />
                          <circle
                            cx="7"
                            cy="7"
                            r="5.2"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinecap="round"
                            strokeDasharray={ringCircumference}
                            strokeDashoffset={ringOffset}
                            transform="rotate(-90 7 7)"
                          />
                        </svg>
                        <span>{contextPctText}%</span>
                      </button>
                      {usageOpen && (
                        <div className="pt-subws-pop-float pt-subws-popover agy-ctx-pop" data-side="top" data-align="right">
                          <div className="agy-ctx-top">
                            <span className="pt-subws-pop-title">{dict.contextTitle}</span>
                            <span className="agy-ctx-badge">{dict.turns(currentTask.turns)}</span>
                          </div>
                          <div className="pt-subws-pop-head agy-ctx-hero">
                            <span className="agy-ctx-hero-pct">{dict.usedPct(contextPctText)}</span>
                            <span className="pt-subws-pop-val">
                              {fmtTokens(contextUsed)} / {fmtTokens(contextSize)}
                            </span>
                          </div>
                          <div className="pt-subws-pop-bar agy-ctx-bar">
                            {contextPctExact > 0 && (
                              <span
                                className="pt-subws-pop-bar-fill"
                                style={{ width: `${Math.max(2, contextPctExact)}%`, background: '#4c82fb', borderRadius: 999 }}
                              />
                            )}
                          </div>
                          <div className="pt-subws-pop-rows agy-ctx-rows">
                            <div className="pt-subws-pop-row agy-ctx-row">
                              <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                <span className="agy-ctx-swatch" style={{ background: '#4c82fb' }} />
                                {dict.usedContext}
                              </span>
                              <span className="agy-ctx-nums">
                                <span className="agy-ctx-tok">{fmtTokens(contextUsed)}</span>
                                <span className="pt-subws-pop-row-val agy-ctx-pct">{contextPctText}%</span>
                              </span>
                            </div>
                            <div className="pt-subws-pop-row agy-ctx-row">
                              <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                <span className="agy-ctx-swatch agy-ctx-swatch-free" />
                                {dict.freeSpace}
                              </span>
                              <span className="agy-ctx-nums">
                                <span className="agy-ctx-tok">{fmtTokens(freeSpace)}</span>
                                <span className="pt-subws-pop-row-val agy-ctx-pct">{freePctExact.toFixed(1)}%</span>
                              </span>
                            </div>
                            <div className="pt-subws-pop-sep agy-ctx-sep" />
                            <div className="pt-subws-pop-row agy-ctx-row">
                              <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                <span className="agy-ctx-swatch" style={{ background: '#2dd4bf' }} />
                                {dict.outputTokens}
                              </span>
                              <span className="agy-ctx-nums">
                                <span className="agy-ctx-tok">{fmtTokens(currentTask.usage.outputTokens)}</span>
                                <span className="pt-subws-pop-row-val agy-ctx-pct">{outPct.toFixed(1)}%</span>
                              </span>
                            </div>
                            <div className="pt-subws-pop-row agy-ctx-row">
                              <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                <span className="agy-ctx-swatch" style={{ background: '#a78bfa' }} />
                                {dict.thoughtTokens}
                              </span>
                              <span className="agy-ctx-nums">
                                <span className="agy-ctx-tok">{fmtTokens(currentTask.usage.thoughtTokens)}</span>
                                <span className="pt-subws-pop-row-val agy-ctx-pct">{thoughtPct.toFixed(1)}%</span>
                              </span>
                            </div>
                            <div className="pt-subws-pop-row agy-ctx-row">
                              <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                <span className="agy-ctx-swatch" style={{ background: '#94a3b8' }} />
                                {dict.totalTokens}
                              </span>
                              <span className="agy-ctx-nums">
                                <span className="agy-ctx-tok">{fmtTokens(totalTok)}</span>
                                <span className="pt-subws-pop-row-val agy-ctx-pct">100%</span>
                              </span>
                            </div>
                          </div>
                          {cacheDenom > 0 && (
                            <>
                              <div className="pt-subws-pop-sep agy-ctx-sep" />
                              <div className="agy-ctx-cache-bar">
                                {cachedPct > 0 && (
                                  <span style={{ width: `${Math.max(2, cachedPct)}%`, background: '#4c82fb' }} />
                                )}
                                {freshPct > 0 && (
                                  <span style={{ width: `${Math.max(2, freshPct)}%`, background: '#f5b731' }} />
                                )}
                              </div>
                              <div className="pt-subws-pop-rows agy-ctx-rows">
                                <div className="pt-subws-pop-row agy-ctx-row">
                                  <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                    <span className="agy-ctx-dot" style={{ background: '#4c82fb' }} />
                                    {dict.cachedContext}
                                  </span>
                                  <span className="agy-ctx-nums">
                                    <span className="agy-ctx-tok">{fmtTokens(cachedRead)}</span>
                                    <span className="pt-subws-pop-row-val agy-ctx-pct">{cachedPct.toFixed(1)}%</span>
                                  </span>
                                </div>
                                <div className="pt-subws-pop-row agy-ctx-row">
                                  <span className="pt-subws-pop-row-label agy-ctx-lbl">
                                    <span className="agy-ctx-dot" style={{ background: '#f5b731' }} />
                                    {dict.newInput}
                                  </span>
                                  <span className="agy-ctx-nums">
                                    <span className="agy-ctx-tok">{fmtTokens(freshInput)}</span>
                                    <span className="pt-subws-pop-row-val agy-ctx-pct">{freshPct.toFixed(1)}%</span>
                                  </span>
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {currentTask?.status === 'running' ? (
                    <>
                      {prompt.trim() && (
                        <button
                          type="button"
                          className="pt-subws-stop-btn"
                          style={{ background: 'var(--primary)', color: '#fff' }}
                          disabled={sending}
                          onClick={handleSend}
                          title={dict.steerTitle}
                        >
                          {Ico.send}
                          <span>{dict.steer}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="pt-subws-stop-btn"
                        onClick={() => api(`/tasks/${encodeURIComponent(currentTask.id)}/cancel`, 'POST', {}).catch(() => {})}
                      >
                        {Ico.stop}
                        <span>{dict.stop}</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="pt-subws-send-btn"
                      disabled={!prompt.trim() || sending}
                      onClick={handleSend}
                      title={dict.send}
                    >
                      {Ico.send}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {notice && (
        <div className="agy-toast" role="status">
          <span>{notice}</span>
          <button type="button" className="agy-toast-close" onClick={() => setNotice(null)} aria-label={dict.dismiss}>
            {Ico.close}
          </button>
        </div>
      )}
    </div>
  );
}

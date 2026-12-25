import React, { useMemo, useState } from 'react';

type TokenKind = 'plain' | 'key' | 'str' | 'num' | 'kw' | 'comment' | 'punct';
interface Token {
  kind: TokenKind;
  text: string;
}

const KW_SET = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break',
  'continue', 'default', 'try', 'catch', 'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface',
  'type', 'enum', 'import', 'export', 'from', 'as', 'async', 'await', 'yield', 'typeof', 'instanceof', 'in', 'of',
  'void', 'null', 'undefined', 'true', 'false', 'this', 'super', 'static', 'public', 'private', 'protected',
  'readonly', 'def', 'lambda', 'with', 'pass', 'raise', 'None', 'True', 'False', 'and', 'or', 'not', 'is',
  'elif', 'except', 'struct', 'fn', 'pub', 'mut', 'match', 'impl', 'use', 'mod', 'package', 'final', 'boolean',
  'int', 'long', 'double', 'float', 'String', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN'
]);

export function tryFormatJson(raw: string): { text: string; isJson: boolean } {
  const trimmed = raw.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return { text: raw, isJson: false };
  try {
    const parsed = JSON.parse(trimmed);
    return { text: JSON.stringify(parsed, null, 2), isJson: true };
  } catch {
    return { text: raw, isJson: false };
  }
}

export function tokenizeCode(code: string, lang?: string): Token[] {
  const isJson = (lang || '').toLowerCase() === 'json';
  const isPyOrSh = /^(py|python|sh|bash|zsh|shell|yaml|yml|toml)$/i.test(lang || '');
  const tokens: Token[] = [];
  let i = 0;
  const n = code.length;

  const push = (kind: TokenKind, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else tokens.push({ kind, text });
  };

  // Cap highlighting work on huge outputs (>24KB) to keep UI 60fps
  if (n > 24000) {
    return [{ kind: 'plain', text: code }];
  }

  while (i < n) {
    const ch = code[i];

    // Line comments // or #
    if (!isJson && ch === '/' && code[i + 1] === '/') {
      const end = code.indexOf('\n', i);
      const slice = end === -1 ? code.slice(i) : code.slice(i, end);
      push('comment', slice);
      i += slice.length;
      continue;
    }
    if (!isJson && isPyOrSh && ch === '#') {
      const end = code.indexOf('\n', i);
      const slice = end === -1 ? code.slice(i) : code.slice(i, end);
      push('comment', slice);
      i += slice.length;
      continue;
    }
    // Block comment /* ... */
    if (!isJson && ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const slice = end === -1 ? code.slice(i) : code.slice(i, end + 2);
      push('comment', slice);
      i += slice.length;
      continue;
    }

    // Strings ("...", '...', `...`)
    if (ch === '"' || (!isJson && (ch === "'" || ch === '`'))) {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (code[j] === '\\') {
          j += 2;
          continue;
        }
        if (code[j] === quote) {
          j++;
          break;
        }
        if (quote !== '`' && code[j] === '\n') break;
        j++;
      }
      const str = code.slice(i, j);
      // Detect JSON object key: string followed by optional whitespace and ':'
      let k = j;
      while (k < n && (code[k] === ' ' || code[k] === '\t')) k++;
      const isKey = quote === '"' && code[k] === ':';
      push(isKey ? 'key' : 'str', str);
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(code[i + 1] || '') && (i === 0 || /[\s,:\[({=]/.test(code[i - 1])))) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObB._eE+-]/.test(code[j])) j++;
      push('num', code.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / Keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      if (isJson) {
        push(word === 'true' || word === 'false' || word === 'null' ? 'num' : 'plain', word);
      } else if (KW_SET.has(word)) {
        push('kw', word);
      } else {
        push('plain', word);
      }
      i = j;
      continue;
    }

    // Punctuation
    if (/[{}\[\]():,;]/.test(ch)) {
      push('punct', ch);
      i++;
      continue;
    }

    push('plain', ch);
    i++;
  }

  return tokens;
}

export function HighlightedText({ code, lang }: { code: string; lang?: string }) {
  const tokens = useMemo(() => tokenizeCode(code, lang), [code, lang]);
  return (
    <>
      {tokens.map((t, idx) =>
        t.kind === 'plain' ? (
          <React.Fragment key={idx}>{t.text}</React.Fragment>
        ) : (
          <span key={idx} className={`agy-tok-${t.kind}`}>
            {t.text}
          </span>
        )
      )}
    </>
  );
}

export function CodeBlock({ code, lang, maxHeight }: { code: string; lang?: string; maxHeight?: number }) {
  const [copied, setCopied] = useState(false);
  const formatted = useMemo(() => {
    if (!lang || lang.toLowerCase() === 'json') {
      const res = tryFormatJson(code);
      if (res.isJson) return { text: res.text, lang: 'json' };
    }
    return { text: code, lang: lang || '' };
  }, [code, lang]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(formatted.text).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="agy-code-card">
      <div className="agy-code-head">
        <span className="agy-code-lang">{formatted.lang || 'text'}</span>
        <button type="button" className="agy-code-copy" onClick={handleCopy} title="复制代码">
          {copied ? (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3.5 8.5L6.5 11.5L12.5 4.5" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="5" width="8" height="8" rx="1.5" />
              <path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" />
            </svg>
          )}
        </button>
      </div>
      <pre className="agy-code-pre" style={maxHeight ? { maxHeight } : undefined}>
        <code>
          <HighlightedText code={formatted.text} lang={formatted.lang} />
        </code>
      </pre>
    </div>
  );
}

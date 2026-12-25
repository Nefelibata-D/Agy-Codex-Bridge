(() => {
  const STYLE_ID = 'agy-embed-style';
  const CARD_ID = 'agy-native-launcher-card';
  const SUMMARY_SEC_ID = 'agy-summary-subagent-sec';
  const OVERLAY_ID = 'agy-native-tab-overlay';
  const SIDEBAR_ID = 'agy-embed-sidebar';
  const BAR_ID = 'agy-embed-bar';

  // Clean up any older injected elements (including old toolbar button & 3rd-column pane)
  document
    .querySelectorAll(
      '#agy-codex-root, #agy-codex-style, #agy-codex-native-style, #agy-codex-toolbar-btn, #agy-codex-side-panel, #agy-codex-composer-bar, #agy-subagent-style, #agy-subagent-sidebar-sec, #agy-subagent-composer-bar, #agy-subagent-detail-panel, #agy-embed-style, #agy-embed-pane, #agy-embed-sidebar, #agy-embed-bar, #agy-embed-toolbar-btn, #agy-native-launcher-card, #agy-summary-subagent-sec, #agy-native-tab-overlay, .agy-sa-tree, .agy-sa-inline-card'
    )
    .forEach((el) => el.remove());
  document.querySelectorAll('header.shell-header-controls').forEach((h) => {
    h.style.right = '';
    h.style.paddingRight = '';
  });
  if (window.__agyCodexCleanup) {
    try {
      window.__agyCodexCleanup();
    } catch {}
  }

  let latestSnapshot = null;
  let tasks = [];
  let activeConv = { id: null, title: '' };
  let convProbeTimer = null;
  let activeTabPanel = null;
  let unmountReact = null;
  const snapListeners = new Set();

  let reqSeq = 1;
  const pendingReplies = new Map();

  window.__agyHostApi = (apiPath, method = 'GET', body = undefined) => {
    if (apiPath === '/codex/close') {
      closeOverlay();
      return Promise.resolve({ ok: true });
    }
    if (apiPath === '/codex/insert') {
      insertToCodex(body?.text || '');
      return Promise.resolve({ ok: true });
    }
    return new Promise((resolve, reject) => {
      if (typeof window.__agyEmbedAction !== 'function') {
        reject(new Error('CDP bridge unavailable'));
        return;
      }
      const reqId = `req-${reqSeq++}`;
      pendingReplies.set(reqId, { resolve, reject });
      window.__agyEmbedAction(JSON.stringify({ reqId, path: apiPath, method, body }));
      setTimeout(() => {
        if (pendingReplies.has(reqId)) {
          pendingReplies.delete(reqId);
          reject(new Error('Request timeout'));
        }
      }, 60000);
    });
  };

  window.__agyEmbedReply = (msg) => {
    const entry = pendingReplies.get(msg?.reqId);
    if (!entry) return;
    pendingReplies.delete(msg.reqId);
    if (msg.ok) entry.resolve(msg.data);
    else entry.reject(new Error(msg.error || 'Unknown error'));
  };

  window.__agySubscribeSnapshot = (fn) => {
    snapListeners.add(fn);
    if (latestSnapshot) fn(latestSnapshot);
    else window.__agyHostApi('/snapshot', 'GET').then((s) => window.__agyEmbedSync(s)).catch(() => {});
    return () => snapListeners.delete(fn);
  };

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    #${OVERLAY_ID} {
      position: absolute;
      inset: 0;
      z-index: 20;
      display: flex;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--color-surface, var(--wb-surface-primary));
    }
    #${OVERLAY_ID} > #agy-react-root {
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }
    #${SIDEBAR_ID} {
      display: none;
      flex-direction: column;
      padding: 6px 8px 4px;
    }
    #${SIDEBAR_ID}.visible { display: flex; }
    #${SIDEBAR_ID} .agy-em-sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 26px;
      padding: 0 8px;
      font-size: 12px;
      color: var(--color-text-tertiary, var(--wb-text-tertiary));
    }
    #${SIDEBAR_ID} .agy-em-nav-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      height: 30px;
      padding: 0 8px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--color-text, var(--wb-text-primary));
      font-size: 13px;
      text-align: left;
      cursor: pointer;
    }
    #${SIDEBAR_ID} .agy-em-nav-item:hover {
      background: var(--color-background-secondary-ghost-hover, var(--wb-interactive-secondary-hover));
    }
    @keyframes agy-spin { to { transform: rotate(360deg); } }
    #${BAR_ID} {
      display: none;
      position: relative;
      align-items: center;
      width: fit-content;
      margin: 0 0 6px 2px;
      z-index: 40;
    }
    #${BAR_ID}.visible { display: inline-flex; }
    #${BAR_ID} .agy-pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 30px;
      padding: 0 11px;
      border-radius: 9px;
      border: 1px solid var(--color-border, var(--wb-border, rgba(255,255,255,0.1)));
      background: var(--color-surface-secondary, var(--wb-surface-secondary, #1b1c1f));
      color: var(--color-text, var(--wb-text-primary, #fff));
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: background-color 140ms ease, border-color 140ms ease;
    }
    #${BAR_ID} .agy-pill-btn:hover {
      background: var(--color-background-secondary-ghost-hover, var(--wb-interactive-secondary-hover, rgba(255,255,255,0.08)));
    }
    #${BAR_ID} .agy-pill-spin {
      animation: agy-spin 1s linear infinite;
      color: #4c82fb;
      flex: none;
    }
    #${BAR_ID} .agy-pill-chev {
      color: var(--color-text-tertiary, var(--wb-text-tertiary));
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
      flex: none;
    }
    #${BAR_ID}[data-open="true"] .agy-pill-chev {
      transform: rotate(180deg);
    }
    #${BAR_ID} .agy-pill-pop {
      display: none;
      position: absolute;
      left: 0;
      bottom: calc(100% + 8px);
      width: 310px;
      max-width: calc(100vw - 32px);
      padding: 10px 8px 8px;
      border-radius: 14px;
      background: var(--agy-sampled-elevated-bg, #18191c);
      border: 1px solid rgba(255, 255, 255, 0.11);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
      z-index: 80;
    }
    #${BAR_ID}[data-open="true"] .agy-pill-pop {
      display: block;
    }
    #${BAR_ID} .agy-pill-pop-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 2px 8px 8px;
      font-size: 12px;
      color: var(--color-text-secondary, var(--wb-text-secondary));
      font-variant-numeric: tabular-nums;
    }
    #${BAR_ID} .agy-pill-pop-list {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    #${BAR_ID} .agy-pill-row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      text-align: left;
      cursor: pointer;
    }
    #${BAR_ID} .agy-pill-row:hover {
      background: rgba(255, 255, 255, 0.06);
    }
    #${BAR_ID} .agy-pill-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: #4c82fb;
      flex: none;
    }
    #${BAR_ID} .agy-pill-row-body {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    #${BAR_ID} .agy-pill-row-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--color-text, var(--wb-text-primary, #fff));
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    #${BAR_ID} .agy-pill-row-sub {
      font-size: 12px;
      color: var(--color-text-secondary, var(--wb-text-secondary));
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    #${SUMMARY_SEC_ID} {
      display: none;
      flex-direction: column;
      align-items: flex-start;
      gap: 6px;
      padding: 6px 17px 8px;
      width: 100%;
    }
    #${SUMMARY_SEC_ID}.visible { display: flex; }
    #${SUMMARY_SEC_ID} .agy-sum-title {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: 0;
      padding: 0;
      background: transparent;
      color: var(--color-text-secondary, var(--wb-text-secondary));
      font-size: 13px;
      font-weight: 400;
      cursor: pointer;
    }
    #${SUMMARY_SEC_ID} .agy-sum-title:hover {
      color: var(--color-text, var(--wb-text-primary));
    }
    #${SUMMARY_SEC_ID} .agy-sum-collapse {
      display: grid;
      width: 100%;
      grid-template-rows: 1fr;
      opacity: 1;
      transition: grid-template-rows 200ms cubic-bezier(0.22, 1, 0.36, 1), opacity 170ms ease;
    }
    #${SUMMARY_SEC_ID} .agy-sum-collapse[data-open="false"] {
      grid-template-rows: 0fr;
      opacity: 0;
      pointer-events: none;
    }
    #${SUMMARY_SEC_ID} .agy-sum-collapse-inner {
      overflow: hidden;
      min-height: 0;
      width: 100%;
    }
    #${SUMMARY_SEC_ID} .agy-sum-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      width: 100%;
    }
    #${SUMMARY_SEC_ID} .agy-sum-row {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      border: 0;
      padding: 3px 6px;
      margin-left: -6px;
      border-radius: 8px;
      background: transparent;
      color: var(--color-text, var(--wb-text-primary));
      font-size: 13.5px;
      text-align: left;
      cursor: pointer;
    }
    #${SUMMARY_SEC_ID} .agy-sum-row:hover {
      background: var(--color-background-secondary-ghost-hover, var(--wb-interactive-secondary-hover));
    }
    ${window.__AGY_UI_CSS__ || ''}
  `;
  document.head.appendChild(style);

  const overlay = document.createElement('div');
  overlay.id = OVERLAY_ID;
  const reactMount = document.createElement('div');
  reactMount.id = 'agy-react-root';
  overlay.appendChild(reactMount);

  const sidebar = document.createElement('section');
  sidebar.id = SIDEBAR_ID;
  sidebar.innerHTML = `<div class="agy-em-sec-head"><span>子智能体</span><span id="agy-em-sec-cnt"></span></div><div id="agy-em-sec-list"></div>`;

  const bar = document.createElement('div');
  bar.id = BAR_ID;
  bar.setAttribute('data-open', 'false');
  bar.innerHTML = `
    <div class="agy-pill-pop" id="agy-pill-pop">
      <div class="agy-pill-pop-head">
        <span id="agy-pill-head-label">运行中的 Gemini 子智能体</span>
        <span id="agy-pill-head-cnt">0</span>
      </div>
      <div class="agy-pill-pop-list" id="agy-pill-pop-list"></div>
    </div>
    <button type="button" class="agy-pill-btn" id="agy-pill-btn">
      <svg id="agy-pill-icon" class="agy-pill-spin" width="14" height="14" viewBox="0 0 16 16" fill="none">
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" stroke-opacity="0.22" stroke-width="1.6"/>
        <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
      </svg>
      <span id="agy-em-bar-text"></span>
      <svg class="agy-pill-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4.5 6.5L8 10l3.5-3.5"/>
      </svg>
    </button>
  `;
  bar.querySelector('#agy-pill-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const next = bar.getAttribute('data-open') !== 'true';
    bar.setAttribute('data-open', next ? 'true' : 'false');
  });
  document.addEventListener('mousedown', (e) => {
    if (bar.getAttribute('data-open') === 'true' && !bar.contains(e.target)) {
      bar.setAttribute('data-open', 'false');
    }
  });

  function getLocale() {
    try {
      const saved = localStorage.getItem('agy-codex-lang');
      if (saved === 'zh' || saved === 'en') return saved;
    } catch {}
    const docLang = (document.documentElement.lang || '').toLowerCase();
    if (docLang.startsWith('zh')) return 'zh';
    if (docLang.startsWith('en')) return 'en';
    return (navigator.language || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }
  function tr(zh, en) {
    return getLocale() === 'zh' ? zh : en;
  }

  const summarySec = document.createElement('div');
  summarySec.id = SUMMARY_SEC_ID;
  summarySec.innerHTML = `<button type="button" class="agy-sum-title" id="agy-sum-title" aria-expanded="true"><span id="agy-sum-title-txt">${tr('Gemini 子智能体', 'Gemini Subagents')}</span><svg id="agy-sum-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="transition:transform 200ms cubic-bezier(0.22, 1, 0.36, 1);transform:rotate(90deg);"><path d="M6 4l4 4-4 4"/></svg></button><div class="agy-sum-collapse" id="agy-sum-collapse" data-open="true"><div class="agy-sum-collapse-inner"><div class="agy-sum-list" id="agy-sum-list"></div></div></div>`;
  let summaryExpanded = true;
  summarySec.querySelector('#agy-sum-title').addEventListener('click', () => {
    summaryExpanded = !summaryExpanded;
    const collapseEl = summarySec.querySelector('#agy-sum-collapse');
    const chevEl = summarySec.querySelector('#agy-sum-chev');
    const btnEl = summarySec.querySelector('#agy-sum-title');
    if (collapseEl) collapseEl.setAttribute('data-open', summaryExpanded ? 'true' : 'false');
    if (chevEl) chevEl.style.transform = summaryExpanded ? 'rotate(90deg)' : 'rotate(0deg)';
    if (btnEl) btnEl.setAttribute('aria-expanded', summaryExpanded ? 'true' : 'false');
  });

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function sampleHostTokens() {
    const composer = [...document.querySelectorAll('[class*="ComposerLayoutRoot"]')].find(isVisible);
    if (composer) {
      const bg = getComputedStyle(composer).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        overlay.style.setProperty('--agy-sampled-composer-bg', bg);
      }
    }
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    overlay.style.setProperty('--agy-sampled-elevated-bg', isLight ? '#ffffff' : '#242529');
    overlay.style.setProperty('--agy-glass-bg', isLight ? 'rgba(255, 255, 255, 0.88)' : 'rgba(38, 39, 43, 0.86)');
  }

  function ensureReactMounted() {
    if (!unmountReact && typeof window.__agyMountReactApp === 'function') {
      unmountReact = window.__agyMountReactApp(reactMount);
      window.__agyHostApi('/warmup', 'POST', {}).catch(() => {});
    }
  }

  function findNativeRightTabPanel() {
    // ONLY match real tab panels (id="app-shell-tab-panel-..."), NEVER 28px tab pill buttons with data-tab-id!
    const candidates = [...document.querySelectorAll('[id^="app-shell-tab-panel-"]')].filter(
      (el) => isVisible(el) && el.getBoundingClientRect().height > 200 && el.getBoundingClientRect().width > 200
    );
    return (
      candidates.find((el) => (el.getAttribute('data-tab-id') || '').startsWith('workspace-new-tab:')) ||
      candidates.sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x)[0] ||
      null
    );
  }

  function openInNativeRightPanel(taskId = null) {
    sampleHostTokens();
    let panel = findNativeRightTabPanel();
    if (!panel) {
      // Click Codex's native right-panel toggle button in the top-right toolbar
      const toolbar = [...document.querySelectorAll('[role="toolbar"][aria-label="聊天工具栏"], [role="toolbar"]')].find(isVisible);
      const toggleBtn = toolbar
        ? [...toolbar.querySelectorAll('button')]
            .filter(isVisible)
            .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0]
        : null;
      if (toggleBtn) {
        toggleBtn.click();
        setTimeout(() => mountIntoPanel(findNativeRightTabPanel(), taskId), 200);
        return;
      }
    }
    mountIntoPanel(panel, taskId);
  }

  let patchedTabBtn = null;
  let patchedTabOrigLabel = null;
  let patchedTabOrigSvg = null;

  function findTabButtonForPanel(panel) {
    if (!panel) return null;
    const byControls = panel.id ? document.querySelector(`[role="tab"][aria-controls="${CSS.escape(panel.id)}"]`) : null;
    if (byControls) return byControls;
    const tabId = panel.getAttribute('data-tab-id');
    if (tabId) {
      const byTabId = document.querySelector(`[role="tab"][data-tab-id="${CSS.escape(tabId)}"], button[data-tab-id="${CSS.escape(tabId)}"]`);
      if (byTabId) return byTabId;
    }
    return [...document.querySelectorAll('[role="tab"], button')].find(
      (b) => isVisible(b) && b.getBoundingClientRect().height <= 42 && /^(新标签页|New tab)$/i.test((b.textContent || '').trim())
    ) || null;
  }

  function patchTabTitle(panel) {
    const tabBtn = findTabButtonForPanel(panel);
    if (!tabBtn) return;
    if (patchedTabBtn && patchedTabBtn !== tabBtn) restoreTabTitle();
    patchedTabBtn = tabBtn;
    const labelNode = [...tabBtn.querySelectorAll('span, div')].find(
      (el) => el.childElementCount === 0 && (el.textContent || '').trim()
    );
    if (labelNode && labelNode.textContent.trim() !== 'Gemini') {
      if (patchedTabOrigLabel === null) patchedTabOrigLabel = labelNode.textContent;
      labelNode.textContent = 'Gemini';
    }
    const svg = tabBtn.querySelector('svg');
    if (svg && !svg.dataset.agyPatched) {
      if (patchedTabOrigSvg === null) patchedTabOrigSvg = svg.innerHTML;
      svg.dataset.agyPatched = '1';
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.innerHTML = '<path fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" d="M8 2.2 9.45 6.55 13.8 8 9.45 9.45 8 13.8 6.55 9.45 2.2 8 6.55 6.55Z"/>';
    }
  }

  function restoreTabTitle() {
    if (!patchedTabBtn || !patchedTabBtn.isConnected) {
      patchedTabBtn = null;
      patchedTabOrigLabel = null;
      patchedTabOrigSvg = null;
      return;
    }
    if (patchedTabOrigLabel !== null) {
      const labelNode = [...patchedTabBtn.querySelectorAll('span, div')].find(
        (el) => el.childElementCount === 0 && (el.textContent || '').trim() === 'Gemini'
      );
      if (labelNode) labelNode.textContent = patchedTabOrigLabel;
    }
    const svg = patchedTabBtn.querySelector('svg[data-agy-patched="1"]');
    if (svg && patchedTabOrigSvg !== null) {
      svg.innerHTML = patchedTabOrigSvg;
      delete svg.dataset.agyPatched;
    }
    patchedTabBtn = null;
    patchedTabOrigLabel = null;
    patchedTabOrigSvg = null;
  }

  function mountIntoPanel(panel, taskId = null) {
    if (!panel) return;
    activeTabPanel = panel;
    if (getComputedStyle(panel).position === 'static') {
      panel.style.position = 'relative';
    }
    if (overlay.parentElement !== panel) {
      panel.appendChild(overlay);
    }
    patchTabTitle(panel);
    ensureReactMounted();
    if (taskId) window.dispatchEvent(new CustomEvent('agy-select-task', { detail: taskId }));
  }

  function closeOverlay() {
    restoreTabTitle();
    if (overlay.parentElement) overlay.remove();
    activeTabPanel = null;
  }

  function insertToCodex(text) {
    const editor = document.querySelector('div.ProseMirror[contenteditable="true"], [contenteditable="true"]');
    if (!editor || !text) return;
    editor.focus();
    try {
      document.execCommand('insertText', false, text);
    } catch {
      editor.textContent = (editor.textContent ? editor.textContent + '\n' : '') + text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }

  function injectLauncherCard() {
    const termBtn = [...document.querySelectorAll('button')].find(
      (b) => /^(终端|Terminal)$/i.test((b.textContent || '').trim()) && isVisible(b) && b.getBoundingClientRect().width > 50
    );
    const grid = termBtn?.parentElement;
    if (!grid || grid.querySelector(`#${CARD_ID}`)) return;

    // Clone the exact native '终端' / 'Terminal' card so classes, hover, spacing, and typography are 100% native
    const card = termBtn.cloneNode(true);
    card.id = CARD_ID;
    const svg = card.querySelector('svg');
    if (svg) {
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.innerHTML = `<path d="M8 1.6C8.55 5.1 10.9 7.45 14.4 8C10.9 8.55 8.55 10.9 8 14.4C7.45 10.9 5.1 8.55 1.6 8C5.1 7.45 7.45 5.1 8 1.6Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>`;
    }
    // Replace label text node ('终端' / 'Terminal' -> 'Gemini')
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.textContent && /^(终端|Terminal)$/i.test(node.textContent.trim())) {
        node.textContent = 'Gemini';
        break;
      }
    }
    card.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const panel = card.closest('[id^="app-shell-tab-panel-"]') || findNativeRightTabPanel();
      mountIntoPanel(panel);
    });
    grid.appendChild(card);
  }

  function injectSummarySection() {
    const summaryHeading = [...document.querySelectorAll('h1, h2, h3, div, span')].find(
      (el) =>
        el.children.length === 0 &&
        /^(摘要|Summary)$/i.test((el.textContent || '').trim()) &&
        isVisible(el) &&
        el.getBoundingClientRect().x > window.innerWidth * 0.45
    );
    if (!summaryHeading) return;
    const nativeSub = [...document.querySelectorAll('button, span, h2, h3')].find(
      (el) =>
        el.id !== 'agy-sum-title' &&
        /^(子智能体|Subagents)$/i.test((el.textContent || '').trim()) &&
        isVisible(el) &&
        el.getBoundingClientRect().x > window.innerWidth * 0.45
    );
    const nativeSection = nativeSub?.closest('section');
    const sectionsContainer =
      nativeSection?.parentElement ||
      [...document.querySelectorAll('div[class*="contain-inline-size"]')].find(
        (el) => isVisible(el) && el.getBoundingClientRect().x > window.innerWidth * 0.45
      );
    if (sectionsContainer && summarySec.parentElement !== sectionsContainer) {
      sectionsContainer.appendChild(summarySec);
    }
  }

  function ensureMounted() {
    injectLauncherCard();
    injectSummarySection();

    // Running status bar above composer (left sidebar is left 100% untouched)
    const composer = [...document.querySelectorAll('[class*="ComposerLayoutRoot"]')].find(isVisible);
    if (composer && composer.parentElement && !composer.parentElement.contains(bar)) {
      composer.parentElement.insertBefore(bar, composer);
    }
  }

  function detectActiveConversation() {
    const main = [...document.querySelectorAll('main')]
      .filter((m) => m.getBoundingClientRect().width > 200)
      .sort((a, b) => b.getBoundingClientRect().x - a.getBoundingClientRect().x)[0];
    let fallbackConvId = null;
    let realConvId = null;
    if (main) {
      const fk = Object.keys(main).find((k) => k.startsWith('__reactFiber$'));
      const rootF = fk ? main[fk] : null;
      const stack = rootF ? [rootF] : [];
      let visited = 0;
      while (stack.length && visited < 2000) {
        const cur = stack.pop();
        if (!cur) continue;
        visited++;
        const cid =
          (typeof cur.memoizedProps?.conversationId === 'string' && cur.memoizedProps.conversationId) ||
          (cur.tag === 10 && typeof cur.memoizedProps?.value?.conversationId === 'string' && cur.memoizedProps.value.conversationId) ||
          null;
        if (cid) {
          if (!cid.startsWith('client-new-thread:')) {
            realConvId = cid;
            break;
          }
          if (!fallbackConvId) fallbackConvId = cid;
        }
        if (cur.child) stack.push(cur.child);
        if (cur.sibling) stack.push(cur.sibling);
      }
    }
    const convId = realConvId || fallbackConvId;
    const hdrBtn = document.querySelector('header.shell-header-controls button, header.shell-header-controls h1');
    const title = (hdrBtn?.textContent || '').trim().slice(0, 80);
    if (convId !== activeConv.id || title !== activeConv.title) {
      activeConv = { id: convId, title };
      window.__agyHostApi('/active-conversation', 'POST', { conversationId: convId, title }).catch(() => {});
      window.dispatchEvent(new CustomEvent('agy-active-conv', { detail: activeConv }));
      render();
    }
  }

  function isTaskInActiveConv(t) {
    if (!activeConv.id && !activeConv.title) return true;
    if (activeConv.id && t.parentConversationId && t.parentConversationId === activeConv.id) return true;
    if (activeConv.title && t.parentConversationTitle && t.parentConversationTitle === activeConv.title) return true;
    return false;
  }

  function bindChatAgyRows() {
    // Make '已使用 Agy For Codex 集成' / 'Agy run' rows in chat stream clickable to open the Gemini subagent panel
    const nodes = document.querySelectorAll('main span, main div, main button');
    for (const el of nodes) {
      if (el.dataset.agyBound === '1' || el.children.length > 2) continue;
      const txt = (el.textContent || '').trim();
      if (/^(已使用\s+Agy\s+For\s+Codex|Agy\s+run\b)/i.test(txt)) {
        el.dataset.agyBound = '1';
        el.style.cursor = 'pointer';
        el.addEventListener('click', () => {
          const scoped = tasks.filter(isTaskInActiveConv);
          openInNativeRightPanel(scoped[0]?.id || tasks[0]?.id || null);
        });
      }
    }
  }

  function scheduleConvProbe() {
    if (convProbeTimer) return;
    convProbeTimer = setTimeout(() => {
      convProbeTimer = null;
      detectActiveConversation();
      bindChatAgyRows();
    }, 250);
  }

  function render() {
    ensureMounted();
    bindChatAgyRows();
    const scopedTasks = tasks.filter(isTaskInActiveConv);
    const running = scopedTasks.filter((t) => t.status === 'running');
    const doneCount = scopedTasks.filter((t) => t.status === 'completed').length;

    summarySec.classList.toggle('visible', scopedTasks.length > 0);
    const sumTitleTxt = summarySec.querySelector('#agy-sum-title-txt');
    if (sumTitleTxt) sumTitleTxt.textContent = tr('Gemini 子智能体', 'Gemini Subagents');
    const sumList = summarySec.querySelector('#agy-sum-list');
    if (sumList) {
      sumList.innerHTML = '';
      for (const t of scopedTasks.slice(0, 6)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'agy-sum-row';
        const hasPerm = Boolean(t.pendingPermission);
        const statusColor = hasPerm ? '#f5b731' : t.status === 'running' ? '#3b82f6' : t.status === 'failed' ? '#ef4444' : '#d9a05b';
        const statusLabel = hasPerm
          ? tr('待审核', 'Approval')
          : t.status === 'running'
            ? tr('运行中', 'Running')
            : t.status === 'failed'
              ? tr('出错', 'Error')
              : tr('完成', 'Done');
        row.innerHTML = `<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" style="color:${statusColor};flex:none;"><path d="M8 1C8.7 5.1 10.9 7.3 15 8C10.9 8.7 8.7 10.9 8 15C7.3 10.9 5.1 8.7 1 8C5.1 7.3 7.3 5.1 8 1Z"/></svg>`;
        const nameEl = document.createElement('span');
        nameEl.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        nameEl.textContent = t.title || 'Gemini 子智能体';
        const stateEl = document.createElement('span');
        stateEl.style.cssText = 'flex:none;font-size:12px;color:var(--color-text-tertiary,var(--wb-text-tertiary));';
        stateEl.textContent = statusLabel;
        row.append(nameEl, stateEl);
        row.addEventListener('click', () => openInNativeRightPanel(t.id));
        sumList.appendChild(row);
      }
    }

    const activeItems = tasks.filter((t) => t.status === 'running' || Boolean(t.pendingPermission));
    const pendingPermTasks = activeItems.filter((t) => Boolean(t.pendingPermission));
    if (activeItems.length > 0) {
      bar.classList.add('visible');
      const txt = bar.querySelector('#agy-em-bar-text');
      const headLabel = bar.querySelector('#agy-pill-head-label');
      const headCnt = bar.querySelector('#agy-pill-head-cnt');
      const popList = bar.querySelector('#agy-pill-pop-list');
      const iconEl = bar.querySelector('#agy-pill-icon');
      if (iconEl) iconEl.style.color = pendingPermTasks.length > 0 ? '#f5b731' : '#4c82fb';
      if (txt) {
        txt.textContent =
          pendingPermTasks.length > 0
            ? tr(`${pendingPermTasks.length} 个 Gemini 子智能体待审核`, `${pendingPermTasks.length} Gemini ${pendingPermTasks.length === 1 ? 'subagent needs' : 'subagents need'} approval`)
            : tr(`${activeItems.length} 个 Gemini 子智能体运行中`, `${activeItems.length} Gemini ${activeItems.length === 1 ? 'subagent' : 'subagents'} running`);
      }
      if (headLabel) {
        headLabel.textContent =
          pendingPermTasks.length > 0
            ? tr('待审核 / 运行中的子智能体', 'Pending / Running Gemini subagents')
            : tr('运行中的 Gemini 子智能体', 'Running Gemini subagents');
      }
      if (headCnt) headCnt.textContent = String(activeItems.length);
      if (popList) {
        popList.innerHTML = '';
        for (const t of activeItems) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'agy-pill-row';
          const dotColor = t.pendingPermission ? '#f5b731' : '#4c82fb';
          const modelLabel =
            (latestSnapshot?.availableModels || []).find((m) => m.modelId === t.model)?.name ||
            t.model ||
            'Gemini';
          const subText = t.pendingPermission
            ? `${tr('等待审核', 'Approval needed')} · ${t.pendingPermission.title}`
            : `Antigravity / ${modelLabel}`;
          row.innerHTML = `<span class="agy-pill-dot" style="background:${dotColor};"></span><span class="agy-pill-row-body"><span class="agy-pill-row-title"></span><span class="agy-pill-row-sub"></span></span>`;
          row.querySelector('.agy-pill-row-title').textContent = t.title || 'Gemini 子智能体';
          row.querySelector('.agy-pill-row-sub').textContent = subText;
          row.addEventListener('click', (e) => {
            e.stopPropagation();
            bar.setAttribute('data-open', 'false');
            openInNativeRightPanel(t.id);
          });
          popList.appendChild(row);
        }
      }
    } else {
      bar.classList.remove('visible');
      bar.setAttribute('data-open', 'false');
    }
  }

  const themeObs = new MutationObserver(() => sampleHostTokens());
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'class'] });

  const domObs = new MutationObserver(() => {
    ensureMounted();
    scheduleConvProbe();
  });
  domObs.observe(document.body, { childList: true, subtree: true });

  window.__agyEmbedSync = (snapshot) => {
    if (!snapshot) return;
    latestSnapshot = snapshot;
    tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks : [];
    for (const fn of snapListeners) {
      try {
        fn(snapshot);
      } catch {}
    }
    render();
  };

  window.__agyCodexCleanup = () => {
    themeObs.disconnect();
    domObs.disconnect();
    if (unmountReact) {
      try {
        unmountReact();
      } catch {}
      unmountReact = null;
    }
    style.remove();
    overlay.remove();
    document.getElementById(CARD_ID)?.remove();
    summarySec.remove();
    sidebar.remove();
    bar.remove();
  };

  window.addEventListener('agy-locale-change', () => render());
  sampleHostTokens();
  detectActiveConversation();
  render();
})();

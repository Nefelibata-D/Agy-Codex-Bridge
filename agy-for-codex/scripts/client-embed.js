(() => {
  const STYLE_ID = 'agy-embed-style';
  const CARD_ID = 'agy-native-launcher-card';
  const SUMMARY_SEC_ID = 'agy-summary-subagent-sec';
  const OVERLAY_ID = 'agy-native-tab-overlay';
  const SIDEBAR_ID = 'agy-embed-sidebar';
  const BAR_ID = 'agy-embed-bar';

  // Preserve any currently mounted Gemini tab panel across hot-reloads (/reload-ui)
  let prevOverlayPanel = document.getElementById(OVERLAY_ID)?.parentElement || null;
  if (!prevOverlayPanel) {
    const patchedTab = document.querySelector('svg[data-agy-patched="1"]')?.closest('[role="tab"], button');
    const ctrlId = patchedTab?.getAttribute('aria-controls');
    const tabId = patchedTab?.getAttribute('data-tab-id');
    prevOverlayPanel =
      (ctrlId && document.getElementById(ctrlId)) ||
      (tabId && document.querySelector(`[id^="app-shell-tab-panel-"][data-tab-id="${CSS.escape(tabId)}"]`)) ||
      null;
  }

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
  let activeConv = { id: null, title: '', cwd: '', project: '' };
  let convProbeTimer = null;
  let activeTabPanel = null;
  let unmountReact = null;
  const snapListeners = new Set();
  const events = new AbortController();
  const timers = new Set();
  function schedule(callback, ms) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      callback();
    }, ms);
    timers.add(timer);
    return timer;
  }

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
    // A conversation switch can reach the page before the next broker snapshot.
    if (apiPath === '/tasks' && method === 'POST' && !body?.taskId) {
      detectActiveConversation();
      const shown = body?.conversation;
      if (shown?.id !== activeConv.id || shown?.cwd !== activeConv.cwd) {
        return Promise.reject(new Error('Codex project changed. Check the selected project and send again.'));
      }
    }
    return new Promise((resolve, reject) => {
      if (typeof window.__agyEmbedAction !== 'function') {
        reject(new Error('CDP bridge unavailable'));
        return;
      }
      const reqId = `req-${reqSeq++}`;
      const timer = schedule(() => {
        if (pendingReplies.has(reqId)) {
          pendingReplies.delete(reqId);
          reject(new Error('Request timeout'));
        }
      }, 60000);
      pendingReplies.set(reqId, { resolve, reject, timer });
      window.__agyEmbedAction(JSON.stringify({ reqId, path: apiPath, method, body }));
    });
  };

  window.__agyEmbedReply = (msg) => {
    const entry = pendingReplies.get(msg?.reqId);
    if (!entry) return;
    pendingReplies.delete(msg.reqId);
    clearTimeout(entry.timer);
    timers.delete(entry.timer);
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
      /* The transcript scrolls behind the composer, including the gap below the button. */
      --agy-bar-surface: rgb(from var(--color-surface) r g b / 1);
      display: none;
      position: relative;
      align-items: center;
      width: 100%;
      padding: 0 2px 8px;
      background: var(--agy-bar-surface);
      box-sizing: border-box;
      z-index: 40;
    }
    #${BAR_ID}.visible { display: flex; }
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
      background: color-mix(in srgb, var(--color-text) 8%, var(--agy-bar-surface));
    }
    #${BAR_ID} .agy-pill-btn.has-perm {
      border-color: rgba(245, 183, 49, 0.45);
      background: color-mix(in srgb, #f5b731 12%, var(--agy-bar-surface));
    }
    #${BAR_ID} .agy-pill-btn.has-perm:hover {
      background: color-mix(in srgb, #f5b731 18%, var(--agy-bar-surface));
    }
    #${BAR_ID} .agy-pill-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 17px;
      height: 17px;
      padding: 0 5px;
      border-radius: 999px;
      background: #e5484d;
      color: #fff;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      font-variant-numeric: tabular-nums;
    }
    #${BAR_ID} .agy-pill-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex: none;
    }
    #${BAR_ID} .agy-pill-act-btn {
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--color-border);
      background: var(--color-surface-secondary);
      color: var(--color-text);
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    #${BAR_ID} .agy-pill-act-btn:hover {
      background: var(--color-background-secondary-ghost-hover);
    }
    #${BAR_ID} .agy-pill-act-btn.allow {
      border-color: rgba(245, 183, 49, 0.5);
      background: rgba(245, 183, 49, 0.18);
      color: light-dark(#754300, #fcd34d);
    }
    #${BAR_ID} .agy-pill-act-btn.allow:hover {
      background: rgba(245, 183, 49, 0.28);
    }
    .agy-corner-badge {
      position: absolute;
      top: -3px;
      right: -3px;
      min-width: 15px;
      height: 15px;
      padding: 0 4px;
      border-radius: 999px;
      background: #e5484d;
      color: #fff;
      font-size: 10px;
      font-weight: 700;
      line-height: 15px;
      text-align: center;
      box-sizing: border-box;
      pointer-events: none;
      z-index: 90;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
      font-variant-numeric: tabular-nums;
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
      /* The composer bar lives outside the sidebar overlay. */
      background: var(--color-surface-elevated-secondary);
      color: var(--color-text);
      border: 1px solid var(--color-border);
      box-shadow: var(--shadow-popover-overlay);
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
      background: var(--color-background-secondary-ghost-hover);
    }
    #${BAR_ID} .agy-pill-dot {
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: #4c82fb;
      flex: none;
      animation: agy-pill-pulse 1.6s ease-in-out infinite;
    }
    @keyframes agy-pill-pulse {
      0%, 100% { opacity: 0.45; transform: scale(0.88); }
      50% { opacity: 1; transform: scale(1.15); }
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
      <span class="agy-pill-badge" id="agy-pill-badge" style="display:none;">0</span>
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
  }, { signal: events.signal });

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

  function ensureReactMounted(taskId) {
    if (!unmountReact && typeof window.__agyMountReactApp === 'function') {
      unmountReact = window.__agyMountReactApp(reactMount, taskId);
      window.__agyHostApi('/warmup', 'POST', {}).catch(() => {});
    } else if (taskId) {
      window.dispatchEvent(new CustomEvent('agy-select-task', { detail: taskId }));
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
        schedule(() => mountIntoPanel(findNativeRightTabPanel(), taskId), 200);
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
    ensureReactMounted(taskId);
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

  const LAUNCHER_CARD_LABELS_RE =
    /^(文件|页面|侧边聊天|变更|终端|子智能体|幻灯片|Files?|Pages?|Side\s*chat|Changes|Terminal|Subagents?|Slides?)$/i;

  function isCustomizeViewInPanel(panel) {
    if (!panel) return false;
    const leaves = [...panel.querySelectorAll('h1, h2, h3, div, span, button')].filter(
      (el) => el.childElementCount === 0 && isVisible(el)
    );
    const hasCustomizeTitle = leaves.some((el) => /^(自定义|Customize)$/i.test((el.textContent || '').trim()));
    const hasDoneBtn = leaves.some(
      (el) => el.tagName === 'BUTTON' && /^(完成|Done)$/i.test((el.textContent || '').trim())
    );
    return hasCustomizeTitle || hasDoneBtn;
  }

  function launcherCardState(card) {
    return isVisible(card) && card.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ? 'visible' : 'missing';
  }

  function injectLauncherCard() {
    // Never leave or inject our card inside Codex's "自定义 / Customize" editor view
    const existing = document.getElementById(CARD_ID);
    if (existing) {
      const existingPanel = existing.closest('[id^="app-shell-tab-panel-"]') || existing.parentElement?.parentElement;
      if (isCustomizeViewInPanel(existingPanel) || !isVisible(existing.parentElement)) {
        existing.remove();
      } else {
        return launcherCardState(existing);
      }
    }

    // Locate the normal "打开 / Open" launcher section inside the right tab panel
    const openHeading = [...document.querySelectorAll('h1, h2, h3, div, span')].find(
      (el) =>
        el.childElementCount === 0 &&
        /^(打开|Open)$/i.test((el.textContent || '').trim()) &&
        isVisible(el) &&
        el.getBoundingClientRect().x > window.innerWidth * 0.35
    );
    const panel = openHeading?.closest('[id^="app-shell-tab-panel-"]') || findNativeRightTabPanel();
    if (!panel || isCustomizeViewInPanel(panel)) return 'waiting';

    // Find any visible native launcher card inside the "打开 / Open" section (works even when "终端" is unchecked!)
    let searchScope = openHeading?.parentElement || panel;
    let templateBtn = null;
    for (let depth = 0; searchScope && depth < 4 && !templateBtn; depth++, searchScope = searchScope.parentElement) {
      const btns = [...searchScope.querySelectorAll('button')].filter((b) => {
        if (b.id === CARD_ID || !isVisible(b)) return false;
        const r = b.getBoundingClientRect();
        if (r.width < 55 || r.height < 48 || r.height > 140) return false;
        const svgs = b.querySelectorAll('svg');
        if (svgs.length !== 1) return false; // Customize cards have 2 svgs (checkbox + drag handle)
        const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
        return txt.length > 0 && txt.length <= 24 && (LAUNCHER_CARD_LABELS_RE.test(txt) || Boolean(openHeading));
      });
      if (btns.length > 0) {
        templateBtn = btns.find((b) => LAUNCHER_CARD_LABELS_RE.test((b.textContent || '').trim())) || btns[0];
      }
      if (searchScope === panel) break;
    }

    const grid = templateBtn?.parentElement;
    if (!grid) return openHeading || panel.dataset.tabId?.startsWith('workspace-new-tab:') ? 'missing' : 'waiting';

    // Clone the exact native launcher card so classes, hover, spacing, and typography stay 100% native
    const card = templateBtn.cloneNode(true);
    card.id = CARD_ID;
    const svg = card.querySelector('svg');
    if (svg) {
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.innerHTML = `<path d="M8 1.6C8.55 5.1 10.9 7.45 14.4 8C10.9 8.55 8.55 10.9 8 14.4C7.45 10.9 5.1 8.55 1.6 8C5.1 7.45 7.45 5.1 8 1.6Z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>`;
    }
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    let node;
    let replaced = false;
    while ((node = walker.nextNode())) {
      if (node.textContent && node.textContent.trim()) {
        node.textContent = 'Gemini';
        replaced = true;
        break;
      }
    }
    if (!replaced) card.appendChild(document.createTextNode('Gemini'));
    card.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPanel = card.closest('[id^="app-shell-tab-panel-"]') || findNativeRightTabPanel();
      mountIntoPanel(targetPanel);
    });
    grid.appendChild(card);
    return launcherCardState(card);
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

  let launcherState;
  function ensureMounted() {
    const state = injectLauncherCard();
    if (state !== launcherState) {
      launcherState = state;
      window.__agyEmbedAction(JSON.stringify({ path: '/sidebar/launcher', method: 'POST', body: { state } }));
    }
    injectSummarySection();

    // Running status bar above composer stack (always placed above any native status/reconnect banners)
    const composer = [...document.querySelectorAll('[class*="ComposerLayoutRoot"]')].find(isVisible);
    const parent = composer?.parentElement;
    if (parent && (!parent.contains(bar) || (bar.classList.contains('visible') && parent.firstElementChild !== bar))) {
      parent.insertBefore(bar, parent.firstChild);
    }
  }

  function detectActiveConversation() {
    // Anchor on the primary chat composer's <main> so we never grab a right-side Subagents <main> or outer shell
    const composer = [...document.querySelectorAll('[class*="ComposerLayoutRoot"]')].find(isVisible);
    const composerMain = composer?.closest('main') || null;
    const allMains = [...document.querySelectorAll('main')].filter((m) => m.getBoundingClientRect().width > 200);
    const main =
      composerMain ||
      allMains.sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[0] ||
      null;
    let fallbackConvId = null;
    let realConvId = null;
    let detectedCwd = '';
    const isAbsPathLike = (v) =>
      typeof v === 'string' && (/^[A-Za-z]:[\\/]/.test(v) || v.startsWith('/') || v.startsWith('\\\\'));
    const readCwd = (cur) => {
      const p = cur?.memoizedProps;
      if (!p || typeof p !== 'object') return '';
      const candidates = [
        p.cwd,
        p.workspaceRoot,
        p.workingDirectory,
        p.projectPath,
        p.rootPath,
        p.openFileCwd,
        p.resolvedCwd,
        p.currentLocalExecutionCwd,
        p.pending?.cwd,
        p.input?.questionPanels?.cwd,
        p.attachments?.props?.openFileCwd,
        p.commands?.modes?.resolvedCwd,
        p.commands?.modes?.currentLocalExecutionCwd,
        p.cloudMentionContext?.roots?.[0],
        p.composerContext?.skillLookupRoots?.[0],
        cur.tag === 10 ? p.value?.cwd : '',
        cur.tag === 10 ? p.value?.workspaceRoot : '',
        cur.tag === 10 ? p.value?.workingDirectory : '',
        cur.tag === 10 ? p.value?.projectPath : '',
        cur.tag === 10 ? p.value?.rootPath : ''
      ];
      for (const cand of candidates) {
        if (isAbsPathLike(cand)) return cand;
      }
      return '';
    };
    if (main) {
      const fk = Object.keys(main).find((k) => k.startsWith('__reactFiber$'));
      const rootF = fk ? main[fk] : null;
      const readCid = (cur) =>
        (typeof cur?.memoizedProps?.conversationId === 'string' && cur.memoizedProps.conversationId) ||
        (cur?.tag === 10 && typeof cur?.memoizedProps?.value?.conversationId === 'string' && cur.memoizedProps.value.conversationId) ||
        null;
      const acceptCid = (cid) => {
        if (!cid) return false;
        if (!cid.startsWith('client-new-thread:')) {
          realConvId = cid;
          return true;
        }
        if (!fallbackConvId) fallbackConvId = cid;
        return false;
      };
      // 1) Walk UP ancestor Fibers from composer FIRST — strictly follows the primary thread and NEVER hits child/native-subagent message cards
      if (composer) {
        const cfk = Object.keys(composer).find((k) => k.startsWith('__reactFiber$'));
        for (let up = cfk ? composer[cfk] : null, hops = 0; up && hops < 65; up = up.return, hops++) {
          if (!detectedCwd) detectedCwd = readCwd(up);
          if (!realConvId) acceptCid(readCid(up));
          if (realConvId && detectedCwd) break;
        }
      }
      // 2) Walk UP ancestor Fibers from <main>
      if (!realConvId || !detectedCwd) {
        for (let up = rootF, hops = 0; up && hops < 45; up = up.return, hops++) {
          if (!detectedCwd) detectedCwd = readCwd(up);
          if (!realConvId) acceptCid(readCid(up));
          if (realConvId && detectedCwd) break;
        }
      }
      // 3) Last-resort DFS down from <main> only if ancestor walks found neither (never enter our own injected UI)
      if ((!realConvId || !detectedCwd) && rootF) {
        const stack = [rootF];
        let visited = 0;
        while (stack.length && visited < 2500) {
          const cur = stack.pop();
          if (!cur) continue;
          const node = cur.stateNode;
          if (node && node.nodeType === 1 && (node.id === OVERLAY_ID || node.id === BAR_ID || node.id === SUMMARY_SEC_ID)) {
            if (cur.sibling) stack.push(cur.sibling);
            continue;
          }
          visited++;
          if (!detectedCwd) detectedCwd = readCwd(cur);
          if (!realConvId) acceptCid(readCid(cur));
          if (realConvId && detectedCwd) break;
          if (cur.child) stack.push(cur.child);
          if (cur.sibling) stack.push(cur.sibling);
        }
      }
    }
    if (!realConvId) {
      const urlRaw = `${location.pathname || ''}${location.hash || ''}${location.search || ''}`;
      const urlMatch = urlRaw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (urlMatch) realConvId = urlMatch[0];
    }
    if (!realConvId) {
      const activeLink = document.querySelector('nav a[aria-current="page"], aside a[aria-current="page"], [data-active="true"] a[href]');
      const href = activeLink?.getAttribute('href') || '';
      const linkMatch = href.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (linkMatch) realConvId = linkMatch[0];
    }
    const convId = realConvId || fallbackConvId;
    const hdrBtn = document.querySelector('header.shell-header-controls button, header.shell-header-controls h1');
    const title = (hdrBtn?.textContent || '').trim().slice(0, 80);
    const project = detectedCwd ? detectedCwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '' : '';
    if (convId !== activeConv.id || title !== activeConv.title || detectedCwd !== activeConv.cwd) {
      activeConv = { id: convId, title, cwd: detectedCwd, project };
      window.__agyHostApi('/active-conversation', 'POST', {
        conversationId: convId,
        title,
        cwd: detectedCwd,
        project
      }).catch(() => {});
      render();
    }
  }

  const GENERIC_CONV_TITLES = new Set(['', '新对话', '新会话', 'new thread', 'new chat', 'codex', 'chatgpt']);

  function normalizeCwdKey(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw.trim().replace(/^file:\/\/\/?/i, '').replace(/^\/([A-Za-z]:[\\/])/, '$1').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  }

  function cwdBaseName(raw) {
    const k = normalizeCwdKey(raw);
    if (!k) return '';
    const parts = k.split('/');
    return parts[parts.length - 1] || k;
  }

  function isTaskInActiveConv(t) {
    const activeCwdKey = normalizeCwdKey(activeConv.cwd);
    const taskCwdKey = normalizeCwdKey(t.cwd);
    if (activeCwdKey) {
      if (!taskCwdKey) return false;
      return taskCwdKey === activeCwdKey || taskCwdKey.startsWith(`${activeCwdKey}/`);
    }
    const activeProj = (activeConv.project || '').trim().toLowerCase();
    if (activeProj) {
      return cwdBaseName(t.cwd) === activeProj;
    }
    const curId = activeConv.id ? String(activeConv.id).trim() : '';
    const taskConvId = t.parentConversationId ? String(t.parentConversationId).trim() : '';
    if (curId && taskConvId) {
      return taskConvId === curId;
    }
    if (curId && !taskConvId) {
      return false;
    }
    const curTitle = activeConv.title ? String(activeConv.title).trim() : '';
    const taskTitle = t.parentConversationTitle ? String(t.parentConversationTitle).trim() : '';
    if (curTitle && taskTitle && !GENERIC_CONV_TITLES.has(curTitle.toLowerCase())) {
      return taskTitle === curTitle;
    }
    return false;
  }

  const AGY_SINGLE_TOOL_RE = /^(?:Agy\s+(?:run|status|steer|cancel|logs|list)|agy_(?:run|status|steer|cancel|logs|list))$/i;
  const AGY_AGGREGATE_NOISE_RE = /(已使用|已编辑|已运行|集成|edited\s+\d|ran\s+\d|used\s+agy)/i;
  const TASK_ID_RE = /\bagy-[0-9a-f]{8}\b/gi;

  function collectHintsFromObj(root) {
    const taskIds = new Set();
    let titleHint = '';
    let promptHint = '';
    const seen = new WeakSet();
    const queue = [{ val: root, depth: 0 }];
    let steps = 0;

    while (queue.length > 0 && steps < 140) {
      const { val, depth } = queue.shift();
      if (val == null || depth > 6) continue;
      steps++;

      if (typeof val === 'string') {
        if (val.length >= 12) {
          const sample = val.length > 4000 ? val.slice(0, 512) : val;
          TASK_ID_RE.lastIndex = 0;
          let m;
          while ((m = TASK_ID_RE.exec(sample)) !== null) {
            taskIds.add(m[0].toLowerCase());
            if (taskIds.size > 2) return { taskIds, titleHint, promptHint };
          }
        }
        continue;
      }

      if (typeof val !== 'object') continue;
      // Skip DOM nodes, Fiber nodes, and React elements to stay strictly inside data props
      if (val.nodeType || val.$$typeof || val.stateNode !== undefined || val._owner !== undefined) continue;
      if (seen.has(val)) continue;
      seen.add(val);

      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 16); i++) {
          queue.push({ val: val[i], depth: depth + 1 });
        }
        continue;
      }

      if (typeof val.taskId === 'string' && /^agy-[0-9a-f]{8}$/i.test(val.taskId.trim())) {
        taskIds.add(val.taskId.trim().toLowerCase());
        if (taskIds.size > 2) return { taskIds, titleHint, promptHint };
      }
      if (!titleHint && typeof val.title === 'string' && val.title.trim() && val.title.trim().length <= 120) {
        titleHint = val.title.trim();
      }
      if (!promptHint && typeof val.prompt === 'string' && val.prompt.trim()) {
        promptHint = val.prompt.trim();
      }

      const keys = Object.keys(val);
      for (let i = 0; i < Math.min(keys.length, 24); i++) {
        const k = keys[i];
        if (k === 'children' || k === 'ref' || k === 'style' || k.startsWith('__react')) continue;
        queue.push({ val: val[k], depth: depth + 1 });
      }
    }
    return { taskIds, titleHint, promptHint };
  }

  function resolveTaskIdFromRow(el) {
    const scoped = tasks.filter(isTaskInActiveConv);
    const pool = scoped.length > 0 ? scoped : tasks;
    const knownIds = new Set(tasks.map((t) => String(t.id || '').toLowerCase()));

    const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let cur = fk ? el[fk] : null;
    let bestTitle = '';
    let bestPrompt = '';

    for (let hop = 0; cur && hop < 28; hop++, cur = cur.return) {
      const props = cur.memoizedProps;
      if (!props || typeof props !== 'object') continue;
      const { taskIds, titleHint, promptHint } = collectHintsFromObj(props);
      if (taskIds.size > 1) {
        // Reached a higher list/message container covering multiple tasks — stop climbing
        break;
      }
      if (taskIds.size === 1) {
        const foundId = [...taskIds][0];
        if (knownIds.has(foundId)) return foundId;
        const matched = tasks.find((t) => String(t.id || '').toLowerCase() === foundId);
        if (matched) return matched.id;
      }
      if (!bestTitle && titleHint) bestTitle = titleHint;
      if (!bestPrompt && promptHint) bestPrompt = promptHint;
    }

    if (bestTitle) {
      const byTitle =
        pool.find((t) => (t.title || '').trim() === bestTitle) ||
        tasks.find((t) => (t.title || '').trim() === bestTitle);
      if (byTitle) return byTitle.id;
    }
    if (bestPrompt) {
      const head = bestPrompt.slice(0, 80);
      const matchPrompt = (t) =>
        (t.prompt || '').includes(head) ||
        (Array.isArray(t.timeline) && t.timeline.some((turn) => (turn.prompt || '').includes(head)));
      const byPrompt = pool.find(matchPrompt) || tasks.find(matchPrompt);
      if (byPrompt) return byPrompt.id;
    }

    // Safe fallback: only auto-select when the active conversation has a single unambiguous task
    return scoped.length === 1 ? scoped[0].id : null;
  }

  function findStandaloneAgyToolTarget(rawTarget) {
    if (!rawTarget || !(rawTarget instanceof Element)) return null;
    if (!rawTarget.closest('main')) return null;
    if (rawTarget.closest(`#${OVERLAY_ID}, #${BAR_ID}, #${SUMMARY_SEC_ID}`)) return null;

    // Walk up at most 4 small wrapper levels to find a standalone single-tool row (`Agy status` / `Agy run` ...)
    let cur = rawTarget;
    for (let i = 0; cur && i < 5; i++, cur = cur.parentElement) {
      if (cur.tagName === 'MAIN' || cur.tagName === 'BODY') break;
      const txt = (cur.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;
      if (txt.length > 48 || AGY_AGGREGATE_NOISE_RE.test(txt)) return null;
      if (AGY_SINGLE_TOOL_RE.test(txt)) {
        const clickable = cur.closest('button, [role="button"]');
        if (clickable) {
          const btnTxt = (clickable.textContent || '').replace(/\s+/g, ' ').trim();
          if (btnTxt.length > 48 || AGY_AGGREGATE_NOISE_RE.test(btnTxt) || !AGY_SINGLE_TOOL_RE.test(btnTxt)) {
            return null;
          }
          return clickable;
        }
        return cur;
      }
    }
    return null;
  }

  function onChatAgyToolClick(e) {
    const target = findStandaloneAgyToolTarget(e.target);
    if (!target) return;
    const matchedId = resolveTaskIdFromRow(target);
    openInNativeRightPanel(matchedId);
  }
  document.addEventListener('click', onChatAgyToolClick, false);

  function scheduleConvProbe() {
    if (convProbeTimer) return;
    convProbeTimer = setTimeout(() => {
      convProbeTimer = null;
      detectActiveConversation();
    }, 250);
  }

  let audioCtx = null;
  let nativeSoundDataUrl = null;
  let nativeSoundLoading = false;
  let permsHydrated = false;
  let lastSetAppBadge = 0;
  const seenPermIds = new Set();

  function preloadNativeApprovalSound() {
    if (nativeSoundDataUrl || nativeSoundLoading) return;
    nativeSoundLoading = true;
    window
      .__agyHostApi('/sound/approval', 'GET')
      .then((res) => {
        if (res?.ok && res?.dataBase64) {
          nativeSoundDataUrl = `data:${res.mime || 'audio/wav'};base64,${res.dataBase64}`;
        }
      })
      .catch(() => {})
      .finally(() => {
        nativeSoundLoading = false;
      });
  }
  preloadNativeApprovalSound();

  function playSynthesizedFallbackChime() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      if (audioCtx.state !== 'running') return false;

      const now = audioCtx.currentTime;
      const notes = [
        { freq: 587.33, offset: 0, dur: 0.22, gain: 0.095 },
        { freq: 880.0, offset: 0.11, dur: 0.28, gain: 0.085 }
      ];
      for (const n of notes) {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, now + n.offset);
        g.gain.setValueAtTime(0.0001, now + n.offset);
        g.gain.linearRampToValueAtTime(n.gain, now + n.offset + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.dur);
        osc.connect(g);
        g.connect(audioCtx.destination);
        osc.start(now + n.offset);
        osc.stop(now + n.offset + n.dur + 0.02);
      }
      return true;
    } catch {
      return false;
    }
  }

  function playApprovalChime(overrideDataUrl = null) {
    const src = overrideDataUrl || nativeSoundDataUrl;
    if (src) {
      try {
        const audio = new Audio(src);
        audio.volume = 0.85;
        const p = audio.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {
            playSynthesizedFallbackChime();
          });
        }
        return true;
      } catch {}
    }
    preloadNativeApprovalSound();
    return playSynthesizedFallbackChime();
  }

  window.__agyPreviewApprovalAlert = (opts = {}) => {
    const { dataUrl = null, durationMs = 5000, title = '测试授权提示（预览）' } = opts || {};
    if (dataUrl) nativeSoundDataUrl = dataUrl;
    const prevTasks = tasks;
    const demoPermId = `perm-demo-${Date.now()}`;
    const demoTask = {
      id: 'agy-demo-preview',
      title: 'Gemini 授权提示预览',
      status: 'running',
      model: 'gemini-4-neon-high',
      parentConversationId: activeConv.id,
      parentConversationTitle: activeConv.title,
      pendingPermission: {
        id: demoPermId,
        title,
        options: [
          { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
          { optionId: 'deny', kind: 'reject_once', name: 'Deny' }
        ]
      }
    };
    tasks = [demoTask, ...prevTasks];
    render();
    schedule(() => {
      tasks = tasks.filter((t) => t.id !== 'agy-demo-preview');
      render();
    }, Math.max(1500, Number(durationMs) || 5000));
    return { ok: true, usedNativeSound: Boolean(nativeSoundDataUrl) };
  };

  function isGeminiPanelVisible() {
    return Boolean(overlay.isConnected && isVisible(overlay));
  }

  function findRightPanelToggleButton() {
    const toolbar = [...document.querySelectorAll('[role="toolbar"][aria-label="聊天工具栏"], [role="toolbar"]')].find(isVisible);
    if (!toolbar) return null;
    return (
      [...toolbar.querySelectorAll('button')]
        .filter(isVisible)
        .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0] || null
    );
  }

  function syncCornerBadgeOn(el, count) {
    if (!el || !el.isConnected) return;
    let badge = el.querySelector(':scope > .agy-corner-badge');
    if (count > 0) {
      if (getComputedStyle(el).position === 'static') {
        el.style.position = 'relative';
      }
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'agy-corner-badge';
        el.appendChild(badge);
      }
      badge.textContent = count > 9 ? '9+' : String(count);
    } else if (badge) {
      badge.remove();
    }
  }

  const delayedPermAlertTimers = new Map();

  function fireApprovalAlertForTasks(alertTasks) {
    if (!alertTasks || alertTasks.length === 0) return;
    const soundPlayed = playApprovalChime();
    const shouldNotifyOs =
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      (document.hidden || !document.hasFocus() || !isGeminiPanelVisible());
    if (shouldNotifyOs) {
      const first = alertTasks[0];
      const perm = first.pendingPermission;
      const body =
        alertTasks.length > 1
          ? tr(
              `${first.title || 'Gemini'} 等 ${alertTasks.length} 个子代理等待授权`,
              `${first.title || 'Gemini'} and ${alertTasks.length - 1} more need approval`
            )
          : `${first.title || 'Gemini'}：${perm?.title || tr('请求执行操作', 'Action requires approval')}`;
      try {
        const n = new Notification(tr('Gemini 需要授权', 'Gemini needs approval'), {
          body,
          tag: `agy-perm-${perm?.id || Date.now()}`,
          silent: soundPlayed
        });
        n.onclick = () => {
          try {
            window.focus();
          } catch {}
          openInNativeRightPanel(first.id);
          n.close();
        };
      } catch {}
    }
  }

  function syncApprovalBadgesAndAlerts() {
    const pendingTasks = tasks.filter((t) => Boolean(t.pendingPermission));
    const count = pendingTasks.length;

    // 1) Taskbar / Dock app icon numeric badge (only clear if we previously set it)
    if (typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function') {
      if (count > 0) {
        if (lastSetAppBadge !== count) {
          lastSetAppBadge = count;
          navigator.setAppBadge(count).catch(() => {});
        }
      } else if (lastSetAppBadge > 0) {
        lastSetAppBadge = 0;
        if (typeof navigator.clearAppBadge === 'function') {
          navigator.clearAppBadge().catch(() => {});
        }
      }
    }

    // 2) In-app top-right corner badges on Codex right-panel toggle button and Gemini tab
    document.querySelectorAll('.agy-corner-badge').forEach((b) => {
      const p = b.parentElement;
      if (!p || !p.isConnected) b.remove();
    });
    const toggleBtn = findRightPanelToggleButton();
    const geminiTab = patchedTabBtn && patchedTabBtn.isConnected ? patchedTabBtn : null;
    if (toggleBtn) syncCornerBadgeOn(toggleBtn, count);
    if (geminiTab) syncCornerBadgeOn(geminiTab, count);

    // Cancel any delayed chime timers for permissions that have already been resolved (e.g. by Codex)
    const activePermIds = new Set(pendingTasks.map((t) => t.pendingPermission?.id).filter(Boolean));
    for (const [pid, timerId] of delayedPermAlertTimers.entries()) {
      if (!activePermIds.has(pid)) {
        clearTimeout(timerId);
        delayedPermAlertTimers.delete(pid);
      }
    }

    // 3) One-shot sound + OS desktop notification ONLY when a brand-new permission request appears
    if (!permsHydrated) {
      for (const t of pendingTasks) {
        if (t.pendingPermission?.id) seenPermIds.add(t.pendingPermission.id);
      }
      permsHydrated = true;
      return;
    }

    const immediateAlert = [];
    const delayedAlert = [];
    for (const t of pendingTasks) {
      const pid = t.pendingPermission?.id;
      if (pid && !seenPermIds.has(pid)) {
        seenPermIds.add(pid);
        // For MCP-managed subagents, give Codex a brief 3.5s window to review & resolve before chiming
        if (t.source === 'mcp') delayedAlert.push(t);
        else immediateAlert.push(t);
      }
    }
    if (seenPermIds.size > 200) {
      seenPermIds.clear();
      for (const id of activePermIds) seenPermIds.add(id);
    }

    if (immediateAlert.length > 0) {
      fireApprovalAlertForTasks(immediateAlert);
    }

    for (const t of delayedAlert) {
      const pid = t.pendingPermission?.id;
      if (!pid || delayedPermAlertTimers.has(pid)) continue;
      const timerId = setTimeout(() => {
        delayedPermAlertTimers.delete(pid);
        const stillPending = tasks.filter((item) => item.pendingPermission?.id === pid);
        if (stillPending.length > 0) {
          fireApprovalAlertForTasks(stillPending);
        }
      }, 3500);
      delayedPermAlertTimers.set(pid, timerId);
    }
  }

  function render() {
    ensureMounted();
    syncApprovalBadgesAndAlerts();
    const scopedTasks = tasks.filter(isTaskInActiveConv);
    const globalPendingPermTasks = tasks.filter((t) => Boolean(t.pendingPermission));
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

    // Include ALL pending-approval tasks globally (even from other chats) + active tasks in current chat
    const activeById = new Map();
    for (const t of globalPendingPermTasks) activeById.set(t.id, t);
    for (const t of scopedTasks) {
      if (t.status === 'running' || Boolean(t.pendingPermission)) activeById.set(t.id, t);
    }
    const activeItems = [...activeById.values()];
    const pendingPermTasks = activeItems.filter((t) => Boolean(t.pendingPermission));
    const pillTrigger = bar.querySelector('#agy-pill-btn');
    const pillBadge = bar.querySelector('#agy-pill-badge');
    if (pillTrigger) pillTrigger.classList.toggle('has-perm', pendingPermTasks.length > 0);
    if (pillBadge) {
      pillBadge.style.display = pendingPermTasks.length > 0 ? 'inline-flex' : 'none';
      pillBadge.textContent = pendingPermTasks.length > 9 ? '9+' : String(pendingPermTasks.length);
    }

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
            ? tr('Gemini 子智能体待授权', 'Gemini approval needed')
            : tr(`${activeItems.length} 个 Gemini 子智能体运行中`, `${activeItems.length} Gemini ${activeItems.length === 1 ? 'subagent' : 'subagents'} running`);
      }
      if (headLabel) {
        headLabel.textContent =
          pendingPermTasks.length > 0
            ? tr('待授权 / 运行中的子智能体', 'Pending / Running Gemini subagents')
            : tr('运行中的 Gemini 子智能体', 'Running Gemini subagents');
      }
      if (headCnt) headCnt.textContent = String(activeItems.length);
      if (popList) {
        popList.innerHTML = '';
        for (const t of activeItems) {
          const row = document.createElement('div');
          row.className = 'agy-pill-row';
          row.setAttribute('role', 'button');
          row.tabIndex = 0;
          const perm = t.pendingPermission;
          const dotColor = perm ? '#f5b731' : '#4c82fb';
          const modelLabel =
            (latestSnapshot?.availableModels || []).find((m) => m.modelId === t.model)?.name ||
            t.model ||
            'Gemini';
          const subText = perm
            ? `${tr('等待授权', 'Approval needed')}：${perm.title}`
            : `Antigravity / ${modelLabel}`;
          row.innerHTML = `<span class="agy-pill-dot" style="background:${dotColor};"></span><span class="agy-pill-row-body"><span class="agy-pill-row-title"></span><span class="agy-pill-row-sub"></span></span>`;
          row.querySelector('.agy-pill-row-title').textContent = t.title || 'Gemini 子智能体';
          row.querySelector('.agy-pill-row-sub').textContent = subText;
          if (perm && perm.id) {
            const actions = document.createElement('span');
            actions.className = 'agy-pill-actions';
            // Persistent choices require reviewing the named option on the full card.
            for (const kind of ['allow_once', 'reject_once']) {
              const matches = perm.options.filter((o) => o.kind === kind);
              if (matches.length !== 1 || !matches[0].optionId) continue;
              const { optionId } = matches[0];
              const allow = kind === 'allow_once';
              const button = document.createElement('button');
              button.type = 'button';
              button.className = allow ? 'agy-pill-act-btn allow' : 'agy-pill-act-btn';
              button.textContent = allow ? tr('允许一次', 'Allow once') : tr('拒绝一次', 'Deny once');
              button.addEventListener('click', (e) => {
                e.stopPropagation();
                window.__agyHostApi(`/permissions/${encodeURIComponent(perm.id)}/resolve`, 'POST', { optionId })
                  .catch(() => {});
              });
              actions.appendChild(button);
            }
            row.appendChild(actions);
          }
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
  domObs.observe(document.body, {
    childList: true, subtree: true, attributeFilter: ['hidden', 'aria-hidden', 'data-state']
  });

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

  detectActiveConversation();
  if (prevOverlayPanel && prevOverlayPanel.isConnected) {
    mountIntoPanel(prevOverlayPanel);
  }

  window.__agyCodexCleanup = () => {
    events.abort();
    clearTimeout(convProbeTimer);
    for (const timer of timers) clearTimeout(timer);
    for (const timer of delayedPermAlertTimers.values()) clearTimeout(timer);
    for (const { reject } of pendingReplies.values()) reject(new Error('Sidebar reloaded'));
    pendingReplies.clear();
    snapListeners.clear();
    themeObs.disconnect();
    domObs.disconnect();
    document.removeEventListener('click', onChatAgyToolClick, false);
    document.querySelectorAll('.agy-corner-badge').forEach((b) => b.remove());
    if (lastSetAppBadge > 0 && typeof navigator !== 'undefined' && typeof navigator.clearAppBadge === 'function') {
      lastSetAppBadge = 0;
      navigator.clearAppBadge().catch(() => {});
    }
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

  window.addEventListener('agy-locale-change', () => render(), { signal: events.signal });
  sampleHostTokens();
  detectActiveConversation();
  render();
})();

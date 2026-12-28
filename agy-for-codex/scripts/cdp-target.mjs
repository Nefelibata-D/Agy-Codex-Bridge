// This predicate also runs inside the renderer. A window can navigate between
// discovery and injection, so the URL from /json/list alone isn't sufficient.
export function isAppDocument(href) {
  if (typeof href !== 'string' || !URL.canParse(href)) return false;
  const url = new URL(href);
  if (url.protocol !== 'app:' || url.host !== '-' || url.pathname !== '/index.html') return false;
  const routes = [...url.searchParams.getAll('initialRoute'), ...new URLSearchParams(url.hash.slice(1)).getAll('initialRoute')];
  return !routes.some((route) => route.split(/[?#]/, 1)[0] === '/avatar-overlay');
}

export const mainDocument = `(${isAppDocument})(location.href) &&
  window === window.top && !!document.querySelector('[data-app-shell-main-surface]')`;

// Probe only the host shell and focus. Do not bind the bridge, send task data
// or evaluate the sidebar bundle in a candidate window.
function probe(page) {
  return new Promise((resolve) => {
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    const events = new AbortController();
    const options = { signal: events.signal };
    const timer = setTimeout(() => finish(null), 1500);
    function finish(focused) {
      clearTimeout(timer);
      events.abort();
      if (typeof focused === 'boolean') return resolve({ ws, focused });
      ws.close();
      resolve(null);
    }
    ws.addEventListener('close', () => finish(null), options);
    ws.addEventListener('error', () => finish(null), options);
    ws.addEventListener('open', () => ws.send(JSON.stringify({
      id: 0, method: 'Runtime.evaluate',
      params: { expression: `(${mainDocument}) ? document.hasFocus() : null`, returnByValue: true }
    })), options);
    ws.addEventListener('message', ({ data }) => {
      let response;
      try { response = JSON.parse(String(data)); } catch { return; }
      if (response.id === 0) finish(response.result?.result?.value);
    }, options);
  });
}

export async function connectMainWindow(pages) {
  if (!Array.isArray(pages)) return null;
  const candidates = pages.filter((p) => p?.type === 'page' && p.webSocketDebuggerUrl && isAppDocument(p.url));
  const results = await Promise.allSettled(candidates.map(probe));
  const windows = results.flatMap((r) => r.status === 'fulfilled' && r.value?.ws.readyState === WebSocket.OPEN ? [r.value] : []);
  const choices = windows.length > 1 ? windows.filter((w) => w.focused) : windows;
  const selected = choices.length === 1 ? choices[0].ws : null;
  for (const { ws } of windows) if (ws !== selected) ws.close();
  return selected;
}

// Studio's graphic preview frame: runs inside <iframe sandbox="allow-scripts"> (empty origin: cannot read cookies,
// the API or the parent page). Receives the scene from the parent page via postMessage: {type:'scene', css, html, G} (HTML/CSS built
// server-side by edit/graphics.mjs, text already escaped — exactly like the HyperFrames layer), then {type:'t', t} to draw the right frame (gfxRender is pure in t).
(() => {
  let G = []; let last = 0;
  const root = document.getElementById('root');
  const css = document.getElementById('gcss');
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent) return; // only accept messages from the containing page
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'scene' && typeof m.html === 'string' && typeof m.css === 'string' && Array.isArray(m.G)) {
      css.textContent = m.css;
      root.innerHTML = m.html; // inside the sandbox; HTML from the server (already escaped) — no data can run out of the frame
      G = m.G;
      try { window.gfxRender(last, G); } catch { /* scene not ready yet */ }
    } else if (m.type === 't' && Number.isFinite(m.t)) {
      last = m.t;
      try { window.gfxRender(m.t, G); } catch { /* ignore */ }
    }
  });
  window.parent.postMessage({ type: 'gfx-ready' }, '*');
})();

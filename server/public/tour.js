// First-run product tour: spotlight coach marks over the WhynotFree UI.
// Spans two pages (/ and /script), no framework, no build step. Copy comes from
// i18n.js (window.I18N). Completion is remembered in localStorage; progress
// across a page navigation is handed over in sessionStorage.
(() => {
  const I = window.I18N;
  const t = (k, v) => I.t(k, v);
  const KEY = 'whynotfree-tour-v1';       // 'done' once finished or skipped
  const SKEY = 'whynotfree-tour-state';   // {active, step} while the tour spans pages

  // One ordered tour across both pages. `page` decides where a step renders,
  // `target` is a CSS selector (none = centred welcome), `cta` replaces Next
  // with a button that navigates, `tab` switches tabs before measuring.
  const STEPS = [
    { page: 'main', title: 'tour.s1.title', body: 'tour.s1.body' },
    { page: 'main', target: '.tabs-row .script-open', title: 'tour.s2.title', body: 'tour.s2.body', cta: { label: 'tour.openStudio', to: '/script' } },

    { page: 'script', target: '#ssIdea', title: 'tour.sIdea.title', body: 'tour.sIdea.body' },
    { page: 'script', target: '.ss-grid2', title: 'tour.sFormat.title', body: 'tour.sFormat.body' },
    { page: 'script', target: '#ssGo', title: 'tour.sWrite.title', body: 'tour.sWrite.body' },
    { page: 'script', target: '.ss-out', title: 'tour.sResult.title', body: 'tour.sResult.body', cta: { label: 'tour.backBuilder', to: '/' } },

    { page: 'main', target: '#grid', title: 'tour.s3.title', body: 'tour.s3.body' },
    { page: 'main', target: '.filters', title: 'tour.s4.title', body: 'tour.s4.body' },
    { page: 'main', target: '#picked', title: 'tour.s5.title', body: 'tour.s5.body' },
    { page: 'main', target: '#content', title: 'tour.s6.title', body: 'tour.s6.body' },
    { page: 'main', target: '.dur', title: 'tour.s7.title', body: 'tour.s7.body' },
    { page: 'main', target: '#audioPanel', title: 'tour.s8.title', body: 'tour.s8.body' },
    { page: 'main', target: '#mode', title: 'tour.s9.title', body: 'tour.s9.body' },
    { page: 'main', target: '#go', title: 'tour.s10.title', body: 'tour.s10.body' },
    { page: 'main', target: '#jobs', title: 'tour.s11.title', body: 'tour.s11.body' },
    { page: 'main', target: '.tabs', title: 'tour.s12.title', body: 'tour.s12.body' },
  ];
  const TOTAL = STEPS.length;

  const $ = (s, el = document) => el.querySelector(s);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Which of the two pages we are on.
  const currentPage = () => (location.pathname.replace(/\.html$/, '') === '/script' ? 'script' : 'main');
  const pageUrl = (page) => (page === 'script' ? '/script' : '/');

  // Cross-page hand-off: remember the step to resume, then navigate.
  function readState() {
    try { const v = sessionStorage.getItem(SKEY); return v ? JSON.parse(v) : null; } catch { return null; }
  }
  function saveState(step) {
    try { sessionStorage.setItem(SKEY, JSON.stringify({ active: true, step })); } catch { /* storage blocked */ }
  }
  function clearState() {
    try { sessionStorage.removeItem(SKEY); } catch { /* storage blocked */ }
  }
  function navigate(to, step) {
    saveState(step);
    location.href = to;
  }

  const state = { i: 0, open: false, el: null, returnTo: null };
  let root, ring, card, countEl, titleEl, bodyEl, dotsEl, skipBtn, backBtn, nextBtn;
  let raf = 0;

  // ---------- DOM ----------
  function build() {
    root = document.createElement('div');
    root.className = 'tour';
    root.hidden = true;
    root.innerHTML = `
      <div class="tour-ring" aria-hidden="true" hidden></div>
      <div class="tour-catch" aria-hidden="true"></div>
      <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle">
        <div class="tour-count" id="tourCount"></div>
        <h2 class="tour-title" id="tourTitle"></h2>
        <p class="tour-body"></p>
        <div class="tour-dots" aria-hidden="true"></div>
        <div class="tour-actions">
          <button type="button" class="tour-skip"></button>
          <span class="tour-nav">
            <button type="button" class="tour-back"></button>
            <button type="button" class="tour-next"></button>
          </span>
        </div>
      </div>`;
    document.body.append(root);

    ring = $('.tour-ring', root);
    card = $('.tour-card', root);
    countEl = $('#tourCount', root);
    titleEl = $('#tourTitle', root);
    bodyEl = $('.tour-body', root);
    dotsEl = $('.tour-dots', root);
    skipBtn = $('.tour-skip', root);
    backBtn = $('.tour-back', root);
    nextBtn = $('.tour-next', root);

    skipBtn.addEventListener('click', () => finish());
    backBtn.addEventListener('click', back);
    nextBtn.addEventListener('click', advance);
    $('.tour-catch', root).addEventListener('click', advance);

    // Keep Tab inside the dialog while it is modal.
    card.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = [...card.querySelectorAll('button')].filter((b) => !b.hidden && b.offsetParent !== null);
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  // ---------- lifecycle ----------
  function start(index = 0) {
    if (!root) build();
    if (state.open) { goTo(index, 1); return; }
    state.open = true;
    state.i = index;
    state.returnTo = document.activeElement;
    root.hidden = false;
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, { passive: true });
    if (!goTo(index, 1)) close();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.el = null;
    root.hidden = true;
    window.removeEventListener('resize', onViewport);
    window.removeEventListener('scroll', onViewport);
    cancelAnimationFrame(raf);
    if (state.returnTo && typeof state.returnTo.focus === 'function') state.returnTo.focus({ preventScroll: true });
  }

  // Done or Skip: remember completion and drop the cross-page state.
  function finish() {
    try { localStorage.setItem(KEY, 'done'); } catch { /* storage blocked: just close */ }
    clearState();
    close();
  }

  // Move the tour to a global step, skipping targets missing on this page and
  // handing over to the other page when the step lives there.
  function goTo(i, dir = 1) {
    while (i >= 0 && i < TOTAL) {
      const s = STEPS[i];
      // Only skip a missing target for steps that would render on this page.
      if (s.page === currentPage() && s.target && !document.querySelector(s.target)) { i += dir; continue; }
      break;
    }
    if (i < 0 || i >= TOTAL) return false;
    if (STEPS[i].page !== currentPage()) { navigate(pageUrl(STEPS[i].page), i); return true; }
    state.i = i;
    show();
    return true;
  }

  function advance() {
    const step = STEPS[state.i];
    if (step.cta) { navigate(step.cta.to, state.i + 1); return; }
    if (state.i >= TOTAL - 1) { finish(); return; }
    if (!goTo(state.i + 1, 1)) finish();
  }

  function back() {
    if (state.i <= 0) return;
    goTo(state.i - 1, -1);
  }

  // ---------- rendering ----------
  function show() {
    const step = STEPS[state.i];

    // Steps may need another tab open before the target is measurable.
    if (step.tab) $(`.tab[data-tab="${step.tab}"]`)?.click();
    state.el = step.target ? document.querySelector(step.target) : null;

    countEl.textContent = t('tour.counter', { n: state.i + 1, total: TOTAL });
    titleEl.textContent = t(step.title);
    bodyEl.textContent = t(step.body);
    skipBtn.textContent = t('tour.skip');
    backBtn.textContent = t('tour.back');
    backBtn.hidden = state.i === 0;
    nextBtn.textContent = step.cta
      ? t(step.cta.label)
      : state.i === TOTAL - 1 ? t('tour.done') : t('tour.next');

    dotsEl.textContent = '';
    for (let k = 0; k < TOTAL; k++) {
      const d = document.createElement('span');
      d.className = 'tour-dot' + (k === state.i ? ' on' : '');
      dotsEl.append(d);
    }

    if (state.el) reveal(state.el);
    else { ring.hidden = true; position(); }

    nextBtn.focus({ preventScroll: true });
  }

  // Scroll the target into view, then keep repositioning while the smooth
  // scroll is still in flight so the ring tracks it.
  function reveal(el) {
    ring.hidden = false;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: reduced() ? 'auto' : 'smooth' });
    if (reduced()) { position(); return; }

    const started = performance.now();
    let lastTop = null;
    let stable = 0;
    const tick = () => {
      if (!state.open || state.el !== el) return;
      position();
      const top = el.getBoundingClientRect().top;
      if (lastTop !== null && Math.abs(top - lastTop) < 0.5) stable += 1; else stable = 0;
      lastTop = top;
      if (stable < 3 && performance.now() - started < 900) raf = requestAnimationFrame(tick);
      else position();
    };
    raf = requestAnimationFrame(tick);
  }

  function onViewport() {
    if (!state.open) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(position);
  }

  // ---------- geometry ----------
  function position() {
    if (!state.open) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const narrow = vw <= 560;

    // Ring around the target (clamped to the viewport).
    let rect = null;
    if (state.el && state.el.isConnected) {
      rect = state.el.getBoundingClientRect();
      const pad = 6;
      const left = clamp(rect.left - pad, 4, vw - 4);
      const top = clamp(rect.top - pad, 4, vh - 4);
      const right = clamp(rect.right + pad, 4, vw - 4);
      const bottom = clamp(rect.bottom + pad, 4, vh - 4);
      ring.hidden = false;
      ring.style.left = left + 'px';
      ring.style.top = top + 'px';
      ring.style.width = Math.max(0, right - left) + 'px';
      ring.style.height = Math.max(0, bottom - top) + 'px';
    } else {
      ring.hidden = true;
    }

    // Card: bottom sheet on phones.
    if (narrow) {
      card.classList.add('sheet');
      card.style.left = '16px';
      card.style.right = '16px';
      card.style.bottom = '16px';
      card.style.top = 'auto';
      card.style.transform = 'none';
      card.style.width = 'auto';
      card.style.maxWidth = 'none';
      return;
    }
    card.classList.remove('sheet');
    card.style.width = '';
    card.style.maxWidth = '';

    // Welcome / no target: centre it.
    if (!rect) {
      card.style.left = '50%';
      card.style.top = '50%';
      card.style.right = 'auto';
      card.style.bottom = 'auto';
      card.style.transform = 'translate(-50%, -50%)';
      return;
    }

    // Anchor below the target, above when there is no room, then clamp.
    const gap = 14;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const ringTop = clamp(rect.top - 6, 4, vh - 4);
    const ringBottom = clamp(rect.bottom + 6, 4, vh - 4);

    const left = clamp(rect.left + rect.width / 2 - cw / 2, margin, Math.max(margin, vw - cw - margin));

    let top = ringBottom + gap;
    if (top + ch > vh - margin) {
      const above = ringTop - gap - ch;
      top = above >= margin ? above : vh - ch - margin; // no room either side: dock low
    }
    top = clamp(top, margin, Math.max(margin, vh - ch - margin));

    card.style.left = left + 'px';
    card.style.top = top + 'px';
    card.style.right = 'auto';
    card.style.bottom = 'auto';
    card.style.transform = 'none';
  }

  // ---------- keyboard ----------
  document.addEventListener('keydown', (e) => {
    if (!state.open) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); advance(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
  });

  // ---------- boot ----------
  // Replay from the Guide button: always step 1 on / (navigating there first).
  function replay() {
    if (currentPage() !== 'main') { navigate('/', 0); return; }
    clearState();
    start(0);
  }

  function init() {
    const btn = document.getElementById('tourStart');
    if (btn) btn.addEventListener('click', replay);

    const st = readState();
    if (st && st.active) {
      const idx = Number(st.step);
      // Resume only if that step belongs to this page; otherwise wait for the user to return.
      if (Number.isInteger(idx) && STEPS[idx] && STEPS[idx].page === currentPage()) start(idx);
      return;
    }

    let seen = false;
    try { seen = localStorage.getItem(KEY) !== null; } catch { seen = false; }
    // A fresh tour only ever starts on the main page.
    if (!seen && currentPage() === 'main') setTimeout(() => start(0), 600);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

// Single-page UI: template grid, script box, job list. No framework. Interface text comes from i18n.js (window.I18N).
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const I = window.I18N;
  const t = (k, v) => I.t(k, v);
  const status = (s) => (['scheduled', 'queued', 'generating', 'waiting_agent', 'previewing', 'rendering', 'done', 'error'].includes(s) ? t('st.' + s) : s);
  const RUNNING = ['queued', 'generating', 'previewing', 'rendering'];
  const CATS = ['faceless', 'ads', 'multi-style', 'viet-nam'];
  const catName = (c) => (CATS.includes(c) ? t('cat.' + c) : c);
  // Template source label (L13): built-in / mine (self-made) / community (imported pack). Pack text only goes into textContent (L9).
  const SOURCES = ['builtin', 'local', 'pack'];
  const srcOf = (x) => (SOURCES.includes(x?.source) ? x.source : 'builtin');
  // Template 165 was authored here by us, not shipped by WhynotFree → show/sort/hide it with "Mine".
  // (Only the display group changes: srcOf still reports 'builtin' for restrictions and pack-lock notes.)
  const ADDED_BY_US = new Set(['165', '166', '167', '168', '169', '170', '171', '172', '173', '174', '175', '176', '177', '178', '179', '180', '181']);
  const groupOf = (x) => (ADDED_BY_US.has(String(x?.id)) ? 'local' : srcOf(x));
  const srcLabel = (x) => t('src.' + groupOf(x));
  /** Create an element: props {class, text, attrs:{}, data:{}}; children are elements or strings (which become text nodes). */
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    if (props.class) el.className = props.class;
    if (props.text != null) el.textContent = props.text;
    for (const [k, v] of Object.entries(props.attrs || {})) if (v != null && v !== false) el.setAttribute(k, v === true ? '' : String(v));
    for (const [k, v] of Object.entries(props.data || {})) el.dataset[k] = String(v);
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }
  const srcBadge = (x) => h('span', { class: 'src src-' + groupOf(x), text: srcLabel(x) });
  // what each template is built with (catalog technique), shown under every card
  const TECH_LABEL = { three: 'THREE.JS', 'webgl-shader': 'WEBGL', canvas2d: 'CANVAS', svg: 'SVG', dom: 'DOM' };
  const techTags = (x) => {
    const list = (Array.isArray(x.technique) ? x.technique : []).map((k) => TECH_LABEL[k] || String(k).toUpperCase());
    return list.length ? h('div', { class: 'tech', attrs: { 'aria-label': t('tech.aria') } }, list.map((s) => h('span', { class: 'tt', text: s }))) : null;
  };
  // Template name/description: the English version (nameEn, genreEn, blurbEn in templates/catalog.json) while the UI is in English.
  const loc = (x, f) => ((I.lang === 'en' && x[f + 'En']) || x[f] || '');
  // Short description: not all 163 templates have an English blurb, so showing the genre (genreEn) beats mixing in Vietnamese.
  const locBlurb = (x) => (I.lang === 'en' ? (x.blurbEn || x.genreEn || '') : (x.blurb || x.genre || ''));
  const modeLabel = (m) => ({ auto: t('modeLabel.auto'), api: t('modeLabel.api'), opencode: 'OpenCode', manual: t('modeLabel.manual') }[m]);
  const fmtTime = (iso) => new Date(iso).toLocaleString(I.locale, { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });
  // datetime-local returns local time without a zone → convert to a zoned ISO string so the server reads it correctly.
  const runAtValue = () => { const v = $('#runAt').value; return v ? new Date(v).toISOString() : undefined; };

  // Duration: seconds (90, 90s) or minutes:seconds (1:30). Same rules as parseDuration in generator/jobs.mjs.
  const DUR_MIN = 3, DUR_MAX = 600;
  function parseDur(v) {
    const s0 = String(v ?? '').trim().toLowerCase().replace(/\s+/g, '');
    if (!s0) return { error: t('dur.errEmpty') };
    let m, s;
    if ((m = /^(\d{1,4})(?:s|giây|giay)?$/.exec(s0))) s = Number(m[1]);
    else if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(s0))) s = Number(m[1]) * 60 + Number(m[2]);
    else if ((m = /^(\d{1,2})(?:m|p|phút|phut)$/.exec(s0))) s = Number(m[1]) * 60;
    else return { error: t('dur.errFmt') };
    if (s < DUR_MIN) return { error: t('dur.errMin') };
    if (s > DUR_MAX) return { error: t('dur.errMax') };
    return { s };
  }
  const fmtDur = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
  // Estimated time range: "40–120 seconds", "4–11 minutes", "2–5 hours"… (unit follows the upper bound)
  const dec = (x) => x.toFixed(1).replace('.', t('num.dec'));
  const fmtRange = (a, b) => (b < 120 ? `${Math.round(a)}–${Math.round(b)} ${t('unit.sec')}`
    : b < 7200 ? `${Math.max(1, Math.round(a / 60))}–${Math.round(b / 60)} ${t('unit.min')}` : `${dec(a / 3600)}–${dec(b / 3600)} ${t('unit.hour')}`);
  const durS = () => parseDur($('#duration').value).s;

  // Frame ratio: 9:16 (default) · 16:9 · 4:3 · 3:4 — same table as engine/ratio.mjs
  const RATIO_DIMS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '4:3': [1440, 1080], '3:4': [1080, 1440] };
  let ratio = '9:16';
  try { const r = localStorage.getItem('whynotfree.ratio'); if (RATIO_DIMS[r]) ratio = r; } catch { /* ignore */ }
  function setRatio(r, focus) {
    if (!RATIO_DIMS[r]) return;
    ratio = r;
    try { localStorage.setItem('whynotfree.ratio', r); } catch { /* ignore */ }
    document.querySelectorAll('.ratio[data-ratio]').forEach((b) => { const on = b.dataset.ratio === r; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    paintRatio();
  }
  function paintRatio() {
    const [w, h] = RATIO_DIMS[ratio];
    $('#ratioSize').textContent = `${w}×${h}`;
    $('#ratioHint').textContent = t('ratio.hint.' + ratio.replace(':', 'x'));
  }
  document.querySelectorAll('.ratio[data-ratio]').forEach((b) => b.addEventListener('click', () => setRatio(b.dataset.ratio)));
  document.querySelector('.ratios').addEventListener('keydown', (e) => {
    const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    const ids = Object.keys(RATIO_DIMS); const i = ids.indexOf(ratio);
    setRatio(ids[(i + keys[e.key] + ids.length) % ids.length], true);
  });



  let templates = [];
  let templatesState = 'loading'; // loading | ok | error
  // Picked templates (in click order). Normal mode: 1 at most. "Pick several": up to MAX_PICK, one job each.
  const MAX_PICK = 12;
  let picks = [];
  let multi = false;
  const one = () => (picks.length === 1 ? picks[0] : null);
  const pickIndex = (id) => picks.findIndex((x) => x.id === id);
  let cat = '';
  let srcFilter = ''; // '' | 'local' | 'pack' (the "Mine" / "Community" chips)
  let sortBy = 'default'; // default | best | new | name | category | difficulty
  let bestIntent = ''; // no free-text intent input anymore: "Best match" sort falls back to SORTS.best
  // Sources the user chose to hide (Built-in = the WhynotFree templates, local = Mine, pack = Community).
  // no source-hiding anymore: every template group is always listed  try { sortBy = localStorage.getItem('whynotfree-tpl-sort') || 'default'; } catch { /* ignore */ }
  let pollTimer = null;
  const JOB_PAGE = 6;
  let showAll = false;
  let allJobsCount = 0;

  // ---------- what's new ----------
  let update = null;
  function renderUpdate() {
    const box = $('#update-banner');
    const u = update;
    if (!box || !u) return;
    const tx = box.querySelector('.ub-text');
    tx.textContent = '';
    // u.changes[0] is the commit subject (git data); keep it as is
    tx.append(t('update.text', { n: u.behind, first: u.changes && u.changes[0] ? u.changes[0] : '' }));
    const c = document.createElement('code'); c.textContent = 'npm start';
    tx.append(c, t('update.after'));
  }
  async function checkVersion(retry = 3) {
    let d;
    try { d = await (await fetch('/api/version')).json(); } catch { return; }
    const u = d && d.update;
    if (!u) { if (retry > 0) setTimeout(() => checkVersion(retry - 1), 8000); return; }
    const box = $('#update-banner');
    if (!box || !u.ok || !u.behind) return;
    const key = 'whynotfree-hide-update-' + (u.upstream || '') + '-' + u.behind;
    try { if (localStorage.getItem(key)) return; } catch { /* ignore */ }
    update = u;
    renderUpdate();
    box.hidden = false;
    box.querySelector('.ub-close').onclick = () => { box.hidden = true; try { localStorage.setItem(key, '1'); } catch { /* ignore */ } };
  }
  setTimeout(checkVersion, 1500);

  // ---------- templates ----------
  async function loadTemplates() {
    templatesState = 'loading'; renderGrid();
    try {
      templates = await (await fetch('/api/templates')).json();
      templatesState = 'ok';
    } catch {
      templatesState = 'error';
    }
    renderGrid();
  }

  // Code shown on the card: built-in templates show "045"; pack templates show only the slug (the full code lives in aria-label / title).
  const shortId = (x) => (srcOf(x) === 'builtin' ? x.id : String(x.id).split('/').pop());
  const PLAY_SVG = 'M8 5v14l11-7z';
  function playIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path'); path.setAttribute('d', PLAY_SVG); svg.append(path);
    return svg;
  }
  function tplCard(x) {
    const k = pickIndex(x.id);
    const card = h('div', {
      class: `tpl${x.hasGuidance ? '' : ' off'}${k >= 0 ? ' sel' : ''}`, data: { id: x.id },
      attrs: { role: 'button', tabindex: 0, 'aria-disabled': String(!x.hasGuidance), 'aria-pressed': String(k >= 0),
        'aria-label': t('tpl.aria', { id: x.id, name: loc(x, 'name'), ready: x.hasGuidance, order: multi && k >= 0 ? k + 1 : 0 }) + ' · ' + srcLabel(x) },
    });
    if (multi && k >= 0) card.append(h('span', { class: 'order', text: k + 1, attrs: { 'aria-hidden': 'true' } }));
    // x.thumb is assembled by the server from a validated id/slug (/thumbs/045.webp, /pack-thumbs/<pack>/template-<slug>.webp, /poster/…)
    card.append(x.thumb ? h('img', { class: 'thumb', attrs: { src: x.thumb, alt: '', loading: 'lazy', decoding: 'async', width: 540, height: 960 } })
      : h('div', { class: 'thumb ph', text: t('tpl.noThumb') }));
    card.append(h('span', { class: 'badge' + (x.hasGuidance ? ' ready' : ''), text: t(x.hasGuidance ? 'tpl.ready' : 'tpl.noGuide') }));
    if (x.video) {
      const b = h('button', { class: 'play', data: { play: x.id }, attrs: { type: 'button', 'aria-label': t(x.videoKind === 'demo' ? 'tpl.playDemo' : 'tpl.playRef', { id: x.id }) } });
      b.append(playIcon());
      card.append(b);
    }
    card.append(h('div', { class: 'meta' },
      h('div', { class: 'id' }, srcBadge(x), h('span', { text: `${shortId(x)} · ${catName(x.category)}` }),
        x.hasEn ? h('span', { class: 'en-tag', text: 'EN', attrs: { title: t('glang.cardEn'), 'aria-label': t('glang.cardEn') } }) : false),
      h('div', { class: 't', text: loc(x, 'name') }),
      techTags(x)));
    if (srcOf(x) !== 'builtin') card.title = x.id;
    return card;
  }
  // Sorting for the template grid. "new" surfaces newly added templates first (highest numeric id).
  const numId = (x) => { const m = String(x.id).match(/^(\d+)/); return m ? Number(m[1]) : -1; };
  const SRC_RANK = { builtin: 0, local: 1, pack: 2 };
  const SORTS = {
    source: (a, b) => SRC_RANK[groupOf(a)] - SRC_RANK[groupOf(b)] || numId(a) - numId(b),
    new: (a, b) => numId(b) - numId(a) || String(b.id).localeCompare(String(a.id)),
    name: (a, b) => loc(a, 'name').localeCompare(loc(b, 'name'), undefined, { sensitivity: 'base' }),
    category: (a, b) => String(a.category).localeCompare(String(b.category)) || numId(a) - numId(b),
    difficulty: (a, b) => (Number(b.difficulty) || 0) - (Number(a.difficulty) || 0) || numId(b) - numId(a),
  };
  // "Best for" ranking: intent words (with a few synonym groups) scored against category, name/genre and blurb.
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const BEST_SYNONYMS = [
    [/stor(?:y|ies|ytelling)|narrative|tale/, ['story', 'narrative', 'tale']],
    [/faceless/, ['faceless']],
    [/\bads?\b|advertis|commercial|promo|launch|marketing/, ['ad', 'advertising', 'commercial', 'promo', 'launch']],
    [/review|unboxing/, ['review', 'unboxing']],
    [/explain|tutorial|how to|guide|educat/, ['explain', 'explainer', 'tutorial', 'guide', 'education']],
    [/news|finance|money/, ['news', 'finance', 'money']],
    [/podcast|interview|dialogue|conversation/, ['podcast', 'interview', 'dialogue', 'conversation']],
    [/music|visual/, ['music', 'visual']],
    [/viet ?nam/, ['vietnam', 'vietnamese']],
    [/social|tiktok|reels?|shorts?/, ['social', 'tiktok', 'reels', 'shorts']],
  ];
  function intentWords(q) {
    const f = fold(q);
    const set = new Set(f.split(/[^a-z0-9]+/).filter((w) => w.length > 2));
    for (const [re, add] of BEST_SYNONYMS) if (re.test(f)) for (const w of add) set.add(w);
    return [...set];
  }
  function bestScore(x, toks) {
    const cat = fold(x.category).replace(/[^a-z0-9]/g, ''), mid = fold(`${x.nameEn || ''} ${x.name || ''} ${x.genreEn || ''} ${x.genre || ''}`), low = fold(`${x.blurbEn || ''} ${x.blurb || ''}`);
    let sc = 0;
    for (const tk of toks) { if (cat.includes(tk)) sc += 4; if (mid.includes(tk)) sc += 2; if (low.includes(tk)) sc += 1; }
    if (x.narration && toks.some((tk) => ['story', 'narrative', 'tale', 'podcast'].includes(tk))) sc += 1;
    return sc;
  }
  function renderGrid() {
    const grid = $('#grid');
    if (templatesState !== 'ok') {
      grid.replaceChildren(h('div', { class: 'empty-grid', text: t(templatesState === 'error' ? 'grid.loadErr' : 'grid.loading') }));
      return;
    }
    const q = $('#q').value.trim().toLowerCase();
    const readyOnly = $('#readyOnly').checked;
    const list = templates.filter((x) => (!cat || x.category === cat) && (!srcFilter || groupOf(x) === srcFilter) && (!readyOnly || x.hasGuidance) &&
      (!q || `${x.name} ${x.nameEn || ''} ${x.genre} ${x.genreEn || ''} ${x.blurb} ${x.blurbEn || ''}`.toLowerCase().includes(q) || String(x.id).includes(q)));
    const toks = intentWords(bestIntent);
    if (sortBy === 'best' && toks.length) list.sort((a, b) => bestScore(b, toks) - bestScore(a, toks) || numId(b) - numId(a));
    else if (SORTS[sortBy]) list.sort(SORTS[sortBy]);
    const ready = templates.filter((x) => x.hasGuidance).length;
    $('#tplCount').textContent = t('pick.count', { ready, total: templates.length });
    if (!list.length) {
      const empty = h('div', { class: 'empty-grid', text: t(srcFilter && !q ? 'grid.emptySrc.' + srcFilter : 'grid.empty') });
      if (srcFilter && !q) empty.append(' ', h('button', { class: 'linkish', text: t('pack.importBtn'), data: { packImport: 1 }, attrs: { type: 'button' } }));
      grid.replaceChildren(empty);
      return;
    }
    const focusId = document.activeElement?.closest?.('#grid .tpl')?.dataset.id;
    grid.classList.toggle('multi', multi);
    grid.replaceChildren(...list.map(tplCard));
    if (focusId) [...grid.querySelectorAll('.tpl')].find((el) => el.dataset.id === focusId)?.focus({ preventScroll: true });
  }

  // Lightweight toast (hides itself), e.g. when picking more than 12 templates.
  let noteTimer = null;
  function note(msg) {
    const el = $('#pickNote');
    el.textContent = msg;
    clearTimeout(noteTimer);
    if (msg) noteTimer = setTimeout(() => { el.textContent = ''; }, 4000);
  }

  function pick(id) {
    const x = templates.find((y) => y.id === id);
    if (!x || !x.hasGuidance) return;
    if (!multi) picks = [x];
    else {
      const k = pickIndex(id);
      if (k >= 0) picks.splice(k, 1);
      else if (picks.length >= MAX_PICK) { note(t('pick.max', { max: MAX_PICK })); return; }
      else picks.push(x);
    }
    note('');
    picksChanged();
  }
  function unpick(id) { const k = pickIndex(id); if (k >= 0) { picks.splice(k, 1); picksChanged(); } }
  function setMulti(on) {
    multi = on;
    $('#multiPick').checked = on;
    if (!on) picks = picks.slice(0, 1); // switched off: back to a single pick, keep the first template
    note('');
    picksChanged();
  }

  function picksChanged() {
    renderGrid();
    renderPicked();
    paintGlang();
    window.dispatchEvent(new Event('whynotfree:picked'));
    updateWhen();
    updateGo();
  }

  function renderPicked() {
    const box = $('#picked');
    if (!picks.length) {
      box.className = 'picked empty';
      box.textContent = multi ? t('picked.noneMulti', { max: MAX_PICK }) : t('picked.none');
      return;
    }
    if (!multi) {
      const x = picks[0];
      box.className = 'picked';
      const info = h('div', {}, h('div', { class: 't' }, srcBadge(x), ` ${shortId(x)} · ${loc(x, 'name')}`), h('div', { class: 'd', text: locBlurb(x) }));
      const tech = techTags(x); if (tech) info.append(tech);
      if (srcOf(x) !== 'builtin') info.append(h('div', { class: 'd lock', text: t('pack.lockedNote') }));
      box.replaceChildren(...(x.thumb ? [h('img', { attrs: { src: x.thumb, alt: '' } })] : []), info);
      return;
    }
    box.className = 'picked multi';
    const strip = h('ul', { class: 'strip', attrs: { 'aria-label': t('picked.strip') } }, picks.map((x, i) => h('li', { class: 'pk', attrs: { title: `${x.id} · ${loc(x, 'name')}` } },
      x.thumb ? h('img', { attrs: { src: x.thumb, alt: '' } }) : h('span', { class: 'ph' }),
      h('span', { class: 'n', text: i + 1, attrs: { 'aria-hidden': 'true' } }),
      h('button', { class: 'rm', text: '×', data: { unpick: x.id }, attrs: { type: 'button', 'aria-label': t('picked.remove', { id: x.id, name: loc(x, 'name') }) } }))));
    box.replaceChildren(
      h('div', { class: 'pm-head' }, h('span', { class: 't', text: t('picked.count', { n: picks.length }) }),
        h('button', { class: 'mini', text: t('picked.clear'), data: { clear: 1 }, attrs: { type: 'button' } })),
      strip);
  }

  let viewing = null;
  function viewerDesc(x) {
    return (x.videoKind === 'demo' ? t('viewer.demo') : x.videoKind === 'ref' ? t('viewer.ref') : '') + locBlurb(x);
  }
  function openViewer(id) {
    const x = templates.find((y) => y.id === id);
    if (!x) return;
    viewing = x;
    $('#vTitle').textContent = `${x.id} · ${loc(x, 'name')}`;
    $('#vDesc').textContent = viewerDesc(x);
    const v = $('#vVideo');
    v.hidden = !x.video;
    if (x.video) { v.src = x.video; v.play().catch(() => {}); }
    $('#viewer').showModal();
  }
  function closeViewer() { const v = $('#vVideo'); v.pause(); v.removeAttribute('src'); v.load(); $('#viewer').close(); viewing = null; }

  // ---------- form ----------
  function updateGo() {
    const n = $('#content').value.length;
    $('#chars').textContent = n;
    const enough = $('#content').value.trim().length >= 10;
    const dur = !!durS();
    const ok = picks.length > 0 && enough && dur;
    $('#go').disabled = !ok;
    $('#go').title = !picks.length ? t('go.needTpl') : !enough ? t('go.needText') : !dur ? t('go.badDur') : '';
    const rw = $('#rewrite');
    const many = picks.length > 1;
    rw.disabled = !ok || many || rwBusy;
    rw.title = rwBusy ? t('rw.busy') : !picks.length ? t('rw.needOne') : many ? t('rw.onlyOne') : !enough ? t('rw.needText') : !dur ? t('go.badDur') : '';
    rw.querySelector('span').textContent = t(rwBusy ? 'rw.btnBusy' : 'rw.btn');
    const hint = $('#rwHint');
    hint.classList.toggle('bad', many);
    hint.textContent = many ? t('rw.hintMany', { n: picks.length }) : t('rw.hint');
  }

  // ---------- duration ----------
  function updateDur() {
    const r = parseDur($('#duration').value);
    $('#duration').setAttribute('aria-invalid', r.error ? 'true' : 'false');
    document.querySelectorAll('.pre').forEach((b) => b.classList.toggle('on', Number(b.dataset.dur) === r.s));
    const hint = $('#durHint');
    hint.classList.toggle('bad', !!r.error);
    hint.textContent = r.error ? r.error + '.' : r.s >= 60 ? t('dur.eqLong', { s: r.s, f: fmtDur(r.s) }) : t('dur.eq', { s: r.s });
    const warn = $('#durWarn');
    if (r.s > 60) {
      warn.hidden = false;
      warn.textContent = t('dur.warn', { f: fmtDur(r.s), range: fmtRange(r.s / 8 * 20, r.s / 8 * 60), scenes: Math.round(r.s / 8) });
    } else warn.hidden = true;
    updateGo();
  }

  // ---------- script rewriting ----------
  let rwBusy = false;
  let rwResult = null; // the version the AI just wrote, not applied yet
  let rwUndo = null;   // the content from before "Use this version" was pressed
  let rwView = null;   // repaints the result box (called again on a language change)
  function rwShow(cls, html) { const b = $('#rwBox'); b.className = 'rw ' + cls; b.innerHTML = html; b.hidden = !html; }
  function rwSet(fn) { rwView = fn; if (fn) fn(); else rwShow('', ''); }
  async function rewrite() {
    const selected = one();
    if (rwBusy || !selected) return;
    const dur = durS();
    rwBusy = true; rwResult = null;
    const btn = $('#rewrite');
    btn.classList.add('busy');
    updateGo();
    rwSet(() => rwShow('load', esc(t('rw.loading', { id: selected.id, d: fmtDur(dur) }))));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 100_000);
    try {
      const r = await fetch('/api/rewrite', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ templateId: selected.id, content: $('#content').value, durationS: dur, guidanceLang: 'en' }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || t('err.status', { s: r.status }));
      rwResult = j;
      const eng = j.engine === 'api' ? (j.usage?.provider || 'API') : 'OpenCode';
      const cost = j.usage?.costUSD != null ? ` · ≈ $${Number(j.usage.costUSD).toFixed(3)}` : j.engine === 'api' && j.usage ? t('rw.costUnknown') : '';
      rwSet(() => rwShow('', `<div class="rw-h"><span>${esc(t('rw.title', { id: j.templateId, d: fmtDur(j.durationS) }))}</span><span class="eng">${esc(eng)}${esc(cost)}</span></div>
        <pre id="rwScript">${esc(j.script)}</pre>
        ${j.notes ? `<div class="rw-n">${esc(j.notes)}</div>` : ''}
        ${j.fallbackFrom ? `<div class="rw-n">${esc(t('rw.fallback', { why: j.fallbackFrom }))}</div>` : ''}
        <div class="rw-a"><button type="button" class="use" data-rw="use">${esc(t('rw.use'))}</button><button type="button" data-rw="drop">${esc(t('rw.drop'))}</button></div>`));
    } catch (e) {
      const msg = e.name === 'AbortError' ? null : e.message;
      rwSet(() => rwShow('err-box', esc(msg ?? t('rw.timeout'))));
    } finally {
      clearTimeout(timer);
      rwBusy = false;
      btn.classList.remove('busy');
      updateGo();
    }
  }
  $('#rwBox').addEventListener('click', (e) => {
    const a = e.target.closest('[data-rw]')?.dataset.rw;
    if (!a) return;
    if (a === 'use' && rwResult) {
      rwUndo = $('#content').value;
      $('#content').value = rwResult.script.slice(0, 4000);
      rwResult = null;
      appliedStory = null; // the content changed: drop the old story binding
      rwSet(() => rwShow('', `<div class="rw-h"><span>${esc(t('rw.replaced'))}</span></div><div class="rw-a"><button type="button" data-rw="undo">${esc(t('rw.undo'))}</button><button type="button" data-rw="close">${esc(t('rw.close'))}</button></div>`));
    } else if (a === 'undo' && rwUndo !== null) {
      $('#content').value = rwUndo; rwUndo = null;
      rwSet(null);
    } else { rwResult = null; rwSet(null); }
    updateGo();
  });

  // ---------- script sent from Script Studio (/script) ----------
  let stUndo = null;   // the content from before the Script Studio script arrived
  let stView = null;
  let appliedStory = null; // {story, content}: only sent with a job while the script box still holds this exact version
  function stShow(cls, html) { const b = $('#storyBox'); b.className = 'rw ' + cls; b.innerHTML = html; b.hidden = !html; }
  function stSet(fn) { stView = fn; if (fn) fn(); else stShow('', ''); }
  $('#storyBox').addEventListener('click', (e) => {
    const a = e.target.closest('[data-st]')?.dataset.st;
    if (!a) return;
    if (a === 'undo' && stUndo !== null) {
      $('#content').value = stUndo; stUndo = null; appliedStory = null;
    }
    stSet(null);
    updateGo();
  });

  async function submit() {
    $('#formErr').textContent = '';
    const btn = $('#go');
    if (!picks.length) return;
    // Soft gate: building with OpenCode while OpenCode is missing asks for the install first (an API provider can still build).
    const engineNow = $('#mode').value === 'auto' ? cfg.autoResolves : $('#mode').value;
    if (engineNow === 'opencode' && preq && !preq.items.find((i) => i.id === 'opencode')?.ok) {
      $('#formErr').textContent = t('preq.needOpencode');
      $('#prereqWrap')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    btn.disabled = true; btn.classList.add('busy'); btn.querySelector('span').textContent = t('go.sending');
    const batch = picks.length > 1;
    const common = { content: $('#content').value, durationS: durS(), aspect: ratio, mode: $('#mode').value, model: $('#model').value, opencodeModel: $('#ocModel')?.value || undefined, runAt: runAtValue(), audio: window.LumAudio?.value(), guidanceLang: 'en', ...(appliedStory && $('#content').value === appliedStory.content ? { story: appliedStory.story } : {}) };
    try {
      const r = await fetch(batch ? '/api/jobs/batch' : '/api/jobs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batch ? { templateIds: picks.map((x) => x.id), ...common } : { templateId: picks[0].id, ...common }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || t('form.jobErr'));
      const created = batch ? j.jobs : [j];
      if (created.length > JOB_PAGE) showAll = true; // the whole batch shows in the list
      await loadJobs();
      document.getElementById('job-' + created[0].id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (e) {
      $('#formErr').textContent = e.message + t('form.retry');
    } finally {
      btn.classList.remove('busy'); updateWhen(); updateGo();
    }
  }

  // ---------- jobs ----------
  async function loadJobs() {
    let jobs = [];
    try { jobs = await (await fetch('/api/jobs')).json(); } catch { return; }
    // detailed log for the running job
    allJobsCount = jobs.length;
    const detailed = await Promise.all(jobs.slice(0, showAll ? 60 : JOB_PAGE).map(async (j) =>
      (RUNNING.includes(j.status) || j.status === 'error' || j.status === 'waiting_agent')
        ? (await fetch('/api/jobs/' + j.id)).json().catch(() => j) : j));
    renderJobs(detailed);
    clearTimeout(pollTimer);
    if (jobs.some((j) => RUNNING.includes(j.status))) pollTimer = setTimeout(loadJobs, 2000);
    else if (jobs.some((j) => j.status === 'scheduled')) pollTimer = setTimeout(loadJobs, 10000);
  }

  function renderJobs(jobs) {
    const box = $('#jobs');
    if (!jobs.length) {
      box.innerHTML = `<div class="no-jobs">${t('jobs.empty')}</div>`;
      return;
    }
    // keep the playing video, do not repaint unchanged jobs (the signature includes the language: a VI/EN switch repaints the text)
    const prev = new Map([...box.querySelectorAll('.job')].map((el) => [el.id, el.dataset.sig]));
    const rows = jobs.map((j) => {
      const sig = `${j.status}|${j.updatedAt}|${I.lang}`;
      if (prev.get('job-' + j.id) === sig && j.status === 'done') return null;
      return { id: j.id, sig, html: jobHtml(j) };
    });
    const frag = [];
    jobs.forEach((j, i) => {
      const h = rows[i];
      if (!h) frag.push(document.getElementById('job-' + j.id));
      else {
        const d = document.createElement('div'); d.innerHTML = h.html.trim(); const el = d.firstChild; el.dataset.sig = h.sig;
        // the template name may be pack text (L9): textContent only
        const tt = el.querySelector('.tt'); if (tt) tt.textContent = t('job.tpl', { id: j.templateId, name: j.templateTitle || '' }) + (j.templateSource && j.templateSource !== 'builtin' ? ' · ' + t('src.' + (j.templateSource === 'local' ? 'local' : 'pack')) : '');
        frag.push(el);
      }
    });
    if (allJobsCount > frag.length) {
      const more = document.createElement('button');
      more.className = 'more'; more.type = 'button'; more.dataset.sig = 'more';
      more.textContent = showAll ? t('jobs.less') : t('jobs.more', { n: allJobsCount - frag.length });
      more.addEventListener('click', () => { showAll = !showAll; loadJobs(); });
      frag.push(more);
    } else if (showAll && allJobsCount > JOB_PAGE) {
      const less = document.createElement('button'); less.className = 'more'; less.type = 'button'; less.textContent = t('jobs.less');
      less.addEventListener('click', () => { showAll = false; loadJobs(); }); frag.push(less);
    }
    box.replaceChildren(...frag);
  }

  function jobHtml(j) {
    const running = RUNNING.includes(j.status);
    const media = j.links?.mp4
      ? `<video src="${j.links.mp4}" controls playsinline preload="metadata"></video>`
      : j.links?.preview ? `<img src="${j.links.preview}?v=${encodeURIComponent(j.updatedAt)}" alt="${esc(t('job.previewAlt'))}">`
      : `<span>${esc(t(running ? 'job.building' : j.status === 'waiting_agent' ? 'job.waitScene' : 'job.noImage'))}</span>`;
    const last = (j.log || []).slice(-1)[0] || '';
    const out = j.output ? `${j.output.width}×${j.output.height} · ${j.output.fps} · ${Number(j.output.duration).toFixed(1)}s` : '';
    const ar = RATIO_DIMS[j.aspect] ? j.aspect : '9:16';
    return `<article class="job${ar !== '9:16' ? ' wide-' + ar.replace(':', 'x') : ''}" id="job-${j.id}">
      <div class="media" style="aspect-ratio:${ar.replace(':', ' / ')}">${media}</div>
      <div>
        <div class="head"><span class="st ${j.status} ${running ? 'run' : ''}">${esc(status(j.status))}</span>
          <span class="tt"></span>
          ${running ? '' : `<button type="button" class="job-del" data-del="${j.id}" aria-label="${esc(t('job.deleteAria', { id: j.id }))}" title="${esc(t('job.delete'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v6M14 11v6"/></svg></button>`}</div>
        <div class="jid">${j.id} · ${fmtDur(j.durationS)} · ${ar} · ${esc(modeLabel(j.engine || j.mode) || j.mode)}${j.model && j.model.alias && (j.engine || j.mode) !== 'manual' ? ' · ' + esc(j.model.alias) : ''} ${out ? '· ' + out : ''}</div>
        ${j.status === 'scheduled' ? `<div class="cost">${esc(t('job.at', { t: fmtTime(j.runAt) }))}</div>` : ''}
        ${j.usage ? `<div class="cost">${esc(t(j.usage.costUSD == null ? 'job.apiNoCost' : 'job.api', { i: (j.usage.inputTokens / 1000).toFixed(1), o: (j.usage.outputTokens / 1000).toFixed(1), c: Number(j.usage.costUSD || 0).toFixed(3) }))}${j.usage.provider ? ' · ' + esc(j.usage.provider) : ''}</div>` : ''}
        ${j.output?.exported ? `<div class="cost">${esc(t('job.exported', { p: j.output.exported }))}</div>` : ''}
        <div class="content">${esc(j.content)}</div>
        ${running && last ? `<div class="jid">${esc(last)}</div>` : ''}
        ${j.status === 'error' ? `<div class="errmsg">${esc(j.error || t('job.errUnknown'))}${esc(t('job.errTail'))}</div>` : ''}
        ${j.status === 'waiting_agent' ? `<div class="cmd">${esc(t('job.agent', { prompt: j.paths?.prompt, scene: j.paths?.scene, id: j.id }))}</div>` : ''}
        <div class="links">
          ${j.links?.mp4 ? `<a href="${j.links.mp4}" download>${esc(t('job.mp4'))}</a>` : ''}
          ${j.links?.preview ? `<a href="${j.links.preview}" target="_blank" rel="noopener">${esc(t('job.preview'))}</a>` : ''}
          <a href="${j.links?.prompt}" target="_blank" rel="noopener">Prompt</a>
          ${j.links?.brief ? `<a href="${j.links.brief}" target="_blank" rel="noopener">Brief</a>` : ''}
          ${j.status === 'done' && j.links?.mp4 ? `<button type="button" class="to-studio" data-studio="${j.id}">${esc(t('job.studio'))}</button>` : ''}
          ${['waiting_agent', 'error', 'done'].includes(j.status) ? `<button data-render="${j.id}">${esc(t(j.status === 'done' ? 'job.rerender' : 'job.render'))}</button>` : ''}
          <button type="button" class="log-btn${j.status === 'error' ? ' bad' : ''}" data-log-kind="job" data-log-id="${j.id}">${esc(t(j.status === 'error' ? 'log.btnErr' : 'log.btn'))}</button>
        </div>
        ${running && j.log?.length ? `<details class="log"><summary>${esc(t('job.log', { n: j.log.length }))}</summary><pre>${esc(j.log.join('\n'))}</pre></details>` : ''}
      </div>
    </article>`;
  }

  async function rerender(id) {
    await fetch(`/api/jobs/${id}/render`, { method: 'POST' });
    loadJobs();
  }

  // ---------- events ----------
  $('#grid').addEventListener('click', (e) => {
    const play = e.target.closest('[data-play]');
    if (play) { e.stopPropagation(); openViewer(play.dataset.play); return; }
    const card = e.target.closest('.tpl');
    if (card) pick(card.dataset.id);
  });
  $('#grid').addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('tpl')) { e.preventDefault(); pick(e.target.dataset.id); }
  });
  $('#multiPick').addEventListener('change', (e) => setMulti(e.target.checked));
  $('#picked').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-unpick]');
    if (rm) { unpick(rm.dataset.unpick); ($('#picked [data-unpick]') || $('#multiPick')).focus(); return; }
    if (e.target.closest('[data-clear]')) { picks = []; picksChanged(); $('#multiPick').focus(); }
  });
  $('#q').addEventListener('input', renderGrid);
  $('#readyOnly').addEventListener('change', renderGrid);
  $('#tplSort').value = sortBy;
  $('#tplSort').addEventListener('change', (e) => { sortBy = e.target.value; try { localStorage.setItem('whynotfree-tpl-sort', sortBy); } catch { /* ignore */ } renderGrid(); });
  function setChip(c) {
    cat = c.dataset.cat || '';
    srcFilter = c.dataset.src || '';
    document.querySelectorAll('.filters .chip').forEach((x) => { x.classList.toggle('on', x === c); x.setAttribute('aria-checked', x === c); });
    renderGrid();
  }
  document.querySelectorAll('.filters .chip').forEach((c) => c.addEventListener('click', () => setChip(c)));
  // packs-panel.js: after installing/removing a pack → reload the grid; "Show in grid" → turn on the source chip
  window.addEventListener('whynotfree:packs', (e) => {
    const show = e.detail?.show;
    if (show) { const c = document.querySelector(`.filters .chip[data-src="${show === 'local' ? 'local' : 'pack'}"]`); if (c) setChip(c); }
    const removed = e.detail?.removed;
    if (removed) { picks = picks.filter((x) => !String(x.id).startsWith(removed + '/')); picksChanged(); }
    loadTemplates();
  });
  $('#content').addEventListener('input', updateGo);
  $('#rewrite').addEventListener('click', rewrite);
  $('#duration').addEventListener('input', updateDur);
  document.querySelectorAll('.pre').forEach((b) => b.addEventListener('click', () => { $('#duration').value = b.dataset.dur; updateDur(); }));
  $('#go').addEventListener('click', submit);
  $('#vClose').addEventListener('click', closeViewer);
  $('#viewer').addEventListener('cancel', (e) => { e.preventDefault(); closeViewer(); });
  $('#jobs').addEventListener('click', (e) => { const b = e.target.closest('[data-render]'); if (b) { b.disabled = true; rerender(b.dataset.render); } });
  $('#jobs').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const id = b.dataset.del;
    if (!confirm(t('job.deleteConfirm', { id }))) return;
    b.disabled = true;
    try {
      const r = await fetch('/api/jobs/' + encodeURIComponent(id), { method: 'DELETE' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      loadJobs();
    } catch (err) {
      alert(err.message);
      b.disabled = false;
    }
  });

  function updateWhen() {
    const v = $('#runAt').value;
    const btn = $('#go').querySelector('span');
    if (!btn.closest('.busy')) btn.textContent = t(v ? 'go.schedule' : 'go.build', { n: picks.length });
    $('#clearAt').hidden = !v;
  }
  $('#runAt').addEventListener('input', updateWhen);
  $('#clearAt').addEventListener('click', () => { $('#runAt').value = ''; updateWhen(); });
  updateWhen();

  let cfg = {};
  const modeHint = () => {
    const m = $('#mode').value;
    $('#modeHint').textContent = {
      auto: t('mode.hintAuto', { m: modeLabel(cfg.autoResolves) || '…' }),
      api: t('mode.hintApi'),
      opencode: t('mode.hintOpencode'),
      manual: t('mode.hintManual'),
    }[m] + (cfg.outputDir ? t('mode.hintExport') : '');
  };
  $('#mode').addEventListener('change', modeHint);
  // Model: auto = Opus for 3D/shader templates, Sonnet for 2D ones (cheaper, good enough for DOM/SVG/Canvas)
  const MODEL_NAME = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku' };
  const heavy = (x) => (x?.technique || []).some((y) => /three|webgl|shader/i.test(y));
  // A provider that is not Anthropic-compatible uses its own models: the Opus/Sonnet/Haiku box has no effect.
  const providerNote = () => (cfg.apiOfficial === false
    ? t('model.providerNote', { p: cfg.apiProviderLabel || cfg.apiProvider || 'API' }) : '');
  function modelHint() {
    if (picks.length > 1) return modelHintMany();
    const selected = one();
    const m = $('#model').value;
    const rec = selected ? (heavy(selected) ? 'opus' : 'sonnet') : null;
    const recTxt = rec ? t('model.rec', { heavy: heavy(selected), m: MODEL_NAME[rec] }) : t('model.pickFirst');
    const opt = $('#model').querySelector('[value=auto]');
    opt.textContent = rec ? t('model.autoRec', { m: MODEL_NAME[rec] }) : t('model.auto');
    const warn = m === 'haiku' && rec === 'opus' ? t('model.haikuWarn') : m !== 'auto' && rec && m !== rec ? t('model.override', { m: MODEL_NAME[m] }) : '';
    $('#modelHint').textContent = recTxt + warn + t('model.agentNote') + providerNote();
  }
  // Several templates: "3 2D templates → Sonnet, 1 3D/shader template → Opus" (each job picks for its own template).
  function modelHintMany() {
    const m = $('#model').value;
    const nHeavy = picks.filter(heavy).length, nLight = picks.length - nHeavy;
    $('#model').querySelector('[value=auto]').textContent = t('model.autoMany');
    const parts = [];
    if (nLight) parts.push(t('model.manyLight', { n: nLight, m: MODEL_NAME.sonnet }));
    if (nHeavy) parts.push(t('model.manyHeavy', { n: nHeavy, m: MODEL_NAME.opus }));
    const txt = m === 'auto' ? t('model.manyAuto', { parts: parts.join(', ') })
      : t('model.manyFixed', { n: picks.length, m: MODEL_NAME[m], parts: parts.join(', ') }) + (m === 'haiku' && nHeavy ? t('model.haikuWarnMany') : '');
    $('#modelHint').textContent = txt + t('model.agentNote') + providerNote();
  }
  $('#model').addEventListener('change', modelHint);
  window.addEventListener('whynotfree:picked', modelHint);
  modelHint();
  function loadConfig(first) {
    return fetch('/api/config').then((r) => r.json()).then((c) => {
      cfg = c;
      if (first) $('#mode').value = c.defaultMode;
      $('#mode').querySelector('[value=opencode]').disabled = !c.opencodeAvailable;
      $('#mode').querySelector('[value=api]').disabled = !c.apiAvailable;
      // API field label follows the selected provider (System check → AI provider)
      $('#mode').querySelector('[value=api]').textContent = 'API · ' + (c.apiProviderLabel || c.apiProvider || 'API');
      if ($('#mode').selectedOptions[0]?.disabled) $('#mode').value = 'auto';
      modeHint();
      modelHint();
    }).catch(() => {});
  }
  loadConfig(true);

  // ---------- OpenCode model: read from OpenCode itself, selectable, written as the default in opencode.json ----------
  let ocInfo = null;
  const OC_KEY = 'whynotfree.ocModel';
  const ocStored = () => { try { return localStorage.getItem(OC_KEY) || ''; } catch { return ''; } };
  function hintOpencode() {
    const sel = $('#ocModel'), h = $('#ocModelHint'), b = $('#ocSetDefault');
    if (!sel || !h) return;
    b.disabled = !sel.value;
    if (!ocInfo) { h.textContent = ''; return; }
    if (!ocInfo.installed) { h.textContent = t('ocModel.notInstalled'); return; }
    if (!ocInfo.models.length) { h.textContent = t('ocModel.noModels'); return; }
    h.textContent = (ocInfo.default ? t('ocModel.current', { m: ocInfo.default }) : t('ocModel.unknown'))
      + (ocInfo.envModel ? t('ocModel.env', { m: ocInfo.envModel }) : '') + ' ' + t('ocModel.how');
  }
  function renderOpencode() {
    const sel = $('#ocModel');
    if (!sel || !ocInfo) return;
    const keep = sel.value || ocStored();
    sel.replaceChildren();
    const follow = document.createElement('option');
    follow.value = '';
    follow.textContent = ocInfo.default ? t('ocModel.follow', { m: ocInfo.default }) : t('ocModel.followPlain');
    sel.appendChild(follow);
    const byProv = new Map();
    for (const id of ocInfo.models) {
      const i = id.indexOf('/'), prov = i < 0 ? id : id.slice(0, i);
      if (!byProv.has(prov)) byProv.set(prov, []);
      byProv.get(prov).push(id);
    }
    for (const [prov, ids] of byProv) {
      const g = document.createElement('optgroup');
      g.label = prov;
      for (const id of ids) {
        const o = document.createElement('option');
        o.value = id;
        o.textContent = id.slice(prov.length + 1);
        g.appendChild(o);
      }
      sel.appendChild(g);
    }
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
    hintOpencode();
  }
  function loadOpencode() {
    return fetch('/api/opencode').then((r) => r.json()).then((d) => { ocInfo = d; renderOpencode(); }).catch(() => {});
  }
  $('#ocModel')?.addEventListener('change', () => {
    try { localStorage.setItem(OC_KEY, $('#ocModel').value); } catch { /* ignore */ }
    hintOpencode();
  });
  $('#ocSetDefault')?.addEventListener('click', async () => {
    const model = $('#ocModel').value;
    if (!model) return;
    const b = $('#ocSetDefault');
    b.disabled = true;
    try {
      const r = await fetch('/api/opencode/default', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'error');
      ocInfo = { ...ocInfo, default: d.model };
      renderOpencode();
      $('#ocModelHint').textContent = t('ocModel.saved', { m: d.model, f: String(d.file).split(/[\\/]/).pop() });
    } catch (e) {
      $('#ocModelHint').textContent = e.message;
    } finally {
      b.disabled = !$('#ocModel').value;
    }
  });
  loadOpencode();
  window.addEventListener('focus', () => { if (ocInfo) loadOpencode(); });

  // Terminal mode: open OpenCode in a terminal window (it gets this app's tools over MCP from opencode.json).
  $('#terminalOpen')?.addEventListener('click', async () => {
    const hint = $('#terminalHint');
    try {
      const r = await fetch('/api/terminal/open', { method: 'POST' });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || String(r.status));
      hint.textContent = t('term.opened', { kind: j.terminal });
    } catch (e) {
      hint.textContent = t('term.err') + ' ' + e.message;
    }
  });

  // ---------- prerequisites: opencode + English voices, installed right inside the app ----------
  let preq = null;
  let preqTimer = null;
  async function loadPrereq() {
    clearTimeout(preqTimer);
    try { preq = await (await fetch('/api/prereqs')).json(); } catch { return; }
    renderPrereq();
    if (preq.install?.running) preqTimer = setTimeout(loadPrereq, 1500);
  }
  function renderPrereq() {
    const wrap = $('#prereqWrap');
    const list = $('#prereqList');
    if (!wrap || !list || !preq) return;
    const missing = preq.items.filter((i) => !i.ok);
    const inst = preq.install || {};
    wrap.hidden = !missing.length && !inst.running;
    $('#prereqBadge').textContent = missing.length ? t('preq.missing', { n: missing.length }) : t('preq.ok');
    list.replaceChildren(...preq.items.map((it) => {
      const li = document.createElement('li');
      li.className = 'prereq-row' + (it.ok ? ' ok' : '');
      const dot = document.createElement('span');
      dot.className = 'prereq-dot';
      dot.setAttribute('aria-hidden', 'true');
      const txt = document.createElement('div');
      txt.className = 'prereq-txt';
      const b = document.createElement('b');
      b.textContent = t(it.id === 'opencode' ? 'preq.opencode' : 'preq.voices');
      const s = document.createElement('span');
      s.textContent = it.id === 'opencode'
        ? (it.ok ? t('preq.opencodeOk', { v: it.value || '' }) : t('preq.opencodeMiss'))
        : (it.ok ? t('preq.voicesOk') : t('preq.voicesMiss', { list: (it.missing || []).join(', ') }));
      txt.append(b, s);
      li.append(dot, txt);
      if (!it.ok) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mini';
        btn.dataset.preq = it.id;
        btn.disabled = !!inst.running;
        btn.textContent = t(it.id === 'opencode' ? 'preq.installOpen' : 'preq.installVoices');
        li.append(btn);
      }
      return li;
    }));
    const box = $('#prereqRun');
    box.hidden = !inst.started;
    if (inst.started) {
      const log = $('#prereqLog');
      log.textContent = (inst.log || []).join('\n');
      log.scrollTop = log.scrollHeight;
      $('#prereqTime').textContent = inst.running ? inst.elapsedS + 's' : (inst.ok ? t('preq.installed') : t('preq.failed', { code: inst.code }));
    }
  }
  $('#prereqList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-preq]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const r = await fetch('/api/prereqs/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: btn.dataset.preq }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      preq = j;
      renderPrereq();
      preqTimer = setTimeout(loadPrereq, 1500);
    } catch (err) {
      $('#formErr').textContent = err.message;
      btn.disabled = false;
    }
  });
  loadPrereq();
  // doctor-panel.js: a key was just saved/removed → re-enable the "Claude API" box; a "First video" job was just created → reload the list
  window.addEventListener('whynotfree:config', () => loadConfig(false));
  window.addEventListener('whynotfree:jobs-reload', () => loadJobs());
  // The "Edit the content first" link on the First video card: prefill the form (template, script, duration, frame)
  window.addEventListener('whynotfree:prefill', (e) => {
    const d = e.detail || {};
    if (multi) setMulti(false);
    if (d.templateId && !picks.some((x) => x.id === d.templateId)) pick(d.templateId);
    if (typeof d.content === 'string') { $('#content').value = d.content; $('#content').dispatchEvent(new Event('input', { bubbles: true })); }
    if (d.durationS) { $('#duration').value = String(d.durationS); $('#duration').dispatchEvent(new Event('input', { bubbles: true })); }
    if (d.ratio) setRatio(d.ratio);
    $('#content').focus();
    $('#content').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // Language switch: repaint every string JS generated (static HTML text is handled by i18n.js).
  window.addEventListener('whynotfree:lang', () => {
    renderGrid();
    renderPicked();
    updateDur(); // also calls updateGo
    updateWhen();
    modeHint();
    modelHint();
    renderUpdate();
    paintRatio();
    paintGlang();
    if (rwView) rwView();
    if (viewing) $('#vDesc').textContent = viewerDesc(viewing);
    note(''); // the toast hides itself: clear it so languages never mix
    loadJobs();
  });

  // learn-panel.js just saved a "Mine" template → reload the list, filter to Mine and pick that template
  window.addEventListener('whynotfree:templates', async (e) => {
    await loadTemplates();
    const ref = e.detail?.pick;
    if (!ref) return;
    const chip = document.querySelector('.chip[data-cat="mine"]');
    if (chip) chip.click();
    if (multi) setMulti(false);
    pick(ref);
    document.querySelector(`#grid .tpl[data-id="${CSS.escape(ref)}"]`)?.scrollIntoView({ block: 'nearest' });
  });

  // ---------- script sent from Script Studio (/script): fill the Script box + attach the story when building ----------
  function applyPendingStory() {
    let pending = null;
    try {
      const raw = localStorage.getItem('whynotfree.pendingStory');
      localStorage.removeItem('whynotfree.pendingStory');
      if (raw) pending = JSON.parse(raw);
    } catch { /* ignore */ }
    if (!pending?.story?.scenes?.length || typeof pending.content !== 'string') return;
    const content = pending.content.slice(0, 4000);
    stUndo = $('#content').value;
    $('#content').value = content;
    $('#chars').textContent = content.length;
    appliedStory = { story: pending.story, content };
    const d = Number(pending.story.totalDurationS);
    if (Number.isFinite(d) && d >= 3 && d <= 600) $('#duration').value = String(Math.round(d));
    updateDur();
    document.querySelector('.tab[data-tab="tpl"]')?.click();
    stSet(() => stShow('', `<div class="rw-h"><span>${esc(t('script.banner'))}</span></div><div class="rw-a"><button type="button" data-st="undo">${esc(t('rw.undo'))}</button><button type="button" data-st="close">${esc(t('rw.close'))}</button></div>`));
    $('#content').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  updateDur();
  setRatio(ratio);  loadTemplates();
  loadJobs();
  applyPendingStory();
})();

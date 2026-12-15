// Shared "edit style" cards: the library at step 1 (preview before a clip exists) + the picker grid at step 2, and the detail dialog (big demo,
// description, traits read from the preset). Stateless: callers pass in the selected style / whether a clip exists.
// Data from GET /api/edit-options (styles[]: name, summary, fit, about, demo, thumb, traits). Server text only via textContent (P2, L9).
import { $, el, t, I, safeUrl, icon } from './util.js';

const HEX = /^#[0-9A-Fa-f]{6}$/;
const SRC = ['builtin', 'local', 'pack'];
export const srcOf = (s) => (SRC.includes(s?.source) ? s.source : 'builtin');
const en = () => I.lang === 'en';
export const styleName = (s) => (en() && s.nameEn ? s.nameEn : s.name);
export const styleSummary = (s) => (en() && s.summaryEn ? s.summaryEn : s.summary);
/** "Good for": the kind of content this style fits (falls back to the summary). */
export const styleFit = (s) => (en() ? s.fitEn || s.summaryEn || s.summary : s.fit || s.summary) || '';
/** Full description: first paragraph of the guide (VI) / aboutEn (EN). */
export const styleAbout = (s) => (en() ? s.aboutEn || s.summaryEn || s.summary : s.about || s.summary) || '';
const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ---- traits (read from the preset on the server: edit/jobs.mjs styleTraits) ----
const range = (r) => (Array.isArray(r) && r.length === 2 ? { a: r[0], b: r[1] } : null);
const cap1 = (x) => String(x).charAt(0).toUpperCase() + String(x).slice(1);
function gfxText(tr) {
  if (!tr.gfx?.length) return t('lib.gfx.none');
  const names = tr.gfx[0] === 'all' ? t('lib.gfx.all') : tr.gfx.map((g) => { const k = 'lib.g.' + g; const v = t(k); return v === k ? g : v; }).join(', ');
  const r = range(tr.gfxPerMin);
  return cap1(r ? `${names} · ${t('lib.perMin', r)}` : names);
}
function capText(tr) {
  const parts = [];
  if (tr.capWords) parts.push(t('lib.cap.words', { n: tr.capWords }));
  parts.push(t('lib.cap.pos.' + (tr.capPos || 'lower')));
  if (tr.ticker) parts.push(t('lib.cap.ticker'));
  if (tr.quote) parts.push(t('lib.cap.quote'));
  if (tr.capUpper) parts.push(t('lib.cap.upper'));
  if (tr.karaoke) parts.push(t('lib.cap.karaoke'));
  return cap1(parts.join(', '));
}
/** Translated music name (lib.m.<id>); unknown id gets its first letter capitalized. */
export const musicName = (id) => { const k = 'lib.m.' + id; const v = t(k); return v === k ? cap1(id) : v; };
const lenText = (tr) => { const r = range(tr.len); return !r ? t('lib.len.auto') : r.a === r.b ? t('lib.len.one', r) : t('lib.len.range', r); };

/** Trait rows for the detail dialog: [{k, label, value}]. Style without traits (old pack) → []. */
export function traitRows(s) {
  const tr = s.traits; if (!tr) return [];
  const rows = [];
  if (tr.pace) rows.push(['pace', t('lib.pace.' + tr.pace)]);
  rows.push(['cap', capText(tr)]);
  const z = range(tr.zoomPerMin);
  if (tr.zoomKind) rows.push(['zoom', t('lib.zoom.' + tr.zoomKind, z || { a: '?', b: '?' })]);
  rows.push(['gfx', gfxText(tr)]);
  if (tr.hook) rows.push(['hook', t('lib.hook.yes')]);
  rows.push(['len', lenText(tr)]);
  if (tr.music) rows.push(['music', musicName(tr.music)]);
  return rows.map(([k, value]) => ({ k, label: t('lib.t.' + k), value }));
}
/** 3 short labels on the card: pace · caption/graphic feel · length. */
export function traitChips(s) {
  const tr = s.traits; if (!tr) return [];
  const out = [];
  if (tr.pace) out.push(t('lib.chip.' + tr.pace));
  if (tr.gfx?.length) out.push(t('lib.chip.gfx'));
  else if (tr.quote) out.push(t('lib.chip.quote'));
  else if (tr.karaoke) out.push(t('lib.chip.karaoke'));
  else out.push(t('lib.chip.noGfx'));
  const r = range(tr.len);
  if (r) out.push(t(r.a === r.b ? 'lib.chip.lenOne' : 'lib.chip.len', r));
  else if (tr.hook) out.push(t('lib.chip.hook'));
  return out.slice(0, 3);
}

// ---- cards ----
function picOf(s) {
  const pic = el('span', 'pic');
  const thumb = safeUrl(s.thumb);
  if (thumb) { const img = el('img', null, null, { alt: '', loading: 'lazy', decoding: 'async', width: '360', height: '640' }); img.src = thumb; pic.append(img); }
  else { const ph = el('span', 'ph', styleName(s)); ph.style.setProperty('--sty-acc', HEX.test(String(s.accent || '')) ? s.accent : '#FF6B2C'); pic.append(ph); }
  if (safeUrl(s.demo)) { const b = el('span', 'demo-b'); b.append(icon('play'), el('span', null, t('lib.demo'))); pic.append(b); }
  if (srcOf(s) !== 'builtin') pic.append(el('span', 'src src-' + srcOf(s), t('src.' + srcOf(s))));
  return pic;
}
/**
 * One edit-style card.
 *  variant 'pick' (step 2): a radio inside a radiogroup, click = select.
 *  variant 'lib'  (step 1 library): button that opens the detail (and selects the style), with "good for" + trait chips.
 */
export function styleCard(s, { on = false, variant = 'pick' } = {}) {
  const lib = variant === 'lib';
  const b = el('button', 'sty' + (lib ? ' lib' : '') + (on ? ' on' : ''), null, { type: 'button', 'data-id': s.id });
  if (safeUrl(s.demo)) b.dataset.demo = s.demo;
  const fit = styleFit(s);
  if (lib) {
    b.setAttribute('aria-haspopup', 'dialog');
    b.dataset.ariaName = styleName(s); b.dataset.ariaFit = fit; b.dataset.ariaSrc = srcOf(s) !== 'builtin' ? ' · ' + t('src.' + srcOf(s)) : '';
    libAria(b, on);
  } else {
    b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1;
    b.setAttribute('aria-label', t('ed.styleAria', { name: styleName(s), summary: styleSummary(s) }) + ' · ' + t('src.' + srcOf(s)));
  }
  const body = el('span', 'sty-b');
  body.append(el('span', 'n', styleName(s)));
  if (fit) body.append(el('span', 'fit', fit));
  if (lib) { const chips = traitChips(s); if (chips.length) { const c = el('span', 'tr'); chips.forEach((x) => c.append(el('span', null, x))); body.append(c); } }
  b.append(picOf(s), body);
  return b;
}
/** Library card: screen-reader label + aria-current for the selected state. */
function libAria(b, on) {
  b.setAttribute('aria-label', t('lib.cardAria', { name: b.dataset.ariaName, fit: b.dataset.ariaFit, on }) + (b.dataset.ariaSrc || ''));
  if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
}
/** Marks the selected card in a grid (without redrawing): .on class + aria-checked (step 2) / aria-current + label (library). */
export function markCards(root, id) {
  root.querySelectorAll('.sty').forEach((x) => {
    const on = x.dataset.id === id;
    x.classList.toggle('on', on);
    if (x.getAttribute('role') === 'radio') { x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; }
    else if (x.classList.contains('lib')) libAria(x, on);
  });
}

// ---- animated demo on hover / keyboard focus (does not autoplay if the user turned motion off) ----
let playingCard = null; // only 1 demo plays on the whole page
function startDemo(card) {
  const src = safeUrl(card.dataset.demo); if (!src || reduced()) return;
  if (playingCard && playingCard !== card) stopDemo(playingCard);
  const pic = $('.pic', card); if (!pic) return;
  playingCard = card;
  let v = $('video', pic);
  if (!v) { v = el('video', 'demo-v', null, { muted: true, loop: true, playsinline: true, preload: 'auto', 'aria-hidden': 'true' }); v.muted = true; v.src = src; pic.append(v); }
  v.play().then(() => { if (playingCard === card) pic.classList.add('playing'); }).catch(() => {});
}
function stopDemo(card) {
  if (playingCard === card) playingCard = null;
  const pic = $('.pic', card); if (!pic) return;
  pic.classList.remove('playing');
  pic.querySelectorAll('video').forEach((v) => { v.pause(); v.removeAttribute('src'); v.load(); v.remove(); });
}
/** Stops the demo playing on a card (if any). */
export function stopAllDemos() { if (playingCard) stopDemo(playingCard); }
/** Wires a grid once (event delegation, keeps working when the grid redraws). */
export function wireDemoHover(root) {
  root.addEventListener('pointerover', (e) => { if (e.pointerType === 'touch') return; const c = e.target.closest('.sty'); if (c && !c.contains(e.relatedTarget)) startDemo(c); });
  root.addEventListener('pointerout', (e) => { const c = e.target.closest('.sty'); if (c && !c.contains(e.relatedTarget)) stopDemo(c); });
  root.addEventListener('focusin', (e) => { const c = e.target.closest('.sty'); if (c && c.matches(':focus-visible')) startDemo(c); });
  root.addEventListener('focusout', (e) => { const c = e.target.closest('.sty'); if (c) stopDemo(c); });
}

// ---- detail dialog ----
let dlg = null; let onUseCb = null; let returnFocusCb = null;
function ensureDialog() {
  if (dlg) return dlg;
  dlg = el('dialog', 'sty-dlg', null, { 'aria-labelledby': 'styDlgT' });
  dlg.id = 'styDlg';
  dlg.addEventListener('close', () => {
    const v = $('video', dlg); if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    // focus must not fall back to BODY: return it to the element the caller says (e.g. the selected card at step 2)
    const back = returnFocusCb?.(); returnFocusCb = null;
    if (back?.isConnected) back.focus();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // click on the dark backdrop = close
  document.body.append(dlg);
  return dlg;
}
/**
 * Opens the detail of a style. opts: { hasClip: clip already chosen?, onUse(s): primary button click, returnFocus(): element to focus when closing }.
 * Primary button: no clip → "Choose a clip to build this style" (calls onUse, the caller opens the file picker); clip → "Use this style".
 */
export function openStyleDetail(s, { hasClip = false, onUse = null, returnFocus = null } = {}) {
  const d = ensureDialog(); onUseCb = onUse; returnFocusCb = returnFocus;
  stopAllDemos();
  const media = el('div', 'sd-media');
  const demo = safeUrl(s.demo); const thumb = safeUrl(s.thumb);
  if (demo) {
    const v = el('video', null, null, { muted: true, loop: true, playsinline: true, preload: 'auto', 'aria-label': t('lib.demoAria', { name: styleName(s) }) });
    v.muted = true; if (thumb) v.poster = thumb; v.src = demo;
    if (reduced()) v.controls = true; else v.autoplay = true;
    media.append(v);
  } else {
    if (thumb) media.append(el('img', null, null, { src: thumb, alt: '', width: '360', height: '640' }));
    else { const ph = el('span', 'ph', styleName(s)); ph.style.setProperty('--sty-acc', HEX.test(String(s.accent || '')) ? s.accent : '#FF6B2C'); media.append(ph); }
    media.append(el('span', 'sd-nodemo', t('lib.noDemo')));
  }
  const info = el('div', 'sd-info');
  const head = el('div', 'sd-head');
  head.append(el('h2', null, styleName(s), { id: 'styDlgT' }));
  const x = el('button', 'sd-x', null, { type: 'button', 'aria-label': t('lib.close'), title: t('lib.close') }); x.append(icon('x'));
  x.addEventListener('click', () => d.close());
  head.append(x);
  info.append(head);
  const fit = styleFit(s);
  if (fit) { const p = el('p', 'sd-fit'); p.append(el('b', null, t('lib.fit') + ': '), fit); info.append(p); }
  info.append(el('p', 'sd-about', styleAbout(s)));
  const rows = traitRows(s);
  if (rows.length) {
    info.append(el('h3', null, t('lib.traitsH')));
    const dl = el('dl', 'sd-tr');
    for (const r of rows) dl.append(el('dt', null, r.label), el('dd', null, r.value));
    info.append(dl);
  }
  const act = el('div', 'sd-act');
  const use = el('button', 'btn pri', null, { type: 'button' });
  use.append(icon(hasClip ? 'check' : 'upload'), el('span', null, t(hasClip ? 'lib.use' : 'lib.useClip')));
  use.addEventListener('click', () => { d.close(); onUseCb?.(s); });
  const back = el('button', 'btn ghost', t('lib.back'), { type: 'button' });
  back.addEventListener('click', () => d.close());
  act.append(use, back);
  info.append(act);
  d.replaceChildren(media, info);
  if (!d.open) d.showModal();
  use.focus();
  if (demo && !reduced()) $('video', d)?.play().catch(() => {});
}
export const styleDetailOpen = () => !!dlg?.open;

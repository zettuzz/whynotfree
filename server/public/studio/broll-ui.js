// B-roll: the "My clip library" dialog (add/drag-drop, tags, search, move to trash, preview), the clip picker dialog (mine + free),
// the "Find b-roll" dialog (spots suggested from the speech + 3–4 clips per spot), grabbing clips from YouTube (search in the app / paste a link, the
// youtube-nocookie player via postMessage) and a guide for getting free Pexels/Pixabay keys.
// API: edit/broll-http.mjs. Server text (file names, tags, author, speech) only enters the DOM via textContent / value.
import { el, tx, icon, t, I, getJSON, postJSON, safeUrl, fmtDur, fmtT } from './util.js';

const PEXELS_URL = 'https://www.pexels.com/api/';
const PIXABAY_URL = 'https://pixabay.com/api/docs/';
/** Outbound link only accepts https from Pexels/Pixabay (the server already filters; filtered again here). */
const extUrl = (u) => (typeof u === 'string' && /^https:\/\/([a-z0-9-]+\.)*(pexels|pixabay)\.com\//i.test(u) ? u : null);
const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const errText = (e) => I.srv(e?.message || String(e));
/** YouTube source link (rebuilt by the server from the id): only accepts the exact watch?v=<id>[&t=Ns] form. */
const ytUrl = (u) => (typeof u === 'string' && /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}(&t=\d+s)?$/.test(u) ? u : null);
/** "1:05" / "1:02:03" / "75" → seconds; invalid → NaN (same rules as edit/broll-yt.mjs parseClock). */
export function parseClock(s) {
  const x = String(s ?? '').trim();
  const m = /^(?:(\d{1,2}):)?(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)$/.exec(x) || /^(\d{1,5}(?:\.\d{1,3})?)$/.exec(x);
  if (!m) return NaN;
  if (m.length === 2) return Number(m[1]);
  if (Number(m[3]) >= 60 || (m[1] !== undefined && Number(m[2]) >= 60)) return NaN;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}
const clock = (x) => { const s = Math.max(0, Math.round(x)); const h = Math.floor(s / 3600); const mm = Math.floor((s % 3600) / 60); const ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`; };
const YT_MAX = 60;

// ---- shared dialog (one <dialog>, content swapped) ----
let D = null; let backTo = null; let onClose = null;
function dialog(titleKey, { wide = false, vars } = {}) {
  if (!D) {
    D = el('dialog', 'br-dlg', null, { 'aria-labelledby': 'brDlgT' });
    D.addEventListener('close', () => {
      for (const v of D.querySelectorAll('video')) { v.pause(); v.removeAttribute('src'); v.load(); }
      for (const f of D.querySelectorAll('iframe.br-ytplayer')) f.remove(); // YouTube player: stop the sound when the dialog closes
      const cb = onClose; onClose = null; cb?.();
      if (backTo?.isConnected) backTo.focus(); backTo = null;
    });
    D.addEventListener('click', (e) => { if (e.target === D) D.close(); });
    document.body.append(D);
  }
  if (!D.open) backTo = document.activeElement;
  D.classList.toggle('wide', wide);
  const head = el('header', 'br-head');
  const h = el('h2', null, t(titleKey, vars), { id: 'brDlgT' });
  const x = el('button', 'btn ghost sm br-x', null, { type: 'button' }); x.append(icon('x'), el('span', null, t('br.close')));
  x.addEventListener('click', () => D.close());
  head.append(h, x);
  const body = el('div', 'br-body');
  D.replaceChildren(head, body);
  if (!D.open) D.showModal();
  return { d: D, body, head };
}
export const closeBroll = () => { if (D?.open) D.close(); };

// ---- library ----
let LIB = null;
export async function loadLib() { LIB = await getJSON('/api/broll/lib'); return LIB; }
export const libCache = () => LIB;

/** One clip card (mine or free): thumbnail, hover-preview (my videos), source tag. */
function mediaThumb(it, { label } = {}) {
  const box = el('div', 'br-th');
  const th = safeUrl(it.thumb);
  if (th) box.append(el('img', null, null, { src: th, alt: '', loading: 'lazy', decoding: 'async' }));
  else box.append(el('span', 'ph', it.kind === 'image' ? t('br.image') : t('br.video')));
  const url = safeUrl(it.url);
  if (url && it.kind !== 'image') {
    let v = null;
    const on = () => { if (!v) { v = el('video', null, null, { muted: true, playsinline: true, loop: true, preload: 'none', 'aria-hidden': 'true' }); v.muted = true; v.src = url; box.append(v); } v.play().catch(() => {}); };
    const off = () => { if (v) { v.pause(); v.currentTime = 0; } };
    box.addEventListener('pointerenter', on); box.addEventListener('pointerleave', off);
    box.addEventListener('focusin', on); box.addEventListener('focusout', off);
  }
  if (it.duration) box.append(el('span', 'dur mono', fmtDur(it.duration)));
  if (label) box.append(el('span', 'src', label));
  return box;
}

/** Library clip card: name, length, editable tags, View / Delete / (Use). */
function libCard(it, { pick, refresh }) {
  const c = el('article', 'br-card', null, { 'data-name': it.name });
  const yt = it.source?.type === 'youtube' ? it.source : null;
  c.append(mediaThumb(it, { label: yt ? t('br.ytSrc') : null }));
  const meta = el('div', 'br-meta');
  meta.append(el('b', 'nm', it.orig || it.name, { title: it.name }));
  if (yt) {
    // source: channel · timestamps + link to the exact spot on YouTube
    const src = el('p', 'br-ytsrc');
    src.append(el('span', null, t('br.ytSrcLine', { ch: yt.channel || 'YouTube', a: clock(yt.from || 0), b: clock(yt.to || 0) })));
    const href = ytUrl(yt.url);
    if (href) src.append(el('a', null, t('br.ytSrcLink'), { href, target: '_blank', rel: 'noopener noreferrer' }));
    meta.append(src);
  }
  const tags = el('div', 'br-tags', null, { 'aria-label': t('br.tagsAria', { name: it.orig || it.name }) });
  // undo: the tag just removed (shows an Undo button for a few seconds); focus: after redrawing, put the cursor back on the neighbouring × button or the input
  let undo = null; let undoTimer = 0;
  const save = async (list, focus) => {
    try { const r = await fetch(`/api/broll/lib/${encodeURIComponent(it.name)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: list }) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); it.tags = j.tags; paintTags(focus); return true; }
    catch (e) { status(t('br.tagErr', { e: errText(e) }), 'bad'); return false; }
  };
  const paintTags = (focus) => {
    const kids = it.tags.map((tg, k) => {
      const chip = el('span', 'chip tag', null, { role: 'listitem' });
      const x = el('button', 'tag-x', null, { type: 'button', 'aria-label': t('br.tagDel', { tag: tg }), title: t('br.tagDel', { tag: tg }), 'data-k': String(k) });
      x.append(icon('x'));
      x.addEventListener('click', async () => {
        const prev = [...it.tags];
        const n = it.tags.length - 1;
        if (!(await save(it.tags.filter((y) => y !== tg), n ? { x: Math.min(k, n - 1) } : { input: true }))) return;
        clearTimeout(undoTimer); undo = { tags: prev, tag: tg };
        paintTags(n ? { x: Math.min(k, n - 1) } : { input: true });
        status(t('br.tagRemoved', { tag: tg }), 'ok');
        undoTimer = setTimeout(() => { undo = null; if (c.isConnected) paintTags(); }, 8000);
      });
      chip.append(el('span', 'tag-t', tg), x);
      return chip;
    });
    const inp = el('input', 'br-tagin', null, { type: 'text', maxlength: '40', placeholder: t('br.tagPh'), 'aria-label': t('br.tagAdd'), autocomplete: 'off', enterkeyhint: 'done' });
    inp.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ',') return;
      e.preventDefault(); e.stopPropagation();
      const v = inp.value.trim().toLowerCase(); if (!v) return;
      undo = null; save([...new Set([...it.tags, ...v.split(',').map((x) => x.trim()).filter(Boolean)])], { input: true });
    });
    const list = el('span', 'br-taglist', null, { role: 'list' }); list.append(...kids);
    const extra = [];
    if (undo) {
      const u = el('button', 'btn ghost sm br-undo', null, { type: 'button', 'aria-label': t('br.undoTag', { tag: undo.tag }) });
      u.append(icon('undo'), el('span', null, t('br.undo')));
      u.addEventListener('click', () => { const back = undo.tags; undo = null; clearTimeout(undoTimer); save(back, { input: true }).then((ok) => ok && status(t('br.tagBack'), 'ok')); });
      extra.push(u);
    }
    tags.replaceChildren(...(it.tags.length ? [list] : [el('span', 'none', t('br.noTags'))]), ...extra, inp);
    if (focus?.input) inp.focus();
    else if (focus && Number.isInteger(focus.x)) (tags.querySelector(`.tag-x[data-k="${focus.x}"]`) || inp).focus();
  };
  paintTags();
  meta.append(tags);
  const act = el('div', 'br-act');
  if (pick) {
    const use = el('button', 'btn pri sm', null, { type: 'button' }); use.append(icon('check'), el('span', null, t('br.useThis')));
    use.addEventListener('click', () => pick(it));
    act.append(use);
  }
  const del = el('button', 'btn ghost sm danger', null, { type: 'button' }); del.append(icon('trash'), el('span', null, t('br.del')));
  del.addEventListener('click', async () => {
    if (!confirm(t('br.delAsk', { name: it.orig || it.name }))) return;
    try { const r = await fetch(`/api/broll/lib/${encodeURIComponent(it.name)}`, { method: 'DELETE' }); const j = await r.json(); if (!r.ok) throw new Error(j.error); status(t('br.deleted'), 'ok'); refresh(); }
    catch (e) { status(t('br.delErr', { e: errText(e) }), 'bad'); }
  });
  act.append(del);
  meta.append(act);
  c.append(meta);
  return c;
}

let statusEl = null;
function status(msg, kind) { if (!statusEl) return; statusEl.textContent = msg || ''; statusEl.dataset.kind = kind || ''; }

/** Uploads files one by one (one request per file). */
async function uploadFiles(files, { onEach } = {}) {
  const list = [...files]; let ok = 0; const errs = [];
  for (let k = 0; k < list.length; k++) {
    const f = list[k];
    status(t('br.uploading', { k: k + 1, n: list.length, name: f.name }), 'busy');
    const fd = new FormData(); fd.append('file', f, f.name);
    try {
      const r = await fetch('/api/broll/lib', { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      ok++; onEach?.(j.item);
    } catch (e) { errs.push(`${f.name}: ${errText(e)}`); }
  }
  status(errs.length ? t('br.upSome', { ok, n: list.length, e: errs.join(' · ') }) : t('br.upOk', { n: ok }), errs.length ? 'bad' : 'ok');
  return ok;
}

/** Library part (used in the Library dialog and the "My clips" tab of the picker). */
function libPanel(box, { pick = null, query = '', onChange = null } = {}) {
  const bar = el('div', 'br-bar');
  const sid = 'brSearch' + Math.random().toString(36).slice(2, 7);
  const sl = el('label', 'sr', t('br.search'), { for: sid });
  const s = el('input', 'br-search', null, { id: sid, type: 'search', placeholder: t('br.searchPh'), autocomplete: 'off' });
  s.value = query;
  const file = el('input', null, null, { type: 'file', multiple: true, accept: 'video/*,image/jpeg,image/png,image/webp,.mov,.mkv', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const add = el('button', 'btn pri sm', null, { type: 'button' }); add.append(icon('upload'), el('span', null, t('br.addFiles')));
  add.addEventListener('click', () => file.click());
  // From YouTube: search right in the app (yt-dlp, no API key) or paste a link
  const ytId = 'brYt' + Math.random().toString(36).slice(2, 7);
  const ytb = el('button', 'btn ghost sm', null, { type: 'button', 'aria-expanded': 'false', 'aria-controls': ytId }); ytb.append(icon('link'), el('span', null, t('br.ytBtn')));
  bar.append(sl, s, add, ytb, file);
  let ytp = null;
  ytb.addEventListener('click', () => {
    if (!ytp) { ytp = ytPanel(ytId, () => refresh()); bar.after(ytp.el); }
    const open = ytp.el.hidden; ytp.el.hidden = !open; ytb.setAttribute('aria-expanded', String(open));
    if (open) ytp.open(); else { ytp.close(); ytb.focus(); }
  });
  const st = el('p', 'br-status', null, { role: 'status', 'aria-live': 'polite' }); statusEl = st;
  const drop = el('div', 'br-drop');
  drop.append(icon('upload'), el('span', null, t('br.dropHint')));
  const grid = el('div', 'br-grid');
  const paint = () => {
    const items = LIB?.items || [];
    const q = fold(s.value.trim());
    const shown = q ? items.filter((it) => fold([it.name, it.orig, ...it.tags].join(' ')).includes(q)) : items;
    if (!items.length) {
      const e = el('div', 'br-empty');
      e.append(el('p', null, t('br.emptyLib')));
      const b = el('button', 'btn pri', null, { type: 'button' }); b.append(icon('upload'), el('span', null, t('br.pickFiles')));
      b.addEventListener('click', () => file.click());
      e.append(b);
      grid.replaceChildren(e); return;
    }
    if (!shown.length) { grid.replaceChildren(el('p', 'br-none', t('br.noMatch', { q: s.value.trim() }))); return; }
    grid.replaceChildren(...shown.map((it) => libCard(it, { pick, refresh })));
  };
  const refresh = async () => { try { await loadLib(); } catch (e) { status(t('br.loadErr', { e: errText(e) }), 'bad'); } paint(); onChange?.(LIB); };
  s.addEventListener('input', paint);
  const up = async (fs) => { if (!fs.length) return; add.disabled = true; await uploadFiles(fs); add.disabled = false; await refresh(); };
  file.addEventListener('change', () => { const fs = [...file.files]; file.value = ''; up(fs); });
  box.addEventListener('dragover', (e) => { if (![...(e.dataTransfer?.types || [])].includes('Files')) return; e.preventDefault(); box.classList.add('over'); });
  box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('over'); });
  box.addEventListener('drop', (e) => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); box.classList.remove('over'); up([...e.dataTransfer.files]); });
  box.append(bar, st, drop, grid);
  if (LIB) paint(); else grid.replaceChildren(el('p', 'br-none', t('br.loading')));
  refresh();
  return { refresh, focus: () => s.focus() };
}

// ---- grab clips from a YouTube link (download exactly the chosen section, ≤ 60 s each) ----
/** Error for one section (i18n key + vars) or null. */
export function segError(from, to, duration = null) {
  const a = parseClock(from); const b = parseClock(to);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return ['br.ytBadTime', {}];
  if (b - a < 1) return ['br.ytOrder', {}];
  if (b - a > YT_MAX + 1e-6) return ['br.ytTooLong', { s: Math.round(b - a) }];
  if (duration && (a >= duration || b > duration + 0.5)) return ['br.ytPastEnd', { d: clock(duration) }];
  return null;
}
/**
 * Downloads the sections of one video into the library one by one: POST /api/broll/yt/fetch then follows the job (progress bar + Cancel).
 * Shared by "Paste link" and "Search YouTube" — only one download path.
 */
function ytFetcher({ status, onAdded, paintDl, alive, onBusy = () => {} }) {
  const prog = el('div', 'br-ytprog', null, { hidden: true });
  const bar = el('progress', null, null, { max: '100', value: '0', 'aria-label': t('br.ytProgress') });
  const pt = el('span', 'mono', null, { role: 'status', 'aria-live': 'polite' });
  const cancel = el('button', 'btn ghost sm', t('br.ytCancel'), { type: 'button' });
  prog.append(bar, pt, cancel);
  let job = null; let stop = false; let busy = false;
  cancel.addEventListener('click', async () => {
    stop = true; cancel.disabled = true;
    if (job) { try { await postJSON(`/api/broll/yt/jobs/${job}/cancel`, {}); } catch { /* already finished */ } }
  });
  const run = async (url, list) => {
    stop = false; busy = true; onBusy(true); prog.hidden = false; cancel.disabled = false;
    let ok = 0;
    for (let k = 0; k < list.length && !stop; k++) {
      const s = list[k];
      bar.value = 0; pt.textContent = t('br.ytFetching', { k: k + 1, n: list.length, p: 0 });
      try {
        const r = await postJSON('/api/broll/yt/fetch', { url, from: s.from, to: s.to });
        job = r.job.id; let j = r.job;
        while (!['done', 'error', 'cancelled'].includes(j.state)) {
          await new Promise((res) => setTimeout(res, 800));
          if (!alive()) return ok;
          j = (await getJSON(`/api/broll/yt/jobs/${job}`)).job;
          bar.value = j.pct || 0; pt.textContent = t('br.ytFetching', { k: k + 1, n: list.length, p: j.pct || 0 });
        }
        if (j.state === 'done') { ok++; onAdded(j.item); }
        else if (j.state === 'cancelled') break;
        else status(t('br.ytErrSeg', { k: k + 1, e: errText(new Error(j.error || '')) }), 'bad');
      } catch (e) { status(t('br.ytErrSeg', { k: k + 1, e: errText(e) }), 'bad'); if (e.status === 412) paintDl(); }
      finally { job = null; }
    }
    prog.hidden = true; busy = false; onBusy(false);
    if (stop) status(t('br.ytCancelled'), 'ok'); else if (ok === list.length) status(t('br.ytDone', { n: ok }), 'ok');
    return ok;
  };
  return { el: prog, run, busy: () => busy };
}

// ---- youtube-nocookie player in the dialog (IFrame API via postMessage, no external script loaded) ----
const YT_EMBED = 'https://www.youtube-nocookie.com';
/** Embed URL (id already regex-checked): enablejsapi to read the current time; origin = this page. */
export const ytEmbedSrc = (id) => (/^[A-Za-z0-9_-]{11}$/.test(id) ? `${YT_EMBED}/embed/${id}?enablejsapi=1&playsinline=1&rel=0&origin=${encodeURIComponent(location.origin)}` : null);
/** Player: {el, time() (seconds, null if unknown), seek(s), destroy()}. */
function ytPlayer(id, title) {
  const src = ytEmbedSrc(id);
  const f = el('iframe', 'br-ytplayer', null, {
    src, title, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true,
    referrerpolicy: 'strict-origin-when-cross-origin', sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox',
  });
  let cur = null; let playing = false; let stamp = 0; let heard = false; let tries = 0; let timer = 0;
  const post = (o) => { try { f.contentWindow?.postMessage(JSON.stringify(o), YT_EMBED); } catch { /* not loaded yet */ } };
  const listen = () => { if (heard || tries++ > 60 || !f.isConnected) return; post({ event: 'listening', id: 1, channel: 'widget' }); timer = setTimeout(listen, 250); };
  const onMsg = (e) => {
    if (e.origin !== YT_EMBED || e.source !== f.contentWindow) return;
    if (!f.isConnected) { window.removeEventListener('message', onMsg); return; }
    let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
    if (!d || typeof d !== 'object') return;
    heard = true;
    const info = d.info && typeof d.info === 'object' ? d.info : null;
    if (info && Number.isFinite(info.currentTime)) { cur = info.currentTime; stamp = performance.now(); }
    if (info && Number.isInteger(info.playerState)) { playing = info.playerState === 1; stamp = performance.now(); }
    if (d.event === 'onStateChange' && Number.isInteger(d.info)) { playing = d.info === 1; stamp = performance.now(); }
  };
  window.addEventListener('message', onMsg);
  f.addEventListener('load', () => { heard = false; tries = 0; clearTimeout(timer); listen(); });
  return {
    el: f,
    time: () => (cur == null ? null : playing ? cur + (performance.now() - stamp) / 1000 : cur),
    seek: (s) => { post({ event: 'command', func: 'seekTo', args: [s, true] }); post({ event: 'command', func: 'playVideo', args: [] }); },
    pause: () => post({ event: 'command', func: 'pauseVideo', args: [] }),
    destroy: () => { clearTimeout(timer); window.removeEventListener('message', onMsg); f.remove(); },
  };
}

function ytPanel(id, onAdded) {
  const box = el('section', 'br-yt', null, { id, hidden: true, 'aria-labelledby': id + 'H' });
  box.append(el('h3', null, t('br.ytTitle'), { id: id + 'H' }), el('p', 'br-lead', t('br.ytLead')), el('p', 'br-rights', t('lg.rights')));
  // yt-dlp: not installed → one-tap install button (same API as the long-clip tab); search error → update button
  const dl = el('p', 'br-ytdl'); const dlt = el('span'); const dlb = el('button', 'btn ghost sm', null, { type: 'button', hidden: true });
  dl.append(dlt, dlb);
  let dlTimer = 0;
  const paintDl = async () => {
    clearTimeout(dlTimer);
    let j; try { j = await getJSON('/api/broll/yt/status'); } catch (e) { dlt.textContent = errText(e); return; }
    const st = j.ytdlp || {}; const inst = j.install || {};
    if (inst.running) { dlt.textContent = t('lg.yt.installing'); dlb.hidden = true; dlTimer = setTimeout(paintDl, 2000); return; }
    if (inst.code != null && inst.ok && dl.dataset.upd) { delete dl.dataset.upd; dlt.textContent = t('br.ytsUpdated'); dlb.hidden = true; return; }
    if (!st.installed) { dlt.textContent = inst.code != null && !inst.ok ? t('lg.yt.fail', { e: (inst.log || []).slice(-1)[0] || '' }) : t('lg.yt.none'); dlb.hidden = false; dlb.textContent = t('lg.yt.install'); return; }
    if (!st.ok || st.old) { dlt.textContent = t('lg.yt.old', { v: st.version || '?' }); dlb.hidden = false; dlb.textContent = t('lg.yt.update'); return; }
    if (dl.dataset.upd) return; // update hint after a search error is showing: keep the button
    dlt.textContent = ''; dlb.hidden = true; dl.hidden = true;
  };
  /** Search error: suggest updating yt-dlp (YouTube changing its page often breaks old versions). */
  const offerUpdate = () => { dl.dataset.upd = '1'; dl.hidden = false; dlt.textContent = t('br.ytsUpdateHint'); dlb.hidden = false; dlb.textContent = t('lg.yt.update'); };
  dlb.addEventListener('click', async () => {
    dlb.disabled = true;
    try { const r = await fetch('/api/long-ytdlp', { method: 'POST' }); const j = await r.json().catch(() => ({})); if (!r.ok && r.status !== 409) throw new Error(j.error || 'HTTP ' + r.status); }
    catch (e) { dlt.textContent = t('lg.yt.fail', { e: errText(e) }); }
    dlb.disabled = false; dl.hidden = false; paintDl();
  });

  // 2 ways: search right in the app (default) | paste a link
  const tabs = el('div', 'st-seg br-tabs br-yttabs', null, { role: 'tablist', 'aria-label': t('br.ytTitle') });
  const paneS = el('div', 'br-ytpane', null, { role: 'tabpanel', id: id + 'PS', 'aria-labelledby': id + 'TS' });
  const paneL = el('div', 'br-ytpane', null, { role: 'tabpanel', id: id + 'PL', 'aria-labelledby': id + 'TL', hidden: true });
  const st = el('p', 'br-status', null, { role: 'status', 'aria-live': 'polite', id: id + 'S' });
  const status = (msg, kind) => { st.textContent = msg || ''; st.dataset.kind = kind || ''; };
  const showTab = (k, focus = false) => {
    for (const b of tabs.children) { const on = b.dataset.k === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    paneS.hidden = k !== 'search'; paneL.hidden = k !== 'link'; status('');
    if (focus) (k === 'search' ? q : url).focus();
  };
  for (const [k, key, ic] of [['search', 'br.ytsTab', 'mag'], ['link', 'br.ytLinkTab', 'link']]) {
    const b = el('button', null, null, { type: 'button', role: 'tab', id: id + (k === 'search' ? 'TS' : 'TL'), 'data-k': k, 'aria-controls': id + (k === 'search' ? 'PS' : 'PL') });
    b.append(icon(ic), el('span', null, t(key)));
    b.addEventListener('click', () => showTab(k, true));
    b.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); showTab(k === 'search' ? 'link' : 'search', true); tabs.querySelector('[aria-selected="true"]').focus(); } });
    tabs.append(b);
  }
  box.append(dl, tabs, st, paneS, paneL);

  // ---- Search on YouTube ----
  const sform = el('form', 'br-bar br-ytform', null, { role: 'search' });
  const qid = id + 'Q';
  const q = el('input', 'br-search', null, { id: qid, type: 'search', placeholder: t('br.ytsPh'), autocomplete: 'off', maxlength: '100', enterkeyhint: 'search' });
  const sbtn = el('button', 'btn pri sm', null, { type: 'submit' }); sbtn.append(icon('mag'), el('span', null, t('br.ytsBtn')));
  sform.append(el('label', 'sr', t('br.ytsLabel'), { for: qid }), q, sbtn);
  const ccl = el('label', 'br-cc');
  const cc = el('input', null, null, { type: 'checkbox', checked: true, 'aria-describedby': id + 'W' });
  ccl.append(cc, el('span', null, t('br.ytsCC')));
  const warn = el('p', 'br-ccwarn', t('br.ytsCCOff'), { id: id + 'W', hidden: true });
  const pickBox = el('div', 'br-ytpickbox');
  const res = el('div', 'br-ytres', null, { role: 'list', 'aria-label': t('br.ytsResults') });
  paneS.append(sform, ccl, warn, pickBox, res);
  let sAC = null; let lastQ = ''; let player = null; let picked = null;
  const fetcherS = ytFetcher({ status, onAdded, paintDl, alive: () => box.isConnected, onBusy: () => paintPick?.() });
  let paintPick = null;

  const card = (r) => {
    const wrap = el('div', 'br-ytitem', null, { role: 'listitem' });
    const b = el('button', 'br-ytcard', null, { type: 'button', 'aria-pressed': 'false', 'data-id': r.id });
    const th = el('div', 'br-th');
    if (safeUrl(r.thumb)) { const im = el('img', null, null, { src: safeUrl(r.thumb), alt: '', loading: 'lazy', decoding: 'async' }); im.addEventListener('error', () => im.remove(), { once: true }); th.append(im); }
    if (r.duration) th.append(el('span', 'dur mono', clock(r.duration)));
    if (r.license) th.append(el('span', 'src', 'CC'));
    const m = el('span', 'br-ytcm');
    m.append(el('span', 'nm', r.title), el('span', 'br-credit', r.channel || 'YouTube'));
    b.append(th, m);
    b.addEventListener('click', () => pick(r, b));
    wrap.append(b);
    return wrap;
  };
  const pick = (r, btn) => {
    for (const x of res.querySelectorAll('.br-ytcard')) x.setAttribute('aria-pressed', String(x === btn));
    player?.destroy(); picked = r;
    const sec = el('section', 'br-ytpick', null, { 'aria-labelledby': id + 'PT' });
    const pl = ytPlayer(r.id, t('br.ytsPlayer', { title: r.title })); player = pl;
    const frame = el('div', 'br-ytframe'); frame.append(pl.el);
    const meta = el('div', 'br-ytpmeta');
    meta.append(el('b', 'nm', r.title, { id: id + 'PT' }), el('span', 'br-credit', t('br.ytChannel', { ch: r.channel || '?' })));
    meta.append(el('span', 'br-credit', r.license ? t('br.ytsLicCC') : t('br.ytNoLicense')));
    const open = ytUrl(r.url); if (open) meta.append(el('a', 'br-ytopen', t('br.ytOpen'), { href: open, target: '_blank', rel: 'noopener noreferrer' }));
    // start / end marks: take the current playback time, still editable by hand (minutes:seconds)
    const marks = el('div', 'br-ytmarks');
    const eid = id + 'E';
    const mk = (key, val) => {
      const fid = id + key;
      const row = el('div', 'br-ytmark');
      const setB = el('button', 'btn ghost sm', null, { type: 'button' }); setB.append(icon('clock'), el('span', null, t(key === 'A' ? 'br.ytsSetA' : 'br.ytsSetB')));
      const lab = el('label', 'sr', t(key === 'A' ? 'br.ytsA' : 'br.ytsB'), { for: fid });
      const inp = el('input', 'mono', null, { id: fid, type: 'text', inputmode: 'decimal', maxlength: '9', autocomplete: 'off', 'aria-describedby': eid, value: clock(val) });
      inp.value = clock(val);
      row.append(setB, lab, inp);
      return { row, setB, inp };
    };
    const A = mk('A', 0); const B = mk('B', Math.min(10, r.duration || 10));
    const len = el('span', 'br-seglen mono'); const err = el('p', 'br-segerr', null, { id: eid, role: 'alert' });
    const hint = el('p', 'br-note', t('br.ytsMarkHint'));
    const playA = el('button', 'btn ghost sm', null, { type: 'button' }); playA.append(icon('play'), el('span', null, t('br.ytsPlayA')));
    const go = el('button', 'btn pri', null, { type: 'button' }); go.append(icon('upload'), el('span', null, t('br.ytsFetch')));
    const check = () => {
      const e = segError(A.inp.value, B.inp.value, r.duration);
      err.textContent = e ? t(e[0] === 'br.ytOrder' ? 'br.ytsOrder' : e[0], e[1]) : ''; // here they are called start/end marks
      for (const x of [A.inp, B.inp]) x.setAttribute('aria-invalid', String(!!e));
      const a = parseClock(A.inp.value); const b = parseClock(B.inp.value);
      len.textContent = Number.isFinite(a) && Number.isFinite(b) && b > a ? t('br.ytLen', { s: Math.round(b - a) }) : '';
      go.disabled = !!e || fetcherS.busy();
      return !e;
    };
    paintPick = check;
    const take = (which) => {
      const s = pl.time();
      if (s == null) { status(t('br.ytsNoTime'), 'bad'); return; }
      const x = Math.max(0, Math.floor(s));
      if (which === 'A') {
        A.inp.value = clock(x);
        const b = parseClock(B.inp.value);
        if (!Number.isFinite(b) || b <= x) B.inp.value = clock(Math.min(x + 10, r.duration || x + 10)); // old end mark is before it: move it along
      } else B.inp.value = clock(Math.ceil(s));
      status(''); check();
    };
    A.setB.addEventListener('click', () => take('A')); B.setB.addEventListener('click', () => take('B'));
    A.inp.addEventListener('input', check); B.inp.addEventListener('input', check);
    playA.addEventListener('click', () => { const a = parseClock(A.inp.value); pl.seek(Number.isFinite(a) ? a : 0); });
    go.addEventListener('click', async () => {
      if (!check()) { (A.inp.getAttribute('aria-invalid') === 'true' ? A.inp : B.inp).focus(); return; }
      status('');
      await fetcherS.run(r.url, [{ from: A.inp.value.trim(), to: B.inp.value.trim() }]);
      check();
    });
    marks.append(A.row, B.row, len);
    const act = el('div', 'br-act'); act.append(playA, go);
    sec.append(frame, meta, marks, err, hint, act, fetcherS.el);
    pickBox.replaceChildren(sec);
    check();
    sec.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    A.setB.focus({ preventScroll: true });
  };
  const runSearch = async () => {
    const v = q.value.trim();
    if (v.replace(/^[-\s]+/, '').length < 2) { status(t('br.ytsNeedQ'), 'bad'); q.focus(); return; }
    sAC?.abort(); const ac = new AbortController(); sAC = ac;
    sbtn.disabled = true; res.setAttribute('aria-busy', 'true'); status(t('br.ytsSearching'), 'busy');
    res.replaceChildren(...Array.from({ length: 6 }, () => el('div', 'br-ytitem sk', null, { 'aria-hidden': 'true' })));
    try {
      const r = await fetch(`/api/broll/yt/search?q=${encodeURIComponent(v)}&cc=${cc.checked ? 1 : 0}`, { cache: 'no-store', signal: ac.signal });
      const j = await r.json().catch(() => ({}));
      if (r.status === 412 && j.needYtdlp) { res.replaceChildren(); status(errText(new Error(j.error)), 'bad'); dl.hidden = false; paintDl(); return; }
      if (!r.ok) { if (j.updateHint) offerUpdate(); throw new Error(j.error || 'HTTP ' + r.status); }
      lastQ = v;
      const list = Array.isArray(j.results) ? j.results : [];
      if (!list.length) {
        const e = el('div', 'br-none');
        e.append(el('p', null, t(cc.checked ? 'br.ytsNoneCC' : 'br.ytsNone', { q: v })));
        res.replaceChildren(e);
        status('');
      } else { res.replaceChildren(...list.map(card)); status(t(cc.checked ? 'br.ytsFoundCC' : 'br.ytsFound', { n: list.length }), 'ok'); }
      if (picked) for (const x of res.querySelectorAll('.br-ytcard')) x.setAttribute('aria-pressed', String(x.dataset.id === picked.id));
    } catch (e) { if (ac.signal.aborted) return; res.replaceChildren(); status(errText(e), 'bad'); }
    finally { if (sAC === ac) { sbtn.disabled = false; res.removeAttribute('aria-busy'); } }
  };
  sform.addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
  cc.addEventListener('change', () => { warn.hidden = cc.checked; if (lastQ && q.value.trim()) runSearch(); });

  // ---- Paste link ----
  const form = el('form', 'br-bar br-ytform');
  const uid = id + 'U';
  const url = el('input', 'br-search', null, { id: uid, type: 'url', inputmode: 'url', placeholder: 'https://www.youtube.com/watch?v=…', autocomplete: 'off', spellcheck: 'false', maxlength: '500', 'aria-describedby': id + 'S' });
  const get = el('button', 'btn pri sm', null, { type: 'submit' }); get.append(icon('mag'), el('span', null, t('br.ytGet')));
  form.append(el('label', 'sr', t('br.ytUrl'), { for: uid }), url, get);
  const info = el('div', 'br-ytinfo');
  paneL.append(el('p', 'br-note', t('br.ytLinkLead')), form, info);
  const fetcherL = ytFetcher({ status, onAdded, paintDl, alive: () => box.isConnected, onBusy: () => paintGoL?.() });
  let paintGoL = null;

  const paintInfo = (v) => {
    const head = el('div', 'br-ythead');
    const th = el('div', 'br-th'); if (safeUrl(v.thumb)) th.append(el('img', null, null, { src: safeUrl(v.thumb), alt: '', decoding: 'async' })); th.append(el('span', 'src', t('br.ytSrc')));
    if (v.duration) th.append(el('span', 'dur mono', clock(v.duration)));
    const m = el('div', 'br-meta');
    m.append(el('b', 'nm', v.title), el('span', 'br-credit', t('br.ytChannel', { ch: v.channel || '?' })));
    m.append(el('span', 'br-credit', v.license && /creative commons/i.test(v.license) ? t('br.ytLicense', { l: v.license }) : t('br.ytNoLicense')));
    const open = ytUrl(v.url); if (open) m.append(el('a', null, t('br.ytOpen'), { href: open, target: '_blank', rel: 'noopener noreferrer' }));
    head.append(th, m);
    const segs = el('ol', 'br-segs');
    const addSeg = (a = 0, b = 10) => {
      const k = segs.children.length + 1; const li = el('li', 'br-seg');
      const fid = `${id}f${k}${Math.random().toString(36).slice(2, 5)}`; const tid = fid + 't'; const eid = fid + 'e';
      const f = el('input', 'mono', null, { id: fid, type: 'text', inputmode: 'decimal', value: clock(a), maxlength: '9', 'aria-describedby': eid, autocomplete: 'off' });
      const tt = el('input', 'mono', null, { id: tid, type: 'text', inputmode: 'decimal', value: clock(Math.min(b, v.duration || b)), maxlength: '9', 'aria-describedby': eid, autocomplete: 'off' });
      f.value = clock(a); tt.value = clock(Math.min(b, v.duration || b));
      const len = el('span', 'br-seglen mono'); const err = el('span', 'br-segerr', null, { id: eid });
      const pv = el('a', 'btn ghost sm', t('br.ytPreview'), { target: '_blank', rel: 'noopener noreferrer' });
      const del = el('button', 'btn ghost sm', null, { type: 'button', 'aria-label': t('br.ytDelSeg', { n: k }) }); del.append(icon('x'));
      const check = () => {
        const e = segError(f.value, tt.value, v.duration);
        err.textContent = e ? t(e[0], e[1]) : ''; li.classList.toggle('bad', !!e);
        f.setAttribute('aria-invalid', String(!!e)); tt.setAttribute('aria-invalid', String(!!e));
        const a2 = parseClock(f.value); const b2 = parseClock(tt.value);
        len.textContent = Number.isFinite(a2) && Number.isFinite(b2) && b2 > a2 ? t('br.ytLen', { s: Math.round(b2 - a2) }) : '';
        const h = ytUrl(`https://www.youtube.com/watch?v=${v.id}&t=${Math.floor(Number.isFinite(a2) ? a2 : 0)}s`); if (h) pv.href = h;
        paintGo();
        return !e;
      };
      f.addEventListener('input', check); tt.addEventListener('input', check);
      del.addEventListener('click', () => { li.remove(); [...segs.children].forEach((x, i) => { x.querySelector('.br-segn').textContent = t('br.ytSeg', { n: i + 1 }); }); paintGo(); (segs.querySelector('input') || addB).focus(); });
      li.append(el('span', 'br-segn', t('br.ytSeg', { n: k })), el('label', null, t('br.ytFrom'), { for: fid }), f, el('label', null, t('br.ytTo'), { for: tid }), tt, len, pv, del, err);
      li.check = check; segs.append(li); check();
      return li;
    };
    const addB = el('button', 'btn ghost sm', null, { type: 'button' }); addB.append(icon('plus'), el('span', null, t('br.ytAddSeg')));
    addB.addEventListener('click', () => {
      const last = segs.lastElementChild; const b0 = last ? parseClock(last.querySelectorAll('input')[1].value) : 0;
      const a = Number.isFinite(b0) && (!v.duration || b0 < v.duration - 1) ? b0 : 0;
      addSeg(a, a + 10).querySelector('input').focus();
    });
    const go = el('button', 'btn pri', null, { type: 'button' }); const goT = el('span'); go.append(icon('upload'), goT);
    const paintGo = () => { const n = segs.children.length; goT.textContent = t('br.ytFetch', { n }); go.disabled = !n || [...segs.children].some((x) => x.classList.contains('bad')) || fetcherL.busy(); };
    paintGoL = paintGo;
    go.addEventListener('click', async () => {
      const list = [...segs.children].map((x) => { const [a, b] = x.querySelectorAll('input'); return { from: a.value.trim(), to: b.value.trim() }; });
      await fetcherL.run(v.url, list);
    });
    addSeg(0, 10);
    const foot = el('div', 'br-act'); foot.append(addB, go);
    info.replaceChildren(head, segs, foot, fetcherL.el);
    paintGo();
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const u = url.value.trim();
    if (!u) { status(t('br.ytNeedUrl'), 'bad'); url.focus(); return; }
    if (!/^https?:\/\/((www\.|m\.)?youtube\.com|youtu\.be)\//i.test(u)) { status(t('br.ytBadUrl'), 'bad'); url.setAttribute('aria-invalid', 'true'); url.focus(); return; }
    url.removeAttribute('aria-invalid'); get.disabled = true; status(t('br.ytGetting'), 'busy'); info.replaceChildren();
    try {
      const r = await fetch('/api/broll/yt/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: u }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 412) { status(errText(new Error(j.error)), 'bad'); dl.hidden = false; paintDl(); return; }
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      status(''); paintInfo(j.info);
    } catch (err) { status(errText(err), 'bad'); url.focus(); }
    finally { get.disabled = false; }
  });
  showTab('search');
  const close = () => { if (fetcherS.busy()) { player?.pause(); return; } player?.destroy(); player = null; picked = null; pickBox.replaceChildren(); for (const x of res.querySelectorAll('.br-ytcard')) x.setAttribute('aria-pressed', 'false'); };
  return { el: box, open: () => { dl.hidden = false; paintDl(); (paneS.hidden ? url : q).focus(); }, close };
}

/** The "My clip library" dialog. onChange(lib) after every add/delete (e.g. to update counts on the create form). */
export function openLibrary({ onChange = null } = {}) {
  const { body } = dialog('br.libTitle', { wide: true });
  body.classList.add('br-libbox');
  body.append(el('p', 'br-lead', t('br.libLead')));
  const p = libPanel(body, { onChange });
  p.focus();
}

// ---- free-clip keys ----
/** Step-by-step guide + key paste fields. onSaved(keysInfo) after saving/removing. */
export function keyGuide(box, { onSaved = null, info = null, autofocus = false } = {}) {
  const wrap = el('div', 'br-keys');
  wrap.append(el('p', 'br-lead', t('br.keyLead')));
  const steps = el('ol', 'br-steps');
  const li = (key, url, label) => { const l = el('li'); l.append(el('span', null, t(key) + ' ')); if (url) l.append(el('a', null, label, { href: url, target: '_blank', rel: 'noopener noreferrer' })); return l; };
  steps.append(li('br.step1', PEXELS_URL, 'pexels.com/api'), li('br.step1b', PIXABAY_URL, 'pixabay.com/api/docs'), li('br.step2'), li('br.step3'));
  wrap.append(steps);
  const rows = el('div', 'br-krows');
  const st = el('p', 'br-status', null, { role: 'status', 'aria-live': 'polite' });
  const paint = (keys) => {
    rows.replaceChildren(...['pexels', 'pixabay'].map((p) => {
      const k = keys?.[p] || {};
      const row = el('div', 'br-krow');
      const id = `brKey-${p}`;
      row.append(el('label', null, t(p === 'pexels' ? 'br.keyPexels' : 'br.keyPixabay'), { for: id }));
      if (k.saved) {
        row.append(el('span', 'br-saved mono', t('br.keySaved', { hint: k.hint || '' })));
        const del = el('button', 'btn ghost sm', t('br.keyDel'), { type: 'button' });
        del.addEventListener('click', async () => {
          try { const r = await fetch(`/api/broll/keys/${p}`, { method: 'DELETE' }); const j = await r.json(); if (!r.ok) throw new Error(j.error); paint(j.keys); st.textContent = t('br.keyRemoved'); onSaved?.(j); }
          catch (e) { st.textContent = errText(e); }
        });
        row.append(del);
      } else {
        const inp = el('input', 'mono', null, { id, type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('br.keyPh') });
        const save = el('button', 'btn pri sm', t('br.keySave'), { type: 'button' });
        const go = async () => {
          const v = inp.value.trim(); if (!v) { st.textContent = t('br.keyEmpty'); inp.focus(); return; }
          save.disabled = true;
          try { const j = await postJSON('/api/broll/keys', { provider: p, key: v }); inp.value = ''; paint(j.keys); st.textContent = t('br.keyOk'); onSaved?.(j); }
          catch (e) { st.textContent = t('br.keyErr', { e: errText(e) }); }
          save.disabled = false;
        };
        save.addEventListener('click', go);
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
        row.append(inp, save);
      }
      return row;
    }));
    // opening the keys dialog: put the cursor in the first empty key field (or the first button)
    if (autofocus) { autofocus = false; (rows.querySelector('input') || rows.querySelector('button'))?.focus(); }
  };
  wrap.append(rows, el('p', 'br-note', t('br.keyPrivacy')), st);
  box.append(wrap);
  if (info) paint(info); else getJSON('/api/broll/keys').then((j) => paint(j.keys)).catch((e) => { st.textContent = errText(e); });
}
export function openKeys({ onSaved = null } = {}) {
  const { body } = dialog('br.keysTitle');
  keyGuide(body, { onSaved, autofocus: true });
}

// ---- free clips ----
/** Free result card: thumbnail (served locally), source + author, original page link, Use button. */
function stockCard(r, onUse) {
  const c = el('article', 'br-card stock');
  c.append(mediaThumb({ thumb: r.thumb, duration: r.duration, kind: 'video' }, { label: r.providerName }));
  const meta = el('div', 'br-meta');
  meta.append(el('span', 'br-credit', t('br.credit', { who: r.author || '?', src: r.providerName })));
  const act = el('div', 'br-act');
  const use = el('button', 'btn pri sm', null, { type: 'button' }); use.append(icon('check'), el('span', null, t('br.use')));
  use.addEventListener('click', async () => { use.disabled = true; const sp = use.querySelector('span'); sp.textContent = t('br.fetching'); try { await onUse(r); sp.textContent = t('br.used'); } catch (e) { sp.textContent = t('br.use'); use.disabled = false; status(t('br.fetchErr', { e: errText(e) }), 'bad'); } });
  act.append(use);
  const page = extUrl(r.page);
  if (page) act.append(el('a', 'btn ghost sm', t('br.page', { src: r.providerName }), { href: page, target: '_blank', rel: 'noopener noreferrer' }));
  meta.append(act);
  c.append(meta);
  return c;
}
/** Searches free clips (the simulation returns sample clips). Returns [] when no key is set. */
async function searchFree(q, ratio, { lang = '', signal } = {}) {
  const r = await fetch(`/api/broll/search?q=${encodeURIComponent(q)}&ratio=${encodeURIComponent(ratio || '9:16')}${lang ? `&lang=${lang}` : ''}`, { cache: 'no-store', signal });
  const j = await r.json().catch(() => ({}));
  if (r.status === 412) return { needKey: true, results: [] };
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return { results: j.results || [] };
}
/** Downloads one result into the edit → a b-roll item for Studio. */
async function fetchFree(editId, r, query) {
  const j = await postJSON(`/api/edits/${encodeURIComponent(editId)}/broll/fetch`, { provider: r.provider, id: r.id, query });
  return { source: j.source, file: j.file, url: j.url, thumb: j.thumb, credit: j.credit, kind: 'video' };
}
const mineItem = (it) => ({ source: 'mine', file: it.name, url: it.url, thumb: it.thumb, credit: null, kind: it.kind, duration: it.duration });

function freePanel(box, { editId, ratio, query = '', onPick, info }) {
  const wrap = el('div', 'br-free');
  const bar = el('form', 'br-bar');
  const id = 'brFq' + Math.random().toString(36).slice(2, 7);
  const q = el('input', 'br-search', null, { id, type: 'search', placeholder: t('br.freePh'), autocomplete: 'off', maxlength: '100' });
  q.value = query;
  const go = el('button', 'btn pri sm', null, { type: 'submit' }); go.append(icon('mag'), el('span', null, t('br.searchBtn')));
  bar.append(el('label', 'sr', t('br.freeLabel'), { for: id }), q, go);
  const st = el('p', 'br-status', null, { role: 'status', 'aria-live': 'polite' }); statusEl = st;
  const grid = el('div', 'br-grid');
  const run = async () => {
    const v = q.value.trim(); if (!v) { grid.replaceChildren(el('p', 'br-none', t('br.typeQuery'))); q.focus(); return; }
    st.textContent = t('br.searching'); grid.replaceChildren();
    try {
      const r = await searchFree(v, ratio);
      if (r.needKey) { st.textContent = ''; wrap.replaceChildren(); keyGuide(wrap, { onSaved: () => { box.replaceChildren(); freePanel(box, { editId, ratio, query: v, onPick }); } }); return; }
      st.textContent = r.results.length ? t('br.found', { n: r.results.length }) : '';
      grid.replaceChildren(...(r.results.length ? r.results.map((x) => stockCard(x, async (res) => { onPick(await fetchFree(editId, res, v)); })) : [el('p', 'br-none', t('br.noFree', { q: v }))]));
    } catch (e) { st.textContent = errText(e); }
  };
  bar.addEventListener('submit', (e) => { e.preventDefault(); run(); });
  wrap.append(bar, st, grid, el('p', 'br-note', t('br.license')));
  box.append(wrap);
  const ready = info ? info.providers?.length : null;
  if (ready === 0) { wrap.replaceChildren(); keyGuide(wrap, { info: info.keys, onSaved: () => { box.replaceChildren(); freePanel(box, { editId, ratio, query, onPick }); } }); return; }
  if (query) run();
  else grid.replaceChildren(el('p', 'br-none', t('br.typeQuery')));
}

/**
 * Clip picker for one spot (Studio: + Add b-roll here / Change clip / Use my clip).
 * tab: 'mine' | 'free'. onPick({source, file, url, thumb, credit, kind}) → closes the dialog.
 */
export async function openPicker({ editId, ratio, word = '', query = '', tab = 'mine', titleKey = 'br.pickTitle', onPick }) {
  const { d, body } = dialog(titleKey, { wide: true, vars: { word } });
  if (word) body.append(el('p', 'br-lead', t('br.forWord', { word })));
  const seg = el('div', 'st-seg br-tabs', null, { role: 'tablist' });
  const pane = el('div', 'br-pane', null, { role: 'tabpanel' });
  const pick = (item) => { d.close(); onPick(item); };
  let info = LIB;
  const show = (k) => {
    for (const b of seg.children) { const on = b.dataset.k === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
    pane.replaceChildren();
    if (k === 'mine') {
      const mine = libPanel(pane, { pick: (it) => pick(mineItem(it)), query: '' });
      const sug = suggestMine(word, query);
      if (sug.length) pane.insertBefore(el('p', 'br-lead', t('br.mineMatch', { n: sug.length })), pane.firstChild);
      void mine;
    } else freePanel(pane, { editId, ratio, query: query || '', onPick: pick, info });
  };
  for (const [k, key] of [['mine', 'br.tabMine'], ['free', 'br.tabFree']]) {
    const b = el('button', null, t(key), { type: 'button', role: 'tab', 'data-k': k, 'aria-selected': 'false' });
    b.addEventListener('click', () => show(k));
    seg.append(b);
  }
  body.append(seg, pane);
  try { info = await loadLib(); } catch { /* still open */ }
  show(tab);
  seg.querySelector('[aria-selected="true"]')?.focus();
}
/** Library clips whose tags match the word/query (suggestions at the top of the "My clips" tab). */
function suggestMine(word, query) {
  const ws = fold(`${word} ${query}`).split(/\s+/).filter((x) => x.length > 1);
  if (!ws.length) return [];
  return (LIB?.items || []).filter((it) => it.tags.some((tg) => fold(tg).split(/\s+/).every((p) => ws.includes(p))));
}

// ---- Find b-roll: spots to insert + a clip for each spot ----
/**
 * The "Find b-roll" dialog for one edit: the server suggests spots (output seconds) from the speech; 3–4 clips per spot (mine first, then free
 * if a key is set). onUse(spot, item) inserts into Studio (returns false if it could not → keeps the button).
 */
let finderAC = null;
export async function openFinder({ editId, ratio, onUse, current = null }) {
  finderAC?.abort(); // reopened (e.g. after saving a key): stop the old search loop
  const ac = new AbortController(); finderAC = ac;
  const { body } = dialog('br.findTitle', { wide: true });
  onClose = () => ac.abort(); // dialog closed: stop the per-spot search loop + the running request
  const st = el('p', 'br-status', t('br.finding'), { role: 'status', 'aria-live': 'polite' }); statusEl = st;
  body.append(st);
  let r;
  // send the b-roll already in Studio (not yet published) so the server avoids exactly those spots
  const cur = typeof current === 'function' ? current() : current;
  try {
    const res = await fetch(`/api/edits/${encodeURIComponent(editId)}/broll/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Array.isArray(cur) ? { broll: cur } : {}), signal: ac.signal });
    r = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(r.error || 'HTTP ' + res.status);
  } catch (e) { if (ac.signal.aborted) return; st.textContent = t('br.findErr', { e: errText(e) }); return; }
  if (ac.signal.aborted) return;
  try { await loadLib(); } catch { /* ignore */ }
  const free = (r.providers || []).length > 0;
  st.textContent = r.spots.length ? t('br.spots', { n: r.spots.length }) : '';
  body.append(el('p', 'br-lead', t(free ? 'br.findLead' : 'br.findLeadMine')));
  if (!free) {
    const kb = el('button', 'btn ghost sm', null, { type: 'button' }); kb.append(icon('plus'), el('span', null, t('br.getKey')));
    const kbox = el('div', 'br-kbox');
    kb.addEventListener('click', () => { kb.hidden = true; keyGuide(kbox, { autofocus: true, onSaved: (j) => { if (j.providers?.length) openFinder({ editId, ratio, onUse, current }); } }); });
    body.append(kb, kbox);
  }
  if (!r.spots.length) {
    const e = el('div', 'br-empty');
    e.append(el('p', null, t('br.noSpots')));
    const b = el('button', 'btn pri', null, { type: 'button' }); b.append(icon('upload'), el('span', null, t('br.openLib')));
    b.addEventListener('click', () => openLibrary());
    e.append(b); body.append(e); return;
  }
  const list = el('ol', 'br-spots'); const fills = [];
  for (const sp of r.spots) {
    const li = el('li', 'br-spot');
    const h = el('div', 'br-sh');
    h.append(el('span', 'tm mono', `${fmtT(sp.start)} – ${fmtT(sp.end)}`), el('b', null, `“${sp.word}”`));
    const qi = el('input', 'br-q', null, { type: 'text', maxlength: '100', 'aria-label': t('br.queryAria', { word: sp.word }) }); qi.value = sp.query || '';
    const again = el('button', 'btn ghost sm', null, { type: 'button' }); again.append(icon('mag'), el('span', null, t('br.searchAgain')));
    h.append(qi, again);
    const grid = el('div', 'br-grid row');
    const use = async (item) => {
      const ok = await onUse(sp, item);
      if (ok === false) throw new Error(t('br.cantInsert'));
      li.classList.add('done');
      h.querySelector('.done-tag')?.remove(); h.append(el('span', 'pill acc done-tag', t('br.inserted')));
    };
    const fill = async () => {
      const kids = (sp.mine || []).slice(0, 4).map((it) => {
        const c = el('article', 'br-card');
        c.append(mediaThumb(it, { label: t('br.mineLabel') }));
        const meta = el('div', 'br-meta'); meta.append(el('b', 'nm', it.orig || it.name));
        const b = el('button', 'btn pri sm', null, { type: 'button' }); b.append(icon('check'), el('span', null, t('br.use')));
        b.addEventListener('click', async () => { b.disabled = true; try { await use(mineItem(it)); b.querySelector('span').textContent = t('br.used'); } catch (e) { b.disabled = false; status(errText(e), 'bad'); } });
        const act = el('div', 'br-act'); act.append(b); meta.append(act); c.append(meta);
        return c;
      });
      grid.replaceChildren(...kids);
      if (free && kids.length < 4 && qi.value.trim() && !ac.signal.aborted && D?.open) {
        const wait = el('p', 'br-none', t('br.searching')); grid.append(wait);
        try {
          // the suggested keyword keeps its own language (vi with the LLM off, en when the LLM translates); if the user edits the keyword the server guesses
          const q = qi.value.trim();
          const res = await searchFree(q, ratio || r.ratio, { lang: q === sp.query ? sp.lang || '' : '', signal: ac.signal });
          wait.remove();
          for (const x of res.results.slice(0, 4 - kids.length)) grid.append(stockCard(x, async (it) => use(await fetchFree(editId, it, q))));
        } catch (e) { if (ac.signal.aborted) return; wait.textContent = errText(e); }
      }
      if (!grid.children.length) grid.append(el('p', 'br-none', t(free ? 'br.noneHere' : 'br.noneMine')));
    };
    again.addEventListener('click', fill);
    qi.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fill(); } });
    li.append(h, grid);
    list.append(li);
    fills.push(fill);
  }
  body.append(list, el('p', 'br-note', t('br.license')));
  // one spot at a time (keeps API calls within Pexels/Pixabay limits; the first spot appears first)
  // dialog closed (D.open = false right at close(); the close event may arrive late): stop at once, abort the running request
  const gone = () => ac.signal.aborted || !body.isConnected || !D?.open || D.querySelector('.br-body') !== body;
  for (const f of fills) { if (gone()) { ac.abort(); break; } await f(); }
}

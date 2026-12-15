// Studio centre player — instant preview, no render:
//  · CLEAN background (preview-clean.mp4: already cut + framed, NOT yet zoomed/glass/captions) → EVERY zoom (old and new) runs via CSS transform
//    per the EDL being edited, with the same formula as lumedit Zooms (punch/push, centre of the first frame when the zoom starts, frame placed at 0.42 of the height);
//  · HTML captions with exactly the LOOKS parameters (size, stroke, shadow, cy, uppercase, trailing punctuation dropped) + entrance effect (equivalent
//    GSAP ease) + per-word karaoke timing — computed purely from t, so seeking anywhere is always exact;
//  · graphics: the actual HTML/CSS/runtime of the HyperFrames layer inside <iframe sandbox="allow-scripts"> (postMessage), blurred glass
//    under the card via backdrop-filter;
//  · music plays in parallel (<audio>, volume in dB, auto-ducked under speech).
// No clean background → the old background (base.mp4, already has the original zoom: only new zooms run via CSS). "Exported version" → plays the exported MP4, no overlay.
import { el, tx, icon, iconBtn, fmtT, tokens, clamp, t } from './util.js';

const FPS = 30;
// output frame (edl.output.ratio; changed in Studio = doc.ratio): same table as engine/ratio.mjs + edit/edl.mjs frameCy
export const RATIO_DIMS = { '9:16': [1080, 1920], '16:9': [1920, 1080], '4:3': [1440, 1080], '3:4': [1080, 1440] };
const SAFE_OF = { '9:16': { x0: 120 / 1080, x1: 960 / 1080, y1: 0.80 }, '16:9': { x0: 0.06, x1: 0.94, y1: 0.90 }, '4:3': { x0: 0.06, x1: 0.94, y1: 0.90 }, '3:4': { x0: 0.07, x1: 0.93, y1: 0.86 } };
/** Caption centre (written for 9:16) on frame r — like edit/edl.mjs frameCy. */
export function frameCy(cy, r) {
  if (r === '9:16' || !Number.isFinite(cy)) return cy;
  const land = RATIO_DIMS[r][0] > RATIO_DIMS[r][1];
  if (cy >= 0.62) return Math.min(SAFE_OF[r].y1 - 0.06, (land ? 0.80 : 0.78) + (cy - 0.70) * 0.5);
  return 0.5 + (cy - 0.5) * (land ? 0.8 : 0.9);
}
let W = 1080; let H = 1920; let RATIO = '9:16';
const ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
// GSAP: powerN.out = 1 − (1 − x)^(N+1); back.out(c)
const pOut = (n) => (x) => 1 - (1 - clamp(x, 0, 1)) ** (n + 1);
const pIn = (n) => (x) => clamp(x, 0, 1) ** (n + 1);
const backOut = (c) => (x) => { x = clamp(x, 0, 1); return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2; };

/** Like lumedit Zooms.scale_at: punch (in 0.08 s, hold, out 0.12 s) / push (slow push, back off in the last 0.3 s). Returns {s, z}. */
export function zoomAt(zs, tt) {
  for (const z of zs) {
    if (tt < z.at || tt >= z.at + z.dur) continue;
    const u = tt - z.at; let k;
    if (z.kind === 'punch') { k = u < 0.08 ? ease(u / 0.08) : 1; if (u > z.dur - 0.12) k = Math.min(k, ease((z.dur - u) / 0.12)); }
    else { const back = Math.min(0.3, z.dur * 0.2); k = u < z.dur - back ? ease(u / (z.dur - back)) : ease((z.dur - u) / back); }
    return { s: 1 + (z.scale - 1) * k, z };
  }
  return { s: 1, z: null };
}
export const zoomScale = (zs, tt) => zoomAt(zs, tt).s;

export class Player {
  constructor(ctx) {
    this.ctx = ctx; // {store, onTime(t), onPlay(bool), getSel(), gfxScene()}
    this.root = el('section', 'st-stage');
    this.box = el('div', 'st-vid');
    this.video = el('video', null, null, { playsinline: true, preload: 'auto' });
    this.video.playsInline = true;
    this.zoomWrap = el('div', 'st-zw'); this.zoomWrap.append(this.video);
    // b-roll: full-frame clip over the speaker video (under glass/graphics/captions — like the compositing step), original audio kept
    this.brLayer = el('div', 'st-broll', null, { 'aria-hidden': 'true' }); this.brLayer.hidden = true;
    this.brCur = null;
    this.glassLayer = el('div', 'st-glass', null, { 'aria-hidden': 'true' });
    this.frame = el('iframe', 'st-gframe', null, { sandbox: 'allow-scripts', src: '/studio/gfx-frame.html', tabindex: '-1', 'aria-hidden': 'true', title: 'gfx' });
    this.capLayer = el('div', 'st-cap', null, { 'aria-hidden': 'true' });
    this.capText = el('div', 'st-capt'); this.capLayer.append(this.capText);
    this.capSel = el('div', 'st-capsel'); this.capSel.hidden = true;
    this.badge = el('div', 'st-vbadge'); this.badge.hidden = true;
    this.box.append(this.zoomWrap, this.brLayer, this.glassLayer, this.frame, this.capLayer, this.capSel, this.badge);
    this.audio = el('audio', null, null, { preload: 'auto' });
    const ctrl = el('div', 'st-ctrl');
    this.tm = el('span', 'st-time mono');
    this.tmNow = el('b', null, '0:00.0'); this.tmDur = el('span', null, '0:00.0');
    this.tm.append(this.tmNow, ' / ', this.tmDur);
    this.bPrev = iconBtn('prev', 'st.prevFrame', 'st-tbtn');
    this.bPlay = el('button', 'st-play', null, { type: 'button' });
    this.bNext = iconBtn('next', 'st.nextFrame', 'st-tbtn');
    // frame ratio: changing it here = 1 change (undoable); publishing a new version reframes on the face + relayouts captions/graphics
    this.bRatio = el('select', 'st-pill st-ratiosel', null, { 'aria-label': t('st.ratioAria'), title: t('st.ratioAria'), 'data-i18n-aria': 'st.ratioAria', 'data-i18n-title': 'st.ratioAria' });
    for (const r of Object.keys(RATIO_DIMS)) this.bRatio.append(el('option', null, r, { value: r }));
    this.bRatio.addEventListener('change', () => this.ctx.onRatio?.(this.bRatio.value));
    this.bOut = tx('button', 'st-pill st-outsw', 'st.viewOut', { type: 'button', 'aria-pressed': 'false' });
    ctrl.append(this.tm, this.bPrev, this.bPlay, this.bNext, this.bRatio, this.bOut);
    this.root.append(this.box, ctrl, this.audio);
    this.paintPlay();
    this.mode = 'edit'; // 'edit' (background + overlay) | 'out' (exported MP4)
    this.src = { clean: null, base: null, out: null };
    this.cap = null; this.raf = 0; this.musicDur = 0; this.frameReady = false; this.gfxIds = []; this.lastGlass = '';
    this.bPlay.addEventListener('click', () => this.toggle());
    this.bPrev.addEventListener('click', () => this.step(-1 / FPS));
    this.bNext.addEventListener('click', () => this.step(1 / FPS));
    this.bOut.addEventListener('click', () => this.setMode(this.mode === 'out' ? 'edit' : 'out'));
    this.box.addEventListener('click', () => this.toggle());
    const v = this.video;
    v.addEventListener('play', () => { this.paintPlay(); this.syncAudio(true); this.loop(); this.ctx.onPlay?.(true); });
    v.addEventListener('pause', () => { this.paintPlay(); this.audio.pause(); this.ctx.onPlay?.(false); this.tick(); });
    v.addEventListener('seeked', () => { this.syncAudio(true); this.tick(); });
    v.addEventListener('loadedmetadata', () => { this.tick(); this.fit(); });
    v.addEventListener('ended', () => this.paintPlay());
    this.audio.addEventListener('loadedmetadata', () => { this.musicDur = this.audio.duration || 0; this.syncAudio(true); });
    window.addEventListener('message', (e) => {
      if (e.source !== this.frame.contentWindow || e.data?.type !== 'gfx-ready') return;
      this.frameReady = true; this.postScene(); this.tick();
    });
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(this.root);
  }
  get time() { return this.video.currentTime || 0; }
  get duration() { return this.ctx.store.view?.duration || this.video.duration || 0; }
  /** Source being overlaid: 'clean' (all zooms via CSS) | 'base' (original zoom already in the background) | null (exported MP4). */
  get layerSrc() { return this.mode !== 'edit' ? null : this.src.clean ? 'clean' : this.src.base ? 'base' : null; }
  paintPlay() {
    const playing = !this.video.paused && !this.video.ended;
    this.bPlay.replaceChildren(icon(playing ? 'pause' : 'play'));
    this.bPlay.setAttribute('aria-label', t(playing ? 'st.pause' : 'st.play'));
    this.bPlay.title = `${t(playing ? 'st.pause' : 'st.play')} (Space)`;
  }
  setSources({ clean = null, base = null, out, music }) {
    this.src = { clean, base, out };
    const edit = clean || base;
    this.bOut.hidden = !edit || !out;
    this.setMode(edit && this.mode !== 'out' ? 'edit' : 'out', true);
    if (music !== undefined) this.setMusic(music);
  }
  setMode(m, force) {
    if (m === 'edit' && !this.src.clean && !this.src.base) m = 'out';
    if (m === this.mode && !force) return;
    const at = this.time; const was = !this.video.paused;
    this.mode = m;
    const url = m === 'edit' ? this.src.clean || this.src.base : this.src.out;
    this.bOut.setAttribute('aria-pressed', String(m === 'out'));
    this.box.classList.toggle('raw', m === 'out');
    if (url && this.video.getAttribute('src') !== url) {
      this.video.src = url;
      this.video.addEventListener('loadedmetadata', () => { this.video.currentTime = Math.min(at, this.video.duration || at); if (was) this.video.play().catch(() => {}); }, { once: true });
    }
    this.paintBadge();
    this.cap = null; this.lastGlass = ''; this.tick();
  }
  setMusic(url) {
    if (!url) { this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.musicUrl = null; return; }
    if (url === this.musicUrl) return;
    this.musicUrl = url; this.audio.src = url; this.audio.load();
  }
  /** Release the file (Windows keeps a lock on the playing file): before the server overwrites base.mp4 / the clean copy. */
  release() {
    this.video.pause(); this.video.removeAttribute('src'); this.video.load();
    this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.musicUrl = null;
    this.src = { clean: null, base: null, out: null };
  }
  toggle() { if (!this.video.getAttribute('src')) return; if (this.video.paused || this.video.ended) this.video.play().catch(() => {}); else this.video.pause(); }
  pause() { this.video.pause(); }
  seek(tt) {
    const d = this.duration;
    const x = clamp(tt, 0, Math.max(0, d - 1 / FPS / 2));
    if (Number.isFinite(x)) this.video.currentTime = x;
    this.tick(x);
  }
  step(dt) { this.pause(); this.seek(Math.round((this.time + dt) * FPS) / FPS); }

  // ---- music in parallel: volume in dB (approximate), auto-ducked under speech ----
  musicVolume(tt) {
    const m = this.ctx.store.doc?.music; if (!m || m.source === 'none' || this.mode !== 'edit') return 0;
    let db = m.gainDb + 12; // original speech bed ~ −12 dBFS
    if (m.duck && this.ctx.store.lineAt(tt) >= 0) db -= this.ctx.store.view?.music?.duckDb || 10;
    const d = this.duration; if (m.fadeOut > 0 && tt > d - m.fadeOut) db += 20 * Math.log10(Math.max(0.001, (d - tt) / m.fadeOut));
    return clamp(10 ** (db / 20), 0, 1);
  }
  syncAudio(hard) {
    const a = this.audio; const m = this.ctx.store.doc?.music;
    if (!this.musicUrl || !m || m.source === 'none' || this.mode !== 'edit') { a.pause(); return; }
    const md = this.musicDur || a.duration || 0; if (!md) return;
    const want = (m.start + this.time) % md;
    if (hard || Math.abs(a.currentTime - want) > 0.25) a.currentTime = want;
    a.volume = this.musicVolume(this.time);
    const vg = this.ctx.store.doc?.voice?.gainDb || 0;
    this.video.volume = clamp(10 ** (Math.min(0, vg) / 20), 0, 1);
    if (!this.video.paused && a.paused) a.play().catch(() => {});
  }
  loop() {
    cancelAnimationFrame(this.raf);
    const f = () => { this.tick(); if (!this.video.paused && !this.video.ended) { this.syncAudio(false); this.raf = requestAnimationFrame(f); } };
    this.raf = requestAnimationFrame(f);
  }
  /**
   * Frame being viewed = the ratio being edited (doc.ratio) — if different from the exported version this is an approximate preview: image centre-cropped (object-fit),
   * captions positioned for the new frame, no CSS zoom / graphics (face positions and graphics only exist after export).
   */
  applyFrame() {
    const v = this.ctx.store.view; const doc = this.ctx.store.doc;
    const cur = RATIO_DIMS[v?.output?.ratio] ? v.output.ratio : '9:16';
    const want = this.mode === 'out' ? cur : RATIO_DIMS[doc?.ratio] ? doc.ratio : cur;
    this.pendingRatio = want !== cur;
    if (this.bRatio.value !== (doc?.ratio || cur)) this.bRatio.value = doc?.ratio || cur;
    this.bRatio.disabled = !!v?.readOnly || !!this.ctx.busy?.();
    if (want === RATIO && this.box.dataset.ratio === want) return;
    RATIO = want; [W, H] = RATIO_DIMS[want];
    this.box.dataset.ratio = want;
    this.box.style.aspectRatio = `${W} / ${H}`;
    this.frame.style.width = `${W}px`; this.frame.style.height = `${H}px`;
    const sa = SAFE_OF[want];
    this.capText.style.left = `${(sa.x0 * 100).toFixed(3)}%`; this.capText.style.width = `${((sa.x1 - sa.x0) * 100).toFixed(3)}%`;
    this.cap = null; this.lastGlass = '';
    this.fit();
  }
  /** Draws one frame at t: time, CSS zoom, captions, graphics (iframe), glass. */
  tick(at) {
    this.applyFrame();
    let tt = at ?? this.time;
    // playing across a cut (not yet published): jump over it like the cut version
    const cut = this.layerSrc && !this.video.paused ? this.ctx.store.cutAt(tt) : null;
    if (cut) { this.video.currentTime = Math.min(cut[1] + 0.001, this.duration); tt = cut[1]; }
    this.tmNow.textContent = fmtT(tt); this.tmDur.textContent = fmtT(this.duration);
    this.ctx.onTime?.(tt);
    const src = this.layerSrc; const doc = this.ctx.store.doc;
    this.paintZoom(src, doc, tt);
    this.paintBroll(src && doc && !this.ctx.store.cutAt(tt) ? (doc.broll || []).find((b) => tt >= b.start && tt < b.end) : null, tt);
    if (src && doc) this.preBroll((doc.broll || []).find((b) => b.start > tt && b.start - tt < 4 && b.kind !== 'image'));
    this.paintCap(src && doc && doc.show !== false && !this.ctx.store.cutAt(tt) ? doc.lines.findIndex((l) => tt >= l.start && tt < l.end) : -1, tt);
    this.paintGfx(src && doc ? tt : null);
    this.paintSel();
  }
  /** B-roll layer: silent video (or image) timed to the block; hidden outside it. No link (missing file) → hidden. */
  /** Preload the upcoming b-roll clip (≤ 4 s): by the time it is inserted the first frame exists, no ~1 s black flash. */
  preBroll(b) {
    const url = b && /^\/(?!\/)/.test(b.url || '') ? b.url : null;
    if (!url || url === this.brCur || this.brPre?.url === url) return;
    const v = el('video', null, null, { muted: true, playsinline: true, preload: 'auto' }); v.muted = true; v.playsInline = true;
    v.src = url; v.load();
    this.brPre = { url, v };
  }
  paintBroll(b, tt) {
    const url = b && /^\/(?!\/)/.test(b.url || '') ? b.url : null;
    if (!url) { if (!this.brLayer.hidden) { this.brLayer.hidden = true; const v = this.brLayer.querySelector('video'); v?.pause(); } this.brCur = null; return; }
    this.brLayer.hidden = false;
    let m = this.brLayer.firstElementChild;
    const img = b.kind === 'image';
    if (this.brCur !== url || !m || (img ? m.tagName !== 'IMG' : m.tagName !== 'VIDEO')) {
      this.brCur = url;
      if (!img && this.brPre?.url === url) { m = this.brPre.v; this.brPre = null; } // already preloaded
      else {
        m = img ? el('img', null, null, { alt: '', decoding: 'async' }) : el('video', null, null, { muted: true, playsinline: true, preload: 'auto' });
        if (!img) { m.muted = true; m.playsInline = true; }
        m.src = url;
      }
      this.brLayer.replaceChildren(m);
    }
    if (img) return;
    const off = Math.max(0, tt - b.start);
    const want = m.duration ? Math.min(off, Math.max(0, m.duration - 0.05)) : off; // shorter clip than the block: hold the last frame
    const playing = !this.video.paused && !this.video.ended;
    if (!playing || Math.abs(m.currentTime - want) > 0.3) { try { m.currentTime = want; } catch { /* not loaded yet */ } }
    if (playing && m.paused && off < (m.duration || Infinity)) m.play().catch(() => {});
    if (!playing && !m.paused) m.pause();
  }
  /** Zoom centre (px in the output frame, e.g. 1080×1920): centre of the first frame when the zoom starts (faces-out), or (middle, 40%) without a face. */
  zoomCenter(z) {
    const f = this.ctx.store.view?.faces; let c = [W / 2, H * 0.4];
    if (f?.boxes?.length) {
      let best = null;
      for (const [ft, b] of f.boxes) if (b && (!best || Math.abs(ft - z.at) < Math.abs(best[0] - z.at))) best = [ft, b];
      if (best && Math.abs(best[0] - z.at) < 1) c = [(best[1][0] + best[1][2]) / 2, (best[1][1] + best[1][3]) / 2];
    }
    return c;
  }
  paintBadge() {
    const out = this.mode !== 'edit' && !!(this.src.clean || this.src.base);
    const key = out ? 'st.viewingOut' : this.pendingRatio ? 'st.ratioPending' : null;
    this.badge.hidden = !key;
    if (key) { this.badge.textContent = t(key, { r: RATIO }); if (key === 'st.viewingOut') this.badge.dataset.i18n = key; else delete this.badge.dataset.i18n; } // string with {r}: redrawn on tick when the language changes
  }
  paintZoom(src, doc, tt) {
    let tr = '';
    if (src && doc && !this.pendingRatio) {
      let zs = doc.zooms;
      if (src === 'base') { const orig = this.ctx.store.orig?.zooms || []; zs = zs.filter((z) => !orig.some((o) => o.n === z.n && Math.abs(o.at - z.at) < 0.005 && o.dur === z.dur && o.scale === z.scale && o.kind === z.kind)); }
      const { s, z } = zoomAt(zs, tt);
      if (s > 1.0005) {
        const k = this.k || 0.25;
        if (src === 'clean') {
          // like lumedit: window W/s × H/s, x0 = cx − W/2s, y0 = cy − 0.42·H/s, clamped to the frame
          const [cx, cy] = this.zoomCenter(z);
          const x0 = clamp(cx - W / (2 * s), 0, W - W / s); const y0 = clamp(cy - (H * 0.42) / s, 0, H - H / s);
          tr = `translate(${(-x0 * s * k).toFixed(2)}px, ${(-y0 * s * k).toFixed(2)}px) scale(${s.toFixed(4)})`;
        } else tr = `translate(${((1 - s) * W * 0.5 * k).toFixed(2)}px, ${((1 - s) * H * 0.4 * k).toFixed(2)}px) scale(${s.toFixed(4)})`;
      }
    }
    if (this.zoomWrap.style.transform !== tr) this.zoomWrap.style.transform = tr;
  }
  fit() {
    const w = this.box.clientWidth || 1;
    this.k = w / W;
    this.box.style.setProperty('--k', String(this.k));
    this.frame.style.transform = `scale(${this.k})`;
    this.cap = null; this.lastGlass = '';
    this.tick();
  }
  lookCss() {
    const s = this.ctx.store; const id = s.doc?.look;
    return s.view?.captions.looks.find((l) => l.id === id)?.css || null;
  }

  // ---- captions: build the DOM when the line changes, each frame only changes transform/opacity/colour ----
  /** Per-word times: original karaoke times (rescaled to the new line times) if the words did not change, otherwise split by character count like the server. */
  wordTimes(line, ws) {
    const o = line.wo; const n = ws.length;
    if (Array.isArray(o) && o.length === n && line.wt === line.text && Number.isFinite(line.w0) && line.w1 > line.w0) {
      const f = (line.end - line.start) / (line.w1 - line.w0);
      return o.map((x) => line.start + (x - line.w0) * f);
    }
    const len = ws.map((w) => [...w.w].length); const tot = len.reduce((a, b) => a + b, 0) || 1;
    let acc = 0; return len.map((l) => { const x = line.start + ((line.end - line.start) * acc) / tot; acc += l; return x; });
  }
  buildCap(line, look) {
    const s = this.ctx.store; const k = this.k || 0.25;
    const box = this.capText; const ticker = look.enter === 'ticker' && look.box;
    const ws = tokens(line.text);
    const text = ws.map((w) => { const x = w.w.replace(/[,.;:]+$/u, '') || w.w; return look.upper ? x.toUpperCase() : x; });
    let size = look.size;
    const sa = SAFE_OF[RATIO];
    if (ticker) { const nch = text.join(' ').length; size = Math.max(34, Math.min(look.size, Math.floor((sa.x1 * W - 300) / (nch * 0.46 + 0.4)))); }
    else if (ws.length === 1) size = Math.min(look.size, Math.floor(((sa.x1 - sa.x0) * W) / (Math.max(...text.map((x) => x.length)) * 0.5 + 0.5)));
    const stroke = look.box ? (look.box.stroke ?? 0) : (look.stroke ?? (look.upper ? 10 : 8));
    const shadow = look.shadow || (ticker ? 'none' : '0 6px 18px rgba(0,0,0,.55)');
    box.className = 'st-capt' + (ticker ? ' ticker' : '');
    box.style.fontFamily = `${look.font}, 'Be Vietnam Pro', sans-serif`;
    box.style.fontWeight = String(look.weight);
    box.style.fontSize = `${(size * k).toFixed(2)}px`;
    box.style.color = look.color;
    box.style.top = `${(frameCy(look.cy0 ?? look.cy, RATIO) * H * k).toFixed(1)}px`;
    box.style.webkitTextStroke = stroke ? `${(stroke * k).toFixed(2)}px #000` : '0';
    box.style.textShadow = shadow === 'none' ? 'none' : shadow.replace(/(-?\d+(?:\.\d+)?)px/g, (m0, v) => `${(Number(v) * k).toFixed(2)}px`);
    box.style.background = ticker ? look.box.bg : '';
    const hiOn = !!s.doc.hi;
    const kids = []; const words = [];
    if (ticker && look.box.tag) { const tg = el('span', 'tag', look.box.tag); tg.style.background = look.box.tagBg || '#E8202A'; kids.push(tg); }
    ws.forEach((w, i) => {
      if (i) kids.push(' ');
      const sp = el('span', 'w');
      const base = w.hi && hiOn ? look.hi : look.color;
      if (look.enter === 'typewriter') for (const ch of [...text[i]]) sp.append(el('i', 'ch', ch)); else sp.textContent = text[i];
      sp.style.color = base;
      kids.push(sp); words.push({ el: sp, base });
    });
    box.replaceChildren(...kids);
    const wo = this.wordTimes(line, ws);
    const L = s.doc.lines; const idx = L.indexOf(line); const next = L[idx + 1]; const prev = L[idx - 1];
    const chars = [...box.querySelectorAll('.ch')];
    return { line, look, words, wo, chars, ticker, fadeOut: (!next || next.start - line.end >= 0.3) && line.end - line.start > 0.55,
      runStart: ticker && (!prev || line.start - prev.end > 0.5 || /[.?!…]$/.test(prev.text.trim())) };
  }
  paintCap(idx, tt) {
    const s = this.ctx.store; const L = s.doc?.lines || []; const line = L[idx]; const look = this.lookCss();
    const box = this.capText;
    if (!line || !look) { if (this.cap) { box.replaceChildren(); box.hidden = true; this.cap = null; } return; }
    const key = `${line.u}|${line.text}|${line.start}|${line.end}|${s.doc.look}|${s.doc.hi}|${this.k}|${s.doc.show}|${RATIO}`;
    if (!this.cap || this.cap.key !== key) { this.cap = this.buildCap(line, look); this.cap.key = key; }
    box.hidden = false;
    const c = this.cap; const u = tt - line.start; const k = this.k || 0.25;
    let x = 0; let y = 0; let sc = 1; let op = 1;
    switch (look.enter) {
      case 'pop': sc = 0.55 + 0.45 * backOut(3)(u / 0.18); break;
      case 'pop-soft': { const e = backOut(2.2)(u / 0.14); sc = 0.86 + 0.14 * e; op = clamp(e, 0, 1); break; }
      case 'slide-left': { const e = pOut(3)(u / 0.16); x = 80 * (1 - e); op = e; break; }
      case 'slam': {
        const e = pIn(4)(u / 0.12); sc = 1.6 - 0.6 * e; op = 0.4 + 0.6 * e;
        const sh = [6, -6, 6, 0]; let px = 0;
        for (let q = 0; q < 4; q++) { const a0 = 0.12 + q * 0.025; if (u >= a0) px = u >= a0 + 0.025 ? sh[q] : px + (sh[q] - px) * ((u - a0) / 0.025); }
        x = px; break;
      }
      case 'fade-slow': op = pOut(1)(u / 0.3); if (c.fadeOut && tt > line.end - 0.25) op *= 1 - pIn(1)((tt - (line.end - 0.25)) / 0.25); break;
      case 'typewriter': {
        const n = c.chars.length; const st = Math.min(0.035, ((line.end - line.start) * 0.6) / Math.max(1, n));
        c.chars.forEach((ch, q) => { const v = u >= q * st ? '1' : '0'; if (ch.style.opacity !== v) ch.style.opacity = v; });
        break;
      }
      case 'ticker': if (c.runStart) x = -W * (1 - pOut(3)(u / 0.2)); else op = clamp(u / 0.08, 0, 1); break;
      default: { const e = pOut(2)(u / 0.12); y = 18 * (1 - e); op = e; }
    }
    box.style.transform = `translate(${(x * k).toFixed(2)}px, ${(y * k).toFixed(2)}px) scale(${sc.toFixed(4)})`;
    box.style.opacity = op.toFixed(3);
    // karaoke: the word being spoken is painted in the highlight colour
    if (look.karaoke && c.words.length > 1) {
      c.words.forEach((w, q) => {
        const a = c.wo[q]; const b = q + 1 < c.wo.length ? c.wo[q + 1] : line.end;
        const col = tt >= a && tt < b ? look.hi : w.base;
        if (w.el.style.color !== col) w.el.style.color = col;
      });
    }
  }
  /** Selection box around the selected caption line (like the mockup) — only while that line shows. */
  paintSel() {
    const sel = this.ctx.getSel?.();
    const show = !!this.layerSrc && sel?.kind === 'cap' && !this.capText.hidden && this.cap?.line?.u === sel.u;
    this.capSel.hidden = !show;
    if (!show) return;
    const b = this.box.getBoundingClientRect(); const r = this.capText.getBoundingClientRect();
    this.capSel.style.transform = `translate(${(r.left - b.left - 6).toFixed(1)}px, ${(r.top - b.top - 4).toFixed(1)}px)`;
    this.capSel.style.width = `${(r.width + 12).toFixed(1)}px`; this.capSel.style.height = `${(r.height + 8).toFixed(1)}px`;
  }

  // ---- graphics: real scene in the sandbox iframe + blurred glass ----
  /** New scene (built by the server from the graphic being edited): send it to the frame. scene = {css, html, data} | null. */
  setGfxScene(scene) { this.gfxScene = scene; this.postScene(); this.tick(); }
  postScene() {
    if (!this.frameReady || !this.frame.contentWindow) return;
    const sc = this.gfxScene || { css: '', html: '', data: [] };
    // the sandbox frame has an empty origin → targetOrigin '*'; only the graphic scene is sent (nothing secret)
    this.frame.contentWindow.postMessage({ type: 'scene', css: sc.css, html: sc.html, G: sc.data }, '*');
  }
  paintGfx(tt) {
    this.paintBadge();
    const on = tt != null && !!this.gfxScene?.data?.length && !this.pendingRatio;
    this.frame.hidden = !on;
    if (on && this.frameReady && tt !== this.lastGfxT) { this.lastGfxT = tt; this.frame.contentWindow.postMessage({ type: 't', t: tt }, '*'); }
    // blurred glass under the card (like the compositing step: price tag / sticker / pinned card have no glass)
    const doc = this.ctx.store.doc; const k = this.k || 0.25;
    const list = on && this.layerSrc === 'clean' ? doc.gfx.filter((g) => g.box && !['price_tag', 'sticker'].includes(g.type) && !g.data?.pin && tt >= g.at && tt < g.until) : [];
    const key = list.map((g) => `${g.u}|${JSON.stringify(g.box)}`).join('#') + k;
    if (key !== this.lastGlass) {
      this.lastGlass = key;
      this.glassLayer.replaceChildren(...list.map((g) => {
        const d = el('div', 'gl', null, { 'data-u': g.u }); const b = g.box;
        d.style.transform = `translate(${(b.x * k).toFixed(1)}px, ${(b.y * k).toFixed(1)}px)`;
        d.style.width = `${(b.w * k).toFixed(1)}px`; d.style.height = `${(b.h * k).toFixed(1)}px`;
        d.style.borderRadius = `${(38 * (b.scale ?? 1) * k).toFixed(1)}px`;
        d.style.backdropFilter = d.style.webkitBackdropFilter = `blur(${(24 * k).toFixed(1)}px)`;
        return d;
      }));
    }
    for (const d of this.glassLayer.children) {
      const g = doc.gfx.find((x) => x.u === d.dataset.u); if (!g) continue;
      const a = Math.min(ease((tt - g.at) / 0.15), ease((g.until - tt) / 0.22));
      d.style.opacity = a.toFixed(3);
    }
  }
  destroy() { cancelAnimationFrame(this.raf); this.ro.disconnect(); this.release(); }
}

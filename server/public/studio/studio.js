// Studio: opens one edit full screen (#/edit/<id> or #/edit/<id>/r<n>) — a CapCut-like editor.
// Top bar (← name · style · duration, r0…rN, Undo/Redo, Review, Publish new version, Download MP4) · left icon rail ·
// centre player (instant preview, no render) · right properties panel · bottom timeline.
// API: GET /api/edits/:id, GET /api/edits/:id/manual[?rev=], POST …/manual (patch), POST …/revise, POST …/music,
//      GET …/strip, GET …/wave (edit/http.mjs).
import { $, el, tx, icon, iconBtn, fmtT, fmtDur, plain, clamp, r2, t, I, getJSON, postJSON, safeUrl, ID_RE, store as ls, narrow, tokens, untokens } from './util.js';
import { Store } from './store.js';
import { Player } from './player.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { openPicker, openFinder, openLibrary } from './broll-ui.js';

const RAIL = [['cap', 'cap', 'st.trCap'], ['music', 'music', 'st.trMusic'], ['zoom', 'zoom', 'st.trZoom'], ['gfx', 'gfx', 'st.trGfx'], ['broll', 'broll', 'st.trBroll'], null, ['ai', 'ai', 'st.railAi']];
const TRACKS = ['cap', 'zoom', 'gfx', 'music', 'broll'];
const busyOf = (v) => !!v && ['queued', 'running'].includes(v.status);

class Studio {
  constructor() {
    this.store = new Store();
    this.id = null; this.rev = null; this.job = null; this.sel = null; this.mode = 'cap'; this.edl = null;
    this.review = this.makeReview();
    this.build();
    this.store.on((what) => this.onStore(what));
    window.addEventListener('hashchange', () => this.route());
    window.addEventListener('whynotfree:lang', () => { if (this.id) this.repaintAll(); });
    document.addEventListener('keydown', (e) => this.onKey(e), true);
    this.route();
  }

  // ---- shell ----
  build() {
    const R = el('div', 'studio', null, { id: 'studio', hidden: true, role: 'application', 'aria-roledescription': 'video editor' });
    // top bar
    const top = el('header', 'st-top');
    this.bBack = iconBtn('back', 'st.back', 'st-back');
    this.bBack.addEventListener('click', () => this.leave());
    const ttl = el('div', 'st-title');
    this.tName = el('b'); this.tSub = el('span');
    this.reelA = el('a', 'st-reel'); this.reelA.hidden = true;
    ttl.append(this.tName, this.tSub);
    this.vers = el('div', 'st-vers', null, { role: 'radiogroup' });
    this.vers.setAttribute('aria-label', t('st.versions')); this.vers.dataset.i18nAria = 'st.versions';
    const mid = el('div', 'st-mid');
    this.bUndo = iconBtn('undo', 'st.undo'); this.bRedo = iconBtn('redo', 'st.redo');
    this.bUndo.addEventListener('click', () => this.store.doUndo());
    this.bRedo.addEventListener('click', () => this.store.doRedo());
    mid.append(this.bUndo, this.bRedo);
    this.bReview = el('button', 'btn warn st-revb', null, { type: 'button' });
    this.bReview.addEventListener('click', () => this.setMode(this.mode === 'review' ? 'cap' : 'review', true));
    this.bReset = tx('button', 'btn ghost st-reset', 'man.reset', { type: 'button' });
    this.bReset.addEventListener('click', () => { if (confirm(t('st.resetAsk'))) this.store.reset(); });
    this.bPub = el('button', 'btn pri st-pub', null, { type: 'button' });
    this.bPub.addEventListener('click', () => this.publish());
    this.bLog = el('button', 'btn ghost st-log', null, { type: 'button', 'data-log-kind': 'edit', 'data-log-id': '' });
    this.aDl = el('a', 'btn st-dl', null, { download: '' });
    this.aDl.append(icon('dl'), tx('span', null, 'ed.mp4'));
    top.append(this.bBack, ttl, this.reelA, this.vers, mid, this.bReview, this.bReset, this.bLog, this.bPub, this.aDl);
    this.prog = el('div', 'st-prog', null, { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }); this.prog.append(el('i')); this.prog.hidden = true;
    // middle
    const main = el('div', 'st-main');
    this.rail = el('nav', 'st-rail');
    this.rail.setAttribute('aria-label', t('st.tools')); this.rail.dataset.i18nAria = 'st.tools';
    this.railBtns = {};
    for (const r of RAIL) {
      if (!r) { this.rail.append(el('span', 'sep')); continue; }
      const [k, ic, key] = r;
      const b = el('button', null, null, { type: 'button', 'data-k': k, 'aria-pressed': 'false' });
      b.append(icon(ic), tx('span', 'l', key));
      if (k === 'cap') { this.capDot = el('span', 'dot'); b.append(this.capDot); }
      b.addEventListener('click', () => this.setMode(k, true));
      this.railBtns[k] = b; this.rail.append(b);
    }
    this.player = new Player({ store: this.store, onTime: (tt) => this.onTime(tt), onPlay: (p) => { this.timeline.follow = p; }, getSel: () => this.sel,
      onRatio: (r) => this.setRatio(r), busy: () => busyOf(this.job) || !!this.publishing });
    this.insp = new Inspector(this.ctx());
    main.append(this.rail, this.player.root, this.insp.root);
    this.timeline = new Timeline(this.ctx());
    // wait layer (building / exporting) + notifications
    this.wait = el('div', 'st-wait', null, { role: 'status', 'aria-live': 'polite' }); this.wait.hidden = true;
    this.waitT = el('p'); this.waitBar = el('div', 'st-wbar'); this.waitBar.append(el('i'));
    this.wait.append(this.waitT, this.waitBar);
    this.toastEl = el('div', 'st-toast', null, { role: 'status', 'aria-live': 'polite' }); this.toastEl.hidden = true;
    this.scrim = el('div', 'st-scrim'); this.scrim.addEventListener('click', () => this.closeSheet());
    R.append(top, this.prog, main, this.timeline.root, this.wait, this.toastEl, this.scrim);
    document.body.append(R);
    this.R = R;
  }
  ctx() {
    const self = this;
    return {
      store: this.store,
      get player() { return self.player; },
      seek: (tt) => this.seek(tt),
      select: (s, o) => this.select(s, o),
      getSel: () => this.sel,
      mode: () => this.mode,
      focusKind: (k, quiet) => { this.vfocus = k === 'video'; if (k === 'video') this.timeline.setFocus('video'); else this.setMode(k, !quiet); },
      flagged: (u) => this.review.flagged(u),
      review: this.review,
      musicLabel: () => this.musicName(this.store.doc?.music.source),
      musicName: (s) => this.musicName(s),
      splitAtHead: (u) => this.splitAtHead(u),
      mergeSel: () => this.mergeSel(),
      deleteSel: () => this.deleteSel(),
      splitClip: () => this.splitClip(),
      onZoomAdd: () => this.addZoom(),
      addZoom: () => this.addZoom(),
      setGfxTime: (u, f, x) => this.setGfxTime(u, f, x),
      addBroll: () => this.addBroll(),
      findBroll: () => this.findBroll(),
      changeBroll: (u, tab) => this.changeBroll(u, tab),
      openBrollLib: () => openLibrary(),
      uploadMusic: (f) => this.uploadMusic(f),
      revise: (s) => this.revise(s),
      job: () => this.job,
      busy: () => busyOf(this.job) || !!this.publishing,
      closeSheet: () => this.closeSheet(),
      afterInline: () => this.insp.render(),
      onDrag: () => {},
    };
  }

  // ---- routing ----
  route() {
    const m = /^#\/edit\/([\w-]{1,80})(?:\/r(\d{1,4}))?$/.exec(location.hash);
    if (!m) { if (this.id) this.close(); return; }
    const id = m[1]; const rev = m[2] != null ? Number(m[2]) : null;
    if (!ID_RE.test(id)) return;
    if (id === this.id && rev === this.rev && this.store.view) return;
    this.open(id, rev);
  }
  leave() { location.hash = '#edit'; }
  close() {
    this.player.release(); clearTimeout(this.pollT);
    this.id = null; this.rev = null; this.job = null; this.store.view = null; this.sel = null;
    this.R.hidden = true; document.body.classList.remove('studio-on');
    document.title = t('meta.title');
    window.dispatchEvent(new CustomEvent('whynotfree:studio', { detail: { open: false } }));
  }
  async open(id, rev) {
    const same = id === this.id;
    this.id = id; this.rev = rev;
    this.R.hidden = false; document.body.classList.add('studio-on');
    if (!same) { this.zoomSet = false; this.sel = null; this.edl = null; this.player.release(); this.timeline.setStrip(null); this.timeline.setWave(null); this.review.reset(id); }
    try {
      this.job = await getJSON(`/api/edits/${encodeURIComponent(id)}`);
    } catch (e) { this.showWait(t('st.notFound', { e: I.srv(e.message) }), null); return; }
    if (this.id !== id) return;
    this.paintTop();
    if (busyOf(this.job)) { this.watchJob(); return; }
    if (!this.job.links?.out) { this.showWait(this.job.status === 'error' ? t('st.buildErr', { e: I.srv(this.job.error || '') }) : t('ed.mediaEmpty'), null); return; }
    await this.loadView();
  }
  async loadView() {
    const id = this.id; const rev = this.rev;
    let v;
    try { v = await getJSON(`/api/edits/${encodeURIComponent(id)}/manual${rev != null ? `?rev=${rev}` : ''}`); } catch (e) { this.showWait(t('man.loadErr', { e: I.srv(e.message) }), null); return; }
    if (this.id !== id || this.rev !== rev) return;
    this.hideWait();
    this.store.load(id, v);
    if (this.sel && !this.findSel(this.sel)) this.sel = null;
    this.player.setSources({ clean: safeUrl(v.media.clean), base: safeUrl(v.media.base), out: safeUrl(v.media.out), music: null });
    this.gfxKey = null; this.refreshGfx(true);
    if (!this.zoomSet) { this.timeline.openDefault(); this.zoomSet = true; }
    this.loadMedia(v);
    if (!v.readOnly) this.loadEdl();
    this.repaintAll();
    document.title = `${this.job.sourceName || id} · Studio`;
    window.dispatchEvent(new CustomEvent('whynotfree:studio', { detail: { open: true, id } }));
  }
  async loadMedia(v) {
    const id = this.id;
    if (v.media.outName) getJSON(`/api/edits/${encodeURIComponent(id)}/strip?out=${encodeURIComponent(v.media.outName)}`).then((s) => { if (this.id === id) this.timeline.setStrip({ ...s, url: safeUrl(s.url) }); }).catch(() => {});
    this.loadWave(true);
  }
  /** Waveform + music file for the selected source (changing the track → load a new waveform). */
  async loadWave(force) {
    const v = this.store.view; const src = this.store.doc?.music.source; const id = this.id;
    if (!v || !src || src === 'none') { this.timeline.setWave(null); this.player.setMusic(null); this.waveSrc = src; return; }
    if (!force && src === this.waveSrc) return;
    this.waveSrc = src;
    const q = v.readOnly && v.media.musicFile ? `file=${encodeURIComponent(v.media.musicFile)}` : `src=${encodeURIComponent(src)}`;
    try {
      const w = await getJSON(`/api/edits/${encodeURIComponent(id)}/wave?${q}`);
      if (this.id !== id || this.waveSrc !== src) return;
      this.timeline.setWave(w); this.player.setMusic(safeUrl(w.url));
    } catch { this.timeline.setWave(null); }
  }
  async loadEdl() {
    const url = safeUrl(this.job?.links?.edl); const id = this.id; if (!url) return;
    try { const e = await getJSON(url); if (this.id === id) { this.edl = e; this.review.build(); this.repaintAll(); } } catch { /* no EDL: no review items */ }
  }

  // ---- drawing ----
  repaintAll() {
    if (!this.store.view) return;
    this.paintTop(); this.paintRail();
    this.timeline.setFocus(TRACKS.includes(this.mode) ? this.mode : 'cap');
    this.timeline.layout();
    this.insp.render();
    this.player.tick();
  }
  paintTop() {
    const j = this.job; const v = this.store.view;
    const name = j?.sourceName || this.id || '';
    this.tName.textContent = name; this.tName.title = name;
    const style = j?.styleName || j?.style || '';
    this.tSub.textContent = [v?.keepAll ? t('st.fromReel') : style, v ? fmtDur(v.duration) : ''].filter(Boolean).join(' · ');
    // the source is a reel (Continue in Studio): link back to that video in the Build-from-template tab
    const reel = v?.reel || j?.reel;
    this.reelA.hidden = !reel;
    if (reel) { this.reelA.textContent = t('st.reelLink', { title: reel.title || reel.id }); this.reelA.href = `#reel/${encodeURIComponent(reel.id)}`; this.reelA.title = t('st.reelBack'); }
    // versions
    const vs = v?.versions || [];
    this.vers.replaceChildren(...vs.filter((x) => x.out).map((x) => {
      const on = x.n === v.rev;
      const b = el('button', on ? 'on' : '', x.n === 0 ? t('st.r0') : `r${x.n}`, { type: 'button', role: 'radio', 'aria-checked': String(on) });
      b.title = x.n === 0 ? t('st.r0Tip') : (x.manual ? t('man.tag') + ': ' : '') + (x.instruction || '');
      b.addEventListener('click', () => { if (!on) location.hash = x.n === v.latest ? `#/edit/${this.id}` : `#/edit/${this.id}/r${x.n}`; });
      return b;
    }));
    this.vers.hidden = vs.length < 2;
    const n = this.store.view ? this.store.changes : 0;
    const busy = busyOf(j) || !!this.publishing;
    this.bUndo.disabled = !this.store.undo.length || busy; this.bRedo.disabled = !this.store.redo.length || busy;
    const pend = this.review.pending();
    this.bReview.hidden = !v || v.readOnly || !this.review.items().length;
    this.bReview.replaceChildren(icon('warn'), el('span', null, t('st.needReview')), el('span', 'num', String(pend)));
    this.bReview.setAttribute('aria-pressed', String(this.mode === 'review'));
    this.bReset.hidden = !n || busy;
    this.bPub.hidden = !n && !this.publishing;
    this.bPub.disabled = busy || !n;
    this.bPub.replaceChildren(icon('upload'), el('span', null, this.publishing ? t('st.publishing') : t('st.publish', { n })));
    // log: the last export/edit failed (reviseError) or the job failed → floating button in warning colour
    const bad = !!j && (j.status === 'error' || !!j.reviseError);
    this.bLog.dataset.logId = this.id || '';
    this.bLog.classList.toggle('bad', bad); this.bLog.classList.toggle('log-btn', bad);
    this.bLog.replaceChildren(el('span', null, t(bad ? 'log.btnErr' : 'log.btn')));
    const out = safeUrl(v?.media?.out || j?.links?.out);
    this.aDl.hidden = !out;
    if (out) { this.aDl.href = out; this.aDl.setAttribute('download', `${(name || 'video').replace(/\.[^.]+$/, '')}${v?.rev ? '-r' + v.rev : ''}.mp4`); }
    this.aDl.classList.toggle('pri', !n); this.aDl.classList.toggle('ghost', !!n);
  }
  paintRail() {
    for (const [k, b] of Object.entries(this.railBtns)) {
      const on = k === this.mode || (k === 'cap' && this.mode === 'review');
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    }
    const n = this.review.pending();
    this.capDot.hidden = !n; this.capDot.textContent = String(n);
  }
  setMode(m, user) {
    this.mode = m;
    if (TRACKS.includes(m)) this.timeline.setFocus(m);
    if (m === 'review') { this.timeline.setFocus('cap'); this.review.goto(this.review.index(), true); }
    this.paintRail(); this.paintTop(); this.insp.render();
    if (user && narrow()) this.openSheet();
  }
  openSheet() { this.insp.root.classList.add('open'); this.scrim.classList.add('on'); }
  closeSheet() { this.insp.root.classList.remove('open'); this.scrim.classList.remove('on'); }

  onStore(what) {
    if (what === 'load') return;
    if (this.sel && !this.findSel(this.sel)) this.sel = null;
    this.timeline.renderBlocks();
    this.insp.render();
    this.player.lastCap = null; this.player.lastGfx = ''; this.player.tick();
    this.paintTop(); this.paintRail();
    this.refreshGfx();
    if (this.store.doc?.music.source !== this.waveSrc) this.loadWave();
    else this.player.syncAudio(false);
  }
  /** Change the frame ratio (1 Undo step). Publishing a new version: reframe on the face, captions/graphics relaid out on the new frame. */
  setRatio(r) {
    if (!this.store.doc || this.store.view?.readOnly) return;
    if (this.store.commit((d) => { d.ratio = r; })) this.toast(t('st.ratioChanged', { r }));
  }
  /** Preview graphic scene: the server builds HTML/CSS from the graphic being edited (times + text/number cells), the sandbox frame draws it at t. */
  refreshGfx(now) {
    const v = this.store.view; const id = this.id;
    if (!v || v.readOnly) { this.player.setGfxScene(null); return; }
    const rows = (d) => Object.fromEntries(Object.entries(d || {}).map(([k, x]) => [k, Array.isArray(x) ? x.map((r, i) => ({ k: i, ...r })) : x]));
    const list = this.store.doc.gfx.map((g) => ({ id: g.id, at: r2(g.at), until: r2(g.until), data: rows(g.data) }));
    const key = JSON.stringify(list);
    if (key === this.gfxKey) return;
    this.gfxKey = key;
    clearTimeout(this.gfxT);
    const go = async () => {
      if (!list.length) { this.player.setGfxScene(null); return; }
      try {
        const sc = await postJSON(`/api/edits/${encodeURIComponent(id)}/gfx-preview`, { graphics: list });
        if (this.id === id && this.gfxKey === key) this.player.setGfxScene(sc);
      } catch { /* field being typed (e.g. empty number): keep the previous scene */ }
    };
    if (now) go(); else this.gfxT = setTimeout(go, 160);
  }
  onTime(tt) { this.timeline.setTime(tt); this.insp.onTime(tt); }
  seek(tt) { this.player.seek(tt); }

  // ---- block selection ----
  findSel(s) {
    const d = this.store.doc; if (!d || !s) return null;
    if (s.kind === 'cap') return d.lines.find((x) => x.u === s.u);
    if (s.kind === 'zoom') return d.zooms.find((x) => x.u === s.u);
    if (s.kind === 'gfx') return d.gfx.find((x) => x.u === s.u);
    if (s.kind === 'broll') return (d.broll || []).find((x) => x.u === s.u);
    if (s.kind === 'music') return d.music.source !== 'none' ? d.music : null;
    if (s.kind === 'clip') return s.b - s.a >= 1 / 30 ? s : null;
    if (s.kind === 'cut') return (d.cuts || [])[s.i] || null;
    return null;
  }
  select(s, { quiet } = {}) {
    this.sel = s && this.findSel(s) ? s : null;
    if (this.sel) {
      const vid = this.sel.kind === 'clip' || this.sel.kind === 'cut';
      this.vfocus = vid;
      this.mode = vid ? 'video' : this.sel.kind;
      if (this.sel.kind === 'cap') this.insp.capTab = 'lines';
      this.timeline.setFocus(vid ? 'video' : this.sel.kind);
    }
    this.timeline.renderBlocks();
    this.paintRail();
    if (!quiet || this.sel) this.insp.render();
    this.player.tick();
    if (this.sel && narrow() && !quiet) this.openSheet();
  }

  // ---- actions ----
  splitAtHead(u) {
    const st = this.store; const tt = this.player.time;
    if (!u && this.vfocus) { this.splitClip(); return; }
    let k = u ? st.doc.lines.findIndex((l) => l.u === u) : st.lineAt(tt);
    if (k < 0 && this.sel?.kind === 'cap') k = st.doc.lines.findIndex((l) => l.u === this.sel.u);
    if (k < 0) { this.toast(t('st.noLineHere')); return; }
    const l = st.doc.lines[k];
    if (!st.splitLine(k, tt >= l.start && tt < l.end ? tt : null)) { this.toast(t('man.cantSplit')); return; }
    this.select({ kind: 'cap', u: st.doc.lines[k + 1].u }, { quiet: true });
    this.insp.render();
  }
  mergeSel() {
    const st = this.store;
    const k = this.sel?.kind === 'cap' ? st.doc.lines.findIndex((l) => l.u === this.sel.u) : st.lineAt(this.player.time);
    if (k < 0 || k + 1 >= st.doc.lines.length) { this.toast(t('st.noMerge')); return; }
    st.mergeLine(k);
  }
  deleteSel() {
    const s = this.sel; if (!s || this.store.view?.readOnly) { this.toast(t('st.selFirst')); return; }
    if (s.kind === 'cap') this.store.commit((d) => { d.lines = d.lines.filter((x) => x.u !== s.u); });
    else if (s.kind === 'zoom') this.store.commit((d) => { d.zooms = d.zooms.filter((x) => x.u !== s.u); });
    else if (s.kind === 'gfx') this.store.commit((d) => { d.gfx = d.gfx.filter((x) => x.u !== s.u); });
    else if (s.kind === 'broll') this.store.commit((d) => { d.broll = (d.broll || []).filter((x) => x.u !== s.u); });
    else if (s.kind === 'music') this.store.commit((d) => { d.music.source = 'none'; });
    else if (s.kind === 'clip') { if (this.store.addCut(s.a, s.b)) this.toast(t('st.cutDone', { a: fmtT(s.a), b: fmtT(s.b) })); }
    else if (s.kind === 'cut') this.store.commit((d) => { d.cuts = (d.cuts || []).filter((_, i) => i !== s.i); });
    this.sel = null; this.repaintAll();
  }
  /** S while on the video track: split the clip at the playhead (select a clip then Delete = cut it out). */
  splitClip() {
    const st = this.store; const tt = r2(this.player.time);
    if (tt <= 0.05 || tt >= st.view.duration - 0.05 || st.cutAt(tt)) { this.toast(t('st.noSplitHere')); return; }
    st.commit((d) => { d.vsplits = [...new Set([...(d.vsplits || []), tt])].sort((a, b) => a - b); });
    const c = this.timeline.clipAt(tt + 0.01); if (c) this.select({ kind: 'clip', a: c[0], b: c[1] });
  }
  /** New zoom at the playhead: slow push 1.1× for 1.5 s (shorter if close to the next zoom / the end of the video). */
  addZoom() {
    const st = this.store; if (st.view?.readOnly) return;
    const tt = r2(this.player.time); const dur = st.view.duration;
    const hit = st.doc.zooms.find((z) => tt >= z.at - 1e-3 && tt < z.at + z.dur);
    if (hit) { this.select({ kind: 'zoom', u: hit.u }); this.toast(t('st.zoomHere')); return; }
    const next = st.doc.zooms.filter((z) => z.at > tt).sort((a, b) => a.at - b.at)[0];
    const room = Math.min(next ? next.at - tt : Infinity, dur - tt - 0.25);
    if (room < 0.3) { this.toast(t('st.zoomNoRoom')); return; }
    const z = { u: `zn${Date.now().toString(36)}`, n: null, at: tt, dur: r2(Math.min(1.5, room)), scale: 1.1, kind: 'push' };
    st.commit((d) => { d.zooms.push(z); d.zooms.sort((a, b) => a.at - b.at); });
    this.select({ kind: 'zoom', u: z.u });
  }
  // ---- b-roll ----
  ratioNow() { return this.store.doc?.ratio || this.store.view?.output?.ratio || '9:16'; }
  /** Insert one clip into [start, end] (output seconds): shortened before the next block; overlapping an existing block → not inserted. */
  insertBroll(spot, item) {
    const st = this.store; if (!st.doc || st.view?.readOnly) return false;
    const dur = st.view.duration; const list = st.doc.broll || [];
    const a = r2(clamp(spot.start, 0, dur - 0.5));
    if (list.some((b) => a >= b.start - 1e-3 && a < b.end)) { this.toast(t('st.brollHere'), 'bad'); return false; }
    const next = list.filter((b) => b.start > a).sort((p, q) => p.start - q.start)[0];
    const z = r2(Math.min(spot.end, next ? next.start : dur, a + 10));
    if (z - a < 0.5) { this.toast(t('st.brollNoRoom'), 'bad'); return false; }
    const nb = { u: `bn${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, start: a, end: z, source: item.source, file: item.file, word: (spot.word || '').slice(0, 80), credit: item.credit || null, url: item.url || null, thumb: item.thumb || null, kind: item.kind || 'video' };
    st.commit((d) => { d.broll = [...(d.broll || []), nb].sort((p, q) => p.start - q.start); });
    this.select({ kind: 'broll', u: nb.u }, { quiet: true }); this.insp.render();
    this.toast(t('st.brollAdded', { a: fmtT(a), b: fmtT(z) }));
    return true;
  }
  /** + Add b-roll here: pick a clip (mine / free) for the playhead spot, 2.5 s long (shorter if close to the next block). */
  addBroll() {
    const st = this.store; if (!st.doc || st.view?.readOnly) return;
    const tt = r2(this.player.time); const list = st.doc.broll || [];
    const hit = list.find((b) => tt >= b.start - 1e-3 && tt < b.end);
    if (hit) { this.select({ kind: 'broll', u: hit.u }); this.toast(t('st.brollHere')); return; }
    const next = list.filter((b) => b.start > tt).sort((p, q) => p.start - q.start)[0];
    const end = Math.min(tt + 2.5, next ? next.start : st.view.duration);
    if (end - tt < 0.5) { this.toast(t('st.brollNoRoom'), 'bad'); return; }
    const word = this.wordsAt(tt, end);
    this.player.pause();
    openPicker({ editId: this.id, ratio: this.ratioNow(), word, query: word, tab: 'mine', titleKey: 'br.addTitle', onPick: (item) => this.insertBroll({ start: tt, end, word }, item) });
  }
  /**
   * Caption text around mark a (attached to the new clip so hovering shows it): from the word being spoken at a to the next punctuation mark, at most 4 words,
   * dropping function words at the start/end and punctuation — never joining across punctuation ("… is. The sellers …").
   */
  wordsAt(a, b) {
    const l = (this.store.doc?.lines || []).find((x) => x.end > a && x.start <= a) || (this.store.doc?.lines || []).find((x) => x.end > a && x.start < b);
    if (!l) return '';
    const ws = plain(l.text).split(/\s+/).filter(Boolean);
    const at = Math.max(0, Math.min(ws.length - 1, Math.floor(((Math.max(a, l.start) - l.start) / Math.max(0.01, l.end - l.start)) * ws.length)));
    const STOP = new Set('là và của thì mà cái con chiếc những các một này đó kia nó với cho để có không rồi cũng đã đang sẽ bị được ở như nhé nha ạ à ừ ờ ơ vậy thế nhưng vì nên hay hoặc thì lại còn mình bạn anh em tôi tao mày'.split(' '));
    const clean = (w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    // start of the run: back to the start of the clause (after the nearest punctuation before it), at most 2 words
    let s = at; while (s > 0 && at - s < 2 && !/[.,!?;:…]$/.test(ws[s - 1])) s--;
    const out = [];
    for (let k = s; k < ws.length && out.length < 4; k++) { out.push(ws[k]); if (/[.,!?;:…]$/.test(ws[k])) break; }
    let seg = out.map(clean).filter(Boolean);
    while (seg.length && STOP.has(seg[0].toLowerCase())) seg.shift();
    while (seg.length && STOP.has(seg[seg.length - 1].toLowerCase())) seg.pop();
    return seg.join(' ').slice(0, 80);
  }
  /** Change clip / Use my clip for block u (keeps times + attached word). */
  changeBroll(u, tab) {
    const b = (this.store.doc?.broll || []).find((x) => x.u === u); if (!b) return;
    this.player.pause();
    openPicker({ editId: this.id, ratio: this.ratioNow(), word: b.word, query: b.word, tab, titleKey: tab === 'mine' ? 'br.mineTitle' : 'br.changeTitle',
      onPick: (item) => { this.store.commit((d) => { const y = (d.broll || []).find((x) => x.u === u); if (y) Object.assign(y, { source: item.source, file: item.file, url: item.url || null, thumb: item.thumb || null, credit: item.credit || null, kind: item.kind || 'video' }); }); this.toast(t('st.brollChanged')); } });
  }
  /** Find b-roll: spots where it should be inserted based on the speech (from the exported version) + a clip for each spot. */
  findBroll() {
    if (!this.store.doc || this.store.view?.readOnly) return;
    this.player.pause();
    // send the b-roll already in Studio (even unpublished): the server avoids exactly those spots, not what edl.json on disk says
    const current = () => (this.store.doc?.broll || []).map((b) => ({ start: Math.round(b.start * 100) / 100, end: Math.round(b.end * 100) / 100, source: b.source, file: b.file, word: (b.word || '').slice(0, 80) }));
    openFinder({ editId: this.id, ratio: this.ratioNow(), current, onUse: (sp, item) => this.insertBroll(sp, item) });
  }
  setGfxTime(u, f, x) {
    const st = this.store; const g = st.doc.gfx.find((y) => y.u === u); if (!g) return;
    let a = f === 'at' ? x : g.at; let b = f === 'until' ? x : g.until;
    const others = st.doc.gfx.filter((y) => y.u !== u);
    const prev = others.filter((y) => y.until <= g.at + 1e-3).reduce((m, y) => Math.max(m, y.until), 0);
    const next = others.filter((y) => y.at >= g.until - 1e-3).reduce((m, y) => Math.min(m, y.at), st.view.duration);
    a = clamp(r2(a), prev, next - 1.5); b = clamp(r2(b), a + 1.5, Math.min(next, a + 14));
    st.commit((d) => { const y = d.gfx.find((q) => q.u === u); if (y) { y.at = a; y.until = b; } });
  }
  async uploadMusic(f) {
    const id = this.id; const msg = this.insp.musicMsg;
    if (msg) msg.textContent = t('man.uploading', { name: f.name, size: (f.size / 1e6).toFixed(1) + ' MB' });
    const fd = new FormData(); fd.append('music', f, f.name);
    try {
      const r = await fetch(`/api/edits/${encodeURIComponent(id)}/music`, { method: 'POST', body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
      if (this.id !== id) return;
      this.store.view.music.uploads.push({ file: j.file, name: j.name });
      this.store.commit((d) => { d.music.source = `upload:${j.file}`; });
      if (this.insp.musicMsg) this.insp.musicMsg.textContent = t('man.uploadOk', { name: j.name });
    } catch (e) { if (this.insp.musicMsg) this.insp.musicMsg.textContent = t('man.uploadErr', { e: I.srv(e.message) }); }
  }
  musicName(src) {
    const v = this.store.view; if (!src || src === 'none') return t('ed.noMusic');
    if (src === 'keep') src = v?.music.name || '';
    if (src === 'reel') return t('st.reelMusic');
    if (src.startsWith('synth:')) { const s = src.slice(6); return s.charAt(0).toUpperCase() + s.slice(1); }
    if (src.startsWith('upload:')) return v?.music.uploads.find((u) => u.file === src.slice(7))?.name || src.slice(7);
    return src;
  }

  // ---- Publish new version: patch → server rebuilds what is needed → r<n+1> ----
  async publish() {
    const st = this.store; const id = this.id;
    const p = st.patch(); if (!Object.keys(p).length || this.publishing) return;
    const bad = st.lineErrors();
    if (bad.size) {
      const u = [...bad.keys()][0];
      this.select({ kind: 'cap', u }); this.toast(t('st.fixFirst', { n: bad.size }), 'bad'); return;
    }
    this.publishing = true; this.paintTop();
    this.player.release(); // Windows: release base.mp4 before the server writes it again
    this.setProg(2);
    try {
      this.job = await postJSON(`/api/edits/${encodeURIComponent(id)}/manual`, p);
    } catch (e) {
      this.publishing = false; this.setProg(null); this.paintTop();
      this.toast(I.srv(e.message), 'bad'); this.reloadSources();
      return;
    }
    this.watchJob(true);
  }
  reloadSources() { const v = this.store.view; if (!v) return; this.player.setSources({ clean: safeUrl(v.media.clean), base: safeUrl(v.media.base), out: safeUrl(v.media.out) }); this.loadWave(true); }
  async revise(text) {
    const id = this.id;
    this.player.release();
    try { this.job = await postJSON(`/api/edits/${encodeURIComponent(id)}/revise`, { instruction: text }); }
    catch (e) { this.toast(I.srv(e.message), 'bad'); this.reloadSources(); return; }
    this.publishing = 'revise'; this.paintTop(); this.watchJob(true);
  }
  /** Watches a job (build / export / revise by text): thin bar under the top bar; when done, switches to the new version automatically. */
  watchJob(mine) {
    clearTimeout(this.pollT);
    const id = this.id;
    const before = this.store.view?.latest;
    const tick = async () => {
      let v;
      try { v = await getJSON(`/api/edits/${encodeURIComponent(id)}`); } catch { this.pollT = setTimeout(tick, 2500); return; }
      if (this.id !== id) return;
      this.job = v;
      if (busyOf(v)) {
        const steps = v.steps || []; const from = Number.isInteger(v.stepFrom) ? v.stepFrom : 0;
        const i = Math.max(from, v.stepIndex ?? from);
        const pct = clamp(((i - from) + (v.pct || 0) / 100) / Math.max(1, steps.length - from), 0, 1) * 100;
        const line = v.status === 'queued' ? t('ed.waitTurn') : t('ed.stepOf', { i: i + 1, n: steps.length, step: I.srv(steps[i] || ''), p: v.pct || 0 });
        if (mine || this.store.view) { this.setProg(Math.max(3, pct)); this.prog.title = line; this.toast(`${t(this.publishing === 'revise' ? 'ed.revising' : 'st.publishing')} · ${line}`, null, true); }
        else this.showWait(`${t(v.action === 'edit' ? 'ed.st.running' : 'st.publishing')} · ${line}`, pct);
        this.paintTop();
        this.pollT = setTimeout(tick, 1200); return;
      }
      const was = this.publishing; this.publishing = false; this.setProg(null);
      if (v.status === 'error' && !v.links?.out) { this.showWait(t('st.buildErr', { e: I.srv(v.error || '') }), null); this.paintTop(); return; }
      const err = v.status === 'error' ? v.error : v.reviseError;
      if (err && (mine || was)) { this.toast(I.srv(err), 'bad'); this.paintTop(); this.reloadSources(); return; }
      if (mine || was) this.store.clearDraft();
      const latest = (v.revisions || []).length;
      if (location.hash !== `#/edit/${id}`) history.replaceState(null, '', `#/edit/${id}`);
      this.rev = null;
      await this.loadView();
      if ((mine || was) && latest !== before) this.toast(t('st.published', { n: latest }), 'ok');
    };
    tick();
  }
  setProg(p) {
    this.prog.hidden = p == null;
    if (p != null) { this.prog.firstChild.style.transform = `scaleX(${clamp(p, 0, 100) / 100})`; this.prog.setAttribute('aria-valuenow', String(Math.round(p))); }
  }
  showWait(text, pct) {
    this.wait.hidden = false; this.waitT.textContent = text;
    this.waitBar.hidden = pct == null;
    if (pct != null) this.waitBar.firstChild.style.transform = `scaleX(${clamp(pct, 0, 100) / 100})`;
  }
  hideWait() { this.wait.hidden = true; }
  toast(text, kind, sticky) {
    clearTimeout(this.toastT);
    this.toastEl.hidden = false; this.toastEl.textContent = text; this.toastEl.className = 'st-toast' + (kind ? ' ' + kind : '');
    if (!sticky) this.toastT = setTimeout(() => { this.toastEl.hidden = true; }, kind === 'bad' ? 7000 : 3200);
  }

  // ---- keyboard shortcuts ----
  onKey(e) {
    if (!this.id || this.R.hidden) return;
    if (document.querySelector('dialog.br-dlg[open]')) return; // b-roll dialog open: keys belong to the dialog
    const tg = e.target; const typing = tg.closest?.('input, textarea, select, [contenteditable="true"]');
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'z' || e.key === 'Z' || e.key === 'y')) {
      if (typing) return; // input fields undo their own text
      e.preventDefault();
      if (e.key === 'y' || e.shiftKey) this.store.doRedo(); else this.store.doUndo();
      return;
    }
    if (typing || mod || e.altKey) { if (e.key === 'Escape' && typing) tg.blur(); return; }
    if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); this.player.toggle(); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (tg.closest?.('[role=radiogroup], [role=tablist]')) return;
      e.preventDefault();
      const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30);
      this.player.step(d); this.timeline.scrollToTime(this.player.time); return;
    }
    if (e.key === 's' || e.key === 'S') { e.preventDefault(); this.splitAtHead(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSel(); return; }
    if (e.key === 'Escape') { if (this.sel) { this.select(null); } else this.closeSheet(); }
  }

  // ---- "Review": AI-fixed text + uncertain numbers; walk through them one by one, the playhead jumps to each spot ----
  makeReview() {
    const S = this; let list = []; let idx = 0; let id = null; let res = {};
    const key = () => `whynotfree.studio.review.${id}`;
    const toOut = (src) => {
      const e = S.edl; if (!e || !Number.isFinite(src)) return null;
      const h = e.hook; const hd = h ? h.end - h.start : 0;
      let acc = hd;
      for (const k of e.keep) { if (src < k.start - 1e-6) return r2(acc); if (src <= k.end + 1e-6) return r2(acc + src - k.start); acc += k.end - k.start; }
      if (h && src >= h.start && src <= h.end) return r2(src - h.start);
      return null;
    };
    const R = {
      reset(nid) { id = nid; list = []; idx = 0; res = ls.get(key(), {}) || {}; },
      build() {
        const j = S.job || {}; const e = S.edl; if (!e) { list = []; return; }
        const words = new Map((e.captions?.words || []).map((w) => [w.i, w]));
        const fx = [...(j.fixes || [])].sort((a, b) => a.word - b.word);
        const out = [];
        for (let i = 0; i < fx.length; i++) {
          const f = fx[i]; let heard = f.heard || '';
          // "vờ" + "ga" → "VGA": the next word was merged (empty text) into the previous one
          while (fx[i + 1] && fx[i + 1].word === fx[i].word + 1 && !fx[i + 1].text && f.text) { heard += ' ' + (fx[i + 1].heard || ''); i++; }
          const w = words.get(f.word);
          out.push({ key: `fix:${f.word}`, kind: 'fix', at: toOut(w ? w.start : null), heard: heard.trim(), text: f.text || '', why: '' });
        }
        for (const f of j.checks?.figures || []) out.push({ key: `fig:${f.at}:${f.text}`, kind: 'fig', at: toOut(f.at), heard: f.said || f.heard || '', relisten: f.heard || '', text: f.text || '', why: f.why || '', gtype: f.type || null, where: f.where || null, value: f.value });
        list = out.filter((x) => x.at != null).sort((a, b) => a.at - b.at);
        idx = Math.max(0, list.findIndex((x) => !res[x.key]));
      },
      items: () => list,
      pending: () => list.filter((x) => !res[x.key]).length,
      index: () => idx,
      current: () => list[idx] || null,
      status: (it) => res[it.key] || null,
      lineOf(it) { const L = S.store.doc?.lines || []; return L.find((l) => it.at >= l.start - 0.05 && it.at < l.end) || L.find((l) => it.at < l.end) || null; },
      inLine(l) { return list.filter((it) => !res[it.key] && it.at >= l.start - 0.05 && it.at < l.end); },
      flagged(u) { const l = S.store.doc?.lines.find((x) => x.u === u); return !!l && R.inLine(l).length > 0; },
      goto(i, noRender) {
        if (!list.length) return;
        idx = clamp(i, 0, list.length - 1); const it = list[idx];
        S.player.pause(); S.seek(it.at); S.timeline.scrollToTime(it.at);
        const l = R.lineOf(it); if (l) { S.sel = { kind: 'cap', u: l.u }; S.timeline.renderBlocks(); }
        if (!noRender) S.insp.render();
      },
      go(d) { R.goto(idx + d); },
      resolve(it, how) {
        res[it.key] = how; ls.set(key(), res);
        const next = list.findIndex((x, i) => i > idx && !res[x.key]);
        const any = next >= 0 ? next : list.findIndex((x) => !res[x.key]);
        if (any >= 0) R.goto(any, true);
        S.paintTop(); S.paintRail(); S.timeline.renderBlocks(); S.insp.render();
      },
      edit(it) {
        const l = R.lineOf(it); if (!l) return;
        res[it.key] = 'edit'; ls.set(key(), res);
        S.mode = 'cap'; S.insp.capTab = 'lines'; S.insp.wantFocus = l.u;
        S.seek(it.at); S.select({ kind: 'cap', u: l.u });
        S.paintTop(); S.paintRail();
      },
      /** Graphic number: the matching graphic cell {g, path, cur} (same type, shown around that time) or null. */
      figTarget(it) {
        if (it.kind !== 'fig' || !it.gtype || !it.where) return null;
        const gs = (S.store.doc?.gfx || []).filter((g) => g.type === it.gtype && it.at >= g.at - 0.6 && it.at <= g.until + 0.6)
          .sort((a, b) => Math.abs(a.at - it.at) - Math.abs(b.at - it.at));
        const w = String(it.where); let m;
        const pathOf = (g) => {
          if (w === 'value' || w === 'old') return [w];
          if ((m = /^(mục|điểm) (\d+)$/u.exec(w))) return [m[1] === 'mục' ? 'items' : 'points', +m[2], 'value'];
          if ((m = /^dòng (\d+)(?: ([ab]))?$/u.exec(w))) return ['rows', +m[1], m[2] || 'value'];
          if ((m = /^ý (\d+)$/u.exec(w))) return ['items', +m[1], 'text'];
          return null;
        };
        for (const g of gs) {
          const pth = pathOf(g); if (!pth) continue;
          let o = g.data; for (const k of pth) { if (o == null) break; o = o[k]; }
          if (typeof o === 'string' || typeof o === 'number') return { g, path: pth, cur: o };
        }
        return null;
      },
      /** Numbers heard (dedicated re-listen first, then the transcript): "9 rưỡi" → 9.5. */
      heardNums(it) {
        const out = [];
        for (const src of [it.relisten, it.heard]) {
          const s0 = String(src || '').replace(/(\d+)\s+rư[ỡở]i/giu, (_, n) => `${n},5`);
          for (const x of s0.match(/\d+(?:[.,]\d+)?/g) || []) out.push(x);
          if (out.length) break;
        }
        return out;
      },
      /** Value restored into a graphic cell: the first heard number that differs from the printed one. */
      figRevertValue(it, tg) {
        const nums = R.heardNums(it); const num = (x) => Number(String(x).replace(',', '.'));
        if (typeof tg.cur === 'number') { const x = nums.map(num).find((v) => Number.isFinite(v) && v !== tg.cur); return x ?? null; }
        // text cell ("22–23"): replace each number in the cell with the heard number at the same position (window starting at the number matching the cell's first)
        const curNums = String(tg.cur).match(/\d+(?:[.,]\d+)?/g) || [];
        if (!curNums.length || !nums.length) return null;
        let i0 = nums.indexOf(curNums[0]); if (i0 < 0 || i0 + curNums.length > nums.length) i0 = Math.max(0, nums.length - curNums.length);
        let k = 0;
        const v = String(tg.cur).replace(/\d+(?:[.,]\d+)?/g, (x) => nums[i0 + k++] ?? x);
        return v === String(tg.cur) ? null : v;
      },
      canRevert(it) {
        if (it.kind === 'fig') { const tg = R.figTarget(it); return !!tg && R.figRevertValue(it, tg) != null; }
        if (!it.text || !it.heard) return false;
        const l = R.lineOf(it); return !!l && plain(l.text).toLowerCase().includes(it.text.toLowerCase());
      },
      revert(it) {
        if (it.kind === 'fig') {
          const tg = R.figTarget(it); if (!tg) return;
          const v = R.figRevertValue(it, tg); if (v == null) return;
          S.store.commit((d) => {
            const g = d.gfx.find((x) => x.u === tg.g.u); if (!g) return;
            let o = g.data; for (let k = 0; k < tg.path.length - 1; k++) o = o[tg.path[k]];
            o[tg.path[tg.path.length - 1]] = v;
          });
          S.select({ kind: 'gfx', u: tg.g.u }, { quiet: true });
          R.resolve(it, 'revert');
          return;
        }
        const l = R.lineOf(it); if (!l || !R.canRevert(it)) return;
        S.store.commit((d) => {
          const x = d.lines.find((y) => y.u === l.u); if (!x) return;
          const ws = tokens(x.text); const tw = tokens(it.text).map((w) => w.w.toLowerCase());
          for (let i = 0; i + tw.length <= ws.length; i++) {
            if (tw.every((w, k) => ws[i + k].w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === w.replace(/[^\p{L}\p{N}]/gu, ''))) {
              ws.splice(i, tw.length, ...tokens(it.heard).map((w) => ({ w: w.w, hi: ws[i].hi })));
              break;
            }
          }
          x.text = untokens(ws);
        });
        R.resolve(it, 'revert');
      },
    };
    return R;
  }
}

let studio = null;
function boot() { studio = new Studio(); window.LumStudio = studio; }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();

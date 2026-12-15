// "My voices": clone the user's own voice (upload a file or record with the mic) → then use it like a built-in voice.
// Self-contained: loads its own CSS and builds one block (window.LumVoices.el) that audio-panel.js mounts right under the "Voice" field.
// API: GET/POST /api/voices/mine · PATCH/DELETE /api/voices/mine/:id · /api/voices/mine/:id/(sample|ref).wav
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const t = (k, v) => window.I18N.t(k, v);
  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = '/voice-clone.css';
  document.head.appendChild(css);

  const IC = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    del: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H6v18h12V7z M14 3v4h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  };
  const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  let data = { voices: [], support: { vieneu: true, whisper: true }, limits: { minS: 10, maxS: 180, maxBytes: 30 * 1024 * 1024, nameMax: 40, ext: ['.wav', '.mp3', '.m4a', '.ogg', '.webm'] } };
  let loadState = 'loading'; // loading | ok | error
  let formOpen = false;
  let editing = null; // id currently being renamed
  let pollTimer = null;
  // form state (kept across a repaint caused by a language change)
  const F = { mode: 'file', blob: null, blobName: '', blobUrl: '', durS: null, name: '', consent: false, err: {}, sending: false, pct: 0 };
  let rec = null; // { mr, stream, t0, timer, chunks }

  const el = document.createElement('section');
  el.className = 'vc';
  el.setAttribute('aria-labelledby', 'vcTitle');

  // ---------- shared player ----------
  const player = new Audio();
  let playing = null;
  player.addEventListener('ended', () => setPlaying(null));
  function setPlaying(btn) {
    if (playing && playing !== btn) { playing.innerHTML = IC.play; playing.setAttribute('aria-label', t('vc.play', { name: playing.dataset.name })); }
    playing = btn;
    if (btn) { btn.innerHTML = IC.stop; btn.setAttribute('aria-label', t('vc.stop')); }
  }
  function togglePlay(btn, url) {
    if (playing === btn) { player.pause(); setPlaying(null); btn.innerHTML = IC.play; btn.setAttribute('aria-label', t('vc.play', { name: btn.dataset.name })); return; }
    player.src = url + '?v=' + Date.now();
    player.play().then(() => setPlaying(btn)).catch(() => setPlaying(null));
  }

  // ---------- data ----------
  async function load() {
    try {
      const r = await fetch('/api/voices/mine');
      if (!r.ok) throw new Error();
      data = await r.json();
      loadState = 'ok';
    } catch { loadState = 'error'; }
    render();
    schedulePoll();
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (data.voices.some((v) => v.status === 'processing')) pollTimer = setTimeout(async () => {
      const before = new Map(data.voices.map((v) => [v.id, v.status]));
      await load();
      // just finished → select this voice in the "Voice" field
      const fresh = data.voices.find((v) => before.get(v.id) === 'processing' && v.status === 'ready');
      if (fresh) { window.LumAudio?.reload(fresh.id); announce(t('vc.readyNote', { name: fresh.name })); }
      else if (data.voices.some((v) => before.get(v.id) === 'processing' && v.status !== 'processing')) window.LumAudio?.reload();
    }, 2500);
  }
  // live region for screen readers plus a short visible message: preserved across repaints
  const live = document.createElement('div');
  live.className = 'vc-live hint'; live.setAttribute('role', 'status'); live.setAttribute('aria-live', 'polite');
  const announce = (msg) => { live.textContent = msg; };

  // ---------- painting ----------
  function statusChip(v) {
    if (v.status === 'ready') return `<span class="vc-chip ok">${esc(t('vc.ready'))}</span>`;
    if (v.status === 'error') return `<span class="vc-chip bad">${esc(t('vc.error'))}</span>`;
    return `<span class="vc-chip busy"><span class="ap-spin" aria-hidden="true"></span>${esc(t('vc.step.' + (v.step || 'queued')))}</span>`;
  }
  function itemHtml(v) {
    const ren = editing === v.id;
    const name = ren
      ? `<form class="vc-ren" data-ren="${esc(v.id)}"><label class="sr" for="vcRen${esc(v.id)}">${esc(t('vc.newName'))}</label>
           <input id="vcRen${esc(v.id)}" maxlength="${data.limits.nameMax}" value="${esc(v.name)}" required />
           <button type="submit" class="vc-btn pri">${esc(t('vc.save'))}</button><button type="button" class="vc-btn" data-act="cancel">${esc(t('vc.cancel'))}</button></form>`
      : `<div class="vc-name">${esc(v.name)}</div>`;
    const refBox = v.refAudio ? `<details class="vc-ref"><summary>${esc(t('vc.refSum'))}${v.ref ? ` · ${v.ref.durS.toLocaleString(window.I18N.locale)} s` : ''}</summary>
        <audio controls preload="none" src="${esc(v.refAudio)}"></audio>
        <form class="vc-reftext" data-reftext="${esc(v.id)}">
          <label class="field" for="vcRt${esc(v.id)}">${esc(t('vc.refText'))}${v.refTextSource === 'whisper' ? ` <span class="vc-dim">${esc(t('vc.byWhisper'))}</span>` : ''}</label>
          <textarea id="vcRt${esc(v.id)}" rows="2" maxlength="600" placeholder="${esc(t('vc.refTextPh'))}">${esc(v.refText || '')}</textarea>
          <div class="hint">${esc(t('vc.refTextHint'))}</div>
          <button type="submit" class="vc-btn">${esc(t('vc.saveText'))}</button>
        </form></details>` : '';
    return `<li class="vc-item" data-id="${esc(v.id)}">
      <div class="vc-row">
        ${v.sample ? `<button type="button" class="ap-play" data-act="play" data-url="${esc(v.sample)}" data-name="${esc(v.name)}" aria-label="${esc(t('vc.play', { name: v.name }))}">${IC.play}</button>` : '<span class="vc-ph" aria-hidden="true"></span>'}
        <div class="vc-main">${name}${ren ? '' : statusChip(v)}</div>
        ${ren ? '' : `<button type="button" class="vc-icon" data-act="rename" aria-label="${esc(t('vc.rename', { name: v.name }))}">${IC.edit}</button>
        <button type="button" class="vc-icon" data-act="delete" aria-label="${esc(t('vc.delete', { name: v.name }))}" ${v.status === 'processing' ? 'disabled' : ''}>${IC.del}</button>`}
      </div>
      ${v.status === 'error' && v.error ? `<div class="errmsg">${esc(v.error)}</div>` : ''}
      ${v.status === 'ready' && !v.refText && !data.support.whisper ? `<div class="hint">${esc(t('vc.noWhisper'))}</div>` : ''}
      ${refBox}
    </li>`;
  }
  function formHtml() {
    const L = data.limits;
    const e = (k) => (F.err[k] ? `<div class="vc-err" id="vcErr-${k}">${esc(F.err[k])}</div>` : '');
    const desc = (k) => (F.err[k] ? `aria-describedby="vcErr-${k}" aria-invalid="true"` : '');
    const recUI = rec
      ? `<div class="vc-rec on"><span class="vc-dot" aria-hidden="true"></span><span class="vc-timer" role="timer" aria-live="off">${fmtT((Date.now() - rec.t0) / 1000)} / ${fmtT(L.maxS)}</span>
           <button type="button" class="vc-btn pri" data-act="recstop">${IC.stop}<span>${esc(t('vc.recStop'))}</span></button></div>`
      : `<button type="button" class="vc-btn pri vc-recgo" data-act="recstart">${IC.mic}<span>${esc(F.blob && F.mode === 'rec' ? t('vc.recAgain') : t('vc.recStart'))}</span></button>`;
    return `<form class="vc-form" novalidate>
      <div class="vc-seg" role="group" aria-label="${esc(t('vc.srcAria'))}">
        <button type="button" data-mode="file" aria-pressed="${F.mode === 'file'}">${IC.file}<span>${esc(t('vc.srcFile'))}</span></button>
        <button type="button" data-mode="rec" aria-pressed="${F.mode === 'rec'}">${IC.mic}<span>${esc(t('vc.srcRec'))}</span></button>
      </div>
      ${F.mode === 'file' ? `
        <label class="field" for="vcFile">${esc(t('vc.fileLabel'))}</label>
        <input id="vcFile" class="vc-file" type="file" accept="audio/*,${L.ext.join(',')}" ${desc('file')} />
        <div class="hint">${esc(t('vc.fileHint', { max: Math.round(L.maxBytes / 1024 / 1024) }))}</div>`
      : `
        <div class="vc-read"><div class="vc-dim">${esc(t('vc.readTip'))}</div><p lang="vi">${esc(t('vc.readText'))}</p></div>
        ${recUI}
        <div class="hint">${esc(t('vc.recHint'))}</div>`}
      ${F.blob ? `<div class="vc-picked"><span>${esc(F.blobName)}${F.durS ? ` · ${fmtT(F.durS)}` : ''}</span><audio controls src="${esc(F.blobUrl)}"></audio></div>` : ''}
      ${e('file')}
      <label class="field" for="vcName">${esc(t('vc.nameLabel'))}</label>
      <input id="vcName" maxlength="${L.nameMax}" autocomplete="off" placeholder="${esc(t('vc.namePh'))}" value="${esc(F.name)}" ${desc('name')} />
      ${e('name')}
      <label class="vc-consent"><input type="checkbox" id="vcConsent" ${F.consent ? 'checked' : ''} ${desc('consent')} /><span>${esc(t('vc.consent'))}</span></label>
      ${e('consent')}
      <div class="hint">${esc(t('vc.langNote'))}</div>
      ${e('form')}
      <div class="vc-actions">
        <button type="submit" class="ap-go" ${F.sending || rec ? 'disabled' : ''}>${F.sending ? esc(t('vc.sending', { pct: F.pct })) : esc(t('vc.create'))}</button>
        <button type="button" class="vc-btn" data-act="close">${esc(t('vc.cancel'))}</button>
      </div>
    </form>`;
  }
  function render() {
    const canAdd = data.support.vieneu;
    const list = loadState === 'loading' ? `<div class="hint">${esc(t('vc.loading'))}</div>`
      : loadState === 'error' ? `<div class="errmsg">${esc(t('vc.loadErr'))} <button type="button" class="vc-btn" data-act="retry">${esc(t('vc.retry'))}</button></div>`
        : data.voices.length ? `<ul class="vc-list">${data.voices.map(itemHtml).join('')}</ul>`
          : formOpen ? '' : `<div class="vc-empty">${esc(t('vc.empty'))}</div>`;
    el.innerHTML = `<div class="vc-head"><h3 id="vcTitle">${esc(t('vc.title'))}</h3>
        ${formOpen ? '' : `<button type="button" class="vc-btn pri" data-act="open" ${canAdd ? '' : 'disabled'}>${esc(t('vc.add'))}</button>`}</div>
      ${canAdd ? '' : `<div class="hint ap-hint">${esc(t('vc.needVieneu'))}</div>`}
      ${list}
      ${formOpen ? formHtml() : ''}`;
    el.appendChild(live);
  }

  // ---------- client-side checks (errors in the interface language) ----------
  function probeDuration(url) {
    return new Promise((res) => {
      const a = new Audio(); a.preload = 'metadata';
      a.onloadedmetadata = () => res(Number.isFinite(a.duration) ? a.duration : null);
      a.onerror = () => res(null);
      a.src = url;
      setTimeout(() => res(null), 4000);
    });
  }
  async function setBlob(blob, name) {
    if (F.blobUrl) URL.revokeObjectURL(F.blobUrl);
    F.blob = blob; F.blobName = name; F.blobUrl = URL.createObjectURL(blob); F.durS = await probeDuration(F.blobUrl);
    F.err.file = checkFile();
    if (!F.err.file) delete F.err.file;
  }
  function checkFile() {
    const L = data.limits;
    if (!F.blob) return t(F.mode === 'rec' ? 'vc.errNoRec' : 'vc.errNoFile');
    const ext = (F.blobName.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
    if (!L.ext.includes(ext)) return t('vc.errExt');
    if (F.blob.size > L.maxBytes) return t('vc.errBig', { max: Math.round(L.maxBytes / 1024 / 1024) });
    if (F.durS != null && F.durS < L.minS) return t('vc.errShort', { s: F.durS.toLocaleString(window.I18N.locale, { maximumFractionDigits: 1 }) });
    if (F.durS != null && F.durS > L.maxS + 0.5) return t('vc.errLong');
    return null;
  }
  function validate() {
    F.err = {};
    const fe = checkFile(); if (fe) F.err.file = fe;
    const n = F.name.trim();
    if (!n) F.err.name = t('vc.errName');
    else if ([...n].length > data.limits.nameMax) F.err.name = t('vc.errNameLong', { max: data.limits.nameMax });
    if (!F.consent) F.err.consent = t('vc.errConsent');
    return !Object.keys(F.err).length;
  }

  // ---------- recording ----------
  function pickMime() {
    const c = [['audio/webm;codecs=opus', '.webm'], ['audio/webm', '.webm'], ['audio/ogg;codecs=opus', '.ogg'], ['audio/mp4', '.m4a']];
    return c.find(([m]) => window.MediaRecorder?.isTypeSupported?.(m)) || ['', '.webm'];
  }
  async function recStart() {
    delete F.err.file;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { F.err.file = t('vc.errNoMic'); render(); return; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }); }
    catch { F.err.file = t('vc.errMicDenied'); render(); return; }
    const [mime, ext] = pickMime();
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    mr.onstop = async () => {
      stream.getTracks().forEach((tr) => tr.stop());
      const dur = (Date.now() - rec.t0) / 1000;
      clearInterval(rec.timer); rec = null;
      const blob = new Blob(chunks, { type: mr.mimeType || mime || 'audio/webm' });
      await setBlob(blob, `${t('vc.recFile')}${ext}`);
      if (F.durS == null) F.durS = dur; // browser-recorded webm usually carries no duration
      F.err.file = checkFile(); if (!F.err.file) delete F.err.file;
      render(); $('.vc-picked audio', el)?.focus();
    };
    rec = { mr, stream, chunks, t0: Date.now(), timer: setInterval(() => {
      const s = (Date.now() - rec.t0) / 1000;
      const n = $('.vc-timer', el); if (n) n.textContent = `${fmtT(s)} / ${fmtT(data.limits.maxS)}`;
      if (s >= data.limits.maxS) mr.stop();
    }, 250) };
    mr.start(1000);
    render(); $('[data-act="recstop"]', el)?.focus();
  }

  // ---------- upload ----------
  function submit() {
    if (!validate()) { render(); const first = $('[aria-invalid="true"]', el); first?.focus(); return; }
    F.sending = true; F.pct = 0; render();
    const fd = new FormData();
    fd.append('name', F.name.trim());
    fd.append('consent', '1');
    fd.append('audio', F.blob, F.blobName);
    const x = new XMLHttpRequest();
    x.open('POST', '/api/voices/mine');
    x.upload.onprogress = (e) => { if (e.lengthComputable) { F.pct = Math.round((e.loaded / e.total) * 100); const b = $('.vc-form .ap-go', el); if (b) b.textContent = t('vc.sending', { pct: F.pct }); } };
    x.onload = () => {
      F.sending = false;
      let j = {}; try { j = JSON.parse(x.responseText); } catch { /* ignore */ }
      if (x.status === 202 || x.status === 200) {
        resetForm(); formOpen = false;
        announce(t('vc.processing', { name: j.name || '' }));
        load();
      } else { F.err = { form: window.I18N.srv(j.error) || t('vc.errUpload') }; render(); }
    };
    x.onerror = () => { F.sending = false; F.err = { form: t('vc.errUpload') }; render(); };
    x.send(fd);
  }
  function resetForm() {
    if (F.blobUrl) URL.revokeObjectURL(F.blobUrl);
    Object.assign(F, { blob: null, blobName: '', blobUrl: '', durS: null, name: '', consent: false, err: {}, sending: false, pct: 0 });
  }

  // ---------- events ----------
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    const act = b.dataset.act, item = b.closest('.vc-item'), id = item?.dataset.id;
    if (b.dataset.mode) { if (rec) return; F.mode = b.dataset.mode; if (F.blob) resetForm(); render(); $(`[data-mode="${F.mode}"]`, el)?.focus(); return; }
    if (act === 'open') { formOpen = true; render(); $('[data-mode="file"]', el)?.focus(); }
    else if (act === 'close') { if (rec) rec.mr.stop(); resetForm(); formOpen = false; render(); $('[data-act="open"]', el)?.focus(); }
    else if (act === 'retry') { loadState = 'loading'; render(); load(); }
    else if (act === 'recstart') recStart();
    else if (act === 'recstop') rec?.mr.stop();
    else if (act === 'play') togglePlay(b, b.dataset.url);
    else if (act === 'rename') { editing = id; render(); const i = $(`#vcRen${id}`, el); i?.focus(); i?.select(); }
    else if (act === 'cancel') { editing = null; render(); }
    else if (act === 'delete') {
      const v = data.voices.find((x) => x.id === id);
      if (!window.confirm(t('vc.confirmDel', { name: v?.name || id }))) return;
      const r = await fetch('/api/voices/mine/' + encodeURIComponent(id), { method: 'DELETE' });
      if (!r.ok) { announce((await r.json().catch(() => ({}))).error || t('vc.errDel')); return; }
      announce(t('vc.deleted', { name: v?.name || id }));
      await load(); window.LumAudio?.reload();
    }
  });
  el.addEventListener('change', async (e) => {
    if (e.target.id === 'vcFile') {
      const f = e.target.files[0];
      if (f) { await setBlob(f, f.name); render(); }
    } else if (e.target.id === 'vcConsent') { F.consent = e.target.checked; if (F.consent) { delete F.err.consent; render(); $('#vcConsent', el)?.focus(); } }
  });
  el.addEventListener('input', (e) => { if (e.target.id === 'vcName') F.name = e.target.value; });
  el.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.classList.contains('vc-form')) return submit();
    const patch = async (id, body) => {
      const r = await fetch('/api/voices/mine/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || t('vc.errSave'));
      return j;
    };
    try {
      if (f.dataset.ren) {
        const v = $('input', f).value.trim();
        if (!v) { $('input', f).focus(); return; }
        await patch(f.dataset.ren, { name: v });
        editing = null; await load(); window.LumAudio?.reload(); announce(t('vc.renamed', { name: v }));
      } else if (f.dataset.reftext) {
        await patch(f.dataset.reftext, { refText: $('textarea', f).value });
        announce(t('vc.textSaved')); await load();
      }
    } catch (err) { announce(err.message); }
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && editing) { editing = null; render(); } });

  window.addEventListener('whynotfree:lang', () => { live.textContent = ''; render(); window.LumAudio?.attachVoices(); });
  window.LumVoices = { el, reload: load };
  render();
  window.LumAudio?.attachVoices();
  load();
})();

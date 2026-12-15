// "Machine check" + the "Make your first video" card.
// - "Machine check" button in the top bar (green/red dot) opens a box listing each item: OK / Missing (required) / Optional,
//   one sentence of explanation, how to fix it (copyable command, link, or the Anthropic key input).
// - Opens automatically on first visit when a required item is missing (remembers by the set of missing items; once closed it does not reopen for the same set).
// - All required items OK but no video yet → the "Make your first video" card above the video list: one button builds it.
// API: /api/doctor, /api/doctor/key, /api/doctor/key/test (server/doctor.mjs). Server strings go into textContent only.
(() => {
  const I = window.I18N;
  I.extend({}, {
    'dr.btn': 'System check',
    'dr.title': 'System check',
    'dr.refresh': 'Check again',
    'dr.close': 'Close',
    'dr.loading': 'Checking your computer…',
    'dr.loadErr': 'Could not reach WhynotFree. Reload the page or reopen the app.',
    'dr.sumOk': 'Your computer can build videos.',
    'dr.sumMissing': (v) => `${v.n} required item${v.n === 1 ? ' is' : 's are'} not ready. Follow the steps below, then click Check again.`,
    'dr.req': 'Required',
    'dr.opt': 'Optional',
    'dr.st.ok': 'OK', 'dr.st.missing': 'Missing', 'dr.st.warn': 'Check', 'dr.st.off': 'Optional', 'dr.st.bad': 'Invalid',
    'dr.copy': 'Copy', 'dr.copied': 'Copied', 'dr.copyAria': 'Copy command: {cmd}',
    'dr.install': 'Install', 'dr.installing': 'Installing…', 'dr.installBusy': 'Another install is already running.',
    'dr.installOk': 'Installed. Re-checking… (restart the app if the item is still missing)',
    'dr.installFail': 'Install failed ({code}). Read the log and try the command by hand.',
    'dr.open': 'Open download page',
    'dr.runWin': 'Run in PowerShell, then reopen the app:',
    'dr.runNix': 'Run in Terminal, then reopen the app:',
    'dr.src.app': 'set in the app', 'dr.src.env': 'environment variable', 'dr.src.dotenv': '.env file',
    'dr.node.n': 'Node.js', 'dr.node.ok': 'Runs WhynotFree. Needs version {min} or newer.', 'dr.node.missing': 'This version is too old, WhynotFree needs {min} or newer. Install the LTS build and reopen the app.',
    'dr.ffmpeg.n': 'ffmpeg', 'dr.ffmpeg.ok': 'Joins picture, music and voice into an MP4.', 'dr.ffmpeg.missing': 'Without ffmpeg there is no MP4 export. Install it, then close and reopen the app.',
    'dr.chrome.n': 'Google Chrome', 'dr.chrome.ok': 'Opens each scene in a hidden Chrome to capture every frame.', 'dr.chrome.missing': 'Without Chrome no frames can be rendered. Install Chrome or set CHROME_PATH.', 'dr.chrome.warn': 'Using Microsoft Edge instead of Chrome. Usually fine; install Chrome if frames break.',
    'dr.disk.n': 'Free disk space', 'dr.disk.ok': 'Each video needs about 50–300 MB.', 'dr.disk.warn': 'Running low. Long videos may run out of space halfway.', 'dr.disk.missing': 'Under {min} GB: free up space or delete old videos before building.',
    'dr.ai.n': 'AI scene writer', 'dr.ai.ok.api': 'Uses the selected AI provider to write scenes.', 'dr.ai.ok.opencode': 'Uses OpenCode on this computer to write scenes.',
    'dr.ai.none': 'You need one of these: a configured AI provider (section below) or OpenCode installed.',
    'dr.ai.llm_unready': 'The selected AI provider is not fully set up. Fix it under "AI provider" below, or install OpenCode.',
    'dr.ai.llm_rejected': 'The selected AI provider\'s key was rejected. Paste a new key under "AI provider" below.',
    'dr.apikey.n': 'Anthropic API key', 'dr.apikey.off': 'Pay per use, fastest builds. Without a key, Claude Code is used.',
    'dr.apikey.ok': 'Key {hint} is valid ({src}).', 'dr.apikey.bad': 'Key {hint} ({src}) was rejected: wrong, expired or revoked.', 'dr.apikey.warn': 'Could not check key {hint} ({src}): offline or the server is busy.',
    'dr.opencode.n': 'OpenCode', 'dr.opencode.off': 'On-machine agent that uses OpenCode\'s own models and config. Install it, then run opencode to sign in.', 'dr.opencode.ok': 'Installed.',
    'dr.apikey.unsafe': 'Key {hint} is valid but the key file could NOT be locked down: other accounts on this computer may read it. Remove the key from the app and use an environment variable, or fix the permissions of ~/.whynotfree/credentials.json yourself.',
    'dr.key.unsafe': ' Warning: the key file could not be locked down; other accounts on this computer may read it.',
    'dr.key.shape': 'That does not look like a key: paste the whole key starting with sk-ant-, no spaces.',
    'dr.voice.n': 'Voice-over', 'dr.voice.ok': 'Local voices available ({list}).', 'dr.voice.warn': 'Only edge-tts (needs internet). Install VieNeu for offline Vietnamese voices.', 'dr.voice.off': 'No voices yet. Videos still get music and sound effects.',
    'dr.git.n': 'Git', 'dr.git.ok': 'Lets the app update itself.', 'dr.git.off': 'Without Git the app cannot update itself.',
    'dr.ollama.n': 'Ollama', 'dr.ollama.ok': 'Running. Can be picked as an AI provider.', 'dr.ollama.warn': 'Installed but not running.', 'dr.ollama.off': 'Not needed yet.',
    'dr.key.label': 'Paste your Anthropic key', 'dr.key.ph': 'sk-ant-…', 'dr.key.save': 'Save and check', 'dr.key.test': 'Check current key', 'dr.key.remove': 'Remove key from app',
    'dr.key.where': 'Get a key at console.anthropic.com',
    'dr.key.note': 'The key stays on this computer (~/.whynotfree/credentials.json, readable only by your account) and is only sent to Anthropic. A key set here wins over one in an environment variable or .env.',
    'dr.key.checking': 'Checking…', 'dr.key.empty': 'Paste a key into the box first.',
    'dr.key.valid': 'Key {hint} is valid and saved.', 'dr.key.validTest': 'Key {hint} is valid.',
    'dr.key.invalid': 'Key {hint} was rejected (401): wrong or revoked. Check it and paste again.',
    'dr.key.forbidden': 'Key {hint} lacks permission (403). Check the key on console.anthropic.com.',
    'dr.key.rate_limited': 'Key {hint} is fine but rate-limited right now (429). It still works; try again in a few minutes.',
    'dr.key.network': 'Could not reach Anthropic. Key {hint} is saved; check again when online.',
    'dr.key.server': 'Anthropic servers are having trouble. Key {hint} is saved; check again later.',
    'dr.key.unknown': 'Unclear result (code {status}).', 'dr.key.missing': 'No key yet.',
    'dr.key.removed': 'Key removed from the app.', 'dr.key.nowUsing': ' Now using key {hint} from the {src}.',
    'dr.first': 'Make your first video', 'dr.done': 'Done',
    'fv.badge': 'Start here', 'fv.h': 'Make your first video',
    'fv.sub': 'One click: a light template, ready-made text, a {n}-second vertical video. Done in about 3–6 minutes.',
    'fv.tplName': 'Green terminal compound-interest board', 'fv.tpl': 'Template {id} · {name}', 'fv.ratio': 'Vertical 9:16', 'fv.dur': '{n} seconds',
    'fv.contentH': 'Sample text', 'fv.go': 'Build my first video', 'fv.edit': 'Edit the text first', 'fv.sending': 'Sending…',
    'fv.started': 'Building now. The video appears in the list below in about 3–6 minutes.',
    'fv.err': 'Could not start: {msg}', 'fv.hide': 'Hide this card',
  });
  const t = (k, v) => I.t(k, v);

  const IC = {
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
    x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16.5v.5"/></svg>',
    dot: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/></svg>',
    pulse: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l2-5 4 10 2-5h6"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
  };
  const ST_ICON = { ok: IC.check, missing: IC.x, bad: IC.x, warn: IC.warn, off: IC.dot };

  /** h('div.a.b', {attr}, ...con) — child strings become textNodes. */
  function h(tag, attrs = {}, ...kids) {
    const [name, ...cls] = tag.split('.');
    const el = document.createElement(name);
    if (cls.length) el.className = cls.join(' ');
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else if (k === 'icon') el.insertAdjacentHTML('afterbegin', v); // static icons from this file only
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return el;
  }

  let data = null; // /api/doctor result
  let loading = false;
  let keyMsg = null; // { cls, text }
  let fvState = { hidden: false, sending: false, started: false, err: '', forced: false };
  const SEEN = 'whynotfree.doctor.seen';
  const FV_HIDE = 'whynotfree.firstVideo.hidden';
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
  fvState.hidden = store.get(FV_HIDE) === '1';

  // ---------- top-bar button ----------
  const btn = h('button.ghost.dr-open', { type: 'button', id: 'doctorOpen', 'aria-haspopup': 'dialog' },
    h('span.dr-dot', { 'aria-hidden': 'true' }), h('span.dr-btn-t'));
  const top = document.querySelector('.top');
  top.insertBefore(btn, document.getElementById('packsOpen') || top.querySelector('.lang-sw'));
  btn.addEventListener('click', () => open(true));
  function paintBtn() {
    btn.querySelector('.dr-btn-t').textContent = t('dr.btn');
    const dot = btn.querySelector('.dr-dot');
    dot.className = 'dr-dot ' + (!data ? 'wait' : data.requiredOk ? 'ok' : 'bad');
    btn.setAttribute('aria-label', t('dr.btn') + (data ? ' · ' + (data.requiredOk ? t('dr.sumOk') : t('dr.sumMissing', { n: missingRequired().length })) : ''));
  }

  // ---------- dialog ----------
  const dlg = h('dialog.pk-dlg.dr-dlg', { 'aria-labelledby': 'drTitle' });
  document.body.append(dlg);
  dlg.addEventListener('close', () => { if (data && !data.requiredOk) store.set(SEEN, missingSig()); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  const missingRequired = () => (data?.items || []).filter((i) => i.level === 'required' && i.status === 'missing');
  const missingSig = () => missingRequired().map((i) => i.id).sort().join(',');
  const srcName = (s) => (s ? t('dr.src.' + s) : '');

  const plabel = (l) => (l === 'Custom' ? t('llm.p.custom') : l); // provider label from the server; 'Custom' is translated
  function describe(it) {
    const v = { min: it.min, hint: it.hint || '', src: srcName(it.source), list: it.value || '' };
    switch (it.id) {
      case 'ai': return it.status === 'ok' ? (it.value === 'api' && it.provider ? t('dr.ai.ok.llm', { label: plabel(it.provider) }) : t('dr.ai.ok.' + it.value)) : t('dr.ai.' + (it.reason || 'none'));
      case 'llm': {
        if (it.active === 'anthropic') return t('dr.llm.off');
        const lv = { label: plabel(it.label), list: (it.missing || []).map((m) => t('llm.miss.' + m)).join(', ') };
        return !it.ready ? t('dr.llm.missing', lv) : t('dr.llm.' + (it.status === 'bad' ? 'bad' : it.status === 'ok' ? 'ok' : 'warn'), lv);
      }
      case 'opencode': return t('dr.opencode.' + (it.status === 'off' ? 'off' : 'ok'));
      case 'apikey': return it.fileRestricted === false && it.check?.valid === true ? t('dr.apikey.unsafe', v) : t(`dr.apikey.${it.status}`, v);
      default: return t(`dr.${it.id}.${it.status}`, v);
    }
  }
  function valueText(it) {
    if (it.id === 'apikey') return it.present ? it.hint : '';
    if (it.id === 'llm') return plabel(it.value) || '';
    if (it.id === 'ai') return it.value === 'api' ? (plabel(it.provider) || 'API') : it.value === 'opencode' ? 'OpenCode' : '';
    return it.value || '';
  }

  // One install at a time across the panel; the log of the running install comes from /api/prereqs.
  let installing = false;
  async function runInstall(id, btn, log, msg) {
    if (installing) return;
    installing = true;
    btn.disabled = true;
    btn.textContent = t('dr.installing');
    msg.className = 'dr-install-msg';
    msg.textContent = '';
    try {
      const r = await fetch('/api/prereqs/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
      if (r.status === 409) {
        const j = await r.json().catch(() => ({}));
        msg.className = 'dr-install-msg bad';
        msg.textContent = t('dr.installBusy') + (j.error ? ` (${j.error})` : '');
        return;
      }
      log.hidden = false;
      let st = null;
      do {
        await new Promise((res) => setTimeout(res, 1500));
        st = await fetch('/api/prereqs').then((x) => x.json()).then((j) => j.install).catch(() => null);
        if (st?.log?.length) { log.textContent = st.log.slice(-14).join('\n'); log.scrollTop = log.scrollHeight; }
        if (st?.running) msg.textContent = `${t('dr.installing')} ${st.elapsedS || 0}s`;
      } while (st && st.running);
      if (st?.ok) {
        msg.className = 'dr-install-msg ok';
        msg.textContent = t('dr.installOk');
        await load({ refresh: true, quiet: true });
      } else {
        msg.className = 'dr-install-msg bad';
        msg.textContent = t('dr.installFail', { code: st?.code ?? '?' });
      }
    } catch {
      msg.className = 'dr-install-msg bad';
      msg.textContent = t('dr.loadErr');
    } finally {
      installing = false;
      btn.disabled = false;
      btn.textContent = t('dr.install');
    }
  }

  function cmdBox(cmd, installId) {
    const b = h('button.dr-copy', { type: 'button', 'aria-label': t('dr.copyAria', { cmd }) }, t('dr.copy'));
    b.addEventListener('click', async () => {
      let ok = false;
      try { await navigator.clipboard.writeText(cmd); ok = true; } catch { /* blocked by the browser */ }
      if (!ok) { const r = document.createRange(); r.selectNodeContents(code); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      b.textContent = ok ? t('dr.copied') : t('dr.copy');
      b.classList.toggle('done', ok);
      setTimeout(() => { b.textContent = t('dr.copy'); b.classList.remove('done'); }, 1600);
    });
    const code = h('code', {}, cmd);
    const box = h('div.dr-cmd', {}, h('p.dr-cmd-h', {}, data?.platform === 'win32' ? t('dr.runWin') : t('dr.runNix')), h('div.dr-cmd-row', {}, code, b));
    if (installId) {
      const btn = h('button.dr-pri.dr-install', { type: 'button' }, t('dr.install'));
      const msg = h('p.dr-install-msg', { role: 'status', 'aria-live': 'polite' });
      const log = h('pre.dr-install-log', { hidden: true });
      btn.addEventListener('click', () => runInstall(installId, btn, log, msg));
      box.append(h('div.dr-install-row', {}, btn), msg, log);
    }
    return box;
  }

  function keyForm() {
    const k = data.key || {};
    const input = h('input.dr-key-in', { id: 'drKey', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('dr.key.ph'), 'aria-describedby': 'drKeyNote drKeyMsg' });
    const save = h('button.dr-pri', { type: 'button' }, t('dr.key.save'));
    const msg = h('p.dr-key-msg', { id: 'drKeyMsg', role: 'status', 'aria-live': 'polite' });
    if (keyMsg) { msg.textContent = keyMsg.text; msg.className = 'dr-key-msg ' + keyMsg.cls; }
    const busy = (on, b) => { [save, ...acts.querySelectorAll('button')].forEach((x) => { x.disabled = on; }); if (on) { msg.className = 'dr-key-msg'; msg.textContent = t('dr.key.checking'); } b?.classList.toggle('busy', on); };
    const report = (r, savedNow) => {
      const c = r.check || {};
      const hint = r.key?.hint || '';
      const okCode = c.valid === true && c.code === 'ok';
      const text = okCode ? t(savedNow ? 'dr.key.valid' : 'dr.key.validTest', { hint }) : t('dr.key.' + (c.code || 'unknown'), { hint, status: c.status ?? '?' });
      keyMsg = { cls: c.valid === true ? 'ok' : c.valid === false ? 'bad' : 'warn', text };
    };
    save.addEventListener('click', async () => {
      const key = input.value.trim();
      if (!key) { keyMsg = { cls: 'bad', text: t('dr.key.empty') }; msg.textContent = keyMsg.text; msg.className = 'dr-key-msg bad'; input.focus(); return; }
      busy(true, save);
      try {
        const r = await fetch('/api/doctor/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
        const j = await r.json();
        if (!r.ok) keyMsg = { cls: 'bad', text: j.code === 'shape' ? t('dr.key.shape') : I.srv(j.error) || t('dr.key.unknown', { status: r.status }) };
        else {
          input.value = ''; report(j, true);
          if (j.restricted === false) keyMsg = { cls: 'warn', text: keyMsg.text + t('dr.key.unsafe') };
          window.dispatchEvent(new Event('whynotfree:config'));
        }
      } catch { keyMsg = { cls: 'bad', text: t('dr.loadErr') }; }
      await load({ quiet: true });
      document.getElementById('drKey')?.focus();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save.click(); });
    const acts = h('div.dr-key-act');
    if (k.present) {
      const test = h('button.mini', { type: 'button' }, t('dr.key.test'));
      test.addEventListener('click', async () => {
        busy(true, test);
        try { const r = await fetch('/api/doctor/key/test', { method: 'POST' }); const j = await r.json(); if (r.ok) report(j, false); else keyMsg = { cls: 'bad', text: I.srv(j.error) }; } catch { keyMsg = { cls: 'bad', text: t('dr.loadErr') }; }
        await load({ quiet: true });
      });
      acts.append(test);
    }
    if (k.source === 'app') {
      const rm = h('button.mini', { type: 'button' }, t('dr.key.remove'));
      rm.addEventListener('click', async () => {
        busy(true, rm);
        try {
          const r = await fetch('/api/doctor/key', { method: 'DELETE' }); const j = await r.json();
          keyMsg = r.ok ? { cls: 'ok', text: t('dr.key.removed') + (j.key?.present ? t('dr.key.nowUsing', { hint: j.key.hint, src: srcName(j.key.source) }) : '') } : { cls: 'bad', text: I.srv(j.error) };
          window.dispatchEvent(new Event('whynotfree:config'));
        } catch { keyMsg = { cls: 'bad', text: t('dr.loadErr') }; }
        await load({ quiet: true });
      });
      acts.append(rm);
    }
    return h('div.dr-key', {},
      h('label.dr-key-l', { for: 'drKey' }, t('dr.key.label')),
      h('div.dr-key-row', {}, input, save),
      msg, acts,
      h('p.dr-key-note', { id: 'drKeyNote' }, t('dr.key.note'), ' ', h('a', { href: 'https://console.anthropic.com/settings/keys', target: '_blank', rel: 'noopener noreferrer' }, t('dr.key.where'))));
  }

  // ---------- AI providers via API (generator/llm.mjs; text in i18n.js 'llm.*') ----------
  // llmDrafts keeps what is being typed for EACH provider across re-renders / provider switches (for the page session).
  // An unsaved key lives in that provider's own draft and is only sent with that provider's requests; once saved, the draft (with the key) is deleted.
  const llmDrafts = {};
  let llmCur = null;
  let llmMsg = null; // { cls, text }
  const llmProv = (id) => (data?.llm?.providers || []).find((p) => p.id === id);
  function llmDraftFor(id) {
    const p = llmProv(id) || {};
    return {
      provider: id, kind: p.kind || 'openai-compatible', baseURL: p.baseURL || p.presetBaseURL || '',
      gen: p.models?.gen || '', review: p.models?.review || '', rewrite: p.models?.rewrite || '',
      vision: p.vision !== false, pin: p.price ? String(p.price.in) : '', pout: p.price ? String(p.price.out) : '',
      maxTok: p.maxTokens ? String(p.maxTokens) : '', key: '',
    };
  }
  /** Error line: Vietnamese uses the server message (full detail), English uses the per-code string table + the server message. */
  function llmErrText(r) {
    const k = 'llm.err.' + (r.code || 'unknown');
    if (I.lang === 'vi' && (r.message || r.error)) return r.message || r.error;
    const s = t(k, { model: r.model || '?', status: r.status ?? '?' });
    if (s === k) return I.srv(r.message || r.error || '') || t('llm.err.unknown', { status: r.status ?? '?' });
    return s + (r.detail ? t('llm.detail', { d: r.detail }) : '');
  }
  function llmForm() {
    const L = data.llm;
    if (!L) return null;
    if (!llmCur || !llmProv(llmCur)) llmCur = L.active;
    const d = (llmDrafts[llmCur] ||= llmDraftFor(llmCur));
    const p = llmProv(d.provider) || {};
    const wrap = h('div.llm');
    const redraw = (focusId) => { const n = llmForm(); wrap.replaceWith(n); if (focusId) document.getElementById(focusId)?.focus(); };
    const msg = h('p.dr-key-msg', { id: 'llmMsg', role: 'status', 'aria-live': 'polite' });
    if (llmMsg) { msg.textContent = llmMsg.text; msg.className = 'dr-key-msg ' + llmMsg.cls; }
    const help = (id, text) => (text ? h('p.llm-help', { id }, text) : null);
    const field = (id, label, input, helpText, cls = '') => h('div.llm-f' + cls, {}, h('label', { for: id }, label), input, help(id + 'H', helpText));
    const inp = (id, key, attrs = {}) => {
      const el = h('input.dr-key-in', { id, autocomplete: 'off', spellcheck: 'false', ...attrs });
      el.value = d[key] ?? '';
      el.addEventListener('input', () => { d[key] = el.value; });
      return el;
    };
    const setBusy = (on, b, text) => {
      wrap.querySelectorAll('button, select, input').forEach((x) => { x.disabled = on; });
      b?.classList.toggle('busy', on);
      if (on) { msg.className = 'dr-key-msg'; msg.textContent = text; }
    };
    const call = async (method, url, body) => {
      const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return { r, j: await r.json().catch(() => ({})) };
    };

    // choose a provider
    const sel = h('select.llm-sel', { id: 'llmProv' }, (L.providers || []).map((x) => h('option', { value: x.id, selected: x.id === d.provider }, t('llm.p.' + x.id) + (x.id === L.active ? ' · ' + t('llm.inUse') : ''))));
    sel.addEventListener('change', () => { llmCur = sel.value; llmMsg = null; redraw('llmProv'); });
    wrap.append(field('llmProv', t('llm.provider'), sel));
    if (L.credCorrupt) wrap.append(h('p.dr-key-msg.warn', { role: 'alert' }, t('llm.credCorrupt', { file: L.credCorrupt.file })));

    const acts = h('div.dr-key-act');
    const grid = h('div.llm-grid');
    if (d.provider === 'custom') {
      const kind = h('select.llm-sel', { id: 'llmKind' }, ['openai-compatible', 'anthropic-compatible'].map((k) => h('option', { value: k, selected: k === d.kind }, t('llm.kind.' + k))));
      kind.addEventListener('change', () => { d.kind = kind.value; });
      grid.append(field('llmKind', t('llm.kind'), kind, t('llm.kindHelp'), '.wide'));
    }
    grid.append(field('llmBase', t('llm.base'), inp('llmBase', 'baseURL', { type: 'url', inputmode: 'url', placeholder: p.presetBaseURL || 'https://…/v1', 'aria-describedby': 'llmBaseH' }), t('llm.baseHelp'), '.wide'));
    const keyHelp = p.appKey ? t('llm.keySaved', { hint: p.hint }) : p.keySource === 'env' ? t('llm.keyEnv', { hint: p.hint }) : p.keyOtherHost ? t('llm.keyOther') : p.local ? t('llm.keyLocal') : null;
    const keyIn = inp('llmKey', 'key', { type: 'password', placeholder: p.hasKey ? (p.hint || '') : t('llm.keyPh'), ...(keyHelp ? { 'aria-describedby': 'llmKeyH' } : {}) });
    grid.append(field('llmKey', t('llm.key'), keyIn, keyHelp, '.wide'));
    const mph = p.modelHint ? t('llm.mPh', { hint: p.modelHint }) : t('llm.mPhNone');
    grid.append(
      field('llmGen', t('llm.mGen'), inp('llmGen', 'gen', { placeholder: mph, required: true })),
      field('llmReview', t('llm.mReview'), inp('llmReview', 'review', { placeholder: d.gen || '', 'aria-describedby': 'llmSameH' })),
      field('llmRewrite', t('llm.mRewrite'), inp('llmRewrite', 'rewrite', { placeholder: d.gen || '', 'aria-describedby': 'llmSameH' })),
      h('p.llm-help.wide', { id: 'llmSameH' }, t('llm.mSame')));
    const vis = h('input', { id: 'llmVision', type: 'checkbox' });
    vis.checked = !!d.vision;
    vis.addEventListener('change', () => { d.vision = vis.checked; });
    grid.append(h('label.llm-check.wide', { for: 'llmVision' }, vis, h('span', {}, t('llm.vision'))));
    wrap.append(grid);

    const adv = h('details.llm-adv', { open: !!(d.pin || d.pout || d.maxTok) },
      h('summary', {}, t('llm.adv')),
      h('div.llm-grid', {},
        field('llmPin', t('llm.priceIn'), inp('llmPin', 'pin', { inputmode: 'decimal', placeholder: '0.00' })),
        field('llmPout', t('llm.priceOut'), inp('llmPout', 'pout', { inputmode: 'decimal', placeholder: '0.00' })),
        field('llmMax', t('llm.maxTok'), inp('llmMax', 'maxTok', { inputmode: 'numeric', placeholder: p.defaultMaxTokens ? t('llm.maxTokPh', { n: p.defaultMaxTokens }) : t('llm.maxTokPh0') })),
        h('p.llm-help.wide', {}, t('llm.priceNote'))));
    wrap.append(adv);

    const save = h('button.dr-pri', { type: 'button' }, t('llm.save'));
    save.addEventListener('click', async () => {
      setBusy(true, save, t('llm.saving'));
      const key = d.key.trim();
      try {
        const { r, j } = await call('POST', '/api/doctor/llm', {
          provider: d.provider, kind: d.kind, baseURL: d.baseURL.trim(),
          models: { gen: d.gen.trim(), review: d.review.trim(), rewrite: d.rewrite.trim() },
          price: { in: d.pin.trim(), out: d.pout.trim() }, vision: !!d.vision, maxTokens: d.maxTok.trim(),
          ...(key ? { key } : {}),
        });
        if (!r.ok) llmMsg = { cls: 'bad', text: llmErrText(j) };
        else {
          const np = (j.llm?.providers || []).find((x) => x.id === d.provider) || {};
          llmMsg = { cls: j.restricted === false || j.keyCleared ? 'warn' : 'ok',
            text: t('llm.saved', { label: plabel(np.label) || t('llm.p.' + d.provider) }) + (j.keySaved ? t('llm.savedKey', { hint: np.hint || '' }) : '') + (j.keyCleared ? t('llm.keyCleared') : '') + (j.restricted === false && j.keySaved ? t('llm.unsafe') : '') };
          delete llmDrafts[d.provider]; // drop the draft (with the key) from page memory
          window.dispatchEvent(new Event('whynotfree:config'));
          // immediately test the saved config (one very short request) so this item reports OK / error right away; the server spaces clicks 0.8 s apart
          if (np.missing?.length === 0) {
            msg.textContent = llmMsg.text + ' ' + t('llm.testing');
            await new Promise((ok) => setTimeout(ok, 900));
            const tr = await call('POST', '/api/doctor/llm/test', { provider: d.provider }).catch(() => null);
            const res = tr?.j?.result;
            if (res) llmMsg = { cls: res.ok ? llmMsg.cls : 'bad', text: llmMsg.text + ' ' + (res.ok ? t('llm.testOk', { model: res.model, ms: res.ms }) : llmErrText(res)) };
          }
        }
      } catch { llmMsg = { cls: 'bad', text: t('dr.loadErr') }; }
      await load({ quiet: true });
      document.getElementById('llmProv')?.focus();
    });
    const test = h('button.mini', { type: 'button' }, t('llm.test'));
    test.addEventListener('click', async () => {
      setBusy(true, test, t('llm.testing'));
      const key = d.key.trim();
      try {
        const { r, j } = await call('POST', '/api/doctor/llm/test', { provider: d.provider, kind: d.kind, baseURL: d.baseURL.trim(), model: d.gen.trim(), models: { review: d.review.trim(), rewrite: d.rewrite.trim() }, ...(key ? { key } : {}) });
        const res = j.result || {};
        llmMsg = !r.ok ? { cls: 'bad', text: llmErrText(j) } : res.ok ? { cls: 'ok', text: t('llm.testOk', { model: res.model, ms: res.ms }) } : { cls: 'bad', text: llmErrText(res) };
      } catch { llmMsg = { cls: 'bad', text: t('dr.loadErr') }; }
      await load({ quiet: true });
      document.getElementById('llmMsg')?.scrollIntoView({ block: 'nearest' });
    });
    acts.append(save, test);
    if (p.appKey) {
      const rm = h('button.mini', { type: 'button' }, t('llm.rmKey'));
      rm.addEventListener('click', async () => {
        setBusy(true, rm, t('llm.saving'));
        try {
          const { r, j } = await call('DELETE', '/api/doctor/llm/key', { provider: d.provider });
          llmMsg = !r.ok ? { cls: 'bad', text: llmErrText(j) } : { cls: 'ok', text: j.removed ? t('llm.removed', { label: plabel(p.label) || t('llm.p.' + d.provider) }) : t('llm.removedNone') };
          window.dispatchEvent(new Event('whynotfree:config'));
        } catch { llmMsg = { cls: 'bad', text: t('dr.loadErr') }; }
        await load({ quiet: true });
      });
      acts.append(rm);
    }
    wrap.append(acts, msg,
      h('p.dr-key-note', {}, t('llm.note'), ' ', p.docs ? h('a', { href: p.docs, target: '_blank', rel: 'noopener noreferrer' }, t('llm.docs')) : null));
    return wrap;
  }

  function row(it) {
    const label = it.level === 'required' && it.status === 'missing' ? t('dr.st.missing') : t('dr.st.' + it.status);
    const li = h('li.dr-row.st-' + it.status, { 'data-id': it.id },
      h('span.dr-ic', { icon: ST_ICON[it.status] || IC.dot, 'aria-hidden': 'true' }),
      h('div.dr-main', {},
        h('div.dr-top', {}, h('b.dr-n', {}, t(`dr.${it.id}.n`)), valueText(it) ? h('span.dr-v', { title: valueText(it) }, valueText(it)) : null, h('span.dr-badge', {}, label)),
        h('p.dr-d', {}, describe(it))));
    const main = li.querySelector('.dr-main');
    const fix = it.fix;
    if (it.id === 'apikey') main.append(keyForm());
    else if (it.id === 'llm') main.append(llmForm());
    else if (fix && it.status !== 'ok') {
      if (fix.cmd && fix.action !== 'key') main.append(cmdBox(fix.cmd, fix.install));
      else if (fix.cmd && it.id === 'ai') main.append(cmdBox(fix.cmd, fix.install));
      if (fix.url && !fix.cmd) main.append(h('a.dr-link', { href: fix.url, target: '_blank', rel: 'noopener noreferrer' }, t('dr.open')));
    }
    return li;
  }

  function render() {
    const firstFocus = document.activeElement?.id;
    dlg.replaceChildren();
    const refresh = h('button.mini.dr-refresh', { type: 'button', icon: IC.refresh, disabled: loading }, t('dr.refresh'));
    refresh.addEventListener('click', () => load({ refresh: true }));
    const close = h('button.x', { type: 'button', 'aria-label': t('dr.close') }, '×');
    close.addEventListener('click', () => dlg.close());
    dlg.append(h('div.pk-head', {}, h('h2.pk-h', { id: 'drTitle' }, t('dr.title')), h('div.dr-head-act', {}, refresh, close)));
    const body = h('div.pk-body.dr-body');
    if (!data) body.append(h('p.pk-load', {}, loading ? t('dr.loading') : t('dr.loadErr')));
    else {
      const miss = missingRequired().length;
      body.append(h('p.dr-sum.' + (data.requiredOk ? 'ok' : 'bad'), { role: 'status', icon: data.requiredOk ? IC.check : IC.x }, data.requiredOk ? t('dr.sumOk') : t('dr.sumMissing', { n: miss })));
      const req = data.items.filter((i) => i.level === 'required');
      const opt = data.items.filter((i) => i.level !== 'required');
      body.append(h('h3.dr-h', {}, t('dr.req')), h('ul.dr-list', {}, req.map(row)));
      body.append(h('h3.dr-h', {}, t('dr.opt')), h('ul.dr-list', {}, opt.map(row)));
    }
    dlg.append(body);
    const foot = h('div.dr-foot');
    if (data?.requiredOk) {
      const first = h('button.dr-pri', { type: 'button', icon: IC.play }, t('dr.first'));
      first.addEventListener('click', () => { dlg.close(); fvState = { ...fvState, hidden: false, forced: true, started: false, err: '' }; store.set(FV_HIDE, '0'); renderCard(); document.getElementById('firstVideo')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.querySelector('#firstVideo .fv-go')?.focus({ preventScroll: true }); });
      foot.append(first);
    }
    const done = h('button.mini', { type: 'button' }, t('dr.done'));
    done.addEventListener('click', () => dlg.close());
    foot.append(done);
    dlg.append(foot);
    if (firstFocus && document.getElementById(firstFocus)) document.getElementById(firstFocus).focus();
  }

  async function load({ refresh = false, quiet = false } = {}) {
    loading = true;
    if (!quiet) { render(); paintBtn(); }
    try {
      const r = await fetch('/api/doctor' + (refresh ? '?refresh=1' : ''));
      if (!r.ok) throw new Error(String(r.status));
      data = await r.json();
    } catch { if (!quiet) data = null; }
    loading = false;
    if (dlg.open) render();
    paintBtn();
    renderCard();
    return data;
  }

  function open(user) {
    if (!dlg.open) dlg.showModal();
    render();
    if (user) load();
  }

  // ---------- "Make your first video" card ----------
  const slot = document.getElementById('firstVideo');
  function fvContent() { return data?.firstVideo?.content?.[I.lang] || data?.firstVideo?.content?.vi || ''; }
  function renderCard() {
    if (!slot) return;
    const fv = data?.firstVideo;
    const show = !!fv && data.requiredOk && !fvState.hidden && (fvState.forced || fvState.started || (data.videosCount ?? data.jobsCount) === 0);
    slot.hidden = !show;
    if (!show) { slot.replaceChildren(); return; }
    const hide = h('button.x.fv-x', { type: 'button', 'aria-label': t('fv.hide') }, '×');
    hide.addEventListener('click', () => { fvState.hidden = true; store.set(FV_HIDE, '1'); renderCard(); });
    const go = h('button.go.fv-go', { type: 'button', icon: IC.play, disabled: fvState.sending || fvState.started }, h('span', {}, fvState.sending ? t('fv.sending') : t('fv.go')));
    go.addEventListener('click', startFirst);
    const edit = h('button.mini.fv-edit', { type: 'button' }, t('fv.edit'));
    edit.addEventListener('click', () => window.dispatchEvent(new CustomEvent('whynotfree:prefill', { detail: { templateId: fv.templateId, content: fvContent(), durationS: fv.durationS, ratio: fv.aspect } })));
    const thumb = h('img', { src: `/thumbs/${fv.templateId}.webp`, alt: '', width: '90', height: '160', loading: 'lazy' });
    thumb.addEventListener('error', () => { if (!thumb.dataset.f) { thumb.dataset.f = '1'; thumb.src = `/poster/${fv.templateId}.svg`; } }, { once: false });
    const card = h('article.fv', { 'aria-labelledby': 'fvH' },
      h('div.fv-thumb', {}, thumb, h('span.fv-ratio', {}, '9:16')),
      h('div.fv-body', {},
        h('span.fv-badge', {}, t('fv.badge')),
        h('h3.fv-h', { id: 'fvH' }, t('fv.h')),
        h('p.fv-sub', {}, t('fv.sub', { n: fv.durationS })),
        h('ul.fv-meta', {}, h('li', {}, t('fv.tpl', { id: fv.templateId, name: t('fv.tplName') })), h('li', {}, t('fv.ratio')), h('li', {}, t('fv.dur', { n: fv.durationS }))),
        h('figure.fv-q', {}, h('figcaption', {}, t('fv.contentH')), h('blockquote', {}, fvContent())),
        fvState.started ? h('p.fv-ok', { role: 'status', icon: IC.check }, t('fv.started')) : null,
        fvState.err ? h('p.fv-err', { role: 'alert' }, t('fv.err', { msg: fvState.err })) : null,
        h('div.fv-act', {}, go, fvState.started ? null : edit)),
      hide);
    slot.replaceChildren(card);
  }
  async function startFirst() {
    const fv = data?.firstVideo;
    if (!fv || fvState.sending) return;
    fvState = { ...fvState, sending: true, err: '' };
    renderCard();
    try {
      const r = await fetch('/api/jobs', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: fv.templateId, content: fvContent(), durationS: fv.durationS, aspect: fv.aspect, mode: 'auto', model: 'auto', source: 'first-video', audio: { music: 'auto', voice: 'auto', sfx: true } }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(I.srv(j.error) || String(r.status));
      fvState = { ...fvState, sending: false, started: true };
      window.dispatchEvent(new Event('whynotfree:jobs-reload'));
    } catch (e) {
      fvState = { ...fvState, sending: false, err: e.message };
    }
    renderCard();
    slot.querySelector('.fv-ok, .fv-err')?.focus?.();
  }

  window.addEventListener('whynotfree:lang', () => { paintBtn(); if (dlg.open) render(); renderCard(); });

  // ---------- first run ----------
  paintBtn();
  load({ quiet: true }).then((d) => {
    if (d && !d.requiredOk && store.get(SEEN) !== missingSig()) open(false);
  });
})();

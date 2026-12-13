// Script Studio (/script): ý tưởng + playbook → POST /api/story → kịch bản sửa được → gửi sang trang dựng video.
// Không framework. Chữ người dùng nhập luôn vào DOM qua value/textContent (không innerHTML) để tránh chèn thẻ.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = (window.I18N?.srv) || ((s) => s); // dịch câu lỗi server sang tiếng Anh
  const PENDING_KEY = 'lumreels.pendingStory';
  const DRAFT_KEY = 'lumreels.scriptDraft';
  const MAX_CHARS = 4000;

  const state = {
    durationS: 30,
    platform: 'tiktok',
    hook: 'auto',
    structure: 'auto',
    ctaType: 'auto',
    engine: 'auto',
    presets: null,
    busy: false,
    lastAt: 0,
    result: null, // {story, content, engine, usage}
  };

  // ---------- presets (server = nguồn chuẩn; hỏng thì dùng bản tối thiểu) ----------
  const FALLBACK = {
    platforms: [{ id: 'tiktok', label: 'TikTok' }, { id: 'reels', label: 'Instagram Reels' }, { id: 'shorts', label: 'YouTube Shorts' }, { id: 'linkedin', label: 'LinkedIn video' }],
    hooks: [{ id: 'auto', label: 'Best fit (auto)' }, { id: 'stat', label: 'Shocking number' }, { id: 'question', label: 'Sharp question' }, { id: 'loop', label: 'Open loop' }, { id: 'contrarian', label: 'Contrarian take' }, { id: 'mistake', label: 'Costly mistake' }, { id: 'before_after', label: 'Before → after' }],
    structures: [{ id: 'auto', label: 'Auto' }, { id: 'pas', label: 'PAS' }, { id: 'aida', label: 'AIDA' }, { id: 'listicle', label: 'Numbered list' }, { id: 'story', label: 'Micro-story' }],
    ctas: [{ id: 'auto', label: 'Auto' }, { id: 'follow', label: 'Follow' }, { id: 'comment', label: 'Comment a keyword' }, { id: 'save', label: 'Save' }, { id: 'share', label: 'Share' }, { id: 'link', label: 'Link / profile' }, { id: 'none', label: 'No CTA' }],
  };

  // Chip hiện tên ngắn ("PAS"), phần giải thích nằm ở title/aria: form gọn mà vẫn tra được.
  const shortLabel = (x) => { const i = x.label.indexOf(' ('); return i > 0 ? x.label.slice(0, i) : x.label; };

  function chipGroup(box, items, key) {
    box.innerHTML = items.map((x) => {
      const on = x.id === state[key];
      const full = esc(x.label);
      return `<button type="button" class="ss-chip${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-id="${esc(x.id)}" title="${full}" aria-label="${full}">${esc(shortLabel(x))}</button>`;
    }).join('');
  }

  function renderPresets() {
    const p = state.presets || FALLBACK;
    chipGroup($('#ssPlatform'), p.platforms, 'platform');
    chipGroup($('#ssHook'), p.hooks, 'hook');
    chipGroup($('#ssStructure'), p.structures, 'structure');
    chipGroup($('#ssCta'), p.ctas, 'ctaType');
  }

  async function loadPresets() {
    try {
      const r = await fetch('/api/story/presets');
      if (r.ok) state.presets = await r.json();
    } catch { /* dùng bản tối thiểu */ }
    renderPresets();
  }

  // ---------- chọn chip ----------
  for (const [sel, key] of [['#ssPlatform', 'platform'], ['#ssHook', 'hook'], ['#ssStructure', 'structure'], ['#ssCta', 'ctaType'], ['#ssDur', 'durationS']]) {
    $(sel).addEventListener('click', (e) => {
      const b = e.target.closest('.ss-chip');
      if (!b) return;
      const v = key === 'durationS' ? Number(b.dataset.dur) : b.dataset.id;
      state[key] = v;
      [...$(sel).children].forEach((c) => {
        const on = c === b;
        c.classList.toggle('on', on);
        c.setAttribute('aria-checked', String(on));
      });
    });
  }

  // ---------- đếm ký tự ----------
  const idea = $('#ssIdea');
  const countChars = () => { $('#ssChars').textContent = idea.value.length; };
  idea.addEventListener('input', countChars);
  countChars();

  function note(msg, cls = '') {
    const n = $('#ssNote');
    n.className = 'ss-note' + (cls ? ' ' + cls : '');
    n.textContent = msg || '';
  }

  // ---------- kịch bản → nội dung dán vào ô Nội dung (giống generator/story.mjs storyToContent) ----------
  function storyToContent(story) {
    const lines = [];
    if (story.title) lines.push(`Topic: ${story.title}`);
    for (const s of story.scenes) {
      lines.push(`Scene ${s.index} (${s.from}–${s.to}s, ${s.beat}):`);
      if (s.onScreen.length) lines.push(`  On screen: ${s.onScreen.join(' / ')}`);
      if (s.narration) lines.push(`  Narration: ${s.narration}`);
    }
    const body = lines.join('\n');
    const ctaLine = story.cta ? `CTA: ${story.cta}` : '';
    const room = MAX_CHARS - (ctaLine ? ctaLine.length + 1 : 0);
    return [body.length > room ? body.slice(0, room) : body, ctaLine].filter(Boolean).join('\n');
  }

  const fmtDur = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
  const engLabel = (r) => (r.engine === 'api' ? (r.usage?.provider || 'API') : 'OpenCode');

  // ---------- vẽ kết quả ----------
  function sceneHtml(s) {
    return `<article class="ss-scene" data-scene="${s.index}">
      <div class="ss-scene-head">
        <span class="ss-beat" data-beat="${esc(s.beat)}">${esc(s.beat)}</span>
        <span class="ss-time">Scene ${s.index} · ${s.from}–${s.to}s</span>
        ${s.shot ? `<span class="ss-shot">${esc(s.shot)}</span>` : ''}
      </div>
      <label><span class="ss-label">On-screen text</span>
        <textarea data-f="onScreen" rows="2" maxlength="200">${esc(s.onScreen.join(' / '))}</textarea></label>
      <label><span class="ss-label">Narration</span>
        <textarea data-f="narration" rows="2" maxlength="400">${esc(s.narration)}</textarea></label>
      <div class="ss-scene-grid">
        <label><span class="ss-label">Visual</span>
          <input data-f="visual" type="text" maxlength="300" value="${esc(s.visual)}" /></label>
        <label><span class="ss-label">Shot</span>
          <input data-f="shot" type="text" maxlength="120" value="${esc(s.shot)}" /></label>
      </div>
    </article>`;
  }

  function render() {
    const r = state.result;
    const out = $('#ssResult');
    if (!r) { out.hidden = true; $('#ssEmpty').hidden = false; return; }
    const st = r.story;
    $('#ssEmpty').hidden = true;
    out.hidden = false;
    out.innerHTML = `
      <div class="ss-head"><h2>${esc(st.title)}</h2></div>
      <div class="ss-meta">
        <span class="ss-tag">${st.scenes.length} scenes</span>
        <span class="ss-tag">${fmtDur(st.totalDurationS)}</span>
        <span class="ss-tag">${esc((st.language || 'en').toUpperCase())}</span>
        <span class="ss-tag ok">${esc(engLabel(r))}</span>
      </div>
      ${st.logline ? `<p class="ss-logline">${esc(st.logline)}</p>` : ''}
      ${st.warnings?.length ? `<div class="ss-warn"><strong>Check before building</strong><ul>${st.warnings.map((w) => `<li>${esc(T(w))}</li>`).join('')}</ul></div>` : ''}
      ${r.fallbackFrom ? `<div class="ss-warn">Used OpenCode because ${esc(T(r.fallbackFrom))}.</div>` : ''}
      ${st.scenes.map(sceneHtml).join('')}
      <div class="ss-out-actions">
        <button type="button" class="ss-primary" id="ssSend">Send to video builder →</button>
        <button type="button" class="ghost" id="ssCopy">Copy text</button>
        <button type="button" class="ghost" id="ssJson">Download JSON</button>
        <button type="button" class="ghost" id="ssAgain">Write another take</button>
      </div>
      <div id="ssToast"></div>`;

    // sửa cảnh → cập nhật story + content
    out.querySelectorAll('.ss-scene').forEach((card) => {
      card.querySelectorAll('[data-f]').forEach((el) => {
        el.addEventListener('input', () => {
          const sc = st.scenes.find((x) => x.index === Number(card.dataset.scene));
          if (!sc) return;
          if (el.dataset.f === 'onScreen') sc.onScreen = el.value.split(/\s*\/\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 3);
          else sc[el.dataset.f] = el.value.trim();
          r.content = storyToContent(st);
          saveDraft();
        });
      });
    });
    $('#ssSend').addEventListener('click', send);
    $('#ssCopy').addEventListener('click', copyText);
    $('#ssJson').addEventListener('click', downloadJson);
    $('#ssAgain').addEventListener('click', generate);
  }

  function toast(msg) {
    const box = $('#ssToast');
    if (box) box.innerHTML = `<div class="ss-toast">${esc(msg)}</div>`;
  }

  // ---------- lưu nháp để quay lại không mất ----------
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(state.result)); } catch { /* đầy bộ nhớ: bỏ qua */ }
  }
  function loadDraft() {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d?.story?.scenes?.length) { state.result = d; render(); }
    } catch { /* nháp hỏng: bỏ qua */ }
  }

  // ---------- gọi AI ----------
  async function generate() {
    if (state.busy) return;
    const text = idea.value.trim();
    if (text.length < 10) { note('Write at least 10 characters about the idea.', 'err'); idea.focus(); return; }
    if (Date.now() - state.lastAt < 3000) { note('Give it 3 seconds between runs.', 'err'); return; }

    state.busy = true;
    const btn = $('#ssGo');
    btn.disabled = true; btn.classList.add('busy');
    btn.querySelector('span').textContent = 'Writing…';
    note('Writing a ' + fmtDur(state.durationS) + ' script…');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 130_000);
    try {
      const r = await fetch('/api/story', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctl.signal,
        body: JSON.stringify({
          idea: text,
          durationS: state.durationS,
          lang: 'en',
          engine: state.engine,
          platform: state.platform,
          hook: state.hook,
          structure: state.structure,
          ctaType: state.ctaType,
          audience: $('#ssAudience').value.trim(),
          tone: $('#ssTone').value.trim(),
          brand: $('#ssBrand').value.trim(),
          series: $('#ssSeries').value.trim(),
          cta: $('#ssCtaText').value.trim(),
          keywords: $('#ssKeywords').value.trim(),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
      state.result = j;
      state.lastAt = Date.now();
      saveDraft();
      render();
      note('Done — ' + j.story.scenes.length + ' scenes, ' + fmtDur(j.story.totalDurationS) + '.', 'ok');
      $('#ssResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      note(e.name === 'AbortError' ? 'Timed out after 130s. Try a shorter video or retry.' : T(e.message), 'err');
    } finally {
      clearTimeout(timer);
      state.busy = false;
      btn.disabled = false; btn.classList.remove('busy');
      btn.querySelector('span').textContent = 'Write script';
    }
  }

  // ---------- đưa sang trang dựng video ----------
  function send() {
    const r = state.result;
    if (!r) return;
    const content = storyToContent(r.story);
    const payload = { story: r.story, content, at: Date.now() };
    try { localStorage.setItem(PENDING_KEY, JSON.stringify(payload)); } catch { /* bỏ qua */ }
    location.href = '/?from=script';
  }

  async function copyText() {
    if (!state.result) return;
    const content = storyToContent(state.result.story);
    try {
      await navigator.clipboard.writeText(content);
      toast('Script text copied.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = content; document.body.append(ta); ta.select();
      document.execCommand('copy'); ta.remove();
      toast('Script text copied.');
    }
  }

  function downloadJson() {
    if (!state.result) return;
    const blob = new Blob([JSON.stringify(state.result.story, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'lumreels-script.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('story.json downloaded.');
  }

  // ---------- nút ----------
  $('#ssGo').addEventListener('click', generate);
  $('#ssEngine').addEventListener('change', (e) => { state.engine = e.target.value; });
  $('#ssClear').addEventListener('click', () => {
    idea.value = '';
    countChars();
    for (const id of ['#ssAudience', '#ssTone', '#ssBrand', '#ssSeries', '#ssCtaText', '#ssKeywords']) $(id).value = '';
    state.result = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* bỏ qua */ }
    note('');
    render();
    idea.focus();
  });
  idea.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); generate(); } });

  // Ctrl/Cmd+Enter từ ô ghi chú cũng chạy; Enter thường để xuống dòng.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target !== idea) { e.preventDefault(); generate(); }
  });

  render();
  loadPresets();
  loadDraft();
})();

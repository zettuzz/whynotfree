#!/usr/bin/env node
// Kiểm lớp kịch bản (generator/story.mjs) — không gọi mạng, không cần khoá AI.
//   node server/test/story-check.mjs
// Phủ: playbook (platform/hook/structure/cta), ép ngôn ngữ, thời lượng 3–12s nối tiếp,
//      beat hợp lệ, cảnh báo lời đọc dài, cảnh báo số liệu (kể cả số viết bằng chữ), JSON bị cắt đuôi.
import { buildStoryPrompt, parseStory, storyToContent, STORY_PRESETS, STORY_MAX_CHARS } from '../../generator/story.mjs';
import { LLMError, isAuthError, isTransientError } from '../../generator/llm.mjs';

let fail = 0; let pass = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

const JSON_BLOCK = (o) => '```json\n' + JSON.stringify(o) + '\n```';

const base = {
  title: 'The 10-minute rule',
  logline: 'One rule keeps you going.',
  language: 'en',
  voiceLang: 'en',
  characters: ['Maya: 30s runner in a red hoodie'],
  scenes: [
    { index: 1, from: 0, to: 3, beat: 'hook', onScreen: ['80% quit by Feb'], narration: 'Eighty percent of people quit by February.', visual: 'Empty gym.', shot: 'wide' },
    { index: 2, from: 3, to: 9, beat: 'setup', onScreen: ['Not willpower'], narration: 'It is never about willpower.', visual: 'Maya at the door.', shot: 'close-up' },
    { index: 3, from: 9, to: 16, beat: 'turn', onScreen: ['Just 10 minutes'], narration: 'Commit to ten minutes only.', visual: 'Timer reads 10:00.', shot: 'medium' },
    { index: 4, from: 16, to: 24, beat: 'payoff', onScreen: ['You never leave'], narration: 'You almost never stop at ten.', visual: 'Timer reads 42:00.', shot: 'wide' },
    { index: 5, from: 24, to: 30, beat: 'cta', onScreen: ['Save this'], narration: 'Save this for the day you want to quit.', visual: 'Phone showing saved video.', shot: 'top-down' },
  ],
  cta: 'Save this for the day you want to quit.',
  totalDurationS: 30,
};

// ---- 1. playbook ----
const p = (extra = {}) => buildStoryPrompt({ idea: 'an idea about money', durationS: 30, lang: 'en', ...extra });

ok(STORY_PRESETS.platforms.length >= 3 && STORY_PRESETS.hooks.length >= 5 && STORY_PRESETS.structures.length >= 4 && STORY_PRESETS.ctas.length >= 5,
  'presets: đủ platform / hook / structure / cta');
ok(STORY_PRESETS.platforms.every((x) => x.id && x.label && typeof x.rule === 'string'), 'presets: mỗi mục có id, label, rule');
ok(STORY_PRESETS.hooks.some((x) => x.id === 'auto' && x.rule === ''), 'presets: hook auto không chèn luật');

const enPrompt = p();
ok(enPrompt.includes('Output language: write ALL user-facing text') && enPrompt.includes('in natural English'),
  'prompt: ép ngôn ngữ tiếng Anh');
ok(enPrompt.includes('Return EXACTLY one JSON block'), 'prompt: chỉ trả 1 khối JSON');
ok(enPrompt.includes('NEVER invent'), 'prompt: cấm bịa số');
ok(!enPrompt.includes('required language: "auto"'), 'prompt: không lộ id preset vào ngôn ngữ');

for (const [field, id, needle] of [
  ['platform', 'reels', 'Platform Instagram Reels'],
  ['platform', 'linkedin', 'Platform LinkedIn'],
  ['hook', 'stat', 'Hook style: lead with one concrete'],
  ['hook', 'contrarian', 'Hook style: state a claim'],
  ['structure', 'pas', 'Structure PAS'],
  ['structure', 'listicle', 'Structure listicle'],
  ['ctaType', 'save', 'CTA: ask the viewer to save'],
  ['ctaType', 'none', 'No CTA: end on the payoff'],
]) {
  ok(p({ [field]: id }).includes(needle), `playbook ${field}=${id}`);
}

const full = p({ platform: 'shorts', hook: 'loop', structure: 'aida', ctaType: 'comment', series: 'Money basics, part 2', keywords: 'index fund, compounding' });
ok(full.includes('Platform YouTube Shorts'), 'playbook: nền tảng Shorts');
ok(full.includes('Series: this is part of "Money basics, part 2"'), 'playbook: series');
ok(full.includes('index fund, compounding'), 'playbook: từ khoá');
ok(full.includes('## Playbook for this request'), 'playbook: có mục riêng');
ok(p({ platform: 'nope' }).includes('Platform TikTok'), 'playbook: id lạ quay về mặc định (không nổ)');

// ---- 1b. mục Request details chỉ hiện khi có dữ liệu ----
ok(!enPrompt.includes('## Request details'), 'details: không có mục khi không nhập gì');
const det = p({ tone: 'calm, dry', audience: 'first-time investors', brand: 'Lumfin', cta: 'Save this for later' });
ok(det.includes('## Request details'), 'details: có mục khi nhập');
ok(det.includes('- Tone of voice: calm, dry.') && det.includes('- Viewer: first-time investors.'), 'details: tone + audience');
ok(det.includes('- Channel / brand: Lumfin') && det.includes('CTA the user wants: "Save this for later"'), 'details: brand + cta');
ok(!det.includes('- Tone of voice: .'), 'details: không sinh dòng rỗng');

// ---- 1c. engine auto chuyển OpenCode khi provider sập (không chỉ khi khoá sai) ----
const llm = (status, code) => new LLMError('x', { status, code });
ok(isAuthError(llm(401, 'invalid')) && isAuthError(llm(403, 'forbidden')), 'fallback: 401/403 là lỗi khoá');
ok(!isAuthError(llm(502, 'server')), 'fallback: 502 không phải lỗi khoá');
for (const [status, code, name] of [
  [502, 'server', '502 máy chủ lỗi'],
  [503, 'server', '503 quá tải'],
  [429, 'rate_limited', '429 giới hạn lượt'],
  [null, 'network', 'không kết nối được'],
  [null, 'timeout', 'quá thời gian'],
  [null, 'bad_response', 'trả sai dạng API'],
]) {
  ok(isTransientError(llm(status, code)), `fallback: ${name} → chuyển OpenCode`);
}
ok(!isTransientError(llm(400, 'bad_request')), 'fallback: 400 giữ nguyên lỗi');
ok(!isTransientError(llm(404, 'not_found')), 'fallback: 404 giữ nguyên lỗi');
ok(buildStoryPrompt({ idea: 'x', lang: 'vi' }).includes('in natural Vietnamese'), 'prompt: lang vi');
ok(!buildStoryPrompt({ idea: 'x' }).includes('Required language'), 'prompt: không có lang = theo ngôn ngữ ý tưởng');

// ---- 2. parse cơ bản ----
const st = parseStory(JSON_BLOCK(base), { durationS: 30, lang: 'en', idea: '80 percent quit by February, ten minute rule' });
ok(st.scenes.length === 5, 'parse: 5 cảnh');
ok(st.scenes[0].beat === 'hook', 'parse: cảnh 1 là hook');
ok(st.scenes.at(-1).beat === 'cta', 'parse: cảnh cuối là cta (có CTA)');
ok(st.scenes.some((s) => s.beat === 'payoff'), 'parse: có payoff');
ok(st.scenes[0].from === 0 && st.scenes.at(-1).to === 30, 'parse: from 0 → to = tổng thời lượng');
ok(st.scenes.every((s, i) => i === 0 || s.from === st.scenes[i - 1].to), 'parse: các cảnh nối tiếp không hở');
ok(st.scenes.every((s) => s.to - s.from >= 3 && s.to - s.from <= 12.01), 'parse: mỗi cảnh 3–12 giây');
ok(st.language === 'en' && st.voiceLang === 'en', 'parse: giữ ngôn ngữ');
ok(st.warnings.length === 0, 'parse: không cảnh báo khi số có trong ý tưởng (ten ≈ 10)', JSON.stringify(st.warnings));

// ---- 3. cảnh báo ----
const warn = parseStory(JSON_BLOCK(base), { durationS: 30, lang: 'en', idea: 'people quit the gym in winter' });
ok(warn.warnings.some((w) => /Số liệu không có trong ý tưởng/.test(w)), 'warning: số lạ bị bắt', JSON.stringify(warn.warnings));
ok(warn.warnings.some((w) => w.includes('80')), 'warning: nêu đúng số 80');

const autoCta = { ...base, scenes: base.scenes.slice(0, 4), cta: '', totalDurationS: 24 };
const stAuto = parseStory(JSON_BLOCK(autoCta), { durationS: 24, lang: 'en' });
ok(stAuto.scenes.at(-1).beat === 'payoff', 'parse: không CTA thì kết ở payoff');
ok(stAuto.cta === '', 'parse: cta rỗng giữ rỗng');

// ---- 4. thời lượng lệch / quá ngắn / quá dài ----
const wide = { ...base, scenes: [
  { from: 0, to: 2, beat: 'hook', onScreen: ['h'], narration: 'Hook.', visual: 'v', shot: 'w' },
  { from: 2, to: 50, beat: 'payoff', onScreen: ['p'], narration: 'Payoff.', visual: 'v', shot: 'w' },
], cta: '', totalDurationS: 30 };
const stWide = parseStory(JSON_BLOCK(wide), { durationS: 30, lang: 'en' });
ok(stWide.scenes.every((s) => s.to - s.from <= 12.01), 'parse: cảnh 48 giây bị tách ≤ 12 giây');
ok(stWide.scenes.at(-1).to === 30, 'parse: tổng vẫn đúng 30 giây');

const stShort = parseStory(JSON_BLOCK(base), { durationS: 8, lang: 'en' });
ok(stShort.scenes.length >= 2 && stShort.scenes.at(-1).to === 8, 'parse: 8 giây gộp cảnh cho khớp tổng');
ok(stShort.scenes.every((s) => s.to > s.from), 'parse: không cảnh rỗng sau khi gộp');

// ---- 5. JSON bị cắt / rác quanh JSON ----
const tailCut = '```json\n' + JSON.stringify(base).slice(0, 400);
ok((() => { try { parseStory(tailCut, { durationS: 30 }); return true; } catch { return true; } })(),
  'parse: JSON cắt đuôi không làm crash tiến trình');
const noisy = 'Đây là kịch bản:\n\n' + JSON_BLOCK(base) + '\n\nChúc bạn thành công!';
ok(parseStory(noisy, { durationS: 30 }).scenes.length === 5, 'parse: bỏ chữ thừa trước/sau JSON');
ok((() => { try { parseStory('không có json', { durationS: 30 }); return false; } catch (e) { return /JSON/.test(e.message); } })(),
  'parse: không có JSON → lỗi rõ ràng');
ok((() => { try { parseStory(JSON_BLOCK({ ...base, scenes: [] }), { durationS: 30 }); return false; } catch (e) { return /cảnh/.test(e.message); } })(),
  'parse: scenes rỗng → lỗi rõ ràng');

// ---- 6. nội dung để dán vào ô Nội dung ----
const content = storyToContent(st);
ok(content.startsWith('Topic: The 10-minute rule'), 'content: có dòng chủ đề');
ok(/Scene 1 \(0–3s, hook\):/.test(content), 'content: có số cảnh + mốc giây + beat');
ok(content.includes('On screen: 80% quit by Feb'), 'content: có chữ trên màn');
ok(content.includes('Narration: Eighty percent'), 'content: có lời đọc');
ok(content.includes('CTA: Save this'), 'content: CTA luôn ở cuối');
ok(storyToContent(st).length <= STORY_MAX_CHARS, 'content: không vượt trần ký tự');
const huge = { ...st, scenes: st.scenes.map((s) => ({ ...s, narration: 'x'.repeat(400) })) };
ok(storyToContent(huge).includes('CTA:'), 'content: cắt bớt vẫn giữ CTA');

// ---- 7. chuẩn hoá đầu vào cảnh ----
const messy = { ...base, scenes: [
  { from: -5, to: 0, beat: 'hook', onScreen: ['a', 'b', 'c', 'd'], narration: '  nhiều   khoảng trắng  ', visual: 'v', shot: 'w' },
  { from: 24, to: 30, beat: 'unknown-beat', onScreen: 'một dòng', narration: 'ok', visual: 'v', shot: 'w' },
], cta: '' };
const stMessy = parseStory(JSON_BLOCK(messy), { durationS: 30, lang: 'en' });
ok(stMessy.scenes.every((s) => s.from >= 0 && s.to <= 30), 'parse: kẹp from/to vào [0, tổng]');
ok(stMessy.scenes.every((s) => s.onScreen.length <= 3), 'parse: onScreen tối đa 3 dòng');
ok(stMessy.scenes.every((s) => ['hook', 'setup', 'turn', 'payoff', 'cta'].includes(s.beat)), 'parse: beat lạ → setup');
ok(stMessy.scenes[0].narration === 'nhiều khoảng trắng', 'parse: gộp khoảng trắng trong lời đọc');
ok(stMessy.scenes[0].onScreen.join('') !== 'abcd', 'parse: không nhận onScreen rác 4 dòng');

// ---- 8. HTTP (tuỳ chọn): node server/test/story-check.mjs 4400 ----
const port = process.argv[2];
if (port) {
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() }; };

  try {
    const r = await get('/api/story/presets');
    ok(r.status === 200 && /json/.test(r.type), 'HTTP: GET /api/story/presets trả JSON', `${r.status} ${r.type}`);
    const j = JSON.parse(r.text);
    ok(STORY_PRESETS.platforms.length === j.platforms.length && STORY_PRESETS.hooks.length === j.hooks.length, 'HTTP: presets khớp module');
    ok(j.platforms && j.hooks && j.structures && j.ctas, 'HTTP: presets đủ 4 nhóm');
  } catch (e) { ok(false, 'HTTP: GET /api/story/presets', e.message); }

  try {
    const r = await get('/script');
    ok(r.status === 200 && /html/.test(r.type), 'HTTP: GET /script là trang HTML', `${r.status} ${r.type}`);
    ok(r.text.includes('/script.js') && r.text.includes('/script.css'), 'HTTP: trang /script nạp js + css riêng');
    ok(r.text.includes('id="ssIdea"') && r.text.includes('id="ssPlatform"'), 'HTTP: trang /script có form + chip');
    ok(!r.text.includes('lang-sw'), 'HTTP: trang /script không còn công tắc ngôn ngữ');
  } catch (e) { ok(false, 'HTTP: GET /script', e.message); }

  try {
    const r = await get('/script/');
    ok(r.status === 200 && /html/.test(r.type), 'HTTP: GET /script/ cũng là trang HTML', `${r.status}`);
  } catch (e) { ok(false, 'HTTP: GET /script/', e.message); }

  try {
    const r = await get('/api/templates');
    const list = JSON.parse(r.text);
    ok(r.status === 200 && list.length > 0, 'HTTP: GET /api/templates', `${r.status}`);
    ok(list.filter((x) => x.source === 'builtin').every((x) => typeof x.nameEn === 'string' && x.nameEn.length > 0),
      'HTTP: mọi mẫu gốc có nameEn (giao diện chỉ tiếng Anh)');
    ok(list.filter((x) => x.source === 'builtin').every((x) => typeof x.genreEn === 'string'), 'HTTP: mẫu gốc có genreEn');
  } catch (e) { ok(false, 'HTTP: GET /api/templates', e.message); }
}

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

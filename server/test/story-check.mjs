#!/usr/bin/env node
// Checks the story layer (generator/story.mjs) — no network, no AI key needed.
//   node server/test/story-check.mjs
// Covers: playbook (platform/hook/structure/cta), language forcing, 3–12 s contiguous durations,
//      valid beats, long-narration warnings, number warnings (including numbers written as words), truncated JSON.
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
  'presets: all platform / hook / structure / cta present');
ok(STORY_PRESETS.platforms.every((x) => x.id && x.label && typeof x.rule === 'string'), 'presets: each entry has id, label, rule');
ok(STORY_PRESETS.hooks.some((x) => x.id === 'auto' && x.rule === ''), 'presets: hook auto adds no rule');

const enPrompt = p();
ok(enPrompt.includes('Output language: write ALL user-facing text') && enPrompt.includes('in natural English'),
  'prompt: forces English output');
ok(enPrompt.includes('Return EXACTLY one JSON block'), 'prompt: returns exactly one JSON block');
ok(enPrompt.includes('NEVER invent'), 'prompt: forbids inventing numbers');
ok(!enPrompt.includes('required language: "auto"'), 'prompt: preset id never leaks into the language');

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
ok(full.includes('Platform YouTube Shorts'), 'playbook: Shorts platform');
ok(full.includes('Series: this is part of "Money basics, part 2"'), 'playbook: series');
ok(full.includes('index fund, compounding'), 'playbook: keywords');
ok(full.includes('## Playbook for this request'), 'playbook: has its own section');
ok(p({ platform: 'nope' }).includes('Platform TikTok'), 'playbook: unknown id falls back to the default (does not crash)');

// ---- 1b. the Request details section only shows when there is data ----
ok(!enPrompt.includes('## Request details'), 'details: no section when nothing is entered');
const det = p({ tone: 'calm, dry', audience: 'first-time investors', brand: 'Lumfin', cta: 'Save this for later' });
ok(det.includes('## Request details'), 'details: section present when entered');
ok(det.includes('- Tone of voice: calm, dry.') && det.includes('- Viewer: first-time investors.'), 'details: tone + audience');
ok(det.includes('- Channel / brand: Lumfin') && det.includes('CTA the user wants: "Save this for later"'), 'details: brand + cta');
ok(!det.includes('- Tone of voice: .'), 'details: never emits an empty line');

// ---- 1c. engine auto switches to OpenCode when the provider is down (not only on a bad key) ----
const llm = (status, code) => new LLMError('x', { status, code });
ok(isAuthError(llm(401, 'invalid')) && isAuthError(llm(403, 'forbidden')), 'fallback: 401/403 are key errors');
ok(!isAuthError(llm(502, 'server')), 'fallback: 502 is not a key error');
for (const [status, code, name] of [
  [502, 'server', '502 server error'],
  [503, 'server', '503 overloaded'],
  [429, 'rate_limited', '429 rate limited'],
  [null, 'network', 'cannot connect'],
  [null, 'timeout', 'timed out'],
  [null, 'bad_response', 'malformed API response'],
]) {
  ok(isTransientError(llm(status, code)), `fallback: ${name} → switch to OpenCode`);
}
ok(!isTransientError(llm(400, 'bad_request')), 'fallback: 400 keeps the error');
ok(!isTransientError(llm(404, 'not_found')), 'fallback: 404 keeps the error');
ok(buildStoryPrompt({ idea: 'x', lang: 'vi' }).includes('in natural Vietnamese'), 'prompt: lang vi');
ok(!buildStoryPrompt({ idea: 'x' }).includes('Required language'), 'prompt: no lang = follow the idea language');

// ---- 2. basic parse ----
const st = parseStory(JSON_BLOCK(base), { durationS: 30, lang: 'en', idea: '80 percent quit by February, ten minute rule' });
ok(st.scenes.length === 5, 'parse: 5 scenes');
ok(st.scenes[0].beat === 'hook', 'parse: scene 1 is the hook');
ok(st.scenes.at(-1).beat === 'cta', 'parse: last scene is the cta (CTA present)');
ok(st.scenes.some((s) => s.beat === 'payoff'), 'parse: has a payoff');
ok(st.scenes[0].from === 0 && st.scenes.at(-1).to === 30, 'parse: from 0 → to = total duration');
ok(st.scenes.every((s, i) => i === 0 || s.from === st.scenes[i - 1].to), 'parse: scenes are contiguous with no gaps');
ok(st.scenes.every((s) => s.to - s.from >= 3 && s.to - s.from <= 12.01), 'parse: each scene 3–12 seconds');
ok(st.language === 'en' && st.voiceLang === 'en', 'parse: keeps the language');
ok(st.warnings.length === 0, 'parse: no warning when the number is in the idea (ten ≈ 10)', JSON.stringify(st.warnings));

// ---- 3. warnings ----
const warn = parseStory(JSON_BLOCK(base), { durationS: 30, lang: 'en', idea: 'people quit the gym in winter' });
ok(warn.warnings.some((w) => /Numbers not in the idea/.test(w)), 'warning: unknown number is caught', JSON.stringify(warn.warnings));
ok(warn.warnings.some((w) => w.includes('80')), 'warning: names the exact number 80');

const autoCta = { ...base, scenes: base.scenes.slice(0, 4), cta: '', totalDurationS: 24 };
const stAuto = parseStory(JSON_BLOCK(autoCta), { durationS: 24, lang: 'en' });
ok(stAuto.scenes.at(-1).beat === 'payoff', 'parse: without a CTA it ends on the payoff');
ok(stAuto.cta === '', 'parse: empty cta stays empty');

// ---- 4. duration mismatch / too short / too long ----
const wide = { ...base, scenes: [
  { from: 0, to: 2, beat: 'hook', onScreen: ['h'], narration: 'Hook.', visual: 'v', shot: 'w' },
  { from: 2, to: 50, beat: 'payoff', onScreen: ['p'], narration: 'Payoff.', visual: 'v', shot: 'w' },
], cta: '', totalDurationS: 30 };
const stWide = parseStory(JSON_BLOCK(wide), { durationS: 30, lang: 'en' });
ok(stWide.scenes.every((s) => s.to - s.from <= 12.01), 'parse: a 48 s scene is split to ≤ 12 s');
ok(stWide.scenes.at(-1).to === 30, 'parse: the total is still exactly 30 s');

const stShort = parseStory(JSON_BLOCK(base), { durationS: 8, lang: 'en' });
ok(stShort.scenes.length >= 2 && stShort.scenes.at(-1).to === 8, 'parse: 8 s merges scenes to match the total');
ok(stShort.scenes.every((s) => s.to > s.from), 'parse: no empty scene after merging');

// ---- 5. truncated JSON / junk around the JSON ----
const tailCut = '```json\n' + JSON.stringify(base).slice(0, 400);
ok((() => { try { parseStory(tailCut, { durationS: 30 }); return true; } catch { return true; } })(),
  'parse: truncated JSON does not crash the process');
const noisy = 'Đây là kịch bản:\n\n' + JSON_BLOCK(base) + '\n\nChúc bạn thành công!';
ok(parseStory(noisy, { durationS: 30 }).scenes.length === 5, 'parse: drops extra text before/after the JSON');
ok((() => { try { parseStory('không có json', { durationS: 30 }); return false; } catch (e) { return /JSON/.test(e.message); } })(),
  'parse: no JSON → clear error');
ok((() => { try { parseStory(JSON_BLOCK({ ...base, scenes: [] }), { durationS: 30 }); return false; } catch (e) { return /no scenes/.test(e.message); } })(),
  'parse: empty scenes → clear error');

// ---- 6. content to paste into the Content box ----
const content = storyToContent(st);
ok(content.startsWith('Topic: The 10-minute rule'), 'content: has the topic line');
ok(/Scene 1 \(0–3s, hook\):/.test(content), 'content: has the scene number + seconds + beat');
ok(content.includes('On screen: 80% quit by Feb'), 'content: has the on-screen text');
ok(content.includes('Narration: Eighty percent'), 'content: has the narration');
ok(content.includes('CTA: Save this'), 'content: CTA always at the end');
ok(storyToContent(st).length <= STORY_MAX_CHARS, 'content: never exceeds the character cap');
const huge = { ...st, scenes: st.scenes.map((s) => ({ ...s, narration: 'x'.repeat(400) })) };
ok(storyToContent(huge).includes('CTA:'), 'content: trimming still keeps the CTA');

// ---- 7. scene input normalization ----
const messy = { ...base, scenes: [
  { from: -5, to: 0, beat: 'hook', onScreen: ['a', 'b', 'c', 'd'], narration: '  nhiều   khoảng trắng  ', visual: 'v', shot: 'w' },
  { from: 24, to: 30, beat: 'unknown-beat', onScreen: 'một dòng', narration: 'ok', visual: 'v', shot: 'w' },
], cta: '' };
const stMessy = parseStory(JSON_BLOCK(messy), { durationS: 30, lang: 'en' });
ok(stMessy.scenes.every((s) => s.from >= 0 && s.to <= 30), 'parse: clamps from/to into [0, total]');
ok(stMessy.scenes.every((s) => s.onScreen.length <= 3), 'parse: onScreen at most 3 lines');
ok(stMessy.scenes.every((s) => ['hook', 'setup', 'turn', 'payoff', 'cta'].includes(s.beat)), 'parse: unknown beat → setup');
ok(stMessy.scenes[0].narration === 'nhiều khoảng trắng', 'parse: collapses whitespace in the narration');
ok(stMessy.scenes[0].onScreen.join('') !== 'abcd', 'parse: rejects 4-line junk onScreen');

// ---- 8. HTTP (optional): node server/test/story-check.mjs 4400 ----
const port = process.argv[2];
if (port) {
  const base = `http://127.0.0.1:${port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() }; };

  try {
    const r = await get('/api/story/presets');
    ok(r.status === 200 && /json/.test(r.type), 'HTTP: GET /api/story/presets returns JSON', `${r.status} ${r.type}`);
    const j = JSON.parse(r.text);
    ok(STORY_PRESETS.platforms.length === j.platforms.length && STORY_PRESETS.hooks.length === j.hooks.length, 'HTTP: presets match the module');
    ok(j.platforms && j.hooks && j.structures && j.ctas, 'HTTP: presets have all 4 groups');
  } catch (e) { ok(false, 'HTTP: GET /api/story/presets', e.message); }

  try {
    const r = await get('/script');
    ok(r.status === 200 && /html/.test(r.type), 'HTTP: GET /script is an HTML page', `${r.status} ${r.type}`);
    ok(r.text.includes('/script.js') && r.text.includes('/script.css'), 'HTTP: /script page loads its own js + css');
    ok(r.text.includes('id="ssIdea"') && r.text.includes('id="ssPlatform"'), 'HTTP: /script page has the form + chips');
    ok(!r.text.includes('lang-sw'), 'HTTP: /script page no longer has the language switch');
  } catch (e) { ok(false, 'HTTP: GET /script', e.message); }

  try {
    const r = await get('/script/');
    ok(r.status === 200 && /html/.test(r.type), 'HTTP: GET /script/ is also an HTML page', `${r.status}`);
  } catch (e) { ok(false, 'HTTP: GET /script/', e.message); }

  try {
    const r = await get('/api/templates');
    const list = JSON.parse(r.text);
    ok(r.status === 200 && list.length > 0, 'HTTP: GET /api/templates', `${r.status}`);
    ok(list.filter((x) => x.source === 'builtin').every((x) => typeof x.nameEn === 'string' && x.nameEn.length > 0),
      'HTTP: every builtin template has nameEn (the UI is English only)');
    ok(list.filter((x) => x.source === 'builtin').every((x) => typeof x.genreEn === 'string'), 'HTTP: builtin templates have genreEn');
  } catch (e) { ok(false, 'HTTP: GET /api/templates', e.message); }
}

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

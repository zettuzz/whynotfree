// Information graphics layer (graphics[] in the EDL): counter, bar_chart, compare, spec_table, checklist, price_tag, sticker,
// line_chart, title_card. Three parts:
//  1. The LLM picks the best parts (--target) and plans graphics BY WORD INDEX; code validates (numbers must be in the speech, right type,
//     anchors inside kept spans, big graphics not overlapping) — on error the LLM fixes once, still wrong → drop the bad item.
//  2. Code converts word indices → source seconds (start/end + reveal anchor per row), holds ≥ 1.5 s, adds a light zoom + sfx on entry,
//     then places it away from faces (output face boxes, after reframe + zoom, measured by `lumedit faces`).
//  3. Drawn in the HyperFrames scene of the subtitle layer: HTML/SVG, render(t) purely as a function of t.
import { extractNumbers, numbersInText, spokenMatch, fmtVi, unitAfter, unitOf, sameUnit, quantityText } from './numbers.mjs';
import { toOutputNearest, inKeep, timelineOf, outputDuration, hookDur, OUT, SAFE } from './edl.mjs';

export const GRAPHIC_TYPES = ['counter', 'bar_chart', 'compare', 'spec_table', 'checklist', 'price_tag', 'sticker', 'line_chart', 'title_card'];
export const BIG = new Set(['bar_chart', 'compare', 'spec_table', 'checklist', 'line_chart', 'title_card']);
export const MIN_GRAPHIC = 1.5;   // output seconds
export const HOLD = 0.7;          // extra hold after the graphic's last word
export const MAX_GRAPHIC = 14;
export const ENTER = 0.35; export const LEAVE = 0.22; // matches the frosted-glass region drawn in lumedit.py
const W_BIG = 840; const W_SMALL = 620;
const key = (w) => String(w).toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

// ---- font size that fits the box (estimated from the average character width of bold Be Vietnam Pro/Manrope) ----
const CHAR = 0.6; const CHAR_UP = 0.7;
/** Largest font size ≤ max so the text fits widthPx across `lines` lines; null if it would have to go below min. */
export function fitSize(text, widthPx, max, min = 22, { upper = false, lines = 1 } = {}) {
  const n = Math.max(1, [...String(text)].length);
  const s = Math.floor((widthPx * lines) / (n * (upper ? CHAR_UP : CHAR)));
  if (s >= max) return max;
  return s >= min ? s : null;
}

// ---- base size (before squeeze) per type: layout code and HTML share it ----
const HDR = 92;
export function baseSize(g) {
  const d = g.data; const hdr = d.title || d.unit ? HDR : 0;
  switch (g.type) {
    case 'counter': return { w: W_SMALL, h: d.label ? 250 : 190 };
    case 'price_tag': return { w: W_SMALL, h: 220 + (d.label ? 50 : 0) + (d.old != null ? 56 : 0) };
    case 'sticker': return { w: Math.min(W_BIG, 100 + [...d.text].length * 42), h: 130 };
    case 'title_card': return { w: W_BIG, h: d.kicker ? 270 : 210 };
    case 'bar_chart': return { w: W_BIG, h: hdr + 60 + 380 };
    case 'line_chart': return { w: W_BIG, h: hdr + 60 + 340 };
    case 'compare': return { w: W_BIG, h: hdr + 112 + d.rows.length * 92 + 60 };
    case 'spec_table': return { w: W_BIG, h: hdr + d.rows.length * 84 + 60 };
    case 'checklist': return { w: W_BIG, h: hdr + d.items.length * 88 + 60 };
    default: return { w: W_BIG, h: 300 };
  }
}

// ---- 1a. pick the best parts (--target) ----
/** Estimated output seconds for a word span [a..b] when silences are shrunk to ≤ pause. */
export function speechSeconds(words, a, b, pause = 0.3) {
  let s = 0;
  for (let i = a; i <= b; i++) {
    s += Math.max(0.05, words[i].e - words[i].s);
    if (i < b) s += Math.min(pause, Math.max(0, words[i + 1].s - words[i].e));
  }
  return s;
}

function linesWithIndex(words, { exclude = null, showSec = true } = {}) {
  const lines = []; let line = []; let skipped = false;
  const flush = () => { if (line.length) { lines.push(line.join(' ')); line = []; } };
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (exclude?.has(w.i)) { if (!skipped) { flush(); lines.push('… (unused span) …'); skipped = true; } continue; }
    skipped = false;
    if (!line.length && showSec) line.push(`(${w.s.toFixed(1)}s)`);
    line.push(`[${w.i}]${w.w}`);
    if (/[.?!]$/.test(w.w) || line.length > 18) flush();
  }
  flush();
  return lines.join('\n');
}

export function buildSelectPrompt({ words, target, style, content, names, duration, errors, previous }) {
  return `You are a short-form vertical video editor (TikTok/Reels/Shorts). The user's own source video is ${(duration / 60).toFixed(1)} minutes long.
Task: pick the BEST parts to assemble one short of about ${target} seconds (after shrinking silences), keeping the original time order.
Return ONE JSON block only.

# Edit style: ${style.name}
${style.guide.split('\n## ')[0]}

# User instructions
${content?.trim() || '(none)'}

# Correct proper names
${names?.length ? names.join(', ') : '(none)'}

# Transcript ([i] = word index, line start = source second)
${linesWithIndex(words)}

# Return format
{
  "segments": [{"from": <i>, "to": <i>, "role": "hook|body|end", "why": "<short>"}],
  "notes": "<one sentence: what the short is about>"
}
Rules:
- The FIRST segment (role "hook") must hold the viewer in the first 2 seconds: a curious question, a shocking number, a strong claim. Never open with a greeting/channel intro.
- The LAST segment (role "end") is the closing line/conclusion/advice, a complete thought. Never end mid-sentence.
- In the middle (role "body"): the main ideas, prefer spots where the speaker reads NUMBERS (price, %, FPS, specs, comparisons) because this style has data graphics.
- Each segment starts at a sentence start and ends at a sentence end (≥ 4 words). Segments in increasing order, never overlapping.
- Total speech ≈ ${target} seconds (code computes it; ${Math.round(target * 0.8)}–${Math.round(target * 1.3)} seconds allowed). Drop greetings, rambling, channel ads.
${errors ? `\n# PREVIOUS ATTEMPT WAS WRONG, FIX IT\nPrevious JSON:\n${previous}\nErrors:\n${errors.map((e) => '- ' + e).join('\n')}\n` : ''}`;
}

/** Validates the segment selection. Returns {errors, clean:{segments}, seconds}. */
export function checkSelection(sel, words, target, pause = 0.3) {
  const errors = []; const n = words.length; const segs = [];
  const raw = Array.isArray(sel?.segments) ? sel.segments : null;
  if (!raw?.length) return { errors: ['missing "segments"'], clean: { segments: [] }, seconds: 0 };
  let last = -1;
  for (const s of [...raw].sort((a, b) => a.from - b.from)) {
    if (!Number.isInteger(s.from) || !Number.isInteger(s.to) || s.from < 0 || s.to >= n || s.from > s.to) { errors.push(`segment ${JSON.stringify(s)}: from/to invalid (0..${n - 1})`); continue; }
    if (s.from <= last) { errors.push(`segment ${s.from}–${s.to} overlaps the previous one`); continue; }
    if (s.to - s.from < 3) { errors.push(`segment ${s.from}–${s.to} too short (< 4 words)`); continue; }
    segs.push({ from: s.from, to: s.to, role: ['hook', 'body', 'end'].includes(s.role) ? s.role : 'body', why: String(s.why || '') });
    last = s.to;
  }
  if (segs.length && segs[0].role !== 'hook') errors.push('the first segment must be "hook"');
  if (segs.length && segs[segs.length - 1].role !== 'end') errors.push('the last segment must be "end"');
  const seconds = segs.reduce((a, s) => a + speechSeconds(words, s.from, s.to, pause), 0);
  if (seconds < target * 0.8 || seconds > target * 1.3) errors.push(`total ${seconds.toFixed(1)} s, need ${Math.round(target * 0.8)}–${Math.round(target * 1.3)} s (target ${target} s)`);
  return { errors, clean: { segments: segs }, seconds };
}

/** Selection still broken after 2 rounds: keep valid segments, trim body segments from the end if too long. */
function trimSelection(segs, words, target, pause) {
  const out = [...segs];
  const total = () => out.reduce((a, s) => a + speechSeconds(words, s.from, s.to, pause), 0);
  while (total() > target * 1.3 && out.length > 2) {
    const k = out.map((s, i) => [s, i]).filter(([s, i]) => s.role === 'body' && i > 0 && i < out.length - 1).pop();
    if (!k) break;
    out.splice(k[1], 1);
  }
  return out;
}

/** --target: the LLM picks segments → {exclude:Set(unused word indices), segments, seconds, warnings}. */
export async function selectSegments({ words, target, style, content, names, duration, callOpencode, parse, log = console.log }) {
  const pause = Math.min(style.pause ?? 0.3, 0.3);
  let text = ''; let prev = null; const warnings = [];
  for (let round = 1; round <= 2; round++) {
    let checked;
    try {
      const r = await callOpencode(buildSelectPrompt({ words, target, style, content, names, duration, errors: prev?.errors, previous: prev ? text.slice(0, 4000) : '' }), { log });
      text = r.text;
      checked = checkSelection(parse(text), words, target, pause);
    } catch (e) { checked = { errors: [`cannot read JSON: ${e.message}`], clean: { segments: [] }, seconds: 0 }; }
    if (!checked.errors.length) { prev = checked; break; }
    log(`  segment selection round ${round}: ${checked.errors.slice(0, 3).join('; ')}`);
    prev = checked;
    if (round === 2) warnings.push(...checked.errors.map((e) => 'segment selection: ' + e));
  }
  let segs = prev.clean.segments;
  if (!segs.length) throw new Error('the LLM selected no segments for --target');
  segs = trimSelection(segs, words, target, pause);
  const keepIdx = new Set();
  for (const s of segs) for (let i = s.from; i <= s.to; i++) keepIdx.add(i);
  const exclude = new Set(words.filter((w) => !keepIdx.has(w.i)).map((w) => w.i));
  const seconds = segs.reduce((a, s) => a + speechSeconds(words, s.from, s.to, pause), 0);
  return { exclude, segments: segs, seconds, warnings };
}

// ---- 1b. graphics plan --------------------------------------------------------------------------------------------
/** Graphic types this style may use (style.graphics.types; unset = all 9). */
export const allowedTypes = (style) => (Array.isArray(style?.graphics?.types) && style.graphics.types.length ? style.graphics.types.filter((t) => GRAPHIC_TYPES.includes(t)) : GRAPHIC_TYPES);

/** What the engine already draws from the style card, so the LLM does not duplicate it. */
function engineNotes(style) {
  const n = [];
  if (style.graphics?.pinFirst) n.push('- the FIRST title_card is pinned to the top edge for the whole clip (shrinks after 3 seconds): use only 1 title_card at the first kept word, no other big graphic.');
  if (style.graphics?.stepTracker) n.push('- the code draws a step-progress bar at the top edge for the whole clip, each title_card with kicker "STEP n" is one dot (ticks on the next step): write the kicker exactly as "STEP 1", "STEP 2"…');
  if (style.hook?.text) n.push('- the code draws the big hook text in the first 0–2 seconds (hookText): do NOT use title_card for the hook text.');
  return n.length ? `\n# The engine already does this\n${n.join('\n')}\n` : '';
}

export function buildGraphicsPrompt({ words, exclude, style, content, names, errors, previous }) {
  const g = style.graphics;
  const types = allowedTypes(style);
  return `You are an information-graphics designer for short vertical videos.
Read the transcript (kept parts only) and plan data graphics that appear exactly when the speaker mentions them.
Return ONE JSON block only.

# Edit style: ${style.name}
${style.guide}

# User instructions
${content?.trim() || '(none)'}

# Correct proper names (use exactly this spelling in labels)
${names?.length ? names.join(', ') : '(none)'}

# Transcript ([i] = word index; line start = source second; the machine may misspell proper names)
${linesWithIndex(words, { exclude })}
${engineNotes(style)}
# Graphic types allowed for this style (at/until/word are word indices [i]; do NOT use other types)
${[
    ['counter', "counter: counts up when the speaker reads a number. {\"type\":\"counter\",\"at\":i,\"until\":j,\"value\":<number>,\"prefix\":\"\",\"suffix\":\"$|%|FPS|GB…\",\"label\":\"<≤ 26 chars>\"}"],
    ['price_tag', "price_tag: price tag slamming down. {\"type\":\"price_tag\",\"at\":i,\"until\":j,\"value\":<number>,\"suffix\":\"$\",\"label\":\"<device name ≤ 24>\",\"old\":<old price, optional>}"],
    ['sticker', "sticker: short text stamp slamming in (strong claim). {\"type\":\"sticker\",\"at\":i,\"until\":j,\"text\":\"<≤ 16 chars>\"}"],
    ['bar_chart', "bar_chart: 2–5 comparison bars, each grows when the speaker mentions it. {\"type\":\"bar_chart\",\"at\":i,\"until\":j,\"title\":\"<≤ 30>\",\"unit\":\"<unit>\",\"items\":[{\"label\":\"<≤ 12>\",\"value\":<number>,\"word\":i}]}"],
    ['line_chart', "line_chart: 3–7 data points over time/milestones. {\"type\":\"line_chart\",\"at\":i,\"until\":j,\"title\":\"<≤ 30>\",\"unit\":\"<unit>\",\"points\":[{\"label\":\"<≤ 8>\",\"value\":<number>,\"word\":i}]}"],
    ['compare', "compare: A vs B table, rows appear one by one. {\"type\":\"compare\",\"at\":i,\"until\":j,\"title\":\"<≤ 30, optional>\",\"a\":\"<≤ 12>\",\"b\":\"<≤ 12>\",\"rows\":[{\"label\":\"<≤ 14>\",\"a\":\"<≤ 12>\",\"b\":\"<≤ 12>\",\"word\":i,\"winner\":\"a|b|null\"}]} (1–5 rows)"],
    ['spec_table', "spec_table: specs table, rows rise with the words. {\"type\":\"spec_table\",\"at\":i,\"until\":j,\"title\":\"<≤ 30>\",\"unit\":\"<shared unit of the numeric cells, optional>\",\"rows\":[{\"label\":\"<≤ 14>\",\"value\":\"<≤ 14>\",\"word\":i}]} (1–6 rows)"],
    ['checklist', "checklist: items tick one by one. {\"type\":\"checklist\",\"at\":i,\"until\":j,\"title\":\"<≤ 30, optional>\",\"items\":[{\"text\":\"<≤ 30>\",\"word\":i,\"ok\":true|false}]} (2–5 items)"],
    ['title_card', "title_card: chapter card on a big idea change. {\"type\":\"title_card\",\"at\":i,\"until\":j,\"kicker\":\"<≤ 20, optional>\",\"title\":\"<≤ 28>\"}"],
  ].filter(([t]) => types.includes(t)).map(([, l]) => '- ' + l).join('\n')}
Every type also accepts "estimate": true when a number is NOT said outright but you inferred it (the graphic will say "estimate"). Use sparingly.

# Return format
{ "graphics": [ ... ], "notes": "<one sentence>" }

Rules:
- NUMBERS: every number on a graphic (value, numbers in labels/cells) must be a number the speaker ACTUALLY said in the transcript. Never invent, round or compute. The speaker says "nine and a half" (million) → value 9.5, suffix "M". A range "22-23" → use one number that was said, or write the text "22–23" in the table cell.
- UNITS: every number must carry the unit the speaker used (M, K, %, GB, FPS, W…): in suffix/unit, or right in the cell ("close to 30 M"). If the speaker leaves the unit implicit but the surrounding sentence uses the same kind of number (e.g. prices in millions), still write that unit. Never write a bare number.
- ANCHORS: "at" = first word of the idea (the graphic appears then), "until" = last word of the idea; each row/bar/point has "word" = the word where the speaker mentions it (at ≤ word ≤ until). Counter/price_tag: "at" is the word of the number itself.
- BIG graphics (bar_chart, line_chart, compare, spec_table, checklist, title_card) must NOT overlap in time. Small graphics (counter, price_tag, sticker) must not overlap each other, and may share time with a big graphic only when they add to it.
- Each graphic shows for at least 1.5 seconds (code holds ~0.7 s extra after "until"). Density ${g.perMinute[0]}–${g.perMinute[1]} graphics per minute; not every sentence needs one.
- Only use words from the kept parts. Short labels, correct proper names (e.g. "RTX 5070 Ti"), no all-caps except stickers.
${errors ? `\n# PREVIOUS ATTEMPT WAS WRONG, FIX IT\nPrevious JSON:\n${previous}\nErrors:\n${errors.map((e) => '- ' + e).join('\n')}\n` : ''}`;
}

/**
 * Validates the graphics plan. words: all words (index = position). usable(i): word i is still kept.
 * spoken: numeric values in the speech (extractNumbers over every word + numbers in user-declared proper names).
 * Returns {errors, clean:[valid items]}.
 */
export function checkGraphics(plan, words, usable, spoken, types = GRAPHIC_TYPES) {
  const errors = []; const clean = [];
  const list = Array.isArray(plan?.graphics) ? plan.graphics : null;
  if (!list) return { errors: ['missing "graphics" array'], clean };
  const n = words.length;
  const idx = (i) => Number.isInteger(i) && i >= 0 && i < n;
  list.forEach((g, gi) => {
    const errs = []; const where = `graphics[${gi}] (${g?.type})`;
    const bad = (m) => errs.push(`${where}: ${m}`);
    if (!g || !GRAPHIC_TYPES.includes(g.type)) { errors.push(`${where}: invalid type (available: ${types.join(', ')})`); return; }
    if (!types.includes(g.type)) { errors.push(`${where}: this style does not use ${g.type} (only: ${types.join(', ')})`); return; }
    if (!idx(g.at) || !idx(g.until) || g.at > g.until) { errors.push(`${where}: at/until invalid (0..${n - 1}, at ≤ until)`); return; }
    if (!usable(g.at) || !usable(g.until)) bad(`at ${g.at}/until ${g.until} falls on a dropped word`);
    const estimate = g.estimate === true;
    const numOk = (v, what) => { if (!estimate && !spokenMatch(v, spoken)) bad(`${what} ${v} is not in the speaker's words (never invent numbers; if inferred, use "estimate": true)`); };
    const textOk = (s, what, max, { need = true } = {}) => {
      const t = typeof s === 'string' || typeof s === 'number' ? String(s).trim() : '';
      if (!t) { if (need) bad(`missing ${what}`); return ''; }
      if ([...t].length > max) bad(`${what} "${t}" is longer than ${max} characters`);
      for (const v of numbersInText(t)) numOk(v, `number in ${what} "${t}"`);
      return t;
    };
    const wordOk = (i, what) => {
      if (!idx(i)) { bad(`${what}: "word" invalid`); return false; }
      if (i < g.at || i > g.until) bad(`${what}: word ${i} outside at..until (${g.at}..${g.until})`);
      if (!usable(i)) bad(`${what}: word ${i} falls on a dropped word`);
      return true;
    };
    const num = (v, what) => { const x = Number(v); if (v === null || v === '' || !Number.isFinite(x)) { bad(`${what} must be a number`); return null; } numOk(x, what); return x; };
    const out = { type: g.type, at: g.at, until: g.until, estimate, data: {} };
    const d = out.data;
    switch (g.type) {
      case 'counter': case 'price_tag': {
        d.value = num(g.value, 'value');
        d.prefix = textOk(g.prefix, 'prefix', 6, { need: false });
        d.suffix = textOk(g.suffix, 'suffix', 10, { need: false });
        d.label = textOk(g.label, 'label', g.type === 'counter' ? 26 : 24, { need: false });
        if (g.type === 'price_tag' && g.old != null && g.old !== '') d.old = num(g.old, 'old');
        break;
      }
      case 'sticker': d.text = textOk(g.text, 'text', 16); break;
      case 'title_card': d.kicker = textOk(g.kicker, 'kicker', 20, { need: false }); d.title = textOk(g.title, 'title', 28); break;
      case 'bar_chart': case 'line_chart': {
        const arr = g.type === 'bar_chart' ? g.items : g.points;
        const [lo, hi] = g.type === 'bar_chart' ? [2, 5] : [3, 7];
        d.title = textOk(g.title, 'title', 30, { need: false }); d.unit = textOk(g.unit, 'unit', 10, { need: false });
        if (!Array.isArray(arr) || arr.length < lo || arr.length > hi) { bad(`need ${lo}–${hi} ${g.type === 'bar_chart' ? 'items' : 'points'}`); break; }
        d[g.type === 'bar_chart' ? 'items' : 'points'] = arr.map((it, k) => {
          wordOk(it?.word, `item ${k}`);
          return { label: textOk(it?.label, `label of item ${k}`, g.type === 'bar_chart' ? 12 : 8), value: num(it?.value, `value of item ${k}`), word: it?.word, hi: it?.highlight === true };
        });
        break;
      }
      case 'compare': {
        d.title = textOk(g.title, 'title', 30, { need: false }); d.unit = textOk(g.unit, 'unit', 10, { need: false }); d.a = textOk(g.a, 'a', 12); d.b = textOk(g.b, 'b', 12);
        if (!Array.isArray(g.rows) || g.rows.length < 1 || g.rows.length > 5) { bad('need 1–5 rows'); break; }
        d.rows = g.rows.map((r, k) => { wordOk(r?.word, `dòng ${k}`); return { label: textOk(r?.label, `label dòng ${k}`, 14), a: textOk(r?.a, `a dòng ${k}`, 12), b: textOk(r?.b, `b dòng ${k}`, 12), word: r?.word, winner: ['a', 'b'].includes(r?.winner) ? r.winner : null }; });
        break;
      }
      case 'spec_table': {
        d.title = textOk(g.title, 'title', 30, { need: false }); d.unit = textOk(g.unit, 'unit', 10, { need: false });
        if (!Array.isArray(g.rows) || g.rows.length < 1 || g.rows.length > 6) { bad('need 1–6 rows'); break; }
        d.rows = g.rows.map((r, k) => { wordOk(r?.word, `dòng ${k}`); return { label: textOk(r?.label, `label dòng ${k}`, 14), value: textOk(r?.value, `value dòng ${k}`, 14), word: r?.word }; });
        break;
      }
      case 'checklist': {
        d.title = textOk(g.title, 'title', 30, { need: false });
        if (!Array.isArray(g.items) || g.items.length < 2 || g.items.length > 5) { bad('need 2–5 items'); break; }
        d.items = g.items.map((r, k) => { wordOk(r?.word, `ý ${k}`); return { text: textOk(r?.text, `text ý ${k}`, 30), word: r?.word, ok: r?.ok !== false }; });
        break;
      }
      default: break;
    }
    if (errs.length) { errors.push(...errs); return; }
    clean.push(out);
  });
  // time overlap (by the words' source seconds; code also adds HOLD and re-checks in output seconds)
  const span = (g) => [words[g.at].s, words[g.until].e];
  const keepClean = [];
  for (const g of clean.sort((a, b) => a.at - b.at)) {
    const [s] = span(g);
    const clash = keepClean.find((o) => (BIG.has(o.type) === BIG.has(g.type)) && span(o)[1] > s - 0.05);
    if (clash) { errors.push(`${g.type} at word ${g.at} overlaps ${clash.type} (${clash.at}..${clash.until}) in time; ${BIG.has(g.type) ? 'big' : 'small'} graphics must not show at the same time`); continue; }
    keepClean.push(g);
  }
  return { errors, clean: keepClean };
}

/** Numeric values the speaker said (every word, even unused spans) + numbers in user-declared proper names. */
export function spokenNumbers(words, names = []) {
  const vals = extractNumbers(words.map((w) => w.w)).map((x) => x.value);
  for (const nm of names) vals.push(...numbersInText(nm));
  return vals;
}

// ---- 1c. units and confidence of graphic numbers ---------------------------------------------------------------------------
const UNIT_BACK = 45; const UNIT_FWD = 12; // source seconds: search radius for the unit the speaker used for the same kind of number

/** Word (index start..end) carrying value v closest to word ref, within [lo, hi]; null if none. */
export function numberWordNear(words, v, ref, lo, hi) {
  lo = Math.max(0, lo); hi = Math.min(words.length - 1, hi);
  if (hi < lo) return null;
  const slice = words.slice(lo, hi + 1);
  let best = null;
  for (const x of extractNumbers(slice.map((w) => w.w))) {
    if (!spokenMatch(v, [x.value])) continue;
    const from = lo + x.from; const to = lo + x.to;
    const d = ref < from ? from - ref : ref > to ? ref - to : 0;
    if (!best || d < best.d || (d === best.d && to - from < best.to - best.from)) best = { from, to, d };
  }
  return best && { from: best.from, to: best.to };
}

/** Unit the speaker used for the number at words [from..to]: right after it, or from a nearby number of the same magnitude (≤ 45 s before, ≤ 12 s after). */
export function spokenUnit(words, from, to, v) {
  const toks = words.map((w) => w.w);
  const own = unitAfter(toks, to) || (from !== to ? unitAfter(toks, from) : null);
  if (own) return { unit: own.unit, inferred: false, from, to: own.at };
  const t0 = words[from].s; let best = null;
  let lo = from; while (lo > 0 && words[lo - 1].s >= t0 - UNIT_BACK) lo--;
  let hi = to; while (hi + 1 < words.length && words[hi + 1].s <= words[to].e + UNIT_FWD) hi++;
  for (let k = lo; k <= hi; k++) {
    if (k >= from && k <= to) continue;
    const dg = /\d/.test(words[k].w) ? numbersInText(words[k].w.replace(/^[-–]/, ''))[0] : null;
    if (dg == null || !(dg > 0)) continue;
    const ratio = dg / Math.abs(v || 1);
    if (ratio < 0.2 || ratio > 5) continue; // different magnitude: not the same kind of number
    const u = unitAfter(toks, k);
    if (!u) continue;
    const dist = k < from ? t0 - words[k].s : 2 * (words[k].s - words[to].e);
    if (!best || dist < best.dist) best = { unit: u.unit, inferred: true, from: k, to: u.at, dist };
  }
  return best;
}
const spanText = (words, a, b) => words.slice(a, b + 1).map((w) => w.w).join(' ');
const sep = (u) => (/^[%°]/.test(u) ? '' : ' ');

/**
 * Fills missing units for graphic numbers (word-index plan, already through checkGraphics): counter/price_tag missing
 * a suffix, charts missing unit, table cells that are quantities without a unit. Units come from the speech: right after the number, or the surrounding sentence
 * talking about the same magnitude. Fixed in place. Returns [{type, text, unit, from: "speech with the unit", at}] for logs/notes.
 */
export function fillUnits(plan, words) {
  const notes = [];
  const near = (g, v, ref) => numberWordNear(words, v, ref ?? g.at, Math.min(ref ?? g.at, g.at) - 4, Math.max(ref ?? g.at, g.until) + 8);
  const note = (g, text, u) => notes.push({ type: g.type, text, unit: u.unit, from: spanText(words, Math.max(0, u.from - (u.inferred ? 1 : 0)), u.to), at: +words[u.from].s.toFixed(2), inferred: u.inferred });
  for (const g of plan || []) {
    const d = g.data;
    if ((g.type === 'counter' || g.type === 'price_tag') && !d.suffix && Number.isFinite(d.value)) {
      const n = near(g, d.value);
      const u = n && spokenUnit(words, n.from, n.to, d.value);
      if (u) { d.suffix = u.unit; note(g, fmtVi(d.value), u); }
    }
    if ((g.type === 'bar_chart' || g.type === 'line_chart') && !d.unit) {
      const arr = d.items || d.points || [];
      for (const it of arr) {
        const n = near(g, it.value, it.word);
        const u = n && spokenUnit(words, n.from, n.to, it.value);
        if (u) { d.unit = u.unit; note(g, fmtVi(it.value), u); break; }
      }
    }
    if (g.type === 'spec_table' || g.type === 'compare') {
      const cells = [];
      for (const r of d.rows || []) for (const f of g.type === 'spec_table' ? ['value'] : ['a', 'b']) {
        const q = quantityText(r[f]);
        if (q.quantity) cells.push({ r, f, q });
      }
      const need = cells.filter((c) => !c.q.unit);
      if (!need.length || d.unit) continue;
      const found = need.map((c) => {
        const v = numbersInText(c.r[c.f])[0];
        const n = v != null ? near(g, v, c.r.word) : null;
        return { c, u: n ? spokenUnit(words, n.from, n.to, v) : null };
      });
      const units = [...new Set(found.filter((x) => x.u).map((x) => x.u.unit))];
      const explicit = [...new Set(cells.filter((c) => c.q.unit).map((c) => c.q.unit))];
      if (units.length === 1 && found.every((x) => x.u) && explicit.every((x) => sameUnit(x, units[0]))) {
        if (!explicit.length) d.unit = units[0];
        else for (const x of found) x.c.r[x.c.f] = `${x.c.r[x.c.f]}${sep(units[0])}${units[0]}`;
        note(g, found.map((x) => x.c.r[x.c.f]).join(' / '), found[0].u);
      } else {
        for (const x of found) if (x.u) { x.c.r[x.c.f] = `${x.c.r[x.c.f]}${sep(x.u.unit)}${x.u.unit}`; note(g, x.c.r[x.c.f], x.u); }
      }
    }
  }
  return notes;
}

export const LOW_PROB = 0.6; // whisper probability below this: the machine is unsure of the number
const HEAR_BEFORE = 1.6; const HEAR_AFTER = 0.9;
/** Numeric values in one text cell, each once, never merging two adjacent numbers ("35, 37" never becomes 3537). */
function cellNumbers(text) {
  const toks = String(text).split(/\s+/).filter(Boolean);
  const seen = new Set(); const out = [];
  for (const x of extractNumbers(toks)) {
    if (x.to === x.from + 1 && /^\d+[,.]?$/.test(toks[x.from]) && /^\d+[,.]?$/.test(toks[x.to]) && !/half/i.test(toks[x.to])) continue;
    if (!seen.has(x.value)) { seen.add(x.value); out.push(x.value); }
  }
  return out;
}

/**
 * Every number printed on a graphic (value, bar/point, table cell, checklist item): {gi, where, value, unit (unit the graphic shows), from, to
 * (speaker's words), span: [a, b] source seconds for a dedicated re-listen}. Number not found near the anchor: from = null.
 */
export function figureList(plan, words) {
  const out = [];
  const add = (gi, g, where, value, unit, ref) => {
    if (!Number.isFinite(value)) return;
    const n = numberWordNear(words, value, ref, Math.min(ref, g.at) - 6, Math.max(ref, g.until) + 8);
    const f = { gi, type: g.type, where, value, unit: unit || '', from: n?.from ?? null, to: n?.to ?? null, estimate: !!g.estimate };
    if (n) f.span = [+Math.max(0, words[n.from].s - HEAR_BEFORE).toFixed(2), +(words[n.to].e + HEAR_AFTER).toFixed(2)];
    out.push(f);
  };
  (plan || []).forEach((g, gi) => {
    const d = g.data;
    if (g.type === 'counter' || g.type === 'price_tag') { add(gi, g, 'value', d.value, d.suffix, g.at); if (d.old != null) add(gi, g, 'old', d.old, d.suffix, g.at); }
    for (const [arr, name] of [[d.items, 'item'], [d.points, 'point']]) {
      if (!Array.isArray(arr) || g.type === 'checklist') continue;
      arr.forEach((it, k) => add(gi, g, `${name} ${k}`, it.value, d.unit, it.word));
    }
    if (g.type === 'spec_table' || g.type === 'compare') {
      (d.rows || []).forEach((r, k) => {
        for (const f of g.type === 'spec_table' ? ['value'] : ['a', 'b']) {
          const q = quantityText(r[f]);
          if (!q.quantity) continue;
          for (const v of cellNumbers(r[f])) add(gi, g, `dòng ${k}${g.type === 'compare' ? ' ' + f : ''}`, v, q.unit || d.unit, r.word);
        }
      });
    }
    if (g.type === 'checklist') (d.items || []).forEach((it, k) => { for (const v of cellNumbers(it.text)) add(gi, g, `ý ${k}`, v, quantityText(it.text).unit, it.word); });
  });
  return out;
}

/**
 * Confidence of each number (figureList). heard: {"a-b": [{text, words:[{w,s,e,p}]}]} = the dedicated re-listen ranges (lumedit hear),
 * possibly empty. A number is "unsure" when: seen only in the re-listen / whisper probability < 0.6; the dedicated re-listen does not produce it;
 * the re-listen gives a different unit ("80%" while the graphic says "80 GPU"); or the graphic unit differs from the unit the speaker put after the number.
 * Returns [{...figure, said, heard, why}] for the unsure numbers.
 */
export function checkFigures(figs, words, heard = {}) {
  const low = [];
  const toks = words.map((w) => w.w);
  for (const f of figs) {
    const why = [];
    let said = ''; let heardText = '';
    if (f.from == null) { if (!f.estimate) why.push('this number is not found where the graphic shows'); } // an estimated number (labelled "estimate") is never said outright
    else {
      said = spanText(words, Math.max(0, f.from - 2), Math.min(words.length - 1, f.to + 2));
      const ws = words.slice(f.from, f.to + 1);
      if (ws.some((w) => w.unsure)) why.push('heard only in the re-listen, the machine is unsure');
      const p = Math.min(...ws.map((w) => (w.p == null ? 1 : w.p)));
      if (p < LOW_PROB) why.push(`the machine is unsure (probability ${p.toFixed(2)})`);
      const spoken = unitAfter(toks, f.to)?.unit || null;
      if (f.unit && spoken && !sameUnit(f.unit, spoken) && unitOf(f.unit)) why.push(`the graphic says "${f.unit}" but the speaker said "${spoken}"`);
      const segs = f.span ? heard[`${f.span[0].toFixed(2)}-${f.span[1].toFixed(2)}`] : null;
      const hw0 = segs ? segs.flatMap((s) => s.words || []) : [];
      if (hw0.length) { // the re-listen produced no words (range too short/music): draw no conclusion
        const hw = hw0;
        heardText = segs.map((s) => s.text).join(' ').trim();
        const nums = extractNumbers(hw.map((w) => w.w));
        const hit = nums.filter((x) => spokenMatch(f.value, [x.value]));
        if (!hit.length) why.push(`the dedicated re-listen did not produce ${fmtVi(f.value)} (heard: "${heardText}")`);
        else {
          const hu = hit.map((x) => unitAfter(hw.map((w) => w.w), x.to)?.unit).find(Boolean) || null;
          const shown = f.unit || spoken;
          if (hu && shown && !sameUnit(hu, shown)) why.push(`the re-listen says "${fmtVi(f.value)}${sep(hu)}${hu}", the graphic says "${fmtVi(f.value)}${sep(shown)}${shown}"`);
          else if (hu && !shown) why.push(`the re-listen has unit "${hu}" that the first pass did not hear`);
        }
      }
    }
    if (why.length) low.push({ ...f, said, heard: heardText, why: why.join('; ') });
  }
  return low;
}

/**
 * Drops unsure numbers from graphics (a dubious number never gets printed): counter/price_tag drops the whole graphic; charts drop the bar/point
 * (fewer than 2 bars / 3 points left → drop it all); tables drop the row (no rows left → drop); checklist drops the item (fewer than 2 left → drop).
 * Returns {plan: the new plan, dropped: ["…"]}.
 */
export function dropLowFigures(plan, low) {
  const dropped = [];
  const byG = new Map();
  for (const f of low) { if (!byG.has(f.gi)) byG.set(f.gi, []); byG.get(f.gi).push(f); }
  const out = [];
  (plan || []).forEach((g, gi) => {
    const fl = byG.get(gi);
    if (!fl) { out.push(g); return; }
    const d = g.data;
    const idxOf = (where) => Number((/(\d+)/.exec(where) || [])[1]);
    const drop = (why) => dropped.push(`${g.type} at word ${g.at}: ${why}`);
    if (g.type === 'counter' || g.type === 'price_tag') {
      if (fl.some((f) => f.where === 'value')) { drop('dropped the whole graphic'); return; }
      delete d.old; out.push(g); drop('dropped the old price'); return;
    }
    const rm = new Set(fl.map((f) => idxOf(f.where)));
    const key = g.type === 'bar_chart' || g.type === 'checklist' ? 'items' : g.type === 'line_chart' ? 'points' : 'rows';
    const min = { bar_chart: 2, line_chart: 3, checklist: 2 }[g.type] ?? 1;
    const left = (d[key] || []).filter((_, k) => !rm.has(k));
    if (left.length < min) { drop('dropped the whole graphic'); return; }
    d[key] = left; drop(`dropped ${rm.size} ${key === 'rows' ? 'rows' : 'items'}`);
    out.push(g);
  });
  return { plan: out, dropped };
}

/** The LLM plans graphics; on error → fix once; still wrong → drop the bad item. */
export async function planGraphics({ words, dropped, style, content, names, callOpencode, parse, log = console.log }) {
  const usable = (i) => !dropped.has(i);
  const spoken = spokenNumbers(words, names);
  let text = ''; let prev = null; const warnings = [];
  for (let round = 1; round <= 2; round++) {
    let checked;
    try {
      const r = await callOpencode(buildGraphicsPrompt({ words, exclude: dropped, style, content, names, errors: prev?.errors, previous: prev ? text.slice(0, 6000) : '' }), { log });
      text = r.text;
      checked = checkGraphics(parse(text), words, usable, spoken, allowedTypes(style));
    } catch (e) { checked = { errors: [`cannot read JSON: ${e.message}`], clean: prev?.clean || [] }; }
    if (!checked.errors.length) return { graphics: checked.clean, rounds: round, warnings, raw: text };
    log(`  graphics round ${round}: ${checked.errors.length} errors: ${checked.errors.slice(0, 3).join('; ')}`);
    prev = checked;
  }
  warnings.push(...prev.errors.map((e) => 'graphics: dropped a bad item: ' + e));
  return { graphics: prev.clean, rounds: 2, warnings, raw: text };
}

// ---- 2. plan (word indices) → graphics[] of the EDL (source seconds) ---------------------------------------------------------
/**
 * plan: validated items (state.graphics). keep: kept spans of the EDL. Items falling into dropped spans (removed by a revise)
 * are dropped. Extended to ≥ MIN_GRAPHIC output seconds when there is room before the next graphic of the same rank; no room → dropped (warning).
 * Returns {graphics, zooms, sfx, warnings}.
 */
/**
 * At the word start, clamp into the kept span containing the word midpoint: kept-span edges follow real silences, so they can be later
 * than the whisper timestamp of the first word by a few dozen ms; graphic/zoom/sfx anchors outside keep get filtered or break the EDL.
 */
export function wordStart(keep, w) {
  const mid = (w.s + w.e) / 2;
  const k = keep.find((x) => mid >= x.start - 1e-6 && mid <= x.end + 1e-6);
  return k ? Math.min(Math.max(w.s, k.start), k.end) : w.s;
}

export function compileGraphics({ plan, words, keep, style }) {
  const warnings = []; const gs = [];
  const byI = new Map(words.map((w) => [w.i, w]));
  const outEnd = outputDuration(keep);
  const items = [...(plan || [])].sort((a, b) => a.at - b.at);
  items.forEach((p, n) => {
    const wa = byI.get(p.at); const wu = byI.get(p.until);
    if (!wa || !wu || !inKeep(keep, (wa.s + wa.e) / 2)) { warnings.push(`graphic ${p.type} at word ${p.at}: the word was dropped, not shown`); return; }
    const t = (i) => { const w = byI.get(i); return +wordStart(keep, w || wa).toFixed(3); };
    const data = JSON.parse(JSON.stringify(p.data));
    for (const arr of [data.items, data.points, data.rows]) if (Array.isArray(arr)) for (const it of arr) { it.at = t(it.word); delete it.word; }
    const a0 = wordStart(keep, wa);
    data.at = +a0.toFixed(3);
    gs.push({ id: `g${n + 1}`, type: p.type, start: +Math.max(0, a0 - 0.05).toFixed(3), end: +(wu.e + HOLD).toFixed(3), estimate: !!p.estimate, data, box: null, face: null, squeeze: null });
  });
  // pinned title (pinFirst): the first title_card shows for the whole clip at the top edge → remove the 14 s cap; other big graphics would overlap it, so drop them
  const pinIdx = style.graphics?.pinFirst ? gs.findIndex((g) => g.type === 'title_card') : -1;
  if (pinIdx >= 0) {
    for (let k = gs.length - 1; k >= 0; k--) {
      if (k !== pinIdx && BIG.has(gs[k].type)) { warnings.push(`graphic ${gs[k].type} at ${gs[k].start.toFixed(2)} s: the title card is pinned for the whole clip, dropped`); gs.splice(k, 1); }
    }
  }
  // output seconds: ≥ 1.5 s; not past the next graphic of the same rank; ≤ 14 s
  const out = [];
  for (let k = 0; k < gs.length; k++) {
    const g = gs[k];
    const o0 = toOutputNearest(keep, g.start);
    if (pinIdx >= 0 && g.type === 'title_card') {
      g.end = +outputToSource(keep, outEnd).toFixed(3); g.data.pin = true;
      g.outStart = +o0.toFixed(3); g.outEnd = +outEnd.toFixed(3);
      out.push(g); continue;
    }
    const next = gs.slice(k + 1).find((x) => BIG.has(x.type) === BIG.has(g.type));
    const limit = Math.min(outEnd, next ? toOutputNearest(keep, next.start) - 0.05 : outEnd);
    let o1 = Math.min(toOutputNearest(keep, g.end), limit, o0 + MAX_GRAPHIC);
    if (o1 - o0 < MIN_GRAPHIC) o1 = Math.min(limit, o0 + MIN_GRAPHIC);
    if (o1 - o0 < MIN_GRAPHIC - 1e-6) { warnings.push(`graphic ${g.type} at ${g.start.toFixed(2)} s: less than ${MIN_GRAPHIC} s before the next graphic, dropped`); continue; }
    g.end = +outputToSource(keep, o1).toFixed(3);
    g.outStart = +o0.toFixed(3); g.outEnd = +o1.toFixed(3);
    out.push(g);
  }
  // light zoom on big-graphic entry, a sound effect on entry
  const gz = style.graphics;
  const zooms = out.filter((g) => BIG.has(g.type) && gz.zoom).map((g) => ({ at: g.data.at, dur: +Math.min(8, Math.max(0.6, Math.min(2.4, g.outEnd - g.outStart))).toFixed(3), scale: gz.zoom, kind: 'push' }));
  const sfx = [];
  for (const g of out) {
    const name = BIG.has(g.type) ? gz.sfxBig : ['price_tag', 'sticker'].includes(g.type) ? gz.sfxStamp : gz.sfxSmall;
    if (name) sfx.push({ at: g.data.at, name, gainDb: gz.sfxGainDb });
    if (g.type === 'checklist' && gz.sfxTick) for (const it of g.data.items) if (it.at > g.data.at + 0.2) sfx.push({ at: it.at, name: gz.sfxTick, gainDb: gz.sfxGainDb - 4 });
  }
  for (const g of out) { delete g.outStart; delete g.outEnd; }
  return { graphics: out, zooms, sfx, warnings };
}

/** Output seconds → source seconds (within keep). */
export function outputToSource(keep, o) {
  let acc = hookDur(keep);
  if (o < acc) return keep.hook.start + Math.max(0, o);
  for (const k of keep) { const d = k.end - k.start; if (o <= acc + d + 1e-9) return k.start + Math.max(0, o - acc); acc += d; }
  return keep[keep.length - 1].end;
}

// ---- 2b. layout away from faces -------------------------------------------------------------------------------------------------
const PAD = 20;
const rectHit = (a, b) => a.x < b[2] && a.x + a.w > b[0] && a.y < b[3] && a.y + a.h > b[1];
const boxHit = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const GOOD_SCALE = 0.8;   // below this, graphic text is hard to read on a phone → squeeze the picture
export const MIN_SCALE = 0.5;
export const MIN_SQUEEZE = 0.62; // smallest squeeze (ratio)
const WIDE_SQUEEZE = 0.62;       // landscape frame: the column beside the face only allows graphics < this → try squeezing
/** Face box after squeezing by k around the point (540, ay). */
export const squeezeBox = (b, q) => (b && q ? [Math.round(OUT.width / 2 + (b[0] - OUT.width / 2) * q.scale), Math.round(q.anchorY + (b[1] - q.anchorY) * q.scale),
  Math.round(OUT.width / 2 + (b[2] - OUT.width / 2) * q.scale), Math.round(q.anchorY + (b[3] - q.anchorY) * q.scale)] : b);

/**
 * Places each graphic: union of face boxes (output) over its whole visible time, pick the largest free band above
 * or below the faces (inside the safe area, above the subtitles), shrink to fit.
 * Too close to a face (free band too narrow, graphic would shrink below 0.8×): SQUEEZE `squeeze` {scale, anchorY} while the graphic shows —
 * lumedit squeezes the whole frame around a point (centre, chin) so the chin stays put, the top of the head moves down, and the gap is filled with the picture
 * itself, blurred and darkened — so the graphic gets readable space without pushing the face below the subtitles.
 * Small graphics showing at the same time share the squeezed face box of the graphic already showing.
 * faces: {step, boxes:[[t,[x0,y0,x1,y1]|null]]}. captionTop: px top edge of the subtitles. Writes g.box, g.face, g.squeeze. Returns warnings.
 */
export const STEP_BAR = { get y() { return Math.round(SAFE.y0 * OUT.height) + 4; }, h: 44 }; // step progress bar (stepTracker): the dot strip at the top edge of the safe area (9:16: y 196)
export function layoutGraphics(graphics, keep, faces, captionTop, { stepTracker = false } = {}) {
  const warnings = [];
  const Y0 = stepTracker ? STEP_BAR.y + STEP_BAR.h + 16 : Math.round(SAFE.y0 * OUT.height) + 8;
  const Y1 = Math.min(captionTop - 24, Math.round(SAFE.y1 * OUT.height));
  const X0 = Math.round(SAFE.x0 * OUT.width); const X1 = Math.round(SAFE.x1 * OUT.width);
  const wide = OUT.width > OUT.height; // 16:9, 4:3: a column beside the face fits
  const placed = [];
  const out = [];
  for (const g of graphics) {
    const o0 = toOutputNearest(keep, g.start); const o1 = toOutputNearest(keep, g.end);
    if (g.data?.pin) {
      // pinned card: fixed at the top edge of the safe area for the whole clip (no per-moment face avoidance; podcast faces are usually centred)
      const { w, h } = baseSize(g); const s = +Math.min(1, (X1 - X0) / w).toFixed(3);
      const box = { x: Math.round(OUT.width / 2 - (w * s) / 2), y: Math.round(SAFE.y0 * OUT.height), w: Math.round(w * s), h: Math.round(h * s), scale: s };
      g.box = box; g.face = null; g.squeeze = null;
      placed.push({ o0, o1, box, squeeze: null });
      out.push(g); continue;
    }
    let fb = null;
    for (const [t, b] of faces?.boxes || []) {
      if (!b || t < o0 - 0.15 || t > o1 + 0.15) continue;
      fb = fb ? [Math.min(fb[0], b[0]), Math.min(fb[1], b[1]), Math.max(fb[2], b[2]), Math.max(fb[3], b[3])] : [...b];
    }
    const face0 = fb ? [Math.max(0, fb[0] - PAD), Math.max(0, fb[1] - PAD), Math.min(OUT.width, fb[2] + PAD), Math.min(OUT.height, fb[3] + PAD)] : null;
    const over = placed.filter((p) => p.o0 < o1 - 1e-3 && p.o1 > o0 + 1e-3);
    const inherited = over.find((p) => p.squeeze)?.squeeze || null;   // a squeezed graphic is showing: the face is already in its new place
    const { w, h } = baseSize(g);
    const fit = (face) => {
      let bands = [[Y0, Y1]];
      const blockers = [];
      if (face && face[2] > X0 && face[0] < X1) blockers.push([face[1], face[3]]);
      for (const p of over) blockers.push([p.box.y - 16, p.box.y + p.box.h + 16]);
      for (const [b0, b1] of blockers) bands = bands.flatMap(([a, b]) => (b1 <= a || b0 >= b ? [[a, b]] : [[a, Math.min(b, b0)], [Math.max(a, b1), b]].filter(([x, y]) => y - x > 40)));
      let best = null;
      for (const [a, b] of bands) {
        const s = Math.min(1, (b - a) / h, (X1 - X0) / w);
        if (!best || s > best.s + 1e-6) best = { a, b, s };
      }
      if (wide) {
        // landscape frame: add the left/right column beside the face (full safe-area height) — faces are usually centred, above/below is too short
        let cols = [[X0, X1]];
        const bx = [];
        if (face && face[3] > Y0 && face[1] < Y1) bx.push([face[0], face[2]]);
        for (const p of over) bx.push([p.box.x - 16, p.box.x + p.box.w + 16]);
        for (const [b0, b1] of bx) cols = cols.flatMap(([a, b]) => (b1 <= a || b0 >= b ? [[a, b]] : [[a, Math.min(b, b0)], [Math.max(a, b1), b]].filter(([x, y]) => y - x > 60)));
        for (const [a, b] of cols) {
          const s = Math.min(1, (b - a) / w, (Y1 - Y0) / h);
          if (!best || s > best.s + 0.02) best = { col: true, a, b, s };
        }
      }
      return best;
    };
    let squeeze = null; let face = squeezeBox(face0, inherited);
    let best = fit(face);
    // landscape frame: the column beside the face first; if too narrow (4:3, big face), squeeze to get room above the head
    if (face0 && (!wide || !best || best.s < WIDE_SQUEEZE) && !inherited && !over.length && (!best || best.s < GOOD_SCALE)) {
      // squeeze around (centre, chin): the head top moves to ay − (ay − top)·k; need head top ≥ Y0 + graphic size
      const ay = Math.min(face0[3], Y1);
      for (const s of wide ? [1, 0.92, 0.85, GOOD_SCALE, 0.72, 0.64] : [1, 0.92, 0.85, GOOD_SCALE]) { // landscape frame is 1080 tall: allow squeezing the graphic further
        const k = (ay - Y0 - s * h - 12) / Math.max(1, ay - face0[1]);
        if (k >= MIN_SQUEEZE && k < 1 && s * w <= X1 - X0) { squeeze = { scale: +Math.min(0.97, k).toFixed(3), anchorY: ay }; break; }
      }
      if (squeeze) { face = squeezeBox(face0, squeeze); best = fit(face); }
    }
    if (!best || best.s < MIN_SCALE) { warnings.push(`graphic ${g.type} at ${o0.toFixed(1)} s: no room away from faces (${best ? 'can only squeeze to ' + best.s.toFixed(2) : 'no free band left'}), dropped`); continue; }
    const s = +best.s.toFixed(3);
    const bw = Math.round(w * s); const bh = Math.round(h * s);
    // band above the face: stick to its bottom (near the face); band below: stick to its top; no face: centre of the band
    let y; let x = Math.round(OUT.width / 2 - bw / 2);
    if (best.col) {
      // column beside the face: stick to the face side (left column → its right edge, right column → its left edge), centred vertically in the safe area
      x = face && best.b <= face[0] + 1 ? Math.round(best.b - bw) : face && best.a >= face[2] - 1 ? Math.round(best.a) : Math.round((best.a + best.b - bw) / 2);
      y = Math.round(Math.max(Y0, Math.min(Y1 - bh, (Y0 + Y1 - bh) / 2)));
    } else if (face && best.b <= face[1] + 1) y = Math.round(best.b - bh);
    else if (face && best.a >= face[3] - 1) y = Math.round(best.a);
    else y = Math.round((best.a + best.b - bh) / 2);
    const box = { x, y, w: bw, h: bh, scale: s };
    g.box = box; g.face = face; g.squeeze = squeeze;
    placed.push({ o0, o1, box, squeeze: squeeze || inherited });
    out.push(g);
  }
  graphics.length = 0; graphics.push(...out);
  return warnings;
}

/** Validates the EDL graphics layer (called from validateEdl). */
export function graphicsErrors(edl) {
  const errs = []; const add = (p, m) => errs.push({ code: 'graphic', path: p, msg: m });
  const keep = timelineOf(edl); const gs = edl.graphics || [];
  const X0 = SAFE.x0 * OUT.width - 1; const X1 = SAFE.x1 * OUT.width + 1; const Y0 = SAFE.y0 * OUT.height - 1; const Y1 = SAFE.y1 * OUT.height + 1;
  const T = gs.map((g) => [toOutputNearest(keep, g.start), toOutputNearest(keep, g.end)]);
  gs.forEach((g, i) => {
    const p = `graphics.${i}`;
    if (!inKeep(keep, g.data.at ?? g.start)) add(p, `graphic ${g.type} at ${g.start} s falls into a dropped span`);
    if (T[i][1] - T[i][0] < MIN_GRAPHIC - 1e-3) add(p, `graphic ${g.type} shows only ${(T[i][1] - T[i][0]).toFixed(2)} s (< ${MIN_GRAPHIC} s)`);
    if (!g.box) { add(p, `graphic ${g.type} has no position`); return; }
    const b = g.box;
    if (b.x < X0 || b.x + b.w > X1 || b.y < Y0 || b.y + b.h > Y1) add(p, `graphic ${g.type} overflows the safe area (${b.x},${b.y} ${b.w}×${b.h})`);
    if (g.face && rectHit(b, g.face)) add(p, `graphic ${g.type} covers a face`);
    for (let k = 0; k < i; k++) {
      const o = gs[k];
      if (!(T[k][0] < T[i][1] - 1e-3 && T[k][1] > T[i][0] + 1e-3)) continue;
      if (BIG.has(o.type) && BIG.has(g.type)) add(p, `2 big graphics at the same time (${o.type} and ${g.type})`);
      if (o.squeeze && g.squeeze) add(p, `2 graphics squeezed at the same time (${o.type} and ${g.type})`);
      if (o.box && boxHit(o.box, b)) add(p, `graphic ${g.type} covers ${o.type}`);
    }
  });
  return errs;
}

// ---- 3. drawing (HyperFrames, render(t) pure) -------------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const decimalsOf = (v) => (Number.isInteger(v) ? 0 : Math.min(2, (String(v).split('.')[1] || '').length));

/** Static HTML of one graphic (base size). Motion is applied by GFX_RUNTIME as a function of t. */
function graphicHtml(g, k) {
  const d = g.data; const { w, h } = baseSize(g);
  const est = g.estimate ? '<div class="est">estimate</div>' : '';
  const htxt = (d.title || '') + (d.unit ? ` · ${d.unit}` : '');
  const head = d.title || d.unit ? `<div class="hdr" style="font-size:${fitSize(htxt, w - 220, 40, 24) || 24}px">${esc(d.title || '')}${d.unit ? `<span class="u">${d.title ? ' · ' : ''}${esc(d.unit)}</span>` : ''}</div>` : '';
  const inner = w - 64;
  let body = '';
  switch (g.type) {
    case 'counter': {
      const big = fitSize(`${d.prefix}${fmtVi(d.value)}${d.suffix ? ' ' + d.suffix : ''}`, inner, 112, 48);
      body = `${d.label ? `<div class="lbl">${esc(d.label)}</div>` : ''}<div class="num big" style="font-size:${big || 48}px"><span>${esc(d.prefix)}</span><span class="v" data-v="${d.value}" data-dec="${decimalsOf(d.value)}">${fmtVi(d.value)}</span>${d.suffix ? `<span class="suf">${/^[%°]/.test(d.suffix) ? "" : " "}${esc(d.suffix)}</span>` : ''}</div>`;
      break;
    }
    case 'price_tag': {
      const big = fitSize(`${d.prefix}${fmtVi(d.value)} ${d.suffix}`, inner - 40, 104, 44);
      body = `<div class="tag">${d.label ? `<div class="lbl dark">${esc(d.label)}</div>` : ''}${d.old != null ? `<div class="old num">${fmtVi(d.old)} ${esc(d.suffix)}</div>` : ''}<div class="num big dark" style="font-size:${big || 44}px">${esc(d.prefix)}${fmtVi(d.value)}<span class="suf">${/^[%°]/.test(d.suffix) ? "" : " "}${esc(d.suffix)}</span></div><div class="hole"></div></div>`;
      break;
    }
    case 'sticker': body = `<div class="stk" style="font-size:${fitSize(d.text.toUpperCase(), w - 70, 62, 36, { upper: true }) || 36}px">${esc(d.text.toUpperCase())}</div>`; break;
    case 'title_card': body = `<div class="bar"></div>${d.kicker ? `<div class="kick">${esc(d.kicker)}</div>` : ''}<div class="ttl" style="font-size:${fitSize(d.title, inner - 30, 70, 40, { lines: 1 }) || 40}px">${esc(d.title)}</div>`; break;
    case 'bar_chart': {
      const n = d.items.length; const gap = 28; const cw = Math.floor((inner - gap * (n - 1)) / n);
      const maxV = Math.max(...d.items.map((x) => Math.abs(x.value))) || 1;
      const hiIdx = d.items.some((x) => x.hi) ? null : d.items.findIndex((x) => x.value === Math.max(...d.items.map((y) => y.value)));
      body = `${head}<div class="bars">${d.items.map((it, j) => {
        const vs = `${fmtVi(it.value)}`;
        return `<div class="col" style="width:${cw}px"><div class="bv num" style="font-size:${fitSize(vs + (d.unit ? ' ' : ''), cw, 40, 22) || 22}px"><span class="v" data-v="${it.value}" data-dec="${decimalsOf(it.value)}">${vs}</span></div>`
          + `<div class="bt"><div class="bf${it.hi || j === hiIdx ? ' acc' : ''}" data-h="${Math.round(256 * Math.abs(it.value) / maxV)}"></div></div>`
          + `<div class="bl" style="font-size:${fitSize(it.label, cw, 28, 18, { lines: 2 }) || 18}px">${esc(it.label)}</div></div>`;
      }).join('')}</div>`;
      break;
    }
    case 'line_chart': {
      const P = d.points; const cw = inner; const ch = 270; const vals = P.map((p) => p.value);
      const lo = Math.min(...vals); const hi = Math.max(...vals); const pad = (hi - lo) * 0.18 || Math.abs(hi) * 0.1 || 1;
      const y = (v) => Math.round(30 + (ch - 50) * (1 - (v - (lo - pad)) / ((hi + pad) - (lo - pad))));
      const x = (j) => Math.round(72 + (cw - 144) * (P.length === 1 ? 0.5 : j / (P.length - 1)));
      g._pts = P.map((p, j) => [x(j), y(p.value)]);
      body = `${head}<svg class="lc" width="${cw}" height="${ch + 70}" viewBox="0 0 ${cw} ${ch + 70}">
        ${[0, 1, 2, 3].map((q) => `<line x1="0" x2="${cw}" y1="${30 + q * (ch - 50) / 3}" y2="${30 + q * (ch - 50) / 3}" class="grid"/>`).join('')}
        <path class="area" d=""/><path class="line" d=""/>
        ${P.map((p, j) => `<g class="pt" data-j="${j}"><circle cx="${x(j)}" cy="${y(p.value)}" r="11"/><text class="pv num" x="${x(j)}" y="${y(p.value) - 24}" text-anchor="middle">${fmtVi(p.value)}</text><text class="px" x="${x(j)}" y="${ch + 52}" text-anchor="middle">${esc(p.label)}</text></g>`).join('')}
      </svg>`;
      break;
    }
    case 'compare': body = `${head}<div class="cmp-h"><div class="cn" style="font-size:${fitSize(d.a, 290, 38, 22) || 22}px">${esc(d.a)}</div><div class="vs">VS</div><div class="cn" style="font-size:${fitSize(d.b, 290, 38, 22) || 22}px">${esc(d.b)}</div></div>`
      + d.rows.map((r) => `<div class="row cmp"><div class="ca num${r.winner === 'a' ? ' win' : ''}" style="font-size:${fitSize(r.a, 280, 36, 20) || 20}px">${esc(r.a)}</div><div class="cl" style="font-size:${fitSize(r.label, 200, 25, 16) || 16}px">${esc(r.label)}</div><div class="cb num${r.winner === 'b' ? ' win' : ''}" style="font-size:${fitSize(r.b, 280, 36, 20) || 20}px">${esc(r.b)}</div></div>`).join('');
      break;
    case 'spec_table': body = head + d.rows.map((r) => `<div class="row spec"><div class="sl" style="font-size:${fitSize(r.label, 360, 30, 18) || 18}px">${esc(r.label)}</div><div class="sv num" style="font-size:${fitSize(r.value, 380, 38, 20) || 20}px">${esc(r.value)}</div></div>`).join(''); break;
    case 'checklist': body = head + d.items.map((r) => `<div class="row chk"><svg class="cb" width="52" height="52" viewBox="0 0 52 52"><rect x="3" y="3" width="46" height="46" rx="12"/><path class="${r.ok ? 'tick' : 'cross'}" d="${r.ok ? 'M14 27 L23 36 L39 17' : 'M16 16 L36 36 M36 16 L16 36'}"/></svg><div class="ct" style="font-size:${fitSize(r.text, inner - 90, 32, 20) || 20}px">${esc(r.text)}</div></div>`).join(''); break;
    default: break;
  }
  const b = g.box;
  const solid = ['price_tag', 'sticker'].includes(g.type);
  return `<div class="gw" id="g${k}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px${d.pin ? ';transform-origin:50% 0' : ''}"><div class="g ${g.type}${solid ? ' solid' : ''}" style="width:${w}px;height:${h}px;transform:scale(${b.scale})">${est}${body}</div></div>`;
}

/** What gets injected into the subtitle scene: {css, html, data, runtime}. look.accent = the single accent colour. */
/** title_card cards with kicker "STEP n" (tutorial style) → output anchor per step, in order. */
export function stepTimes(edl) {
  const keep = timelineOf(edl);
  return (edl.graphics || []).filter((g) => g.type === 'title_card' && /^step\s*\d+/iu.test(String(g.data?.kicker || '').normalize('NFC').toLowerCase().trim()))
    .map((g) => +toOutputNearest(keep, g.start).toFixed(3)).sort((a, b) => a - b);
}

export const DEFAULT_ACCENT = '#FCE802';
/** V7: the accent goes straight into CSS → only accept #RRGGBB, fall back to the default colour otherwise. */
export function safeAccent(v) {
  return typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v) ? v : DEFAULT_ACCENT;
}

export function graphicsScene(edl, { accent: accentIn = DEFAULT_ACCENT, stepTracker = false, dur = null } = {}) {
  const accent = safeAccent(accentIn);
  const gs = edl.graphics || [];
  const keep = timelineOf(edl);
  const st = stepTracker ? stepTimes(edl) : [];
  const steps = st.length >= 2 ? { t: st, end: +(dur ?? outputDuration(keep)).toFixed(3) } : null;
  const stepHtml = steps ? `<div id="stepbar" style="top:${STEP_BAR.y}px;height:${STEP_BAR.h}px">${st.map((_, k) => `${k ? '<i class="sl"></i>' : ''}<div class="sd" id="sd${k}"><span>${k + 1}</span><svg viewBox="0 0 40 40"><path d="M11 21 l6 6 l12 -13"/></svg></div>`).join('')}</div>` : '';
  const html = gs.map((g, k) => graphicHtml(g, k)).join('\n  ') + stepHtml;
  const data = gs.map((g) => {
    const tt = (s) => +toOutputNearest(keep, s).toFixed(3);
    const d = g.data;
    const items = (d.items || d.points || d.rows || []).map((it) => tt(it.at));
    const pts = g._pts || null; delete g._pts;
    return { type: g.type, t0: tt(g.start), t1: tt(g.end), at: tt(d.at ?? g.start), items, pts, pin: !!d.pin };
  });
  const css = `
  .gw { position:absolute; visibility:hidden; opacity:0; transform-origin:50% 50%; }
  .g { position:absolute; left:0; top:0; transform-origin:0 0; box-sizing:border-box; padding:30px 32px; border-radius:38px; color:#fff;
       font-family:'Be Vietnam Pro', sans-serif; font-weight:700; overflow:hidden;
       background:linear-gradient(160deg, rgba(34,38,48,.80), rgba(10,12,17,.74)); border:2px solid rgba(255,255,255,.14);
       box-shadow:0 22px 60px rgba(0,0,0,.38), inset 0 1px 0 rgba(255,255,255,.16); }
  .g.solid { background:none; border:none; box-shadow:none; padding:0; overflow:visible; }
  .num { font-family:'Manrope', sans-serif; font-weight:800; font-variant-numeric:tabular-nums; letter-spacing:-0.01em; }
  .est { position:absolute; right:26px; top:22px; font-size:22px; font-weight:600; padding:4px 14px; border-radius:99px; border:1.5px solid ${accent}; color:${accent}; }
  .hdr { font-weight:800; line-height:1.15; height:${HDR - 30}px; white-space:nowrap; padding-right:150px; }
  .lbl { font-size:32px; font-weight:600; opacity:.78; white-space:nowrap; margin-bottom:6px; }
  .lbl.dark, .num.dark { color:#111; opacity:1; }
  .big { line-height:1.08; white-space:nowrap; color:#fff; }
  .big .suf, .suf { color:${accent}; font-size:.52em; font-weight:800; }
  .counter .big .v { color:${accent}; }
  .hdr .u { color:${accent}; font-weight:700; font-size:.8em; }
  .bars { display:flex; gap:28px; align-items:flex-end; height:380px; }
  .col { display:flex; flex-direction:column; align-items:center; height:380px; justify-content:flex-end; }
  .bv { height:52px; line-height:52px; white-space:nowrap; }
  .bt { width:100%; display:flex; align-items:flex-end; }
  .bf { width:100%; height:0; border-radius:16px 16px 6px 6px; background:rgba(255,255,255,.34); }
  .bf.acc { background:${accent}; box-shadow:0 0 30px ${accent}55; }
  .bl { height:70px; box-sizing:border-box; padding-top:10px; text-align:center; line-height:1.15; font-weight:600; opacity:.9; }
  .lc .grid { stroke:rgba(255,255,255,.10); stroke-width:2; }
  .lc .line { fill:none; stroke:${accent}; stroke-width:7; stroke-linecap:round; stroke-linejoin:round; }
  .lc .area { fill:${accent}; opacity:.14; stroke:none; }
  .lc circle { fill:#11141b; stroke:${accent}; stroke-width:6; }
  .lc .pv { fill:#fff; font-size:30px; } .lc .px { fill:rgba(255,255,255,.72); font-size:24px; font-family:'Be Vietnam Pro'; font-weight:600; }
  .row { display:flex; align-items:center; box-sizing:border-box; }
  .cmp-h { display:flex; align-items:center; height:96px; margin-bottom:14px; border-bottom:2px solid rgba(255,255,255,.12); }
  .cmp-h .cn { width:300px; text-align:center; font-weight:800; white-space:nowrap; }
  .cmp-h .vs { width:176px; text-align:center; font-weight:800; font-size:30px; color:#111; }
  .cmp-h .vs { background:${accent}; border-radius:99px; height:54px; line-height:54px; width:96px; margin:0 40px; }
  .row.cmp { height:92px; }
  .cmp .ca, .cmp .cb { width:300px; text-align:center; white-space:nowrap; }
  .cmp .cl { width:176px; text-align:center; opacity:.68; font-weight:600; line-height:1.15; }
  .cmp .win { color:${accent}; }
  .row.spec { height:84px; justify-content:space-between; border-bottom:2px solid rgba(255,255,255,.09); padding-left:20px; position:relative; }
  .row.spec::before { content:''; position:absolute; left:0; top:24px; bottom:24px; width:6px; border-radius:4px; background:${accent}; }
  .spec .sl { opacity:.72; font-weight:600; white-space:nowrap; } .spec .sv { white-space:nowrap; }
  .row.chk { height:88px; gap:24px; }
  .chk .cb rect { fill:rgba(255,255,255,.08); stroke:rgba(255,255,255,.35); stroke-width:3; }
  .chk .cb path { fill:none; stroke-width:7; stroke-linecap:round; stroke-linejoin:round; }
  .chk .cb .tick { stroke:${accent}; } .chk .cb .cross { stroke:rgba(255,255,255,.55); }
  .chk .ct { font-weight:600; white-space:nowrap; }
  .g.title_card { display:flex; flex-direction:column; justify-content:center; }
  .title_card .bar { position:absolute; left:0; top:0; bottom:0; width:14px; background:${accent}; }
  .title_card .kick { color:${accent}; font-size:30px; font-weight:800; letter-spacing:.06em; text-transform:uppercase; margin:0 0 10px 16px; }
  .title_card .ttl { font-weight:800; line-height:1.12; margin-left:16px; white-space:nowrap; }
  .tag { position:relative; background:${accent}; border-radius:30px 30px 30px 30px; padding:26px 36px 26px 76px; box-shadow:0 18px 44px rgba(0,0,0,.40); }
  .tag .hole { position:absolute; left:26px; top:50%; width:26px; height:26px; margin-top:-13px; border-radius:50%; background:rgba(0,0,0,.55); }
  .tag .old { color:#111; opacity:.6; font-size:36px; text-decoration:line-through; text-decoration-thickness:4px; }
  .tag .suf { color:#111; }
  .stk { display:inline-block; background:${accent}; color:#111; font-weight:800; padding:22px 36px; border-radius:22px; white-space:nowrap; line-height:1.1; box-shadow:0 16px 40px rgba(0,0,0,.42); border:5px solid #111; }`;
  const stepCss = steps ? `
  #stepbar { position:absolute; left:0; width:${OUT.width}px; display:flex; align-items:center; justify-content:center; gap:0; opacity:0; }
  #stepbar .sd { position:relative; width:${STEP_BAR.h}px; height:${STEP_BAR.h}px; border-radius:50%; box-sizing:border-box; border:3px solid rgba(255,255,255,.55);
    background:rgba(10,12,17,.55); color:#fff; font:800 22px/38px 'Be Vietnam Pro', sans-serif; text-align:center; }
  #stepbar .sd.on { background:${accent}; border-color:${accent}; color:#111; box-shadow:0 0 18px ${accent}88; }
  #stepbar .sd svg { position:absolute; left:0; top:0; width:100%; height:100%; opacity:0; }
  #stepbar .sd path { fill:none; stroke:#111; stroke-width:5; stroke-linecap:round; stroke-linejoin:round; stroke-dasharray:30; stroke-dashoffset:30; }
  #stepbar .sl { display:block; width:34px; height:4px; border-radius:2px; background:rgba(255,255,255,.35); }
  #stepbar .sl.on { background:${accent}; }` : '';
  return { css: css + stepCss, html, data, steps };
}

/** Draw function running in the page: G = graphicsScene().data. Pure as a function of t. */
export const GFX_RUNTIME = String.raw`
function gfxRender(t, G) {
  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var prog = function (t, a, d) { return clamp((t - a) / d); };
  var outCubic = function (x) { return 1 - Math.pow(1 - x, 3); };
  var outBack = function (x) { var c = 1.9, c3 = c + 1; return 1 + c3 * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
  var fmt = function (v, dec) { var s = Math.abs(v).toFixed(dec).split('.'); return (v < 0 ? '\u2212' : '') + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (s[1] ? ',' + s[1] : ''); };
  for (var k = 0; k < G.length; k++) {
    var g = G[k], el = document.getElementById('g' + k);
    if (!(t >= g.t0 && t < g.t1)) { el.style.visibility = 'hidden'; el.style.opacity = 0; continue; }
    el.style.visibility = 'visible';
    var u = t - g.t0, stamp = g.type === 'price_tag' || g.type === 'sticker';
    var a = Math.min(prog(t, g.t0, 0.15), clamp((g.t1 - t) / ${LEAVE}));
    var s, rot = 0;
    if (stamp) { var q = prog(t, g.t0, 0.26); s = q < 1 ? 1.65 - 0.65 * outCubic(q) - Math.sin(q * Math.PI) * 0.04 : 1; rot = g.type === 'sticker' ? -5 : -3; }
    else s = 0.86 + 0.14 * outBack(prog(t, g.t0, ${ENTER}));
    s *= 1 - 0.04 * (1 - clamp((g.t1 - t) / ${LEAVE}));
    if (g.pin) s *= 1 - 0.2 * outCubic(prog(t, g.t0 + 3, 0.4)); // pinned card: full size for 3 s, then shrinks to 0.8
    el.style.opacity = a;
    el.style.transform = 'scale(' + s.toFixed(4) + ') rotate(' + rot + 'deg)';
    var vs = el.querySelectorAll('.v');
    if (g.type === 'counter') {
      var v = vs[0], k1 = outCubic(prog(t, g.at, 0.9));
      v.textContent = fmt(Number(v.dataset.v) * k1, Number(v.dataset.dec));
    }
    if (g.type === 'bar_chart') {
      var bf = el.querySelectorAll('.bf'), bl = el.querySelectorAll('.bl'), bv = el.querySelectorAll('.bv');
      for (var j = 0; j < bf.length; j++) {
        var kb = prog(t, g.items[j], 0.55), e = kb > 0 ? outBack(kb) : 0;
        bf[j].style.height = Math.max(0, Number(bf[j].dataset.h) * e).toFixed(1) + 'px';
        bv[j].style.opacity = prog(t, g.items[j] + 0.1, 0.2); bl[j].style.opacity = 0.35 + 0.65 * prog(t, g.items[j], 0.2);
        vs[j].textContent = fmt(Number(vs[j].dataset.v) * outCubic(kb), Number(vs[j].dataset.dec));
      }
    }
    if (g.type === 'compare' || g.type === 'spec_table' || g.type === 'checklist') {
      var rows = el.querySelectorAll('.row');
      for (var r = 0; r < rows.length; r++) {
        var kr = outCubic(prog(t, g.items[r], 0.32));
        rows[r].style.opacity = kr; rows[r].style.transform = 'translateY(' + ((1 - kr) * 26).toFixed(1) + 'px)';
        if (g.type === 'checklist') {
          var p = rows[r].querySelector('path'), kt = prog(t, g.items[r] + 0.12, 0.28);
          p.style.strokeDasharray = 80; p.style.strokeDashoffset = (80 * (1 - outCubic(kt))).toFixed(1);
        }
        if (g.type === 'compare') { var w = rows[r].querySelectorAll('.win'); for (var x = 0; x < w.length; x++) w[x].style.transform = 'scale(' + (1 + 0.12 * Math.sin(Math.PI * prog(t, g.items[r] + 0.3, 0.3))).toFixed(3) + ')'; }
      }
    }
    if (g.type === 'line_chart') {
      var P = g.pts, d = '', ar = '', last = null, base = 270 - 20;
      for (var i = 0; i < P.length; i++) {
        var kp = prog(t, g.items[i], 0.45);
        var pt = el.querySelector('.pt[data-j="' + i + '"]');
        if (kp <= 0) { pt.style.opacity = 0; continue; }
        var px = P[i][0], py = P[i][1];
        if (last) { var e2 = outCubic(kp); px = last[0] + (P[i][0] - last[0]) * e2; py = last[1] + (P[i][1] - last[1]) * e2; }
        d += (d ? ' L' : 'M') + px.toFixed(1) + ' ' + py.toFixed(1);
        ar += (ar ? ' L' : 'M') + px.toFixed(1) + ' ' + (ar ? py.toFixed(1) : base + ' L' + px.toFixed(1) + ' ' + py.toFixed(1));
        last = [px, py];
        pt.style.opacity = prog(t, g.items[i] + 0.3, 0.15);
        if (kp < 1) break;
      }
      el.querySelector('.line').setAttribute('d', d);
      el.querySelector('.area').setAttribute('d', last ? ar + ' L' + last[0].toFixed(1) + ' ' + base + ' Z' : '');
    }
    if (g.type === 'title_card') {
      var kc = outCubic(prog(t, g.t0, 0.45));
      el.querySelector('.bar').style.transform = 'scaleY(' + kc.toFixed(3) + ')';
      el.querySelector('.ttl').style.transform = 'translateX(' + (-(1 - kc) * 40).toFixed(1) + 'px)';
    }
  }
}
function stepsRender(t, S) {
  if (!S) return;
  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var bar = document.getElementById('stepbar');
  bar.style.opacity = clamp(t / 0.3) * clamp((S.end - t) / 0.25);
  var n = S.t.length, links = bar.querySelectorAll('.sl');
  for (var k = 0; k < n; k++) {
    var el = document.getElementById('sd' + k);
    var on = t >= S.t[k], doneAt = k + 1 < n ? S.t[k + 1] : S.end - 0.6, done = t >= doneAt;
    el.className = 'sd' + (on ? ' on' : '');
    var u = clamp((t - S.t[k]) / 0.25), pop = on ? 1 + 0.25 * Math.sin(Math.PI * u) : 1;
    el.style.transform = 'scale(' + pop.toFixed(3) + ')';
    var svg = el.querySelector('svg'), num = el.querySelector('span'), kt = clamp((t - doneAt) / 0.25);
    svg.style.opacity = done ? 1 : 0; num.style.opacity = done ? 0 : 1;
    el.querySelector('path').style.strokeDashoffset = (30 * (1 - kt)).toFixed(1);
    if (k) links[k - 1].className = 'sl' + (on ? ' on' : '');
  }
}`;

/** Number highlight for subtitles: words with digits, plus the unit/multiplier right after the digits. */
const UNIT_AFTER = new Set(['k', 'm', 'b', 'thousand', 'million', 'billion', 'trillion', 'half', '%', 'percent', 'fps', 'gb', 'w', 'mhz', 'ghz', 'kg', 'km', 'ms', '$', 'usd', 'eur']);
export function numberHighlights(capWords) {
  const out = [];
  capWords.forEach((w, k) => {
    if (/\d/.test(w.w)) out.push(w.i);
    else if (k && /\d/.test(capWords[k - 1].w) && UNIT_AFTER.has(key(w.w))) out.push(w.i);
  });
  return out;
}

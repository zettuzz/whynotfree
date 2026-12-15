// The LLM makes a semantic proposal (what to drop, which words to highlight, where to zoom/sfx, spelling fixes) → code builds the EDL.
// The LLM only decides MEANING by word index; every timestamp, cut-edge padding, silence and zoom density is the code's job (compileEdl).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findOpencode, runOpencode } from '../generator/opencode.mjs';
import { MODEL_IDS } from '../generator/config.mjs';
import { ROOT } from './env.mjs';
import { EDL_VERSION, OUT, REMOVE_REASONS, toOutput, outputDuration, timelineOf, hookDur } from './edl.mjs';
import { compileGraphics, numberHighlights, wordStart } from './graphics.mjs';
import { soundOf, cutAfter, cutBefore, TAIL_Q, LEAD_Q } from './sound.mjs';
import crypto from 'node:crypto';
import { resolveEditStyle, listEditStyleRefs, wrapUntrusted } from '../packs/registry.mjs';
import { lintEditStyle } from '../packs/lint.mjs';

export const STYLES_DIR = path.join(ROOT, 'edit-styles');
const LLM_TIMEOUT_MS = 6 * 60 * 1000;

// ---- edit style card -------------------------------------------------------------------------------------------
/** edit-styles/<id>.md: the ```---json … ---``` block at the top is a versioned preset; the rest is guidance for the LLM.
 *  id = reference: a built-in edit style ("sach-gon") or a pack item ("author.pack/slug", via packs/registry.mjs). */
export function loadStyle(id) {
  const r = resolveEditStyle(id);
  if (!r) throw new Error(`no such edit style "${id}" (available: ${listStyles().join(', ')})`);
  const file = r.file;
  if (r.source !== 'builtin') {
    // pack edit style: validated preset + clamped to the schema (L7), guidance wrapped as untrusted data (L5)
    const lint = lintEditStyle(fs.readFileSync(file), { slug: r.slug });
    if (lint.errors.length) throw new Error(`edit style "${id}" failed validation: ${lint.errors[0]}`);
    return { ...lint.preset, id: r.ref, guide: wrapUntrusted(lint.guide, crypto.randomBytes(8).toString('hex'), 'EDIT STYLE GUIDANCE'), file, source: r.source };
  }
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---json\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) throw new Error(`${file}: missing the ---json block at the top`);
  const preset = JSON.parse(m[1]);
  if (preset.id !== id) throw new Error(`${file}: id trong preset là "${preset.id}"`);
  return { ...preset, guide: m[2].trim(), file };
}
export function listStyles() {
  return listEditStyleRefs();
}

// ---- transcript cho LLM ------------------------------------------------------------------------------------------
const key = (w) => w.toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

/** Merges confident words + "unsure" words (second listen) into one time-ordered, indexed sequence. */
export function wordList(analysis) {
  // p: whisper probability for the word (second-listen words have none); why: why the word is "unsure"
  const all = analysis.words.map((w) => ({ w: w.w, s: w.s, e: w.e, unsure: false, p: w.p ?? null }))
    .concat((analysis.unsure || []).map((w) => ({ w: w.w, s: w.s, e: w.e, unsure: true, p: null, why: w.why || '' })));
  all.sort((a, b) => a.s - b.s || a.e - b.e);
  // whisper splits "50.000" into "50" + ".000": merge them into one word
  const merged = [];
  for (const w of all) {
    const prev = merged[merged.length - 1];
    if (prev && !prev.unsure && !w.unsure && /^[.,]\d{3}/.test(w.w) && /\d$/.test(prev.w)) {
      prev.w += w.w; prev.e = Math.max(prev.e, w.e);
      if (w.p != null) prev.p = prev.p == null ? w.p : Math.min(prev.p, w.p);
    } else merged.push({ ...w });
  }
  return merged.map((w, i) => ({ ...w, i }));
}

function transcriptText(words, exclude = null) {
  const lines = []; let line = []; let skipped = false;
  const flush = () => { if (line.length) { lines.push(line.join(' ')); line = []; } };
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (exclude?.has(w.i)) { if (!skipped) { flush(); lines.push('… (span not used in the short, dropped) …'); skipped = true; } continue; }
    skipped = false;
    if (!line.length) line.push(`(${w.s.toFixed(2)}s)`);
    line.push(`[${w.i}]${w.w}${w.unsure ? '?' : ''}`);
    const nx = words[k + 1];
    const gap = nx && !exclude?.has(nx.i) ? nx.s - w.e : 0;
    if (gap >= 0.6) { flush(); lines.push(`… silence ${gap.toFixed(1)} s …`); }
    else if (/[.?!]$/.test(w.w) || line.length > 16) flush();
  }
  flush();
  return lines.join('\n');
}

/** Extra prompt text for styles with a hook line / hook text / quote (the engine supports these fields). */
function extraFields(style) {
  const f = []; const rules = [];
  if (style.hook?.pullToFront) {
    f.push(`  "hook": {"from": <i>, "to": <i>}`);
    rules.push(`- "hook": the hook line from the style card (first word..last word, both included), one complete sentence, ≤ ${style.hook.maxSec} seconds by timestamp, NOT inside "drop". Code moves it to the start of the output${style.hook.repeatInPlace ? ' and then plays the clip from the beginning (the line stays where it was)' : ' and removes it from its old spot'}${style.hook.flash ? ', inserting a white flash' : ''}${style.hook.sfx ? ` + "${style.hook.sfx}" (do not add "${style.hook.sfx}" to "sfx" yourself)` : ''}. Pick a sentence AFTER the opening line of the kept part (a line already at the start is pointless to move, it would be heard twice); only when no punchy sentence exists, pick the first one. No need to write HOOK in notes.`);
  }
  if (style.hook?.text) {
    f.push(`  "hookText": "<hook text ≤ ${style.hook.text.maxChars} characters, 1–2 highlighted words inside *…*>"`);
    rules.push(`- "hookText": big hook text shown for the first 0–${style.hook.text.until} seconds (drawn by code, not a subtitle): the benefit/result of the tip, condensed from the speaker's own words, e.g. "DONE IN *3 SECONDS*". With this hook text you do NOT need a title_card as the hook.`);
  }
  if (style.look?.quote) {
    f.push(`  "quote": {"from": <i>, "to": <i>}`);
    rules.push('- "quote": the closing line shown as a big quote in the middle of the frame (code turns off normal subtitles, darkens + blurs the video): one complete thought of 6–25 words, not inside "drop", with no word dropped inside it. No need to highlight the whole line, no need to write QUOTE in notes.');
  }
  return { fields: f.length ? ',\n' + f.join(',\n') : '', rules: rules.join('\n') };
}

export function buildPrompt({ words, style, content, names, duration, errors, previous, exclude, extra }) {
  const sfx = style.sfxNames.join(', ');
  const ex = extraFields(style);
  return `You are a short-video editor. The user's own footage, speaking to camera, ${duration.toFixed(1)} seconds long.
Task: read the transcript (each word indexed) and decide per the EDIT STYLE CARD: what to drop, which words to highlight, where to zoom and place sound effects, which misheard words to fix.
Return ONE JSON block only, no explanation outside the JSON.

# EDIT STYLE CARD: ${style.name} (${style.id})
${style.guide}

# User instructions
${content?.trim() || '(none)'}

# Correct proper names / terms (user-declared)
${namesText(names)}

# Transcript (machine-heard, may misspell; [i] is the word index; words marked "?" were heard again but are unsure, usually retakes or stumbles)
${transcriptText(words, exclude)}

# Return format
{
  "drop": [{"from": <i>, "to": <i>, "reason": "retake|false-start|filler|aside", "why": "<short>"}],
  "highlights": [<i>, ...],
  "zooms": [<i>, ...],
  "sfx": [{"word": <i>, "name": "<one of: ${sfx}>"}],
  "fixes": [{"word": <i>, "text": "<correct word>"}],
  "notes": "<1–2 sentences: what was dropped, why>"${ex.fields}
}
Rules:
- "drop" is consecutive word ranges [from..to] (both ends included) to remove WITH BOTH SOUND AND PICTURE. Retakes: drop the earlier take (including the half-spoken part), keep the last one. No overlaps. "filler" only for standalone filler words (uh, um, er…).
- Do NOT use "drop" to fix words: when a proper name was split into 2 words (e.g. "louis feen"), keep the sound and use "fixes": first word → the correct name, second word → "" (hidden from subtitles).
- No need to list silences: the code shrinks them. Never drop more than half the words.
- "highlights", "zooms", "sfx", "fixes" only use words NOT dropped. Zoom by the style card's density (${style.zoom.perMinute[0]}–${style.zoom.perMinute[1]} per minute, ≥ ${style.zoom.minGap} seconds apart).
- "fixes" (text "" = hide that word from subtitles, keep the sound): ONLY fix words the machine clearly misheard: meaningless words in a sentence, or proper names/terms the user declared. A word that already makes sense (even if you think the speaker meant another one) is LEFT AS IS — a wrong fix is worse than none. One entry: 1 word → 1 correct word (may be several syllables).
${ex.rules ? ex.rules + '\n' : ''}${extra ? `\n# EXTRA REQUEST\n${extra}\n` : ''}${errors ? `\n# PREVIOUS ATTEMPT WAS WRONG, FIX IT\nPrevious JSON:\n${previous}\nErrors:\n${errors.map((e) => '- ' + e).join('\n')}\n` : ''}`;
}

export const parseNames = (names) => (Array.isArray(names) ? names : String(names || '').split(/[,;\n]/))
  .map((x) => String(x).trim()).filter(Boolean).slice(0, 40);
function namesText(names) {
  const list = parseNames(names);
  return list.length ? list.map((x) => '- ' + x).join('\n') + '\nFix words that sound close to these names into the correct name. Apart from these, only fix clearly meaningless words.'
    : '(none) — never guess proper names.';
}

// ---- call OpenCode (headless) ----------------------------------------------------------------------------------
export function callOpencode(prompt, { model = process.env.OPENCODE_MODEL || undefined, log = console.log } = {}) {
  if (!findOpencode()) return Promise.reject(new Error('opencode command not found (install OpenCode or set OPENCODE_BIN)'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-edit-'));
  log(`LLM: opencode${model ? ' · ' + model : ''}`);
  return runOpencode(cwd, prompt, log, { timeoutMs: LLM_TIMEOUT_MS, model })
    .then((r) => {
      if (!r.ok) throw new Error(r.error);
      return { text: String(r.result || ''), costUSD: null, usage: {} };
    })
    .finally(() => fs.rm(cwd, { recursive: true, force: true }, () => {}));
}

export function parseProposal(text) {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const raw = (m ? m[1] : text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)).trim();
  return JSON.parse(raw);
}

// ---- validate the proposal (semantics) -----------------------------------------------------------------------------------
/** Returns {errors[], clean}: clean is the proposal with bad items removed (used when one LLM fix round still fails). */
export function checkProposal(p, words, style, exclude = null) {
  const errors = []; const n = words.length;
  const ex = exclude || new Set();
  const isIdx = (i) => Number.isInteger(i) && i >= 0 && i < n;
  const clean = { drop: [], highlights: [], zooms: [], sfx: [], fixes: [], notes: typeof p?.notes === 'string' ? p.notes : '' };
  if (!p || typeof p !== 'object') return { errors: ['not a JSON object'], clean };
  const dropped = new Set();
  const drops = Array.isArray(p.drop) ? [...p.drop].sort((a, b) => a.from - b.from) : [];
  if (p.drop !== undefined && !Array.isArray(p.drop)) errors.push('"drop" must be an array');
  let lastTo = -1;
  for (const d of drops) {
    if (!isIdx(d.from) || !isIdx(d.to) || d.from > d.to) { errors.push(`drop ${JSON.stringify(d)}: from/to invalid (0..${n - 1}, from ≤ to)`); continue; }
    if (d.from <= lastTo) { errors.push(`drop ${d.from}–${d.to} overlaps the previous range`); continue; }
    if (ex.has(d.from) || ex.has(d.to)) { errors.push(`drop ${d.from}–${d.to}: outside the spans chosen for the short (already dropped)`); continue; }
    const reason = ['retake', 'false-start', 'filler', 'aside'].includes(d.reason) ? d.reason : 'retake';
    if (reason !== d.reason) errors.push(`drop ${d.from}–${d.to}: reason "${d.reason}" is invalid`);
    if (reason === 'filler') {
      const notFiller = words.slice(d.from, d.to + 1).filter((w) => !style.hesitations.has(key(w.w)));
      if (notFiller.length) { errors.push(`drop ${d.from}–${d.to} (filler): "${notFiller.map((w) => w.w).join(' ')}" is not a filler word; use fixes to correct words`); continue; }
    }
    clean.drop.push({ from: d.from, to: d.to, reason, why: String(d.why || '') });
    for (let i = d.from; i <= d.to; i++) dropped.add(i);
    lastTo = d.to;
  }
  const live = n - ex.size;
  const sure = words.filter((w) => !w.unsure && !ex.has(w.i)).length;
  if (dropped.size > Math.max(3, 0.5 * live)) errors.push(`dropped ${dropped.size}/${live} words, more than half`);
  if (sure && words.filter((w) => !w.unsure && !dropped.has(w.i) && !ex.has(w.i)).length === 0) errors.push('no words left kept');
  const keptIdx = (i, what) => {
    if (!isIdx(i)) { errors.push(`${what} ${i}: no such word`); return false; }
    if (dropped.has(i) || ex.has(i)) { errors.push(`${what} ${i} ("${words[i].w}") is inside a dropped span`); return false; }
    return true;
  };
  for (const i of p.highlights || []) if (keptIdx(i, 'highlight')) clean.highlights.push(i);
  for (const i of p.zooms || []) if (keptIdx(i, 'zoom')) clean.zooms.push(i);
  for (const s of p.sfx || []) {
    if (!style.sfxNames.includes(s?.name)) { errors.push(`sfx "${s?.name}" is not in the list`); continue; }
    if (keptIdx(s.word, 'sfx')) clean.sfx.push({ word: s.word, name: s.name });
  }
  for (const f of p.fixes || []) {
    const t = typeof f?.text === 'string' ? f.text.trim() : '';
    if (typeof f?.text !== 'string' || t.length > 40) { errors.push(`fix ${JSON.stringify(f)}: the corrected text is invalid or too long`); continue; }
    if (keptIdx(f.word, 'fix')) clean.fixes.push({ word: f.word, text: t });
  }
  // hook line / quote: the LLM returns dedicated fields; old guidance puts "HOOK: [i]–[j]" / "QUOTE: [i]–[j]" in notes
  const spanOf = (field, tag) => {
    if (p[field] && typeof p[field] === 'object') return p[field];
    const m = new RegExp(String.raw`${tag}\s*:?\s*\[?(\d+)\]?\s*[–—-]+\s*\[?(\d+)\]?`, 'i').exec(clean.notes);
    return m ? { from: Number(m[1]), to: Number(m[2]) } : null;
  };
  const checkSpan = (sp, what, maxSec) => {
    if (!isIdx(sp?.from) || !isIdx(sp?.to) || sp.from > sp.to) { errors.push(`${what} ${JSON.stringify(sp)}: from/to invalid (0..${n - 1}, from ≤ to)`); return null; }
    for (let i = sp.from; i <= sp.to; i++) if (dropped.has(i) || ex.has(i)) { errors.push(`${what} ${sp.from}–${sp.to}: word ${i} ("${words[i].w}") is inside a dropped span`); return null; }
    const sec = words[sp.to].e - words[sp.from].s;
    if (maxSec && sec > maxSec + 1e-6) { errors.push(`${what} ${sp.from}–${sp.to} is ${sec.toFixed(1)} s long, over ${maxSec} s: pick a shorter sentence`); return null; }
    return { from: sp.from, to: sp.to };
  };
  if (style.hook?.pullToFront) {
    const sp = spanOf('hook', 'HOOK');
    if (sp) clean.hook = checkSpan(sp, 'hook', style.hook.maxSec);
    else errors.push('missing "hook" (the line moved to the front)');
  }
  if (style.look?.quote) {
    const sp = spanOf('quote', 'QUOTE');
    if (sp) clean.quote = checkSpan(sp, 'quote', null);
    else errors.push('missing "quote" (the closing line shown as a quote)');
  }
  if (style.hook?.text) {
    const t = typeof p.hookText === 'string' ? p.hookText.trim() : '';
    const plain = t.replace(/\*/g, '');
    if (!plain) errors.push('missing "hookText" (big hook text 0–2 seconds)');
    else if ([...plain].length > style.hook.text.maxChars) errors.push(`hookText "${plain}" is longer than ${style.hook.text.maxChars} characters`);
    else clean.hookText = t;
  }
  return { errors, clean };
}

/** The style has a length cap (maxSec): output too long → instruction asking the LLM to drop more; not over → null. */
export function maxSecRequest(style, outSec) {
  if (!style.maxSec || outSec <= style.maxSec + 1e-6) return null;
  const need = Math.ceil((outSec - style.maxSec) * 10) / 10;
  const vi = (x) => x.toFixed(1).replace('.', ',');
  return `The output from the previous proposal is ${vi(outSec)} seconds, over this style's ${style.maxSec} second cap. Drop at least ${vi(need)} more seconds of speech (extra explanation and asides; keep the hook line, the steps, the numbers and the result line). Return the FULL proposal.`;
}

/** Proposal without the LLM (--llm off, or LLM error): drop nothing, zoom evenly by the style card's density. */
export function fallbackProposal(words, style, exclude = null) {
  const zooms = []; let last = -Infinity;
  const gap = Math.max(style.zoom.minGap, 60 / style.zoom.perMinute[0] / 1.5);
  for (const w of words) {
    if (w.unsure || key(w.w).length < 3 || exclude?.has(w.i)) continue;
    if (w.s - last >= gap) { zooms.push(w.i); last = w.s; }
  }
  return { drop: [], highlights: [], zooms, sfx: [], fixes: [], notes: 'no LLM: silences shrunk, even zooms' };
}

/** The LLM proposes; on error, send the errors for exactly one fix round; still wrong → drop the bad items. */
export async function propose({ words, style, content, names, duration, llm = 'on', log = console.log, exclude = null, extra = '' }) {
  if (llm === 'off') return { proposal: fallbackProposal(words, style, exclude), rounds: 0, warnings: ['LLM off'], costUSD: 0 };
  const warnings = [];
  let text = ''; let cost = 0; let prev = null;
  for (let round = 1; round <= 2; round++) {
    const prompt = buildPrompt({ words, style, content, names, duration, errors: prev?.errors, previous: prev ? text.slice(0, 6000) : '', exclude, extra });
    let checked;
    try {
      const r = await callOpencode(prompt, { log });
      text = r.text; cost += r.costUSD || 0;
      checked = checkProposal(parseProposal(text), words, style, exclude);
    } catch (e) {
      checked = { errors: [`cannot read JSON: ${e.message}`], clean: null };
    }
    if (!checked.errors.length) return { proposal: checked.clean, rounds: round, warnings, costUSD: cost, raw: text };
    log(`LLM round ${round}: ${checked.errors.length} errors: ${checked.errors.slice(0, 3).join('; ')}`);
    prev = checked;
  }
  warnings.push(...prev.errors.map((e) => 'dropped a bad item: ' + e));
  return { proposal: prev.clean || fallbackProposal(words, style, exclude), rounds: 2, warnings, costUSD: cost, raw: text };
}

// ---- code builds the EDL from the proposal ------------------------------------------------------------------------------------
const LEAD = 0.10;      // keep before the first word of each span
const TAIL = 0.22;      // keep after the last word (whisper often ends words ~0.15 s early; measured spikes 0.10–0.21 s)
const MIN_CUT = 0.12;   // shorter cuts are not worth a picture jump
const EDGE_END = 0.35;  // keep after the video's last word
const HOOK_AT_START = 1.0; // a hook line starting within this many seconds of the output counts as already at the front, not moved

/**
 * A dropped range (from the LLM or a filler word) is only dropped when, at each edge touching a kept word, the voice really breaks (silence or
 * a clear dip). Running straight on into a kept word almost certainly means part of the same word/number that whisper split
 * or heard twice ("five 0" + "70T" = one "5070 Ti"): dropping it would cut mid-word. Returns the refusal reason or null.
 */
export function dropEdgeProblem(snd, words, from, to, isRemoved) {
  if (!snd.env && !snd.quiet.length) return null;
  const span = words.slice(from, to + 1);
  const s0 = Math.min(...span.map((w) => w.s)); const e1 = Math.max(...span.map((w) => w.e));
  const prev = from > 0 && !isRemoved(from - 1) ? words[from - 1] : null;
  const next = to + 1 < words.length && !isRemoved(to + 1) ? words[to + 1] : null;
  if (prev && prev.e > s0 - 0.6 && !snd.hasBreak(Math.min(prev.e, s0) - 0.05, Math.max(prev.e, s0) + 0.08)) return `runs straight into "${prev.w}" before it, no break`;
  if (next && next.s < e1 + 0.6 && !snd.hasBreak(Math.min(e1, next.s) - 0.08, Math.max(e1, next.s) + 0.05)) return `runs straight into "${next.w}" after it, no break`;
  return null;
}

/** Merges [start, end] ranges (time-ordered, touching ones combined). */
function unionSpans(spans) {
  const s = spans.filter((x) => x.end - x.start > 1e-3).map((x) => ({ start: x.start, end: x.end })).sort((a, b) => a.start - b.start);
  const out = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end + 1e-3) last.end = Math.max(last.end, x.end);
    else out.push({ ...x });
  }
  return out;
}

/**
 * restore: [{start, end}] source seconds to keep even though dropped (text repair after re-listening to the cut, repairCuts).
 * Returns the EDL (+ internal _warnings: drops refused because speech runs on, dropped graphics…).
 */
export function compileEdl({ id, ingestRes, analysis, words, proposal, style, music, draft, exclude = [], graphics = null, restore = [] }) {
  const dur = ingestRes.source.duration;
  const hes = new Set(analysis.hesitations || []);
  const snd = soundOf(analysis);
  const cutWarnings = [];
  const reasonOf = new Map();
  for (const i of exclude) reasonOf.set(i, 'trim');
  const removedNow = (i) => reasonOf.has(i);
  for (const d of proposal.drop) {
    const why = dropEdgeProblem(snd, words, d.from, d.to, removedNow);
    if (why) { cutWarnings.push(`did not drop "${words.slice(d.from, d.to + 1).map((w) => w.w).join(' ')}" (${d.reason}): ${why}, it may be part of a word/number`); continue; }
    for (let i = d.from; i <= d.to; i++) reasonOf.set(i, d.reason);
  }
  for (const w of words) {
    if (!style.cutFillers || !hes.has(key(w.w)) || reasonOf.has(w.i)) continue;
    if (dropEdgeProblem(snd, words, w.i, w.i, removedNow)) continue; // a lilted "uh" running into other words: leave it
    reasonOf.set(w.i, 'filler');
  }
  const kept = words.filter((w) => !reasonOf.has(w.i));
  if (!kept.length) throw new Error('no words left to keep');
  let keep = []; let removed = [];
  const before0 = words.filter((w) => w.i < kept[0].i);
  const first = cutBefore(snd, kept[0], before0.length ? Math.max(...before0.map((w) => w.e)) : kept[0].s - 0.6, before0.length ? Math.max(...before0.map((w) => w.s)) : 0);
  let segStart = Math.max(0, first ?? kept[0].s - LEAD);
  if (segStart > 0.3) removed.push({ start: 0, end: +segStart.toFixed(3), reason: 'edge', words: words.filter((w) => w.e <= segStart).map((w) => w.w).join(' ') });
  for (let k = 0; k + 1 < kept.length; k++) {
    const a = kept[k]; const b = kept[k + 1];
    const between = words.filter((w) => w.i > a.i && w.i < b.i);
    const gap = b.s - a.e;
    if (!between.length && gap <= style.pause) continue;
    let cs = a.e + TAIL; let ce = b.s - LEAD;
    if (between.length) {
      // whisper orders words by start time; the last dropped word may end after the word following it
      const f = between[0]; const lEnd = Math.max(...between.map((w) => w.e)); const lS = Math.max(...between.map((w) => w.s));
      cs = Math.max(a.e + 0.04, Math.min(cs, f.s - 0.005));
      ce = Math.min(b.s - 0.04, Math.max(ce, lEnd + 0.005));
      const sa = cutAfter(snd, a, f.s, f.e); const sb = cutBefore(snd, b, lEnd, lS);
      if (sa != null) cs = Math.max(segStart + 0.04, sa);
      if (sb != null) ce = Math.min(b.e - 0.02, sb);
    } else if (snd.env) {
      // gap between 2 kept words: shrunk by the real silence; if whisper reports a gap but the voice never stops, do not cut
      const q = snd.quietTouching(a.e - 0.06, b.s + 0.06);
      if (!q) continue;
      cs = Math.max(a.e - 0.06, Math.min(Math.max(q.q0, a.s + 0.02) + TAIL_Q, q.q1));
      ce = Math.min(b.s + 0.06, Math.max(Math.min(q.q1, b.e - 0.02) - LEAD_Q, q.q0));
      // story/vlog styles: the remaining long pause ≈ pauseKeep (half on each side), still inside the real silence
      if (style.pauseKeep) { cs = Math.min(q.q1, Math.max(cs, a.e + style.pauseKeep / 2)); ce = Math.max(q.q0, Math.min(ce, b.s - style.pauseKeep / 2)); }
    } else if (style.pauseKeep) {
      cs = a.e + Math.max(TAIL, style.pauseKeep / 2); ce = b.s - Math.max(LEAD, style.pauseKeep / 2);
    }
    if (ce - cs < MIN_CUT) continue;
    keep.push({ start: +segStart.toFixed(3), end: +cs.toFixed(3) });
    const reasons = [...new Set(between.map((w) => reasonOf.get(w.i)).filter(Boolean))];
    removed.push({ start: +cs.toFixed(3), end: +ce.toFixed(3), reason: reasons[0] || 'pause', words: between.map((w) => w.w).join(' ') });
    segStart = ce;
  }
  const last = kept[kept.length - 1];
  const endQ = snd.quietTouching(last.e - 0.06, last.e + 0.6);
  const endT = Math.min(dur, Math.max(last.e + EDGE_END, endQ ? Math.min(endQ.q0 + EDGE_END, endQ.q1) : 0));
  keep.push({ start: +segStart.toFixed(3), end: +endT.toFixed(3) });
  if (dur - endT > 0.3) removed.push({ start: +endT.toFixed(3), end: +dur.toFixed(3), reason: 'edge', words: '' });
  // restore the text-repair ranges: merge into keep, subtract from removed; confident words inside return to the subtitles
  const restored = unionSpans((restore || []).map((r) => ({ start: Math.max(0, r.start), end: Math.min(dur, r.end) })));
  if (restored.length) {
    keep = unionSpans([...keep, ...restored]).map((k) => ({ start: +k.start.toFixed(3), end: +k.end.toFixed(3) }));
    removed = removed.flatMap((r) => {
      let parts = [{ ...r }];
      for (const x of restored) parts = parts.flatMap((p) => (x.end <= p.start || x.start >= p.end ? [p] : [{ ...p, end: x.start }, { ...p, start: x.end }].filter((q) => q.end - q.start >= 0.01)));
      return parts.map((p) => ({ ...p, start: +p.start.toFixed(3), end: +p.end.toFixed(3) }));
    });
    for (const w of words) {
      const mid = (w.s + w.e) / 2;
      if (reasonOf.has(w.i) && !w.unsure && restored.some((x) => mid >= x.start && mid <= x.end)) reasonOf.delete(w.i);
    }
  }
  const byIdx = new Map(words.map((w) => [w.i, w]));
  // hook line moved to the front: output = [hook] + keep. Edges cut like any kept span (into silence/dips, never clipping words).
  let hook = null;
  const hp = style.hook?.pullToFront ? proposal.hook : null;
  if (hp && byIdx.has(hp.from) && byIdx.has(hp.to)) {
    const wf = byIdx.get(hp.from); const wt = byIdx.get(hp.to);
    const prev = byIdx.get(hp.from - 1); const next = byIdx.get(hp.to + 1);
    let hs = cutBefore(snd, wf, prev ? prev.e : wf.s - 0.6, prev ? prev.s : 0) ?? wf.s - LEAD;
    let he = cutAfter(snd, wt, next ? next.s : wt.e + 0.6, next ? next.e : dur) ?? wt.e + TAIL;
    if (prev && prev.e <= wf.s) hs = Math.max(hs, prev.e + 0.01);
    if (next && next.s >= wt.e) he = Math.min(he, next.s - 0.01);
    hs = Math.max(0, Math.min(hs, wf.s - 0.02)); he = Math.min(dur, Math.max(he, wt.e + 0.05));
    // the hook line is already at the start of the output (e.g. the selection opens with it): do not move it, or it would be heard twice in a row;
    // the hook's sound still lands on the last word of the line
    const at0 = toOutput(keep, Math.max(hs, keep[0].start));
    if (at0 !== null && at0 <= HOOK_AT_START) {
      if (style.hook.sfx) proposal = { ...proposal, sfx: [...proposal.sfx, { word: hp.to, name: style.hook.sfx }] };
      cutWarnings.push(`hook line "${words.slice(hp.from, hp.to + 1).map((x) => x.w).join(' ')}" is already at the start of the clip (${at0.toFixed(1)} s): not moved`);
    } else if (he - hs > 6) cutWarnings.push(`hook line ${hp.from}–${hp.to} is ${(he - hs).toFixed(1)} s long (> 6 s), not moved to the front`);
    else {
      const repeat = style.hook.repeatInPlace !== false;
      hook = { start: +hs.toFixed(3), end: +he.toFixed(3), repeat, flash: !!style.hook.flash,
        sfx: style.hook.sfx ? { name: style.hook.sfx, at: +wt.s.toFixed(3), gainDb: style.sfx.gainDb } : null };
      if (!repeat) {
        // no repeat: subtract the hook range from keep (its words still appear as subtitles, at the front of the output)
        keep = keep.flatMap((k) => (hook.end <= k.start || hook.start >= k.end ? [k]
          : [{ start: k.start, end: hook.start }, { start: hook.end, end: k.end }].filter((x) => x.end - x.start >= 1 / 30)));
      }
    }
  }
  const inHookT = (t) => !!hook && t >= hook.start - 1e-6 && t <= hook.end + 1e-6;
  const inKeepT = (t) => keep.some((k) => t >= k.start - 1e-6 && t <= k.end + 1e-6) || inHookT(t);
  const keptAll = words.filter((w) => !reasonOf.has(w.i) && inKeepT((w.s + w.e) / 2));
  if (!keep.length) throw new Error('the hook line takes up all kept spans');
  const tlKeep = hook ? [...keep, { start: hook.start, end: hook.end }] : keep; // word anchor: clamp into kept spans (or the hook line)

  // zoom: from the proposal, enforce the style card's minimum gap
  const zooms = []; let lastZ = -Infinity;
  for (const i of [...new Set(proposal.zooms)].sort((x, y) => x - y)) {
    const w = byIdx.get(i);
    if (!w || reasonOf.has(i) || w.s - lastZ < style.zoom.minGap) continue;
    zooms.push({ at: +wordStart(tlKeep, w).toFixed(3), dur: style.zoom.dur, scale: style.zoom.scale, kind: style.zoom.kind, word: i });
    lastZ = w.s;
  }
  // graphics (styles with style.graphics): source seconds per keep, light zoom + sfx on entry; a nearby LLM zoom makes way
  let gfx = { graphics: [], zooms: [], sfx: [], warnings: [] };
  if (style.graphics && graphics?.length) {
    gfx = compileGraphics({ plan: graphics, words, keep: timelineOf({ keep, hook }), style });
    const near = (t) => gfx.zooms.some((g) => t > g.at - style.zoom.minGap && t < g.at + g.dur + style.zoom.minGap / 2);
    const merged = zooms.filter((z) => !near(z.at)).concat(gfx.zooms).sort((a, b) => a.at - b.at);
    zooms.length = 0; zooms.push(...merged);
  }
  // a zoom must not spill into the next one
  for (let k = 0; k + 1 < zooms.length; k++) zooms[k].dur = +Math.max(0.2, Math.min(zooms[k].dur, zooms[k + 1].at - zooms[k].at - 0.05)).toFixed(3);

  const fixes = new Map(proposal.fixes.map((f) => [f.word, f.text]));
  const capWords = keptAll.filter((w) => !hes.has(key(w.w)) && fixes.get(w.i) !== '')
    .map((w) => ({ i: w.i, w: fixes.get(w.i) || w.w, start: +w.s.toFixed(3), end: +Math.max(w.e, w.s + 0.05).toFixed(3) }));
  const capIds = new Set(capWords.map((w) => w.i));
  const numHi = style.captions.numbers ? numberHighlights(capWords) : [];

  const sfx = [];
  for (const s of proposal.sfx) { const w = byIdx.get(s.word); if (w && !reasonOf.has(s.word)) sfx.push({ at: +wordStart(tlKeep, w).toFixed(3), name: s.name, gainDb: style.sfx.gainDb }); }
  if (style.sfx.onZoom) for (const z of zooms) sfx.push({ at: z.at, name: style.sfx.onZoom, gainDb: style.sfx.gainDb });
  sfx.push(...gfx.sfx);
  sfx.sort((a, b) => a.at - b.at);
  const sfxOut = sfx.filter((s, k) => k === 0 || s.at - sfx[k - 1].at > 0.15).slice(0, style.sfx.max);

  return {
    version: EDL_VERSION, id, createdAt: new Date().toISOString(), style: style.id,
    source: ingestRes.source, proxy: ingestRes.proxy,
    output: { ...OUT },
    keep, removed: removed.filter((r) => REMOVE_REASONS.includes(r.reason)),
    reframe: { mode: 'face' },
    zooms,
    captions: {
      style: style.captions.style, renderer: draft ? 'pil' : 'hyperframes', maxWords: style.captions.maxWords,
      position: style.captions.position, words: capWords, highlights: [...new Set([...proposal.highlights, ...numHi])].filter((i) => capIds.has(i)).sort((a, b) => a - b),
    },
    sfx: sfxOut,
    graphics: gfx.graphics,
    hook,
    hookText: style.hook?.text && proposal.hookText ? { text: proposal.hookText, until: style.hook.text.until } : null,
    quote: style.look?.quote && proposal.quote && byIdx.has(proposal.quote.from) && byIdx.has(proposal.quote.to)
      ? { start: +byIdx.get(proposal.quote.from).s.toFixed(3), end: +byIdx.get(proposal.quote.to).e.toFixed(3), dimTo: style.look.quote.dimTo, blurPx: style.look.quote.blurPx, dimIn: style.look.quote.dimIn }
      : null,
    music: music ? { file: path.resolve(music), gainDb: style.music.gainDb, duckDb: style.music.duckDb, fadeOut: style.music.fadeOut } : null,
    audio: { crossfadeMs: 20, keepSourceAudio: true },
    notes: proposal.notes || '',
    ...(gfx.warnings.length || cutWarnings.length ? { _warnings: [...cutWarnings, ...gfx.warnings] } : {}),
  };
}

// ---- revise in words ------------------------------------------------------------------------------------
// The user says "drop the 12s part", "zoom less", "drop the first 3 seconds"… → the LLM returns: a new proposal (same shape as propose),
// the ranges to cut in CURRENT VIDEO SECONDS, and a few style knobs. Code converts output seconds → source seconds (per the current keep
// spans), widens cut edges to whole words, rebuilds the EDL. NO re-analysis of the video.

// ---- text repair after re-listening to the cut -----------------------------------------------------------------------
const RESTORE_MAX = 2.5; // a dropped range shorter than this (retake, half-said, silence) that clipped words is restored whole
const NO_RESTORE = new Set(['trim', 'edge', 'by-hand']);
const PHRASE = 1.6;      // widening a long span's edge: look for a pause within this many seconds
/**
 * overcut: the "re-listen to the cut" result from lumedit render ({lost, chopped}: words, output seconds, seam). Each lost/clipped word
 * at a seam: short dropped range (retake, half-said, silence) → restore it whole (whisper misassigned the word); long range
 * (outside the selection, manual cut) → widen the edge on the clipped word's side to the next voice break (≤ 0.5 s).
 * Returns [{start, end, why}] source seconds for compileEdl to restore.
 */
export function repairCuts(edl, overcut, analysis) {
  const snd = soundOf(analysis);
  const keep = edl.keep; const out = [];
  const ends = []; let acc = edl.hook ? edl.hook.end - edl.hook.start : 0; // hook → clip seam does not count
  for (const k of keep) { acc += k.end - k.start; ends.push(acc); }
  for (const item of [...(overcut?.lost || []), ...(overcut?.chopped || [])]) {
    if (typeof item.join !== 'number') continue;
    let k = -1; let bd = 0.06;
    ends.forEach((e, j) => { if (Math.abs(e - item.join) < bd) { bd = Math.abs(e - item.join); k = j; } });
    if (k < 0 || k + 1 >= keep.length) continue;
    const g0 = keep[k].end; const g1 = keep[k + 1].start;
    const inGap = (edl.removed || []).filter((r) => r.start < g1 - 1e-3 && r.end > g0 + 1e-3);
    const why = `"${item.word}" clipped at the seam ${item.join.toFixed(2)} s${item.heard_as ? ` (re-heard as "${item.heard_as}")` : ''}`;
    if (g1 - g0 <= RESTORE_MAX && !inGap.some((r) => NO_RESTORE.has(r.reason))) { out.push({ start: g0, end: g1, why: `${why}: restored ${g0.toFixed(2)}–${g1.toFixed(2)} s of source` }); continue; }
    // The selection edge falls mid-sentence: widen to where the speaker really pauses (silence ≥ 0.15 s, within 1.6 s) to
    // get the whole phrase; with no pause, widen to just before the next word (never pull it in halfway).
    const heardW = analysis?.words || [];
    const pauses = snd.quiet.filter(([a, b]) => b - a >= 0.15);
    if (item.at < item.join - 1e-3) {
      const p = pauses.find(([a]) => a > g0 + 0.02 && a < g0 + PHRASE && a < g1);
      if (p) { const to = Math.min(p[0] + TAIL_Q, p[1]); out.push({ start: g0, end: Math.min(to, g1), why: `${why}: widened the span end to the pause ${g0.toFixed(2)} → ${to.toFixed(2)} s of source` }); continue; }
      // the clipped word (source seconds) → the word right after it: widen to just before it
      const src = g0 - (item.join - item.at);
      const me = heardW.reduce((b, w) => (Math.abs(w.s - src) < Math.abs((b?.s ?? Infinity) - src) ? w : b), null);
      const nx = heardW.find((w) => w.s > Math.max(g0 + 0.02, (me?.s ?? g0) + 0.02) && w !== me);
      const lim = Math.min(g0 + 0.5, nx ? nx.s + 0.03 : Infinity);
      const q = snd.quietTouching(g0, lim);
      const to = q ? Math.min(Math.max(q.q0, g0) + TAIL_Q, q.q1, lim) : snd.env ? snd.quietest(g0 + 0.06, Math.max(g0 + 0.08, lim), true) : Math.min(g0 + 0.2, lim);
      if (to > g0 + 0.01) out.push({ start: g0, end: Math.min(to, g1), why: `${why}: widened the span end ${g0.toFixed(2)} → ${to.toFixed(2)} s of source` });
    } else {
      const p = [...pauses].reverse().find(([, b]) => b < g1 - 0.02 && b > g1 - PHRASE && b > g0);
      if (p) { const from = Math.max(p[1] - LEAD_Q, p[0]); out.push({ start: Math.max(from, g0), end: g1, why: `${why}: widened the span start from the pause ${g1.toFixed(2)} → ${from.toFixed(2)} s of source` }); continue; }
      const src = g1 + (item.at - item.join);
      const me = heardW.reduce((b, w) => (Math.abs(w.s - src) < Math.abs((b?.s ?? Infinity) - src) ? w : b), null);
      const pv = [...heardW].reverse().find((w) => w.e < Math.min(g1 - 0.02, (me?.e ?? g1) - 0.02) && w !== me && w.s < (me?.s ?? g1));
      const lim = Math.max(g1 - 0.5, pv ? pv.e - 0.03 : -Infinity);
      const q = snd.quietTouching(lim, g1);
      const from = q ? Math.max(Math.min(q.q1, g1) - LEAD_Q, q.q0, lim) : snd.env ? snd.quietest(Math.min(g1 - 0.08, lim), g1 - 0.06, false) : Math.max(g1 - 0.2, lim);
      if (from < g1 - 0.01) out.push({ start: Math.max(from, g0), end: g1, why: `${why}: widened the span start ${g1.toFixed(2)} → ${from.toFixed(2)} s of source` });
    }
  }
  const seen = new Set();
  return out.map((r) => ({ start: +r.start.toFixed(3), end: +r.end.toFixed(3), why: r.why }))
    .filter((r) => { const k = `${r.start}-${r.end}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/** Output-seconds range [a,b) → source-seconds ranges (within keep); edges falling mid-word widen to whole words. */
export function outputCutToSource(keep, a, b, words) {
  const res = [];
  let acc = hookDur(keep); // keep has .hook (timelineOf): output seconds of keep start after the hook line
  for (const k of keep) {
    const d = k.end - k.start;
    const lo = Math.max(a, acc); const hi = Math.min(b, acc + d);
    if (hi > lo) res.push({ start: k.start + (lo - acc), end: k.start + (hi - acc) });
    acc += d;
  }
  for (const c of res) {
    for (const w of words) {
      if (w.s < c.start && w.e > c.start) c.start = Math.max(0, w.s - 0.02);
      if (w.s < c.end && w.e > c.end) c.end = w.e + 0.02;
    }
  }
  return res;
}

/** Subtracts source ranges from the EDL (keep), filters subtitles/zooms/sfx falling into dropped parts. */
export function applyExtraCuts(edl, cuts) {
  if (!cuts?.length) return edl;
  let keep = edl.keep.map((k) => ({ ...k }));
  for (const c of cuts) {
    const next = [];
    for (const k of keep) {
      if (c.end <= k.start || c.start >= k.end) { next.push(k); continue; }
      if (c.start > k.start) next.push({ start: k.start, end: +c.start.toFixed(3) });
      if (c.end < k.end) next.push({ start: +c.end.toFixed(3), end: k.end });
    }
    keep = next.filter((k) => k.end - k.start >= 1 / 30);
  }
  const inK = (t) => keep.some((k) => t >= k.start - 1e-6 && t <= k.end + 1e-6);
  const words = edl.captions.words.filter((w) => inK((w.start + w.end) / 2));
  const ids = new Set(words.map((w) => w.i));
  return {
    ...edl, keep,
    removed: [...edl.removed, ...cuts.map((c) => ({ start: +c.start.toFixed(3), end: +c.end.toFixed(3), reason: 'by-hand', words: '' }))].sort((x, y) => x.start - y.start),
    zooms: edl.zooms.filter((z) => inK(z.at)),
    sfx: edl.sfx.filter((x) => inK(x.at)),
    captions: { ...edl.captions, words, highlights: edl.captions.highlights.filter((i) => ids.has(i)) },
  };
}

/** Style knobs a revision may change (clamped to safe ranges). */
export function applyOverrides(style, ov = {}) {
  const { guide, hesitations, sfxNames, ...rest } = style;
  const st = { ...JSON.parse(JSON.stringify(rest)), guide, hesitations, sfxNames };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, Number(v)));
  if (ov.zoomScale != null) st.zoom.scale = clamp(ov.zoomScale, 1, 1.6);
  if (ov.zoomMinGap != null) st.zoom.minGap = clamp(ov.zoomMinGap, 0.8, 60);
  if (ov.captionsMaxWords != null) st.captions.maxWords = Math.round(clamp(ov.captionsMaxWords, 1, 8));
  if (ov.musicGainDb != null) st.music.gainDb = clamp(ov.musicGainDb, -40, 0);
  if (ov.pause != null) st.pause = clamp(ov.pause, 0.15, 3);
  if (ov.sfxOff) { st.sfx.onZoom = null; st.sfx.max = 0; }
  return st;
}

function reviseText(words, keep) {
  // transcript with CURRENT-CUT timestamps for kept words; dropped words marked ✗
  const lines = []; let line = [];
  const flush = () => { if (line.length) { lines.push(line.join(' ')); line = []; } };
  for (const w of words) {
    const to = toOutput(keep, (w.s + w.e) / 2);
    if (!line.length) line.push(to === null ? '(dropped)' : `(${to.toFixed(1)}s)`);
    line.push(`[${w.i}]${w.w}${to === null ? '✗' : ''}`);
    if (/[.?!]$/.test(w.w) || line.length > 16) flush();
  }
  flush();
  return lines.join('\n');
}

export function buildRevisePrompt({ words, edl, proposal, style, overrides, instruction, names, errors, previous }) {
  const outDur = outputDuration(timelineOf(edl));
  return `You are a short-video editor. The video is already built, ${outDur.toFixed(1)} seconds long (current cut). The user wants to change:
"${instruction}"

Return ONE JSON block only. Timestamps the user gives are CURRENT CUT seconds.

# Transcript ([i] = word index; line start = current-cut timestamp; words with ✗ are dropped)
${reviseText(words, timelineOf(edl))}

# Current proposal
${JSON.stringify({ drop: proposal.drop, highlights: proposal.highlights, zooms: proposal.zooms, sfx: proposal.sfx, fixes: proposal.fixes, ...(proposal.hook ? { hook: proposal.hook } : {}), ...(proposal.quote ? { quote: proposal.quote } : {}), ...(proposal.hookText ? { hookText: proposal.hookText } : {}) })}

# Current style knobs (${style.name})
${JSON.stringify({ zoomScale: style.zoom.scale, zoomMinGap: style.zoom.minGap, captionsMaxWords: style.captions.maxWords, musicGainDb: style.music.gainDb, pause: style.pause, ...overrides })}

# Correct proper names
${namesText(names)}

# Return format
{
  "proposal": { "drop": [...], "highlights": [...], "zooms": [...], "sfx": [...], "fixes": [...] },
  "cut_output": [{"start": <current-cut second>, "end": <second>}],
  "style": { "zoomScale"?: 1–1.6, "zoomMinGap"?: seconds, "captionsMaxWords"?: 1–8, "musicGainDb"?: -40–0, "pause"?: seconds, "sfxOff"?: true },
  "notes": "<one sentence: what changed>"
}
Rules:
- "proposal" is the FULL version after the change (same rules as at build time: drop by word index, "filler" only for filler words, word corrections via fixes). If nothing changes, copy the current proposal.
- Time-based requests ("drop the first 3 seconds", "drop 12s–15s") → "cut_output" in current-cut seconds. Word-based requests ("drop the greeting") → drop by word.
- "zoom less" → fewer zooms and/or a larger zoomMinGap; "zoom more" → a larger zoomScale. Only put the knobs that really change into "style".
- Do nothing beyond what the user asked.
${errors ? `\n# PREVIOUS ATTEMPT WAS WRONG, FIX IT\nPrevious JSON:\n${previous}\nErrors:\n${errors.map((e) => '- ' + e).join('\n')}\n` : ''}`;
}

/** The LLM reads the revision → {proposal, cutsOut, overrides, notes}. On error → fix once; still wrong → throw (never guess). */
export async function proposeRevision({ words, edl, proposal, style, overrides = {}, instruction, names, log = console.log, exclude = null }) {
  let text = ''; let prev = null; let cost = 0;
  const outDur = outputDuration(timelineOf(edl));
  for (let round = 1; round <= 2; round++) {
    const prompt = buildRevisePrompt({ words, edl, proposal, style, overrides, instruction, names, errors: prev?.errors, previous: prev ? text.slice(0, 6000) : '' });
    let errors = []; let out = null;
    try {
      const r = await callOpencode(prompt, { log });
      text = r.text; cost += r.costUSD || 0;
      const j = parseProposal(text);
      // hook line / quote / hook text: keep as is when the revision does not mention them
      const keepExtra = Object.fromEntries(['hook', 'quote', 'hookText'].filter((k) => proposal[k] != null).map((k) => [k, proposal[k]]));
      const checked = checkProposal({ ...keepExtra, ...(j.proposal || proposal) }, words, style, exclude);
      errors = checked.errors;
      const cuts = Array.isArray(j.cut_output) ? j.cut_output : [];
      for (const c of cuts) {
        if (!(Number.isFinite(c?.start) && Number.isFinite(c?.end) && c.start >= 0 && c.end > c.start && c.start < outDur)) {
          errors.push(`cut_output ${JSON.stringify(c)} is invalid (0–${outDur.toFixed(1)} s, start < end)`);
        }
      }
      const ov = {};
      for (const k of ['zoomScale', 'zoomMinGap', 'captionsMaxWords', 'musicGainDb', 'pause']) {
        if (j.style?.[k] == null) continue;
        if (!Number.isFinite(Number(j.style[k]))) errors.push(`style.${k} is not a number`); else ov[k] = Number(j.style[k]);
      }
      if (j.style?.sfxOff) ov.sfxOff = true;
      out = {
        proposal: { ...checked.clean, notes: String(j.notes || '') },
        cutsOut: cuts.map((c) => ({ start: c.start, end: Math.min(c.end, outDur) })),
        overrides: { ...overrides, ...ov }, notes: String(j.notes || ''), costUSD: cost, rounds: round,
      };
    } catch (e) { errors = [`cannot read JSON: ${e.message}`]; }
    if (!errors.length) return out;
    log(`LLM revision round ${round}: ${errors.slice(0, 3).join('; ')}`);
    prev = { errors };
  }
  throw new Error('the LLM did not understand the revision after 2 rounds: ' + prev.errors.slice(0, 3).join('; '));
}

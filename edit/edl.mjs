// EDL of WhynotFree Edit (version 1): one JSON file describing a whole build from one source video.
// - Every timestamp is SOURCE SECONDS (real timestamps minus start_time), not output seconds.
//   Phone video (VFR, rotated, HEVC, HDR) is first normalised into a CFR 30 fps proxy on the same time axis
//   (proxy t = source PTS − start_time), so EDL timestamps read directly on the proxy.
// - Output: picture snapped to the 30 fps grid, audio snapped to 48 kHz samples; source audio crosses every cut with a 20 ms crossfade.
// The schema's source of truth is the zod code here; `node edit/edl.mjs --schema` writes edl.schema.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { graphicsErrors } from './graphics.mjs';
import { RATIO_IDS, DEFAULT_RATIO, normRatio, dimsOf, safeArea, isLandscape } from '../engine/ratio.mjs';

export const EDL_VERSION = 1;
export const REMOVE_REASONS = ['pause', 'filler', 'retake', 'false-start', 'aside', 'edge', 'by-hand', 'trim'];

// ---- output frame (ratio) -----------------------------------------------------------------------------------------
// Each edit has one ratio (edl.output.ratio: 9:16 · 16:9 · 4:3 · 3:4). Everything reading OUT.width/height/SAFE (subtitles,
// graphics, checks) reads the current run's frame: withFrame(edl | ratio, fn) sets the frame for fn and for every await inside it
// (AsyncLocalStorage — two edits of different ratios interleaving never mix). Outside withFrame: 9:16 as before.
const FRAME = new AsyncLocalStorage();
const frames = Object.fromEntries(RATIO_IDS.map((r) => [r, Object.freeze({ ratio: r, ...dimsOf(r), safe: Object.freeze(safeArea(r)), landscape: isLandscape(r) })]));
/** Frame in use: {ratio, width, height, safe, landscape}. */
export const frameNow = () => FRAME.getStore() || frames[DEFAULT_RATIO];
/** edl | {output} | '16:9' | null → khung. */
export function frameOf(x) {
  const r = typeof x === 'string' ? x : x?.output?.ratio || x?.ratio || (x?.output ? ratioFromDims(x.output) : null);
  return frames[normRatio(r || DEFAULT_RATIO)];
}
const ratioFromDims = (o) => RATIO_IDS.find((r) => frames[r].width === o.width && frames[r].height === o.height) || DEFAULT_RATIO;
/** Runs fn inside edl/ratio's frame (fn may be sync or async; returns fn's exact value). */
export const withFrame = (x, fn) => FRAME.run(frameOf(x), fn);
export const OUT = {
  get ratio() { return frameNow().ratio; },
  get width() { return frameNow().width; },
  get height() { return frameNow().height; },
  fps: 30, audioRate: 48000, lufs: -14,
};
/** Safe area (fraction of the frame): 9:16 avoids the Reels/Shorts/TikTok buttons (120..960 px, 10..80%); other frames margin evenly (engine/ratio.mjs). */
export const SAFE = {
  get x0() { return frameNow().safe.x0; }, get x1() { return frameNow().safe.x1; },
  get y0() { return frameNow().safe.y0; }, get y1() { return frameNow().safe.y1; },
};
/**
 * Subtitle line centre (height fraction) of one look (LOOKS.cy, written for 9:16) on the current frame: bottom subtitles (cy ≥ 0.62)
 * go down to the bottom of the safe area (landscape/3:4 frames have no buttons at the bottom), centred subtitles stay near the middle.
 */
export function frameCy(cy, f = frameNow()) {
  if (f.ratio === '9:16' || !Number.isFinite(cy)) return cy;
  if (cy >= 0.62) return +Math.min(f.safe.y1 - 0.06, (f.landscape ? 0.80 : 0.78) + (cy - 0.70) * 0.5).toFixed(3);
  return +(0.5 + (cy - 0.5) * (f.landscape ? 0.8 : 0.9)).toFixed(3);
}
/** Maximum bottom of the subtitle block (height fraction): 9:16 = bottom of the safe area (app buttons overlap below); other frames 97%. */
export const captionFloor = (f = frameNow()) => (f.ratio === '9:16' ? f.safe.y1 : 0.97);

const sec = z.number().finite().min(0);
const span = z.object({ start: sec, end: sec }).strict();

// information graphics layer (edit/graphics.mjs). Timestamps are source seconds; data.at and each row/bar/point's at are source seconds too.
const item = z.object({ at: sec }).passthrough();
export const GraphicSchema = z.object({
  id: z.string(),
  type: z.enum(['counter', 'bar_chart', 'compare', 'spec_table', 'checklist', 'price_tag', 'sticker', 'line_chart', 'title_card']),
  start: sec, end: sec,
  estimate: z.boolean().describe('a number was inferred, not said outright → the graphic says "estimate"'),
  data: z.object({ at: sec, items: z.array(item).optional(), points: z.array(item).optional(), rows: z.array(item).optional() }).passthrough(),
  box: z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(), scale: z.number().min(0.3).max(1) }).strict().nullable()
    .describe('position on the output frame (px), already placed away from faces'),
  face: z.array(z.number()).length(4).nullable().describe('union of output face boxes while the graphic shows (+margin, including push), used to check it does not cover them'),
  squeeze: z.object({ scale: z.number().min(0.5).max(1), anchorY: z.number().min(0).max(1920) }).strict().nullable().default(null)
    .describe('squeezes the whole frame around (centre, anchorY) while the graphic shows — too close to a face, no room above'),
}).strict();

export const EdlSchema = z.object({
  version: z.literal(EDL_VERSION),
  id: z.string().min(1),
  createdAt: z.string(),
  style: z.string().min(1).describe('edit style card id (edit-styles/<id>.md)'),
  source: z.object({
    file: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().nonnegative(),
    duration: sec, startTime: z.number().describe('start_time of the source, already subtracted when building the proxy'),
    fps: z.number().positive().describe('avg_frame_rate'), vfr: z.boolean(),
    rotation: z.number().describe('rotation in the metadata, already applied to the proxy'),
    width: z.number().int().positive().describe('display width (after rotation)'), height: z.number().int().positive(),
    codec: z.string(), hdr: z.boolean(), hasAudio: z.boolean(),
  }).strict(),
  proxy: z.object({
    file: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
    fps: z.literal(30), audioRate: z.literal(48000),
  }).strict(),
  output: z.object({
    ratio: z.enum(RATIO_IDS).default(DEFAULT_RATIO).describe('output frame ratio: 9:16 = 1080×1920, 16:9 = 1920×1080, 4:3 = 1440×1080, 3:4 = 1080×1440'),
    width: z.number().int().positive(), height: z.number().int().positive(), fps: z.literal(OUT.fps),
    audioRate: z.literal(OUT.audioRate), lufs: z.number().min(-30).max(-8),
  }).strict(),
  keep: z.array(span).min(1).describe('kept source spans, in order, never overlapping'),
  removed: z.array(span.extend({ reason: z.enum(REMOVE_REASONS), words: z.string().default('') }).strict())
    .describe('dropped spans, for the viewer to review and put back'),
  reframe: z.object({ mode: z.enum(['face', 'center', 'fill', 'none']) }).strict(),
  zooms: z.array(z.object({
    at: sec.describe('source second where the zoom hits'), dur: z.number().min(0.2).max(8),
    scale: z.number().min(1).max(1.6), kind: z.enum(['punch', 'push']),
    word: z.number().int().nonnegative().optional(),
  }).strict()),
  captions: z.object({
    style: z.string(), renderer: z.enum(['hyperframes', 'pil']),
    maxWords: z.number().int().min(1).max(8), position: z.enum(['lower', 'middle']),
    words: z.array(z.object({ i: z.number().int().nonnegative(), w: z.string().min(1), start: sec, end: sec }).strict()),
    highlights: z.array(z.number().int().nonnegative()).describe('word indices i that are highlighted'),
    hiOff: z.boolean().default(false).describe('turn off all highlights (manual tweak)'),
    off: z.boolean().default(false).describe('draw no subtitles (imported reel: the text is already in the picture); the text is kept so it can be turned back on'),
    lines: z.array(z.object({
      start: sec, end: sec,
      words: z.array(z.object({ w: z.string().min(1).max(80), o: sec, hi: z.boolean() }).strict()).min(1).max(40),
    }).strict()).max(600).optional()
      .describe('manual subtitle lines, OUTPUT SECONDS (instead of auto-grouped words; o: output seconds per word for karaoke)'),
  }).strict(),
  sfx: z.array(z.object({ at: sec, name: z.string(), gainDb: z.number().min(-30).max(6) }).strict()),
  music: z.object({
    file: z.string(), gainDb: z.number().min(-40).max(0), duckDb: z.number().min(0).max(30).describe('0: no music ducking under speech'), fadeOut: z.number().min(0).max(10),
    start: z.number().min(0).max(600).default(0).describe('second of the track played at the start of the output'),
  }).strict().nullable(),
  graphics: z.array(GraphicSchema).default([]).describe('data graphics (thong-tin-do-hoa style)'),
  hook: z.object({
    start: sec, end: sec,
    repeat: z.boolean().describe('true: the hook line still plays at its old spot; false: already subtracted from keep'),
    flash: z.boolean().describe('white 2-frame flash at the hook → clip seam'),
    sfx: z.object({ name: z.string(), at: sec.describe('source second (inside the hook range)'), gainDb: z.number().min(-30).max(6) }).strict().nullable(),
  }).strict().nullable().default(null)
    .describe('hook line moved to the front: output = [hook] + keep[]; every output timestamp of keep shifts by (end − start)'),
  hookText: z.object({ text: z.string().min(1).max(40), until: z.number().min(0.5).max(5) }).strict().nullable().default(null)
    .describe('big hook text from 0 → until output seconds (highlighted words inside *…*)'),
  quote: z.object({
    start: sec, end: sec, dimTo: z.number().min(0.1).max(1), blurPx: z.number().min(0).max(30), dimIn: z.number().min(0.1).max(3),
  }).strict().nullable().default(null).describe('big quote in the middle of the frame (source seconds); the video darkens + blurs meanwhile'),
  broll: z.array(z.object({
    start: sec.describe('source second where the clip starts (the word it is attached to)'), end: sec.describe('source second where the clip ends (across cuts it counts as output)'),
    file: z.string().min(1).describe('absolute path: in my clip library or edits/<id>/broll/'),
    source: z.enum(['mine', 'pexels', 'pixabay']),
    word: z.string().max(80).default('').describe('word/phrase the clip illustrates'),
    credit: z.object({
      id: z.string().max(40), author: z.string().max(120).nullable(), authorUrl: z.string().max(300).nullable(),
      page: z.string().max(300).nullable(), license: z.string().max(120).nullable(),
    }).strict().nullable().default(null).describe('source / author / link / license (free clips)'),
  }).strict()).max(60).default([])
    .describe('b-roll: the clip covers the full frame over the speaker, KEEPING the original audio; subtitles + graphics stay on top'),
  audio: z.object({
    crossfadeMs: z.number().min(5).max(80), keepSourceAudio: z.literal(true),
    voiceGainDb: z.number().min(-12).max(12).default(0).describe('raise/lower the original voice against the music (the whole cut is still normalised to −14 LUFS)'),
    sfxOff: z.boolean().default(false).describe('turn off all sound effects (the sfx list is kept)'),
  }).strict(),
  notes: z.string().optional(),
}).strict();

// ---- mapping source → output time -------------------------------------------------------------------
// The functions below take `keep` (the kept spans array). With a hook line (edl.hook), pass timelineOf(edl): the same keep array plus
// a .hook property — output = [hook] + keep, every keep timestamp shifts by hookDur. A timestamp inside both keep and
// the hook (repeat) resolves to the keep spot; a timestamp only in the hook (repeat: false) maps to 0 … hookDur.
export const hookDur = (keep) => (keep?.hook ? keep.hook.end - keep.hook.start : 0);
/** The EDL's keep array (a copy) carrying .hook so the mapping functions know the hook line is at the front of the output. */
export function timelineOf(edl) {
  const k = edl.keep.map((x) => ({ start: x.start, end: x.end }));
  if (edl.hook) Object.defineProperty(k, 'hook', { value: { ...edl.hook }, enumerable: false });
  return k;
}
const inHook = (keep, t) => !!keep?.hook && t >= keep.hook.start - 1e-9 && t <= keep.hook.end + 1e-9;
export function outputDuration(keep) { return hookDur(keep) + keep.reduce((s, k) => s + (k.end - k.start), 0); }
/** Source seconds → output seconds; null if inside a dropped span. */
export function toOutput(keep, t) {
  let acc = hookDur(keep);
  for (const k of keep) {
    if (t < k.start - 1e-9) break;
    if (t <= k.end + 1e-9) return acc + (t - k.start);
    acc += k.end - k.start;
  }
  return inHook(keep, t) ? t - keep.hook.start : null;
}
/** Like toOutput but a timestamp inside a dropped span moves to the nearest kept edge. */
export function toOutputNearest(keep, t) {
  const got = toOutput(keep, t);
  if (got !== null) return got;
  let best = 0; let bd = Infinity; let acc = hookDur(keep);
  for (const k of keep) {
    for (const [src, o] of [[k.start, acc], [k.end, acc + k.end - k.start]]) {
      if (Math.abs(src - t) < bd) { bd = Math.abs(src - t); best = o; }
    }
    acc += k.end - k.start;
  }
  return best;
}
export const inKeep = (keep, t) => keep.some((k) => t >= k.start - 1e-6 && t <= k.end + 1e-6) || inHook(keep, t);

/**
 * Validates an EDL: schema + time rules. Returns {ok, errors:[{code, path, msg}], edl}.
 * opts.sfxNames: valid sfx names; opts.checkFiles: check the source/music files exist.
 */
export function validateEdl(input, opts = {}) {
  let f;
  try { f = frameOf(input); } catch { f = null; } // unknown ratio: the schema reports it
  return f ? FRAME.run(f, () => validateIn(input, opts)) : validateIn(input, opts);
}
function validateIn(input, { sfxNames, checkFiles = true } = {}) {
  const errors = [];
  const add = (code, p, msg) => errors.push({ code, path: p, msg });
  const parsed = EdlSchema.safeParse(input);
  if (!parsed.success) {
    for (const i of parsed.error.issues) add('schema', i.path.join('.'), i.message);
    return { ok: false, errors };
  }
  const e = parsed.data;
  const want = dimsOf(e.output.ratio);
  if (e.output.width !== want.width || e.output.height !== want.height) add('output', 'output', `frame ${e.output.width}×${e.output.height} does not match ratio ${e.output.ratio} (${want.width}×${want.height})`);
  const dur = e.source.duration;
  const tl = timelineOf(e);
  const frame = 1 / e.output.fps;
  e.keep.forEach((k, i) => {
    if (k.end - k.start < frame) add('keep-short', `keep.${i}`, `kept span ${k.start}–${k.end} is shorter than 1 frame`);
    if (k.end > dur + 0.05) add('keep-out', `keep.${i}`, `kept span exceeds the source length (${dur.toFixed(2)} s)`);
    if (i && k.start < e.keep[i - 1].end - 1e-6) add('keep-overlap', `keep.${i}`, `kept span overlaps or is out of order with the previous one`);
  });
  if (e.hook) {
    const h = e.hook; const hd = h.end - h.start;
    if (hd < 0.3 || hd > 6) add('hook-len', 'hook', `hook line is ${hd.toFixed(2)} s long (needs 0.3–6 s)`);
    if (h.end > dur + 0.05) add('hook-out', 'hook', 'hook line exceeds the source length');
    if (h.sfx && (h.sfx.at < h.start - 1e-6 || h.sfx.at > h.end + 1e-6)) add('hook-sfx', 'hook.sfx', 'the hook sound lies outside the hook line');
    if (h.sfx && sfxNames && !sfxNames.includes(h.sfx.name)) add('sfx-name', 'hook.sfx', `no such sound effect "${h.sfx.name}"`);
    if (!h.repeat && e.keep.some((k) => k.start < h.end - 1e-3 && k.end > h.start + 1e-3)) add('hook-overlap', 'hook', 'the hook line does not repeat (repeat: false) yet is still inside keep');
  }
  if (e.quote) {
    if (e.quote.end <= e.quote.start) add('quote', 'quote', 'the quote ends before it starts');
    else if (!inKeep(tl, e.quote.start) || !inKeep(tl, e.quote.end)) add('quote-cut', 'quote', 'the quote falls inside a dropped span');
  }
  const outDur = outputDuration(tl);
  if (outDur < 1) add('too-short', 'keep', `the output is only ${outDur.toFixed(2)} s`);
  e.zooms.forEach((zm, i) => {
    if (!inKeep(tl, zm.at)) add('zoom-cut', `zooms.${i}`, `zoom at ${zm.at} s falls inside a dropped span`);
    if (i && zm.at < e.zooms[i - 1].at) add('zoom-order', `zooms.${i}`, 'zooms must be in time order');
  });
  const ids = new Set();
  e.captions.words.forEach((w, i) => {
    if (w.end < w.start) add('word-time', `captions.words.${i}`, `word "${w.w}" ends before it starts`);
    if (!inKeep(tl, (w.start + w.end) / 2)) add('word-cut', `captions.words.${i}`, `word "${w.w}" at ${w.start} s is inside a dropped span`);
    if (i && w.start < e.captions.words[i - 1].start - 1e-6) add('word-order', `captions.words.${i}`, 'words must be in time order');
    ids.add(w.i);
  });
  (e.captions.lines || []).forEach((l, i) => {
    if (l.end - l.start < 0.05) add('line-time', `captions.lines.${i}`, 'subtitle line ends before it starts');
    if (l.start > outDur + 0.05) add('line-out', `captions.lines.${i}`, `subtitle line at ${l.start} s, after the end of the output (${outDur.toFixed(2)} s)`);
    if (i && l.start < e.captions.lines[i - 1].end - 1e-6) add('line-overlap', `captions.lines.${i}`, 'subtitle line overlaps the previous one');
  });
  e.captions.highlights.forEach((h, i) => { if (!ids.has(h)) add('highlight', `captions.highlights.${i}`, `highlighted word ${h} is not in the subtitles`); });
  e.sfx.forEach((s, i) => {
    if (sfxNames && !sfxNames.includes(s.name)) add('sfx-name', `sfx.${i}`, `no such sound effect "${s.name}"`);
    if (!inKeep(tl, s.at)) add('sfx-cut', `sfx.${i}`, `sound "${s.name}" at ${s.at} s falls inside a dropped span`);
  });
  for (const g of graphicsErrors(e)) errors.push(g);
  let lastB = -1;
  e.broll.forEach((b, i) => {
    if (b.end <= b.start) { add('broll-time', `broll.${i}`, `b-roll "${b.word}" ends before it starts`); return; }
    if (!inKeep(tl, b.start)) { add('broll-cut', `broll.${i}`, `b-roll "${b.word}" at ${b.start} s falls inside a dropped span`); return; }
    const a = toOutputNearest(tl, b.start); const z = toOutputNearest(tl, b.end);
    if (z - a < 0.3 - 1e-6 || z - a > 12 + 1e-6) add('broll-len', `broll.${i}`, `b-roll "${b.word}" is ${(z - a).toFixed(2)} s long (needs 0.3–12 s)`);
    if (a < lastB - 1e-3) add('broll-overlap', `broll.${i}`, `b-roll at ${a.toFixed(2)} s overlaps the previous clip`);
    lastB = Math.max(lastB, z);
    if (checkFiles && !fs.existsSync(b.file)) add('file', `broll.${i}.file`, `clip not found: ${b.file}`);
  });
  if (checkFiles) {
    if (!fs.existsSync(e.proxy.file)) add('file', 'proxy.file', `proxy not found: ${e.proxy.file}`);
    if (e.music && !fs.existsSync(e.music.file)) add('file', 'music.file', `music file not found: ${e.music.file}`);
  }
  return { ok: errors.length === 0, errors, edl: e };
}

export function writeJsonSchema(file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'edl.schema.json')) {
  const schema = z.toJSONSchema(EdlSchema, { target: 'draft-2020-12', io: 'input' });
  schema.$id = 'https://reels.lumtek.net/schema/edl-v1.json';
  schema.title = 'WhynotFree Edit EDL v1';
  schema.description = 'A build from one source video. Every timestamp is source seconds (start_time already subtracted).';
  fs.writeFileSync(file, JSON.stringify(schema, null, 2) + '\n');
  return file;
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a[0] === '--schema') console.log(writeJsonSchema());
  else if (a[0]) {
    const r = validateEdl(JSON.parse(fs.readFileSync(a[0], 'utf8')));
    console.log(r.ok ? 'EDL is valid' : r.errors.map((x) => `${x.code} ${x.path}: ${x.msg}`).join('\n'));
    process.exit(r.ok ? 0 : 1);
  } else console.log('node edit/edl.mjs --schema | <edl.json>');
}

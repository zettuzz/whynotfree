// B-roll for video edits: my clip library (the user's own footage), picking insertion spots from the speech, placement rules,
// clip preparation (trim/scale/crop to the output frame) and the overlay layer at the mux step. Free clips (Pexels/Pixabay) live in broll-stock.mjs.
//
// Library: <WHYNOTFREE_BROLL_LIB | <repo root>/broll-lib>/  (gitignored)
//   <name>.mp4|.mov|.jpg…   safely renamed files (lowercase, a-z0-9-, generated from the original name — never a path)
//   tags.txt               tags, compatible with askeditor match.py: "rice-field.mp4: rice field, paddy"
//   .meta.json             {name: {kind, duration, width, height, size, addedAt, orig}}
//   .thumbs/<name>.jpg     thumbnail   ·   .trash/<timestamp>-<name>   deleted files (never hard-deleted)
//   .cache/                free-clip search results (24 hours), preview images, sample clips for the simulated mode
// EDL: edl.broll = [{start, end (SOURCE SECONDS like every other timestamp), file (absolute path), source, word, credit}].
// Output: the clip covers the full frame over the speaker, KEEPING the original audio; subtitles, graphics and the frosted glass stay on top (mux step in pipeline).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { run } from '../engine/lib.mjs';
import { ROOT } from './env.mjs';
import { timelineOf, toOutputNearest, outputDuration, inKeep, hookDur, OUT } from './edl.mjs';
import { outputToSource } from './graphics.mjs';

export const BROLL_MODES = ['off', 'mine', 'free'];
export const SOURCES = ['mine', 'pexels', 'pixabay'];
export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm']);
export const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
export const MAX_LIB_VIDEO = 1024 ** 3; // 1 GB per clip
export const MAX_LIB_IMAGE = 30 * 1024 ** 2;
/** Library file name (generated): lowercase, digits, dashes; allowed extensions. */
export const LIB_NAME_RE = /^[a-z0-9][a-z0-9-]{0,70}\.(mp4|mov|m4v|mkv|webm|jpg|jpeg|png|webp)$/;
/** File name of a downloaded free clip in edits/<id>/broll/. */
export const STOCK_NAME_RE = /^(pexels|pixabay)-\d{1,14}-[0-9a-f]{6}\.mp4$/;
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });
const r2 = (x) => Math.round(x * 100) / 100;

// ---- placement rules (defaults) --------------------------------------------------------------------------------------
export const RULES = Object.freeze({ minLen: 1.5, maxLen: 3.5, minGap: 4, hook: 1.5, maxShare: 0.3, tailPad: 0.3 });
/** Studio manual-adjust limits (output seconds). */
export const MANUAL_LEN = [0.5, 10];

export const libDir = () => path.resolve(process.env.WHYNOTFREE_BROLL_LIB || path.join(ROOT, 'broll-lib'));
const metaFile = () => path.join(libDir(), '.meta.json');
const tagsFile = () => path.join(libDir(), 'tags.txt');
export const thumbOf = (name) => path.join(libDir(), '.thumbs', name.replace(/\.[^.]+$/, '') + '.jpg');
export const cacheDir = () => path.join(libDir(), '.cache');
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJsonAtomic(f, data) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, f);
}

// ---- text: normalise, strip accents, filler words --------------------------------------------------------------------------------
export const norm = (w) => String(w).toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
export const fold = (w) => norm(w).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd');
const ascii = (s) => /^[\x00-\x7f]*$/.test(s);
// words in a file name that say nothing about the picture (camera, phone, software) — like match.py _CAMERA
const CAMERA = new Set(`img dsc dscf dscn dji mvi mov pxl vid video videos gopr gp clip clips broll roll final edit edited copy export
untitled new raw take shot cam camera iphone android photo pic image hdr sdr lut graded proxy screen recording footage stock version
screenshot screenshots snapshot capture photos pics images picture pictures scan scanned download downloaded file unnamed mp4 jpg png
whatsapp cleanshot snapchat telegram messenger zalo facebook fb tiktok capcut
official fps hd uhd fhd 4k 8k 1080p 720p full trailer teaser review vlog episode ep part youtube shorts reels free download`.split(/\s+/));
const STOP_EN = new Set('a an the and or of in on at to for with from by into my your our their his her its this that these those is are was were be been it i we you they me us them'.split(' '));
// function words / pronouns / fillers: never the "mentioned object"
const STOP_WORDS = new Set(`the a an and or but if then than that this these those of in on at to from by for with about into over under is are was were be been being it its he she they them we you i me my your our their there here what which who whom whose when where why how not no yes do does did done have has had can could should would will just very really more most less least also only even still yet already so such same other another each every both few many much some any all own off out up down again further once`.split(/\s+/));
// two-word abstract / function phrases: drop the WHOLE pair (never split one word off a compound)
const STOP_PAIRS = new Set(['as well', 'of course', 'in order', 'at least', 'more than', 'kind of', 'sort of', 'by the way', 'for example', 'such as',
  'right now', 'so far', 'in fact', 'actually', 'basically', 'anyway', 'however', 'maybe', 'perhaps', 'pretty much']);
const HESIT = new Set(['um', 'umm', 'uh', 'uhh', 'erm', 'er', 'hmm', 'hm', 'mm', 'mhm', 'uh-huh', 'eh', 'ah']);
export const isStop = (w) => { const k = norm(w); return !k || STOP_WORDS.has(k) || STOP_EN.has(k) || HESIT.has(k) || /^\d+$/.test(k); };

/** Safe name (a-z0-9-) from the original, keeping meaningful words (accents stripped). Never contains a path. */
export function slugName(orig) {
  const base = path.basename(String(orig || '')).replace(/\.[^.]*$/, '');
  const ext = path.extname(String(orig || '')).toLowerCase();
  const s = base.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return `${s || 'canh'}${ext}`;
}

/** A syllable (with accents, or unaccented but shaped like onset + rhyme): "sun", "tree". */
const VI_SYL = /^(ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnpqrstvx])?[aeiouy]{1,3}(ch|ng|nh|[cmnpt])?$/;
export const isViSyllable = (w) => { const k = norm(w); return !!k && (!ascii(k) || VI_SYL.test(fold(k))); };

/**
 * Suggested tags from the original file name (drop names like IMG_1234, camera/app words, numbers). Keep PHRASES, never split a compound into single words:
 * "iced milk coffee.mp4" → "iced milk coffee", "iced milk", "milk coffee"; "IMG_2041 card VGA.mov" → "card vga", "card", "vga".
 * A lone short word never becomes a tag (it would match the wrong compound); English words / abbreviations are fine.
 */
export function suggestTags(orig) {
  const stem = path.basename(String(orig || '')).replace(/\.[^.]*$/, '')
    .replace(/(whatsapp|cleanshot|screenshot|snapchat|telegram|messenger|zalo)/gi, ' ')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  const toks = [];
  for (const tok of stem.split(/[^\p{L}]+/u)) {
    const k = norm(tok);
    if ([...k].length < 2 || CAMERA.has(fold(k)) || isStop(k)) continue;
    toks.push({ k, vi: isViSyllable(k) && !/^[A-Z]{2,6}$/.test(tok) });
  }
  const out = [];
  const add = (t) => { if (t && !out.includes(t)) out.push(t); };
  if (toks.length >= 2 && toks.length <= 6) add(toks.map((t) => t.k).join(' '));
  else if (toks.length > 6) add(toks.slice(0, toks[0].vi ? 4 : 3).map((t) => t.k).join(' ')); // long names (video titles): the first 3 words are usually the topic
  // phrases: join adjacent word pairs (two-word compounds are the most common); English words / abbreviations: kept separate
  for (let i = 0; i < toks.length;) {
    if (!toks[i].vi) { add(toks[i].k); i++; continue; }
    let j = i; while (j < toks.length && toks[j].vi) j++;
    if (j - i >= 2) for (let a = i; a + 1 < j; a += 2) add(`${toks[a].k} ${toks[a + 1].k}`);
    i = j;
  }
  return out.slice(0, 8);
}

// ---- kho: tags.txt + .meta.json -------------------------------------------------------------------------------------
/** tags.txt → {name(lowercase): [tags…]} (# lines are comments; "name: a, b" or "name = a; b"). */
export function readTags() {
  let text = '';
  try { text = fs.readFileSync(tagsFile(), 'utf8'); } catch { return {}; }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(.+?)\s*[:=]\s*(.*)$/.exec(line);
    if (!m) continue;
    const tags = m[2].split(/[,;]/).map((x) => x.trim().toLowerCase().normalize('NFC')).filter(Boolean);
    out[m[1].trim().replace(/^["']|["']$/g, '').toLowerCase()] = [...new Set(tags)].slice(0, 20);
  }
  return out;
}
function writeTags(all) {
  const lines = ['# My clip tags (WhynotFree): "file name: tag, tag". Edit in the app or edit this file by hand.'];
  for (const [name, tags] of Object.entries(all).sort(([a], [b]) => a.localeCompare(b))) if (tags.length) lines.push(`${name}: ${tags.join(', ')}`);
  fs.mkdirSync(libDir(), { recursive: true });
  const tmp = `${tagsFile()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, lines.join('\n') + '\n');
  fs.renameSync(tmp, tagsFile());
}
const readMeta = () => readJson(metaFile(), {}) || {};

/** Library listing (newest first). */
export function listLib() {
  const dir = libDir();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => LIB_NAME_RE.test(f) && fs.statSync(path.join(dir, f)).isFile()); } catch { return []; }
  const meta = readMeta(); const tags = readTags();
  return files.map((name) => {
    const m = meta[name] || {};
    const st = fs.statSync(path.join(dir, name));
    const ext = path.extname(name);
    return {
      name, kind: IMAGE_EXT.has(ext) ? 'image' : 'video', duration: m.duration ?? null, width: m.width ?? null, height: m.height ?? null,
      size: st.size, addedAt: m.addedAt || st.mtime.toISOString(), orig: m.orig || name, source: m.source || null,
      tags: tags[name] || tags[name.replace(/\.[^.]+$/, '')] || [],
      url: `/broll-lib/files/${name}?v=${Math.round(st.mtimeMs)}`,
      thumb: fs.existsSync(thumbOf(name)) ? `/broll-lib/thumbs/${name.replace(/\.[^.]+$/, '')}.jpg?v=${Math.round(st.mtimeMs)}` : null,
    };
  }).sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
}
export const libCount = () => { try { return fs.readdirSync(libDir()).filter((f) => LIB_NAME_RE.test(f)).length; } catch { return 0; } };

/** Library file path by name (name validated by regex, never a path); missing → throw 404. */
export function libFile(name) {
  if (!LIB_NAME_RE.test(String(name))) throw httpErr(400, 'invalid clip name');
  const f = path.join(libDir(), name);
  if (!fs.existsSync(f)) throw httpErr(404, 'clip not found in the library: ' + name);
  return f;
}

/** ffprobes one image/video file: {kind, duration, width, height}. ext: the real extension (.part temp file). Broken / no picture → throw 422. */
export async function probeMedia(file, ext = path.extname(file).toLowerCase()) {
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', file], { timeoutMs: 30000 });
  let j = null; try { j = JSON.parse(r.out); } catch { /* ignore */ }
  const v = j?.streams?.find((s) => s.codec_type === 'video');
  if (!v || !(v.width > 0) || !(v.height > 0)) throw httpErr(422, 'file has no picture or is broken');
  const kind = IMAGE_EXT.has(ext) ? 'image' : 'video';
  const duration = kind === 'video' ? Number(j.format?.duration) : null;
  if (kind === 'video' && !(duration > 0.2)) throw httpErr(422, 'clip too short or broken (under 0.2 seconds)');
  return { kind, duration: kind === 'video' ? +duration.toFixed(2) : null, width: v.width, height: v.height };
}

/** 320 px thumbnail (frame at 1/3 of the clip, at most second 1). */
export async function makeThumb(file, out, duration = null) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const ss = duration ? Math.min(1, duration / 3) : 0;
  const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...(ss ? ['-ss', ss.toFixed(2)] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', out], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error('could not make the thumbnail: ' + r.out.trim().split(/\r?\n/).pop());
  return out;
}

/** Moves one uploaded file (tmp) into the library: checks extension, size, ffprobe; safe name; suggested tags; thumbnail. */
export async function addToLib(tmp, origName, { source = null } = {}) {
  const ext = path.extname(String(origName || '')).toLowerCase();
  if (!VIDEO_EXT.has(ext) && !IMAGE_EXT.has(ext)) throw httpErr(415, `format ${ext || '?'} is not supported (video mp4/mov/mkv/webm or image jpg/png/webp)`);
  const size = fs.statSync(tmp).size;
  if (size > (IMAGE_EXT.has(ext) ? MAX_LIB_IMAGE : MAX_LIB_VIDEO)) throw httpErr(413, `file ${path.basename(origName)} is too large`);
  const info = await probeMedia(tmp, ext);
  const dir = libDir(); fs.mkdirSync(dir, { recursive: true });
  let name = slugName(origName);
  const stem = name.replace(/\.[^.]+$/, '');
  // never reuse a name (even one already in the trash): an old edit pointing at it must not silently get a different clip
  const trashed = new Set(); try { for (const f of fs.readdirSync(path.join(dir, '.trash'))) { const m = /^\d{4}-\d\d-\d\dT[\d-]+Z-(.+)$/.exec(f); if (m) trashed.add(m[1]); } } catch { /* no trash yet */ }
  const taken = (n) => fs.existsSync(path.join(dir, n)) || trashed.has(n);
  for (let n = 2; taken(name); n++) name = `${stem.slice(0, 56)}-${n}${ext === '.jpeg' ? '.jpeg' : ext}`;
  fs.renameSync(tmp, path.join(dir, name));
  try { await makeThumb(path.join(dir, name), thumbOf(name), info.duration); } catch { /* no thumbnail: still usable */ }
  const meta = readMeta(); meta[name] = { ...info, size, addedAt: new Date().toISOString(), orig: path.basename(String(origName)).slice(0, 120), ...(source ? { source } : {}) };
  writeJsonAtomic(metaFile(), meta);
  const tags = suggestTags(origName);
  if (tags.length) { const all = readTags(); all[name] = tags; writeTags(all); }
  return listLib().find((x) => x.name === name);
}

/** Sets tags (replacing all) for one clip. */
export function setTags(name, tags) {
  libFile(name);
  const list = [...new Set((Array.isArray(tags) ? tags : []).map((x) => String(x).trim().toLowerCase().normalize('NFC').replace(/[,;:=\r\n#]/g, ' ').replace(/\s+/g, ' ').trim()).filter((x) => x && x.length <= 40))].slice(0, 20);
  const all = readTags(); all[name] = list; if (!list.length) delete all[name];
  writeTags(all);
  return list;
}

/** Moves to the trash (.trash/<timestamp>-<name>), never hard-deletes. Tags kept in .trash/tags-<…>.json for manual restore. */
export function trashLib(name) {
  const f = libFile(name);
  const trash = path.join(libDir(), '.trash'); fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.renameSync(f, path.join(trash, `${stamp}-${name}`));
  const all = readTags(); const tags = all[name] || [];
  if (tags.length) { fs.writeFileSync(path.join(trash, `${stamp}-${name}.tags.json`), JSON.stringify({ name, tags })); delete all[name]; writeTags(all); }
  try { fs.rmSync(thumbOf(name), { force: true }); } catch { /* ignore */ }
  const meta = readMeta(); delete meta[name]; writeJsonAtomic(metaFile(), meta);
  return true;
}

/** Empties the trash: hard-deletes files in .trash older than maxDays (called at server startup). Returns the number deleted. */
export function sweepTrash(maxDays = 30) {
  const trash = path.join(libDir(), '.trash'); let n = 0;
  let files = []; try { files = fs.readdirSync(trash); } catch { return 0; }
  const limit = Date.now() - maxDays * 86400e3;
  for (const f of files) {
    const fp = path.join(trash, f);
    try { const st = fs.lstatSync(fp); if (st.isFile() && st.mtimeMs < limit) { fs.rmSync(fp, { force: true }); n++; } } catch { /* ignore */ }
  }
  return n;
}

// ---- matching tags against the speech --------------------------------------------------------------------------------------------
/** Does the tag phrase match the word sequence starting at k? Accented tag: exact accents; unaccented tag (from a file name): compared without accents. */
const PUNCT_END = /[.,!?;:…)\]"”»]$/u;
/** Are two adjacent words one flow (no punctuation / silence between them)? */
const joined = (a, b) => !!a && !!b && !PUNCT_END.test(String(a.w).trim()) && !/^[("“«]/u.test(String(b.w).trim())
  && !(Number.isFinite(a.end) && Number.isFinite(b.start) && b.start - a.end > 0.35);
function phraseAt(words, k, tag) {
  const toks = tag.split(/\s+/).map(norm).filter((x) => x && !STOP_EN.has(x));
  if (!toks.length || k + toks.length > words.length) return 0;
  for (let j = 0; j < toks.length; j++) {
    const w = norm(words[k + j].w);
    if (ascii(toks[j]) ? fold(w) !== toks[j] && fold(w) !== toks[j].replace(/s$/, '') : w !== toks[j]) return 0;
    if (j < toks.length - 1 && !joined(words[k + j], words[k + j + 1])) return 0; // the phrase never crosses punctuation
  }
  // word boundary: a one-syllable tag must not match as part of a compound: the next word is a content word
  if (toks.length === 1 && isViSyllable(toks[0])) {
    const nx = words[k + 1];
    if (nx && joined(words[k], nx) && !isStop(nx.w)) return 0; // compound: the head comes first
  }
  return toks.length;
}
/** Words attached to a clip: join the words, strip punctuation at both ends. */
export const spotWord = (ws) => ws.map((w) => String(w.w).trim()).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
/** Where the speech hits a library clip's tag: [{from, to, name, tag}] (from/to: indices in words). */
export function libraryHits(words, lib) {
  const hits = [];
  for (const it of lib) {
    const tags = [...it.tags, ...(it.tags.length ? [] : suggestTags(it.orig || it.name))];
    for (let k = 0; k < words.length; k++) {
      for (const tg of tags) {
        const n = phraseAt(words, k, tg);
        if (n && !isStop(words[k].w)) { hits.push({ from: k, to: k + n - 1, name: it.name, tag: tg }); break; }
      }
    }
  }
  return hits;
}
/** Library clips matching one word/phrase (for "Change clip"): tag match against the word or an English query. */
export function libraryFor(text, lib, query = '') {
  const ws = String(text || '').split(/\s+/).filter(Boolean).map((w) => ({ w }));
  const qs = String(query || '').split(/\s+/).filter(Boolean).map((w) => ({ w }));
  const score = (it) => { let s = 0; for (const tg of it.tags) for (const arr of [ws, qs]) for (let k = 0; k < arr.length; k++) s += phraseAt(arr, k, tg) * 2; return s; };
  return lib.map((it) => ({ it, s: score(it) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.it);
}

// ---- rule-based spot picking (when the LLM fails / is off) — idea from match.py: skip fillers and retaken words ----------------------------------
/** A word retaken right after (within 3 s) → the first take was a stumble, never place a clip on it. */
export function retaken(words) {
  const bad = new Set();
  for (let k = 0; k < words.length; k++) {
    const key = norm(words[k].w); if (!key || isStop(key)) continue;
    for (let j = k + 1; j < words.length && words[j].start - words[k].start < 3; j++) if (norm(words[j].w) === key) { bad.add(k); break; }
  }
  return bad;
}
/**
 * Rule-based noun phrase: take a WHOLE run of consecutive content words (between 2 function words / punctuation / silences),
 * never split a compound: a 2–4 word run is taken whole, longer runs (a whole clause) are skipped.
 * A lone word is only taken when it is an abbreviation (VGA, PC) or a long English word.
 */
export function ruleSpots(words) {
  const bad = retaken(words); const out = [];
  const pair = new Set();
  for (let i = 0; i + 1 < words.length; i++) if (STOP_PAIRS.has(`${norm(words[i].w)} ${norm(words[i + 1].w)}`) && joined(words[i], words[i + 1])) { pair.add(i); pair.add(i + 1); }
  const content = (i) => !isStop(words[i].w) && !pair.has(i);
  for (let k = 0; k < words.length; k++) {
    if (!content(k)) continue;
    let j = k;
    while (j + 1 < words.length && content(j + 1) && joined(words[j], words[j + 1])) j++;
    const n = j - k + 1; const from = k; k = j;
    if (n > 4) continue;
    if (words.slice(from, j + 1).some((_, i) => bad.has(from + i))) continue; // contains a stumbled / retaken word: skip the whole run, never split it
    const raw = String(words[from].w).replace(/[^\p{L}\p{N}]/gu, '');
    const acr = n === 1 && /^[A-Z0-9]{2,6}$/.test(raw) && /[A-Z]/.test(raw);
    if (n === 1 && !acr && (isViSyllable(raw) || [...raw].length < 5)) continue;
    const text = words.slice(from, j + 1).map((w) => norm(w.w)).join(' ');
    out.push({ from, to: j, text, query: text, score: (acr ? 1.5 : 0) + Math.min(n, 3) + [...text].length / 20 });
  }
  return out;
}

/** Prompt for the LLM: pick spots worth inserting a clip + a short English query. */
export function spotPrompt(words, { max, tags = [] }) {
  const list = words.map((w, k) => `${k}:${w.w}`).join(' ');
  return `You are a short-video editor. Below is the speech (index:word) of a video of someone talking to camera.
Pick at most ${max} spots worth inserting an illustrative clip (b-roll): places mentioning CONCRETE VISIBLE NOUNS (objects, places, animals, food, vehicles, specific activities).
Do not pick: fillers, pronouns, abstract concepts, the opening line, retaken words (stumbled then repeated).
Each spot: from/to = first/last word index of the phrase, query = a short 1–3 word ENGLISH query for stock footage (e.g. "rice field", "coffee cup").
${tags.length ? `The user already has clips tagged: ${tags.slice(0, 80).join(', ')}. Prefer spots matching these tags.\n` : ''}Return JSON only: {"spots":[{"from":0,"to":1,"query":"..."}]}
Speech: ${list}`;
}
/** Reads the LLM JSON → valid [{from, to, query}]. */
export function parseSpots(text, n) {
  const m = /\{[\s\S]*\}/.exec(String(text || ''));
  if (!m) return [];
  let j; try { j = JSON.parse(m[0]); } catch { return []; }
  const out = [];
  for (const s of Array.isArray(j?.spots) ? j.spots : []) {
    const from = Number(s?.from); const to = Number(s?.to ?? s?.from);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= n || to - from > 5) continue;
    const query = String(s?.query || '').replace(/[^\p{L}\p{N} -]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    out.push({ from, to, query });
  }
  return out;
}

// ---- placement rules (output seconds) ------------------------------------------------------------------------------------------
/** Output ranges with no insertion: zooms (emphasis), big graphics, the quote, hook text. */
export function avoidSpans(edl) {
  const tl = timelineOf(edl); const out = [];
  for (const z of edl.zooms || []) { const a = toOutputNearest(tl, z.at); out.push([a, a + z.dur]); }
  for (const g of edl.graphics || []) {
    if (['sticker', 'price_tag'].includes(g.type) && !(g.box && g.box.w * g.box.h > 0.25 * OUT.width * OUT.height)) continue;
    out.push([toOutputNearest(tl, g.start), toOutputNearest(tl, g.end)]);
  }
  if (edl.quote) out.push([toOutputNearest(tl, edl.quote.start), toOutputNearest(tl, edl.quote.end)]);
  if (edl.hookText) out.push([0, edl.hookText.until]);
  return out;
}
/**
 * Places clips: cands [{a (output second of the first word), b (output second of the last word), score, …}] → [{start, end, …}] (output seconds).
 * Rules: minLen–maxLen long, ≥ minGap apart, not inside the opening hook, total ≤ maxShare × duration, never covering avoid.
 */
export function placeBroll(cands, { duration, avoid = [], hookEnd = 0, taken = [], rules = RULES } = {}) {
  const R = { ...RULES, ...rules };
  const t0 = Math.max(R.hook, hookEnd);
  const budget = R.maxShare * duration;
  const chosen = taken.map((x) => ({ ...x, fixed: true }));
  let used = chosen.reduce((s, x) => s + (x.end - x.start), 0);
  const clash = (a, b) => avoid.some(([x, y]) => a < y - 1e-3 && x < b - 1e-3)
    || chosen.some((c) => a < c.end + R.minGap - 1e-3 && c.start < b + R.minGap - 1e-3);
  const order = [...cands].sort((p, q) => (q.score || 0) - (p.score || 0) || p.a - q.a);
  for (const c of order) {
    // start: right before the word; if a zoom/graphic is in the way, try just after the forbidden range (≤ 0.6 s after the word) and cut short before the next range
    const s0 = Math.max(t0, c.a - 0.15);
    const starts = [s0, ...avoid.map(([, y]) => y + 0.02).filter((y) => y > s0 && y <= c.a + 0.6)].map(r2);
    for (const start of starts) {
      if (start > c.a + 0.6) continue; // the word is inside the hook / too far from it
      let len = Math.min(R.maxLen, Math.max(R.minLen, c.b - c.a + 1.2));
      len = Math.min(len, duration - R.tailPad - start);
      const nextAv = avoid.reduce((m, [x]) => (x > start + 1e-3 && x < m ? x : m), Infinity);
      if (start + len > nextAv - 0.02) len = nextAv - 0.02 - start;
      if (len < R.minLen - 1e-6) continue;
      if (used + len > budget + 1e-6) { len = budget - used; if (len < R.minLen - 1e-6) continue; }
      const end = r2(start + len);
      if (clash(start, end)) continue;
      chosen.push({ ...c, start, end }); used += end - start;
      break;
    }
  }
  return chosen.filter((x) => !x.fixed).sort((p, q) => p.start - q.start);
}

// ---- EDL: danh sách b-roll -----------------------------------------------------------------------------------------
/** Converts an output range [a, b] → EDL items (source seconds). */
export function toEdlItem(edl, a, b, rest) {
  const tl = timelineOf(edl);
  return { start: +outputToSource(tl, a).toFixed(3), end: +outputToSource(tl, b).toFixed(3), ...rest };
}
/** Output range of one item: take only the start (source seconds) then add the output length (it stays one block across cuts). */
export function outSpan(edl, it, tl = timelineOf(edl)) {
  const a = toOutputNearest(tl, it.start); const b = toOutputNearest(tl, it.end);
  return [a, Math.max(a, b)];
}
/**
 * Filters the b-roll list (state / manual tweaks) for the current EDL: drops items starting in a dropped span, missing files, too short, overlapping
 * the previous item. Returns {list, warnings}.
 */
export function fitBroll(edl, list) {
  const tl = timelineOf(edl); const out = []; const warnings = []; let last = -1;
  for (const it of [...(list || [])].sort((p, q) => p.start - q.start)) {
    if (!inKeep(tl, it.start)) { warnings.push(`b-roll "${it.word || path.basename(it.file)}" starts in a dropped span, not inserted`); continue; }
    if (!fs.existsSync(it.file)) { warnings.push(`b-roll ${path.basename(it.file)} file is gone (deleted from the library?), not inserted`); continue; }
    const [a, b] = outSpan(edl, it, tl);
    if (b - a < 0.3) continue;
    if (a < last - 1e-3) { warnings.push(`b-roll at ${a.toFixed(1)} s overlaps the previous clip, dropped`); continue; }
    out.push({ start: it.start, end: it.end, file: it.file, source: it.source, word: String(it.word || '').slice(0, 80), credit: it.credit || null });
    last = b;
  }
  return { list: out, warnings };
}

/** Credit line for a free clip (read from the .json next to it). */
export function creditOf(file) {
  const j = readJson(file.replace(/\.[^.]+$/, '.json'));
  if (!j) return null;
  const s = (x, n = 300) => (typeof x === 'string' ? x.slice(0, n) : null);
  return { id: String(j.id ?? ''), author: s(j.author, 120), authorUrl: s(j.authorUrl), page: s(j.pageUrl), license: s(j.license, 120) };
}

/** Resolves a name (from Studio / API) → absolute path, only in the library or edits/<id>/broll/. */
export function resolveBrollFile(dir, source, name) {
  if (!SOURCES.includes(source)) throw httpErr(400, 'invalid b-roll source');
  if (source === 'mine') return libFile(name);
  if (!STOCK_NAME_RE.test(String(name)) || !String(name).startsWith(source + '-')) throw httpErr(400, 'invalid downloaded clip name');
  const f = path.join(dir, 'broll', name);
  if (!fs.existsSync(f)) throw httpErr(404, 'clip not downloaded: ' + name);
  return f;
}

/** For Studio: EDL item → {start, end (output seconds), source, file (name), word, credit, url, thumb, kind}. */
export function brollView(edl, id, dir) {
  const tl = timelineOf(edl); const lib = libDir();
  return (edl.broll || []).map((it) => {
    const [a, b] = outSpan(edl, it, tl);
    const name = path.basename(it.file);
    const mine = it.source === 'mine' && path.dirname(path.resolve(it.file)) === lib;
    const stock = it.source !== 'mine' && path.dirname(path.resolve(it.file)) === path.join(dir, 'broll');
    let st = null; try { st = fs.statSync(it.file); } catch { /* file missing */ }
    const v = st ? `?v=${Math.round(st.mtimeMs)}` : '';
    const kind = IMAGE_EXT.has(path.extname(name).toLowerCase()) ? 'image' : 'video';
    return {
      start: r2(a), end: r2(b), source: it.source, file: name, word: it.word || '', credit: it.credit || null, kind, missing: !st,
      url: mine ? `/broll-lib/files/${name}${v}` : stock ? `/edits/${id}/broll/${name}${v}` : null,
      thumb: mine ? (fs.existsSync(thumbOf(name)) ? `/broll-lib/thumbs/${name.replace(/\.[^.]+$/, '')}.jpg${v}` : null)
        : stock && fs.existsSync(it.file.replace(/\.mp4$/, '.jpg')) ? `/edits/${id}/broll/${name.replace(/\.mp4$/, '.jpg')}${v}` : null,
    };
  });
}

// ---- planning at build time ---------------------------------------------------------------------------------------------
/**
 * Picks spots + clips for one build. mode: 'mine' | 'free'. words = edl.captions.words (source seconds, kept words only).
 * llm(prompt) → string (optional; error → rules). stock: {available(), pick(query, {orientation}) → {file, credit, source}} (optional).
 * Returns {items (EDL items), spots, warnings, engine}.
 */
/** Candidate spots (output seconds) from library tags + LLM/rules. Returns {cands, engine, warnings, duration, max, lib}. */
export async function brollCandidates(edl, { llm = null, lib = listLib() } = {}) {
  const warnings = [];
  const words = (edl.captions?.words || []).filter((w) => w && Number.isFinite(w.start));
  const tl = timelineOf(edl); const duration = outputDuration(tl);
  const max = Math.max(1, Math.min(12, Math.floor(duration / 6)));
  if (!words.length || duration < 6) return { cands: [], engine: null, warnings: ['video too short / no speech: no b-roll inserted'], duration, max, lib };
  const outOf = (k) => toOutputNearest(tl, words[k].start); const endOf = (k) => toOutputNearest(tl, words[k].end);
  // 1. spots matching library tags (most reliable: the user named them)
  const hits = libraryHits(words, lib);
  // 2. spots the LLM picked (with an English query); error → rules
  let picks = []; let engine = 'rules';
  if (llm) {
    try {
      const tags = [...new Set(lib.flatMap((x) => x.tags))];
      picks = parseSpots(await llm(spotPrompt(words, { max: max * 2, tags })), words.length);
      if (picks.length) engine = 'llm'; else warnings.push('the LLM picked no b-roll spots: using simple rules');
    } catch (e) { warnings.push(`the LLM spot picking failed (${String(e.message).slice(0, 80)}): using simple rules`); }
  }
  if (!picks.length) picks = ruleSpots(words).map((s) => ({ from: s.from, to: s.to, query: s.query, score: s.score, rule: true }));
  const bad = retaken(words);
  const cands = [];
  // lang: language of the free-clip search keywords (the LLM writes English; rules / tags stay as written → locale passed to Pexels/Pixabay)
  const langOf = (q) => (/[^\x00-\x7f]/.test(q) || q.split(/\s+/).some((w) => isViSyllable(w) && w.length > 1) ? 'vi' : 'en');
  for (const h of hits) if (!bad.has(h.from)) cands.push({ a: outOf(h.from), b: endOf(h.to), from: h.from, to: h.to, word: spotWord(words.slice(h.from, h.to + 1)), query: h.tag, lang: langOf(h.tag), mine: h.name, score: 10 + (h.to - h.from) });
  for (const p of picks) {
    if (bad.has(p.from)) continue;
    const word = spotWord(words.slice(p.from, p.to + 1));
    if (!word) continue;
    const m = libraryFor(word, lib, p.query)[0];
    const query = p.query || norm(word);
    cands.push({ a: outOf(p.from), b: endOf(p.to), from: p.from, to: p.to, word, query, lang: p.rule ? 'vi' : langOf(query), mine: m?.name || null, score: (m ? 8 : 4) + (p.score || 0) / 10, rule: !!p.rule });
  }
  return { cands, engine, warnings, duration, max, lib };
}

/** Spot suggestions for the "Find b-roll" button: placed by rules, avoiding existing clips. Returns {spots: [{start, end, word, query, mine: [names…]}], engine, warnings}. */
export async function suggestSpots(edl, { llm = null, taken: cur = null } = {}) {
  const c = await brollCandidates(edl, { llm });
  const tl = timelineOf(edl);
  // cur: b-roll currently in Studio (output seconds, not yet saved) — takes priority over edl.broll on disk
  const taken = Array.isArray(cur) ? cur.map((x) => ({ start: x.start, end: x.end }))
    : (edl.broll || []).map((it) => { const [start, end] = outSpan(edl, it, tl); return { start, end }; });
  // one spot per phrase (a repeated "RAM … RAM" gives no duplicate suggestion): keep the highest-scored
  const seenW = new Set();
  const uniq = [...c.cands].sort((p, q) => (q.score || 0) - (p.score || 0) || p.a - q.a).filter((x) => { const k = fold(x.word); if (seenW.has(k)) return false; seenW.add(k); return true; });
  const placed = placeBroll(uniq, { duration: c.duration, avoid: avoidSpans(edl), hookEnd: hookDur(tl), taken }).slice(0, c.max);
  const spots = placed.map((p) => ({
    start: p.start, end: p.end, word: p.word, query: p.query, lang: p.lang || 'vi',
    mine: [...new Set([p.mine, ...libraryFor(p.word, c.lib, p.query).map((x) => x.name)].filter(Boolean))].slice(0, 4),
  }));
  return { spots, engine: c.engine, warnings: c.warnings };
}

/**
 * Picks spots + clips for one build. mode: 'mine' | 'free'. (see brollCandidates)
 * stock: {available(), pick(query, {orientation}) → {file, credit, source}} (optional). Returns {items (EDL items), spots, warnings, engine}.
 */
export async function planBroll(edl, { mode, dir, llm = null, stock = null, log = () => {} }) {
  const { cands, engine, warnings, duration, max } = await brollCandidates(edl, { llm });
  if (!cands.length) return { items: [], spots: [], warnings, engine };
  const tl = timelineOf(edl);
  // my clips only: spots with no matching clip are dropped (never filled with an unrelated clip)
  const usable = mode === 'free' ? cands : cands.filter((c) => c.mine);
  const placed = placeBroll(usable, { duration, avoid: avoidSpans(edl), hookEnd: hookDur(tl) }).slice(0, max);
  const items = []; const spots = [];
  const orientation = OUT.width < OUT.height ? 'portrait' : OUT.width > OUT.height ? 'landscape' : 'square';
  const usedMine = new Map();
  for (const c of placed) {
    spots.push({ start: c.start, end: c.end, word: c.word, query: c.query });
    // the same clip of mine appears at most twice
    if (c.mine && (usedMine.get(c.mine) || 0) < 2) {
      usedMine.set(c.mine, (usedMine.get(c.mine) || 0) + 1);
      items.push(toEdlItem(edl, c.start, c.end, { file: libFile(c.mine), source: 'mine', word: c.word.slice(0, 80), credit: null }));
      continue;
    }
    if (mode !== 'free' || !stock?.available()) continue;
    try {
      const got = await stock.pick(c.query, { orientation, dir, minDur: c.end - c.start });
      if (got) items.push(toEdlItem(edl, c.start, c.end, { file: got.file, source: got.source, word: c.word.slice(0, 80), credit: got.credit || null }));
    } catch (e) { warnings.push(`could not get a free clip for "${c.word}": ${String(e.message).slice(0, 120)}`); }
  }
  if (mode === 'free' && !stock?.available()) warnings.push('no Pexels/Pixabay key: using my clips only');
  log(`  b-roll (${engine}): ${items.length} clips · ${items.map((x) => `${x.source} "${x.word}"`).join(', ') || 'no matching spots'}`);
  return { items, spots, warnings, engine };
}

// ---- clip preparation + overlay layer (mux step) ----------------------------------------------------------------------------------
/** Output ranges to overlay: [{t0, t1, file, kind}] on the 30 fps grid. */
export function brollWindows(edl) {
  const tl = timelineOf(edl); const dur = outputDuration(tl);
  return (edl.broll || []).map((it) => {
    const [a, b] = outSpan(edl, it, tl);
    const t0 = Math.round(a * OUT.fps) / OUT.fps; const t1 = Math.min(Math.floor(dur * OUT.fps) / OUT.fps, Math.round(b * OUT.fps) / OUT.fps);
    return { t0: +t0.toFixed(4), t1: +t1.toFixed(4), file: it.file, kind: IMAGE_EXT.has(path.extname(it.file).toLowerCase()) ? 'image' : 'video' };
  }).filter((w) => w.t1 - w.t0 >= 2 / OUT.fps);
}

/**
 * ffmpeg command building one b-roll clip exactly W×H, D seconds, 30 fps, silent: fills the frame (scale up + centre crop,
 * no distortion). Longer clip → take the stretch at 1/3; shorter → slow to 0.75× then hold the last frame.
 */
export function prepArgs({ file, kind, srcDur, D, W, H, out }) {
  const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},setsar=1`;
  const enc = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(OUT.fps), '-t', D.toFixed(4), '-movflags', '+faststart', out];
  if (kind === 'image') return ['-hide_banner', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', String(OUT.fps), '-t', D.toFixed(4), '-i', file, '-vf', `${cover},format=yuv420p`, ...enc];
  if (srcDur >= D) {
    const ss = Math.max(0, Math.min(srcDur - D, (srcDur - D) / 3));
    return ['-hide_banner', '-loglevel', 'error', '-y', '-ss', ss.toFixed(3), '-i', file, '-vf', `${cover},fps=${OUT.fps},format=yuv420p`, ...enc];
  }
  const f = Math.max(0.75, srcDur / D); // speed (< 1 = slow)
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-vf', `setpts=PTS/${f.toFixed(4)},${cover},fps=${OUT.fps},tpad=stop_mode=clone:stop_duration=${(D + 1).toFixed(2)},format=yuv420p`, ...enc];
}

/** Builds (or reuses from the edits/<id>/broll-cache/ cache) the overlay clips. Returns [{t0, t1, clip}]. */
export async function prepBroll(dir, edl, { log = () => {} } = {}) {
  const wins = brollWindows(edl);
  if (!wins.length) return [];
  const cdir = path.join(dir, 'broll-cache'); fs.mkdirSync(cdir, { recursive: true });
  const W = OUT.width; const H = OUT.height; const out = []; const keep = new Set();
  for (const w of wins) {
    const D = +(w.t1 - w.t0).toFixed(4);
    let st; try { st = fs.statSync(w.file); } catch { log(`  b-roll: missing ${path.basename(w.file)}, skipped`); continue; }
    const sig = crypto.createHash('sha1').update(JSON.stringify(['br-v1', w.file, st.size, Math.round(st.mtimeMs), D, W, H])).digest('hex').slice(0, 16);
    const clip = path.join(cdir, `${sig}.mp4`); keep.add(path.basename(clip));
    if (!fs.existsSync(clip)) {
      let srcDur = D;
      if (w.kind === 'video') { const info = await probeMedia(w.file); srcDur = info.duration; }
      const tmp = clip.replace(/\.mp4$/, '.part.mp4');
      const r = await run('ffmpeg', prepArgs({ file: w.file, kind: w.kind, srcDur, D, W, H, out: tmp }), { timeoutMs: 10 * 60e3 });
      if (r.code !== 0 || !fs.existsSync(tmp)) { fs.rmSync(tmp, { force: true }); throw new Error(`building b-roll ${path.basename(w.file)} failed: ${r.out.trim().split(/\r?\n/).pop()}`); }
      fs.renameSync(tmp, clip);
      log(`  b-roll ${path.basename(w.file)} → ${w.t0.toFixed(2)}–${w.t1.toFixed(2)} s${w.kind === 'video' && srcDur < D ? ` (clip ${srcDur.toFixed(1)} s: slowed/held the last frame)` : ''}`);
    }
    out.push({ t0: w.t0, t1: w.t1, clip, sig });
  }
  try { for (const f of fs.readdirSync(cdir)) if (!keep.has(f)) fs.rmSync(path.join(cdir, f), { force: true }); } catch { /* ignore */ }
  return out;
}

/** Adds the b-roll layer to the mux filter_complex: above the background, below glass/graphics/subtitles. Returns the new stream label. */
export function brollOverlay(items, { args, fc, cur, next }) {
  items.forEach((b, k) => {
    args.push('-itsoffset', b.t0.toFixed(4), '-i', b.clip);
    const i = next();
    fc.push(`${cur}[${i}:v]overlay=0:0:eof_action=pass:enable='between(t,${b.t0.toFixed(4)},${(b.t1 - 0.5 / OUT.fps).toFixed(4)})'[br${k}]`);
    cur = `[br${k}]`;
  });
  return cur;
}

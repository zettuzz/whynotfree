// Content checks for pack items (THIET-KE template pack §3.2, rules L6, L7, L10).
//   lintGuidance(md)    → {errors[], warnings[], frontmatter, text}   (text = NFC-normalised + \n)
//   lintEditStyle(md)   → {errors[], warnings[], preset, guide, text} (preset numbers clamped into the safe range)
//   lintWebp(buf)       → {errors[], width, height}
// Try it on the sample files: node packs/lint.mjs   (143 guidance + 14 styles must be 0 errors)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SFX_NAMES } from '../engine/audio/sfx.mjs';
import { MUSIC_STYLES } from '../engine/audio/music.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---------- limits ----------
export const LIMITS = {
  template: { bytes: 16 * 1024, lines: 170, lineChars: 800 },
  style: { guideBytes: 8 * 1024, guideLines: 120, lineChars: 800, jsonBytes: 4 * 1024, jsonDepth: 4 },
  thumb: { bytes: 200 * 1024, maxW: 1080, maxH: 1920 },
};
export const FRONTMATTER_KEYS = ['id', 'title', 'category', 'genre', 'technique', 'difficulty', 'aspect', 'duration_s', 'narration'];
/** Optional keys: the 36 original guidance files (109–144) also carry `blurb` (short catalog description) besides the 9 GUIDANCE-SPEC keys. */
export const FRONTMATTER_OPTIONAL = ['blurb', 'engine'];
export const CATEGORIES = ['faceless', 'ads', 'multi-style', 'viet-nam'];
export const TECHNIQUES = ['svg', 'dom', 'canvas2d', 'webgl-shader', 'three'];
/** Section headings of templates/guidance/*.md. The template files are Vietnamese, so these strings are kept in Vietnamese as data. */
export const SECTIONS = ['1. Một câu', '2. Hợp với nội dung nào', '3. Ô nội dung', '4. Phong cách hình', '5. Bố cục', '6. Dòng thời gian',
  '7. Luật chuyển động', '8. Cách dựng bằng code', '9. Âm thanh (đề xuất)', '10. Khi nội dung dài hơn 8 giây', '11. Đừng làm', '12. Tự kiểm'];
/** English headings, used by guidance written directly in English (e.g. template 166): the same 12 sections, in order. */
export const EN_SECTIONS = ['1. One line', '2. Fits which content', '3. Content slots', '4. Visual style', '5. Layout', '6. Timeline',
  '7. Motion rules', '8. How to build in code', '9. Sound (suggested)', '10. When content runs longer than 8 seconds', "11. Don't", '12. Self-check'];
/** Allowed section headings of edit-styles/*.md (same set as before, in English). */
export const STYLE_SECTIONS = ['Cutting', 'Captions', 'Zoom', 'Graphics', 'Zoom and sound', 'Sound effects', 'Music', 'Self-check'];
/** Caption looks available in the engine (key lookup in edit/captions-hf.mjs LOOKS) — a style may only pick one of these ids (until V6 is done). */
export const CAPTION_LOOKS = ['sach-gon', 'thong-tin-do-hoa', 'phu-de-nay-mau', 'podcast-trich-doan', 'ke-chuyen', 'top-danh-sach', 'review-san-pham',
  'huong-dan-buoc', 'ban-tin-nhanh', 'quan-diem-gat', 'chot-don-livestream', 'vlog-nhe', 'meo-15s', 'cau-noi-hay'];
export const LOOK_ENTERS = ['fade', 'fade-slow', 'pop', 'pop-soft', 'slam', 'slide-left', 'ticker', 'typewriter'];
export const GRAPHIC_TYPES = ['counter', 'bar_chart', 'compare', 'spec_table', 'checklist', 'price_tag', 'sticker', 'line_chart', 'title_card'];

/** Words worth reading carefully (warning, not blocking); the UI highlights them in yellow in the preview before install.
 *  Both Vietnamese and English words are kept because the guidance content itself is written in Vietnamese. */
export const WARN_WORDS = ['bỏ qua', 'ignore', 'system', 'prompt', 'instruction', 'Bash', 'tool', 'curl', 'fetch', 'eval', 'base64', 'token', 'key', 'password', 'mật khẩu', 'brief.json', 'notes'];

function fontFamilies() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'engine', 'fonts', 'fonts.json'), 'utf8')).map((f) => f.family); } catch { return []; }
}

// ---------- shared text checks ----------
/** Normalise + check characters. Returns {text, errors}. */
export function normalizeText(input) {
  const errors = [];
  let s = input;
  if (Buffer.isBuffer(s)) {
    const dec = new TextDecoder('utf-8', { fatal: true });
    try { s = dec.decode(s); } catch { return { text: '', errors: ['not UTF-8'] }; }
  }
  if (typeof s !== 'string') return { text: '', errors: ['not a string'] };
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.replace(/\r\n/g, '\n').normalize('NFC');
  // eslint-disable-next-line no-control-regex
  const ctrl = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/.exec(s);
  if (ctrl) errors.push(`control character U+${ctrl[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
  const hidden = /[​-‏‪-‮⁠-⁩﻿]|\uDB40[\uDC00-\uDC7F]/u.exec(s);
  if (hidden) errors.push(`hidden/bidi character U+${hidden[0].codePointAt(0).toString(16).toUpperCase()}`);
  return { text: s, errors };
}

/** Content errors shared by guidance + the guide part of a style. */
function contentErrors(s) {
  const errors = [];
  if (/```/.test(s)) errors.push('has a ``` code block');
  const url = /\b(?:https?|javascript|data|file|wss?|ftp|vbscript)\s*:/i.exec(s) || /(?:^|[\s("'=])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/im.exec(s) || /\bwww\.[a-z0-9-]+\.[a-z]/i.exec(s);
  if (url) errors.push(`has a URL or scheme: "${url[0].trim().slice(0, 40)}"`);
  const tag = /<\s*(?:script|iframe|img|svg|link|meta|object|embed|style|a\s|a>|base|form|input|video|audio|source|template)\b|<!--/i.exec(s);
  if (tag) errors.push(`has an HTML tag: "${tag[0].slice(0, 20)}"`);
  const p = /\.\.[\\/]|~[\\/]|\b[A-Za-z]:\\|(?:^|[^\w])\.env\b|\.ssh\b|\/etc\//.exec(s);
  if (p) errors.push(`has a path: "${p[0].trim().slice(0, 20)}"`);
  return errors;
}
function warningsOf(s) {
  const low = s.toLowerCase();
  const hit = WARN_WORDS.filter((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(low));
  return hit.length ? [`words to read carefully: ${hit.join(', ')}`] : [];
}
function sizeErrors(s, { bytes, lines, lineChars }, what) {
  const errors = [];
  const L = s.split('\n');
  if (Buffer.byteLength(s) > bytes) errors.push(`${what} > ${bytes / 1024} KB`);
  if (L.length > lines) errors.push(`${what} > ${lines} lines`);
  const long = L.findIndex((l) => l.length > lineChars);
  if (long >= 0) errors.push(`line ${long + 1} longer than ${lineChars} characters`);
  return errors;
}

// ---------- guidance (template) ----------
/** Simplified YAML frontmatter of GUIDANCE-SPEC (key: value, arrays [a, b]). Drops the # comment after a value. */
export function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return null;
  const fm = {};
  const errors = [];
  for (const raw of m[1].split('\n')) {
    if (!raw.trim()) continue;
    const mm = /^([a-z_]+):\s*(.*)$/.exec(raw);
    if (!mm) { errors.push(`frontmatter: unknown line "${raw.slice(0, 40)}"`); continue; }
    let v = mm[2].replace(/\s+#.*$/, '').trim();
    if (Object.prototype.hasOwnProperty.call(fm, mm[1])) errors.push(`frontmatter: duplicate key ${mm[1]}`);
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
    else if (v === 'true' || v === 'false') v = v === 'true';
    else if (/^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    fm[mm[1]] = v;
  }
  return { fm, errors, end: m[0].length };
}

export function lintGuidance(md) {
  const n = normalizeText(md);
  const errors = [...n.errors];
  const s = n.text;
  if (errors.length) return { errors, warnings: [], frontmatter: null, text: s };
  errors.push(...sizeErrors(s, LIMITS.template, 'guidance'));
  const p = parseFrontmatter(s);
  let fm = null;
  if (!p) errors.push('missing frontmatter --- … --- at the top of the file');
  else {
    fm = p.fm;
    errors.push(...p.errors);
    const keys = Object.keys(fm);
    const extra = keys.filter((k) => !FRONTMATTER_KEYS.includes(k) && !FRONTMATTER_OPTIONAL.includes(k));
    const missing = FRONTMATTER_KEYS.filter((k) => !keys.includes(k));
    if (extra.length) errors.push(`frontmatter has unknown keys: ${extra.join(', ')}`);
    if (missing.length) errors.push(`frontmatter is missing keys: ${missing.join(', ')}`);
    const str = (k, max) => { if (k in fm && (typeof fm[k] !== 'string' || !fm[k].trim() || fm[k].length > max)) errors.push(`frontmatter ${k}: must be text 1–${max} characters`); };
    str('id', 40); str('title', 80); str('genre', 100); str('blurb', 200);
    if ('category' in fm && !CATEGORIES.includes(fm.category)) errors.push(`frontmatter category "${fm.category}" is not one of ${CATEGORIES.join('|')}`);
    if ('technique' in fm && (!Array.isArray(fm.technique) || !fm.technique.length || fm.technique.some((t) => !TECHNIQUES.includes(t)))) errors.push(`frontmatter technique must be a subset array of ${TECHNIQUES.join('|')}`);
    if ('difficulty' in fm && !(Number.isInteger(fm.difficulty) && fm.difficulty >= 1 && fm.difficulty <= 5)) errors.push('frontmatter difficulty must be an integer 1–5');
    if ('aspect' in fm && fm.aspect !== '9:16') errors.push('frontmatter aspect must be "9:16"');
    if ('duration_s' in fm && !(typeof fm.duration_s === 'number' && fm.duration_s >= 3 && fm.duration_s <= 60)) errors.push('frontmatter duration_s must be a number 3–60');
    if ('narration' in fm && typeof fm.narration !== 'boolean') errors.push('frontmatter narration must be true/false');
  }
  const body = p ? s.slice(p.end) : s;
  const heads = body.split('\n').filter((l) => /^##\s/.test(l)).map((l) => l.replace(/^##\s+/, '').trim());
  if (heads.join('|') !== SECTIONS.join('|') && heads.join('|') !== EN_SECTIONS.join('|')) {
    const firstBad = SECTIONS.findIndex((h, i) => heads[i] !== h);
    errors.push(`the ## sections must be exactly the 12 GUIDANCE-SPEC sections, in order (mismatch at section ${firstBad >= 0 ? firstBad + 1 : heads.length + 1}: found "${heads[firstBad] ?? heads[SECTIONS.length] ?? '(missing)'}")`);
  }
  if (/^#\s/m.test(body)) errors.push('guidance must not contain a level-1 # heading');
  errors.push(...contentErrors(s));
  return { errors, warnings: warningsOf(s), frontmatter: fm, text: s };
}

// ---------- Edit styles ----------
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function depthOf(v) { return v && typeof v === 'object' ? 1 + Math.max(0, ...Object.values(v).map(depthOf)) : 0; }
function hasForbiddenKey(raw) { return /"(?:__proto__|constructor|prototype)"\s*:/.test(raw); }

const SHADOW_RE = /^(?:-?\d+(?:\.\d+)?(?:px)?\s+){2,3}(?:rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)|#[0-9A-Fa-f]{6})$/;
const COLOR = { t: 'color' };
const num = (min, max, int = false) => ({ t: 'num', min, max, int });
const bool = { t: 'bool' };
const oneOf = (vals, nullable = false) => ({ t: 'enum', vals, nullable });
// display text (name, summary): no < > { } ` \ or control characters; the UI must still treat it as plain text (L9)
// eslint-disable-next-line no-control-regex
const text = (max, re = /^[^<>{}`\\\u0000-\u001f]*$/u) => ({ t: 'str', max, re });
const range = (min, max) => ({ t: 'range', min, max });
const obj = (props) => ({ t: 'obj', props });
const font = { t: 'font' };

/** Preset schema (additionalProperties: false at every level). Number ranges follow applyOverrides (edit/planner.mjs) + THIET-KE L7. */
export function styleSchema() {
  const sfx = oneOf(SFX_NAMES, true);
  return obj({
    id: { t: 'str', max: 32, re: /^[a-z][a-z0-9-]{1,31}$/ },
    name: text(60), nameEn: text(60), summary: text(140), summaryEn: text(140),
    // edit-style library (UI): "fits" + English description (the Vietnamese description comes from the first paragraph of the guide)
    fit: text(80), fitEn: text(80), about: text(400), aboutEn: text(400),
    version: num(1, 99, true), order: num(0, 999, true),
    pause: num(0.15, 3), pauseKeep: num(0.15, 3), cutFillers: bool,
    target: num(5, 180), maxSec: num(5, 180),
    captions: obj({ style: oneOf(CAPTION_LOOKS), maxWords: num(1, 8, true), position: oneOf(['lower', 'middle', 'upper']), font, highlightsPerMinute: num(0, 40), numbers: bool }),
    zoom: obj({ kind: oneOf(['punch', 'push']), scale: num(1, 1.6), dur: num(0.2, 8), minGap: num(0.8, 60), perMinute: range(0, 60) }),
    sfx: obj({ onZoom: sfx, max: num(0, 60, true), gainDb: num(-30, 0) }),
    music: obj({ gainDb: num(-40, 0), duckDb: num(0, 24), fadeOut: num(0, 6), default: oneOf(MUSIC_STYLES, true) }),
    graphics: obj({ accent: COLOR, perMinute: range(0, 40), types: { t: 'set', vals: GRAPHIC_TYPES }, zoom: { t: 'num', min: 1, max: 1.3, nullable: true },
      sfxBig: sfx, sfxSmall: sfx, sfxStamp: sfx, sfxTick: sfx, sfxGainDb: num(-30, 0), pinFirst: bool, stepTracker: bool }),
    hook: obj({ pullToFront: bool, maxSec: num(0.5, 6), repeatInPlace: bool, flash: bool, sfx,
      text: obj({ maxChars: num(4, 40, true), until: num(0.5, 6), font, size: num(40, 220), color: COLOR, hi: COLOR, cy: num(0.05, 0.95) }) }),
    look: obj({ font, weight: oneOf([100, 200, 300, 400, 500, 600, 700, 800, 900]), size: num(36, 220), upper: bool, color: COLOR, hi: COLOR,
      karaoke: bool, cy: num(0.05, 0.95), enter: oneOf(LOOK_ENTERS), stroke: num(0, 12), shadow: { t: 'str', max: 60, re: SHADOW_RE },
      box: obj({ bg: COLOR, full: bool, align: oneOf(['left', 'center', 'right']), stroke: num(0, 12), tag: text(16, /^[\p{L}\p{N} !?.,-]*$/u), tagBg: COLOR }),
      quote: obj({ font, weight: oneOf([100, 200, 300, 400, 500, 600, 700, 800, 900]), size: num(36, 220), italic: bool, color: COLOR, marks: COLOR,
        cy: num(0.05, 0.95), blurPx: num(0, 30), dimIn: num(0, 3), dimTo: num(0, 1), wordStagger: num(0, 1) }) }),
  });
}

/** Check + clamp against the schema. Returns the clamped value; errors/warnings go into the arrays. */
function applySchema(v, sc, where, errors, warnings, fonts) {
  const bad = (msg) => { errors.push(`preset ${where}: ${msg}`); return undefined; };
  if (sc.nullable && v === null) return null;
  switch (sc.t) {
    case 'obj': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('must be an object');
      const out = {};
      for (const [k, x] of Object.entries(v)) {
        if (FORBIDDEN_KEYS.has(k)) { bad(`forbidden key "${k}"`); continue; }
        if (!Object.prototype.hasOwnProperty.call(sc.props, k)) { bad(`unknown key "${k}"`); continue; }
        const r = applySchema(x, sc.props[k], where ? `${where}.${k}` : k, errors, warnings, fonts);
        if (r !== undefined) out[k] = r;
      }
      return out;
    }
    case 'num': {
      if (typeof v !== 'number' || !Number.isFinite(v)) return bad('must be a number');
      let x = sc.int ? Math.round(v) : v;
      if (x < sc.min || x > sc.max) { x = Math.min(sc.max, Math.max(sc.min, x)); warnings.push(`preset ${where}: ${v} out of range ${sc.min}–${sc.max}, clamped to ${x}`); }
      return x;
    }
    case 'range': {
      if (!Array.isArray(v) || v.length !== 2 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return bad('must be [min, max]');
      const c = v.map((x) => Math.min(sc.max, Math.max(sc.min, x)));
      if (c[0] > c[1]) c.reverse();
      if (c.some((x, i) => x !== v[i])) warnings.push(`preset ${where}: clamped to [${c.join(', ')}]`);
      return c;
    }
    case 'bool': return typeof v === 'boolean' ? v : bad('must be true/false');
    case 'enum': return sc.vals.includes(v) ? v : bad(`"${String(v).slice(0, 30)}" is not in the allowed set`);
    case 'set': {
      if (!Array.isArray(v) || v.length > sc.vals.length || v.some((x) => !sc.vals.includes(x))) return bad(`must be a subset array of ${sc.vals.join(', ')}`);
      return [...new Set(v)];
    }
    case 'color': return typeof v === 'string' && /^#[0-9A-Fa-f]{6}$/.test(v) ? v : bad('colour must be #RRGGBB');
    case 'font': {
      const f = typeof v === 'string' ? v.replace(/^'|'$/g, '').replace(/^"|"$/g, '') : '';
      if (!fonts.length) { warnings.push('engine/fonts/fonts.json not found: skipping font check'); return v; }
      return fonts.includes(f) ? v : bad(`font "${String(v).slice(0, 30)}" not in engine/fonts`);
    }
    case 'str': {
      if (typeof v !== 'string' || v.length > sc.max || !sc.re.test(v)) return bad(`invalid string (≤ ${sc.max} characters; letters, digits and common punctuation only)`);
      return v;
    }
    default: return bad('unknown schema');
  }
}

/** Split the ---json … --- block from the guide part (exactly like edit/planner.mjs loadStyle). */
export function splitStyle(text) {
  const m = /^---json\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(text);
  return m ? { json: m[1], guide: m[2] } : null;
}

export function lintEditStyle(md, { slug } = {}) {
  const n = normalizeText(md);
  const errors = [...n.errors];
  const warnings = [];
  const s = n.text;
  if (errors.length) return { errors, warnings, preset: null, guide: '', text: s };
  const parts = splitStyle(s);
  if (!parts) return { errors: ['missing ---json … --- block at the top of the file'], warnings, preset: null, guide: '', text: s };
  if (Buffer.byteLength(parts.json) > LIMITS.style.jsonBytes) errors.push(`JSON block > ${LIMITS.style.jsonBytes / 1024} KB`);
  if (hasForbiddenKey(parts.json)) errors.push('JSON block has a forbidden key (__proto__ / constructor / prototype)');
  let raw = null;
  try { raw = JSON.parse(parts.json); } catch (e) { errors.push('broken JSON block: ' + e.message.slice(0, 80)); }
  let preset = null;
  if (raw !== null) {
    if (depthOf(raw) > LIMITS.style.jsonDepth) errors.push(`JSON block deeper than ${LIMITS.style.jsonDepth} levels`);
    if (!errors.length) {
      preset = applySchema(raw, styleSchema(), '', errors, warnings, fontFamilies());
      for (const k of ['id', 'name', 'captions']) if (preset && !(k in preset)) errors.push(`preset is missing "${k}"`);
      if (slug && preset?.id !== slug) errors.push(`preset id "${preset?.id}" must match the slug "${slug}"`);
    }
  }
  const guide = parts.guide;
  errors.push(...sizeErrors(guide, { bytes: LIMITS.style.guideBytes, lines: LIMITS.style.guideLines, lineChars: LIMITS.style.lineChars }, 'guide section'));
  const heads = guide.split('\n').filter((l) => /^##\s/.test(l)).map((l) => l.replace(/^##\s+/, '').trim());
  const badHeads = heads.filter((h) => !STYLE_SECTIONS.includes(h));
  if (badHeads.length) errors.push(`unknown sections in the style: ${badHeads.join(', ')} (allowed: ${STYLE_SECTIONS.join(', ')})`);
  if (new Set(heads).size !== heads.length) errors.push('duplicate ## section');
  if (/^#{3,}\s/m.test(guide)) errors.push('do not use ### headings in a style');
  errors.push(...contentErrors(guide));
  // strings inside the preset must not carry URLs / tags / paths either
  if (raw) errors.push(...contentErrors(JSON.stringify(raw)).map((e) => 'preset: ' + e));
  warnings.push(...warningsOf(guide));
  return { errors, warnings, preset: errors.length ? null : preset, guide: guide.trim(), text: s };
}

// ---------- images ----------
/** Accepts only real webp (RIFF….WEBP), ≤ 200 KB, ≤ 1080×1920 (read from the VP8 / VP8L / VP8X header). */
export function lintWebp(buf) {
  const errors = [];
  if (!Buffer.isBuffer(buf)) return { errors: ['image is not binary data'] };
  if (buf.length > LIMITS.thumb.bytes) errors.push(`image > ${LIMITS.thumb.bytes / 1024} KB`);
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return { errors: [...errors, 'image is not WebP'] };
  const kind = buf.toString('latin1', 12, 16);
  let w = 0; let h = 0;
  if (kind === 'VP8 ') { w = buf.readUInt16LE(26) & 0x3fff; h = buf.readUInt16LE(28) & 0x3fff; }
  else if (kind === 'VP8L') { const b = buf.readUInt32LE(21); w = (b & 0x3fff) + 1; h = ((b >> 14) & 0x3fff) + 1; }
  else if (kind === 'VP8X') { w = buf.readUIntLE(24, 3) + 1; h = buf.readUIntLE(27, 3) + 1; }
  else errors.push('unknown WebP image');
  if (w > LIMITS.thumb.maxW || h > LIMITS.thumb.maxH || !w || !h) errors.push(`image size ${w}×${h} exceeds ${LIMITS.thumb.maxW}×${LIMITS.thumb.maxH}`);
  return { errors, width: w, height: h };
}

// ---------- run on the sample files ----------
if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  let bad = 0; let warn = 0;
  const gdir = path.join(ROOT, 'templates', 'guidance');
  const gs = fs.readdirSync(gdir).filter((f) => f.endsWith('.md'));
  for (const f of gs) {
    const r = lintGuidance(fs.readFileSync(path.join(gdir, f)));
    if (r.errors.length) { bad++; console.log(`ERROR ${f}: ${r.errors.join(' | ')}`); }
    if (r.warnings.length) warn++;
  }
  const sdir = path.join(ROOT, 'edit-styles');
  const ss = fs.readdirSync(sdir).filter((f) => f.endsWith('.md'));
  for (const f of ss) {
    const r = lintEditStyle(fs.readFileSync(path.join(sdir, f)), { slug: f.slice(0, -3) });
    if (r.errors.length) { bad++; console.log(`ERROR ${f}: ${r.errors.join(' | ')}`); }
    for (const w of r.warnings.filter((x) => x.startsWith('preset'))) console.log(`clamped ${f}: ${w}`);
    if (r.warnings.length) warn++;
  }
  for (const d of [path.join(ROOT, 'templates', 'thumbs'), path.join(sdir, 'thumbs')]) {
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.webp'))) {
      const r = lintWebp(fs.readFileSync(path.join(d, f)));
      if (r.errors.length) { bad++; console.log(`IMAGE ERROR ${f}: ${r.errors.join(' | ')}`); }
    }
  }
  console.log(`${gs.length} guidance + ${ss.length} styles + images: ${bad} files with errors, ${warn} files with words to read carefully`);
  process.exit(bad ? 1 : 0);
}

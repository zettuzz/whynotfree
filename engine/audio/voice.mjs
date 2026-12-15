// Voiceover. Vietnamese: VieNeu (on-device, default) → edge-tts (fallback, needs network).
// English: Kokoro-82M (on-device) → edge-tts English (fallback).
// Filipino: Piper (on-device, CPU-only, light enough for low-end machines) → edge-tts Filipino (fallback).
// Each sentence becomes one 48 kHz mono WAV with the leading/trailing silence trimmed and RMS normalised to −16 dBFS;
// cached by content hash.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { run } from '../lib.mjs';
import { readWav, writeWav, normalizeRms, SR } from './dsp.mjs';
import { isCloneVoice, cloneRef } from './voice-store.mjs';
import { resolvePython, pythonCommand, pythonLabel } from './python.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_VOICE = 'Hải Đăng';
export const DEFAULT_VOICE_EN = 'af_heart';
export const DEFAULT_VOICE_FIL = 'tl_PH-filipino-medium';
/** Interpreter for the TTS scripts, resolved lazily (probing spawns Python) and cached in ./python.mjs. */
const py = () => resolvePython();
const pyCmd = () => pythonCommand(py());
// Log which interpreter TTS actually runs on, once per process (a wrong interpreter used to silently kill the voice).
let pyLogged = false;
function logPython(log) {
  if (pyLogged) return;
  pyLogged = true;
  const p = py();
  log(`voice: python ${pythonLabel(p)}${p.mods?.edge_tts ? '' : ' (no edge-tts fallback!)'}${p.source === 'LUMREELS_PYTHON' ? ' [LUMREELS_PYTHON]' : ''}`);
}

/** Kokoro voices: a/b = American/British, f/m = female/male (af_heart, bm_george…). */
export const isKokoroVoice = (v) => /^[ab][fm]_[a-z]+$/.test(String(v));
/** Piper voices: <lang>_<REGION>-<name>-<quality> (en_US-lessac-medium, tl_PH-filipino-medium…). */
export const isPiperVoice = (v) => /^[a-z]{2,3}_[A-Z]{2}-[\w-]+$/.test(String(v));
/** Language of a voice: Kokoro and edge en-* → 'en', Piper/edge Filipino → 'fil', everything else → 'vi'. */
export function voiceLang(v) {
  const s = String(v || '').replace(/^edge:/, '');
  if (/^(tl|fil)_[A-Z]{2}-/.test(s) || /^fil-[A-Z]{2}-/.test(s)) return 'fil';
  if (/^en_[A-Z]{2}-/.test(s)) return 'en';
  return isKokoroVoice(s) || /^en-[A-Z]{2}-/.test(s) ? 'en' : 'vi';
}
// Letters only Vietnamese has (á/é/í… are excluded because Spanish/French use them too).
const VI_CHARS = /[ăâđêôơưạảãấầẩẫậắằẳẵặẹẻẽếềểễệỉĩịọỏõốồổỗộớờởỡợụủũứừửữựỳỵỷỹ]/i;
/** Guess the content language: Vietnamese diacritics → 'vi', otherwise 'en'. Empty → 'vi'. */
export function detectLang(text) {
  const s = String(text || '');
  if (VI_CHARS.test(s)) return 'vi';
  return /[a-z]{2}/i.test(s) ? 'en' : 'vi';
}

// Pronunciation rules for TTS; the on-screen text is left untouched. "Lum phin" is the only spelling whisper
// transcribes back as "Lumfin" (7 variants were tested).
const SAY = [
  // founder's call 28/11: LumReels = "Lum Riu", Lumtek = "Lum Tếch", mascot LUM = "Lum"
  [/\breels\.lumtek\.net\b/gi, 'riu chấm Lum Tếch chấm nét'],
  [/\blumreels\b/gi, 'Lum Riu'],
  [/\blumtek\b/gi, 'Lum Tếch'],
  [/\blumfin\.net\b/gi, 'Lum phin chấm nét'],
  [/\blumfin\b/gi, 'Lum phin'],
  [/\blumi\b/gi, 'Lu mi'],
  [/&/g, ' và '],
  [/(\d+(?:[.,]\d+)?)\s*%/g, '$1 phần trăm'],
];

// ---------- English: numbers, %, $, years ----------
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
function under1000(n) {
  const h = Math.floor(n / 100), r = n % 100, out = [];
  if (h) out.push(ONES[h], 'hundred');
  if (r) out.push(r < 20 ? ONES[r] : TENS[Math.floor(r / 10)] + (r % 10 ? '-' + ONES[r % 10] : ''));
  return out.join(' ');
}
/** Integer ≥ 0 → English words (up to trillions). */
export function intToEnglish(n) {
  n = Math.floor(Math.abs(n));
  if (n < 20) return ONES[n];
  const out = [];
  for (const [v, w] of SCALES) if (n >= v) { out.push(under1000(Math.floor(n / v)), w); n %= v; }
  if (n) out.push(under1000(n));
  return out.join(' ');
}
/** "3.5" → "three point five"; "1,200" → "one thousand two hundred". */
function numToEnglish(str) {
  const [i, d] = String(str).replace(/,/g, '').split('.');
  const w = intToEnglish(Number(i || 0));
  return d ? `${w} point ${[...d].map((c) => ONES[+c]).join(' ')}` : w;
}
/** British-style year 1100–2099: 1999 → nineteen ninety-nine, 2005 → two thousand five, 2024 → twenty twenty-four. */
function yearToEnglish(y) {
  const hi = Math.floor(y / 100), lo = y % 100;
  if (y >= 2000 && y < 2010) return intToEnglish(y);
  if (lo === 0) return `${intToEnglish(hi)} hundred`;
  return `${intToEnglish(hi)} ${lo < 10 ? 'oh ' + ONES[lo] : intToEnglish(lo)}`;
}
const MULT = { k: 'thousand', K: 'thousand', m: 'million', M: 'million', b: 'billion', B: 'billion', bn: 'billion', tn: 'trillion' };
const ORD = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
function ordinal(n) {
  const w = intToEnglish(n), parts = w.split(/([ -])/), last = parts.pop();
  const o = ORD[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th');
  return parts.join('') + o;
}
const NUM = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const SAY_EN = [
  [/&/g, ' and '],
  [/\+/g, ' plus '],
  // $1.5M, $20k, $5, $4.99
  [new RegExp(String.raw`\$\s?(${NUM})(?:\s?(bn|tn|[kKmMbB]|thousand|million|billion|trillion)\b)?`, 'g'), (_, n, m) => {
    if (m) return `${numToEnglish(n)} ${MULT[m] || m} dollars`;
    const [i, c] = n.replace(/,/g, '').split('.');
    const d = `${intToEnglish(+i)} ${+i === 1 ? 'dollar' : 'dollars'}`;
    return c && +c ? `${d} and ${intToEnglish(+c.padEnd(2, '0').slice(0, 2))} cents` : d;
  }],
  [new RegExp(String.raw`(${NUM})\s?%`, 'g'), (_, n) => `${numToEnglish(n)} percent`],
  [/\b(\d+)(st|nd|rd|th)\b/gi, (_, n) => ordinal(+n)],
  [/\b(1[1-9]\d0|20\d0)s\b/g, (_, y) => yearToEnglish(+y).replace(/y$/, 'ies').replace(/(hundred|thousand)$/, '$1s')], // the 1990s
  [/\b(\d{2})s\b/g, (_, n) => (+n % 10 ? `${intToEnglish(+n)}s` : intToEnglish(+n).replace(/y$/, 'ies'))], // the 90s
  [/\b(1[1-9]\d\d|20\d\d)\b(?![.,]\d)/g, (_, y) => yearToEnglish(+y)],
  [new RegExp(String.raw`\b(${NUM})\s?(bn|tn|[kKmMbB])\b`, 'g'), (_, n, m) => `${numToEnglish(n)} ${MULT[m]}`],
  [new RegExp(String.raw`(${NUM})`, 'g'), (_, n) => numToEnglish(n)],
];
/** On-screen text → text handed to TTS. lang 'en' reads numbers/%, $, years the English way, 'fil' the same but with Filipino words for % and &, 'vi' keeps Vietnamese reading. */
export function toSpeech(text, lang = 'vi') {
  let s = String(text);
  if (lang === 'fil') {
    // Filipino reads numbers in English, but says these its own way.
    s = s.replace(/&/g, ' at ').replace(/%/g, ' porsiyento');
    for (const [re, rep] of SAY_EN) s = s.replace(re, rep);
  } else for (const [re, rep] of (lang === 'en' ? SAY_EN : SAY)) s = s.replace(re, rep);
  return s.replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim();
}

/** Matching edge-tts voice for the fallback path. */
const EDGE = { female: 'vi-VN-HoaiMyNeural', male: 'vi-VN-NamMinhNeural' };
// Kokoro → edge-tts with the same region + gender: a/b = US/UK, f/m = female/male.
const EDGE_EN = { af: 'en-US-AvaMultilingualNeural', am: 'en-US-AndrewNeural', bf: 'en-GB-SoniaNeural', bm: 'en-GB-RyanNeural' };
// Female voices that ship with VieNeu v3 Turbo (the rest are male): Trúc Ly, Mai Anh, Thùy Dung, Ngọc Huyền, Ngọc Trân,
// Ngọc Linh, Đoan Trang, Thục Đoan, Mỹ Duyên, Quỳnh Anh, Kim Thanh. Common male picks: Hải Đăng (default), Thiện Minh (storytelling).
const FEMALE = /trúc ly|mai anh|thùy dung|ngọc|đoan|mỹ duyên|quỳnh anh|kim thanh/i;
/** edge-tts voice name used when falling back for an arbitrary voice. */
export function edgeVoiceFor(voice) {
  const v = String(voice || '');
  if (/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(v)) return v;
  if (/^(tl|fil)_[A-Z]{2}-/.test(v)) return 'fil-PH-BlessicaNeural';
  if (/^en_[A-Z]{2}-/.test(v)) return EDGE_EN.af;
  if (isKokoroVoice(v)) return EDGE_EN[v.slice(0, 2)];
  return FEMALE.test(v) ? EDGE.female : EDGE.male;
}

async function toWav48(src, dst) {
  const r = await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-ac', '1', '-ar', String(SR), '-c:a', 'pcm_s16le', dst]);
  if (r.code !== 0) throw new Error('ffmpeg failed converting the voice track to WAV: ' + r.out.slice(-300));
}
/** Trim leading/trailing silence (−40 dBFS threshold, 30 ms kept) and normalise RMS. */
function trimNormalize(file) {
  const { chans } = readWav(file), x = chans[0], th = 0.01, pad = Math.round(0.03 * SR);
  let a = 0, b = x.length - 1;
  while (a < x.length && Math.abs(x[a]) < th) a++;
  while (b > a && Math.abs(x[b]) < th) b--;
  const y = x.slice(Math.max(0, a - pad), Math.min(x.length, b + pad));
  normalizeRms([y], -16, -1);
  writeWav(file, [y]);
  return y.length / SR;
}

/**
 * lines: [{t, text, say?}] → [{t, text, file, dur}]. workDir holds the voice-<hash>.wav cache.
 * engine: 'vieneu' | 'kokoro' | 'piper' | 'edge'. Local engine failures fall back to edge-tts (same language,
 * same gender) unless fallback = false (then it throws). voice "vc-…" = cloned voice (VieNeu reads it from ref.wav / ref.npz).
 */
// One TTS run at a time (VieNeu/Kokoro/Piper load heavy models): queue inside the process.
let ttsChain = Promise.resolve();
export function synthVoice(...args) {
  const p = ttsChain.then(() => synthVoiceNow(...args));
  ttsChain = p.catch(() => {});
  return p;
}
async function synthVoiceNow(lines, workDir, { engine = 'vieneu', voice = DEFAULT_VOICE, log = console.log, fallback = true } = {}) {
  fs.mkdirSync(workDir, { recursive: true });
  if (engine === 'vieneu' && isKokoroVoice(voice)) engine = 'kokoro';
  if (isPiperVoice(voice)) engine = 'piper';
  logPython(log);
  const pyc = pyCmd(); // [cmd, ...interpreter args] for this machine
  // cloned voice: fail clearly when it was deleted; cache keyed by the reference sample too (refHash)
  const clone = engine === 'vieneu' && isCloneVoice(voice) ? cloneRef(voice) : null;
  if (isCloneVoice(voice) && engine === 'edge') log(`WARNING: VieNeu is not available, cloned voice "${voice}" is read by edge-tts for now (it will not sound like the original)`);
  const lang = voiceLang(voice);
  const items = lines.map((l) => {
    const spoken = toSpeech(l.say || l.text, lang);
    const h = crypto.createHash('sha1').update(`${engine}|${voice}${clone ? '|' + clone.stamp : ''}|${spoken}`).digest('hex').slice(0, 12);
    return { ...l, spoken, file: path.join(workDir, `voice-${h}.wav`) };
  });
  const todo = items.filter((it) => !fs.existsSync(it.file));
  const LOCAL = { vieneu: ['VieNeu', 'tts_vieneu.py'], kokoro: ['Kokoro', 'tts_kokoro.py'], piper: ['Piper', 'tts_piper.py'] }[engine];
  if (todo.length && LOCAL) {
    const [label, script] = LOCAL;
    const raw = todo.map((it) => ({ text: it.spoken, voice: clone ? null : voice, out: it.file.replace(/\.wav$/, '.raw.wav'),
      ...(clone ? { clone: { wav: clone.wav, npz: clone.npz, text: clone.text } } : {}) }));
    const jf = path.join(workDir, 'tts-jobs.json');
    fs.writeFileSync(jf, JSON.stringify(raw, null, 1));
    log(`voice: ${label} "${clone ? clone.name + ' (cloned ' + voice + ')' : voice}" reading ${todo.length} line(s) (the first model load takes a while)…`);
    const r = await run(pyc[0], [...pyc.slice(1), path.join(HERE, script), jf], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let miss = 0;
    for (let i = 0; i < todo.length; i++) {
      if (fs.existsSync(raw[i].out)) { await toWav48(raw[i].out, todo[i].file); fs.rmSync(raw[i].out, { force: true }); } else miss++;
    }
    if (r.code !== 0 || miss) {
      const errs = r.out.split(/\r?\n/).filter((l) => l.includes('"ok": false')).slice(-1).map((l) => l.slice(0, 300)).join(' ');
      if (!fallback) throw new Error(`${label} failed${miss ? ` (${miss}/${todo.length} lines)` : ''}: ` + (errs || r.out.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400)));
      log(`WARNING: ${label} failed${miss ? ` (${miss}/${todo.length} lines)` : ''}, switching to edge-tts. ` + (errs || r.out.trim().split(/\r?\n/).pop().slice(0, 300)));
    }
  }
  const pending = items.filter((x) => !fs.existsSync(x.file));
  if (pending.length && !py().mods?.edge_tts) {
    // Fast, actionable failure instead of N spawns of "No module named edge_tts" (which used to abort the whole mix).
    throw new Error(`edge-tts is not installed in ${pythonLabel()}: run "python -m pip install --upgrade edge-tts" (needs network)`);
  }
  for (const it of pending) {
    if (!fallback) throw new Error(`Could not synthesise the ${engine} voice line "${it.spoken}"`);
    const ev = edgeVoiceFor(voice), mp3 = it.file.replace(/\.wav$/, '.mp3');
    log(`voice: edge-tts ${ev}: "${it.spoken}"`);
    const r = await run(pyc[0], [...pyc.slice(1), '-m', 'edge_tts', '--voice', ev, '--text', it.spoken, '--write-media', mp3], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    if (r.code !== 0 || !fs.existsSync(mp3)) {
      const tail = r.out.slice(-300).trim();
      const net = /connect|network|ssl|timed? ?out|getaddrinfo|proxy|10054|10060|name resolution/i.test(tail);
      throw new Error(`Voiceover failed (${LOCAL ? LOCAL[0] + ' and ' : ''}edge-tts): ${net ? 'edge-tts needs a network connection — ' : ''}${tail}`);
    }
    await toWav48(mp3, it.file); fs.rmSync(mp3, { force: true });
  }
  const out = [];
  const meta = path.join(workDir, 'voice-meta.json');
  const cache = fs.existsSync(meta) ? JSON.parse(fs.readFileSync(meta, 'utf8')) : {};
  for (const it of items) {
    const key = path.basename(it.file);
    if (!cache[key]) cache[key] = { dur: trimNormalize(it.file), spoken: it.spoken };
    out.push({ t: it.t, text: it.text, spoken: it.spoken, file: it.file, dur: cache[key].dur });
  }
  fs.writeFileSync(meta, JSON.stringify(cache, null, 1));
  return out;
}

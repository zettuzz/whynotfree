// Creates a cloned voice from one audio file the user uploads / records:
//   1. prepareClone: ffmpeg → mono 48 kHz, check 10 s – 3 minutes, trim silence, pick a clean 8–15 s segment → ref.wav (fast, runs inside the request)
//   2. finishClone: sample transcript (whisper if available), VieNeu encodes the reference (ref.npz) + reads one test sentence (sample.wav)
// File store: voice-store.mjs. Reading with the cloned voice: voice.mjs + tts_vieneu.py (voice = id "vc-…").
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from '../lib.mjs';
import { readWav, writeWav, normalizeRms } from './dsp.mjs';
import { synthVoice } from './voice.mjs';
import { ttsAvailable } from './prefs.mjs';
import { venvPython, WHISPER_MODEL } from '../../edit/env.mjs';
import { cloneDir, newCloneId, cleanName, cleanRefText, readClone, writeClone, VOICES_DIR } from './voice-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = process.env.WHYNOTFREE_PYTHON || 'python';
const SR = 48000;
export const CLONE_LIMITS = { minS: 10, maxS: 180, maxBytes: 30 * 1024 * 1024, refMinS: 8, refMaxS: 15 };
export const CLONE_EXT = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.webm', '.oga', '.opus']);
// Vietnamese sample sentence (the cloned voice reads it, so it stays Vietnamese)
export const CLONE_SAMPLE_TEXT = 'Xin chào, đây là giọng nói của tôi được nhân bản ngay trên máy. Bạn nghe thử xem có giống không nhé.';
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });

// ---------- whisper (machine-dependent) ----------
const hasModule = (py, m) => {
  try { return spawnSync(py, ['-c', `import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('${m}') else 1)`], { windowsHide: true, timeout: 20000 }).status === 0; } catch { return false; }
};
let whisperPy;
/** Python with faster-whisper: edit/.venv (WhynotFree Edit) first, then the machine Python. null = not available. */
export function whisperPython() {
  if (whisperPy !== undefined) return whisperPy;
  const cands = [venvPython(), PY].filter((p, i, a) => a.indexOf(p) === i && (p === PY || fs.existsSync(p)));
  whisperPy = cands.find((p) => hasModule(p, 'faster_whisper')) || null;
  return whisperPy;
}
/** Transcribes one file (Vietnamese by default). Returns {text, device} or null when the machine has no whisper / on error. */
export async function transcribe(file, { lang = 'vi', log = () => {} } = {}) {
  const py = whisperPython();
  if (!py) return null;
  const model = process.env.WHYNOTFREE_WHISPER || WHISPER_MODEL;
  const r = await run(py, ['-X', 'utf8', path.join(HERE, 'whisper_ref.py'), file, model, lang], { env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_TELEMETRY: '1' }, timeoutMs: 10 * 60 * 1000 });
  const line = r.out.split(/\r?\n/).reverse().find((l) => l.startsWith('{"ok"'));
  try {
    const j = JSON.parse(line);
    if (j.ok) return { text: j.text, device: j.device };
    log('whisper error: ' + String(j.error).slice(0, 300));
  } catch { log('whisper error: ' + r.out.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 300)); }
  return null;
}

/** Speech regions [[start_second, end_second], …] via Silero VAD (ships with faster-whisper). null = not available / error. */
export async function detectSpeech(file) {
  const py = whisperPython();
  if (!py) return null;
  const r = await run(py, ['-X', 'utf8', path.join(HERE, 'whisper_ref.py'), '--vad', file], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, timeoutMs: 120000 });
  try { const j = JSON.parse(r.out.split(/\r?\n/).reverse().find((l) => l.startsWith('{"ok"'))); return j.ok ? j.speech : null; } catch { return null; }
}

// ---------- picking the sample segment ----------
const FR = Math.round(0.02 * SR); // 20 ms frame
/** Energy per frame (dBFS) + peak. */
function frames(x) {
  const n = Math.floor(x.length / FR), db = new Float32Array(n), peak = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, p = 0;
    for (let j = i * FR; j < (i + 1) * FR; j++) { const v = x[j]; s += v * v; const a = v < 0 ? -v : v; if (a > p) p = a; }
    db[i] = 10 * Math.log10(s / FR + 1e-12); peak[i] = p;
  }
  return { db, peak, n };
}
const pct = (arr, q) => { const a = Array.from(arr).sort((p, r) => p - r); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };

/**
 * Picks the cleanest 8–15 s segment (preferring ~10–12 s): lots of speech, few long silences, no clipping,
 * starting/ending at a breath. The denser the speech in the first 8 s the better (VieNeu only learns from the first 8 s).
 * speech: VAD result (if any) — then only frames inside a speech region count as speech (background music/scene-change
 * music no matter how loud is never picked). Without VAD it relies on energy.
 * Returns {startS, endS, speechS, by: 'vad'|'energy'} in seconds within x.
 */
export function pickSegment(x, speech = null) {
  const { db, peak, n } = frames(x);
  if (!n) throw httpErr(422, 'Empty audio file');
  const floor = pct(db, 0.1), loud = pct(db, 0.95);
  const th = Math.max(floor + Math.max(6, 0.3 * (loud - floor)), -55);
  const voiced = Array.from(db, (d) => d > th);
  if (speech?.length) {
    const inSpeech = new Uint8Array(n);
    for (const [a, b] of speech) for (let i = Math.max(0, Math.floor(a / 0.02)); i < Math.min(n, Math.ceil(b / 0.02)); i++) inSpeech[i] = 1;
    for (let i = 0; i < n; i++) voiced[i] = voiced[i] && inSpeech[i] === 1;
  }
  // bridge short gaps < 120 ms (between syllables) so they are not treated as silence
  for (let i = 0, gap = 0; i < n; i++) {
    if (!voiced[i]) gap++;
    else { if (gap > 0 && gap <= 6 && i - gap - 1 >= 0 && voiced[i - gap - 1]) for (let k = i - gap; k < i; k++) voiced[k] = true; gap = 0; }
  }
  const speechS = voiced.filter(Boolean).length * 0.02;
  if (speechS < CLONE_LIMITS.refMinS) throw httpErr(422, `The file has too little speech (heard ${speechS.toFixed(1)} s, need ≥ ${CLONE_LIMITS.refMinS} s of clear speech). Record again somewhere quiet, speaking continuously.`);
  // prefix sums for fast range queries
  const cv = new Int32Array(n + 1), cc = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) { cv[i + 1] = cv[i] + (voiced[i] ? 1 : 0); cc[i + 1] = cc[i] + (peak[i] > 0.985 ? 1 : 0); }
  const onsets = [], offsets = [];
  for (let i = 0; i < n; i++) {
    if (voiced[i] && (i === 0 || !voiced[i - 1])) onsets.push(i);
    if (voiced[i] && (i === n - 1 || !voiced[i + 1])) offsets.push(i + 1);
  }
  const minF = CLONE_LIMITS.refMinS / 0.02, maxF = CLONE_LIMITS.refMaxS / 0.02, head = 8 / 0.02;
  const longPause = (a, b) => { // total seconds of silences > 0.6 s inside [a, b)
    let tot = 0, run0 = 0;
    for (let i = a; i < b; i++) { if (!voiced[i]) run0++; else { if (run0 > 30) tot += run0 * 0.02; run0 = 0; } }
    return tot;
  };
  let best = null;
  const score = (a, b) => {
    const L = b - a, vr = (cv[b] - cv[a]) / L, hr = (cv[Math.min(b, a + head)] - cv[a]) / Math.min(L, head);
    const clip = (cc[b] - cc[a]) / L;
    const sLen = L * 0.02;
    return vr + 0.6 * hr - 4 * clip - 0.08 * longPause(a, b) - 0.01 * Math.abs(sLen - 11);
  };
  for (const a of onsets) {
    for (const b of offsets) {
      if (b - a < minF) continue;
      if (b - a > maxF) break;
      const s = score(a, b);
      if (!best || s > best.s) best = { a, b, s };
    }
  }
  if (!best) {
    // continuous speech with no room to breathe: sliding 11 s window (or the whole thing if shorter)
    const L = Math.min(n, Math.round(11 / 0.02));
    for (let a = 0; a + L <= n; a += 25) { const s = score(a, a + L); if (!best || s > best.s) best = { a, b: a + L, s }; }
  }
  return { startS: best.a * 0.02, endS: best.b * 0.02, speechS, by: speech?.length ? 'vad' : 'energy' };
}

// ---------- 1. accept the file ----------
/**
 * Converts the file to mono 48 kHz, checks the length, picks the sample segment → ref.wav. Bad input → throw with .code (4xx).
 * src: the uploaded file (deleted after processing). Returns meta (status "processing").
 */
export async function prepareClone({ src, filename, name, consent, refText, id = newCloneId() }) {
  const nm = cleanName(name);
  if (!(consent === true || consent === '1' || consent === 'true' || consent === 'on')) throw httpErr(400, 'Please tick the confirmation: this is your voice, or you have that person\'s permission to use it');
  const ext = path.extname(String(filename || src)).toLowerCase();
  if (!CLONE_EXT.has(ext)) throw httpErr(415, `Format ${ext || '?'} not supported yet (wav, mp3, m4a, ogg, webm)`);
  const st = fs.statSync(src);
  if (st.size > CLONE_LIMITS.maxBytes) throw httpErr(413, 'File too large (max 30 MB)');
  const text = cleanRefText(refText);
  const dir = cloneDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const full = path.join(dir, 'full.wav');
  try {
    // highpass removes hum; read at most 200 s (files longer than 3 minutes are rejected)
    const r = await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-t', '200', '-vn', '-ac', '1', '-ar', String(SR), '-af', 'highpass=f=70', '-c:a', 'pcm_s16le', full], { timeoutMs: 120000 });
    if (r.code !== 0 || !fs.existsSync(full)) throw httpErr(415, 'Could not read the audio file (broken file or not audio)');
    const x = readWav(full).chans[0];
    const durS = x.length / SR;
    if (durS < CLONE_LIMITS.minS) throw httpErr(422, `File too short (${durS.toFixed(1)} s). Needs 10 seconds – 3 minutes.`);
    if (durS > CLONE_LIMITS.maxS + 0.5) throw httpErr(422, 'File too long (over 3 minutes). Trim it to 10 seconds – 3 minutes.');
    const seg = pickSegment(x, await detectSpeech(full));
    const pad = Math.round(0.08 * SR);
    const a = Math.max(0, Math.round(seg.startS * SR) - pad), b = Math.min(x.length, Math.round(seg.endS * SR) + pad);
    const y = x.slice(a, b);
    const f = Math.round(0.01 * SR);
    for (let i = 0; i < f; i++) { y[i] *= i / f; y[y.length - 1 - i] *= i / f; }
    normalizeRms([y], -20, -1);
    writeWav(path.join(dir, 'ref.wav'), [y], SR);
    if (text) fs.writeFileSync(path.join(dir, 'ref.txt'), text + '\n');
    const refHash = crypto.createHash('sha1').update(fs.readFileSync(path.join(dir, 'ref.wav'))).digest('hex').slice(0, 12);
    return writeClone(id, {
      name: nm, status: 'processing', step: 'queued', error: null, createdAt: new Date().toISOString(), refHash,
      source: { filename: path.basename(String(filename || '')).slice(0, 120), bytes: st.size, durS: +durS.toFixed(2) },
      ref: { startS: +(a / SR).toFixed(2), durS: +(y.length / SR).toFixed(2), speechS: +seg.speechS.toFixed(1), by: seg.by },
      refText: text, refTextSource: text ? 'user' : null,
      consent: { at: new Date().toISOString(), text: 'This is my voice, or I have the permission of the person it belongs to' },
    });
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  } finally {
    fs.rmSync(full, { force: true });
  }
}

// ---------- 2. sample transcript + encoding + test sentence ----------
export const activeClones = new Set();
/** Runs in the background after prepareClone. Never throws: errors are written to meta (status "error"). */
export async function finishClone(id, { log = () => {} } = {}) {
  activeClones.add(id);
  const dir = cloneDir(id);
  try {
    const m = readClone(id);
    if (!m) throw new Error('voice not found');
    if (!m.refText) {
      writeClone(id, { step: 'transcribe' });
      const t = await transcribe(path.join(dir, 'ref.wav'), { log });
      if (t?.text) { fs.writeFileSync(path.join(dir, 'ref.txt'), t.text + '\n'); writeClone(id, { refText: t.text, refTextSource: 'whisper' }); log(`voice ${id}: sample transcript (whisper ${t.device}): ${t.text}`); }
    }
    writeClone(id, { step: 'encode' });
    const cache = path.join(dir, 'cache');
    const [r] = await synthVoice([{ t: 0, text: CLONE_SAMPLE_TEXT }], cache, { engine: 'vieneu', voice: id, fallback: false, log });
    fs.copyFileSync(r.file, path.join(dir, 'sample.wav'));
    fs.rmSync(cache, { recursive: true, force: true });
    if (!fs.existsSync(path.join(dir, 'ref.npz'))) log(`voice ${id}: VieNeu could not pre-encode the reference, it will re-encode on every read (a bit slower)`);
    return writeClone(id, { status: 'ready', step: null, error: null, encoded: fs.existsSync(path.join(dir, 'ref.npz')) });
  } catch (e) {
    log(`voice ${id} failed: ${e.message}`);
    if (fs.existsSync(dir)) return writeClone(id, { status: 'error', step: null, error: String(e.message).slice(0, 400) });
    return null;
  } finally {
    activeClones.delete(id);
  }
}

/** Whether cloned voices can be created (VieNeu on this machine). */
export function cloneSupport() {
  return { vieneu: ttsAvailable().vieneu, whisper: !!whisperPython(), dir: VOICES_DIR };
}

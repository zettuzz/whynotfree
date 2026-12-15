// "My voices" store (cloned voices): each voice gets one folder outside the repo, by default ~/.whynotfree/voices/<id>/
//   meta.json  name, status (processing | ready | error), chosen sample, confirmation of the rights to use the voice
//   ref.wav    clean 8–15 s sample, mono 48 kHz (VieNeu v3 Turbo takes the first 8 s to learn the voice)
//   ref.npz    pre-encoded reference (speaker embedding + audio codes), written by tts_vieneu.py on first use
//   ref.txt    transcript of the sample (whisper transcription, or typed by the user). v3 Turbo does not need it, kept for other VieNeu builds
//   sample.wav test sentence
// Storage location override: WHYNOTFREE_VOICES_DIR. This module only reads/writes files, it never calls a model (see voice-clone.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { home as appHome } from '../home.mjs';

export const VOICES_DIR = process.env.WHYNOTFREE_VOICES_DIR || path.join(appHome(), 'voices');
/** Cloned voice id: "vc-" + 8 hex. Only this form ever becomes a path (no ../ slipping through). */
export const CLONE_ID_RE = /^vc-[a-f0-9]{8}$/;
export const isCloneVoice = (v) => CLONE_ID_RE.test(String(v || ''));
export const NAME_MAX = 40;

const httpErr = (code, msg) => Object.assign(new Error(msg), { code });

export function cloneDir(id) {
  if (!isCloneVoice(id)) throw httpErr(400, 'invalid voice id');
  return path.join(VOICES_DIR, id);
}
export function newCloneId() {
  for (;;) {
    const id = 'vc-' + crypto.randomBytes(4).toString('hex');
    if (!fs.existsSync(path.join(VOICES_DIR, id))) return id;
  }
}

/** Voice name: extra whitespace + control characters removed, 1–40 characters. */
export function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) throw httpErr(400, 'Give the voice a name (1–40 characters)');
  if ([...s].length > NAME_MAX) throw httpErr(400, `Voice name max ${NAME_MAX} characters`);
  return s;
}
/** Sample transcript typed by the user: max 600 characters. Empty → null. */
export function cleanRefText(t) {
  const s = String(t ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > 600) throw httpErr(400, 'Sample transcript max 600 characters');
  return s || null;
}

export function readClone(id) {
  if (!isCloneVoice(id)) return null;
  try { return JSON.parse(fs.readFileSync(path.join(VOICES_DIR, id, 'meta.json'), 'utf8')); } catch { return null; }
}
export function writeClone(id, patch) {
  const dir = cloneDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const cur = readClone(id) || {};
  const next = { ...cur, ...patch, id, updatedAt: new Date().toISOString() };
  const f = path.join(dir, 'meta.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2));
  fs.renameSync(f + '.tmp', f);
  return next;
}

/** Voice list (newest first). */
export function listClones() {
  let ids = [];
  try { ids = fs.readdirSync(VOICES_DIR).filter((d) => CLONE_ID_RE.test(d)); } catch { return []; }
  return ids.map(readClone).filter(Boolean).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
export const cloneReady = (id) => readClone(id)?.status === 'ready';

/** Reference paths for TTS. Voice not ready / deleted → clear error. */
export function cloneRef(id) {
  const m = readClone(id);
  if (!m) throw new Error(`Cloned voice "${id}" is gone (deleted?). Pick another voice.`);
  const dir = cloneDir(id);
  const wav = path.join(dir, 'ref.wav');
  if (!fs.existsSync(wav)) throw new Error(`Voice "${m.name}" has no sample yet (still processing or failed).`);
  const txt = path.join(dir, 'ref.txt');
  return { id, name: m.name, wav, npz: path.join(dir, 'ref.npz'), text: fs.existsSync(txt) ? fs.readFileSync(txt, 'utf8').trim() : '', stamp: m.refHash || m.createdAt };
}

export function renameClone(id, name) {
  if (!readClone(id)) throw httpErr(404, 'voice not found');
  return writeClone(id, { name: cleanName(name) });
}
export function setRefText(id, text) {
  if (!readClone(id)) throw httpErr(404, 'voice not found');
  const t = cleanRefText(text);
  const f = path.join(cloneDir(id), 'ref.txt');
  if (t) fs.writeFileSync(f, t + '\n'); else fs.rmSync(f, { force: true });
  return writeClone(id, { refText: t, refTextSource: t ? 'user' : null });
}
export function deleteClone(id) {
  if (!readClone(id)) throw httpErr(404, 'voice not found');
  fs.rmSync(cloneDir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** A voice stuck in "processing" after its process died → mark it failed so the user re-uploads. */
export function markStaleClones(activeIds = new Set()) {
  for (const c of listClones()) {
    if (c.status === 'processing' && !activeIds.has(c.id)) writeClone(c.id, { status: 'error', error: 'Interrupted (app closed). Delete it and upload the file again.' });
  }
}

/** Shape sent to the UI/API (never exposes machine paths). */
export function cloneView(m) {
  if (!m) return null;
  const has = (f) => fs.existsSync(path.join(VOICES_DIR, m.id, f));
  return {
    id: m.id, name: m.name, status: m.status, step: m.step || null, error: m.error || null, createdAt: m.createdAt, updatedAt: m.updatedAt,
    refText: m.refText || null, refTextSource: m.refTextSource || null, ref: m.ref || null, sourceDurS: m.source?.durS ?? null,
    lang: 'vi',
    sample: has('sample.wav') ? `/api/voices/mine/${m.id}/sample.wav` : null,
    refAudio: has('ref.wav') ? `/api/voices/mine/${m.id}/ref.wav` : null,
  };
}

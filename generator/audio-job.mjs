// Re-record audio for an ALREADY RENDERED video: mix new audio per {music, voice, sfx} options and mux it into the existing picture (no re-render).
// Dùng chung cho CLI (`node cli.mjs audio`), REST (POST /api/jobs/:id/audio) và MCP (set_audio).
//   out.mp4 is always the latest cut; the previous one moves to versions/out-<n>.mp4 + versions/audio-<n>.json.
//   out.silent.mp4 = the original silent picture (kept as is).
// No narration yet but a voice is picked → the AI writes 1–3 short sentences from brief.json/content (api → opencode, like "Rewrite the script").
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLLM, isAuthError, errText, textOf } from './llm.mjs';
import { findOpencode, runOpencode } from './opencode.mjs';
import { readJob, jobDir, guidancePath, logTo, exportOutput } from './jobs.mjs';
import { resolveRewriteEngine } from './rewrite.mjs';
import { probe } from '../engine/lib.mjs';
import { addAudio, loadAudioSpec, videoDuration } from '../engine/audio/mix.mjs';
import { normalizeAudioPrefs, applyAudioPrefs, styleFromGuidance, voiceEngine, detectLang } from '../engine/audio/prefs.mjs';

const AI_TIMEOUT_MS = 90_000;
const busy = new Set();

function saveJob(id, patch) {
  const f = path.join(jobDir(id), 'job.json');
  const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
  Object.assign(cur, patch, { updatedAt: new Date().toISOString() });
  fs.writeFileSync(f, JSON.stringify(cur, null, 2));
  return cur;
}
const hasAudioStream = async (f) => !!(await probe(f))?.streams?.some((s) => !s.width);

/** List of versions: [{n, file, audio, createdAt, current?}] — the current cut (out.mp4) comes first. */
export function listVersions(id) {
  const dir = jobDir(id), vd = path.join(dir, 'versions'), job = readJob(id) || {};
  const meta = job.audioVersions || [];
  const out = [];
  if (fs.existsSync(path.join(dir, 'out.mp4'))) out.push({ n: meta.length ? Math.max(...meta.map((m) => m.n)) + 1 : 1, file: 'out.mp4', current: true, audio: job.audio || null, createdAt: job.audioAt || job.updatedAt });
  for (const m of [...meta].sort((a, b) => b.n - a.n)) if (fs.existsSync(path.join(vd, `out-${m.n}.mp4`))) out.push({ ...m, file: `versions/out-${m.n}.mp4` });
  return out;
}

/** Ask the AI to write short narration that fits the beats. lang 'vi' | 'en' (default: detect from the content). Returns [{t, text}]. */
export async function writeNarration(job, spec, duration, { log = () => {}, lang = detectLang(job.content) } = {}) {
  const en = lang === 'en';
  const dir = jobDir(job.id);
  const brief = fs.existsSync(path.join(dir, 'brief.json')) ? fs.readFileSync(path.join(dir, 'brief.json'), 'utf8').slice(0, 6000) : '';
  const g = fs.existsSync(guidancePath(job.templateId)) ? fs.readFileSync(guidancePath(job.templateId), 'utf8') : '';
  const s9 = (g.match(/##\s*9\.[^\n]*\n([\s\S]*?)(\n##\s|$)/) || [])[1] || '';
  const marks = (spec?.sfx || []).map((s) => `${s.t}s ${s.name}`).join(', ');
  const prompt = `Write NARRATION ${en ? 'IN ENGLISH' : 'in Vietnamese'} for a vertical video ${duration.toFixed(1)} seconds long that is already rendered (the picture is fixed).
Return EXACTLY one JSON block, nothing else: {"lines":[{"t":<start second>,"text":"<sentence>"}]}

Rules:
- 1 to ${duration > 12 ? 5 : 3} sentences, each one short. Speaking rate ${en ? '~2.7 English words/second' : '~4.5 syllables/second'}: each sentence must finish before the next "t" and before second ${(duration - 0.3).toFixed(1)}.
- The first sentence starts within 0.1–0.6s. Put "t" on the main motion beats (sound marks: ${marks || 'none'}).
- Only use ideas, numbers and brand names present in the content/brief; never invent numbers. ${en ? 'Write natural native-sounding English (the original content is Vietnamese: translate the meaning), write numbers as plain digits ($5, 12%, 2024).' : 'Vietnamese with full diacritics, write numbers as plain digits.'}
- If there is a brand name/CTA, the last sentence says it.
${s9 ? `- Voice/wording hints from the template: ${s9.trim().slice(0, 600)}` : ''}

User content:
"""
${String(job.content || '').slice(0, 3000)}
"""
${brief ? `\nbrief.json (the on-screen content box):\n${brief}` : ''}`;
  const engine = resolveRewriteEngine();
  if (!engine) throw new Error('No narration yet and no AI configured to write it (API provider or OpenCode). Add "voice.lines" to scene/audio.json by hand.');
  log(`narration: asking the AI (${engine}) to write it…`);
  let text;
  try { text = engine === 'api' ? await viaApi(prompt) : await viaOpencode(prompt); }
  catch (e) {
    // bad API key (401/403) but OpenCode is installed → try opencode, like "Rewrite the script"
    if (engine === 'api' && isAuthError(e) && findOpencode()) { log(`narration: API error ${e.status}, switching to OpenCode`); text = await viaOpencode(prompt); }
    else throw new Error('AI failed to write the narration: ' + errText(e).slice(0, 200));
  }
  const m = text.match(/\{[\s\S]*\}/);
  let lines;
  try { lines = JSON.parse(m?.[0] || '').lines; } catch { throw new Error('the AI narration reply is not valid JSON, try again'); }
  lines = (Array.isArray(lines) ? lines : []).filter((l) => typeof l?.t === 'number' && String(l.text || '').trim())
    .map((l) => ({ t: Math.max(0, Math.min(duration - 0.5, +l.t.toFixed(2))), text: String(l.text).trim().slice(0, 200) }));
  if (!lines.length) throw new Error('the AI returned no narration lines');
  return lines;
}
async function viaApi(prompt) {
  const llm = createLLM({ maxRetries: 1, timeoutMs: AI_TIMEOUT_MS });
  const msg = await llm.message({ model: llm.models.rewrite, maxTokens: 1000, content: prompt });
  return textOf(msg);
}
async function viaOpencode(prompt) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-voice-'));
  try {
    const r = await runOpencode(cwd, prompt, () => {}, { timeoutMs: AI_TIMEOUT_MS, model: process.env.OPENCODE_MODEL || undefined });
    if (!r.ok) throw new Error(r.error);
    return String(r.result || '');
  } finally {
    fs.rm(cwd, { recursive: true, force: true }, () => {});
  }
}

/**
 * Re-mix audio for a rendered job. prefs = {music, voice, sfx} (missing → keep what job/audio.json has).
 * Returns { ok, file, version, lufs, truePeak, warnings, voice, spec }.
 */
export async function reAudio(id, prefs, { log, exportOut = false } = {}) {
  const job = readJob(id);
  if (!job) throw new Error('No such job ' + id);
  if (busy.has(id)) throw new Error('This job is already mixing audio, wait for it to finish');
  busy.add(id);
  const L = log || logTo(job);
  saveJob(id, { audioStatus: 'mixing', audioError: null });
  try {
    const dir = jobDir(id), scene = path.join(dir, 'scene'), mp4 = path.join(dir, 'out.mp4'), silent = path.join(dir, 'out.silent.mp4');
    if (!fs.existsSync(mp4) && !fs.existsSync(silent)) throw new Error('Job has no rendered picture yet (no out.mp4)');
    // out.mp4 without audio = the latest picture → use it as out.silent.mp4
    const mp4HasAudio = fs.existsSync(mp4) && await hasAudioStream(mp4);
    if (fs.existsSync(mp4) && (!mp4HasAudio || !fs.existsSync(silent))) fs.copyFileSync(mp4, silent);

    const base = typeof job.audio === 'object' && job.audio ? job.audio : {};
    const p = normalizeAudioPrefs({ ...base, ...Object.fromEntries(Object.entries(prefs || {}).filter(([, v]) => v !== undefined)) });
    const fallbackStyle = styleFromGuidance(fs.existsSync(guidancePath(job.templateId)) ? fs.readFileSync(guidancePath(job.templateId), 'utf8') : '');
    const cur = loadAudioSpec(scene);
    let spec = applyAudioPrefs(cur, { ...p, fallbackStyle });
    const duration = await videoDuration(silent);
    const ve = p.voice !== 'none' && p.voice !== 'auto' ? voiceEngine(p.voice) : null;
    // the voice language differs from the existing lines (e.g. Vietnamese lines but an English voice) → drop the old lines, the AI rewrites them in the voice language
    if (ve && spec?.voice?.lines?.length && detectLang(spec.voice.lines.map((l) => l.text).join(' ')) !== ve.lang) {
      L(`existing narration is not in the voice language "${p.voice}" (${ve.lang}), asking the AI to rewrite it`);
      spec = { ...spec, voice: null };
    }
    if (ve && !spec?.voice?.lines?.length) {
      const lines = await writeNarration(job, spec || cur, duration, { log: L, lang: ve.lang });
      spec = { ...(spec || { music: null, sfx: [] }), voice: { speaker: ve.speaker, engine: ve.engine, lines } };
      L(`AI-written narration: ${lines.map((l) => `${l.t}s "${l.text}"`).join(' | ')}`);
    }
    if (!spec) throw new Error('Nothing to mix (music "none", SFX off, no narration)');

    // keep the previous cut (if out.mp4 has audio)
    const versions = [...(job.audioVersions || [])];
    if (mp4HasAudio) {
      const vd = path.join(dir, 'versions'); fs.mkdirSync(vd, { recursive: true });
      const n = versions.length ? Math.max(...versions.map((v) => v.n)) + 1 : 1;
      fs.copyFileSync(mp4, path.join(vd, `out-${n}.mp4`));
      if (cur) fs.writeFileSync(path.join(vd, `audio-${n}.json`), JSON.stringify(cur, null, 2));
      versions.push({ n, audio: job.audio || null, createdAt: job.audioAt || job.updatedAt });
      L(`kept previous cut: versions/out-${n}.mp4`);
    }
    fs.writeFileSync(path.join(scene, 'audio.json'), JSON.stringify(spec, null, 2));
    const res = await addAudio(scene, silent, mp4, { log: L, seedKey: id });
    // 'partial': the mix + mux worked but the voiceover failed → the video ships with music + SFX only.
    saveJob(id, {
      audio: p, audioVersions: versions, audioAt: new Date().toISOString(),
      audioStatus: res.voiceFailed ? 'partial' : 'done',
      audioError: res.voiceFailed ? res.voiceError : null,
    });
    if (exportOut) exportOutput(readJob(id), L);
    return { ...res, version: versions.length + 1, spec };
  } catch (e) {
    saveJob(id, { audioStatus: 'error', audioError: e.message });
    L('audio mix failed: ' + e.message);
    throw e;
  } finally {
    busy.delete(id);
  }
}
export const audioBusy = (id) => busy.has(id);

/** Agent submits scene/audio.json (MCP submit_scene / REST). Validated before writing; invalid → throw, keep the old file. */
export async function saveAudioSpec(id, spec) {
  const { validateAudioSpec } = await import('../engine/audio/mix.mjs');
  const obj = typeof spec === 'string' ? JSON.parse(spec) : spec;
  validateAudioSpec(obj);
  const f = path.join(jobDir(id), 'scene', 'audio.json');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2));
  return f;
}

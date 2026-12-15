// Mix audio according to scene/audio.json, then mux it into the MP4 (ffmpeg).
//   music (style) + sfx (adelay) + voiceover → music ducks under the voice (sidechain) → loudnorm −14 LUFS in 2 passes
//   → AAC 192k stereo 48 kHz, cut to the picture length. Video is untouched (-c:v copy).
//
// Gain (dB) relative to each layer's "reference level": music and voice are RMS-normalised to −16 dBFS, sfx peak −1 dBFS.
//   0 dB music = as loud as the voiceover. Defaults: music −6 (no voice) / −12 (with voice), sfx −6, voice 0.
import fs from 'node:fs';
import path from 'node:path';
import { run, probe } from '../lib.mjs';
import { SFX_NAMES, writeSfx } from './sfx.mjs';
import { MUSIC_STYLES, writeMusic } from './music.mjs';
import { synthVoice, detectLang } from './voice.mjs';
import { voiceEngine, defaultVoiceFor } from './prefs.mjs';
import { hashStr } from './dsp.mjs';

export const TARGET_LUFS = -14;

/** Read + validate scene/audio.json. Returns null when the file is missing. Throws when the spec is invalid. */
export function loadAudioSpec(sceneDir) {
  const f = path.join(sceneDir, 'audio.json');
  if (!fs.existsSync(f)) return null;
  let spec;
  try { spec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`audio.json is not valid JSON: ${e.message}`); }
  return validateAudioSpec(spec);
}

/** Validate one audio spec (same shape as audio.json). Throws when invalid, otherwise returns the spec. */
export function validateAudioSpec(spec) {
  if (!spec || typeof spec !== 'object') throw new Error('audio.json must be an object');
  const errs = [];
  if (spec.music) {
    if (!MUSIC_STYLES.includes(spec.music.style)) errs.push(`music.style "${spec.music.style}" does not exist (available: ${MUSIC_STYLES.join(', ')})`);
  }
  (spec.sfx || []).forEach((s, i) => {
    if (!SFX_NAMES.includes(s.name)) errs.push(`sfx[${i}].name "${s.name}" does not exist (available: ${SFX_NAMES.join(', ')})`);
    if (!(typeof s.t === 'number' && s.t >= 0)) errs.push(`sfx[${i}].t must be a number of seconds ≥ 0`);
  });
  const lines = spec.voice?.lines || [];
  lines.forEach((l, i) => {
    if (!(typeof l.t === 'number' && l.t >= 0)) errs.push(`voice.lines[${i}].t must be a number of seconds ≥ 0`);
    if (!String(l.text || '').trim()) errs.push(`voice.lines[${i}].text is empty`);
  });
  if (errs.length) throw new Error('audio.json is invalid: ' + errs.join('; '));
  return spec;
}

async function ff(args, what, durS = 60) {
  // ffmpeg sometimes hangs on the sidechain graph → cap the run time and retry once
  let r;
  // rare hang (~1 in 12 runs, ffmpeg 9 on Windows): wait a bit longer than the video length, then retry, max 3 attempts
  const timeoutMs = Math.round(30000 + durS * 1500);
  for (let i = 0; i < 3; i++) {
    r = await run('ffmpeg', ['-y', '-hide_banner', '-nostats', '-nostdin', '-filter_complex_threads', '1', ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeoutMs });
    if (r.code === 0) break;
  }
  if (r.code !== 0) throw new Error(`${what} failed: ${r.out.slice(-800)}`);
  return r.out;
}
function parseLoudnorm(out) {
  const m = out.match(/\{[^{}]*"input_i"[^{}]*\}/);
  if (!m) throw new Error('could not read the loudnorm result');
  return JSON.parse(m[0]);
}
/** Integrated loudness (LUFS) + true peak (dBTP) of one file. */
export async function measureLoudness(file) {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-map', '0:a:0', '-af', `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-']);
  const j = parseLoudnorm(r.out);
  return { lufs: Number(j.input_i), truePeak: Number(j.input_tp), lra: Number(j.input_lra) };
}

/**
 * Build a mixed WAV exactly `duration` seconds long. workDir holds the generated sfx/music/voice files (cache).
 * Returns { wav, warnings, voice: [{t,text,dur}], voiceFailed, voiceError }.
 *
 * A failed voiceover is NOT fatal: the mix keeps music + SFX and reports voiceFailed so callers can flag the job as
 * partial. (2026-12-15: one missing TTS package used to throw here, and the whole audio track — music included — was
 * dropped from the finished video.)
 */
export async function buildMix(sceneDir, { duration, workDir, log = console.log, seedKey, spec: given } = {}) {
  const spec = given ? validateAudioSpec(given) : loadAudioSpec(sceneDir);
  if (!spec) throw new Error('No scene/audio.json');
  fs.mkdirSync(workDir, { recursive: true });
  const warnings = [];
  const warn = (w) => { warnings.push(w); log('AUDIO WARNING: ' + w); };
  const inputs = [], chains = [], mixLabels = [];
  const addInput = (file) => { inputs.push('-i', file); return inputs.length / 2 - 1; };
  const fmt = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

  // voiceover
  const lines = (spec.voice?.lines || []).slice().sort((a, b) => a.t - b.t);
  let voice = [], voiceFailed = false, voiceError = null;
  if (lines.length) {
    // no speaker → default voice for the language of the lines (Vietnamese diacritics → Hải Đăng, otherwise af_heart);
    // no engine → inferred from the voice name (af_heart → kokoro, edge:… → edge, otherwise vieneu; edge-tts when missing)
    const speaker = spec.voice.speaker || defaultVoiceFor(detectLang(lines.map((l) => l.text).join(' ')));
    const ve = spec.voice.engine ? { engine: spec.voice.engine, speaker } : voiceEngine(speaker);
    try {
      voice = await synthVoice(lines, workDir, { engine: ve.engine, voice: ve.speaker, log });
    } catch (e) {
      // Fail soft: keep music + SFX so the video still ships with sound.
      voiceFailed = true;
      voiceError = String(e?.message || e);
      voice = [];
      warn(`voiceover unavailable, keeping music and SFX only: ${voiceError}`);
    }
    voice.forEach((v, i) => {
      const end = v.t + v.dur, next = i + 1 < voice.length ? voice[i + 1].t : duration;
      if (end > next + 0.05) warn(`line "${v.text}" is ${v.dur.toFixed(2)}s long, runs from ${v.t}s to ${end.toFixed(2)}s and overlaps ${i + 1 < voice.length ? `the next line (${next}s)` : `the end of the video (${duration.toFixed(2)}s)`}. Shorten the line or move the start time.`);
    });
  }
  const vGain = spec.voice?.gain ?? 0;
  const vLabels = voice.map((v, i) => {
    const k = addInput(v.file);
    chains.push(`[${k}:a]${fmt},adelay=${Math.round(v.t * 1000)}:all=1,volume=${vGain}dB[v${i}]`);
    return `[v${i}]`;
  });

  // music
  if (spec.music) {
    const seed = spec.music.seed ?? (hashStr(seedKey || sceneDir) % 997) + 1;
    const mf = path.join(workDir, `music-${spec.music.style}-${seed}-${duration.toFixed(3)}.wav`);
    if (!fs.existsSync(mf)) writeMusic(spec.music.style, mf, duration, seed);
    const k = addInput(mf);
    const g = spec.music.gain ?? (vLabels.length ? -12 : -6);
    chains.push(`[${k}:a]${fmt},volume=${g}dB,apad,atrim=0:${duration.toFixed(4)}[mus]`);
    if (vLabels.length) {
      chains.push(`${vLabels.join('')}amix=inputs=${vLabels.length}:normalize=0:duration=longest,apad,atrim=0:${duration.toFixed(4)},asplit=2[vbus][vkey]`); // same length as the music: stops the sidechain from waiting on each other and hanging
      chains.push(`[mus][vkey]sidechaincompress=threshold=0.05:ratio=3:attack=25:release=450:makeup=1[musd]`);
      mixLabels.push('[musd]', '[vbus]');
    } else mixLabels.push('[mus]');
  } else mixLabels.push(...vLabels);

  // sound effects
  (spec.sfx || []).forEach((s, i) => {
    if (s.t >= duration) { warn(`sfx "${s.name}" at ${s.t}s is outside the video (${duration.toFixed(2)}s), skipped`); return; }
    const seed = s.seed ?? i + 1;
    const f = path.join(workDir, `sfx-${s.name}-${seed}.wav`);
    if (!fs.existsSync(f)) writeSfx(s.name, f, seed);
    const k = addInput(f);
    chains.push(`[${k}:a]${fmt},adelay=${Math.round(s.t * 1000)}:all=1,volume=${s.gain ?? -6}dB[s${i}]`);
    mixLabels.push(`[s${i}]`);
  });
  if (!mixLabels.length) throw new Error('audio.json has no music, sfx or voice lines');

  // pre-mix (float, not normalised yet), exactly `duration` long
  const pre = path.join(workDir, 'premix.wav');
  const graph = [...chains, `${mixLabels.join('')}amix=inputs=${mixLabels.length}:normalize=0:duration=longest,apad,atrim=0:${duration.toFixed(4)}[out]`].join(';');
  await ff([...inputs, '-filter_complex', graph, '-map', '[out]', '-t', duration.toFixed(4), '-ar', '48000', '-c:a', 'pcm_f32le', pre], 'audio mix', duration);

  // loudnorm in 2 passes → −14 LUFS
  const m = parseLoudnorm(await ff(['-i', pre, '-af', `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-'], 'loudness measurement', duration));
  const wav = path.join(workDir, 'mix.wav');
  await ff(['-i', pre, '-af', `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,atrim=0:${duration.toFixed(4)}`,
    '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wav], 'loudness normalisation', duration);
  return { wav, warnings, voice: voice.map(({ t, text, spoken, dur }) => ({ t, text, spoken, dur })), voiceFailed, voiceError };
}

/** Mux the WAV into the MP4: keep the video (-c:v copy), AAC 192k stereo 48 kHz, cut to the picture length. */
export async function muxAudio(videoIn, wav, outFile, duration) {
  const tmp = outFile.replace(/\.mp4$/i, '.mux.tmp.mp4');
  await ff(['-i', videoIn, '-i', wav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', duration.toFixed(4), '-movflags', '+faststart', tmp], 'audio mux into MP4', duration);
  fs.renameSync(tmp, outFile);
  return outFile;
}

export async function videoDuration(file) {
  const info = await probe(file);
  const v = info?.streams?.find((s) => s.codec_name === 'h264') || info?.streams?.[0];
  const [fa, fb] = String(v?.r_frame_rate || '0/1').split('/').map(Number);
  const fps = fa / (fb || 1);
  const d = Number(v?.nb_frames) > 0 && fps > 0 ? Number(v.nb_frames) / fps : Number(info?.format?.duration);
  if (!(d > 0)) throw new Error('could not read the video duration: ' + file);
  return d;
}

/**
 * Mix according to sceneDir/audio.json (or the `spec` passed in) and mux it into `silentMp4` → `outMp4`.
 * workDir defaults to <out dir>/audio. Returns { ok, file, lufs, truePeak, warnings, voice, voiceFailed, voiceError }.
 */
export async function addAudio(sceneDir, silentMp4, outMp4, { workDir, log = console.log, seedKey, spec } = {}) {
  const duration = await videoDuration(silentMp4);
  workDir = workDir || path.join(path.dirname(outMp4), 'audio');
  const mix = await buildMix(sceneDir, { duration, workDir, log, spec, seedKey: seedKey || path.basename(path.dirname(path.resolve(sceneDir))) });
  await muxAudio(silentMp4, mix.wav, outMp4, duration);
  const L = await measureLoudness(outMp4);
  log(`audio: ${L.lufs.toFixed(1)} LUFS, peak ${L.truePeak.toFixed(1)} dBTP, ${duration.toFixed(2)}s${mix.voice.length ? `, ${mix.voice.length} voice line(s)` : ''}${mix.voiceFailed ? ' — no voiceover (music + SFX only)' : ''}`);
  return { ok: true, file: outMp4, ...L, warnings: mix.warnings, voice: mix.voice, voiceFailed: mix.voiceFailed, voiceError: mix.voiceError };
}

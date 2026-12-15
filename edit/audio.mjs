// Audio of the build: ORIGINAL VOICE (cut + 20 ms crossfade joined in the background) + the user's music (auto-ducked under speech,
// keyed to the voice) + WhynotFree sound effects (engine/audio/sfx.mjs) → normalised to −14 LUFS, peak ≤ −1.5 dBTP.
// The voice is never compressed or altered; only the whole mix is raised/lowered by one common amount and peak-limited.
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../engine/lib.mjs';
import { writeSfx } from '../engine/audio/sfx.mjs';
import { measureLoudness } from '../engine/audio/mix.mjs';

const ff = async (args, what, timeoutMs = 20 * 60e3) => {
  const r = await run('ffmpeg', ['-hide_banner', '-y', ...args], { timeoutMs });
  if (r.code !== 0) throw new Error(`${what} failed: ${r.out.trim().split(/\r?\n/).slice(-3).join(' | ')}`);
  return r;
};

/**
 * base: background video with the cut original audio. sfx: [{t (output seconds), name, gainDb}].
 * music: {file, gainDb, duckDb (0 = no ducking under speech), fadeOut, start? (second of the track at the start of the output)}|null.
 * voiceGainDb: raise/lower the voice against music + sfx before loudness normalisation. Returns {wav, lufs, truePeak, gainDb}.
 */
export async function buildEditMix({ base, duration, sfx = [], music = null, voiceGainDb = 0, workDir, lufs = -14, log = console.log }) {
  fs.mkdirSync(workDir, { recursive: true });
  const dlg = path.join(workDir, 'dialogue.wav');
  await ff(['-i', base, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', dlg], 'extract the original voice');
  const inputs = ['-i', dlg]; const chains = []; const mixIn = ['[dlg]'];
  const vg = voiceGainDb ? `,volume=${voiceGainDb}dB` : '';
  chains.push(`[0:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo${vg},asplit=2[dlg][key]`);
  let k = 1;
  if (music) {
    inputs.push('-stream_loop', '-1', '-i', music.file);
    const fadeAt = Math.max(0, duration - music.fadeOut);
    // duck the music under the voice: sidechain on the original voice; ratio approximated from duckDb
    const ratio = Math.min(20, Math.max(1.5, 1 + music.duckDb / 3));
    const st = Math.max(0, Number(music.start) || 0);
    chains.push(`[${k}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,atrim=${st.toFixed(3)}:${(st + duration).toFixed(3)},asetpts=PTS-STARTPTS,volume=${music.gainDb}dB[mraw]`);
    if (music.duckDb > 0) chains.push(`[mraw][key]sidechaincompress=threshold=0.015:ratio=${ratio.toFixed(1)}:attack=15:release=350:makeup=1[mduck]`);
    else chains.push('[mraw]anull[mduck]', '[key]anullsink');
    chains.push(`[mduck]afade=t=out:st=${fadeAt.toFixed(3)}:d=${music.fadeOut}[mus]`);
    mixIn.push('[mus]'); k++;
  } else {
    chains.push('[key]anullsink');
  }
  const sfxDir = path.join(workDir, 'sfx');
  fs.mkdirSync(sfxDir, { recursive: true });
  sfx.forEach((s, n) => {
    const file = path.join(sfxDir, `${s.name}.wav`);
    if (!fs.existsSync(file)) writeSfx(s.name, file, 7);
    inputs.push('-i', file);
    chains.push(`[${k}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,adelay=${Math.round(s.t * 1000)}:all=1,volume=${s.gainDb}dB[s${n}]`);
    mixIn.push(`[s${n}]`); k++;
  });
  chains.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0:duration=first,atrim=0:${duration.toFixed(3)}[pre]`);
  const pre = path.join(workDir, 'premix.wav');
  await ff([...inputs, '-filter_complex', chains.join(';'), '-map', '[pre]', '-c:a', 'pcm_f32le', '-ar', '48000', pre], 'mixing audio');
  const m = await measureLoudness(pre);
  const gainDb = +(lufs - m.lufs).toFixed(2);
  const wav = path.join(workDir, 'mix.wav');
  // one common gain then a −1.5 dBTP limiter (alimiter measures sample peaks, so 1 dB of headroom for AAC overshoot)
  await ff(['-i', pre, '-af', `volume=${gainDb}dB,alimiter=limit=${Math.pow(10, -2.5 / 20).toFixed(4)}:attack=5:release=50:level=disabled`,
    '-c:a', 'pcm_s16le', '-ar', '48000', wav], 'loudness adjustment');
  const after = await measureLoudness(wav);
  log(`audio: before ${m.lufs.toFixed(1)} LUFS → after ${after.lufs.toFixed(1)} LUFS, peak ${after.truePeak.toFixed(1)} dBTP${music ? `, music ${music.gainDb} dB${music.duckDb > 0 ? ' auto-ducked under speech' : ' no ducking'}${music.start ? ` from second ${music.start}` : ''}` : ''}${voiceGainDb ? `, voice ${voiceGainDb > 0 ? '+' : ''}${voiceGainDb} dB` : ''}, ${sfx.length} sound effects`);
  return { wav, lufs: after.lufs, truePeak: after.truePeak, gainDb };
}

#!/usr/bin/env node
// node engine/render.mjs <sceneDir> -o out.mp4 [--audio music.mp3] [--quality draft|looks|delivery]
// H.264 30fps MP4 through HyperFrames, sized by the scene's #root (1080x1920 or another frame: engine/ratio.mjs).
// --audio: mux a single audio file (voiceover/music) after the picture is rendered.
// With <sceneDir>/audio.json the engine mixes music + sfx + voice lines (engine/audio/) and muxes it; the silent cut stays at out.silent.mp4.
// Locked down like preview.mjs: WHYNOTFREE_JAIL (exit code 2 when the scene / output file / --audio is outside the jail), CSP, offline Chromium.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncLib, lintScene, runHF, run, parseArgs, probe } from './lib.mjs';
import { fontCheck } from './fontcheck.mjs';
import { loadAudioSpec, addAudio } from './audio/mix.mjs';
import { applyAudioPrefs } from './audio/prefs.mjs';
import { assertJail, withCsp, offlineEnv, lockEngine, JailError } from './sandbox.mjs';

export async function render(sceneDir, outFile, { audio, audioPrefs, quality = 'looks', log = console.log, restricted = !!process.env.WHYNOTFREE_JAIL, expect = null } = {}) {
  sceneDir = path.resolve(sceneDir);
  outFile = path.resolve(outFile || path.join(sceneDir, 'out.mp4'));
  assertJail([sceneDir, outFile, audio && path.resolve(audio)]);
  if (!fs.existsSync(path.join(sceneDir, 'index.html'))) return { ok: false, errors: [`Not found: ${path.join(sceneDir, 'index.html')}`] };
  syncLib(sceneDir);
  const lint = lintScene(sceneDir, { restricted, expect });
  const lock = lockEngine(restricted);
  for (const w of lint.warnings) log('WARNING: ' + w);
  if (lint.errors.length) {
    for (const e of lint.errors) log('ERROR: ' + e);
    return { ok: false, errors: lint.errors };
  }
  const { width, height } = lint.meta;
  if (!expect && (width !== 1080 || height !== 1920)) log(`size ${width}x${height} (not the default 9:16)`);
  // scene/audio.json (music + sfx + self-synthesized narration) → render the picture to out.silent.mp4 then mix + mux into out.mp4.
  // --audio file (mux one file directly) wins over audio.json.
  let audioSpec = null;
  if (!audio) {
    // audioPrefs (job options: {music, voice, sfx, fallbackStyle}) override audio.json; with no audio.json but a fallback music style there is still sound
    try { audioSpec = applyAudioPrefs(loadAudioSpec(sceneDir), audioPrefs); } catch (e) { log('ERROR: ' + e.message); return { ok: false, errors: [e.message] }; }
  }
  const silent = audio ? outFile.replace(/\.mp4$/i, '.video.mp4') : audioSpec ? outFile.replace(/\.mp4$/i, '.silent.mp4') : outFile;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  let lastPct = -1;
  const fcP = process.env.VIDEOAI_FONTCHECK !== '0' ? fontCheck(sceneDir, { log }) : Promise.resolve(null);
  const r = await withCsp(sceneDir, () => runHF(['render', sceneDir, '-o', silent, '-f', '30', '-q', quality], {
    cwd: sceneDir,
    env: offlineEnv(lock),
    onLine: (l) => {
      const m = l.match(/^@hf-progress (.*)$/);
      if (m) {
        try {
          const p = JSON.parse(m[1]);
          const bucket = Math.floor(p.pct / 10);
          if (bucket !== lastPct) { lastPct = bucket; log(`render ${p.pct}% ${p.code}${p.total ? ` ${p.done}/${p.total}` : ''}`); }
        } catch {}
      } else if (/error|lỗi|fail/i.test(l) && !l.includes('[INFO]')) log(l);
    },
  }), lock);
  const fc = await fcP;
  if (r.code !== 0 || !fs.existsSync(silent)) {
    log(r.out.slice(-3000));
    return { ok: false, errors: ['HyperFrames render failed (code ' + r.code + ')'] };
  }
  if (audio) {
    // Audio mux: keeps the picture, AAC 192k, cut to the picture length.
    const a = await run('ffmpeg', ['-y', '-v', 'error', '-i', silent, '-i', path.resolve(audio), '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', outFile]);
    if (a.code !== 0) return { ok: false, errors: ['audio mux failed: ' + a.out.slice(-500)] };
    fs.rmSync(silent, { force: true });
  }
  let audioRes = null;
  if (audioSpec) {
    try {
      audioRes = await addAudio(sceneDir, silent, outFile, { log, spec: audioSpec });
      if (audioRes.voiceFailed) log('WARNING: no voiceover (' + audioRes.voiceError + ') — video keeps music + SFX');
    } catch (e) {
      log('WARNING: audio mix failed, keeping the silent video: ' + e.message);
      fs.copyFileSync(silent, outFile);
      audioRes = { ok: false, error: e.message };
    }
  }
  const info = await probe(outFile);
  const v = info?.streams?.find((s) => s.codec_name === 'h264') || info?.streams?.[0];
  log(`out: ${outFile}  ${v?.codec_name} ${v?.width}x${v?.height} ${v?.r_frame_rate} ${(+info?.format?.duration).toFixed(2)}s`);
  return { ok: true, file: outFile, probe: info, fonts: fc ? fc.issues : null, audio: audioRes };
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) { console.error('Usage: node engine/render.mjs <sceneDir> -o out.mp4 [--audio file] [--quality draft|looks|delivery]'); process.exit(2); }
  const t0 = Date.now();
  let res;
  try { res = await render(pos[0], opt.o || opt.out, { audio: opt.audio, quality: opt.quality || 'looks' }); } catch (e) {
    if (e instanceof JailError) { console.error('ERROR: ' + e.message); process.exit(2); }
    throw e;
  }
  console.log(`${res.ok ? 'OK' : 'FAIL'} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  process.exit(res.ok ? 0 : 1);
}

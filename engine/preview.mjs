#!/usr/bin/env node
// node engine/preview.mjs <sceneDir> [-o preview.jpg]                 -> 4x4 grid = 16 frames evenly spaced by duration/16
//                                                                     (8s -> 0.0s, 0.5s ... 7.5s); each cell = 1/3 frame (9:16 -> 1440x2560 grid,
//                                                                     same shape as templates/ref/<id>/sheet.jpg; 16:9 -> 2560x1440 ...)
// node engine/preview.mjs <sceneDir> --frame 3.5 [-o frame.jpg]       -> 1 full-size frame (per #root) to inspect text
// If the scene lives in a job directory (jobs/<id>/scene) -> reads ../job.json: #root must match the aspect the job chose.
// Always runs the font check too (fontcheck.mjs): FONT_FALLBACK / FONT_OUTSIDE / FONT_WEIGHT / FONT_DIGITS lines are warnings.
// Disable the font check: VIDEOAI_FONTCHECK=0
// Lockdown (engine/sandbox.mjs): with WHYNOTFREE_JAIL the scene directory + output file must stay inside the jail (otherwise -> exit code 2);
// HyperFrames runs with a CSP injected into the scene + a network-less Chromium (disable with WHYNOTFREE_RESTRICT=off).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncLib, lintScene, runHF, run, parseArgs } from './lib.mjs';
import { fontCheck } from './fontcheck.mjs';
import { assertJail, withCsp, offlineEnv, lockEngine, JailError } from './sandbox.mjs';
import { dimsOf } from './ratio.mjs';

const fontCheckOn = () => process.env.VIDEOAI_FONTCHECK !== '0';

export async function preview(sceneDir, outFile, log = console.log, { frame, restricted = !!process.env.WHYNOTFREE_JAIL, expect = null } = {}) {
  sceneDir = path.resolve(sceneDir);
  const single = frame !== undefined && frame !== null && frame !== true;
  outFile = path.resolve(outFile || path.join(sceneDir, single ? `frame-${frame}s.jpg` : 'preview.jpg'));
  assertJail([sceneDir, outFile]);
  if (!fs.existsSync(path.join(sceneDir, 'index.html'))) return { ok: false, errors: [`Cannot find ${path.join(sceneDir, 'index.html')}`] };
  syncLib(sceneDir);
  const lint = lintScene(sceneDir, { restricted, expect });
  const lock = lockEngine(restricted);
  for (const w of lint.warnings) log('WARNING: ' + w);
  if (lint.errors.length) {
    for (const e of lint.errors) log('ERROR: ' + e);
    return { ok: false, errors: lint.errors };
  }
  const D = lint.meta.duration;
  const times = single
    ? [Math.max(0, Math.min(D, Number(frame)))]
    : Array.from({ length: 16 }, (_, i) => +((D / 16) * i).toFixed(3));
  const shotDir = path.join(sceneDir, '.hyperframes', single ? 'frame' : 'preview-frames');
  fs.rmSync(shotDir, { recursive: true, force: true });
  const [r, fc] = await withCsp(sceneDir, () => Promise.all([
    runHF(['snapshot', sceneDir, '--at', times.join(','), '--no-end', '-o', shotDir, '--json'], { cwd: sceneDir, env: offlineEnv(lock) }),
    fontCheckOn() && !single ? fontCheck(sceneDir, { log }) : Promise.resolve(null),
  ]), lock);
  const pngs = fs.existsSync(shotDir) ? fs.readdirSync(shotDir).filter((f) => /^frame-\d+.*\.png$/.test(f)).sort() : [];
  if (pngs.length < times.length) {
    log(r.out.slice(-3000));
    return { ok: false, errors: [`snapshot produced only ${pngs.length}/${times.length} frames`] };
  }
  if (single) {
    const f = await run('ffmpeg', ['-y', '-v', 'error', '-i', path.join(shotDir, pngs[0]), '-frames:v', '1', '-q:v', '2', outFile]);
    if (f.code !== 0 || !fs.existsSync(outFile)) return { ok: false, errors: ['ffmpeg error: ' + f.out.slice(-500)] };
    log(`frame ${times[0]}s: ${outFile} (${lint.meta.width}x${lint.meta.height})`);
    return { ok: true, file: outFile };
  }
  const inputs = pngs.slice(0, 16).flatMap((f) => ['-i', path.join(shotDir, f)]);
  let fcg = '';
  const tw = Math.round(lint.meta.width / 3 / 2) * 2; const th = Math.round(lint.meta.height / 3 / 2) * 2; // cell = 1/3 frame (9:16 -> 360×640)
  for (let i = 0; i < 16; i++) fcg += `[${i}:v]scale=${tw}:${th}[s${i}];`;
  for (let row = 0; row < 4; row++) fcg += `${[0, 1, 2, 3].map((c) => `[s${row * 4 + c}]`).join('')}hstack=inputs=4[r${row}];`;
  fcg += '[r0][r1][r2][r3]vstack=inputs=4[out]';
  const f = await run('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', fcg, '-map', '[out]', '-frames:v', '1', '-q:v', '3', outFile]);
  if (f.code !== 0 || !fs.existsSync(outFile)) return { ok: false, errors: ['ffmpeg grid assembly error: ' + f.out.slice(-500)] };
  log(`preview: ${outFile}  (16 frames: ${times[0]}s … ${times[15]}s)`);
  return { ok: true, file: outFile, frames: pngs.map((p) => path.join(shotDir, p)), fonts: fc ? fc.issues : null };
}

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const { pos, opt } = parseArgs(process.argv.slice(2));
  if (!pos[0]) { console.error('Usage: node engine/preview.mjs <sceneDir> [-o preview.jpg] [--frame <seconds>]'); process.exit(2); }
  const t0 = Date.now();
  let res;
  // scene of a single job: the frame must match the aspect the job chose (jobs/<id>/job.json, aspect field)
  let expect = null;
  try { const j = JSON.parse(fs.readFileSync(path.join(path.resolve(pos[0]), '..', 'job.json'), 'utf8')); if (j && j.aspect) expect = dimsOf(j.aspect); } catch { /* not a job directory */ }
  try { res = await preview(pos[0], opt.o || opt.out, console.log, { frame: opt.frame, expect }); } catch (e) {
    if (e instanceof JailError) { console.error('ERROR: ' + e.message); process.exit(2); }
    throw e;
  }
  console.log(`${res.ok ? 'OK' : 'FAIL'} after ${((Date.now() - t0) / 1000).toFixed(1)}s${res.fonts?.length ? ` — ${res.fonts.length} font warnings` : ''}`);
  process.exit(res.ok ? 0 : 1);
}

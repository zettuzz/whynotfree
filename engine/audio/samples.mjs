#!/usr/bin/env node
// Generates the listening samples: engine/audio/samples/sfx-all.wav (every sfx in a row, 0.5 s apart) + sfx-all.txt (time of each sound)
// and music-<style>.wav (8 s per style).   node engine/audio/samples.mjs [--seed 1]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SFX_LIST, synthSfx } from './sfx.mjs';
import { MUSIC_STYLES, writeMusic } from './music.mjs';
import { writeWav, mixInto, ns, SR, peak } from './dsp.mjs';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'samples');
fs.mkdirSync(OUT, { recursive: true });
const seed = Number(process.argv[process.argv.indexOf('--seed') + 1]) || 1;

const clips = SFX_LIST.map((s) => ({ ...s, buf: synthSfx(s.name) }));
const total = clips.reduce((a, c) => a + c.buf[0].length / SR + 0.5, 0.5);
const L = new Float32Array(ns(total)), R = new Float32Array(ns(total));
let t = 0.5; const idx = [];
for (const c of clips) {
  mixInto(L, c.buf[0], t, 0.7); mixInto(R, c.buf[1], t, 0.7); // −3 dB: leaves room for the inter-sample peak (true peak)
  idx.push(`${t.toFixed(2).padStart(6)}s  ${c.name.padEnd(15)} ${c.desc}`);
  t += c.buf[0].length / SR + 0.5;
}
writeWav(path.join(OUT, 'sfx-all.wav'), [L, R]);
fs.writeFileSync(path.join(OUT, 'sfx-all.txt'), idx.join('\n') + '\n');
console.log(`sfx-all.wav  ${clips.length} sounds, ${total.toFixed(1)}s, peak ${(20 * Math.log10(peak(L, R))).toFixed(1)} dBFS`);
for (const s of MUSIC_STYLES) { writeMusic(s, path.join(OUT, `music-${s}.wav`), 8, seed); console.log(`music-${s}.wav`); }
console.log('→ ' + OUT);

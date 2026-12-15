// Basic self-synthesized background music: 4-chord loop + bass + simple drums + a short seeded melody.
//   node engine/audio/music.mjs <style> [--dur 8] [--seed 1] [-o file.wav]     node engine/audio/music.mjs --list
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SR, osc, fm, noise, filt, mul, softclip, pan, reverb, normalizeRms, writeWav, envAD, envADSR,
  rng, midiHz, ns, mixInto, clamp,
} from './dsp.mjs';

// ---------- instruments (return a mono Float32Array) ----------
const ep = (m, dur) => { // electric piano FM
  const d = dur + 0.6;
  const a = fm(d, midiHz(m), 1, (t) => 1.6 * Math.exp(-t / 0.25), envADSR(0.004, 0.6, 0.35, 0.5, dur));
  const tine = osc(d, midiHz(m) * 4, { amp: envAD(0.001, 0.05) });
  for (let i = 0; i < a.length; i++) a[i] += tine[i] * 0.12;
  return a;
};
const pad = (m, dur, { cut = 1400, att = 0.3, rel = 0.5, wave = 'saw' } = {}) => {
  const d = dur + rel, out = new Float32Array(ns(d)), env = envADSR(att, 0.3, 0.85, rel, dur);
  for (const det of [-0.08, 0.08]) mixInto(out, osc(d, midiHz(m + det), { wave, amp: env, phase: det > 0 ? 0.37 : 0 }), 0, 0.5);
  return filt(out, 'lp', cut, 0.8);
};
const pluck = (r, m, dur, bright = 0.5) => { // Karplus-Strong
  const f = midiHz(m), N = Math.max(2, Math.round(SR / f)), line = new Float32Array(N);
  let lp = 0; for (let i = 0; i < N; i++) { lp = lp * bright + (r() * 2 - 1) * (1 - bright); line[i] = lp * 3; }
  const out = new Float32Array(ns(dur + 0.05)); let idx = 0;
  for (let i = 0; i < out.length; i++) { const nx = (idx + 1) % N; out[i] = line[idx]; line[idx] = (line[idx] + line[nx]) * 0.4985; idx = nx; }
  const rel = ns(0.05); for (let i = 0; i < rel; i++) out[out.length - 1 - i] *= i / rel;
  return out;
};
const marimba = (m, dur = 0.5) => {
  const d = Math.min(dur, 0.6) + 0.1;
  const a = osc(d, midiHz(m), { amp: envAD(0.002, 0.16) }), b = osc(d, midiHz(m) * 4, { amp: envAD(0.001, 0.03) });
  for (let i = 0; i < a.length; i++) a[i] += b[i] * 0.35;
  return a;
};
const tone = (m, dur, wave = 'sine', { a = 0.005, d = 0.1, s = 0.8, r = 0.06, cut = 0 } = {}) => {
  const o = osc(dur + r, midiHz(m), { wave, amp: envADSR(a, d, s, r, dur) });
  return cut ? filt(o, 'lp', cut) : o;
};
const kick = (punch = 1) => osc(0.45, (t) => 45 + 110 * Math.exp(-t / 0.03), { amp: (t) => Math.min(1, t / 0.002) * Math.exp(-t / (0.16 * punch)) });
const snare = (r, tau = 0.12) => {
  const n = filt(noise(0.3, r, (t) => Math.exp(-t / tau)), 'bp', 2200, 0.7), b = osc(0.3, 190, { amp: envAD(0.001, 0.05) });
  for (let i = 0; i < n.length; i++) n[i] = n[i] * 1.4 + b[i] * 0.6;
  return n;
};
const clap = (r) => {
  const out = new Float32Array(ns(0.35));
  for (const [at, tau] of [[0, 0.006], [0.011, 0.006], [0.022, 0.09]]) mixInto(out, noise(0.3, r, (t) => Math.exp(-t / tau)), at, 1);
  return filt(out, 'bp', 1300, 0.9);
};
const hat = (r, open = false) => filt(noise(open ? 0.3 : 0.06, r, (t) => Math.exp(-t / (open ? 0.09 : 0.018))), 'hp', 7000);
const tom = (r, m = 41, tau = 0.3) => softclip(Float32Array.from(osc(0.9, (t) => midiHz(m) * (1 + 0.6 * Math.exp(-t / 0.04)), { amp: envAD(0.002, tau) }),
  (x, i) => x + (i < 2400 ? (r() * 2 - 1) * 0.4 * Math.exp(-i / 400) : 0)), 1.6);
const chip = (r, kind) => { // 8-bit drums
  if (kind === 'k') return osc(0.15, (t) => 40 + 160 * Math.exp(-t / 0.02), { wave: 'tri', amp: envAD(0.001, 0.06) });
  const d = kind === 's' ? 0.14 : 0.04, out = new Float32Array(ns(d)); let v = 0;
  for (let i = 0; i < out.length; i++) { if (i % (kind === 's' ? 6 : 2) === 0) v = r() < 0.5 ? -1 : 1; out[i] = v * Math.exp(-i / SR / (kind === 's' ? 0.05 : 0.012)); }
  return out;
};

// ---------- seeded melody ----------
const PENTA_MAJ = [0, 2, 4, 7, 9], PENTA_MIN = [0, 3, 5, 7, 10];
/** Generates an 8-beat motif (step = beats/note), repeated; the first note of each chord sticks to a chord tone. */
function melody(ctx, { scale, base, step = 0.5, density = 0.5, play, maxLen = 1 }) {
  const r = ctx.r, steps = Math.round(8 / step), motif = [];
  let idx = scale.length + Math.floor(r() * 3);
  for (let k = 0; k < steps; k++) {
    const onChord = (k * step) % ctx.chordBeats === 0;
    if (!onChord && r() > density) { motif.push(null); continue; }
    const mv = r(); idx += mv < 0.35 ? 1 : mv < 0.7 ? -1 : mv < 0.85 ? 2 : -2;
    idx = clamp(idx, 2, scale.length * 2 + 2);
    motif.push(idx);
  }
  const pitch = (i) => base + scale[((i % scale.length) + scale.length) % scale.length] + 12 * Math.floor(i / scale.length);
  for (let b = 0, k = 0; b < ctx.nBeats; b += step, k++) {
    let i = motif[k % steps];
    if (i == null) continue;
    const loop = Math.floor(k / steps);
    if (loop % 2 === 1 && k % steps >= steps - 2) i += 1; // second repetition changes the phrase ending
    let m = pitch(i);
    if ((b % ctx.chordBeats) === 0) { // pull to the nearest chord tone
      const pcs = ctx.chordAt(b).map((x) => x % 12);
      for (let dd = 0; dd < 6; dd++) { if (pcs.includes((m + dd) % 12)) { m += dd; break; } if (pcs.includes((((m - dd) % 12) + 12) % 12)) { m -= dd; break; } }
    }
    let len = step; while (len < maxLen && motif[(k + Math.round(len / step)) % steps] == null && len + step <= maxLen) len += step;
    play(m, b, len * ctx.beat);
  }
}

// ---------- 8 styles ----------
const C = (root, ...iv) => iv.map((x) => root + x);
const STYLES = {
  chill: { desc: 'lofi ấm, chậm, có tiếng đĩa than (78 BPM)', descEn: 'warm lofi, slow, vinyl crackle (78 BPM)', bpm: 78, chordBeats: 2, swing: 0.12, lp: 5200,
    chords: [C(50, 0, 3, 7, 10), C(55, 0, 4, 7, 10), C(48, 0, 4, 7, 11), C(57, 0, 3, 7, 10)], // Dm7 G7 Cmaj7 Am7
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b);
        ch.forEach((m, i) => x.add(ep(m + 12, x.chordBeats * x.beat * 0.95), b + i * 0.02, 0.16, i % 2 ? 0.25 : -0.25, 0.3));
        x.add(tone(ch[0] - 12, x.beat * 1.2, 'sine', { cut: 400 }), b, 0.3);
        x.add(tone(ch[0] - 12, x.beat * 0.4, 'sine', { cut: 400 }), b + 1.5, 0.22);
      }
      for (let b = 0; b < x.nBeats; b++) {
        if (b % 2 === 0) x.add(kick(0.8), b, 0.4); else x.add(snare(x.r, 0.09), b, 0.28, 0, 0.2);
        if (b % 4 === 2) x.add(kick(0.8), b + 0.5, 0.22);
        x.add(hat(x.r), b, 0.12, 0.3); x.add(hat(x.r), b + 0.5, 0.08, 0.3);
      }
      melody(x, { scale: PENTA_MAJ, base: 72, step: 0.5, density: 0.3, maxLen: 1.5, play: (m, b, d) => x.add(ep(m, d), b, 0.14, 0.1, 0.4) });
      // vinyl crackle
      const crk = new Float32Array(ns(x.dur)); for (let i = 0; i < crk.length; i++) if (x.r() < 0.0004) crk[i] = (x.r() * 2 - 1);
      x.add(filt(crk, 'bp', 2500, 0.7), 0, 0.5, 0);
    } },
  upbeat: { desc: 'pop sáng, 4 phách đều, vui tươi (118 BPM)', descEn: 'bright pop, steady 4/4, cheerful (118 BPM)', bpm: 118, chordBeats: 4,
    chords: [C(55, 0, 4, 7), C(50, 0, 4, 7), C(52, 0, 3, 7), C(48, 0, 4, 7)], // G D Em C
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b);
        ch.forEach((m, i) => x.add(pad(m + 12, x.chordBeats * x.beat, { cut: 1600, att: 0.05 }), b, 0.07, i - 1, 0.2));
        for (let k = 0.5; k < 4; k += 1) ch.forEach((m, i) => x.add(pluck(x.r, m + 12, 0.25, 0.3), b + k, 0.18, (i - 1) * 0.5, 0.15));
        for (let k = 0; k < 4; k += 0.5) x.add(tone(ch[0] - 12 + (k % 1 ? 12 : 0), x.beat * 0.4, 'tri', { cut: 900 }), b + k, 0.2);
      }
      for (let b = 0; b < x.nBeats; b++) {
        x.add(kick(), b, 0.55);
        if (b % 2 === 1) x.add(clap(x.r), b, 0.35, 0, 0.25);
        x.add(hat(x.r), b + 0.5, 0.18, 0.25); x.add(hat(x.r), b, 0.08, -0.25);
      }
      melody(x, { scale: PENTA_MAJ, base: 67, step: 0.5, density: 0.5, maxLen: 1, play: (m, b, d) => x.add(tone(m, d * 0.9, 'tri', { s: 0.6, r: 0.08 }), b, 0.17, 0.15, 0.3) });
    } },
  tense: { desc: 'drone căng, nhịp tim, tích tắc (70 BPM)', descEn: 'tense drone, heartbeat, ticking (70 BPM)', bpm: 70, chordBeats: 4, lp: 4000,
    chords: [C(50, 0, 3, 7), C(46, 0, 4, 7), C(50, 0, 3, 7), C(51, 0, 4, 7)], // Dm Bb Dm Eb
    play(x) {
      x.add(pad(38, x.dur, { cut: 500, att: 1.2, rel: 0.5, wave: 'saw' }), 0, 0.25, 0, 0.2);
      x.add(osc(x.dur + 1, (t) => midiHz(26) * (1 + 0.002 * Math.sin(t * 1.3)), { amp: (t) => Math.min(1, t / 1.5) }), 0, 0.18);
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        x.chordAt(b).forEach((m, i) => x.add(pad(m, x.chordBeats * x.beat, { cut: 700, att: 0.8 }), b, 0.09, i - 1, 0.4));
        x.add(tone(x.chordAt(b)[0] + 13, x.beat * 3, 'sine', { a: 1, s: 1 }), b, 0.03, 0.4, 0.5); // semitone shimmer
      }
      for (let b = 0; b < x.nBeats; b++) {
        x.add(filt(kick(1.3), 'lp', 200), b, 0.45); x.add(filt(kick(1), 'lp', 200), b + 0.3, 0.3);
        for (let k = 0; k < 1; k += 0.5) x.add(hat(x.r), b + k, 0.07, 0.4);
        x.add(pluck(x.r, 50, 0.3, 0.2), b + 0.5, 0.12, -0.3, 0.3);
      }
    } },
  playful: { desc: 'tung tăng, marimba + pizzicato (112 BPM)', descEn: 'bouncy marimba + pizzicato (112 BPM)', bpm: 112, chordBeats: 4,
    chords: [C(53, 0, 4, 7), C(50, 0, 3, 7), C(46, 0, 4, 7), C(48, 0, 4, 7)], // F Dm Bb C
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b), arp = [0, 1, 2, 1, 0, 1, 2, 1];
        arp.forEach((ix, k) => x.add(marimba(ch[ix] + 12), b + k * 0.5, 0.22, ix - 1, 0.2));
        x.add(pluck(x.r, ch[0] - 12, 0.3, 0.6), b, 0.5); x.add(pluck(x.r, ch[2] - 12, 0.3, 0.6), b + 2, 0.45);
        x.add(pluck(x.r, ch[0], 0.2, 0.6), b + 3.5, 0.3);
      }
      for (let b = 0; b < x.nBeats; b++) {
        if (b % 2 === 0) x.add(kick(0.7), b, 0.5);
        else x.add(filt(snare(x.r, 0.04), 'hp', 1500), b, 0.3, 0.1);
        x.add(hat(x.r), b + 0.5, 0.12, 0.35); x.add(hat(x.r), b + 0.75, 0.06, 0.35);
      }
      melody(x, { scale: PENTA_MAJ, base: 77, step: 0.5, density: 0.6, maxLen: 0.5, play: (m, b) => x.add(marimba(m, 0.4), b, 0.24, -0.1, 0.3) });
    } },
  epic: { desc: 'điện ảnh: dàn dây + trống trận (90 BPM)', descEn: 'cinematic: strings + war drums (90 BPM)', bpm: 90, chordBeats: 2,
    chords: [C(50, 0, 3, 7), C(46, 0, 4, 7), C(53, 0, 4, 7), C(48, 0, 4, 7)], // Dm Bb F C
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b), len = x.chordBeats * x.beat;
        ch.forEach((m, i) => { x.add(pad(m, len, { cut: 1800, att: 0.25 }), b, 0.13, i - 1, 0.45); x.add(pad(m + 12, len, { cut: 2600, att: 0.35 }), b, 0.06, 1 - i, 0.45); });
        x.add(pad(ch[0] - 12, len, { cut: 500, att: 0.05 }), b, 0.15, 0, 0.2);
        for (let k = 0; k < x.chordBeats; k += 0.5) x.add(tone(ch[0] + (k % 1 ? 7 : 0), x.beat * 0.3, 'saw', { cut: 1300, r: 0.05 }), b + k, 0.06, 0, 0.2);
      }
      for (let b = 0; b < x.nBeats; b += 2) {
        x.add(tom(x.r, 31, 0.45), b, 0.5, 0, 0.35); x.add(tom(x.r, 38, 0.25), b + 0.75, 0.45, -0.3, 0.3);
        x.add(tom(x.r, 38, 0.25), b + 1.25, 0.35, 0.3, 0.3); x.add(snare(x.r, 0.15), b + 1, 0.3, 0, 0.5);
      }
      melody(x, { scale: PENTA_MIN, base: 62, step: 1, density: 0.7, maxLen: 2, play: (m, b, d) => x.add(pad(m + 12, d, { cut: 2200, att: 0.08, rel: 0.3 }), b, 0.12, 0, 0.5) });
    } },
  'retro-8bit': { desc: 'game 8-bit: xung vuông + trống nhiễu (132 BPM)', descEn: '8-bit game: square waves + noise drums (132 BPM)', bpm: 132, chordBeats: 4,
    chords: [C(48, 0, 4, 7), C(55, 0, 4, 7), C(57, 0, 3, 7), C(53, 0, 4, 7)], // C G Am F
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b);
        for (let k = 0; k < 16; k++) x.add(tone(ch[k % 3] + 12 + (k % 6 === 5 ? 12 : 0), x.beat * 0.22, 'pulse25', { a: 0.001, s: 0.7, r: 0.01 }), b + k * 0.25, 0.07, -0.3);
        for (let k = 0; k < 4; k += 0.5) x.add(tone(ch[0] - 12 + (k % 1 ? 12 : 0), x.beat * 0.4, 'tri', { a: 0.001, r: 0.01 }), b + k, 0.35);
      }
      for (let b = 0; b < x.nBeats; b++) {
        x.add(chip(x.r, b % 2 ? 's' : 'k'), b, b % 2 ? 0.25 : 0.6);
        x.add(chip(x.r, 'h'), b + 0.5, 0.12, 0.3);
      }
      melody(x, { scale: PENTA_MAJ, base: 72, step: 0.5, density: 0.65, maxLen: 1, play: (m, b, d) => x.add(tone(m, d * 0.85, 'square', { a: 0.001, s: 0.8, r: 0.02 }), b, 0.09, 0.2) });
    } },
  piano: { desc: 'piano chậm, cảm hứng, không trống (70 BPM)', descEn: 'slow, emotional piano, no drums (70 BPM)', bpm: 70, chordBeats: 4, lp: 6000,
    chords: [C(48, 0, 4, 7, 11), C(45, 0, 3, 7, 10), C(41, 0, 4, 7, 11), C(43, 0, 5, 7, 10)], // Cmaj7 Am7 Fmaj7 G7sus
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b);
        x.add(tone(ch[0] - 12, x.chordBeats * x.beat, 'sine', { a: 0.01, d: 0.6, s: 0.5, r: 0.4, cut: 500 }), b, 0.32, 0, 0.3);
        const arp = [0, 2, 1, 3, 2, 1, 3, 2];
        arp.forEach((ix, k) => x.add(ep(ch[ix] + 12, x.beat * 1.6), b + k * 0.5, 0.11 + (k % 4 === 0 ? 0.04 : 0), (ix - 1.5) * 0.2, 0.55));
      }
      melody(x, { scale: PENTA_MAJ, base: 76, step: 1, density: 0.4, maxLen: 3, play: (m, b, d) => x.add(ep(m, d * 1.2), b, 0.15, 0.15, 0.6) });
    } },
  news: { desc: 'nền bản tin: nhịp đều, pad + tiếng tích (120 BPM)', descEn: 'news bed: steady pulse, pad + ticks (120 BPM)', bpm: 120, chordBeats: 4,
    chords: [C(57, 0, 3, 7), C(53, 0, 4, 7), C(48, 0, 4, 7), C(55, 0, 4, 7)], // Am F C G
    play(x) {
      for (let b = 0; b < x.nBeats; b += x.chordBeats) {
        const ch = x.chordAt(b);
        ch.forEach((m, i) => x.add(pad(m, x.chordBeats * x.beat, { cut: 1200, att: 0.12 }), b, 0.09, i - 1, 0.3));
        for (let k = 0; k < 4; k += 0.25) x.add(tone(ch[0] - 12, x.beat * 0.18, 'square', { a: 0.001, d: 0.05, s: 0.3, r: 0.02, cut: 700 }), b + k, k % 1 ? 0.07 : 0.13);
        if ((b / x.chordBeats) % 2 === 0) x.add(tone(ch[2] + 24, 0.5, 'sine', { a: 0.002, d: 0.3, s: 0.2, r: 0.2 }), b, 0.12, 0.3, 0.5); // "ping"
      }
      for (let b = 0; b < x.nBeats; b++) {
        x.add(kick(0.9), b, 0.42);
        if (b % 2 === 1) x.add(clap(x.r), b, 0.22, 0, 0.15);
        x.add(hat(x.r), b + 0.5, 0.12, 0.3); x.add(hat(x.r), b + 0.25, 0.05, -0.3); x.add(hat(x.r), b + 0.75, 0.05, -0.3);
      }
    } },
};
export const MUSIC_STYLES = Object.keys(STYLES);
export const MUSIC_LIST = MUSIC_STYLES.map((s) => ({ name: s, desc: STYLES[s].desc, descEn: STYLES[s].descEn || STYLES[s].desc }));

/** Synthesizes background music → [L, R] exactly `dur` seconds, RMS ≈ −16 dBFS, peak ≤ −1 dBFS, fade in/out. */
export function synthMusic(style, dur = 8, seed = 1) {
  const S = STYLES[style];
  if (!S) throw new Error(`music style "${style}" does not exist. Available: ${MUSIC_STYLES.join(', ')}`);
  const beat = 60 / S.bpm, full = dur + 3, n = ns(full);
  const L = new Float32Array(n), R = new Float32Array(n), send = new Float32Array(n);
  const x = {
    beat, dur, chordBeats: S.chordBeats, nBeats: Math.ceil(dur / beat) + 1, r: rng(seed * 7919 + 13),
    chordAt: (b) => S.chords[Math.floor(b / S.chordBeats + 1e-6) % S.chords.length],
    add(buf, b, gain = 1, p = 0, sendAmt = 0) {
      const at = (b + (S.swing && Math.abs((b % 1) - 0.5) < 1e-6 ? S.swing : 0)) * beat;
      const [l, r] = pan(buf, p);
      mixInto(L, l, at, gain); mixInto(R, r, at, gain);
      if (sendAmt) mixInto(send, buf, at, gain * sendAmt);
    },
  };
  S.play(x);
  const [wl, wr] = reverb(send, { room: 0.84, damp: 0.45, tail: 0 });
  for (let i = 0; i < n; i++) { L[i] += wl[i] * 0.5; R[i] += wr[i] * 0.5; }
  let out = [L.slice(0, ns(dur)), R.slice(0, ns(dur))];
  if (S.lp) out = out.map((c) => filt(c, 'lp', S.lp));
  normalizeRms(out, -16, -1);
  const fi = ns(0.15), fo = ns(Math.min(1.2, dur * 0.15));
  for (const c of out) {
    for (let i = 0; i < fi; i++) c[i] *= i / fi;
    for (let i = 0; i < fo; i++) c[c.length - 1 - i] *= Math.pow(i / fo, 1.5);
  }
  return out;
}
export function writeMusic(style, file, dur = 8, seed = 1) { writeWav(file, synthMusic(style, dur, seed)); return file; }

if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), opt = (k, d) => (a.indexOf(k) >= 0 ? a[a.indexOf(k) + 1] : d);
  if (!a[0] || a[0] === '--list') { for (const s of MUSIC_LIST) console.log(`${s.name.padEnd(11)} ${s.desc}`); process.exit(0); }
  console.log(writeMusic(a[0], opt('-o', `${a[0]}.wav`), Number(opt('--dur', 8)), Number(opt('--seed', 1))));
}

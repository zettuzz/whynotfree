// Long-clip cutting — "extra edit if the source is not ready": the machine decides each candidate's treatment (decideTreat, table in §7.1 of
// docs/design/cat-clip-dai.md) and applies it to the reel's EDL (applyTreat, called in pipeline.buildEdl).
// treat: {reframe: 'face'|'fill'|'none', captions: 'on'|'off', graphics: 'on'|'off', zoom: 'on'|'off', cut: 'tidy'|'keep', why: [codes], multi?}

export const TREAT_KEYS = ['reframe', 'captions', 'graphics', 'zoom', 'cut'];
export const TREAT_VALUES = { reframe: ['face', 'fill', 'none'], captions: ['on', 'off'], graphics: ['on', 'off'], zoom: ['on', 'off'], cut: ['tidy', 'keep'] };
const RATIO_WH = { '9:16': 9 / 16, '16:9': 16 / 9, '4:3': 4 / 3, '3:4': 3 / 4 };

const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Summarises the picture in [start, end] (source seconds) from visual.json: most common face count, share of frames with a face, largest face size
 * (by content-frame height), shot cuts per minute, layout.
 */
export function visualWindow(visual, start, end) {
  if (!visual || !Array.isArray(visual.faces)) return null;
  const fps = Number(visual.fps) || 5;
  const n = Math.max(1, Math.round((end - start) * fps));
  const H = (visual.contentBox?.[3] || visual.frame?.[1] || 1);
  const counts = []; const heights = [];
  for (const [t, boxes] of visual.faces) {
    if (t < start || t > end || !boxes?.length) continue;
    const big = boxes[0][3];
    heights.push(big / H);
    counts.push(boxes.filter((b) => b[3] >= big * 0.45).length);
  }
  const faceShare = Math.min(1, counts.length / n);
  const two = counts.filter((c) => c >= 2).length;
  const faces = counts.length ? (two >= counts.length * 0.4 ? Math.max(2, Math.round(median(counts.filter((c) => c >= 2)))) : 1) : 0;
  const faceHeight = +median(heights).toFixed(3);
  const shots = (visual.shots || []).filter((t) => t > start && t < end).length;
  const shotsPerMin = +(shots / Math.max(1 / 60, (end - start) / 60)).toFixed(1);
  const layout = faceShare < 0.2 ? 'none' : faceHeight < 0.12 ? 'small' : faces >= 2 ? 'two' : shotsPerMin >= 3 ? 'multicam' : 'one';
  return { layout, faces, faceShare: +faceShare.toFixed(2), faceHeight, shotsPerMin };
}

/** Aspect (width/height) of the content frame (black bars removed) from visual.json, else the source's. */
export function contentAspect(visual, src) {
  const b = visual?.contentBox; if (b && b[2] > 0 && b[3] > 0) return b[2] / b[3];
  return src?.width && src?.height ? src.width / src.height : 16 / 9;
}

/**
 * Decision table (top to bottom): burned-in captions + right frame → keep as is; captions + other frame → whole picture;
 * right frame → no cropping; no/few faces → whole picture, no zoom; 1 person / multiple cameras → track the face;
 * 2+ people in frame → track the biggest face + multi flag (phase 3: follow the speaker).
 * sourceCaptions: 'yes' | 'no'. vw: visualWindow(...). Returns treat (why = reason codes, the UI translates them).
 */
export function decideTreat({ aspect, ratio = '9:16', sourceCaptions = 'no', vw = null }) {
  const want = RATIO_WH[ratio] || 9 / 16;
  const same = Math.abs(aspect - want) / want < 0.04;
  const caps = sourceCaptions === 'yes';
  if (caps && same) return { reframe: 'none', captions: 'off', graphics: 'off', zoom: 'off', cut: 'keep', why: ['hasCaptions', 'ratioSame'] };
  if (caps) return { reframe: 'fill', captions: 'off', graphics: 'off', zoom: 'off', cut: 'keep', why: ['hasCaptions', 'ratioDiff'] };
  if (same) return { reframe: 'none', captions: 'on', graphics: 'on', zoom: 'on', cut: 'tidy', why: ['ratioSame', 'noCaptions'] };
  const L = vw?.layout || 'one';
  if (L === 'none') return { reframe: 'fill', captions: 'on', graphics: 'on', zoom: 'off', cut: 'tidy', why: ['noFace', 'noCaptions'] };
  if (L === 'small') return { reframe: 'fill', captions: 'on', graphics: 'on', zoom: 'off', cut: 'tidy', why: ['smallFace', 'noCaptions'] };
  if (L === 'two') return { reframe: 'face', captions: 'on', graphics: 'on', zoom: 'on', cut: 'tidy', why: ['multi', 'noCaptions'], multi: true };
  return { reframe: 'face', captions: 'on', graphics: 'on', zoom: 'on', cut: 'tidy', why: [L === 'multicam' ? 'multicam' : 'oneFace', 'noCaptions'] };
}

/** Value used at build time = machine decision + user override (only valid values accepted). */
export function effectiveTreat(treat, override = {}) {
  const t = { ...treat };
  for (const k of TREAT_KEYS) if (TREAT_VALUES[k].includes(override?.[k])) t[k] = override[k];
  // with captions off but filler still cut, burned-in captions would jump: the user turned captions off → never auto-change cut, use exactly the override
  return t;
}

/**
 * Applies the treatment to the reel's EDL (after compileEdl, next to keepWhole). range: {start, end} seconds on the short source file.
 * keep = cut exactly on in/out (+ audio levelling from the audio step), no filler cutting inside, no hook/sfx.
 */
export function applyTreat(edl, treat, ing, range) {
  if (!treat) return edl;
  const e = { ...edl };
  if (TREAT_VALUES.reframe.includes(treat.reframe)) e.reframe = { mode: treat.reframe };
  if (treat.captions === 'off') { e.captions = { ...e.captions, off: true }; e.hookText = null; e.quote = null; }
  if (treat.graphics === 'off') e.graphics = [];
  if (treat.zoom === 'off') e.zooms = [];
  if (treat.cut === 'keep' && range) {
    // range already sits in the middle of a silence (snapEdges/refineEdges): no second padding
    const a = Math.max(0, range.start); const b = Math.min(ing.source.duration, range.end);
    e.keep = [{ start: +a.toFixed(3), end: +b.toFixed(3) }]; e.removed = []; e.hook = null; e.sfx = [];
  } else if (range && Array.isArray(e.keep) && e.keep.length) {
    // tidy: filler/hesitations inside are still cut like a normal edit, but the 2 OUTER edges use the edges measured on the real audio
    // (the reel's whisper often reports the first word ~0.4 s late → the normal edit's "edge" clips the first sound, e.g. the "five" of "5070")
    const dur = ing.source.duration;
    const keep = e.keep.map((k) => ({ ...k }));
    const a = Math.max(0, range.start); const b = Math.min(dur, range.end);
    // only when the normal edit's edge is close to the measured one (≤ 0.6 s): further away means the LLM deliberately dropped words there → respect that
    const NEAR = 0.6;
    if (a < keep[0].end && Math.abs(keep[0].start - a) <= NEAR) keep[0].start = +a.toFixed(3);
    const z = keep.length - 1;
    if (b > keep[z].start && Math.abs(keep[z].end - b) <= NEAR) keep[z].end = +b.toFixed(3);
    // subtitle word timestamps poking outside the new edges (whisper is a few hundred ms early/late) → clamp into the kept span
    if (Array.isArray(e.captions?.words) && e.captions.words.length) {
      const k0 = keep[0].start; const k1 = keep[z].end;
      e.captions = { ...e.captions, words: e.captions.words.map((w) => {
        let st = w.start; let en = w.end;
        if ((st + en) / 2 < k0 + 0.02) { st = k0; en = Math.max(en, k0 + 0.1); }
        if ((st + en) / 2 > k1 - 0.02) { en = k1; st = Math.min(st, k1 - 0.1); }
        return st === w.start && en === w.end ? w : { ...w, start: +st.toFixed(3), end: +en.toFixed(3) };
      }) };
    }
    const removed = (e.removed || []).filter((r) => r.reason !== 'edge');
    if (keep[0].start > 0.3) removed.unshift({ start: 0, end: keep[0].start, reason: 'edge', words: '' });
    if (dur - keep[keep.length - 1].end > 0.3) removed.push({ start: keep[keep.length - 1].end, end: +dur.toFixed(3), reason: 'edge', words: '' });
    e.keep = keep; e.removed = removed;
  }
  return e;
}

// ---- edges from the real audio (not whisper timestamps) ----
/** Audio level (dB from full scale) per `frame` seconds from mono s16le PCM. */
export function frameLevels(buf, rate = 16000, frame = 0.02) {
  const n = Math.floor(buf.length / 2); const w = Math.max(1, Math.round(rate * frame));
  const out = new Float32Array(Math.floor(n / w));
  for (let f = 0; f < out.length; f++) {
    let sum = 0;
    for (let k = 0; k < w; k++) { const v = buf.readInt16LE((f * w + k) * 2) / 32768; sum += v * v; }
    out[f] = 20 * Math.log10(Math.sqrt(sum / w) + 1e-9);
  }
  return out;
}
const pct = (arr, q) => { const a = Array.from(arr).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : -90; };
/**
 * Snaps reel edges into the REAL silence outside the first/last word. whisper often reports words starting late (soft first sounds)
 * so the gap midpoint from word timestamps can still be inside the word. In edge: from the first word timestamp (ws) back to the first silent frame
 * then its middle (at most 0.4 s before the sound); out edge: from the last word end (we) forward to the first silent frame,
 * its middle (at most 0.4 s after the sound). No silence found in [lo, hi] (words touching) → keep the old start/end.
 * levels: dB/frame; all timestamps in seconds on the same axis as levels. Returns {start, end, inQuiet, outQuiet}.
 */
export function refineEdges(levels, frame, { start, end, ws, we, lo = 0, hi = Infinity }) {
  if (!levels?.length) return { start, end, inQuiet: false, outQuiet: false, inDip: false, outDip: false };
  const floor = pct(levels, 0.1); const loud = pct(levels, 0.9);
  const quiet = Math.min(floor + 12, loud - 18);
  const N = levels.length; const fi = (t) => Math.max(0, Math.min(N - 1, Math.floor(t / frame)));
  const isQ = (f) => levels[f] <= quiet;
  let s = start; let e = end; let inQuiet = false; let outQuiet = false;
  // in: from ws look back for the last silent frame (q1), then continue back to the start of that silence (q0)
  const loF = fi(Math.max(0, lo)); let f = fi(ws);
  while (f >= loF && !isQ(f)) f--;
  if (f >= loF) {
    const q1 = (f + 1) * frame; while (f >= loF && isQ(f)) f--;
    const q0 = Math.max(lo, (f + 1) * frame);
    s = +Math.max(q0 + (q1 - q0) / 2, q1 - 0.4, 0).toFixed(3); inQuiet = true;
  }
  // out: from we look forward for the first silent frame (q0), then continue to the end of that silence (q1)
  const hiF = fi(Math.min(hi, N * frame)); f = fi(we);
  while (f <= hiF && !isQ(f)) f++;
  if (f <= hiF) {
    const q0 = f * frame; while (f <= hiF && isQ(f)) f++;
    const q1 = Math.min(hi, f * frame);
    e = +Math.min(q0 + (q1 - q0) / 2, q0 + 0.4).toFixed(3); outQuiet = true;
  }
  // no silence (continuous speech, sentence split mid-way): cut at the deepest DIP around the word timestamp, if the dip is clear (≥ 8 dB below the window median)
  // — whisper is off by ~0.2–0.4 s so the timestamp can land on the tail of the previous word
  const dip = (a, b) => {
    const fa = fi(Math.max(0, a)); const fb = fi(b); if (fb - fa < 3) return null;
    const win = Array.from(levels.slice(fa, fb + 1)); const med = pct(win, 0.5);
    let best = fa; for (let k = fa; k <= fb; k++) if (levels[k] < levels[best]) best = k;
    return levels[best] <= med - 8 ? best : null;
  };
  let inDip = false; let outDip = false;
  if (!inQuiet) { const d = dip(Math.max(lo - 0.1, ws - 0.3), ws + 0.25); if (d != null) { s = +(d * frame + frame / 2).toFixed(3); inDip = true; } }
  if (!outQuiet) { const d = dip(we - 0.25, Math.min(hi + 0.1, we + 0.3)); if (d != null) { e = +(d * frame + frame / 2).toFixed(3); outDip = true; } }
  return { start: s, end: e, inQuiet, outQuiet, inDip, outDip };
}

// ---- match span edges with the reel's own transcript ----
const normW = (w) => String(w || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '');
const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };

/**
 * The reel re-transcribes the short source file: word timestamps differ from the long clip's transcript, and words may be split/merged differently
 * ("5070" ↔ "50 70"). Finds the span's first/last word in the new transcript by CONTENT (a few words from the long clip's start/end, compared
 * as a space-stripped string), within a ±2 s window around the edge. Returns {from, to} (indices in words) or null (no match).
 * words: [{w, s, e}] of the reel; range: {start, end, head?: [words], tail?: [words]}.
 */
export function alignRange(words, range, { win = 2 } = {}) {
  if (!range || !words?.length) return null;
  const head = normW((range.head || []).join('')).slice(0, 14);
  const tail = normW((range.tail || []).join('')).slice(-14);
  const near = (t) => words.map((w, i) => i).filter((i) => words[i].e >= t - win && words[i].s <= t + win);
  let from = null; let to = null;
  if (head.length >= 2) {
    let best = -1; let bd = Infinity;
    for (const i of near(range.start)) {
      const sc = commonPrefix(normW(words.slice(i, i + 8).map((w) => w.w).join('')), head);
      const d = Math.abs(words[i].s - range.start);
      if (sc > best || (sc === best && d < bd)) { best = sc; bd = d; from = i; }
    }
    if (best < Math.min(4, head.length)) from = null;
  }
  if (tail.length >= 2) {
    let best = -1; let bd = Infinity;
    const rev = (x) => [...x].reverse().join('');
    for (const i of near(range.end)) {
      const sc = commonPrefix(rev(normW(words.slice(Math.max(0, i - 7), i + 1).map((w) => w.w).join(''))), rev(tail));
      const d = Math.abs(words[i].e - range.end);
      if (sc > best || (sc === best && d < bd)) { best = sc; bd = d; to = i; }
    }
    if (best < Math.min(4, tail.length)) to = null;
  }
  // no content match: words whose midpoint is in the span (old way)
  if (from === null) { from = words.findIndex((w) => (w.s + w.e) / 2 >= range.start); if (from < 0) return null; }
  if (to === null) { to = -1; for (let i = words.length - 1; i >= 0; i--) if ((words[i].s + words[i].e) / 2 <= range.end) { to = i; break; } if (to < 0) return null; }
  return from <= to ? { from, to } : null;
}

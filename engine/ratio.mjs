// Aspect ratios shared by both flows (building from templates + video editing). The short edge is always 1080 px, so the font-size rule
// "minimum 28px / primary text ≥ 40px on a 1080 frame" holds for every ratio.
//   9:16 = 1080×1920 (Reels/Shorts/TikTok, default) · 16:9 = 1920×1080 (YouTube) · 4:3 = 1440×1080 · 3:4 = 1080×1440 (feed)
export const RATIOS = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '4:3': { width: 1440, height: 1080 },
  '3:4': { width: 1080, height: 1440 },
};
export const RATIO_IDS = Object.keys(RATIOS);
export const DEFAULT_RATIO = '9:16';

/** "16:9" | "16x9" | "16/9" | "1920x1080" | null -> canonical ratio id; empty -> 9:16; anything else -> throw. */
export function normRatio(v) {
  if (v === undefined || v === null || v === '') return DEFAULT_RATIO;
  const s = String(v).trim().toLowerCase().replace(/\s+/g, '').replace(/[x×/]/, ':');
  if (RATIOS[s]) return s;
  const m = /^(\d{3,4}):(\d{3,4})$/.exec(s);
  if (m) { const r = ratioOfDims(Number(m[1]), Number(m[2])); if (r) return r; }
  throw new Error(`Unsupported aspect ratio: "${v}" (choose ${RATIO_IDS.join(', ')})`);
}
export const isRatio = (v) => Object.prototype.hasOwnProperty.call(RATIOS, v);
/** {width, height} of the ratio. */
export function dimsOf(r) { return { ...RATIOS[isRatio(r) ? r : DEFAULT_RATIO] }; }
/** Exact dimensions of one ratio -> id; no match -> null. */
export function ratioOfDims(w, h) {
  for (const [id, d] of Object.entries(RATIOS)) if (d.width === Number(w) && d.height === Number(h)) return id;
  return null;
}
/** Ratio closest to an arbitrary w×h frame (source clip). */
export function nearestRatio(w, h) {
  const a = w / h;
  let best = DEFAULT_RATIO; let bd = Infinity;
  for (const [id, d] of Object.entries(RATIOS)) { const x = Math.abs(Math.log(a / (d.width / d.height))); if (x < bd) { bd = x; best = id; } }
  return best;
}
export const isLandscape = (r) => { const d = dimsOf(r); return d.width > d.height; };
/**
 * Safe area (portion of the frame) for placing text/graphics. 9:16 stays as before (avoiding the Reels/Shorts/TikTok buttons: 120..960 px
 * horizontally, 10%..80% vertically). Other frames have no button overlay -> even margins ~6% horizontally, 7% on top, with room for subtitles below.
 */
export function safeArea(r) {
  switch (isRatio(r) ? r : DEFAULT_RATIO) {
    case '16:9': return { x0: 0.06, x1: 0.94, y0: 0.07, y1: 0.9 };
    case '4:3': return { x0: 0.06, x1: 0.94, y0: 0.07, y1: 0.9 };
    case '3:4': return { x0: 0.07, x1: 0.93, y0: 0.07, y1: 0.86 };
    default: return { x0: 120 / 1080, x1: 960 / 1080, y0: 0.10, y1: 0.80 };
  }
}

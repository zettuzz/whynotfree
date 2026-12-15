// Validates the "Cut long clip" form (pure, no DOM): long.js uses it to show errors right under the field; edit/test/long-check.mjs tests it directly.
export const YT_RE = /^https?:\/\/(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be)\//i;

/** "12:30", "1:02:03", "75.5" → seconds; invalid → NaN. */
export function parseT(s) {
  const m = /^\s*(?:(\d+):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)\s*$/.exec(s) || /^\s*(\d+(?:\.\d+)?)\s*$/.exec(s);
  if (!m) return NaN;
  if (m.length === 2) return Number(m[1]);
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
}

/**
 * First error of the input form: {field, key} (field = 'path'|'url'|'file'|'min'|'max'|'count', key = i18n string key) or null.
 * Source first, then length, then reel count — the same order as the fields on the page, so focus jumps to the topmost wrong field.
 */
export function checkLongForm({ src, path = '', url = '', file = null, min, max, count }) {
  if (src === 'path' && !String(path).trim()) return { field: 'path', key: 'lg.needPath' };
  if (src === 'url') {
    const u = String(url).trim();
    if (!u) return { field: 'url', key: 'lg.needUrl' };
    if (!YT_RE.test(u)) return { field: 'url', key: 'lg.badUrl' };
  }
  if (src === 'upload' && !file) return { field: 'file', key: 'lg.needFile' };
  const a = Number(min); const b = Number(max);
  if (!Number.isFinite(a) || a < 10 || a > 120) return { field: 'min', key: 'lg.badMin' };
  if (!Number.isFinite(b) || b < 15 || b > 180) return { field: 'max', key: 'lg.badMax' };
  if (!(Math.round(b) > Math.round(a))) return { field: 'max', key: 'lg.badLen' };
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1 || n > 40) return { field: 'count', key: 'lg.badCount' };
  return null;
}

/** Manual add-section fields: {field:'from'|'to', key} or null. */
export function checkAddRange(from, to) {
  const a = parseT(from); const b = parseT(to);
  if (!Number.isFinite(a)) return { field: 'from', key: 'lg.badTime' };
  if (!Number.isFinite(b)) return { field: 'to', key: 'lg.badTime' };
  if (b <= a) return { field: 'to', key: 'lg.badOrder' };
  return null;
}

/** Which field a server error belongs to (so it can be shown under that field). */
export function serverErrField(msg, src) {
  const m = String(msg || '');
  if (/minSec/.test(m)) return 'min';
  if (/maxSec/.test(m)) return 'max';
  if (/\bcount\b/.test(m)) return 'count';
  return src === 'upload' ? 'file' : src;
}

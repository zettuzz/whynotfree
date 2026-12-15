// Numbers in speech: extract every numeric value the speaker ACTUALLY said (digits "12.990.000", "8GB", "6%",
// as well as numbers spoken as words "twelve million nine hundred", "one and a half million", "50 thousand") so graphics never invent numbers,
// and format numbers (1.234.567 · 12,99).

const DIGIT = { 'không': 0, 'một': 1, 'mốt': 1, 'hai': 2, 'ba': 3, 'bốn': 4, 'tư': 4, 'năm': 5, 'lăm': 5, 'nhăm': 5, 'sáu': 6, 'bảy': 7, 'bẩy': 7, 'tám': 8, 'chín': 9 };
const MULT = { 'nghìn': 1e3, 'ngàn': 1e3, 'k': 1e3, 'triệu': 1e6, 'tr': 1e6, 'củ': 1e6, 'tỷ': 1e9, 'tỉ': 1e9 };
const norm = (w) => String(w).toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}%]+|[^\p{L}\p{N}%]+$/gu, '');

/** "12.990.000" → 12990000 · "12,99" → 12.99 · "1.5" → 1.5 · "4060" → 4060. null if not a number. */
export function parseDigits(s) {
  const m = /^(\d{1,3}(?:[.,]\d{3})+|\d+(?:[.,]\d+)?)/.exec(s);
  if (!m) return null;
  const raw = m[1];
  // thousand groups: 12.990.000 / 300.000 / 1.500 (exactly 3 digits after each mark); any other mark is the decimal part
  const v = /^\d{1,3}([.,]\d{3})+$/.test(raw) ? Number(raw.replace(/[.,]/g, '')) : Number(raw.replace(',', '.'));
  return Number.isFinite(v) ? { value: v, rest: s.slice(raw.length) } : null;
}

/**
 * Every numeric value in a word sequence. Returns an array of {value, from, to} (word indices in the input array).
 * Includes: single numbers, numbers with a multiplier (thousand/million/billion/half), numbers spoken as words, and two adjacent numbers joined as digits
 * ("40 60" → 4060, graphics-card names are often split by the speech recogniser).
 */
export function extractNumbers(words) {
  const toks = words.map(norm);
  const out = [];
  const push = (value, from, to) => { if (Number.isFinite(value)) out.push({ value: +value.toPrecision(12), from, to }); };
  let k = 0;
  while (k < toks.length) {
    const t = toks[k];
    const d = parseDigits(t);
    const isWordNum = DIGIT[t] !== undefined || t === 'mười' || t === 'mươi' || t === 'trăm';
    if (!d && !isWordNum) { k++; continue; }
    // một cụm số: chữ số / chữ đọc số / hệ số liền nhau
    // prev: 'digit' (just had a single digit) | 'tens' | 'hundred' | 'mult' | 'linh'
    let total = 0; let cur = 0; let last = 0; let lastMult = 0; let j = k; let any = false; let prev = '';
    for (; j < toks.length; j++) {
      const w = toks[j];
      const dg = parseDigits(w);
      if (dg) {
        if (any && (prev === 'digit' || prev === 'half')) break; // "40 60", "2 năm", "9 rưỡi 98": a new number, not the same group
        push(dg.value, j, j);
        cur += dg.value; last = dg.value; any = true; lastMult = 0; prev = 'digit';
        const unit = norm(dg.rest);
        if (MULT[unit]) { total = total < MULT[unit] ? (total + (cur || 1)) * MULT[unit] : total + (cur || 1) * MULT[unit]; cur = 0; lastMult = MULT[unit]; prev = 'mult'; }
        continue;
      }
      if (DIGIT[w] !== undefined) {
        if (any && (prev === 'digit' || prev === 'half')) break;
        if (w === 'năm' && !any) {
          // "năm" also means "year": at the start it is a number only when followed by mươi/trăm/a multiplier
          const nx = toks[j + 1];
          if (!(nx in MULT || nx === 'mươi' || nx === 'trăm')) break;
        }
        if ((w === 'tư' || w === 'không') && !any) break;
        cur += DIGIT[w]; last = DIGIT[w]; any = true; lastMult = 0; prev = 'digit'; continue;
      }
      if (w === 'mười') { if (any && prev === 'digit') break; cur += 10; last = 10; any = true; lastMult = 0; prev = 'tens'; continue; }
      if (w === 'mươi' && prev === 'digit') { cur = cur - last + last * 10; last *= 10; prev = 'tens'; continue; }
      if (w === 'trăm' && prev === 'digit') { cur = cur - last + last * 100; last *= 100; lastMult = 100; prev = 'hundred'; continue; }
      if ((w === 'linh' || w === 'lẻ') && prev === 'hundred') { prev = 'linh'; continue; }
      if (MULT[w] && any && prev !== 'mult') {
        total = total < MULT[w] ? (total + cur) * MULT[w] : total + cur * MULT[w];
        cur = 0; last = 0; lastMult = MULT[w]; prev = 'mult'; continue;
      }
      if ((w === 'rưỡi' || w === 'rưởi') && lastMult) { total += lastMult / 2; lastMult = 0; prev = 'x'; continue; }
      if ((w === 'rưỡi' || w === 'rưởi') && prev === 'digit') { cur += 0.5; prev = 'half'; continue; } // "9 rưỡi" (million implied)
      break;
    }
    if (any) {
      const v = total + cur;
      push(v, k, Math.max(k, j - 1));
      if (cur && total) push(cur, k, j - 1);
    }
    // 2 adjacent digit numbers → join ("40" "60" → 4060)
    const a = parseDigits(toks[k]); const b = parseDigits(toks[k + 1] || '');
    if (a && b && /^\d+$/.test(toks[k]) && /^\d+$/.test(toks[k + 1])) push(Number(toks[k] + toks[k + 1]), k, k + 1);
    k = Math.max(k + 1, j);
  }
  return out;
}

/** Numbers extracted from one text string (a label, a table cell written by the LLM). */
export const numbersInText = (s) => extractNumbers(String(s).split(/\s+/).filter(Boolean)).map((x) => x.value);

/** Is v "spoken": matches a value in the speech (thousand/million/billion conversions allowed). */
export function spokenMatch(v, spoken) {
  if (!Number.isFinite(v)) return false;
  const eq = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
  for (const s of spoken) {
    if (eq(v, s)) return true;
    for (const m of [1e3, 1e6, 1e9]) if (eq(v * m, s) || eq(v, s * m)) return true;
  }
  return false;
}

/** Formats a number: 12990000 → "12.990.000", 12.99 → "12,99". */
export function fmtVi(v, decimals = null) {
  if (!Number.isFinite(v)) return String(v);
  const dec = decimals ?? (Number.isInteger(v) ? 0 : Math.min(2, (String(v).split('.')[1] || '').length));
  const [i, f] = Math.abs(v).toFixed(dec).split('.');
  return (v < 0 ? '−' : '') + i.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (f ? ',' + f : '');
}

// ---- units attached to numbers ------------------------------------------------------------------------------------------------
// Number graphics must carry the unit the speaker used. Text (normalised, lowercase) → display unit.
const UNITS = new Map([
  ['triệu', 'triệu'], ['tr', 'triệu'], ['củ', 'triệu'], ['nghìn', 'nghìn'], ['ngàn', 'nghìn'], ['k', 'nghìn'], ['tỷ', 'tỷ'], ['tỉ', 'tỷ'],
  ['đ', 'đ'], ['đồng', 'đ'], ['vnđ', 'đ'], ['vnd', 'đ'], ['usd', 'USD'], ['đô', 'USD'], ['$', 'USD'],
  ['%', '%'], ['gb', 'GB'], ['g', 'GB'], ['tb', 'TB'], ['mb', 'MB'], ['ghz', 'GHz'], ['mhz', 'MHz'], ['hz', 'Hz'], ['fps', 'FPS'],
  ['w', 'W'], ['oát', 'W'], ['mah', 'mAh'], ['inch', 'inch'], ['nm', 'nm'], ['bit', 'bit'], ['nhân', 'nhân'], ['luồng', 'luồng'],
  ['năm', 'năm'], ['tháng', 'tháng'], ['tuần', 'tuần'], ['ngày', 'ngày'], ['giờ', 'giờ'], ['phút', 'phút'], ['giây', 'giây'], ['lần', 'lần'], ['độ', '°'],
]);
const normU = (w) => String(w).toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}%$]+|[^\p{L}\p{N}%$]+$/gu, '');
/** Display unit of one word ("triệu", "GB", "%"…) or null. */
export const unitOf = (w) => UNITS.get(normU(w)) ?? null;
/** Normalised unit name (for comparing 2 units). */
export const sameUnit = (a, b) => !!a && !!b && (UNITS.get(normU(a)) ?? normU(a)) === (UNITS.get(normU(b)) ?? normU(b));
const BRIDGE = new Set(['-', '–', '—', 'đến', 'tới', 'hay', 'hoặc', 'và', 'rưỡi', 'rưởi', 'hơn', 'mấy', 'lẻ', 'x']);

/**
 * Đơn vị người nói đặt ngay sau con số ở chữ thứ idx: dính liền ("16GB", "6%"), chữ kế ("30 triệu", "80 phần trăm"),
 * hoặc sau cả một dãy/khoảng số ("22 -23 triệu", "35, 37, 38 triệu"). Trả {unit, at: chỉ số chữ đơn vị} hoặc null.
 */
export function unitAfter(tokens, idx) {
  const t = String(tokens[idx] ?? '');
  const d = parseDigits(normU(t).replace(/^[-–]/, ''));
  if (d && d.rest) { const u = unitOf(d.rest); if (u) return { unit: u, at: idx }; }
  for (let j = idx + 1; j < Math.min(tokens.length, idx + 7); j++) {
    const w = normU(tokens[j]).replace(/^[-–]/, '');
    if (!w && /[-–,]/.test(String(tokens[j]))) continue;
    if (w === 'phần' && normU(tokens[j + 1] || '') === 'trăm') return { unit: '%', at: j + 1 };
    const u = unitOf(w);
    if (u && !(u === 'năm' && DIGIT[normU(tokens[j + 1] || '')] !== undefined)) return { unit: u, at: j };
    const dg = parseDigits(w);
    if (dg && dg.rest) { const u2 = unitOf(dg.rest); if (u2) return { unit: u2, at: j }; }
    if (dg || BRIDGE.has(w) || DIGIT[w] !== undefined || w === 'mươi' || w === 'mười' || w === 'trăm') continue;
    return null;
  }
  return null;
}

const QFILL = new Set(['sát', 'khoảng', 'tầm', 'hơn', 'gần', 'dưới', 'trên', 'cỡ', 'từ', 'đến', 'tới', 'chỉ', 'còn', 'lên', 'xuống', 'giá', 'chừng', 'ngót', 'hay', 'hoặc', 'và', 'rưỡi', '~', '±', '-', '–', '—', '≈']);
/**
 * Is a graphic text cell a quantity (number + qualifier "close to/about/around…" + unit), and does it have a unit yet.
 * "close to 30" → {quantity:true, unit:null} · "35, 37, 38" → quantity · "16GB" → unit GB · "RTX 5070 Ti" → not a quantity.
 */
export function quantityText(text) {
  const toks = String(text).split(/[\s,/]+/).map((x) => x.trim()).filter(Boolean);
  let nums = 0; let unit = null;
  for (let k = 0; k < toks.length; k++) {
    const w = normU(toks[k]).replace(/^[-–~≈]/, '');
    if (!w) continue;
    const d = parseDigits(w);
    if (d) { nums++; if (d.rest) { const u = unitOf(d.rest); if (!u && !/^[-–]\d/.test(d.rest)) return { quantity: false, unit: null }; unit = unit || u; } continue; }
    if (w === 'phần' && normU(toks[k + 1] || '') === 'trăm') { unit = unit || '%'; k++; continue; }
    const u = unitOf(w);
    if (u && nums) { unit = unit || u; continue; }
    if (QFILL.has(w)) continue;
    return { quantity: false, unit: null };
  }
  return { quantity: nums > 0, unit };
}

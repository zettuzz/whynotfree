// Main subtitles: one transparent HyperFrames scene (text only), rendered to WebM VP9 with alpha,
// then ffmpeg overlays it on the background video. Fonts come from engine/fonts (WhynotFree fonts.css).
// Word timestamps are converted from source to output seconds via the EDL's keep[] — same card-splitting rules as the draft subtitles (lumedit.py).
// With a hook line (edl.hook) output = [hook] + keep: timelineOf(edl) shifts every timestamp; if the hook repeats, its words
// show twice (at the clip start and the old spot). Every text animation is a function of t − c.start (pure render(t), gsap seek).
import fs from 'node:fs';
import path from 'node:path';
import { syncLib, runHF } from '../engine/lib.mjs';
import { toOutputNearest, outputDuration, timelineOf, SAFE, OUT, frameCy, captionFloor } from './edl.mjs';
import { graphicsScene, GFX_RUNTIME } from './graphics.mjs';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Groups words into cards (same rules as caption_cards in edit/py/lumedit.py). */
function groupWords(words, maxWords) {
  const groups = []; let cur = [];
  words.forEach((w, n) => {
    cur.push(w);
    const nx = words[n + 1];
    const ends = /[.?!,:;…]$/.test(w.w.trim());
    const gap = nx ? nx.start - w.end : 99;
    if (cur.length >= maxWords || ends || gap > 0.45 || !nx) { groups.push(cur); cur = []; }
  });
  return groups;
}

/** Same rules as caption_cards in edit/py/lumedit.py. */
export function captionCards(edl) {
  const cap = edl.captions; const tl = timelineOf(edl); const H = edl.hook;
  // manual subtitles (output seconds, edit/manual.mjs): use the user's lines as is, only check they do not overlap
  if (cap.lines) {
    const cards = cap.lines.map((l) => ({ start: l.start, end: l.end, words: l.words.map((w) => ({ w: w.w, i: -1, o: w.o, hl: w.hi })), wordOut: l.words.map((w) => Math.max(l.start, w.o)) }));
    const bad = cardOverlaps(cards);
    if (bad.length) throw new Error('manual subtitle lines overlap: ' + bad.join('; '));
    return cards;
  }
  // each word carries its own output second (o): a repeated hook word has 2 spots in the output
  const mk = (ws, map) => groupWords(ws, cap.maxWords).map((g) => ({ words: g.map((w) => ({ ...w, o: map(w.start) })), start: map(g[0].start), end: map(g[g.length - 1].end) }));
  const cards = mk(cap.words, (t) => toOutputNearest(tl, t)).sort((a, b) => a.start - b.start);
  if (!H) return finishCards(cards, tl);
  // with a hook line: its cards (0 … hookDur) and the rest are built separately so hook cards never stretch across the seam
  const hd = H.end - H.start;
  const inH = H.repeat ? cap.words.filter((w) => (w.start + w.end) / 2 >= H.start && (w.start + w.end) / 2 <= H.end) : [];
  const head = H.repeat ? mk(inH, (t) => Math.min(hd, Math.max(0, t - H.start))) : cards.filter((c) => c.start < hd - 1e-6);
  const rest = cards.filter((c) => c.start >= hd - 1e-6);
  for (const c of head) c.end = Math.min(c.end, hd);
  const a = head.length ? finishCards(head, tl) : [];
  for (const c of a) c.end = Math.min(c.end, hd);
  return a.concat(rest.length ? finishCards(rest, tl) : []);
}

export const MIN_CARD = 0.25;   // a word card shows at least this long (if the next card is not there yet)
export const MERGE_BELOW = 0.1; // a card squeezed shorter than this (very fast speech) merges into the next one

/**
 * Timing rules for subtitle cards (same as caption_cards in lumedit.py):
 * join gaps < 0.4 s; stretch to at least MIN_CARD; NEVER overlap the next card (end clipped to the next start);
 * a card still < MERGE_BELOW merges its words into the next one. Old bug: the 0.25 s minimum stretch ran AFTER the gap join, so
 * "TEA" (0.22 s) overlapped "MILK" — 2 cards shown in the same place at once.
 */
export function finishCards(cards, keep) {
  for (let k = 0; k + 1 < cards.length; k++) {
    const gap = cards[k + 1].start - cards[k].end;
    if (gap >= 0 && gap < 0.4) cards[k].end = cards[k + 1].start;
  }
  for (const c of cards) c.end = Math.max(c.end, c.start + MIN_CARD);
  for (let k = 0; k + 1 < cards.length; k++) cards[k].end = Math.min(cards[k].end, cards[k + 1].start);
  const out = [];
  for (let k = 0; k < cards.length; k++) {
    const c = cards[k]; const nx = cards[k + 1];
    if (nx && c.end - c.start < MERGE_BELOW) { nx.words = c.words.concat(nx.words); nx.start = c.start; continue; }
    out.push(c);
  }
  for (const c of out) c.wordOut = c.words.map((w) => Math.max(c.start, w.o ?? toOutputNearest(keep, w.start)));
  const bad = cardOverlaps(out);
  if (bad.length) throw new Error('subtitle cards overlap: ' + bad.join('; '));
  return out;
}

/** Validation rule: never 2 subtitle cards at once (all cards share one position). Returns the list of errors. */
export function cardOverlaps(cards) {
  const errs = [];
  for (let k = 0; k + 1 < cards.length; k++) {
    if (cards[k].end > cards[k + 1].start + 1e-6) errs.push(`"${cards[k].words.map((w) => w.w).join(' ')}" (${cards[k].start.toFixed(2)}–${cards[k].end.toFixed(2)} s) overlaps "${cards[k + 1].words.map((w) => w.w).join(' ')}" (from ${cards[k + 1].start.toFixed(2)} s)`);
    if (cards[k].end <= cards[k].start) errs.push(`nhóm ${k} dài 0 s`);
  }
  return errs;
}

// Keys: font, weight, size (px), upper, color, hi (highlight/karaoke), karaoke, cy (line centre, frame fraction),
// enter (fade | pop | pop-soft | slide-left | typewriter | ticker | slam | fade-slow),
// stroke (px outline, default 10 uppercase / 8), shadow (CSS text-shadow), box (news ticker), quote (quote card).
// Copied from the "look" block of edit-styles/<id>.md.
export const LOOKS = {
  'sach-gon': { font: "'Be Vietnam Pro'", weight: 800, size: 76, upper: false, color: '#FFFFFF', hi: '#FCE802', karaoke: false, cy: 0.70, enter: 'fade' },
  'thong-tin-do-hoa': { font: "'Be Vietnam Pro'", weight: 800, size: 68, upper: false, color: '#FFFFFF', hi: '#FCE802', karaoke: false, cy: 0.745, enter: 'pop-soft' },
  'phu-de-nay-mau': { font: "'Anton'", weight: 400, size: 150, upper: true, color: '#FFFFFF', hi: '#FCE802', karaoke: true, cy: 0.58, enter: 'pop' },
  'podcast-trich-doan': { font: "'Montserrat'", weight: 800, size: 96, upper: false, color: '#FFFFFF', hi: '#FF8A3D', karaoke: false, cy: 0.56, enter: 'fade' },
  'ke-chuyen': { font: "'Nunito'", weight: 800, size: 80, upper: false, color: '#FFFFFF', hi: '#7CF0C8', karaoke: true, cy: 0.66, enter: 'pop-soft' },
  'top-danh-sach': { font: "'Bungee'", weight: 400, size: 78, upper: true, color: '#FFFFFF', hi: '#FF2E93', karaoke: false, cy: 0.74, enter: 'slide-left' },
  'review-san-pham': { font: "'Oswald'", weight: 700, size: 88, upper: true, color: '#FFFFFF', hi: '#A78BFA', karaoke: false, cy: 0.77, enter: 'pop-soft' },
  'huong-dan-buoc': { font: "'Space Grotesk'", weight: 700, size: 70, upper: false, color: '#FFFFFF', hi: '#5EA2FF', karaoke: false, cy: 0.72, enter: 'typewriter' },
  'ban-tin-nhanh': {
    font: "'Barlow Condensed'", weight: 700, size: 64, upper: true, color: '#FFFFFF', hi: '#00E5FF', karaoke: false, cy: 0.775, enter: 'ticker',
    box: { bg: '#0B1E3F', full: true, align: 'left', stroke: 0, tag: 'TIN NÓNG', tagBg: '#E8202A' },
  },
  'quan-diem-gat': { font: "'Alfa Slab One'", weight: 400, size: 104, upper: true, color: '#FFFFFF', hi: '#FF1F1F', karaoke: true, cy: 0.50, enter: 'slam' },
  'chot-don-livestream': { font: "'Baloo 2'", weight: 800, size: 96, upper: false, color: '#FFFFFF', hi: '#FFB020', karaoke: false, cy: 0.62, enter: 'pop' },
  'vlog-nhe': { font: "'Patrick Hand'", weight: 400, size: 60, upper: false, color: '#FFFDF7', hi: '#F5C6A5', karaoke: false, cy: 0.77, enter: 'fade-slow', stroke: 3, shadow: '0 3px 10px rgba(0,0,0,.45)' },
  'meo-15s': { font: "'Bangers'", weight: 400, size: 128, upper: true, color: '#FFFFFF', hi: '#00FF87', karaoke: false, cy: 0.64, enter: 'pop' },
  'cau-noi-hay': {
    font: "'Lora'", weight: 600, size: 66, upper: false, color: '#F5F1E8', hi: '#D4AF37', karaoke: false, cy: 0.74, enter: 'fade-slow',
    quote: { font: "'Playfair Display'", weight: 700, italic: true, size: 88, cy: 0.48, color: '#F5F1E8', marks: '#D4AF37', dimTo: 0.35, blurPx: 8, dimIn: 0.8, wordStagger: 0.12 },
  },
};
export const lookOf = (captionStyle) => LOOKS[captionStyle] || LOOKS['sach-gon'];

// news ticker: tag cell on the left, text left-aligned after the tag, the whole bar 1.5 em tall at cy
const TICKER = { tagX: 60, tagPad: 22, tagEm: 0.62, gap: 24, get right() { return Math.round(SAFE.x1 * OUT.width); } }; // right edge follows the current frame
const tickerTagW = (look) => Math.round([...look.box.tag].length * 0.56 * look.size * TICKER.tagEm + 2 * TICKER.tagPad);

/** Top edge (px) of this look's subtitle line — graphics are placed above it. */
export function captionTop(captionStyle) {
  const look = lookOf(captionStyle);
  if (look.enter === 'ticker') return Math.round(frameCy(look.cy) * OUT.height - 0.75 * look.size) - 8;
  return Math.round(frameCy(look.cy) * OUT.height - 0.6 * look.size * 1.18) - 8;
}

/** Font size for the wrapping text block: shrink until the estimated line count ≤ maxLines (estimated from the average character width). */
export function fitBlock(text, widthPx, max, { maxLines = 4, em = 0.5, min = 40 } = {}) {
  const n = [...text].length;
  let size = max;
  while (size > min && Math.ceil((n * em * size * 1.1) / widthPx) > maxLines) size -= 2;
  return size;
}

/** Hook text: "*3 SECONDS* TO DONE" → [{t, hi}] (words inside *…* are highlighted). */
export function hookTextParts(text) {
  const parts = []; const re = /\*([^*]+)\*|([^*]+)/g; let m;
  while ((m = re.exec(String(text)))) { if (m[1]) parts.push({ t: m[1], hi: true }); else if (m[2]) parts.push({ t: m[2], hi: false }); }
  return parts;
}

/** Quote range in the output: {q0, q1, end, words:[{w, i, o}]} or null. */
export function quoteSpan(edl, dur) {
  const q = edl.quote; if (!q) return null;
  const look = lookOf(edl.captions.style).quote || LOOKS['cau-noi-hay'].quote;
  const tl = timelineOf(edl);
  const q0 = toOutputNearest(tl, q.start); const q1 = toOutputNearest(tl, q.end);
  const hold = q1 >= dur - 2.0; // the closing line is at the end: hold it until the clip ends
  const end = hold ? dur : Math.min(dur, q1 + 0.8);
  let last = -Infinity;
  const words = edl.captions.words.filter((w) => (w.start + w.end) / 2 >= q.start - 1e-6 && (w.start + w.end) / 2 <= q.end + 1e-6).map((w) => {
    const o = Math.max(q0, toOutputNearest(tl, w.start), last + look.wordStagger); last = o;
    return { w: w.w, i: w.i, o };
  });
  return { q0, q1, end, hold, words };
}

/**
 * Writes the scene into sceneDir. Returns {duration, cards, graphics, box}.
 * opts.captions=false: graphics layer only (draft: subtitles already drawn by PIL in the background). opts.accent: graphics accent colour.
 * opts.style: the style card (hook text hook.text, step bar graphics.stepTracker).
 */
export function writeCaptionScene(edl, sceneDir, { captions = true, accent, style = null } = {}) {
  const look = lookOf(edl.captions.style);
  const tlk = timelineOf(edl);
  const dur = Math.max(1 / OUT.fps, Math.round(outputDuration(tlk) * OUT.fps) / OUT.fps);
  let cards = captions && edl.captions.words.length ? captionCards(edl) : [];
  const gfx = (edl.graphics || []).length ? graphicsScene(edl, { accent: accent || look.hi, stepTracker: !!style?.graphics?.stepTracker, dur }) : null;
  const hiSet = new Set(edl.captions.hiOff ? [] : edl.captions.highlights);
  // highlights: manual lines carry their own hl flag; with highlights off (hiOff) nothing is highlighted
  const hi = { has: (i, wd) => !edl.captions.hiOff && (wd?.hl ?? hiSet.has(i)) };
  const x0 = Math.round(SAFE.x0 * OUT.width); const w = Math.round((SAFE.x1 - SAFE.x0) * OUT.width);
  const cy = Math.round(frameCy(look.cy) * OUT.height); const yMax = Math.round(captionFloor() * OUT.height); // cy theo khung (edl.mjs frameCy)

  // quote: normal subtitles are off during it
  const qs = captions ? quoteSpan(edl, dur) : null;
  if (qs) {
    cards = cards.filter((c) => !(c.start >= qs.q0 - 1e-3 && c.start < qs.end));
    for (const c of cards) if (c.start < qs.q0 && c.end > qs.q0) c.end = qs.q0;
  }
  const ticker = look.enter === 'ticker' && look.box;
  const tagW = ticker ? tickerTagW(look) : 0;
  const tkLeft = TICKER.tagX + tagW + TICKER.gap; const tkW = TICKER.right - tkLeft;
  const stroke = look.box ? (look.box.stroke ?? 0) : (look.stroke ?? (look.upper ? 10 : 8));
  const shadow = look.shadow || (ticker ? 'none' : '0 6px 18px rgba(0,0,0,.55)');

  const cardHtml = cards.map((c, ci) => {
    // trailing , . ; : are not shown in subtitles (? ! … are kept)
    const text = c.words.map((wd) => { const t = wd.w.replace(/[,.;:]+$/u, '') || wd.w; return look.upper ? t.toUpperCase() : t; });
    let size;
    if (ticker) {
      // news ticker: 1 line, sized to the width left after the tag cell (Barlow Condensed ~0.46 em per uppercase char)
      const n = text.join(' ').length;
      size = Math.max(34, Math.min(look.size, Math.floor(tkW / (n * 0.46 + 0.4))));
    } else {
      // a one-long-word card shrinks to fit the safe area (Anton ~0.48 em per uppercase char)
      const longest = Math.max(...text.map((t) => t.length));
      size = c.words.length === 1 ? Math.min(look.size, Math.floor(w / (longest * 0.5 + 0.5))) : look.size;
    }
    const inner = (t) => (look.enter === 'typewriter' ? [...t].map((ch) => `<i class="ch">${esc(ch)}</i>`).join('') : esc(t));
    const spans = c.words.map((wd, k) => `<span class="w${hi.has(wd.i, wd) ? ' hi' : ''}" id="c${ci}w${k}">${inner(text[k])}</span>`).join(' ');
    return `<div class="card${ticker ? ' tk' : ''}" id="c${ci}" style="font-size:${size}px">${spans}</div>`;
  });
  const html = cardHtml.join('\n  ');

  // news ticker: each sentence (cards chained up to a sentence end / silence > 0.5 s) is one slide-in pass
  const runs = [];
  if (ticker) {
    cards.forEach((c, ci) => {
      const prev = cards[ci - 1];
      const brk = !prev || /[.?!…]$/.test(prev.words[prev.words.length - 1].w.trim()) || c.start - prev.end > 0.5;
      if (brk) runs.push({ first: ci, start: c.start, end: c.end }); else runs[runs.length - 1].end = c.end;
    });
  }
  const firstOfRun = new Set(runs.map((r) => r.first));

  const timeline = cards.map((c, ci) => {
    const t0 = c.start.toFixed(3);
    const lines = [`tl.set('#c${ci}', {autoAlpha: 1}, ${t0});`];
    switch (look.enter) {
      case 'pop': lines.push(`tl.fromTo('#c${ci}', {scale: 0.55}, {scale: 1, duration: 0.18, ease: 'back.out(3)'}, ${t0});`); break;
      case 'pop-soft': lines.push(`tl.fromTo('#c${ci}', {scale: 0.86, opacity: 0}, {scale: 1, opacity: 1, duration: 0.14, ease: 'back.out(2.2)'}, ${t0});`); break;
      case 'slide-left': lines.push(`tl.fromTo('#c${ci}', {x: 80, opacity: 0}, {x: 0, opacity: 1, duration: 0.16, ease: 'power3.out'}, ${t0});`); break;
      case 'slam': {
        lines.push(`tl.fromTo('#c${ci}', {scale: 1.6, opacity: 0.4}, {scale: 1, opacity: 1, duration: 0.12, ease: 'power4.in'}, ${t0});`);
        [6, -6, 6, 0].forEach((x, k) => lines.push(`tl.to('#c${ci}', {x: ${x}, duration: 0.025, ease: 'none'}, ${(c.start + 0.12 + k * 0.025).toFixed(3)});`));
        break;
      }
      case 'fade-slow': {
        lines.push(`tl.fromTo('#c${ci}', {opacity: 0}, {opacity: 1, duration: 0.3, ease: 'power1.out'}, ${t0});`);
        const nx = cards[ci + 1];
        if ((!nx || nx.start - c.end >= 0.3) && c.end - c.start > 0.55) lines.push(`tl.to('#c${ci}', {opacity: 0, duration: 0.25, ease: 'power1.in'}, ${(c.end - 0.25).toFixed(3)});`);
        break;
      }
      case 'typewriter': {
        // character k appears at c.start + k × min(0.035, (end − start) × 0.6 / char count)
        const n = c.words.reduce((s, wd) => s + [...(wd.w.replace(/[,.;:]+$/u, '') || wd.w)].length, 0);
        const stepS = Math.min(0.035, ((c.end - c.start) * 0.6) / Math.max(1, n));
        lines.push(`tl.set('#c${ci} .ch', {opacity: 0}, ${t0});`);
        lines.push(`gsap.utils.toArray('#c${ci} .ch').forEach(function (el, k) { tl.set(el, {opacity: 1}, ${t0} + k * ${stepS.toFixed(4)}); });`);
        break;
      }
      case 'ticker': {
        if (!firstOfRun.has(ci)) lines.push(`tl.fromTo('#c${ci}', {opacity: 0}, {opacity: 1, duration: 0.08, ease: 'none'}, ${t0});`);
        break;
      }
      default: lines.push(`tl.fromTo('#c${ci}', {y: 18, opacity: 0}, {y: 0, opacity: 1, duration: 0.12, ease: 'power2.out'}, ${t0});`);
    }
    if (look.karaoke && c.words.length > 1) {
      c.words.forEach((wd, k) => {
        const a = c.wordOut[k]; const b = k + 1 < c.words.length ? c.wordOut[k + 1] : c.end;
        lines.push(`tl.set('#c${ci}w${k}', {color: '${look.hi}'}, ${a.toFixed(3)}); tl.set('#c${ci}w${k}', {color: '${hi.has(wd.i, wd) ? look.hi : look.color}'}, ${b.toFixed(3)});`);
      });
    }
    lines.push(`tl.set('#c${ci}', {autoAlpha: 0}, ${c.end.toFixed(3)});`);
    return lines.join(' ');
  });
  runs.forEach((r, k) => {
    timeline.push(`tl.set('#tbar', {autoAlpha: 1}, ${r.start.toFixed(3)}); tl.fromTo('#tbar', {x: -${OUT.width}}, {x: 0, duration: 0.2, ease: 'power3.out'}, ${r.start.toFixed(3)});`);
    const nx = runs[k + 1];
    if (!nx || nx.start > r.end + 0.02) timeline.push(`tl.set('#tbar', {autoAlpha: 0}, ${r.end.toFixed(3)});`);
  });

  // big quote in the middle of the frame
  let quoteHtml = ''; let quoteCss = '';
  if (qs && qs.words.length) {
    const q = look.quote || LOOKS['cau-noi-hay'].quote;
    const text = qs.words.map((x) => x.w).join(' ');
    const qsize = fitBlock(`“${text}”`, w, q.size, { maxLines: 4, em: 0.5, min: 44 });
    quoteHtml = `<div id="quote" style="font-size:${qsize}px"><span class="qm" id="qmo">“</span>${qs.words.map((x, k) => `<span class="qw${hi.has(x.i) ? ' hi' : ''}" id="qw${k}">${esc(x.w)}</span>`).join(' ')}<span class="qm" id="qmc">”</span></div>`;
    quoteCss = `
  #quote { position:absolute; left:${x0}px; width:${w}px; top:${Math.round(q.cy * OUT.height)}px; transform:translateY(-50%); text-align:center; line-height:1.25;
           font-family:${q.font}, serif; font-weight:${q.weight}; font-style:${q.italic ? 'italic' : 'normal'}; color:${q.color};
           text-shadow:0 4px 24px rgba(0,0,0,.6); visibility:hidden; opacity:0; }
  #quote .qw { display:inline-block; opacity:0; }
  #quote .qw.hi { color:${q.marks}; }
  #quote .qm { color:${q.marks}; font-size:1.3em; line-height:0; opacity:0; padding:0 .06em; }`;
    timeline.push(`tl.set('#quote', {autoAlpha: 1}, ${qs.q0.toFixed(3)}); tl.to('#qmo', {opacity: 1, duration: 0.3}, ${qs.q0.toFixed(3)});`);
    qs.words.forEach((x, k) => timeline.push(`tl.fromTo('#qw${k}', {opacity: 0, y: 14}, {opacity: 1, y: 0, duration: 0.2, ease: 'power2.out'}, ${x.o.toFixed(3)});`));
    const lastO = qs.words[qs.words.length - 1].o;
    timeline.push(`tl.to('#qmc', {opacity: 1, duration: 0.3}, ${(lastO + 0.15).toFixed(3)});`);
    if (!qs.hold) timeline.push(`tl.to('#quote', {opacity: 0, duration: 0.3}, ${Math.max(lastO + 0.4, qs.end - 0.3).toFixed(3)}); tl.set('#quote', {autoAlpha: 0}, ${qs.end.toFixed(3)});`);
  }

  // big hook text 0 → until (meo-15s style)
  let hookHtml = ''; let hookCss = '';
  if (captions && edl.hookText) {
    const ht = { font: "'Bangers'", size: 150, cy: 0.22, color: '#FFFFFF', hi: look.hi, ...(style?.hook?.text || {}) };
    const parts = hookTextParts(edl.hookText.text.toUpperCase());
    const plain = parts.map((p) => p.t).join('');
    const hsize = fitBlock(plain, w, ht.size, { maxLines: 2, em: 0.46, min: 70 });
    hookHtml = `<div id="hooktext" style="font-size:${hsize}px">${parts.map((p) => `<span${p.hi ? ' class="hi"' : ''}>${esc(p.t)}</span>`).join('')}</div>`;
    hookCss = `
  #hooktext { position:absolute; left:${x0}px; width:${w}px; top:${Math.round(ht.cy * OUT.height)}px; margin-top:-0.55em; text-align:center; line-height:1.05;
              font-family:${ht.font}, sans-serif; color:${ht.color}; -webkit-text-stroke:12px #000; paint-order:stroke fill;
              text-shadow:0 8px 24px rgba(0,0,0,.55); transform-origin:50% 50%; visibility:hidden; opacity:0; }
  #hooktext .hi { color:${ht.hi}; }`;
    const until = Math.min(edl.hookText.until, dur);
    timeline.push(`tl.set('#hooktext', {autoAlpha: 1}, 0); tl.fromTo('#hooktext', {scale: 0.4, rotation: -4}, {scale: 1, rotation: -2, duration: 0.3, ease: 'back.out(2.6)'}, 0); tl.to('#hooktext', {opacity: 0, scale: 1.08, duration: 0.18}, ${Math.max(0.35, until - 0.18).toFixed(3)}); tl.set('#hooktext', {autoAlpha: 0}, ${until.toFixed(3)});`);
  }

  const tickerHtml = ticker ? `<div id="tbar"><div class="tag">${esc(look.box.tag)}</div>\n  ${html}\n  </div>` : '';
  const tickerCss = ticker ? `
  #tbar { position:absolute; left:0; width:${OUT.width}px; top:${cy}px; height:${Math.round(1.5 * look.size)}px; margin-top:-${Math.round(0.75 * look.size)}px;
          background:${look.box.bg}; visibility:hidden; opacity:0; box-shadow:0 10px 30px rgba(0,0,0,.35); }
  #tbar .tag { position:absolute; left:${TICKER.tagX}px; top:0; height:100%; width:${tagW}px; box-sizing:border-box; padding:0 ${TICKER.tagPad}px; background:${look.box.tagBg};
               color:#fff; font-family:${look.font}, sans-serif; font-weight:800; font-size:${Math.round(look.size * TICKER.tagEm)}px; line-height:${Math.round(1.5 * look.size)}px; letter-spacing:.04em; white-space:nowrap; text-align:center; }
  #tbar .card.tk { left:${tkLeft}px; width:${tkW}px; top:0; margin-top:0; height:100%; line-height:${Math.round(1.5 * look.size)}px; text-align:left; white-space:nowrap; max-height:none; overflow:hidden; }` : '';

  const doc = `<!doctype html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${OUT.width}, height=${OUT.height}" />
<link rel="stylesheet" href="./lib/fonts/fonts.css" />
<script src="./lib/vendor/gsap.min.js"></script>
<style>
  html, body { margin:0; width:${OUT.width}px; height:${OUT.height}px; overflow:hidden; background:transparent; }
  #root { position:relative; width:${OUT.width}px; height:${OUT.height}px; overflow:hidden; background:transparent; }
  .card { position:absolute; left:${x0}px; width:${w}px; top:${cy}px; transform-origin:50% 50%;
          margin-top:-0.6em; text-align:center; line-height:1.18; visibility:hidden; opacity:0;
          font-family:${look.font}, sans-serif; font-weight:${look.weight}; color:${look.color};
          -webkit-text-stroke: ${stroke}px #000; paint-order: stroke fill;
          text-shadow: ${shadow}; max-height:${yMax - cy}px; }
  .card .w { display:inline-block; }
  .card .ch { font-style:normal; }
  .card .hi { color:${look.hi}; }${tickerCss}${quoteCss}${hookCss}${gfx ? gfx.css : ''}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${dur.toFixed(3)}" data-fps="${OUT.fps}" data-width="${OUT.width}" data-height="${OUT.height}">
  ${gfx ? gfx.html : ''}
  ${ticker ? tickerHtml : html}
  ${quoteHtml}
  ${hookHtml}
</div>
${gfx ? `<script src="./lib/runtime/scene.js"></script>
<script>
  const tl = gsap.timeline({ paused: true });
  tl.set({}, {}, ${dur.toFixed(3)});
  ${timeline.join('\n  ')}
  const G = ${JSON.stringify(gfx.data)};
  const S = ${JSON.stringify(gfx.steps || null)};
  ${GFX_RUNTIME}
  VideoScene.define({ duration: ${dur.toFixed(3)}, fps: ${OUT.fps}, width: ${OUT.width}, height: ${OUT.height},
    render(t) { tl.seek(t, false); gfxRender(t, G); stepsRender(t, S); } });
</script>` : `<script>
  const tl = gsap.timeline({ paused: true });
  tl.set({}, {}, ${dur.toFixed(3)});
  ${timeline.join('\n  ')}
  window.__timelines = window.__timelines || {};
  window.__timelines.main = tl;
</script>`}
</body>
</html>
`;
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.writeFileSync(path.join(sceneDir, 'index.html'), doc);
  syncLib(sceneDir);
  // to re-render ranges (only changed cards): each card's key = its HTML + timeline commands (positional ids dropped)
  const noId = (x) => x.replace(/ id="c\d+(w\d+)?"/g, '').replace(/#c\d+(w\d+)?/g, '#c');
  const cardsMeta = cards.map((c, ci) => ({ s: +c.start.toFixed(3), e: +c.end.toFixed(3), k: noId(cardHtml[ci]) + '|' + noId(timeline[ci] || '') }));
  const global = JSON.stringify([edl.captions.style, look, quoteHtml, hookHtml, gfx ? gfx.html : null, gfx ? gfx.data : null, !!ticker, dur]);
  return { duration: dur, cards: cards.length, graphics: (edl.graphics || []).length, box: { x0, x1: x0 + w, cy, yMax }, quote: !!qs, hookText: !!hookHtml, ticker: !!ticker, cardsMeta, global };
}

/**
 * HyperFrames scene of ONE graphic, exactly as long as it shows [from, from + dur) output seconds (the graphics layer is separate from
 * the subtitle layer: editing one graphic's text/number/time re-renders only its few seconds). render(t) = gfxRender(from + t) — same HTML/CSS/
 * runtime as the combined scene, so the picture is identical. gsap is included so scene.js can register window.__timelines.main (without it HyperFrames waits
 * 45 s before capturing).
 */
export function writeGraphicScene(edl, g, sceneDir, { accent, from, dur }) {
  const look = lookOf(edl.captions.style);
  const total = outputDuration(timelineOf(edl));
  const gfx = graphicsScene({ ...edl, graphics: [JSON.parse(JSON.stringify(g))] }, { accent: accent || look.hi, stepTracker: false, dur: total });
  const d = Math.max(1 / OUT.fps, Math.round(dur * OUT.fps) / OUT.fps);
  const doc = `<!doctype html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${OUT.width}, height=${OUT.height}" />
<link rel="stylesheet" href="./lib/fonts/fonts.css" />
<script src="./lib/vendor/gsap.min.js"></script>
<style>
  html, body { margin:0; width:${OUT.width}px; height:${OUT.height}px; overflow:hidden; background:transparent; }
  #root { position:relative; width:${OUT.width}px; height:${OUT.height}px; overflow:hidden; background:transparent; }${gfx.css}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${d.toFixed(3)}" data-fps="${OUT.fps}" data-width="${OUT.width}" data-height="${OUT.height}">
  ${gfx.html}
</div>
<script src="./lib/runtime/scene.js"></script>
<script>
  const G = ${JSON.stringify(gfx.data)};
  const S = null;
  ${GFX_RUNTIME}
  VideoScene.define({ duration: ${d.toFixed(3)}, fps: ${OUT.fps}, width: ${OUT.width}, height: ${OUT.height},
    render(t) { gfxRender(${from.toFixed(3)} + t, G); } });
</script>
</body>
</html>
`;
  fs.mkdirSync(sceneDir, { recursive: true });
  fs.writeFileSync(path.join(sceneDir, 'index.html'), doc);
  syncLib(sceneDir);
  return { duration: d };
}

// Format of the transparent text layer (HyperFrames → ffmpeg overlays it on the background). WHYNOTFREE_CAPTION_LAYER=png|webm|webm-fast|mov.
// Measured on a 32 s text layer (967 frames) on a 20-thread machine + RTX 3070 Ti, HF render / size / mux (overlay + NVENC):
//   webm VP9 alpha 63.7 s / 0.9 MB / 5.7 s · webm --vp9-cpu-used 8 64.5 s (no faster: the bottleneck is frame capture, not VP9)
//   mov ProRes 4444 55.7 s / 87 MB / 6.3 s · png (RGBA PNG sequence, no video encoding) 45.3 s / 33 MB / 5.9 s → png by default.
// Alpha: PNG is lossless (VP9 alpha is lossy), the png and webm muxes look the same (SSIM 0.995, differing on fading text frames).
export const LAYERS = {
  webm: { name: 'webm', file: 'captions.webm', hf: ['--format', 'webm'], input: ['-c:v', 'libvpx-vp9'] },
  'webm-fast': { name: 'webm-fast', file: 'captions.webm', hf: ['--format', 'webm', '--vp9-cpu-used', '8'], input: ['-c:v', 'libvpx-vp9'] },
  png: { name: 'png', file: 'captions-png', hf: ['--format', 'png-sequence'], input: null },
  mov: { name: 'mov', file: 'captions.mov', hf: ['--format', 'mov'], input: [] },
};
export const LAYER = LAYERS[String(process.env.WHYNOTFREE_CAPTION_LAYER || '').trim().toLowerCase()] || LAYERS.png;

/** ffmpeg arguments reading the text layer (PNG sequence: file name pattern + first frame number). */
export function layerInput(layer, file) {
  if (layer.input) return [...layer.input, '-i', file];
  const files = fs.readdirSync(file).filter((f) => /\.png$/i.test(f)).sort();
  const m = /^(.*?)(\d+)(\.png)$/i.exec(files[0] || '');
  if (!m) throw new Error('empty PNG text layer: ' + file);
  return ['-framerate', String(OUT.fps), '-start_number', String(Number(m[2])), '-i', path.join(file, `${m[1]}%0${m[2].length}d${m[3]}`)];
}

/** Renders the transparent text layer (LAYER format: WebM VP9 alpha / PNG sequence / ProRes 4444). */
export async function renderCaptionLayer(sceneDir, outWebm, { log = console.log, onPct, format = LAYER.hf } = {}) {
  let last = -1;
  const r = await runHF(['render', sceneDir, '-o', outWebm, ...format, '-f', String(OUT.fps), '-q', 'looks', '--quiet'], {
    onLine: (l) => {
      const m = /^@hf-progress (.*)$/.exec(l);
      if (m) { try { const p = JSON.parse(m[1]); onPct?.(p.pct); const b = Math.floor(p.pct / 20) * 20; if (b !== last) { last = b; log(`HyperFrames subtitles ${p.pct}% ${p.code}`); } } catch { /* ignore */ } }
    },
  });
  if (r.code !== 0 || !fs.existsSync(outWebm)) throw new Error('HyperFrames subtitle render failed: ' + r.out.trim().split(/\r?\n/).slice(-5).join(' | '));
  return outWebm;
}

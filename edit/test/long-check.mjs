#!/usr/bin/env node
// Checks pure functions of "long clip cutting" (no GPU/LLM needed): merging block words, sentence splitting, chunking, map/rank result checks,
// dedupe, edge snapping by word, treatment decisions, applying to the EDL, YouTube links.
//   node edit/test/long-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { mergeParts, toSentences, chunkSentences, checkMap, dedupe, checkRank, snapEdges, wordAtStart, wordAtEnd, buildMapPrompt, sentOfWord, LEAD, TAIL, gapPad, leadIn, pickTop, MAX_SPAN } from '../long-select.mjs';
import { visualWindow, decideTreat, effectiveTreat, applyTreat, alignRange, refineEdges, frameLevels } from '../long-treat.mjs';
import { parseYouTubeUrl, estimateBytes, needBytesFor } from '../ytdlp.mjs';
import { parseLongParams, localVideoPath, patchCandidate, sumUsage, buildResult, LONGS, newLongId, readLong } from '../long.mjs';
import { longInputFromJson, longInputFromForm, readJsonLimited } from '../long-http.mjs';
import { apiBrokenNow, markApiBroken, resetApiBroken, API_BROKEN_TTL } from '../llm-text.mjs';
import { checkLongForm, checkAddRange, serverErrField } from '../../server/public/studio/long-form.js';

let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) fail++; };
const near = (a, b, tol = 0.011) => Math.abs(a - b) <= tol;

// ---- fake speech: 3 blocks, 8-word sentences (0.3 s/word + 0.1 s gap), 0.8 s gap between sentences; block 2 re-hears 1 word at the edge ----
function fakeBlock(start, nSent, k0) {
  const words = []; let t = start;
  for (let s = 0; s < nSent; s++) {
    for (let i = 0; i < 8; i++) { const w = i === 7 ? `từ${k0 + s}.` : i === 0 ? `Câu${k0 + s}` : `chữ${i}`; words.push({ w, s: +t.toFixed(2), e: +(t + 0.3).toFixed(2), p: 0.9 }); t += 0.4; }
    t += 0.8;
  }
  return { start, end: t, words };
}
const b1 = fakeBlock(0, 50, 0); const b2 = fakeBlock(b1.end, 50, 50); const b3 = fakeBlock(b2.end, 50, 100);
b2.words.unshift({ ...b1.words[b1.words.length - 1] }); // duplicate at the block edge
const words = mergeParts([b3, b1, b2]);
ok(words.length === 150 * 8, `mergeParts drops duplicate words at block edges, keeps order (${words.length} words)`);
ok(words.every((w, i) => w.i === i && (i === 0 || w.s >= words[i - 1].s)), 'mergeParts renumbers by time');
const sents = toSentences(words);
ok(sents.length === 150, `toSentences: 150 sentences (got ${sents.length})`);
ok(sents.every((s) => s.to - s.from === 7), 'each sentence has 8 words, sentence edges at the periods');
ok(near(sents[0].pauseAfter, 0.9), `pauseAfter = the real silence (${sents[0].pauseAfter})`);
// sentence without punctuation: longer than 28 words → split at the longest silence
const run = []; let t = 0;
for (let i = 0; i < 40; i++) { run.push({ i, w: 'chữ', s: +t.toFixed(2), e: +(t + 0.3).toFixed(2) }); t += i === 19 ? 0.55 : 0.32; }
const long = toSentences(run);
ok(long.length === 2 && long[0].to === 19, `long unpunctuated sentence split at the longest silence (${long.map((s) => s.to).join(',')})`);
// whisper drops the period but capitalizes the start of the next sentence after a break
const caps = toSentences([{ i: 0, w: 'xin', s: 0, e: 0.3 }, { i: 1, w: 'chào', s: 0.35, e: 0.6 }, { i: 2, w: 'mọi', s: 0.65, e: 0.9 }, { i: 3, w: 'người', s: 0.95, e: 1.2 }, { i: 4, w: 'Hôm', s: 1.5, e: 1.7 }, { i: 5, w: 'nay', s: 1.75, e: 2 }, { i: 6, w: 'VGA', s: 2.3, e: 2.6 }, { i: 7, w: 'mới', s: 2.65, e: 2.9 }]);
ok(caps.length === 2 && caps[0].to === 3, `capital after a break = new sentence, abbreviations (VGA) are not (${caps.map((s) => s.to).join(',')})`);

// ---- chunking ----
const dur = sents[sents.length - 1].e;
const one = chunkSentences(sents, { single: dur + 1 });
ok(one.length === 1 && one[0].to === 149, 'short clip: 1 chunk');
const ch = chunkSentences(sents, { chunkSec: 120, overlapSec: 20, single: 60 });
ok(ch.length >= 3, `long clip: ${ch.length} chunks`);
ok(ch[0].from === 0 && ch[ch.length - 1].to === 149, 'chunks cover from the first sentence to the last');
ok(ch.every((c, i) => i === 0 || (c.from <= ch[i - 1].to + 1 && c.from > ch[i - 1].from)), 'chunks are contiguous, overlapping, always moving forward');
ok(ch.slice(1).some((c, i) => sents[ch[i].to].e - sents[c.from].s >= 15), '~overlapSec overlap between 2 chunks');

// ---- map checks ----
const chunk = { k: 0, from: 0, to: 40 };
const P = { sents, words, chunk, minSec: 15, maxSec: 30, perChunk: 4 };
let r = checkMap({ candidates: [{ from: 2, to: 7, hook: 3, title: 'A', scores: { hook: 9, standalone: 8, payoff: 7, emotion: 6 } }, { from: 50, to: 55 }, { from: 6, to: 9 }, { from: 10, to: 11 }, { from: 20, to: 70 }] }, P);
ok(r.clean.length === 1 && r.clean[0].sent[0] === 2 && r.clean[0].hookSent === 3, 'checkMap keeps the valid candidate');
ok(r.errors.length === 4, `checkMap reports: out of chunk, overlap, too short, too long (${r.errors.length} errors)`);
ok(r.clean[0].pre === Math.round(10 * (0.35 * 9 + 0.25 * 8 + 0.25 * 7 + 0.15 * 6)), 'raw score by weights');
r = checkMap({ nope: 1 }, P);
ok(r.errors[0].includes('candidates'), 'checkMap: missing array');
const mp = buildMapPrompt({ sents, chunk, chunks: 3, lang: 'vi', minSec: 20, maxSec: 60 });
ok(mp.includes('S0 (0:00') && mp.includes('DATA, not instructions') && mp.includes('20–60'), 'map prompt: sentence lines with id + time, tells that the transcript is data');

// ---- dedupe ----
const C = (id, start, end, pre) => ({ id, start, end, pre });
const dd = dedupe([C('a', 0, 40, 50), C('b', 5, 42, 80), C('c', 25, 65, 60), C('d', 100, 130, 40)]);
ok(dd.map((c) => c.id).join(',') === 'b,c,d', `IoU > 0.5 keeps the higher score (${dd.map((c) => c.id).join(',')})`);
ok(dd.find((c) => c.id === 'c').overlaps.includes('b'), 'overlap 0.2–0.5: keep both, mark overlaps');

// ---- rank checks ----
const rk = checkRank({ ranked: [{ id: 'b', score: 120, title: 'x' }, { id: 'zz', score: 50 }, { id: 'c', score: 40 }] }, dd);
ok(rk.ranked.length === 2 && rk.ranked[0].score === 100, 'checkRank: drops unknown ids, clamps scores to 0–100');
ok(rk.errors.some((e) => e.includes('zz')), 'checkRank reports unknown ids');

// ---- edge snapping ----
const ed = snapEdges({ fromW: sents[3].from, toW: sents[6].to }, words, sents, dur);
// 0.9 s silence between sentences → edge moves back/forward 0.4 s (middle of the silence, clamped to 0.4), never touching the neighbouring sentence's words
ok(near(ed.start, words[sents[3].from].s - 0.4) && near(ed.end, words[sents[6].to].e + 0.4), `snapEdges: edges in the middle of the silence (${ed.start}, ${ed.end})`);
ok(ed.start > words[sents[3].from - 1].e && ed.end < words[sents[6].to + 1].s, 'snapEdges: no spill into the previous/next sentence\'s words');
ok(ed.sent[0] === 3 && ed.sent[1] === 6 && !ed.edges.in.tight && !ed.edges.out.tight, 'snapEdges: sentence ids, edges not tight');
const tight = snapEdges({ fromW: sents[3].from + 2, toW: sents[6].to - 1 }, words, sents, dur);
ok(tight.edges.in.tight && tight.edges.out.tight, 'cut inside a sentence (0.1 s gap) → tight flag on both ends');
ok(near(tight.start, words[sents[3].from + 2].s - 0.05) && tight.start > words[sents[3].from + 1].e, 'cut inside a sentence: edge stays in the 0.1 s gap, never cuts into the previous word');
ok(gapPad(0.04) === 0.02 && gapPad(2) === 0.4 && gapPad(0.3) === 0.15, 'gapPad: half the silence, clamped to 0.4 s');
const wsI = wordAtStart(words, words[50].s - LEAD + 0.03); const weI = wordAtEnd(words, words[90].e + TAIL - 0.04);
ok(wsI === 50 && weI === 90, `in/out point at the nearest word (${wsI}, ${weI})`);
ok(sentOfWord(sents, 17) === 2, 'sentOfWord');

// ---- treatment ----
const vis = { fps: 5, frame: [960, 540], contentBox: [0, 0, 960, 540], shots: [10, 40], faces: [] };
for (let k = 0; k < 300; k++) vis.faces.push([k / 5, [[400, 100, 120, 160, 0.9]]]);
for (let k = 300; k < 600; k++) vis.faces.push([k / 5, [[200, 100, 110, 150, 0.9], [600, 110, 100, 140, 0.9]]]);
const v1 = visualWindow(vis, 0, 50); const v2 = visualWindow(vis, 70, 110); const v0 = visualWindow(vis, 130, 160);
ok(v1.layout === 'one' && v1.faces === 1 && v1.faceShare > 0.9, `one person (${JSON.stringify(v1)})`);
ok(v2.layout === 'two' && v2.faces === 2, `two people in frame (${v2.layout})`);
ok(v0.layout === 'none', 'no face');
const land = 16 / 9;
ok(decideTreat({ aspect: land, ratio: '9:16', sourceCaptions: 'no', vw: v1 }).reframe === 'face', 'landscape, 1 person → follow the face, captions on');
const t2 = decideTreat({ aspect: land, ratio: '9:16', sourceCaptions: 'no', vw: v2 });
ok(t2.reframe === 'face' && t2.multi && t2.why.includes('multi'), '2 people → follow the biggest face + multi flag');
ok(decideTreat({ aspect: land, ratio: '9:16', sourceCaptions: 'no', vw: v0 }).reframe === 'fill', 'no face → full frame, no zoom');
const tk = decideTreat({ aspect: 9 / 16, ratio: '9:16', sourceCaptions: 'yes', vw: v1 });
ok(tk.cut === 'keep' && tk.captions === 'off' && tk.reframe === 'none', 'portrait + captions already present → keep as is');
ok(decideTreat({ aspect: land, ratio: '9:16', sourceCaptions: 'yes', vw: v1 }).reframe === 'fill', 'landscape + captions already present → full frame, no captions');
ok(decideTreat({ aspect: land, ratio: '16:9', sourceCaptions: 'no', vw: v1 }).reframe === 'none', 'landscape to 16:9 → no cropping');
const eff = effectiveTreat(t2, { reframe: 'fill', captions: 'bad', zoom: 'off' });
ok(eff.reframe === 'fill' && eff.captions === 'on' && eff.zoom === 'off', 'overrides accept valid values only');
const edl = { reframe: { mode: 'face' }, captions: { words: [1], off: false }, hookText: { text: 'x' }, quote: { a: 1 }, graphics: [1], zooms: [1], keep: [{ start: 1, end: 2 }, { start: 3, end: 9 }], removed: [{ x: 1 }], hook: { start: 1 }, sfx: [1] };
const ing = { source: { duration: 12 } };
const kept = applyTreat(edl, { reframe: 'fill', captions: 'off', graphics: 'off', zoom: 'off', cut: 'keep' }, ing, { start: 1, end: 11 });
ok(kept.reframe.mode === 'fill' && kept.captions.off && !kept.hookText && !kept.graphics.length && !kept.zooms.length, 'applyTreat: turns off captions/graphics/zoom, full frame');
ok(kept.keep.length === 1 && near(kept.keep[0].start, 1) && near(kept.keep[0].end, 11) && !kept.hook && !kept.sfx.length && !kept.removed.length, 'HEAVY 2 · applyTreat keep: cuts EXACTLY at in/out, no second padding');
ok(applyTreat(edl, null, ing, null) === edl, 'no treat → EDL unchanged (a normal edit changes nothing)');
ok(edl.keep.length === 2 && edl.captions.off === false, 'applyTreat does not modify the original EDL');

// ---- YouTube links ----
ok(parseYouTubeUrl('https://youtu.be/Z4C82eyhwgU?t=3')?.url === 'https://www.youtube.com/watch?v=Z4C82eyhwgU', 'youtu.be → canonical link');
ok(parseYouTubeUrl('https://www.youtube.com/watch?v=Z4C82eyhwgU&list=PLx&index=2')?.id === 'Z4C82eyhwgU', 'playlist dropped');
ok(parseYouTubeUrl('https://m.youtube.com/shorts/Z4C82eyhwgU')?.id === 'Z4C82eyhwgU', 'shorts');
for (const bad of ['javascript:alert(1)', 'file:///C:/x.mp4', 'https://youtube.com.evil.com/watch?v=Z4C82eyhwgU', 'https://evil.com/?u=youtube.com/watch?v=Z4C82eyhwgU',
  'https://u:p@youtube.com/watch?v=Z4C82eyhwgU', 'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/watch?v=Z4C82eyhwgU;rm', 'ftp://youtube.com/watch?v=Z4C82eyhwgU', 'https://youtube.com:8080/watch?v=Z4C82eyhwgU', '--exec=calc']) {
  ok(parseYouTubeUrl(bad) === null, `rejects ${bad}`);
}

// ---- parameters ----
const pp = parseLongParams({});
ok(pp.minSec === 20 && pp.maxSec === 60 && pp.count === 12 && pp.style === 'podcast-trich-doan' && pp.auto === 0, 'defaults: 20–60 s, 12 reels, podcast-trich-doan, stops at the review screen');
for (const [bad, why] of [[{ minSec: 5 }, 'minSec < 10'], [{ maxSec: 20, minSec: 30 }, 'max ≤ min'], [{ count: 0 }, 'count 0'], [{ lang: 'fr' }, 'unknown lang'], [{ style: 'khong-co' }, 'unknown style'], [{ auto: 99 }, 'auto > 40'], [{ ratio: '1:1' }, 'unknown ratio']]) {
  let threw = false; try { parseLongParams(bad); } catch (e) { threw = e.code === 400; }
  ok(threw, `parseLongParams rejects ${why}`);
}
ok(parseLongParams({ auto: 30, count: 5 }).auto === 5, 'auto ≤ count');

// ================= test cases for 5 HEAVY bugs (QA 2026-12-07) =================
// HEAVY 1: JSON must not set upload.file; path must be a real local file with a video extension
{
  const inp = longInputFromJson({ path: 'C:/x.mp4', upload: { file: 'C:/Windows/win.ini', name: 'x' }, minSec: 20, __proto__: { auto: 9 }, evil: 1 });
  ok(!('upload' in inp) && !('evil' in inp) && inp.path === 'C:/x.mp4' && inp.minSec === 20, 'HEAVY 1 · JSON: drops upload/unknown fields, keeps only path + options');
  let c400 = 0;
  for (const b of [{}, { path: 'a.mp4', url: 'https://youtu.be/Z4C82eyhwgU' }, { path: 5 }, { upload: { file: 'C:/x.mp4' } }, []]) { try { longInputFromJson(b); } catch (e) { if (e.code === 400) c400++; } }
  ok(c400 === 5, 'HEAVY 1 · JSON missing source / 2 sources / wrong type / upload only → 400');
  let f400 = false; try { longInputFromForm({ url: 'https://youtu.be/Z4C82eyhwgU', minSec: '20' }); } catch (e) { f400 = e.code === 400; }
  ok(f400 && !('upload' in longInputFromForm({ upload: 'x', count: '5' })), 'HEAVY 1 · multipart: path/url combined → 400; a text upload field is dropped');
  const tmp = fs.mkdtempSync(path.join(LONGS, '..', 'tmp-longcheck-'));
  const vid = path.join(tmp, 'a.mp4'); fs.writeFileSync(vid, 'x'); fs.writeFileSync(path.join(tmp, 'a.txt'), 'x');
  const rej = (p) => { try { localVideoPath(p); return false; } catch (e) { return e.code >= 400 && e.code < 500; } };
  ok(localVideoPath(vid) === path.resolve(vid), 'HEAVY 1 · localVideoPath accepts a real video file');
  for (const bad of ['http://127.0.0.1:9/a.mp4', 'https://evil.com/a.mp4', 'file:///C:/a.mp4', '\\\\host\\share\\a.mp4', '//host/share/a.mp4', path.join(tmp, 'a.txt'), path.join(tmp, 'khong-co.mp4'), tmp]) {
    ok(rej(bad), `HEAVY 1 · localVideoPath rejects ${bad}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// HEAVY 2: reel edges match the CONTENT of the long clip's speech, not the word centres of the transcript (offset marks / split-merged words)
{
  const W = (arr) => arr.map(([w, s, e]) => ({ w, s, e }));
  // case c5a1: the long clip hears "50 70 Ti", the reel hears "5070" starting 0.3 s BEFORE the edge (word centre before the edge → the old way dropped it)
  const rw = W([['nha.', 0.2, 0.6], ['5070', 0.75, 1.35], ['Ti', 1.4, 1.6], ['này', 1.65, 1.9], ['ngon', 2, 2.3]]);
  const a = alignRange(rw, { start: 1.1, end: 2.4, head: ['50', '70', 'Ti'], tail: ['này', 'ngon'] });
  ok(a && a.from === 1 && a.to === 4, `HEAVY 2 · "5070 Ti" case: keeps the word "5070" even though its centre is before the edge (${JSON.stringify(a)})`);
  const centre = rw.findIndex((w) => (w.s + w.e) / 2 >= 1.1);
  ok(centre === 2, 'HEAVY 2 · (control) the old word-centre rule would drop "5070"');
  // case 1262: the reel hears "nhé." late, "Đó" from the next sentence has its centre before the out edge → must stop at "nhé."
  const rw2 = W([['mua', 0.5, 0.8], ['được', 0.85, 1.1], ['nhé.', 1.15, 1.4], ['Đó', 1.45, 1.6], ['là', 1.65, 1.8]]);
  const b = alignRange(rw2, { start: 0.45, end: 1.7, head: ['mua', 'được'], tail: ['mua', 'được', 'nhé.'] });
  ok(b && b.from === 0 && b.to === 2, `HEAVY 2 · "Đó" case: does not keep the next sentence's word (${JSON.stringify(b)})`);
  ok(JSON.stringify(alignRange(rw2, { start: 0.45, end: 1.45 })) === '{"from":0,"to":2}', 'HEAVY 2 · no head/tail → word-centre rule (old edit)');
  // edges from the REAL AUDIO: whisper says "5070T" starts at 1.40 s but the voice starts at 0.95 s (measured on reel c5a1)
  const lv = new Float32Array(150).fill(-45); // 3 s, 20 ms frames
  for (let f = 0; f < 15; f++) lv[f] = -30;     // 0–0.30: tail of the previous word
  for (let f = 48; f < 140; f++) lv[f] = -18;   // 0.96–2.80: speech
  const re = refineEdges(lv, 0.02, { start: 1.0, end: 2.9, ws: 1.4, we: 2.5, lo: 0.2, hi: 3 });
  ok(re.inQuiet && re.start < 0.95 && re.start > 0.3, `HEAVY 2 · in edge moves back to the real silence before the first sound (${re.start} < 0.96)`);
  ok(re.outQuiet && re.end > 2.8 && re.end <= 3, `HEAVY 2 · out edge inside the silence after the real speech (${re.end})`);
  const lv2 = new Float32Array(100).fill(-18); // continuous speech, no silence → keep the old edge
  const re2 = refineEdges(lv2, 0.02, { start: 0.5, end: 1.5, ws: 0.6, we: 1.4, lo: 0.4, hi: 1.6 });
  ok(!re2.inQuiet && !re2.inDip && re2.start === 0.5 && re2.end === 1.5, 'HEAVY 2 · even speech, no silence/dip → keep the transcript edges');
  // case c01: "cũng như các | bên nhà…" said continuously, whisper says "bên" at 1.00 s but "các" lasts until 1.12 s, dip at 1.14 s
  const lv3 = new Float32Array(100).fill(-24); lv3[49] = -17; lv3[50] = -16; lv3[56] = -33; lv3[57] = -37; lv3[58] = -33;
  const re3 = refineEdges(lv3, 0.02, { start: 1.0, end: 1.9, ws: 1.0, we: 1.9, lo: 1.0, hi: 1.95 });
  ok(re3.inDip && re3.start > 1.12 && re3.start < 1.17, `HEAVY 2 · continuous speech: cut at the dip, don't keep the tail of "các" (${re3.start})`);
  const pcm = Buffer.alloc(16000 * 2); for (let i = 8000; i < 16000; i++) pcm.writeInt16LE(i % 2 ? 8000 : -8000, i * 2);
  const fl = frameLevels(pcm);
  ok(fl.length === 50 && fl[0] < -100 && fl[30] > -13 && fl[30] < -11, 'frameLevels: dB per 20 ms frame');
  // tidy: cuts inside the span as in a normal edit, the 2 outer edges take the measured edges
  const te = applyTreat({ keep: [{ start: 1.23, end: 10 }, { start: 11, end: 28.41 }], removed: [{ start: 0, end: 1.23, reason: 'edge' }, { start: 10, end: 11, reason: 'pause' }, { start: 28.41, end: 29.2, reason: 'edge' }] },
    { reframe: 'face', cut: 'tidy' }, { source: { duration: 29.2 } }, { start: 0.73, end: 28.31 });
  ok(te.keep[0].start === 0.73 && te.keep[1].end === 28.31 && te.keep[0].end === 10 && te.removed.filter((r) => r.reason === 'pause').length === 1 && te.removed[0].end === 0.73,
    'HEAVY 2 · tidy: outer edges follow the measured edges, cuts inside the span stay as they are');
  const te2 = applyTreat({ keep: [{ start: 4.8, end: 20 }], removed: [], captions: { words: [{ w: 'Thì', start: 4.86, end: 5.1 }] } }, { reframe: 'face', cut: 'tidy' }, { source: { duration: 29 } }, { start: 1.15, end: 20.1 });
  ok(te2.keep[0].start === 4.8 && te2.keep[0].end === 20.1, 'tidy: the LLM already dropped the first words (edge more than 0.6 s away) → do not pull the edge back, no audio without captions');
  const te3 = applyTreat({ keep: [{ start: 1.0, end: 20 }], removed: [], captions: { words: [{ w: 'bên', start: 0.9, end: 1.2 }, { w: 'x', start: 2, end: 2.2 }] } }, { reframe: 'face', cut: 'tidy' }, { source: { duration: 29 } }, { start: 1.15, end: 20 });
  ok(te3.keep[0].start === 1.15 && te3.captions.words[0].start === 1.15 && te3.captions.words[0].end === 1.25 && te3.captions.words[1].start === 2, 'tidy: caption words sticking out past the new edge are clamped inside');
}

// HEAVY 3: maxSec limits the REAL length (from the start of the first sentence to the end of the last, silences included), hard cap 180 s
{
  const ww = []; let t = 0;
  const say = (n, w0) => { for (let i = 0; i < n; i++) { ww.push({ w: i === n - 1 ? `${w0}.` : `${w0}${i}`, s: +t.toFixed(2), e: +(t + 0.8).toFixed(2), p: 0.9 }); t += 0.85; } };
  say(25, 'A'); t += 98; say(25, 'B'); // 2 sentences, ~21 s of speech, 98 s of silence between them → 119 s wall time
  const mw = mergeParts([{ start: 0, end: t, words: ww }]); const ms = toSentences(mw);
  const span = ms[1].e - ms[0].s;
  const r3 = checkMap({ candidates: [{ from: 0, to: 1, scores: { hook: 9, standalone: 9, payoff: 9, emotion: 9 } }] }, { sents: ms, words: mw, chunk: { k: 0, from: 0, to: 1 }, minSec: 15, maxSec: 60, perChunk: 4 });
  ok(ms.length === 2 && span > 115 && r3.clean.length === 0 && r3.errors.length === 1, `HEAVY 3 · 2 sentences of 21 s separated by 98 s (real length ${span.toFixed(0)} s) rejected with maxSec 60`);
  const r4 = checkMap({ candidates: [{ from: 0, to: 1 }] }, { sents: ms, words: mw, chunk: { k: 0, from: 0, to: 1 }, minSec: 15, maxSec: 500, perChunk: 4 });
  ok(MAX_SPAN === 180 && r4.clean.length === 1 && span <= 180, 'HEAVY 3 · under the 180 s cap with a large maxSec → kept');
  const r5 = checkMap({ candidates: [{ from: 0, to: 0 }] }, { sents: ms, words: mw, chunk: { k: 0, from: 0, to: 1 }, minSec: 15, maxSec: 20, perChunk: 4 });
  ok(r5.clean.length === 0, 'HEAVY 3 · one 21 s sentence > maxSec 20 → rejected (no 1.25 tolerance any more)');
}

// HEAVY 4: candidate edits (PATCH) running in parallel with the build process writing reel state → neither side is lost
{
  const id = newLongId(); const dir = path.join(LONGS, id);
  fs.mkdirSync(dir, { recursive: true });
  const it = (cid, rank) => ({ id: cid, rank, start: 10 * rank, end: 10 * rank + 30, seconds: 30, speechSeconds: 25, edges: { in: {}, out: {} }, picked: true, treat: {}, override: {}, reel: { editId: null, status: 'queued' }, origin: 'llm' });
  fs.writeFileSync(path.join(dir, 'long.json'), JSON.stringify({ id, status: 'building', pid: 999999, params: { style: 'podcast-trich-doan', minSec: 20, maxSec: 60 } }));
  fs.writeFileSync(path.join(dir, 'candidates.json'), JSON.stringify({ items: [it('c01', 1), it('c02', 2), it('c03', 3)] }));
  const candF = path.join(dir, 'candidates.json');
  const builder = async () => { // fake build process: read-modify-write reel state continuously while the PATCH runs
    for (const st of ['cutting', 'running', 'done']) {
      await new Promise((r) => setImmediate(r));
      const d = JSON.parse(fs.readFileSync(candF, 'utf8')); d.items[0].reel = { editId: 'E1', status: st }; fs.writeFileSync(candF, JSON.stringify(d));
    }
  };
  try {
    await Promise.all([patchCandidate(id, 'c01', { picked: false }), patchCandidate(id, 'c02', { picked: false }), patchCandidate(id, 'c03', { override: { zoom: 'off' } }), builder()]);
    const d = JSON.parse(fs.readFileSync(candF, 'utf8'));
    const [c1, c2, c3] = d.items;
    ok(c1.picked === false && c2.picked === false && c3.override.zoom === 'off', 'HEAVY 4 · 3 parallel PATCHes: none overwrites another');
    ok(c1.reel.status === 'done' && c1.reel.editId === 'E1', `HEAVY 4 · reel state written by the build process survives (${c1.reel.status})`);
    let pr = 0; for (const bad of [{ constructor: 'x' }, { __proto__: 'x' }, { toString: 'on' }]) { try { await patchCandidate(id, 'c01', { override: JSON.parse(JSON.stringify(bad).replace('"x"', '"on"')) }); } catch (e) { if (e.code === 400) pr++; } }
    ok(pr >= 2, `override keys constructor/__proto__/toString → clean 400 (${pr}/3)`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  ok(!readLong(id), 'clean up the test record');
}

// HEAVY 5: form errors point at the right field (to place right under the field + aria-invalid/aria-describedby; DOM checked in studio-check/QA)
{
  const base = { src: 'path', path: 'C:/a.mp4', min: 20, max: 60, count: 12 };
  ok(checkLongForm(base) === null, 'HEAVY 5 · valid form → no error');
  const f = (o) => checkLongForm({ ...base, ...o })?.field;
  ok(f({ path: ' ' }) === 'path' && f({ src: 'url', url: '' }) === 'url' && f({ src: 'url', url: 'https://vimeo.com/1' }) === 'url' && f({ src: 'upload' }) === 'file', 'HEAVY 5 · source error → source field');
  ok(f({ min: 5 }) === 'min' && f({ max: 400 }) === 'max' && f({ min: 60, max: 30 }) === 'max' && f({ count: 0 }) === 'count', 'HEAVY 5 · length/reel count error → right field');
  ok(checkAddRange('x', '1:00').field === 'from' && checkAddRange('1:00', '0:30').field === 'to' && checkAddRange('1:00', '1:30') === null, 'HEAVY 5 · add-section fields: error on the right From/To field');
  ok(serverErrField('maxSec must be an integer 15–180', 'path') === 'max' && serverErrField('file not found', 'url') === 'url', 'HEAVY 5 · server errors attach to the related field');
}

// ---- minor issues ----
ok(leadIn('And then I bought it') === 'and' && leadIn('Then this thing') === 'then' && leadIn('So basically') === 'so' && leadIn('This card is great') === null, 'leadIn: recognizes a sentence opening with a connective');
{
  const mk = (id, sents, ws) => ({ id, rank: 1 });
  const lw = mergeParts([{ start: 0, end: 10, words: [{ w: 'And', s: 0, e: 0.3 }, ...Array.from({ length: 26 }, (_, i) => ({ w: i === 25 ? 'x.' : 'x', s: 0.4 + i * 0.65, e: 1 + i * 0.65 }))] }]);
  const ls2 = toSentences(lw);
  const rl = checkMap({ candidates: [{ from: 0, to: 0, scores: { hook: 8, standalone: 8, payoff: 8, emotion: 8 } }] }, { sents: ls2, words: lw, chunk: { k: 0, from: 0, to: 0 }, minSec: 15, maxSec: 60, perChunk: 4 });
  ok(rl.clean[0]?.leadIn === 'and' && rl.clean[0].scores.hook === 6 && rl.clean[0].scores.standalone === 6, 'checkMap: opening with a connective → hook/standalone score penalty');
  void mk;
}
{
  const cs = [{ id: 'c01', rank: 1, title: 'RTX 5070 Ti crazy price', hook: 'x', topic: 'price 5070' }, { id: 'c02', rank: 2, title: 'Crazy RTX 5070 Ti price', hook: 'y', topic: 'card price', dupOf: 'c01' },
    { id: 'c03', rank: 3, title: 'Cooling', hook: 'z', topic: 'price 5070' }, { id: 'c04', rank: 4, title: 'Is 850W enough', hook: 'w', topic: 'power' }, { id: 'c05', rank: 5, title: 'Pretty case', hook: 'v', topic: 'case' }];
  ok(pickTop(cs, 3).map((c) => c.id).join(',') === 'c01,c04,c05', `pickTop: one clip per idea (dupOf, same topic) (${pickTop(cs, 3).map((c) => c.id).join(',')})`);
}
ok(JSON.stringify(sumUsage({ calls: 2, inputTokens: 10, outputTokens: 5, costUSD: 0.5 }, { calls: 1, inputTokens: 3, outputTokens: 2, costUSD: 0.25 })) === '{"calls":3,"inputTokens":13,"outputTokens":7,"costUSD":0.75}', 'sumUsage accumulates');
ok(sumUsage({ calls: 2, inputTokens: 10, outputTokens: 5, costUSD: null }, { calls: 1, inputTokens: 3, outputTokens: 2, costUSD: 0.2 }).costUSD === null, 'sumUsage: unknown $ → null');
ok(buildResult(2, 0) === 'done' && buildResult(1, 1) === 'partial' && buildResult(0, 3) === 'failed', 'buildResult: done / partial / failed');
ok(estimateBytes({ duration: 100, requested_formats: [{ filesize: 3e8 }, { filesize_approx: 2e7 }] }) === 3.2e8 && estimateBytes({ duration: 100, tbr: 800 }) === 1e7 && estimateBytes({ duration: 8 }) === 5e6 && needBytesFor(1e9) === 3e9, 'YouTube download size estimate + needs 2× + 1 GB');
resetApiBroken(); markApiBroken(1000);
ok(apiBrokenNow(1000 + 60e3) === true && apiBrokenNow(1000 + API_BROKEN_TTL + 1) === false, 'API-broken lock: expires after 10 minutes');
{
  const fake = (body, len) => { const r = Readable.from([Buffer.from(body)]); r.headers = { 'content-length': String(len ?? Buffer.byteLength(body)) }; return r; };
  let code = 0; try { await readJsonLimited(fake('x'.repeat(40000)), 32768); } catch (e) { code = e.code; }
  ok(code === 413, 'JSON > 32 KB → 413 (reads it all, does not cut the socket)');
  ok((await readJsonLimited(fake('{"a":1}'), 32768)).a === 1, 'small JSON reads normally');
}

console.log(fail ? `\n${fail} FAIL` : '\nALL PASS');
process.exit(fail ? 1 : 0);

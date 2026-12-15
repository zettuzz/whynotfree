#!/usr/bin/env node
// Quick check of the graphics layer (no GPU/LLM needed): Vietnamese number reading, the "never invent numbers" rule, time overlap,
// face-avoiding layout, and validateEdl catching graphics that cover a face / are too short / two big graphics at once.
//   node edit/test/graphics-check.mjs
import { extractNumbers, fmtVi } from '../numbers.mjs';
import { checkGraphics, spokenNumbers, compileGraphics, layoutGraphics, graphicsErrors, fillUnits, figureList, checkFigures, dropLowFigures } from '../graphics.mjs';
import { quantityText } from '../numbers.mjs';
import { soundOf, cutAfter } from '../sound.mjs';
import { dropEdgeProblem, repairCuts } from '../planner.mjs';

let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) fail++; };
const nums = (s) => extractNumbers(s.split(' ')).map((x) => x.value);

ok(nums('Mỗi ngày 50 nghìn').includes(50000), 'reads "50 nghìn" = 50000');
ok(nums('một tháng 1 triệu rưỡi').includes(1500000), 'reads "1 triệu rưỡi" = 1500000');
ok(nums('giá mười hai triệu chín trăm chín mươi nghìn').includes(12990000), 'reads number words = 12990000');
ok(nums('săn sale giá khoảng 9 rưỡi').includes(9.5), 'reads "9 rưỡi" = 9.5');
ok(nums('giá khoảng 9 rưỡi 98 chính').includes(9.5) && !nums('giá khoảng 9 rưỡi 98').includes(107.5), '"9 rưỡi 98": 9.5 and 98 are 2 numbers, not summed to 107.5');
ok(nums('thêm 300.000 đ').includes(300000) && nums('lãi 6%').includes(6) && nums('16GB').includes(16), 'digits with thousands groups / % / attached units');
ok(nums('card 40 60 ti').includes(4060), '"40 60" merges into 4060');
ok(!nums('hai năm trước').includes(7), '"hai năm" does not become 7');
ok(fmtVi(12990000) === '12.990.000' && fmtVi(9.5) === '9,5', 'Vietnamese-style number formatting');

// fake speech: words 0..n, 0.4 s each
const text = 'giá RTX 5060 bây giờ khoảng 9 rưỡi còn RTX 5070 thì 22 triệu và sắp tới có thể lên 30 triệu anh em ạ';
const words = text.split(' ').map((w, i) => ({ i, w, s: i * 0.4, e: i * 0.4 + 0.3 }));
const spoken = spokenNumbers(words, ['RTX 5060', 'RTX 5070']);
const all = () => true;
const bar = { type: 'bar_chart', at: 0, until: 17, title: 'Giá', unit: 'triệu', items: [{ label: 'RTX 5060', value: 9.5, word: 6 }, { label: 'RTX 5070', value: 22, word: 12 }] };
let r = checkGraphics({ graphics: [bar] }, words, all, spoken);
ok(!r.errors.length && r.clean.length === 1, 'bar_chart with numbers the speaker said → valid');
r = checkGraphics({ graphics: [{ ...bar, items: [{ label: 'RTX 5060', value: 10, word: 6 }, { label: 'RTX 5070', value: 22, word: 12 }] }] }, words, all, spoken);
ok(r.errors.some((e) => e.includes('not in the speaker')), 'invented number (10) is caught');
r = checkGraphics({ graphics: [{ ...bar, estimate: true, items: [{ label: 'RTX 5060', value: 10, word: 6 }, { label: 'RTX 5070', value: 22, word: 12 }] }] }, words, all, spoken);
ok(!r.errors.length, 'inferred number with estimate: true → allowed, labelled "estimate"');
r = checkGraphics({ graphics: [{ type: 'spec_table', at: 0, until: 10, rows: [{ label: 'Giá', value: '12 triệu', word: 2 }] }] }, words, all, spoken);
ok(r.errors.length > 0, 'invented number in a text cell is caught');
r = checkGraphics({ graphics: [bar, { type: 'title_card', at: 10, until: 20, title: 'Giá sắp tới' }] }, words, all, spoken);
ok(r.errors.some((e) => e.includes('overlaps')) && r.clean.length === 1, '2 big graphics overlapping is caught');
r = checkGraphics({ graphics: [{ ...bar, items: [{ label: 'RTX 5060', value: 9.5, word: 30 }, { label: 'RTX 5070', value: 22, word: 12 }] }] }, words, all, spoken);
ok(r.errors.length > 0, 'row anchor outside at..until is caught');

// compile + layout: face at 30–48% of the frame, graphics must stay outside
const keep = [{ start: 0, end: 10 }];
const style = { graphics: { zoom: 1.06, sfxBig: 'whoosh', sfxSmall: 'pop', sfxStamp: 'stamp', sfxTick: 'tick', sfxGainDb: -11 } };
const cg = compileGraphics({ plan: checkGraphics({ graphics: [bar, { type: 'counter', at: 20, until: 20, value: 30, suffix: 'triệu' }] }, words, all, spoken).clean, words, keep, style });
ok(cg.graphics.length === 2 && cg.zooms.length === 1 && cg.sfx.length === 2, 'compile: 2 graphics, 1 zoom, 2 sfx');
ok(cg.graphics.every((g) => g.end - g.start >= 1.5 - 1e-6), 'each graphic ≥ 1.5 s');
const face = [360, 560, 720, 920];
const faces = { step: 0.25, boxes: Array.from({ length: 41 }, (_, k) => [k * 0.25, face]) };
const warn = layoutGraphics(cg.graphics, keep, faces, 1360);
const edl = { keep, graphics: cg.graphics };
ok(!warn.length && !graphicsErrors(edl).length, 'layout avoids faces, no overflow, validateEdl passes');
ok(cg.graphics.every((g) => g.box.y + g.box.h <= g.face[1] || g.box.y >= g.face[3]), 'graphics outside the face band (face after squeezing if any)');
ok(cg.graphics.some((g) => g.squeeze) && cg.graphics.every((g) => g.box.scale >= 0.8), 'close face: squeeze so the graphic stays ≥ 0.8×');
const bad = { keep, graphics: [{ ...cg.graphics[0], box: { x: 120, y: 600, w: 840, h: 300, scale: 1 }, face: [360, 500, 720, 900] }] };
ok(graphicsErrors(bad).some((e) => e.msg.includes('covers a face')), 'validateEdl catches a graphic covering a face');

// units: the table cell "sát 30" has no "triệu" → take it from the earlier sentence reading prices in millions
const t2 = 'con này giờ 22 -23 triệu anh em ạ mã cỏ thì sát 30 mã ngon thì 35, 37, 38 còn Nvidia cắt đến 80 GPU';
const w2 = t2.split(' ').map((w, i) => ({ i, w, s: i * 0.4, e: i * 0.4 + 0.3, p: 0.98 }));
const iw = (x) => w2.findIndex((w) => w.w === x);
const tbl = { type: 'spec_table', at: iw('mã'), until: iw('38'), estimate: false, data: { title: 'Giá', rows: [{ label: 'Mã cỏ', value: 'sát 30', word: iw('30') }, { label: 'Mã ngon', value: '35, 37, 38', word: iw('35,') }] } };
const ctr = { type: 'counter', at: iw('80'), until: iw('GPU'), estimate: false, data: { value: 80, prefix: '', suffix: 'GPU', label: 'Nvidia cắt' } };
const units = fillUnits([tbl, ctr], w2);
ok(tbl.data.unit === 'triệu' && units.length === 1 && units[0].inferred, 'price table missing a unit → fills in "triệu" inferred from "22 -23 triệu"');
ok(quantityText('RTX 5070 Ti').quantity === false && quantityText('sát 30').quantity && quantityText('16GB').unit === 'GB', 'recognizes a cell as a quantity / a machine name');
// number confidence: a dedicated re-listen hears "80%" while the graphic says "80 GPU" → unsure, drop the counter
const figs = figureList([tbl, ctr], w2);
const sp = (f) => `${f.span[0].toFixed(2)}-${f.span[1].toFixed(2)}`;
const heard = {};
for (const f of figs) heard[sp(f)] = [{ text: f.value === 80 ? 'Nvidia cắt đến 80%' : 'sát 30 mã ngon thì 35, 37, 38', words: (f.value === 80 ? 'Nvidia cắt đến 80%' : 'sát 30 mã ngon thì 35, 37, 38').split(' ').map((w) => ({ w })) }];
let low = checkFigures(figs, w2, heard);
ok(low.length === 1 && low[0].value === 80 && /80%/.test(low[0].why), 'number "80 GPU" re-heard as "80%" is marked unsure');
let dl = dropLowFigures([tbl, ctr], low);
ok(dl.plan.length === 1 && dl.plan[0].type === 'spec_table', 'unsure number: drop the counter, keep the table');
w2[iw('30')].p = 0.42;
low = checkFigures(figureList([tbl], w2), w2, {});
ok(low.length === 1 && low[0].value === 30 && /probability/.test(low[0].why), 'low whisper probability → unsure');
dl = dropLowFigures([tbl], low);
ok(dl.plan[0].data.rows.length === 1 && dl.plan[0].data.rows[0].label === 'Mã ngon', 'table: drops exactly the row with the unsure number');

// cut points by audio: continuous speech → cannot cut; with a silence → can cut
const envDb = Array.from({ length: 400 }, (_, k) => (k >= 150 && k < 170 ? -40 : 0)); // lặng 1,50–1,70 s
const snd = soundOf({ quiet: [[1.5, 1.7]], env: { hop: 0.01, floor: -40, speech: 0, threshold: -30, db: envDb } });
const wv = ['năm', 'không', 'bảy', 'mươi', 'ti', 'nhé'].map((w, i) => ({ i, w, s: 0.5 + i * 0.25, e: 0.5 + i * 0.25 + 0.24 }));
ok(!!dropEdgeProblem(snd, wv, 0, 1, () => false), 'drop "năm không" running straight into "bảy" → refuses (would cut inside a number)');
const wq = [{ i: 0, w: 'G', s: 1.0, e: 1.45 }, { i: 1, w: 'GPU', s: 1.72, e: 2.1 }, { i: 2, w: 'của', s: 2.1, e: 2.3 }];
ok(!dropEdgeProblem(snd, wq, 0, 0, () => false), 'drop "G" with a silence before the next word → allowed');
const cs = cutAfter(snd, { s: 1.0, e: 1.45 }, 1.72, 2.1);
ok(cs > 1.5 && cs <= 1.7, `cut point falls inside the silence (${cs.toFixed(2)} s)`);
const flat = soundOf({ quiet: [], env: { hop: 0.01, floor: -40, speech: 0, threshold: -30, db: Array.from({ length: 400 }, (_, k) => (k === 260 ? -20 : 0)) } });
const ca = cutAfter(flat, { s: 2.2, e: 2.5 }, 2.5, 3.0);
ok(Math.abs(ca - 2.6) < 0.02, `no silence: cut at the lowest dip after the word (${ca.toFixed(2)} s), not at the whisper edge`);
// fix clipped words: a word clipped at the join of a short "retake" span → keep the whole span; at the edge of a long removed span → widen the edge
const edlR = { keep: [{ start: 0, end: 2 }, { start: 3, end: 5 }, { start: 60, end: 62 }], removed: [{ start: 2, end: 3, reason: 'retake' }, { start: 5, end: 60, reason: 'trim' }] };
const rep = repairCuts(edlR, { lost: [], chopped: [{ word: 'GPU', at: 1.8, join: 2 }, { word: 'năm', at: 4.1, join: 4 }] }, { quiet: [] });
ok(rep.length === 2 && rep[0].start === 2 && rep[0].end === 3 && rep[1].start < 60 && rep[1].end === 60, 'clipped words fixed: short retake span kept / long span edge widened');

console.log(fail ? `${fail} FAIL` : 'ALL PASS');
process.exit(fail ? 1 : 0);

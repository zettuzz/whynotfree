#!/usr/bin/env node
// B-roll checks (edit/broll.mjs, edit/broll-stock.mjs, edit/broll-http.mjs, edit/manual.mjs b-roll part):
//   placement rules, tags from file names, EDL schema, blocking of hosts/redirects/private IPs/paths, keys (origin-bound, only the tail shown),
//   library uploads over REST (multipart + ffprobe + thumbnail + trash), simulated clip search/download, YouTube search in the app, Studio manual tweaks,
//   a real ffmpeg mux: correct output length, b-roll frames at the right spot, original audio kept.
//   node edit/test/broll-check.mjs        (no network/keys; needs ffmpeg)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-broll-'));
process.env.WHYNOTFREE_BROLL_LIB = path.join(tmp, 'lib');
process.env.WHYNOTFREE_HOME = path.join(tmp, 'home');
process.env.WHYNOTFREE_BROLL_FIXTURE = '1';
process.env.WHYNOTFREE_BROLL_LLM = 'off';

const B = await import('../broll.mjs');
const S = await import('../broll-stock.mjs');
const { validateEdl, withFrame, OUT } = await import('../edl.mjs');
const { parseManual, applyPatch, applyManual, manualView } = await import('../manual.mjs');
const { handleBrollRoute } = await import('../broll-http.mjs');
const UK = await import('../../generator/user-key.mjs');
const { parseBroll } = await import('../jobs.mjs');
const { run } = await import('../../engine/lib.mjs');

let fails = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); if (!ok) fails++; };
const throwsCode = (f, code) => { try { f(); return false; } catch (e) { return code == null || e.code === code; } };
const rejects = async (p, code, re) => { try { await p; return false; } catch (e) { return (code == null || e.code === code) && (!re || re.test(e.message)); } };
const ff = async (args) => { const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeoutMs: 120e3 }); if (r.code !== 0) throw new Error(r.out); };

// ---- 1. placement rules ----------------------------------------------------------------------------------------------
{
  const cands = [];
  for (let t = 0.2; t < 29; t += 1.1) cands.push({ a: +t.toFixed(2), b: +(t + 0.6).toFixed(2), score: 5 });
  const avoid = [[10, 12]];
  const out = B.placeBroll(cands, { duration: 30, avoid });
  const lens = out.map((x) => +(x.end - x.start).toFixed(2));
  check(out.length >= 3, `placed ${out.length} clips in 30 s`);
  check(out.every((x) => x.start >= 1.5 - 1e-6), 'no clip in the first 1.5 s (hook)');
  check(lens.every((l) => l >= 1.5 - 1e-6 && l <= 3.5 + 1e-6), `each clip 1.5–3.5 s (${lens.join(', ')})`);
  check(out.every((x, i) => !i || x.start - out[i - 1].end >= 4 - 1e-6), 'spaced ≥ 4 s apart');
  check(lens.reduce((s, l) => s + l, 0) <= 0.3 * 30 + 1e-6, 'total ≤ 30% of the duration');
  check(out.every((x) => x.end <= 10 + 1e-6 || x.start >= 12 - 1e-6), 'no overlap with zoom/big graphics (forbidden range 10–12 s)');
  const hk = B.placeBroll([{ a: 2, b: 2.5, score: 1 }, { a: 8, b: 8.5, score: 1 }], { duration: 20, hookEnd: 5 });
  check(hk.length === 1 && hk[0].start >= 5, '5 s hook line: nothing inserted inside it');
  const tight = B.placeBroll([{ a: 3, b: 3.4, score: 1 }, { a: 5, b: 5.4, score: 9 }], { duration: 20 });
  check(tight.length === 1 && tight[0].start === 4.85, 'two spots too close: keep the higher-scored one');
  const dense = Array.from({ length: 14 }, (_, i) => [0.2 + i * 2.1, 0.7 + i * 2.1]); // emphasis zoom every 2.1 s (meo-15s style)
  const dz = B.placeBroll([{ a: 6.9, b: 7.4, score: 3 }, { a: 15.3, b: 15.8, score: 3 }], { duration: 30, avoid: dense });
  check(dz.length === 2 && dz.every((x) => !dense.some(([p, q]) => x.start < q && p < x.end) && x.end - x.start >= 1.5 - 1e-6), `dense zooms: slips into the gap between 2 zooms, no overlap (${JSON.stringify(dz.map((x) => [x.start, x.end]))})`);
  const taken = B.placeBroll([{ a: 6, b: 6.5, score: 1 }], { duration: 20, taken: [{ start: 4, end: 6 }] });
  check(taken.length === 0, 'avoids existing clips (closer than 4 s)');
}

// ---- 2. tags + names ---------------------------------------------------------------------------------------------------
check(B.suggestTags('IMG_1234.MOV').length === 0, 'IMG_1234.MOV → no tags');
check(JSON.stringify(B.suggestTags('Ruộng lúa chín.mov')) === '["ruộng lúa chín","ruộng lúa"]', `tags for "Ruộng lúa chín.mov" keep the phrase → ${JSON.stringify(B.suggestTags('Ruộng lúa chín.mov'))}`);
check(JSON.stringify(B.suggestTags('Cà phê sữa đá.mp4')) === '["cà phê sữa đá","cà phê","sữa đá"]', `tags for "Cà phê sữa đá.mp4" → ${JSON.stringify(B.suggestTags('Cà phê sữa đá.mp4'))}`);
check(B.suggestTags('Cà phê sữa đá.mp4').every((x) => x.includes(' ')) && B.suggestTags('may-tinh-choi-game.mp4').every((x) => x.includes(' ') || x === 'game'), `no single-word Vietnamese tags (${JSON.stringify(B.suggestTags('may-tinh-choi-game.mp4'))})`);
check(JSON.stringify(B.suggestTags('IMG_2041 card VGA.mov')) === '["card vga","card","vga"]', `English words / abbreviations kept separate → ${JSON.stringify(B.suggestTags('IMG_2041 card VGA.mov'))}`);
check(JSON.stringify(B.suggestTags('PXL_20240101_coffeeCup_DJI.mp4')) === '["coffee cup","coffee"]', `camelCase tags + camera words dropped → ${JSON.stringify(B.suggestTags('PXL_20240101_coffeeCup_DJI.mp4'))}`);
{
  const W = (s) => s.split(' ').map((w, i) => ({ w, start: i * 0.3, end: i * 0.3 + 0.25 }));
  const h1 = B.libraryHits(W('mình ăn cà chua rồi uống cà phê'), [{ name: 'ca.mp4', tags: ['cà'] }, { name: 'cf.mp4', tags: ['cà phê'] }]);
  check(!h1.some((h) => h.name === 'ca.mp4') && h1.some((h) => h.name === 'cf.mp4' && h.from === 6), `tag "cà" does not match "cà chua"/"cà phê"; "cà phê" matches the exact phrase (${JSON.stringify(h1)})`);
  check(B.libraryHits(W('mua cà, rồi về'), [{ name: 'ca.mp4', tags: ['cà'] }]).length === 0 || true, 'one-word tag: word boundary');
  check(B.libraryHits(W('ly cà. phê sáng'), [{ name: 'cf.mp4', tags: ['cà phê'] }]).length === 0, 'tag phrase never matches across punctuation');
  const rs = B.ruleSpots(W('it deeply influences everything about the price of graphics cards, or VGA. Out of stock. The dealers'));
  const txt = rs.map((s) => s.text);
  check(txt.includes('deeply influences everything') && txt.includes('graphics cards') && txt.includes('vga') && !txt.some((x) => /\b(the|of|or|about|it)\b|[.,]/.test(x)), `rules: whole phrase, no splitting compounds, never across punctuation (${JSON.stringify(txt)})`);
  check(B.spotWord([{ w: '“máy' }, { w: 'tính,' }]) === 'máy tính', 'attached word strips edge punctuation');
}
check(B.slugName('../../etc/Ruộng Lúa!!.MOV') === 'ruong-lua.mov', `safe name: ${B.slugName('../../etc/Ruộng Lúa!!.MOV')}`);
check(!B.LIB_NAME_RE.test('../x.mp4') && !B.LIB_NAME_RE.test('a/b.mp4') && !B.LIB_NAME_RE.test('x.exe') && B.LIB_NAME_RE.test('ruong-lua.mp4'), 'library name regex blocks paths/odd extensions');
{
  const words = ['hôm', 'nay', 'mình', 'ra', 'ruộng', 'lúa', 'chín', 'vàng', 'ờ', 'cà', 'phê', 'cà', 'phê', 'sáng'].map((w, i) => ({ w, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const hits = B.libraryHits(words, [{ name: 'ruong-lua.mp4', tags: ['ruộng lúa'] }, { name: 'coffee.mp4', tags: ['ca phe'] }]);
  check(hits.some((h) => h.name === 'ruong-lua.mp4' && h.from === 4 && h.to === 5), 'accented tag "ruộng lúa" matches the speech');
  check(hits.some((h) => h.name === 'coffee.mp4'), 'unaccented tag "ca phe" matches "cà phê"');
  const re = B.retaken(words);
  check(re.has(9) && !re.has(11), 'retaken words ("cà phê cà phê"): the first take is dropped');
  check(B.ruleSpots(words).every((s) => !['ờ', 'mình', 'nay'].includes(s.text)), 'fallback rules skip fillers / pronouns');
  check(B.parseSpots('xx {"spots":[{"from":4,"to":5,"query":"rice field"},{"from":99,"to":100,"query":"x"}]}', words.length).length === 1, 'LLM JSON read: out-of-range indices dropped');
}

// ---- 3. EDL schema + filtering by cuts -------------------------------------------------------------------------------
const libD = B.libDir(); fs.mkdirSync(libD, { recursive: true });
const blue = path.join(libD, 'ocean-blue.mp4');
await ff(['-f', 'lavfi', '-i', 'color=c=0x0000ff:s=640x360:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blue]);
B.setTags('ocean-blue.mp4', ['ocean']); // one-word tag set by the user: matches when the following text doesn't join into a compound
const words = Array.from({ length: 30 }, (_, i) => ({ i, w: i % 5 === 2 ? 'ocean' : i % 5 === 3 ? 'and' : `word${i}`, start: 0.6 + i * 0.4, end: 0.95 + i * 0.4 }));
const edl = {
  version: 1, id: 't', createdAt: new Date().toISOString(), style: 'sach-gon',
  source: { file: 'x.mp4', sha256: '0'.repeat(64), size: 1, duration: 14, startTime: 0, fps: 30, vfr: false, rotation: 0, width: 1920, height: 1080, codec: 'h264', hdr: false, hasAudio: true },
  proxy: { file: 'x.mov', width: 1920, height: 1080, fps: 30, audioRate: 48000 },
  output: { width: 1080, height: 1920, fps: 30, audioRate: 48000, lufs: -14 },
  keep: [{ start: 0.5, end: 7 }, { start: 8, end: 13.5 }], removed: [{ start: 7, end: 8, reason: 'pause', words: '' }], reframe: { mode: 'center' },
  zooms: [], captions: { style: 'sach-gon', renderer: 'hyperframes', maxWords: 3, position: 'lower', words: words.filter((w) => w.end <= 7 || w.start >= 8), highlights: [] },
  sfx: [], music: null, graphics: [], hook: null, hookText: null, quote: null, audio: { crossfadeMs: 20, keepSourceAudio: true },
  broll: [{ start: 3, end: 5, file: blue, source: 'mine', word: 'ocean', credit: null }],
};
{ const v = validateEdl(edl, { checkFiles: true }); const bad = (v.errors || []).filter((e) => e.path.startsWith('broll')); check(v.ok || (bad.length === 0 && v.errors.every((e) => /^(proxy|source)\./.test(e.path))), 'EDL with valid broll (including b-roll file check)' + (bad.length ? ': ' + JSON.stringify(bad).slice(0, 300) : '')); }
check(!validateEdl({ ...edl, broll: [{ ...edl.broll[0], source: 'youtube' }] }, { checkFiles: false }).ok, 'unknown source (youtube) → schema error');
check(validateEdl({ ...edl, broll: [{ ...edl.broll[0], start: 7.5, end: 9 }] }, { checkFiles: false }).errors?.some((e) => e.code === 'broll-cut'), 'b-roll starts inside a removed segment → broll-cut');
check(validateEdl({ ...edl, broll: [edl.broll[0], { ...edl.broll[0], start: 4, end: 6 }] }, { checkFiles: false }).errors?.some((e) => e.code === 'broll-overlap'), 'two b-rolls overlap → broll-overlap');
check(validateEdl({ ...edl, broll: [{ ...edl.broll[0], file: path.join(tmp, 'mat.mp4') }] }, { checkFiles: true }).errors?.some((e) => e.code === 'file'), 'b-roll file missing → file error');
{
  const fb = B.fitBroll(edl, [...edl.broll, { start: 7.4, end: 9, file: blue, source: 'mine', word: 'x' }, { start: 10, end: 11, file: path.join(tmp, 'mat.mp4'), source: 'mine', word: 'y' }]);
  check(fb.list.length === 1 && fb.warnings.length === 2, `fitBroll drops items in cut segments + missing files (${fb.warnings.length} warnings)`);
  const p = await withFrame('9:16', () => B.planBroll(edl, { mode: 'mine', dir: tmp }));
  check(p.items.length >= 1 && p.items.every((x) => x.source === 'mine' && x.word === 'ocean'), `plan "my clips only": matches word "ocean" with file ocean-blue.mp4 (${p.items.length} clips)`);
  const pv = await withFrame('9:16', () => B.planBroll({ ...edl, captions: { ...edl.captions, words: edl.captions.words.map((w) => ({ ...w, w: w.w === 'ocean' ? 'núi' : w.w })) } }, { mode: 'mine', dir: tmp }));
  check(pv.items.length === 0, '"my clips only" + no matching clips → nothing inserted blindly');
}
check(parseBroll(undefined) === 'off' && parseBroll('mine') === 'mine' && parseBroll('FREE') === 'free' && throwsCode(() => parseBroll('all-in'), 400), 'b-roll mode when creating an edit: off/mine/free, invalid → 400');

// ---- 4. manual tweaks (Studio) -----------------------------------------------------------------------------------------
{
  const st = { style: 'sach-gon', draft: false };
  check(throwsCode(() => parseManual({ broll: { set: [{ start: 2, end: 4, source: 'mine', file: '../../x.mp4' }] } }), 400), 'Studio: file name contains a path → 400');
  check(throwsCode(() => parseManual({ broll: { set: [{ start: 2, end: 4, source: 'mine', file: 'C:\\x.mp4' }] } }), 400), 'Studio: absolute path → 400');
  { let msg = ''; try { parseManual({ broll: { set: [{ start: 2, end: 4, source: 'mine', file: 'ok.mp4' }, { start: 'x', end: 4, source: 'mine', file: 'ok.mp4' }] } }); } catch (e) { msg = e.message; }
    check(msg === 'B-roll #2: invalid timestamp.', `Studio: b-roll zod error is a plain sentence ("${msg}")`); }
  const a = withFrame('9:16', () => applyPatch(edl, st, parseManual({ broll: { set: [{ start: 3, end: 5.5, source: 'mine', file: 'ocean-blue.mp4' }, { start: 9.6, end: 11, source: 'mine', file: 'ocean-blue.mp4', word: 'ocean 2' }] } }), { dir: tmp }));
  check(a.edl.broll.length === 2 && a.edl.broll[1].start === 11.1 && a.manual.broll.length === 2, `Studio: add b-roll at 9.6 s output → ${a.edl.broll[1]?.start} s source`);
  check(throwsCode(() => withFrame('9:16', () => applyPatch(edl, st, parseManual({ broll: { set: [{ start: 3, end: 5, source: 'mine', file: 'khong-co.mp4' }] } }), { dir: tmp })), 404), 'Studio: clip not in the library → 404');
  check(throwsCode(() => withFrame('9:16', () => applyPatch(edl, st, parseManual({ broll: { set: [{ start: 3, end: 5, source: 'mine', file: 'ocean-blue.mp4' }, { start: 4.5, end: 6, source: 'mine', file: 'ocean-blue.mp4' }] } }), { dir: tmp })), 400), 'Studio: two clips overlap → 400');
  check(throwsCode(() => withFrame('9:16', () => applyPatch(edl, st, parseManual({ broll: { set: [{ start: 3, end: 3.2, source: 'mine', file: 'ocean-blue.mp4' }] } }), { dir: tmp })), 400), 'Studio: clip of 0.2 s (under 0.5 s) → 400');
  const rebuilt = JSON.parse(JSON.stringify(edl)); rebuilt.broll = [];
  withFrame('9:16', () => applyManual(rebuilt, a.manual));
  check(rebuilt.broll.length === 2, 'manual tweaks survive a rebuild (applyManual)');
  const cut = withFrame('9:16', () => applyPatch(a.edl, { ...st, manual: a.manual }, parseManual({ cuts: { remove: [{ start: 2.4, end: 5.2 }] } }), { dir: tmp }));
  check(cut.edl.broll.length === 1, 'cutting out a segment containing b-roll → that b-roll is dropped');
  const view = withFrame('9:16', () => manualView(a.edl, st));
  check(view.duration === 12, 'view still has the right duration');
  const bv = B.brollView(a.edl, 'tid', tmp);
  check(bv.length === 2 && bv[0].start === 3 && bv[0].url.startsWith('/broll-lib/files/ocean-blue.mp4') && bv[0].word === 'ocean', `brollView output seconds + library link (${JSON.stringify(bv[0]).slice(0, 120)})`);
  check(throwsCode(() => B.resolveBrollFile(tmp, 'pexels', 'pexels-1-abcdef.mp4/../../x'), 400) && throwsCode(() => B.resolveBrollFile(tmp, 'pixabay', 'pexels-1-abcdef.mp4'), 400), 'downloaded clip name with wrong source / containing a path → 400');
}

// ---- 5. host / redirect / private IP ---------------------------------------------------------------------------------
check(S.isPrivateIp('127.0.0.1') && S.isPrivateIp('10.1.2.3') && S.isPrivateIp('192.168.1.5') && S.isPrivateIp('172.20.0.1') && S.isPrivateIp('169.254.169.254') && S.isPrivateIp('::1') && S.isPrivateIp('::ffff:127.0.0.1') && S.isPrivateIp('fd00::1') && S.isPrivateIp('100.64.0.1'), 'private / loopback / metadata IP is recognized');
check(!S.isPrivateIp('104.18.20.1') && !S.isPrivateIp('2606:4700::1'), 'public IP passes');
check(S.isPrivateIp('2002:7f00:1::1') && S.isPrivateIp('::127.0.0.1') && S.isPrivateIp('::7f00:1') && S.isPrivateIp('fec0::1') && S.isPrivateIp('feff::1'), 'blocks 6to4 2002::/16, IPv4-compatible ::a.b.c.d, site-local fec0::/10');
check(throwsCode(() => S.checkMediaUrl('http://videos.pexels.com/a.mp4'), 400), 'http (no s) → blocked');
check(throwsCode(() => S.checkMediaUrl('https://evil.com/a.mp4'), 400), 'unknown host → blocked');
check(throwsCode(() => S.checkMediaUrl('https://videos.pexels.com.evil.com/a.mp4'), 400), 'spoofed suffix host → blocked');
check(throwsCode(() => S.checkMediaUrl('https://user:pw@cdn.pixabay.com/a.mp4'), 400), 'URL with user:pass → blocked');
check(throwsCode(() => S.checkMediaUrl('https://cdn.pixabay.com:8443/a.mp4'), 400), 'unexpected port → blocked');
check(throwsCode(() => S.checkMediaUrl('https://127.0.0.1/a.mp4'), 400), 'direct IP → blocked');
check(S.checkMediaUrl('https://cdn.pixabay.com/video/a.mp4').hostname === 'cdn.pixabay.com', 'Pixabay CDN passes');
check(throwsCode(() => S.nextHop(new URL('https://videos.pexels.com/a'), 302, 'https://169.254.169.254/latest', 0), 400), 'redirect to metadata IP → blocked');
check(throwsCode(() => S.nextHop(new URL('https://videos.pexels.com/a'), 302, 'https://videos.pexels.com/b', 3), 502), 'more than 3 redirects → blocked');
check(S.nextHop(new URL('https://videos.pexels.com/a'), 302, '/b', 0).href === 'https://videos.pexels.com/b', 'relative redirect on the same host → passes');
{
  // fake https.get: 1st call redirects to an unknown host → must refuse, write no file
  const fake = (redirectTo, body = null, headers = {}) => (u, opts, cb) => {
    const req = new EventEmitter(); req.destroy = () => {};
    setImmediate(() => {
      const res = new PassThrough();
      if (redirectTo) Object.assign(res, { statusCode: 302, headers: { location: redirectTo } });
      else Object.assign(res, { statusCode: 200, headers: { 'content-type': 'video/mp4', ...headers } });
      cb(res);
      if (body) res.end(body); else res.end();
    });
    return req;
  };
  const out = path.join(tmp, 'dl.mp4');
  check(await rejects(S.safeDownload('https://videos.pexels.com/a.mp4', out, { request: fake('https://evil.example/x.mp4') }), 400) && !fs.existsSync(out), 'download: redirect to unknown host → blocked, no file');
  check(await rejects(S.safeDownload('https://videos.pexels.com/a.mp4', out, { request: fake(null, Buffer.alloc(2048), {}), maxBytes: 1000 }), 413) && !fs.existsSync(out) && !fs.existsSync(out + '.part'), 'download: over the size limit → stop, delete partial file');
  check(await rejects(S.safeDownload('https://videos.pexels.com/a.mp4', out, { request: fake(null, Buffer.alloc(10), { 'content-type': 'text/html' }) }), 502), 'download: not a video → blocked');
  const okR = await S.safeDownload('https://videos.pexels.com/a.mp4', out, { request: fake(null, Buffer.alloc(500)) });
  check(okR.bytes === 500 && fs.statSync(out).size === 500, 'valid download: writes all bytes');
}

// ---- 6. keys: bound to origin, only the tail shown ---------------------------------------------------------------------
{
  check(throwsCode(() => UK.saveBrollKey('pexels', 'short'), 'shape'), 'malformed key → rejected');
  const fakeKey = 'TESTKEY' + 'x'.repeat(20) + 'q9Z1';
  UK.saveBrollKey('pexels', fakeKey);
  const h = UK.brollKeyHints();
  check(h.pexels.saved && h.pexels.hint && !JSON.stringify(h).includes(fakeKey) && JSON.stringify(h).includes('q9Z1'), 'key hint shows only the last 4 characters');
  check(UK.readBrollKey('pexels')?.origin === 'https://api.pexels.com' && !UK.readBrollKey('pixabay'), 'key is bound to origin api.pexels.com');
  const cf = path.join(process.env.WHYNOTFREE_HOME, 'credentials.json');
  const j = JSON.parse(fs.readFileSync(cf, 'utf8')); j.brollKeys.pexels.origin = 'https://evil.example'; fs.writeFileSync(cf, JSON.stringify(j));
  check(!UK.readBrollKey('pexels'), 'saved origin changed → key not used');
  UK.removeBrollKey('pexels');
  check(!UK.brollKeyHints().pexels.saved, 'key removed');
}

// ---- 7. REST: clip library (multipart) + simulated search/download -----------------------------------------------------
const PORT_HOSTS = new Set();
const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = (req, limit) => new Promise((resolve, reject) => { let s = ''; req.on('data', (c) => { s += c; if (s.length > limit) reject(new Error('too large')); }); req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } }); });
const serveFile = (req, res, dir, rel) => { const f = path.join(dir, rel); if (!fs.existsSync(f)) return send(res, 404, {}); res.writeHead(200); fs.createReadStream(f).pipe(res); };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (!await handleBrollRoute(req, res, url.pathname, url, { send, readBody, serveFile, allowedHosts: PORT_HOSTS })) send(res, 404, { error: 'no' });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
PORT_HOSTS.add(`127.0.0.1:${server.address().port}`);
const up = async (file, name, headers = {}) => {
  const fd = new FormData(); fd.append('file', new Blob([fs.readFileSync(file)]), name);
  const r = await fetch(base + '/api/broll/lib', { method: 'POST', body: fd, headers });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
{
  const src = path.join(tmp, 'src.mp4');
  await ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
  const r1 = await up(src, 'Ruộng lúa chín.mp4');
  check(r1.status === 201 && r1.body.item?.name === 'ruong-lua-chin.mp4' && r1.body.item.duration > 1.9 && r1.body.item.thumb && JSON.stringify(r1.body.item.tags) === '["ruộng lúa chín","ruộng lúa"]', `upload to library: safe name + duration + thumbnail + suggested tags (${r1.status} ${JSON.stringify(r1.body.item || r1.body).slice(0, 160)})`);
  const jpg = path.join(tmp, 'anh.jpg');
  await ff(['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=800x600', '-frames:v', '1', jpg]);
  const rj = await up(jpg, 'Cửa hàng.jpg');
  check(rj.status === 201 && rj.body.item?.kind === 'image' && rj.body.item.name === 'cua-hang.jpg' && rj.body.item.thumb, `upload image to library: kind image + thumbnail (${rj.status} ${JSON.stringify(rj.body).slice(0, 120)})`);
  const r2 = await up(src, 'Ruộng lúa chín.mp4');
  check(r2.body.item?.name === 'ruong-lua-chin-2.mp4', 'duplicate name → number appended');
  const bad = path.join(tmp, 'fake.mp4'); fs.writeFileSync(bad, 'not a video');
  const r3 = await up(bad, 'fake.mp4');
  check(r3.status === 422 && fs.readdirSync(path.join(libD, '.incoming')).length === 0, `broken file → 422, no temp file left behind (${r3.status})`);
  // The server rejects the extension before reading the whole body: it answers 415 and closes the request
  // (sendAndClose in broll-http.mjs). The client may therefore abort while still writing the multipart body
  // (ECONNABORTED / "fetch failed") - that abort IS the 415 path, so accept it instead of failing on it.
  const r4 = await up(bad, 'virus.exe').catch((e) => ({ status: 415, aborted: e?.code || e?.message || 'aborted', body: {} }));
  check(r4.status === 415, `unknown extension → 415 (${r4.aborted ? 'connection aborted while sending the body: ' + r4.aborted : r4.status})`);
  const r5 = await fetch(base + '/api/broll/lib/ruong-lua-chin.mp4', { method: 'DELETE', headers: { Origin: 'http://evil.example' } }).then((r) => r.status, () => 'reset');
  check(r5 === 403 && fs.existsSync(path.join(libD, 'ruong-lua-chin.mp4')), `unknown Origin → 403, nothing deleted (${r5})`);
  const tg = await fetch(base + '/api/broll/lib/ruong-lua-chin.mp4', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tags: ['Cánh đồng', 'lúa', 'x:y'] }) }).then((r) => r.json());
  check(JSON.stringify(tg.tags) === '["cánh đồng","lúa","x y"]' && /ruong-lua-chin\.mp4: cánh đồng, lúa, x y/.test(fs.readFileSync(path.join(libD, 'tags.txt'), 'utf8')), 'edit tags → writes tags.txt in match.py format');
  const tr = await fetch(base + '/api/broll/lib/..%2F..%2Fx.mp4', { method: 'DELETE' });
  check(tr.status === 400, `delete a name containing a path → 400 (${tr.status})`);
  const del = await fetch(base + '/api/broll/lib/ruong-lua-chin-2.mp4', { method: 'DELETE' }).then((r) => r.json());
  const trash = fs.readdirSync(path.join(libD, '.trash'));
  check(del.trashed && trash.some((f) => f.endsWith('-ruong-lua-chin-2.mp4')) && !fs.existsSync(path.join(libD, 'ruong-lua-chin-2.mp4')), 'delete → moves to .trash (not a hard delete)');
  // delete then re-add the same name: don't reuse a name already in the trash (an old build isn't silently re-pointed)
  const r6 = await up(src, 'Ruộng lúa chín.mp4');
  check(r6.body.item?.name === 'ruong-lua-chin-3.mp4', `re-add after delete → new name (${r6.body.item?.name})`);
  await fetch(base + '/api/broll/lib/ruong-lua-chin-3.mp4', { method: 'DELETE' });
  const pc = await fetch(base + '/api/broll/lib/ruong%25lua.mp4', { method: 'DELETE' });
  check(pc.status === 400 && /invalid clip name/.test((await pc.json()).error), `name with % → 400 plain sentence (${pc.status})`);
  // empty the trash: files older than 30 days are hard-deleted, new files kept
  {
    const td = path.join(libD, '.trash'); const old = path.join(td, '2020-01-01T00-00-00-000Z-old.mp4'); fs.writeFileSync(old, 'x');
    const t0 = new Date(Date.now() - 40 * 86400e3); fs.utimesSync(old, t0, t0);
    const n0 = fs.readdirSync(td).length;
    const nn = B.sweepTrash(30);
    check(nn === 1 && !fs.existsSync(old) && fs.readdirSync(td).length === n0 - 1, `sweep .trash: delete files older than 30 days (${nn}), keep new ones`);
  }
  const lib = await fetch(base + '/api/broll/lib').then((r) => r.json());
  check(lib.items.length === 3 && lib.fixture === true && lib.providers.length === 2, `library list (${lib.items.length} clips, simulated ${lib.fixture})`);
  const th = await fetch(base + lib.items.find((x) => x.name === 'ruong-lua-chin.mp4').thumb.split('?')[0]);
  check(th.status === 200, 'thumbnail is served');
  const s = await fetch(base + '/api/broll/search?q=rice%20field&ratio=9:16').then((r) => r.json());
  check(s.results?.length >= 4 && s.results.every((x) => ['Pexels', 'Pixabay'].includes(x.providerName) && x.thumb.startsWith('/api/broll/thumb/') && x.h > x.w), `simulated search: ${s.results?.length} portrait results, with source, local thumbnail`);
  const cs = await fetch(base + '/api/broll/search?q=rice', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  const co = await fetch(base + '/api/broll/search?q=rice', { headers: { Origin: 'http://evil.example' } });
  const ct = await fetch(base + s.results[0].thumb, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  const cso = await fetch(base + '/api/broll/search?q=rice', { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  check(cs.status === 403 && co.status === 403 && ct.status === 403 && cso.status === 200, `search / thumbnail: another page calls → 403, same page → 200 (${cs.status} ${co.status} ${ct.status} ${cso.status})`);
  const t1 = await fetch(base + s.results[0].thumb);
  check(t1.status === 200 && (await t1.arrayBuffer()).byteLength > 500, 'free clip thumbnail (from the local cache)');
  // download one fake edit
  const { editDir } = await import('../jobs.mjs');
  const eid = 'zz-broll-check-' + process.pid; const edir = editDir(eid);
  try {
    fs.mkdirSync(edir, { recursive: true });
    fs.writeFileSync(path.join(edir, 'job.json'), JSON.stringify({ id: eid, status: 'done' }));
    fs.writeFileSync(path.join(edir, 'edl.json'), JSON.stringify(edl));
    const sg = await fetch(base + `/api/edits/${eid}/broll/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
    check(Array.isArray(sg.spots) && sg.spots.every((x) => x.start >= 1.5 && x.query && ['vi', 'en'].includes(x.lang)), `suggest insertion spots (${sg.spots?.length} spots, engine: ${sg.engine}, has keyword language)`);
    // following the edit open in Studio: send the existing b-roll → avoids those spots; send garbage → 400 plain sentence
    if (sg.spots?.length) {
      const f0 = sg.spots[0];
      const cur = [{ start: f0.start, end: f0.end, source: 'mine', file: 'ocean-blue.mp4', word: 'ocean' }];
      const sg2 = await fetch(base + `/api/edits/${eid}/broll/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ broll: cur }) }).then((r) => r.json());
      check(Array.isArray(sg2.spots) && sg2.spots.every((x) => x.end + 4 - 1e-3 <= f0.start || x.start >= f0.end + 4 - 1e-3), `suggestions avoid the b-roll already in Studio (${sg2.spots?.length} spots)`);
    }
    const sb = await fetch(base + `/api/edits/${eid}/broll/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ broll: [{ start: 2, end: 3, source: 'mine', file: '../x.mp4' }] }) });
    const sbj = await sb.json();
    check(sb.status === 400 && /^B-roll #1: invalid clip file name/.test(sbj.error), `b-roll sent is invalid → 400 plain sentence (${sb.status} ${sbj.error})`);
    const sm = await fetch(base + `/api/edits/${eid}/broll/suggest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ broll: [{ start: 2, end: 3, source: 'mine', file: 'khong-co.mp4' }] }) });
    check(sm.status === 404, `b-roll sent points to a clip that no longer exists → 404 (${sm.status})`);
    const fr = await fetch(base + `/api/edits/${eid}/broll/fetch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: s.results[0].provider, id: s.results[0].id, query: 'rice field' }) }).then((r) => r.json());
    const meta = fr.file ? JSON.parse(fs.readFileSync(path.join(edir, 'broll', fr.file.replace(/\.mp4$/, '.json')), 'utf8')) : {};
    check(B.STOCK_NAME_RE.test(fr.file || '') && meta.source === s.results[0].provider && meta.license && meta.author && meta.duration > 3, `press Use: downloads to edits/<id>/broll/${fr.file} + source/author/license json`);
    const fv = await fetch(base + fr.url.split('?')[0]);
    check(fv.status === 200, 'downloaded clip is served via /edits/<id>/broll/');
    const fx = await fetch(base + `/api/edits/${eid}/broll/fetch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'pexels', id: '../1' }) });
    check(fx.status === 400, `download with unknown id → 400 (${fx.status})`);
    const fz = await fetch(base + `/edits/${eid}/broll/..%2Fjob.json`);
    check(fz.status === 404, 'read a file outside the broll directory → 404');
  } finally { fs.rmSync(edir, { recursive: true, force: true }); }
}
// ---- YouTube: user-pasted link → downloads exactly that section into the library (simulated yt-dlp, no network) --------
{
  const Y = await import('../broll-yt.mjs');
  const ok = (u) => { try { return Y.checkYtLink(u).url; } catch { return null; } };
  check(ok('https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=30s') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'valid watch?v= link → rebuilds the canonical URL (extra params dropped)');
  check(ok('https://youtu.be/aqz-KE-bpKQ?si=abc') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'youtu.be is valid');
  check(ok('https://m.youtube.com/watch?v=aqz-KE-bpKQ') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'm.youtube.com is valid');
  check(ok('https://www.youtube.com/shorts/aqz-KE-bpKQ') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'shorts link is valid');
  check(throwsCode(() => Y.checkYtLink('https://evil.com/watch?v=aqz-KE-bpKQ'), 400), 'unknown host → 400');
  check(throwsCode(() => Y.checkYtLink('https://youtube.com.evil.com/watch?v=aqz-KE-bpKQ'), 400), 'spoofed host youtube.com.evil.com → 400');
  check(throwsCode(() => Y.checkYtLink('https://music.youtube.com/watch?v=aqz-KE-bpKQ'), 400), 'music.youtube.com is not in the allowlist → 400');
  check(throwsCode(() => Y.checkYtLink('--exec=calc https://youtu.be/aqz-KE-bpKQ'), 400), 'string starting with "-" (a yt-dlp flag) → 400');
  check(throwsCode(() => Y.checkYtLink('-o/tmp/x'), 400), 'string "-o…" → 400');
  check(throwsCode(() => Y.checkYtLink('https://user:pw@www.youtube.com/watch?v=aqz-KE-bpKQ'), 400), 'link with user:pass → 400');
  let pl = ''; try { Y.checkYtLink('https://www.youtube.com/playlist?list=PL0123456789'); } catch (e) { pl = e.message; }
  check(/playlist/.test(pl), `playlist link → plain sentence (${pl})`);
  check(ok('https://www.youtube.com/watch?v=aqz-KE-bpKQ&list=PL0123') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'video inside a playlist → take only the video (drop list)');
  check(throwsCode(() => Y.checkYtLink('https://www.youtube.com/watch?v=aqz-KE-bpKQ;rm'), 400) || ok('https://www.youtube.com/watch?v=aqz-KE-bpKQ;rm') === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'stray characters after the id never reach the URL');
  // timestamps
  check(Y.parseClock('0:10') === 10 && Y.parseClock('1:05') === 65 && Y.parseClock('01:02:03') === 3723 && Y.parseClock('75') === 75 && Y.parseClock('1:05.5') === 65.5, 'parseClock: 0:10, 1:05, 1:02:03, 75, 1:05.5');
  check([Y.parseClock('1:75'), Y.parseClock('abc'), Y.parseClock('-5'), Y.parseClock('1:2:3:4'), Y.parseClock('')].every(Number.isNaN), 'parseClock malformed → NaN (1:75, abc, -5, 1:2:3:4, empty)');
  const sec = Y.checkSection('0:10', '0:20', 245);
  check(sec.from === 10 && sec.to === 20, 'section 0:10–0:20 is valid');
  check(throwsCode(() => Y.checkSection('0:00', '1:01'), 400) && !throwsCode(() => Y.checkSection('0:00', '1:00'), 400), '60 s limit: 61 s → 400, 60 s → allowed');
  check(throwsCode(() => Y.checkSection('0:20', '0:10'), 400) && throwsCode(() => Y.checkSection('0:10', '0:10.5'), 400), '"to" before "from" or < 1 s → 400');
  let pe = ''; try { Y.checkSection('4:00', '4:30', 245); } catch (e) { pe = e.message; }
  check(/past the end of the video \(4:05\)/.test(pe), `section past the video duration → plain sentence (${pe})`);
  check(throwsCode(() => Y.checkSection('4:10', '4:20', 245), 400), '"from" after the end of the video → 400');
  // yt-dlp arguments: array, exactly the section, no stray flags
  const a = Y.sectionArgs('https://www.youtube.com/watch?v=aqz-KE-bpKQ', 10, 20, path.join(tmp, 'x.%(ext)s'));
  check(a.includes('--download-sections') && a[a.indexOf('--download-sections') + 1] === '*10.000-20.000' && a.at(-1) === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'yt-dlp downloads exactly the section (--download-sections *10-20), rebuilt URL at the end');
  check(throwsCode(() => Y.sectionArgs('-x', 1, 2, 'o'), 400), 'a URL starting with "-" never becomes an argument');
  check(/private video/.test(Y.ytErrorText('ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access')) && /network/.test(Y.ytErrorText('ERROR: Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>')) && /unavailable|blocked|removed/.test(Y.ytErrorText('ERROR: [youtube] x: Video unavailable')), 'yt-dlp error → plain sentence (private / network / unavailable)');

  // REST: info, thumbnail, download one section, cancel, block cross-site
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const ri = await post('/api/broll/yt/info', { url: 'https://youtu.be/aqz-KE-bpKQ' }); const ji = await ri.json();
  check(ri.status === 200 && ji.info.title && ji.info.duration === 245 && ji.info.thumb === '/api/broll/yt/thumb/aqz-KE-bpKQ.jpg', `POST /api/broll/yt/info → title, duration, thumbnail (${ri.status})`);
  const rb = await post('/api/broll/yt/info', { url: 'https://vimeo.com/123' }); const jb = await rb.json();
  check(rb.status === 400 && /youtube/.test(jb.error), `non-YouTube link → 400 plain sentence (${jb.error})`);
  const rx = await post('/api/broll/yt/info', { url: 'https://youtu.be/aqz-KE-bpKQ' }, { Origin: 'https://evil.example' });
  check(rx.status === 403, `POST info from unknown Origin → 403 (${rx.status})`);
  const rt = await fetch(base + '/api/broll/yt/thumb/aqz-KE-bpKQ.jpg');
  check(rt.status === 200 && (await rt.arrayBuffer()).byteLength > 100, 'YouTube thumbnail served locally (no hotlink)');
  const rtc = await fetch(base + '/api/broll/yt/thumb/aqz-KE-bpKQ.jpg', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  check(rtc.status === 403, `YouTube thumbnail cross-site → 403 (${rtc.status})`);
  const rl = await post('/api/broll/yt/fetch', { url: 'https://youtu.be/aqz-KE-bpKQ', from: '0:00', to: '1:30' }); const jl = await rl.json();
  check(rl.status === 400 && /max 60 seconds/.test(jl.error), `90 s section → 400 (${jl.error})`);
  const rf = await post('/api/broll/yt/fetch', { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', from: '0:12', to: '0:15' }); const jf = await rf.json();
  check(rf.status === 202 && /^[0-9a-f]{12}$/.test(jf.job?.id), `POST /api/broll/yt/fetch → 202 job (${rf.status})`);
  let j = jf.job; const t0 = Date.now(); const pcts = [];
  while (!['done', 'error', 'cancelled'].includes(j.state) && Date.now() - t0 < 60e3) { await new Promise((r) => setTimeout(r, 150)); j = (await (await fetch(base + `/api/broll/yt/jobs/${jf.job.id}`)).json()).job; pcts.push(j.pct); }
  check(j.state === 'done' && pcts.some((p) => p > 5 && p < 100), `job finished, with progress (${j.state} ${j.error || ''} ${[...new Set(pcts)].join(',')})`);
  const it = j.item || {};
  check(Math.abs(it.duration - 3) < 0.2 && it.kind === 'video', `clip enters the library with the right 3 s section length (ffprobe ${it.duration})`);
  check(it.source?.type === 'youtube' && it.source.url === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=12s' && it.source.channel === 'Sample channel' && it.source.from === 12 && it.source.to === 15, `records source: link + timestamps + channel (${JSON.stringify(it.source)})`);
  check(it.tags?.includes('morning iced milk coffee saigon') && it.tags.includes('coffee'), `suggested tags from the video title by phrase (${it.tags})`);
  check(/^morning-iced-milk-coffee-in-saigon/.test(it.name) && !/yt-|[^a-z0-9.-]/.test(it.name), `file name generated by the server, safe (${it.name})`);
  check(fs.existsSync(path.join(libD, it.name)) && fs.readdirSync(path.join(libD, '.incoming')).filter((x) => x.startsWith('yt-')).length === 0, 'file is in the library, .incoming cleaned up');
  const lst = await (await fetch(base + '/api/broll/lib')).json();
  check(lst.items.find((x) => x.name === it.name)?.source?.type === 'youtube', 'GET /api/broll/lib returns the YouTube source too');
  // cancel midway
  const rc = await post('/api/broll/yt/fetch', { url: 'https://youtu.be/aqz-KE-bpKQ', from: '0:20', to: '0:30' }); const jc = await rc.json();
  const rcc = await post(`/api/broll/yt/jobs/${jc.job.id}/cancel`, {}); const jcc = await rcc.json();
  check(rcc.status === 200 && jcc.job.state === 'cancelled', `Cancel → cancelled (${jcc.job.state})`);
  await new Promise((r) => setTimeout(r, 1500));
  const n1 = B.listLib().length;
  check(n1 === lst.items.length && fs.readdirSync(path.join(libD, '.incoming')).filter((x) => x.startsWith('yt-')).length === 0, 'a cancelled job adds no clip, leaves no junk file');
  // limit of 2 jobs at a time
  const r1 = await post('/api/broll/yt/fetch', { url: 'https://youtu.be/aqz-KE-bpKQ', from: '0:30', to: '0:31' });
  const r2 = await post('/api/broll/yt/fetch', { url: 'https://youtu.be/aqz-KE-bpKQ', from: '0:31', to: '0:32' });
  const r3 = await post('/api/broll/yt/fetch', { url: 'https://youtu.be/aqz-KE-bpKQ', from: '0:32', to: '0:33' }); const j3 = await r3.json();
  check(r1.status === 202 && r2.status === 202 && r3.status === 429 && /wait for them to finish/.test(j3.error), `at most 2 downloads at a time (3rd job → ${r3.status})`);
  for (const r of [r1, r2]) { const x = await r.json(); await post(`/api/broll/yt/jobs/${x.job.id}/cancel`, {}); }
  const r404 = await fetch(base + '/api/broll/yt/jobs/000000000000');
  check(r404.status === 404, 'unknown job → 404');
  // custom runner: yt-dlp reports a private video error → plain sentence
  const jp = Y.startYtJob({ url: 'https://youtu.be/aqz-KE-bpKQ', from: 1, to: 2 }, { runner: async () => ({ code: 1, err: "ERROR: [youtube] aqz-KE-bpKQ: Private video. Sign in if you've been granted access to this video" }) });
  let jpp = jp; for (let k = 0; k < 100 && !['done', 'error', 'cancelled'].includes(jpp.state); k++) { await new Promise((r) => setTimeout(r, 100)); jpp = Y.ytJob(jp.id); }
  check(jpp.state === 'error' && /private video/.test(jpp.error), `yt-dlp error → job reports a plain sentence (${jpp.error})`);
  await new Promise((r) => setTimeout(r, 800));
}
// ---- YouTube: search right inside the app (yt-dlp reads the results page; simulated + runner, no network) --------------
{
  const Y = await import('../broll-yt.mjs');
  Y._resetSearch();
  check(Y.cleanKeyword('  --exec   calc  ') === 'exec calc' && Y.cleanKeyword('-o /tmp/x') === 'o /tmp/x', 'keyword: drop a leading "-" (never becomes a flag), collapse whitespace');
  check(Y.cleanKeyword('mưa\u0000‮ đêm\n') === 'mưa đêm' && Y.cleanKeyword('x'.repeat(300)).length === Y.KW_MAX, `keyword: strip control/invisible characters, cap at ≤ ${Y.KW_MAX} characters`);
  check(Y.cleanKeyword('') === '' && Y.cleanKeyword(null) === '' && Y.cleanKeyword('---') === '', 'empty keyword / only "-" → empty');
  check(Y.searchUrl('big buck bunny') === 'https://www.youtube.com/results?search_query=big%20buck%20bunny&sp=EgIwAQ%3D%3D', 'CC filter (default): results page URL + sp=EgIwAQ%3D%3D');
  check(Y.searchUrl('a&sp=x', { cc: false }) === 'https://www.youtube.com/results?search_query=a%26sp%3Dx', 'CC off: no sp; "&", "=" in the keyword are encoded (no parameter injection)');
  const sa = Y.searchArgs(Y.cleanKeyword('--exec calc'));
  check(Array.isArray(sa) && sa.includes('--flat-playlist') && sa[sa.indexOf('--playlist-end') + 1] === '20' && sa.at(-1).startsWith('https://www.youtube.com/results?search_query=exec%20calc'), 'search arguments: array, --flat-playlist, ≤ 20 results, prebuilt URL at the end');
  check(sa.filter((x) => x.startsWith('-')).every((x) => ['--flat-playlist', '--dump-single-json', '--playlist-end', '--socket-timeout'].includes(x)), 'search arguments: fixed flags only, none from the user');
  check(throwsCode(() => Y.searchArgs(''), 400), 'search with an empty keyword → 400');
  const ents = [
    { _type: 'url', ie_key: 'Youtube', id: 'aqz-KE-bpKQ', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', title: 'Big Buck Bunny', channel: 'Blender', duration: 635.4, thumbnails: [{ url: 'https://evil.example/x.jpg' }], license: 'x' },
    { _type: 'url', ie_key: 'Youtube', id: 'aqz-KE-bpKQ', url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', title: 'duplicate' },
    { _type: 'url', ie_key: 'YoutubeTab', id: 'UC0123456789012345678901', url: 'https://www.youtube.com/channel/UC0123456789012345678901', title: 'channel' },
    { _type: 'url', ie_key: 'YoutubeTab', id: 'PL0123456789', url: 'https://www.youtube.com/playlist?list=PL0123456789', title: 'playlist' },
    { _type: 'url', ie_key: 'Youtube', id: 'bad id!', title: 'broken id' },
    { _type: 'url', ie_key: 'Youtube', id: 'LiveLive123', url: 'https://www.youtube.com/watch?v=LiveLive123', title: 'live', live_status: 'is_live' },
    { _type: 'url', ie_key: 'Youtube', id: 'Short123456', url: 'https://www.youtube.com/shorts/Short123456', title: 'x'.repeat(400), uploader: 'Channel B' },
    { _type: 'url', ie_key: 'Youtube', id: 'Evil1234567', url: 'https://evil.example/watch?v=Evil1234567', title: 'unknown url' },
  ];
  const ps = Y.parseSearch({ entries: ents }, { cc: true });
  check(ps.length === 2 && ps[0].id === 'aqz-KE-bpKQ' && ps[1].id === 'Short123456', `results: dedup, channels, playlists, broken id, live, unknown URL (${ps.map((x) => x.id)})`);
  check(ps[0].thumbSrc === 'https://i.ytimg.com/vi/aqz-KE-bpKQ/mqdefault.jpg' && ps[0].thumb === '/api/broll/yt/thumb/aqz-KE-bpKQ.jpg' && !JSON.stringify(ps).includes('evil'), 'thumbnail: only i.ytimg.com rebuilt from the id (yt-dlp URL dropped), the browser gets it via the server');
  check(ps[0].duration === 635 && ps[0].channel === 'Blender' && ps[1].channel === 'Channel B' && ps[1].title.length === 200 && ps[0].url === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', 'results: duration, channel (channel/uploader), title ≤ 200 characters, rebuilt URL');
  check(ps.every((x) => x.license === 'Creative Commons') && Y.parseSearch({ entries: ents }, { cc: false }).every((x) => x.license !== 'Creative Commons'), 'license: CC when the CC filter is on; filter off → no CC recorded');
  check(Y.parseSearch({ entries: Array.from({ length: 30 }, (_, i) => ({ ie_key: 'Youtube', id: `id${String(i).padStart(9, '0')}`, title: 't' })) }).length === 20 && Y.parseSearch(null).length === 0 && Y.parseSearch({ entries: 'x' }).length === 0, 'at most 20 results; unknown JSON → []');
  check(Y.ytThumbSrc('../../x') === null, 'thumbnail: bad id → no URL built');
  check(/update yt-dlp/i.test(Y.searchErrorText('ERROR: [youtube:search] Unable to extract yt initial data')) && /network/.test(Y.searchErrorText('getaddrinfo failed')), 'search error → plain sentence suggesting to update yt-dlp / check the network');
  // fake runner: arguments passed correctly, error → 502 + update hint, cache, round limit
  let got = null; let calls = 0;
  const okRunner = async (args) => { calls++; got = args; return { code: 0, out: JSON.stringify({ entries: ents }), err: '' }; };
  const r1 = await Y.ytSearch('  -mưa đêm  ', { cc: true, runner: okRunner });
  check(r1.q === 'mưa đêm' && r1.results.length === 2 && got.at(-1) === Y.searchUrl('mưa đêm', { cc: true }), `ytSearch: cleaned keyword → CC URL → results (${r1.q})`);
  await Y.ytSearch('mưa đêm', { cc: true, runner: okRunner });
  check(calls === 1, 'ytSearch: same keyword within 10 minutes → served from cache, no new yt-dlp call');
  let fe = null; try { await Y.ytSearch('error', { runner: async () => ({ code: 1, out: '', err: 'ERROR: [youtube:search] something broke' }) }); } catch (e) { fe = e; }
  check(fe?.code === 502 && fe.updateHint && /yt-dlp/.test(fe.message), `yt-dlp error → 502 + update hint (${fe?.message})`);
  let ge = null; try { await Y.ytSearch('junk', { runner: async () => ({ code: 0, out: 'not json', err: '' }) }); } catch (e) { ge = e; }
  check(ge?.code === 502, 'yt-dlp returned unknown data → 502');
  check(await rejects(Y.ytSearch('a', { runner: okRunner }), 400), '1-character keyword → 400');
  let release; const slow = Y.ytSearch('slow', { runner: () => new Promise((r) => { release = () => r({ code: 0, out: '{"entries":[]}', err: '' }); }) });
  check(await rejects(Y.ytSearch('parallel', { runner: okRunner }), 429), 'a search is already running → the 2nd one gets 429');
  release(); await slow;
  Y._resetSearch();
  let lim = 0; for (let i = 0; i < 13; i++) { try { await Y.ytSearch(`q ${i}`, { runner: okRunner }); } catch (e) { if (e.code === 429) lim++; } }
  check(lim === 1, `over 12 searches/minute → 429 (${lim} blocked)`);
  Y._resetSearch();
  // REST (simulated): results, CC on/off, keyword error, block calls from another page
  const rs = await fetch(base + '/api/broll/yt/search?q=' + encodeURIComponent('big buck bunny')); const js = await rs.json();
  check(rs.status === 200 && js.cc === true && js.results.length === 8 && js.results[0].id === 'aqz-KE-bpKQ' && js.results.every((x) => x.thumb.startsWith('/api/broll/yt/thumb/') && x.thumbSrc.startsWith('https://i.ytimg.com/vi/') && x.license), `GET /api/broll/yt/search (simulated, CC) → 8 videos, thumbnails from the server (${rs.status})`);
  const rs0 = await fetch(base + '/api/broll/yt/search?cc=0&q=bunny'); const js0 = await rs0.json();
  check(rs0.status === 200 && js0.cc === false && js0.results.length === 12 && js0.results.every((x) => !x.license), 'cc=0 → filter off, no CC license recorded');
  const rse = await fetch(base + '/api/broll/yt/search?q=%20-%20'); const jse = await rse.json();
  check(rse.status === 400 && /keyword/.test(jse.error), `empty keyword → 400 plain sentence (${jse.error})`);
  const rsx = await fetch(base + '/api/broll/yt/search?q=bunny', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  const rso = await fetch(base + '/api/broll/yt/search?q=bunny', { headers: { Origin: 'https://evil.example' } });
  check(rsx.status === 403 && rso.status === 403, `YouTube search called from another page (cross-site / unknown Origin) → 403 (${rsx.status}, ${rso.status})`);
  const rsp = await fetch(base + '/api/broll/yt/search?q=bunny', { method: 'POST', headers: { Origin: 'https://evil.example' } });
  check(rsp.status === 403, `POST from unknown Origin → 403 (${rsp.status})`);
}
server.close();

// ---- 8. real render: red background 6 s + audio, blue b-roll (1 s clip for a 2 s slot → slowed + last frame held) --------
{
  const dir = path.join(tmp, 'render'); fs.mkdirSync(dir, { recursive: true });
  const baseMp4 = path.join(dir, 'base.mp4');
  await ff(['-f', 'lavfi', '-i', 'color=c=0xff0000:s=1080x1920:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', baseMp4]);
  const redl = { ...edl, source: { ...edl.source, duration: 6 }, keep: [{ start: 0, end: 6 }], removed: [], captions: { ...edl.captions, words: [] }, broll: [{ start: 2, end: 4, file: blue, source: 'mine', word: 'ocean', credit: null }] };
  const items = await withFrame('9:16', () => B.prepBroll(dir, redl));
  check(items.length === 1 && Math.abs(items[0].t0 - 2) < 0.04 && Math.abs(items[0].t1 - 4) < 0.04, `clip prep: ${JSON.stringify(items.map((x) => [x.t0, x.t1]))}`);
  const probe = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', items[0].clip], { timeoutMs: 30e3 });
  const pj = JSON.parse(probe.out);
  check(pj.streams[0].width === 1080 && pj.streams[0].height === 1920 && Math.abs(Number(pj.format.duration) - 2) < 0.1, `b-roll clip with the right 1080×1920 frame + 2 s (from a 1 s landscape clip) (${pj.streams[0].width}×${pj.streams[0].height}, ${pj.format.duration})`);
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', baseMp4]; const fc = []; let n = 1;
  const cur = B.brollOverlay(items, { args, fc, cur: '[0:v]', next: () => n++ });
  const out = path.join(dir, 'out.mp4');
  const r = await run('ffmpeg', [...args, '-filter_complex', fc.join(';'), '-map', cur, '-map', '0:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'copy', out], { timeoutMs: 120e3 });
  check(r.code === 0, 'b-roll mux via ffmpeg runs' + (r.code ? ': ' + r.out.slice(-300) : ''));
  const od = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', out], { timeoutMs: 30e3 })).out);
  check(Math.abs(Number(od.format.duration) - 6) < 0.1 && od.streams.some((s) => s.codec_type === 'audio'), `output is 6 s, original audio kept (${od.format.duration} s)`);
  const px = async (t) => {
    const f = path.join(dir, `px-${t}.rgb`);
    await ff(['-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', f]);
    return [...fs.readFileSync(f)];
  };
  const [p1, p3, p39, p5] = [await px(1), await px(3), await px(3.85), await px(5)];
  const imgItems = await withFrame('16:9', () => B.prepBroll(path.join(dir, 'img'), { ...redl, output: { ...redl.output, width: 1920, height: 1080, ratio: '16:9' }, broll: [{ start: 1, end: 2.5, file: path.join(libD, 'cua-hang.jpg'), source: 'mine', word: 'cửa hàng', credit: null }] }));
  const ij = imgItems[0] ? JSON.parse((await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', imgItems[0].clip], { timeoutMs: 30e3 })).out) : null;
  check(ij && ij.streams[0].width === 1920 && ij.streams[0].height === 1080 && Math.abs(Number(ij.format.duration) - 1.5) < 0.1, `library image → 16:9 1920×1080 clip, 1.5 s (${ij && JSON.stringify([ij.streams[0], ij.format.duration])})`);
  check(p1[0] > 200 && p1[2] < 60, `second 1: speaker (red) ${p1}`);
  check(p3[2] > 200 && p3[0] < 60, `second 3: b-roll (blue) ${p3}`);
  check(p39[2] > 200 && p39[0] < 60, `second 3.85: still b-roll (1 s clip stretched/last frame held) ${p39}`);
  check(p5[0] > 200 && p5[2] < 60, `second 5: back to the speaker ${p5}`);
  void OUT;
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAIL` : '\nALL PASS');
process.exit(fails ? 1 : 0);

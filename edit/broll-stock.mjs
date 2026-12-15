// Free b-roll clips: Pexels Videos + Pixabay Videos (the user's keys, generator/user-key.mjs).
// API docs (checked 12/2026):
//   Pexels  GET https://api.pexels.com/v1/videos/search?query=&orientation=portrait|landscape|square&size=&locale=vi-VN&per_page≤80
//           header "Authorization: <key>"; 200 requests/hour, 20,000/month; credit "Video from Pexels" + the author's name and page link.
//   Pixabay GET https://pixabay.com/api/videos/?key=&q=(≤100 chars)&lang=en&per_page=3–200&safesearch=true
//           100 requests/60 s; results MUST be cached for 24 hours; no permanent hotlinking (download locally); show the source with the results.
// Safe downloading: https only, official CDN hosts only (list below), re-check the host on every redirect, block private IPs
// at DNS resolution time (a lookup dedicated to the socket), size + time limits; self-generated file names, ffprobe checks.
// Keys: sent only to the origin they were saved for; never written to logs/errors/child process env.
// Simulation (no network/key): WHYNOTFREE_BROLL_FIXTURE=1 → sample results from ffmpeg-generated clips in <library>/.cache/fixture/.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import crypto from 'node:crypto';
import { run } from '../engine/lib.mjs';
import { readBrollKey, BROLL_PROVIDERS } from '../generator/user-key.mjs';
import { cacheDir, probeMedia, makeThumb, STOCK_NAME_RE } from './broll.mjs';

export const PROVIDERS = ['pexels', 'pixabay'];
export const MEDIA_HOSTS = new Set(['videos.pexels.com', 'images.pexels.com', 'cdn.pixabay.com']);
export const MAX_VIDEO_BYTES = 150 * 1024 ** 2;
export const MAX_THUMB_BYTES = 3 * 1024 ** 2;
const SEARCH_TTL = 24 * 3600e3; // Pixabay requires 24 h caching (shared by both)
const LICENSE = { pexels: 'Pexels License (free to use, attribution not required)', pixabay: 'Pixabay Content License (free to use)' };
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });
export const fixtureOn = () => process.env.WHYNOTFREE_BROLL_FIXTURE === '1';
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** Which providers are usable (key present, or simulating). */
export function providersReady() { return PROVIDERS.filter((p) => fixtureOn() || !!readBrollKey(p)); }

// ---- address checks ----------------------------------------------------------------------------------------------------
/** Is the IP private / loopback / link-local / multicast / reserved? (including IPv4 mapped in IPv6) */
export function isPrivateIp(ip) {
  let s = String(ip || '').toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s); if (mapped) s = mapped[1];
  if (net.isIPv4(s)) {
    const [a, b] = s.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(s)) {
    // ::a.b.c.d (old IPv4-compatible) and the hex form ::7f00:1 → block them all; 2002::/16 = 6to4 (an IPv4 packet inside); fec0::/10 site-local
    return s === '::' || s === '::1' || /^::(\d+\.\d+\.\d+\.\d+|[0-9a-f]{1,4}:[0-9a-f]{1,4})$/.test(s) || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^fe[c-f]/.test(s)
      || /^ff/.test(s) || /^::ffff:/.test(s) || /^64:ff9b:/.test(s) || /^2002:/.test(s);
  }
  return true; // not an IP: treat as unsafe
}
/** Valid clip download URL: https, default port, no user:pass, host in the CDN list. Returns URL | throw 400. */
export function checkMediaUrl(u, hosts = MEDIA_HOSTS) {
  let x; try { x = new URL(String(u)); } catch { throw httpErr(400, 'invalid clip address'); }
  if (x.protocol !== 'https:' || x.username || x.password || (x.port && x.port !== '443')) throw httpErr(400, 'the clip address must be https on Pexels/Pixabay');
  if (!hosts.has(x.hostname.toLowerCase())) throw httpErr(400, `not downloading from an unknown host (${x.hostname})`);
  return x;
}
/** One redirect step: returns the next URL (host re-checked) or throws. hops: redirects so far. */
export function nextHop(cur, status, location, hops, max = 3, hosts = MEDIA_HOSTS) {
  if (![301, 302, 303, 307, 308].includes(status)) return null;
  if (hops >= max) throw httpErr(502, 'too many redirects');
  if (!location) throw httpErr(502, 'redirect without a location');
  return checkMediaUrl(new URL(location, cur).href, hosts);
}
/** dns.lookup returning only public addresses (stops a CDN host resolving to a private network). */
function safeLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = (addrs || []).filter((a) => !isPrivateIp(a.address));
    if (!ok.length || ok.length !== addrs.length) return cb(httpErr(400, `server ${host} resolves to a private address, blocked`));
    if (opts && opts.all) return cb(null, ok);
    return cb(null, ok[0].address, ok[0].family);
  });
}

/**
 * Downloads one file from a CDN to out (written as .part then renamed). Checks the host each step, the IP at connect time, size, time.
 * request: function replacing https.get (for tests). Returns {bytes, type}.
 */
export async function safeDownload(url, out, { maxBytes = MAX_VIDEO_BYTES, timeoutMs = 90e3, accept = /^(video|image)\//, request = https.get, hosts = MEDIA_HOSTS } = {}) {
  let cur = checkMediaUrl(url, hosts);
  const deadline = Date.now() + timeoutMs;
  for (let hops = 0; ; hops++) {
    const r = await new Promise((resolve, reject) => {
      const left = deadline - Date.now();
      if (left <= 0) return reject(httpErr(504, 'clip download timed out'));
      const req = request(cur, { lookup: safeLookup, timeout: Math.min(left, 30e3), headers: { 'User-Agent': 'WhynotFree/1 (b-roll)', Accept: '*/*' } }, (res) => resolve({ res, req }));
      req.on('timeout', () => req.destroy(httpErr(504, 'clip download timed out')));
      req.on('error', reject);
    });
    const { res } = r;
    const nxt = nextHop(cur, res.statusCode, res.headers.location, hops, 3, hosts);
    if (nxt) { res.resume(); cur = nxt; continue; }
    if (res.statusCode !== 200) { res.resume(); throw httpErr(502, `the clip server returned ${res.statusCode}`); }
    const type = String(res.headers['content-type'] || '');
    if (!accept.test(type)) { res.resume(); throw httpErr(502, `the downloaded file is not a video/image (${type.slice(0, 40) || '?'})`); }
    const len = Number(res.headers['content-length']);
    if (Number.isFinite(len) && len > maxBytes) { res.resume(); throw httpErr(413, `clip too large (${Math.round(len / 1e6)} MB, max ${Math.round(maxBytes / 1e6)} MB)`); }
    const tmp = out + '.part';
    let bytes = 0;
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      const timer = setTimeout(() => { res.destroy(httpErr(504, 'clip download timed out')); }, Math.max(1000, deadline - Date.now()));
      const fail = (e) => { clearTimeout(timer); ws.destroy(); fs.rmSync(tmp, { force: true }); reject(e); };
      res.on('data', (c) => { bytes += c.length; if (bytes > maxBytes) res.destroy(httpErr(413, `clip too large (max ${Math.round(maxBytes / 1e6)} MB)`)); });
      res.on('error', fail); ws.on('error', fail);
      res.on('aborted', () => fail(httpErr(502, 'clip download aborted')));
      ws.on('finish', () => { clearTimeout(timer); resolve(); });
      res.pipe(ws);
    });
    fs.renameSync(tmp, out);
    return { bytes, type };
  }
}

// ---- search API calls (the key lives only in the header/params of the right origin) ----------------------------------------------------
async function apiGet(provider, url, headers) {
  if (new URL(url).origin !== BROLL_PROVIDERS[provider]) throw new Error('origin API sai');
  let r;
  try { r = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15e3) }); } catch { throw httpErr(503, `could not reach ${provider === 'pexels' ? 'Pexels' : 'Pixabay'} (check your connection)`); }
  if (r.status === 401 || r.status === 403) throw httpErr(401, `${provider === 'pexels' ? 'Pexels' : 'Pixabay'} key rejected: check the key in "Free clips"`);
  if (r.status === 429) throw httpErr(429, `${provider === 'pexels' ? 'Pexels' : 'Pixabay'} is rate-limiting searches, retry in a few minutes`);
  if (!r.ok) throw httpErr(502, `${provider === 'pexels' ? 'Pexels' : 'Pixabay'} returned ${r.status}`);
  return r.json();
}
const pickFiles = (files) => files.filter((f) => f && f.link && f.width > 0 && f.height > 0);
function normPexels(v) {
  const files = pickFiles((v.video_files || []).map((f) => ({ w: f.width, h: f.height, link: f.link, type: f.file_type })))
    .filter((f) => /mp4/.test(f.type || 'video/mp4'));
  return { provider: 'pexels', id: String(v.id), w: v.width, h: v.height, duration: v.duration, page: v.url, author: v.user?.name || '', authorUrl: v.user?.url || '', thumbRemote: v.image || v.video_pictures?.[0]?.picture || null, files };
}
function normPixabay(h) {
  const files = pickFiles(['large', 'medium', 'small', 'tiny'].map((k) => h.videos?.[k]).filter(Boolean).map((f) => ({ w: f.width, h: f.height, link: f.url, type: 'video/mp4' })));
  const th = ['medium', 'small', 'large', 'tiny'].map((k) => h.videos?.[k]?.thumbnail).find(Boolean) || null;
  return { provider: 'pixabay', id: String(h.id), w: files[0]?.w || 0, h: files[0]?.h || 0, duration: h.duration, page: h.pageURL, author: h.user || '', authorUrl: h.user && h.user_id ? `https://pixabay.com/users/${encodeURIComponent(h.user)}-${h.user_id}/` : '', thumbRemote: th, files };
}

const searchDir = () => path.join(cacheDir(), 'search');
const itemsFile = () => path.join(cacheDir(), 'items.json');
/** Remembers results by provider:id (so the client sends only ids, never URLs). Keeps at most the 3000 newest. */
function remember(list) {
  const all = readJson(itemsFile(), {}) || {};
  for (const it of list) all[`${it.provider}:${it.id}`] = { ...it, at: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > 3000) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 3000)) delete all[k];
  fs.mkdirSync(cacheDir(), { recursive: true });
  const tmp = `${itemsFile()}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`; fs.writeFileSync(tmp, JSON.stringify(all)); fs.renameSync(tmp, itemsFile());
}
export function knownItem(provider, id) {
  if (!PROVIDERS.includes(provider) || !/^\d{1,14}$/.test(String(id))) return null;
  return (readJson(itemsFile(), {}) || {})[`${provider}:${id}`] || null;
}
/** Shape matching the frame: vertical for 9:16/3:4, horizontal for 16:9/4:3. */
const orientOk = (it, o) => (o === 'portrait' ? it.h > it.w : o === 'landscape' ? it.w > it.h : true);

/**
 * Searches clips: query (≤ 100 characters), orientation, locale. Returns [{provider, id, w, h, duration, page, author, authorUrl, thumb}]
 * (thumb is a local path /api/broll/thumb/…). Cached 24 hours on disk.
 */
export async function searchStock(query, { orientation = 'portrait', providers = providersReady(), perProvider = 6, lang = 'vi' } = {}) {
  const q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!q) throw httpErr(400, 'a keyword is needed to search clips');
  const out = [];
  const errors = [];
  for (const p of providers) {
    try {
      const key = crypto.createHash('sha1').update(JSON.stringify([p, q.toLowerCase(), orientation, lang, fixtureOn()])).digest('hex');
      const f = path.join(searchDir(), `${key}.json`);
      let list = null;
      const c = readJson(f);
      if (c && Date.now() - c.at < SEARCH_TTL) list = c.list;
      if (!list) {
        list = fixtureOn() ? await fixtureSearch(p, q, orientation) : await liveSearch(p, q, orientation, lang, perProvider);
        fs.mkdirSync(searchDir(), { recursive: true });
        const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), list })); fs.renameSync(tmp, f);
      }
      remember(list);
      out.push(...list.filter((it) => it.files.length).sort((a, b) => Number(orientOk(b, orientation)) - Number(orientOk(a, orientation))).slice(0, perProvider));
    } catch (e) { errors.push(e); }
  }
  if (!out.length && errors.length) throw errors[0];
  return out.map(publicItem);
}
async function liveSearch(p, q, orientation, lang, n) {
  if (p === 'pexels') {
    const k = readBrollKey('pexels'); if (!k) throw httpErr(401, 'no Pexels key yet');
    const u = new URL('/v1/videos/search', k.origin);
    u.search = new URLSearchParams({ query: q, orientation, size: 'medium', per_page: String(Math.max(n * 2, 8)), locale: lang === 'vi' ? 'vi-VN' : 'en-US' }).toString();
    const j = await apiGet('pexels', u.href, { Authorization: k.key });
    return (j.videos || []).map(normPexels);
  }
  const k = readBrollKey('pixabay'); if (!k) throw httpErr(401, 'no Pixabay key yet');
  const u = new URL('/api/videos/', k.origin);
  u.search = new URLSearchParams({ key: k.key, q, lang: lang === 'vi' ? 'vi' : 'en', safesearch: 'true', per_page: String(Math.max(n * 2, 8)), video_type: 'film' }).toString();
  const j = await apiGet('pixabay', u.href, {});
  return (j.hits || []).map(normPixabay);
}
export const publicItem = (it) => ({
  provider: it.provider, id: it.id, w: it.w, h: it.h, duration: it.duration, page: safeLink(it.page), author: String(it.author || '').slice(0, 80), authorUrl: safeLink(it.authorUrl),
  thumb: `/api/broll/thumb/${it.provider}/${it.id}.jpg`, providerName: it.provider === 'pexels' ? 'Pexels' : 'Pixabay',
});
const safeLink = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' && /(^|\.)(pexels|pixabay)\.com$/.test(x.hostname) ? x.href : null; } catch { return null; } };

/** Best file of one result: matching orientation, 720p–1080p (short side), otherwise the closest. */
export function bestFile(it, orientation = 'portrait') {
  const score = (f) => {
    const short = Math.min(f.w, f.h);
    const inRange = short >= 700 && short <= 1100 ? 0 : short < 700 ? (700 - short) / 100 : (short - 1100) / 300;
    return (orientOk(f, orientation) ? 0 : 5) + inRange;
  };
  return [...it.files].sort((a, b) => score(a) - score(b))[0] || null;
}

/** One task per key at a time (several requests for the same thumb/clip → they share one wait, no clobbering temp files). */
const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => fn())().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Preview image (downloaded into the cache, served locally — never hotlinked). Returns the file path. */
export function thumbFile(provider, id) { return once(`thumb:${provider}:${id}`, () => thumbFileIn(provider, id)); }
async function thumbFileIn(provider, id) {
  const it = knownItem(provider, id);
  if (!it) throw httpErr(404, 'no such result (search again)');
  const f = path.join(cacheDir(), 'thumbs', `${provider}-${id}.jpg`);
  if (fs.existsSync(f)) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (it.fixture) { await makeThumb(it.fixture, f, 1); return f; }
  if (!it.thumbRemote) throw httpErr(404, 'the result has no preview image');
  await safeDownload(it.thumbRemote, f, { maxBytes: MAX_THUMB_BYTES, accept: /^image\//, timeoutMs: 20e3 });
  return f;
}

/**
 * Downloads one result to edits/<id>/broll/<provider>-<id>-<6 hex>.mp4 + .json (source, author, link, license) + .jpg.
 * ffprobe check (has a picture, long enough). Returns {file, name, source, credit, duration}.
 */
export async function fetchStock(editDir, provider, id, { orientation = 'portrait', query = '' } = {}) {
  const it = knownItem(provider, id);
  if (!it) throw httpErr(404, 'no such result (search again then press Use)');
  const dir = path.join(editDir, 'broll'); fs.mkdirSync(dir, { recursive: true });
  // already downloaded this clip for this edit → reuse it
  const had = fs.readdirSync(dir).find((f) => f.startsWith(`${provider}-${it.id}-`) && STOCK_NAME_RE.test(f));
  if (had) {
    const file = path.join(dir, had); const j = readJson(file.replace(/\.mp4$/, '.json'), {});
    return { file, name: had, source: provider, credit: creditFrom(it), duration: j.duration ?? null };
  }
  const name = `${provider}-${it.id}-${crypto.randomBytes(3).toString('hex')}.mp4`;
  if (!STOCK_NAME_RE.test(name)) throw httpErr(400, 'invalid clip name');
  const file = path.join(dir, name);
  try {
    if (it.fixture) fs.copyFileSync(it.fixture, file);
    else {
      const best = bestFile(it, orientation);
      if (!best) throw httpErr(404, 'the result has no usable video file');
      await safeDownload(best.link, file, { maxBytes: MAX_VIDEO_BYTES, accept: /^(video\/|application\/octet-stream)/ });
    }
    const info = await probeMedia(file);
    if (info.kind !== 'video') throw httpErr(422, 'the downloaded file is not a video');
    try { await makeThumb(file, file.replace(/\.mp4$/, '.jpg'), info.duration); } catch { /* no thumbnail */ }
    const credit = creditFrom(it);
    fs.writeFileSync(file.replace(/\.mp4$/, '.json'), JSON.stringify({
      source: provider, id: it.id, author: credit.author, authorUrl: credit.authorUrl, pageUrl: credit.page, license: credit.license,
      query: String(query).slice(0, 100), width: info.width, height: info.height, duration: info.duration, downloadedAt: new Date().toISOString(), fixture: !!it.fixture,
    }, null, 1));
    return { file, name, source: provider, credit, duration: info.duration };
  } catch (e) {
    for (const x of [file, file + '.part', file.replace(/\.mp4$/, '.jpg')]) fs.rmSync(x, { force: true });
    throw e;
  }
}
const creditFrom = (it) => ({ id: it.id, author: String(it.author || '').slice(0, 120), authorUrl: safeLink(it.authorUrl), page: safeLink(it.page), license: LICENSE[it.provider] });

/** For build time ("My clips + free clips"): search then download the best result. */
export function stockPicker() {
  return {
    available: () => providersReady().length > 0,
    async pick(query, { orientation, dir, minDur = 0 }) {
      const res = await searchStock(query, { orientation, perProvider: 4 });
      const it = res.find((x) => (x.duration || 0) >= minDur * 0.75) || res[0];
      if (!it) return null;
      const got = await fetchStock(dir, it.provider, it.id, { orientation, query });
      return { file: got.file, source: got.source, credit: got.credit };
    },
  };
}

// ---- simulation --------------------------------------------------------------------------------------------------------
const FIX_SRC = ['testsrc2', 'smptehdbars', 'mandelbrot', 'rgbtestsrc', 'cellauto', 'life'];
/** 6 sample vertical/horizontal 4 s clips made with ffmpeg lavfi (generated once). */
function fixtureClip(k, orientation) { return once(`fix:${k}:${orientation}`, () => fixtureClipIn(k, orientation)); }
async function fixtureClipIn(k, orientation) {
  const [w, h] = orientation === 'landscape' ? [1280, 720] : [720, 1280];
  const f = path.join(cacheDir(), 'fixture', `${FIX_SRC[k]}-${w}x${h}.mp4`);
  if (fs.existsSync(f)) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const src = FIX_SRC[k] === 'cellauto' ? `cellauto=s=${w}x${h}:rule=110` : FIX_SRC[k] === 'life' ? `life=s=${w}x${h}:mold=10:ratio=0.3` : `${FIX_SRC[k]}=s=${w}x${h}`;
  const r = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${src}:r=30`, '-t', '4', '-vf', 'format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', f.replace(/\.mp4$/, '.part.mp4')], { timeoutMs: 60e3 });
  if (r.code !== 0) throw new Error('could not create the sample clip: ' + r.out.trim().split(/\r?\n/).pop());
  fs.renameSync(f.replace(/\.mp4$/, '.part.mp4'), f);
  return f;
}
async function fixtureSearch(p, q, orientation) {
  const h = parseInt(crypto.createHash('md5').update(p + q).digest('hex').slice(0, 6), 16);
  const out = [];
  for (let n = 0; n < 4; n++) {
    const k = (h + n + (p === 'pixabay' ? 3 : 0)) % FIX_SRC.length;
    const file = await fixtureClip(k, orientation);
    const [w, hh] = orientation === 'landscape' ? [1280, 720] : [720, 1280];
    out.push({ provider: p, id: String(900000 + ((h + n * 7919) % 99999)), w, h: hh, duration: 4, page: p === 'pexels' ? 'https://www.pexels.com/' : 'https://pixabay.com/',
      author: `Simulated sample ${n + 1}`, authorUrl: null, thumbRemote: null, files: [{ w, h: hh, link: 'https://' + (p === 'pexels' ? 'videos.pexels.com' : 'cdn.pixabay.com') + '/fixture.mp4', type: 'video/mp4' }], fixture: file });
  }
  return out;
}

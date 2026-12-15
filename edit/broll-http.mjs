// REST cho b-roll (edit/broll.mjs + edit/broll-stock.mjs):
//   GET    /api/broll/lib                      my clip library {items, count, keys (last 4 chars only), providers, fixture}
//   POST   /api/broll/lib                      multipart, one file at a time ("file" field): video mp4/mov/mkv/webm ≤ 1 GB, image jpg/png/webp ≤ 30 MB
//   PATCH  /api/broll/lib/<name>               {tags: [..]}   ·   DELETE /api/broll/lib/<name>   → moved to .trash (never hard-deleted)
//   GET    /broll-lib/files/<name> · /broll-lib/thumbs/<name>.jpg
//   GET    /api/broll/keys · POST /api/broll/keys {provider, key} · DELETE /api/broll/keys/<provider>
//   GET    /api/broll/search?q=&ratio=9:16     free clips (Pexels + Pixabay, cached 24 hours)
//   GET    /api/broll/thumb/<provider>/<id>.jpg   preview image (downloaded locally, never hotlinked)
//   POST   /api/edits/<id>/broll/suggest       suggested insertion spots (output seconds) + matching library clips
//   POST   /api/edits/<id>/broll/fetch         {provider, id, query} → downloads into edits/<id>/broll/ (+ .json source/author/license)
//   GET    /edits/<id>/broll/<name>.mp4|.jpg
//   YouTube (the user pastes a link, edit/broll-yt.mjs): GET /api/broll/yt/status · POST /api/broll/yt/info {url}
//          GET /api/broll/yt/search?q=&cc=1|0 (search right in the app, ≤ 20 videos, Creative Commons only by default)
//          GET /api/broll/yt/thumb/<id>.jpg · POST /api/broll/yt/fetch {url, from, to} → 202 job
//          GET /api/broll/yt/jobs/<job> · POST /api/broll/yt/jobs/<job>/cancel   (install yt-dlp: POST /api/long-ytdlp)
// Writes (POST/PATCH/DELETE) must pass originOk; keys are never returned/logged.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseMultipart, originOk, sendAndClose } from './http.mjs';
import { ID_RE, editDir, readEditJob } from './jobs.mjs';
import { z } from 'zod';
import { withFrame, timelineOf, outputDuration } from './edl.mjs';
import { brollIssue } from './manual.mjs';
import { dimsOf } from '../engine/ratio.mjs';
import {
  listLib, libDir, addToLib, setTags, trashLib, LIB_NAME_RE, STOCK_NAME_RE, MAX_LIB_VIDEO, suggestSpots, VIDEO_EXT, IMAGE_EXT,
  resolveBrollFile, sweepTrash,
} from './broll.mjs';
import { searchStock, thumbFile, fetchStock, providersReady, fixtureOn, PROVIDERS } from './broll-stock.mjs';
import { brollKeyHints, saveBrollKey, removeBrollKey } from '../generator/user-key.mjs';
import { ytInfo, ytThumb, startYtJob, ytJob, cancelYtJob, ytFixture, ytSearch } from './broll-yt.mjs';
import { ytdlpStatus, ytdlpInstallState } from './ytdlp.mjs';

const orientationOf = (r) => { const d = dimsOf(r); return d.width < d.height ? 'portrait' : d.width > d.height ? 'landscape' : 'square'; };
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });
let libUploading = 0; // at most 2 files uploading at once
const fetching = new Set(); // edits currently downloading clips

// library trash: files older than 30 days are hard-deleted at server startup (this module loads when the server runs)
try { sweepTrash(30); } catch { /* ignore */ }

/** b-roll currently in Studio (sent with "Find b-roll", output seconds) — same shape as the manual broll.set. */
const CurBroll = z.object({ set: z.array(z.object({
  start: z.number().finite().min(0).max(36000), end: z.number().finite().min(0).max(36000), source: z.enum(['mine', 'pexels', 'pixabay']),
  file: z.string().regex(new RegExp(`${LIB_NAME_RE.source}|${STOCK_NAME_RE.source}`)), word: z.string().max(200).optional(),
}).passthrough()).max(60) }).strict();
function currentBroll(raw, edl, dir) {
  if (raw === undefined || raw === null) return null;
  const r = CurBroll.safeParse({ set: raw });
  if (!r.success) throw httpErr(400, brollIssue({ ...r.error.issues[0], path: ['broll', ...r.error.issues[0].path] }));
  const dur = outputDuration(timelineOf(edl));
  return r.data.set.map((b, n) => {
    if (!(b.end > b.start) || b.start >= dur) throw httpErr(400, `B-roll #${n + 1}: invalid timestamp.`);
    resolveBrollFile(dir, b.source, b.file); // does the file still exist (deleted from the library → 404)
    return { start: b.start, end: Math.min(b.end, dur) };
  });
}
/** GETs reading external data (search / preview images): block other websites calling through the browser (would burn the key's API quota). */
const crossSite = (req, allowedHosts) => String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site' || !originOk(req, allowedHosts);

const libInfo = () => ({ items: listLib(), keys: brollKeyHints(), providers: providersReady(), fixture: fixtureOn(), folder: path.basename(libDir()) });

async function llmForSpots() {
  if (process.env.WHYNOTFREE_BROLL_LLM === 'off') return null;
  const { textEngine, callText } = await import('./llm-text.mjs');
  if (!textEngine()) return null;
  return async (prompt) => (await callText(prompt, { log: () => {}, maxTokens: 1500, timeoutMs: 120e3 })).text;
}

/** Returns true when the route was handled. */
export async function handleBrollRoute(req, res, p, url, { send, readBody, serveFile, allowedHosts }) {
  const get = req.method === 'GET' || req.method === 'HEAD';
  // ---- static files ----
  let m = /^\/broll-lib\/files\/([^/]{1,80})$/.exec(p);
  if (m) { if (get && LIB_NAME_RE.test(m[1])) serveFile(req, res, libDir(), m[1]); else send(res, 404, { error: 'file not found' }); return true; }
  m = /^\/broll-lib\/thumbs\/([a-z0-9][a-z0-9-]{0,70})\.jpg$/.exec(p);
  if (m) { if (get) serveFile(req, res, path.join(libDir(), '.thumbs'), m[1] + '.jpg'); else send(res, 405, { error: 'GET only' }); return true; }
  m = /^\/edits\/([\w-]{1,80})\/broll\/([^/]{1,80})$/.exec(p);
  if (m) {
    const name = m[2];
    const ok = ID_RE.test(m[1]) && (STOCK_NAME_RE.test(name) || STOCK_NAME_RE.test(name.replace(/\.jpg$/, '.mp4')));
    if (get && ok) serveFile(req, res, path.join(editDir(m[1]), 'broll'), name); else send(res, 404, { error: 'file not found' });
    return true;
  }
  const isApi = p.startsWith('/api/broll/') || /^\/api\/edits\/[\w-]{1,80}\/broll\//.test(p);
  if (!isApi) return false;
  if (!get && !originOk(req, allowedHosts)) { sendAndClose(res, req, send, 403, { error: 'invalid origin' }); return true; }

  try {
    // ---- my clip library ----
    if (p === '/api/broll/lib' && req.method === 'GET') { send(res, 200, libInfo()); return true; }
    if (p === '/api/broll/lib' && req.method === 'POST') {
      if (!/^multipart\/form-data/i.test(String(req.headers['content-type'] || ''))) { sendAndClose(res, req, send, 415, { error: 'send the file as multipart/form-data ("file" field)' }); return true; }
      const len = Number(req.headers['content-length']);
      if (!Number.isFinite(len) || len <= 0) { sendAndClose(res, req, send, 411, { error: 'needs Content-Length (the browser sends it automatically)' }); return true; }
      if (len > MAX_LIB_VIDEO + 1024 * 1024) { sendAndClose(res, req, send, 413, { error: 'file too large (max 1 GB per clip)' }); return true; }
      if (libUploading >= 2) { sendAndClose(res, req, send, 429, { error: '2 other files are uploading, wait for them to finish' }); return true; }
      const tmps = [];
      libUploading++;
      try {
        const inc = path.join(libDir(), '.incoming'); fs.mkdirSync(inc, { recursive: true });
        const { files } = await parseMultipart(req, {
          maxBytes: MAX_LIB_VIDEO + 1024 * 1024, tooBig: 'file too large (max 1 GB per clip)',
          fileTarget: (name, filename) => {
            if (name !== 'file') throw httpErr(400, 'only the "file" field is accepted');
            const ext = path.extname(filename).toLowerCase();
            if (!VIDEO_EXT.has(ext) && !IMAGE_EXT.has(ext)) throw httpErr(415, `format ${ext || '?'} is not supported (video mp4/mov/mkv/webm or image jpg/png/webp)`);
            const t = path.join(inc, `${crypto.randomBytes(6).toString('hex')}.part`); tmps.push(t); return t;
          },
        });
        const f = files.file;
        if (!f?.size) throw httpErr(400, 'no file chosen');
        const item = await addToLib(f.path, f.filename);
        send(res, 201, { item, count: listLib().length });
      } finally {
        libUploading--;
        for (const t of tmps) fs.rmSync(t, { force: true });
      }
      return true;
    }
    m = /^\/api\/broll\/lib\/([^/]{1,80})$/.exec(p);
    if (m && req.method === 'PATCH') {
      const body = await readBody(req, 8 * 1024).catch(() => { throw httpErr(400, 'invalid JSON'); });
      if (!Array.isArray(body.tags)) throw httpErr(400, 'needs {tags: [..]}');
      send(res, 200, { name: m[1], tags: setTags(m[1], body.tags) }); // p was already decoded once in server.mjs: never decode twice
      return true;
    }
    if (m && req.method === 'DELETE') { trashLib(m[1]); send(res, 200, { ok: true, trashed: true, count: listLib().length }); return true; }

    // ---- free-clip keys ----
    if (p === '/api/broll/keys' && req.method === 'GET') { send(res, 200, { keys: brollKeyHints(), providers: providersReady(), fixture: fixtureOn() }); return true; }
    if (p === '/api/broll/keys' && req.method === 'POST') {
      const body = await readBody(req, 4 * 1024).catch(() => { throw httpErr(400, 'invalid JSON'); });
      if (!PROVIDERS.includes(body.provider)) throw httpErr(400, 'provider must be pexels | pixabay');
      try { saveBrollKey(body.provider, body.key); } catch (e) { throw httpErr(400, e.message); }
      send(res, 200, { keys: brollKeyHints(), providers: providersReady() });
      return true;
    }
    m = /^\/api\/broll\/keys\/(pexels|pixabay)$/.exec(p);
    if (m && req.method === 'DELETE') { removeBrollKey(m[1]); send(res, 200, { keys: brollKeyHints(), providers: providersReady() }); return true; }

    // ---- free-clip search ----
    if ((p === '/api/broll/search' || p.startsWith('/api/broll/thumb/') || p.startsWith('/api/broll/yt/')) && get && crossSite(req, allowedHosts)) { send(res, 403, { error: 'only callable from the WhynotFree page on this machine' }); return true; }
    if (p === '/api/broll/search' && req.method === 'GET') {
      if (!providersReady().length) { send(res, 412, { error: 'no Pexels or Pixabay key yet', needKey: true }); return true; }
      const ratio = url.searchParams.get('ratio') || '9:16';
      const orientation = orientationOf(ratio);
      // lang: vi (Vietnamese keyword — rules / tags, when the LLM is off) | en (the LLM translated it). Not sent: inferred from the accents
      const q = url.searchParams.get('q') || '';
      const lq = url.searchParams.get('lang');
      const lang = lq === 'vi' || lq === 'en' ? lq : /[^\x00-\x7f]/.test(q) ? 'vi' : 'en';
      const results = await searchStock(q, { orientation, lang });
      send(res, 200, { results });
      return true;
    }
    m = /^\/api\/broll\/thumb\/(pexels|pixabay)\/(\d{1,14})\.jpg$/.exec(p);
    if (m && get) { const f = await thumbFile(m[1], m[2]); serveFile(req, res, path.dirname(f), path.basename(f)); return true; }

    // ---- YouTube: the user pastes a link → download exactly that section into the library ----
    if (p === '/api/broll/yt/status' && get) {
      send(res, 200, { ytdlp: ytFixture() ? { installed: true, ok: true, old: false, version: 'simulated' } : ytdlpStatus(), install: ytdlpInstallState(), fixture: ytFixture() });
      return true;
    }
    if (p === '/api/broll/yt/info' && req.method === 'POST') {
      const body = await readBody(req, 4 * 1024).catch(() => { throw httpErr(400, 'invalid JSON'); });
      try { send(res, 200, { info: await ytInfo(body.url) }); }
      catch (e) { if (e.needYtdlp) { send(res, 412, { error: e.message, needYtdlp: true, ytdlp: ytdlpStatus() }); return true; } throw e; }
      return true;
    }
    if (p === '/api/broll/yt/search' && get) {
      try { send(res, 200, await ytSearch(url.searchParams.get('q') || '', { cc: url.searchParams.get('cc') !== '0' })); }
      catch (e) {
        if (e.needYtdlp) { send(res, 412, { error: e.message, needYtdlp: true, ytdlp: ytdlpStatus() }); return true; }
        if (e.updateHint) { send(res, e.code || 502, { error: e.message, updateHint: true }); return true; }
        throw e;
      }
      return true;
    }
    m = /^\/api\/broll\/yt\/thumb\/([A-Za-z0-9_-]{11})\.jpg$/.exec(p);
    if (m && get) { const f = await ytThumb(m[1]); serveFile(req, res, path.dirname(f), path.basename(f)); return true; }
    if (p === '/api/broll/yt/fetch' && req.method === 'POST') {
      const body = await readBody(req, 4 * 1024).catch(() => { throw httpErr(400, 'invalid JSON'); });
      if (!ytFixture()) { const st = ytdlpStatus(); if (!st.installed || !st.ok) { send(res, 412, { error: 'yt-dlp is not installed: press "Install yt-dlp"', needYtdlp: true, ytdlp: st }); return true; } }
      send(res, 202, { job: startYtJob({ url: body.url, from: body.from, to: body.to }) });
      return true;
    }
    m = /^\/api\/broll\/yt\/jobs\/([0-9a-f]{12})(\/cancel)?$/.exec(p);
    if (m) {
      if (!m[2] && get) { const j = ytJob(m[1]); if (!j) throw httpErr(404, 'no such download job'); send(res, 200, { job: j }); return true; }
      if (m[2] && req.method === 'POST') { const j = cancelYtJob(m[1]); if (!j) throw httpErr(404, 'no such download job'); send(res, 200, { job: j }); return true; }
    }

    // ---- per edit ----
    m = /^\/api\/edits\/([\w-]{1,80})\/broll\/(suggest|fetch)$/.exec(p);
    if (m && req.method === 'POST') {
      const id = m[1];
      if (!ID_RE.test(id) || !readEditJob(id)) throw httpErr(404, 'no such edit ' + id);
      const dir = editDir(id);
      let edl = null; try { edl = JSON.parse(fs.readFileSync(path.join(dir, 'edl.json'), 'utf8')); } catch { /* none yet */ }
      if (!edl) throw httpErr(409, 'this edit has not finished its first build');
      const body = await readBody(req, 64 * 1024).catch(() => { throw httpErr(400, 'invalid JSON'); });
      if (m[2] === 'suggest') {
        const taken = await withFrame(edl, () => currentBroll(body.broll, edl, dir));
        const llm = body.llm === false ? null : await llmForSpots();
        const r = await withFrame(edl, () => suggestSpots(edl, { llm, taken }));
        const lib = Object.fromEntries(listLib().map((x) => [x.name, x]));
        send(res, 200, { ...r, spots: r.spots.map((s) => ({ ...s, mine: s.mine.map((n) => lib[n]).filter(Boolean) })), providers: providersReady(), ratio: edl.output?.ratio || '9:16' });
        return true;
      }
      if (!PROVIDERS.includes(body.provider) || !/^\d{1,14}$/.test(String(body.id))) throw httpErr(400, 'needs {provider: pexels|pixabay, id}');
      if (fetching.has(id)) throw httpErr(429, 'another clip is downloading for this cut, wait a moment');
      fetching.add(id);
      try {
        const got = await fetchStock(dir, body.provider, String(body.id), { orientation: orientationOf(edl.output?.ratio || '9:16'), query: String(body.query || '') });
        const st = fs.statSync(got.file);
        send(res, 200, {
          file: got.name, source: got.source, credit: got.credit, duration: got.duration, kind: 'video',
          url: `/edits/${id}/broll/${got.name}?v=${Math.round(st.mtimeMs)}`,
          thumb: fs.existsSync(got.file.replace(/\.mp4$/, '.jpg')) ? `/edits/${id}/broll/${got.name.replace(/\.mp4$/, '.jpg')}?v=${Math.round(st.mtimeMs)}` : null,
        });
      } finally { fetching.delete(id); }
      return true;
    }
    send(res, 404, { error: 'no such API endpoint' });
  } catch (e) {
    const code = Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : 500;
    if (res.headersSent) { res.destroy(); return true; }
    if (code === 413 || code === 415) sendAndClose(res, req, send, code, { error: e.message });
    else send(res, code, { error: e.message });
  }
  return true;
}

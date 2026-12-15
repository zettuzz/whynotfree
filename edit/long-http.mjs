// REST for "cut long clips" (server/server.mjs calls handleLongRoute). Same Origin blocking as /api/edits.
//   GET    /api/long-options               → {ready, note, ytdlp:{installed, version, ok, old, min, install}, maxUploadBytes}
//   POST   /api/long-ytdlp                 → installs/updates yt-dlp in the venv (background) · GET → install progress
//   GET    /api/longs                      → danh sách
//   POST   /api/longs                      → JSON {path | url, lang, minSec, maxSec, count, style, ratio, sourceCaptions, content, names, auto}
//                                             or multipart (video ≤ 20 GB + the fields above) → 202 record, scan starts
//   GET    /api/longs/:id                  → record + progress + candidates + per-reel state
//   GET    /api/longs/:id/transcript?from=&to= → transcript sentences in that second range
//   POST   /api/longs/:id/resume | cancel | find {count?, minSec?, maxSec?, instruction?} | build {ids?, top?, style?, ratio?}
//   POST   /api/longs/:id/candidates       → {start, end} | {sent:[a,b]} add a clip by hand
//   PATCH  /api/longs/:id/candidates/:cid  → {start?, end?, sent?, nudge?, picked?, style?, title?, override?}
//   DELETE /api/longs/:id/candidates/:cid  → deletes a hand-added clip
//   POST   /api/longs/:id/drop-preview     → deletes the preview (reclaims space)
//   DELETE /api/longs/:id                  → deletes the record (409 if running); built reels are kept
//   GET    /longs/:id/preview.mp4 · /longs/:id/thumbs/<cid>.jpg   (static, supports Range)
import fs from 'node:fs';
import path from 'node:path';
import {
  LONGS, LONG_ID_RE, CID_RE, VIDEO_EXT, longDir, newLongId, createLong, runLongScan, longView, listLongs, readLong, findCandidates, patchCandidate,
  addCandidate, removeCandidate, buildReels, cancelLong, resumeLong, deleteLong, dropPreview, transcriptRange, markStaleLongs,
} from './long.mjs';
import { editReady } from './jobs.mjs';
import { ytdlpStatus, installYtDlp, ytdlpInstallState } from './ytdlp.mjs';
import { parseMultipart, originOk, sendAndClose } from './http.mjs';

export const MAX_LONG_UPLOAD = 20 * 1024 ** 3;
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });
const codeOf = (e) => (Number.isInteger(e.code) && e.code >= 400 && e.code < 600 ? e.code : /no such|not found/i.test(e.message) ? 404 : 422);
function freeBytes(dir) { try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; } }
let uploading = false;

/** Fields a user may send when creating a record. The source (path | url) is separate; upload is NEVER taken from the body. */
export const LONG_OPTION_KEYS = ['lang', 'minSec', 'maxSec', 'count', 'style', 'ratio', 'sourceCaptions', 'content', 'names', 'auto'];
const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k) && o[k] !== undefined).map((k) => [k, o[k]]));
/** JSON body of POST /api/longs → createLong input: exactly 1 source (path or url, string) + options; unknown fields dropped. */
export function longInputFromJson(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpErr(400, 'invalid JSON');
  const hasPath = typeof body.path === 'string' && body.path.trim() !== '';
  const hasUrl = typeof body.url === 'string' && body.url.trim() !== '';
  if (hasPath === hasUrl) throw httpErr(400, 'exactly 1 source is needed: {path} (local file) or {url} (YouTube link), or multipart (video)');
  return { ...pickKeys(body, LONG_OPTION_KEYS), ...(hasPath ? { path: body.path } : { url: body.url }) };
}
/** Multipart text fields: options only (the source is the uploaded file; path/url sent along → rejected). */
export function longInputFromForm(fields) {
  if (['path', 'url'].some((k) => String(fields?.[k] ?? '').trim())) throw httpErr(400, 'do not send path/url together with an uploaded video');
  return pickKeys(fields || {}, LONG_OPTION_KEYS);
}
/**
 * Reads JSON ≤ limit bytes. If over, it drains the rest (never cuts the socket mid-way, so the browser receives the 413) then reports 413.
 * More than drainMax sent (4 MB default) → drop the connection instead of draining forever.
 */
export function readJsonLimited(req, limit, { drainMax = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length']);
    let size = 0; const chunks = []; let over = Number.isFinite(len) && len > limit;
    req.on('data', (c) => {
      size += c.length; if (size > limit) over = true; if (!over) chunks.push(c);
      if (size > drainMax) { req.removeAllListeners('data'); req.destroy(); reject(httpErr(413, `JSON too large (max ${Math.round(limit / 1024)} KB)`)); }
    });
    req.on('end', () => {
      if (over) { reject(httpErr(413, `JSON too large (max ${Math.round(limit / 1024)} KB)`)); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(httpErr(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

export function initLongs() { markStaleLongs(); }

/** Returns true when the route was handled. */
export async function handleLongRoute(req, res, p, { send, readBody, serveFile, allowedHosts }) {
  if (!p.startsWith('/api/long') && !p.startsWith('/longs/')) return false;
  if (['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method) && !originOk(req, allowedHosts)) { sendAndClose(res, req, send, 403, { error: 'invalid origin' }); return true; }
  const json = async (limit = 32 * 1024) => {
    const b = await readJsonLimited(req, limit);
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw httpErr(400, 'invalid JSON');
    return b;
  };
  try {
    if (p === '/api/long-options' && req.method === 'GET') {
      const r = editReady();
      send(res, 200, { ready: r.ready, note: r.note, ytdlp: { ...ytdlpStatus(), install: ytdlpInstallState() }, maxUploadBytes: MAX_LONG_UPLOAD });
      return true;
    }
    if (p === '/api/long-ytdlp' && req.method === 'GET') { send(res, 200, { ...ytdlpInstallState(), status: ytdlpStatus({ fresh: !ytdlpInstallState().running }) }); return true; }
    if (p === '/api/long-ytdlp' && req.method === 'POST') {
      const r = installYtDlp();
      send(res, r.started ? 202 : 409, r.started ? ytdlpInstallState() : { error: r.reason });
      return true;
    }
    if (p === '/api/longs' && req.method === 'GET') { send(res, 200, listLongs()); return true; }
    if (p === '/api/longs' && req.method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      if (/^multipart\/form-data/i.test(ct)) {
        const len = Number(req.headers['content-length']);
        if (!Number.isFinite(len) || len <= 0) { sendAndClose(res, req, send, 411, { error: 'needs Content-Length' }); return true; }
        if (len > MAX_LONG_UPLOAD + 1e6) { sendAndClose(res, req, send, 413, { error: 'file too large (max 20 GB): paste the local file path instead of uploading' }); return true; }
        if (!editReady().ready) { sendAndClose(res, req, send, 503, { error: editReady().note }); return true; }
        fs.mkdirSync(LONGS, { recursive: true });
        const free = freeBytes(LONGS);
        if (free < 1.3 * len + 2e9) { sendAndClose(res, req, send, 507, { error: `disk has ${(free / 1e9).toFixed(1)} GB free, need ≥ ${((1.3 * len + 2e9) / 1e9).toFixed(1)} GB` }); return true; }
        if (uploading) { sendAndClose(res, req, send, 429, { error: 'another video is being received, wait for it to finish' }); return true; }
        uploading = true;
        const id = newLongId(); const dir = longDir(id);
        try {
          fs.mkdirSync(dir, { recursive: true });
          const { fields, files } = await parseMultipart(req, {
            maxBytes: MAX_LONG_UPLOAD + 1e6, tooBig: 'file too large (max 20 GB)',
            fileTarget: (field, filename) => {
              if (field !== 'video') return null;
              const ext = path.extname(filename).toLowerCase();
              if (!VIDEO_EXT.has(ext)) throw httpErr(415, `video format ${ext || '?'} is not supported`);
              return path.join(dir, 'source' + ext);
            },
          });
          uploading = false;
          if (!files.video?.size) throw httpErr(400, 'missing video file');
          const L = await createLong(longInputFromForm(fields), { id, upload: { file: files.video.path, name: String(files.video.filename || 'video').slice(0, 160) } });
          runLongScan(L.id).catch((e) => console.error('[long]', L.id, e.message));
          send(res, 202, longView(L.id));
        } catch (e) {
          uploading = false;
          setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ } }, 50);
          if (res.headersSent) return true;
          if (req.complete) send(res, codeOf(e), { error: e.message }); else sendAndClose(res, req, send, codeOf(e), { error: e.message });
        }
        return true;
      }
      const input = longInputFromJson(await json());
      const id = newLongId();
      try {
        const L = await createLong(input, { id });
        runLongScan(L.id).catch((e) => console.error('[long]', L.id, e.message));
        send(res, 202, longView(L.id));
      } catch (e) {
        try { fs.rmSync(longDir(id), { recursive: true, force: true }); } catch { /* ignore */ }
        throw e;
      }
      return true;
    }
    let m = /^\/api\/longs\/([\w-]+)(?:\/(\w[\w-]*))?(?:\/([\w-]+))?$/.exec(p);
    if (m) {
      const [, id, act, cid] = m;
      if (!LONG_ID_RE.test(id) || !readLong(id)) throw httpErr(404, 'no such record');
      if (!act && req.method === 'GET') { send(res, 200, longView(id)); return true; }
      if (!act && req.method === 'DELETE') { deleteLong(id); send(res, 200, { ok: true, id }); return true; }
      if (act === 'transcript' && req.method === 'GET') {
        const q = new URL(req.url, 'http://x').searchParams;
        const r = transcriptRange(id, q.get('from'), q.get('to'));
        if (!r) throw httpErr(409, 'no transcript yet');
        send(res, 200, r); return true;
      }
      if (req.method === 'POST' && !cid) {
        if (act === 'resume') { send(res, 202, { ...resumeLong(id), long: longView(id, { withLog: false }) }); return true; }
        if (act === 'cancel') { send(res, 200, { ...cancelLong(id), long: longView(id, { withLog: false }) }); return true; }
        if (act === 'drop-preview') { send(res, 200, dropPreview(id)); return true; }
        if (act === 'find') { const body = await json(); findCandidates(id, body).catch(() => {}); send(res, 202, longView(id, { withLog: false })); return true; }
        if (act === 'build') {
          const body = await json();
          const b = buildReels(id, body);
          b.done.catch((e) => console.error('[long build]', id, e.message));
          send(res, 202, { queue: b.queue, long: longView(id, { withLog: false }) });
          return true;
        }
        if (act === 'candidates') { const body = await json(); send(res, 201, await addCandidate(id, body)); return true; }
      }
      if (act === 'candidates' && cid) {
        if (!CID_RE.test(cid)) throw httpErr(400, 'invalid candidate id');
        if (req.method === 'PATCH') { const body = await json(); send(res, 200, await patchCandidate(id, cid, body)); return true; }
        if (req.method === 'DELETE') { removeCandidate(id, cid); send(res, 200, { ok: true }); return true; }
      }
      send(res, 404, { error: 'no such command' });
      return true;
    }
    if (p.startsWith('/api/')) return false;
    // ---- static files ----
    m = /^\/longs\/([\w-]+)\/(preview\.mp4|thumbs\/c\d{2,3}\.jpg)$/.exec(p);
    if (m && (req.method === 'GET' || req.method === 'HEAD') && LONG_ID_RE.test(m[1])) { serveFile(req, res, longDir(m[1]), m[2]); return true; }
    send(res, 404, { error: 'file not found' });
    return true;
  } catch (e) {
    if (!res.headersSent) send(res, codeOf(e), { error: e.message });
    return true;
  }
}

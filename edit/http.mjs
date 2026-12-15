// REST for video edits (server/server.mjs calls handleEditRoute). DNS-rebinding protection is already done in the server (Host),
// here we additionally block foreign Origins for every write command (other websites cannot send uploads/paths/deletes).
//   GET    /api/edit-options          → {ready, missing, setup, styles[], music[], maxUploadBytes}
//   GET    /api/edit-setup            → setup progress (the "Install now" button): {running, step, ok, word, hint, elapsedS, log[]}
//   POST   /api/edit-setup            → runs node edit/setup.mjs in the background (409 if already installing)
//   GET    /api/edits                 → danh sách
//   POST   /api/edits                 → multipart (video ≤ 2 GB, music?, style, ratio?, musicStyle?, content?, names?, draft?, target?)
//                                        or JSON {path, style, ratio?, music?(path|synth music name), content?, names?, draft?, target?}
//                                        ratio: 9:16 (default) · 16:9 · 4:3 · 3:4 · broll: off (default) | mine | free
//   b-roll (clip library, free-clip search, downloads into edits/<id>/broll/): edit/broll-http.mjs
//   GET    /api/edits/:id             → status, progress, log, LLM-fixed text, revisions
//   POST   /api/edits/from-reel      → {job}: keep editing a built reel in Studio (kept as is, voice/music tracks split when still separate)
//   POST   /api/edits/:id/revise      → {instruction}: the LLM revises the EDL from words, re-renders, no re-analysis
//   GET    /api/edits/:id/manual      → what can be tweaked: subtitle lines (output seconds), music, voice, sfx, zooms, graphics
//   POST   /api/edits/:id/manual      → JSON patch (edit/manual.mjs ManualSchema, strictly validated): rebuild only what is needed → out-r<n>.mp4
//   GET    /api/edits/:id/manual?rev=N → same as above but for version rN (read-only; 0 = the original cut)
//   POST   /api/edits/:id/music       → multipart music (≤ 200 MB): music for a manual tweak → {file: "music-up-<n>.<ext>", name}
//   GET    /api/edits/:id/strip?out=out-r<n>.mp4 → frame-strip images for the Studio timeline {url, n, every, tileW, tileH, seconds}
//   GET    /api/edits/:id/wave?src=keep|synth:<name>|upload:<file> → music waveform peaks {url, rate, seconds, peaks[]}
//   DELETE /api/edits/:id             → hard-deletes the edits/<id> folder
//   GET    /edits/:id/(out.mp4|out-r<n>.mp4|preview.jpg|preview-final.jpg|edl.json|base.mp4|strip-out*.jpg|music*.wav…)
//   GET    /edit-styles/thumbs/<id>.webp  → vertical thumbnail of the style card (style picker grid)
//   GET    /edit-styles/demos/<id>.mp4    → 5 s silent demo clip of the style card (edit-style library)
import fs from 'node:fs';
import path from 'node:path';
import { MUSIC_LIST, MUSIC_STYLES, writeMusic } from '../engine/audio/music.mjs';
import {
  ID_RE, EDITS, editDir, newEditId, createEdit, runEditJob, reviseEditJob, editView, listEdits, editStyles, editReady, readEditJob,
  markStaleEdits, deleteEdit, STYLE_THUMBS, STYLE_DEMOS, manualState, manualEditJob, addMusicUpload, checkMusic, currentOut,
} from './jobs.mjs';
import { installStatus, startInstall } from './setup-run.mjs';
import { stripOf, waveOf, musicFileFor, isMusicName } from './studio-media.mjs';
import { previewGraphics } from './manual.mjs';
import { prepareReel, ReelImportSchema } from './reel.mjs';
import { graphicsScene, GFX_RUNTIME } from './graphics.mjs';
import { loadStyle } from './planner.mjs';
import { lookOf } from './captions-hf.mjs';
import { withFrame } from './edl.mjs';

export const MAX_UPLOAD = 2 * 1024 ** 3; // 2 GB
const MAX_BODY = MAX_UPLOAD + 200 * 1024 ** 2; // + music + text fields
const MAX_MUSIC = 200 * 1024 ** 2; // music uploaded for a manual tweak
const DISK_FACTOR = 5; // needs ≥ 5× the upload size free (source + proxy + background + output + spare)
const SMALL = 64 * 1024; // max buffer before the first boundary / after the closing one / for a text field
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.3gp']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus']);
const httpErr = (code, msg) => Object.assign(new Error(msg), { code });

export function initEdits() { markStaleEdits(); }

/** Built-in synth music → a 60 s wav file in the edit folder (looped when the video is longer). */
function synthMusicFile(id, styleName) {
  if (!MUSIC_STYLES.includes(styleName)) throw httpErr(400, 'no such synth music "' + styleName + '"');
  const f = path.join(editDir(id), `music-${styleName}.wav`);
  if (!fs.existsSync(f)) writeMusic(styleName, f, 60, 1);
  return f;
}

/**
 * Reads multipart/form-data as a stream (files go straight to disk, never held in RAM).
 * Buffers stay small: before the first boundary ≤ 64 KB, per-part header ≤ 16 KB, text field ≤ 64 KB, after the closing boundary ≤ 64 KB;
 * inside a file body only a tail long enough to catch a boundary split across 2 chunks is kept (no concatenating → linear cost).
 * fileTarget(field, filename) → path | null (skip) | throw (reject). Total ≤ maxBytes (over → 413 tooBig).
 */
export function parseMultipart(req, { maxBytes, fileTarget, tooBig = `file too large (max ${Math.round(MAX_UPLOAD / 1024 ** 3)} GB)` }) {
  return new Promise((resolve, reject) => {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers['content-type'] || '');
    if (!m) return reject(httpErr(400, 'missing multipart boundary'));
    const delim = Buffer.from('\r\n--' + (m[1] || m[2]).trim());
    const fields = {}; const files = {}; const opened = [];
    let buf = Buffer.from('\r\n'); // so the first boundary looks like every later one
    let state = 'pre'; let total = 0; let epilogue = 0; let cur = null; let failed = false;
    const fail = (e) => {
      if (failed) return; failed = true;
      for (const s of opened) s.destroy();
      req.pause();
      reject(e.code ? e : httpErr(400, e.message));
    };
    const write = (data) => {
      if (!cur || !data.length) return;
      if (cur.stream) { cur.size += data.length; if (!cur.stream.write(data)) { req.pause(); cur.stream.once('drain', () => { if (!failed) req.resume(); }); } }
      else if (cur.text !== null) { cur.text += data.toString('utf8'); if (cur.text.length > SMALL) throw httpErr(413, `field ${cur.name} is too long`); }
    };
    const closePart = () => {
      if (!cur) return;
      if (cur.stream) { const s = cur.stream; s.end(); files[cur.name] = { path: cur.path, filename: cur.filename, size: cur.size, done: new Promise((r) => s.on('close', r)) }; }
      else if (cur.text !== null) fields[cur.name] = cur.text;
      cur = null;
    };
    const pump = () => {
      for (;;) {
        if (state === 'pre' || state === 'body') {
          const i = buf.indexOf(delim);
          if (i < 0) {
            const keep = delim.length + 4;
            if (state === 'pre') { if (buf.length > SMALL) throw httpErr(400, 'no multipart boundary within the first 64 KB'); return; }
            if (buf.length > keep) { write(buf.subarray(0, buf.length - keep)); buf = Buffer.from(buf.subarray(buf.length - keep)); }
            return;
          }
          if (state === 'body') write(buf.subarray(0, i));
          closePart();
          if (buf.length < i + delim.length + 2) { buf = Buffer.from(buf.subarray(i)); state = 'pre'; return; }
          const tail = buf.subarray(i + delim.length, i + delim.length + 2).toString();
          if (tail === '--') { state = 'end'; epilogue = buf.length - (i + delim.length + 2); buf = Buffer.alloc(0); if (epilogue > SMALL) throw httpErr(400, 'extra data after multipart'); return; }
          buf = buf.subarray(i + delim.length + 2); state = 'head';
        } else if (state === 'head') {
          const j = buf.indexOf('\r\n\r\n');
          if (j < 0) { if (buf.length > 16 * 1024) throw httpErr(400, 'multipart part header too long'); return; }
          const head = buf.subarray(0, j).toString('utf8'); buf = buf.subarray(j + 4);
          const name = /name="([^"]*)"/i.exec(head)?.[1] || '';
          const filename = /filename="([^"]*)"/i.exec(head)?.[1];
          cur = { name, filename, text: null, stream: null, size: 0 };
          if (filename !== undefined) {
            if (files[name]) throw httpErr(400, `field ${name} sent twice`);
            const target = filename ? fileTarget(name, filename, fields) : null; // fields: text fields already received before the file
            if (target) { cur.path = target; cur.stream = fs.createWriteStream(target); opened.push(cur.stream); cur.stream.on('error', fail); }
          } else cur.text = '';
          state = 'body';
        } else return;
      }
    };
    req.on('data', (chunk) => {
      if (failed) return;
      total += chunk.length;
      try {
        if (total > maxBytes) throw httpErr(413, tooBig);
        if (state === 'end') { epilogue += chunk.length; if (epilogue > SMALL) throw httpErr(400, 'extra data after multipart'); return; }
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk; // buf ≤ 64 KB + chunk in every state
        pump();
      } catch (e) { fail(e); }
    });
    req.on('end', async () => {
      if (failed) return;
      if (state !== 'end') return fail(httpErr(400, 'multipart truncated'));
      await Promise.all(Object.values(files).map((f) => f.done));
      resolve({ fields, files });
    });
    req.on('aborted', () => fail(httpErr(400, 'upload aborted')));
    req.on('error', fail);
  });
}

export const originOk = (req, allowedHosts) => {
  const o = req.headers.origin;
  if (!o) return true; // local curl/agent sends no Origin
  try { return allowedHosts.has(new URL(o).host.toLowerCase()); } catch { return false; }
};

/** Sends the error then closes the connection (never reads the rest of a broken upload). */
export function sendAndClose(res, req, send, code, body) {
  res.setHeader('Connection', 'close');
  res.on('finish', () => req.destroy());
  send(res, code, body);
}

function freeBytes(dir) {
  try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}

let uploading = false; // one upload at a time
const musicUploading = new Set(); // ids currently receiving music for a manual tweak

/** Returns true when the route was handled. */
export async function handleEditRoute(req, res, p, { send, readBody, serveFile, allowedHosts }) {
  // edit-style card thumbnail (style picker grid)
  // graphics draw function (GFX_RUNTIME) for Studio's preview frame: a static JS file (CSP script-src 'self', no eval)
  if (p === '/edit-runtime/gfx.js' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : `${GFX_RUNTIME}
window.gfxRender = gfxRender;
`);
    return true;
  }
  const th = /^\/edit-styles\/thumbs\/([a-z0-9-]{1,40}\.webp)$/.exec(p);
  if (th && (req.method === 'GET' || req.method === 'HEAD')) { serveFile(req, res, STYLE_THUMBS, th[1]); return true; }
  const dm = /^\/edit-styles\/demos\/([a-z0-9-]{1,40}\.mp4)$/.exec(p);
  if (dm && (req.method === 'GET' || req.method === 'HEAD')) { serveFile(req, res, STYLE_DEMOS, dm[1]); return true; }
  if (!p.startsWith('/api/edit') && !p.startsWith('/edits/')) return false;
  if (['POST', 'DELETE', 'PUT', 'PATCH'].includes(req.method) && !originOk(req, allowedHosts)) { sendAndClose(res, req, send, 403, { error: 'invalid origin' }); return true; }

  if (p === '/api/edit-options' && req.method === 'GET') {
    send(res, 200, { ...editReady(), styles: editStyles(), music: MUSIC_LIST.map((m) => ({ id: m.name, desc: m.desc })), maxUploadBytes: MAX_UPLOAD });
    return true;
  }
  if (p === '/api/edit-setup' && req.method === 'GET') { send(res, 200, { ...installStatus(), ready: editReady().ready }); return true; }
  if (p === '/api/edit-setup' && req.method === 'POST') {
    const r = startInstall();
    send(res, r.started ? 202 : 409, r.started ? installStatus() : { error: r.reason });
    return true;
  }
  if (p === '/api/edits' && req.method === 'GET') { send(res, 200, listEdits()); return true; }
  if (p === '/api/edits' && req.method === 'POST') {
    const ready = editReady();
    if (!ready.ready) { sendAndClose(res, req, send, 503, { error: ready.note }); return true; }
    const ct = String(req.headers['content-type'] || '');
    if (/^multipart\/form-data/i.test(ct)) {
      const len = Number(req.headers['content-length']);
      if (!Number.isFinite(len) || len <= 0) { sendAndClose(res, req, send, 411, { error: 'needs Content-Length (the browser sends it automatically)' }); return true; }
      if (len > MAX_BODY) { sendAndClose(res, req, send, 413, { error: 'file too large (max 2 GB)' }); return true; }
      fs.mkdirSync(EDITS, { recursive: true });
      const free = freeBytes(EDITS);
      if (free < DISK_FACTOR * len) {
        sendAndClose(res, req, send, 507, { error: `disk has ${(free / 1e9).toFixed(1)} GB free, need ≥ ${((DISK_FACTOR * len) / 1e9).toFixed(1)} GB (5× the video size) to build` });
        return true;
      }
      if (uploading) { sendAndClose(res, req, send, 429, { error: 'another video is being received, wait for it to finish' }); return true; }
      uploading = true;
      const id = newEditId();
      const dir = editDir(id);
      try {
        fs.mkdirSync(dir, { recursive: true });
        const { fields, files } = await parseMultipart(req, {
          maxBytes: MAX_BODY,
          fileTarget: (field, filename) => {
            const ext = path.extname(filename).toLowerCase();
            if (field === 'video') { if (!VIDEO_EXT.has(ext)) throw httpErr(415, `video format ${ext || '?'} is not supported`); return path.join(dir, 'source' + ext); }
            if (field === 'music') { if (!AUDIO_EXT.has(ext)) throw httpErr(415, `music format ${ext || '?'} is not supported`); return path.join(dir, 'music' + ext); }
            return null;
          },
        });
        uploading = false;
        if (!files.video?.size) throw httpErr(400, 'missing video file');
        let music = files.music?.size ? files.music.path : null;
        if (!music && fields.musicStyle && fields.musicStyle !== 'none') music = synthMusicFile(id, fields.musicStyle);
        const job = await createEdit({
          id, video: files.video.path, sourceName: files.video.filename, style: fields.style, ratio: fields.ratio, music,
          musicName: files.music?.filename || (fields.musicStyle && fields.musicStyle !== 'none' ? `synth music ${fields.musicStyle}` : null),
          content: fields.content, names: fields.names, draft: fields.draft === '1' || fields.draft === 'true', target: fields.target,
          noMusic: fields.musicStyle === 'none' && !files.music?.size, broll: fields.broll,
        });
        runEditJob(job.id).catch((e) => console.error('[edit]', job.id, e.message));
        send(res, 202, editView(job.id));
      } catch (e) {
        uploading = false;
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (err) { console.error("[edit] could not delete", dir, err.message); } // never leave an orphan source.*
        const code = Number.isInteger(e.code) ? e.code : 422;
        if (res.headersSent) return true;
        if (req.complete) send(res, code, { error: e.message }); else sendAndClose(res, req, send, code, { error: e.message });
      }
      return true;
    }
    // JSON {path}: called locally (agent, script)
    const body = await readBody(req, 32 * 1024);
    if (!body.path) { send(res, 400, { error: 'needs multipart (video) or JSON {path}' }); return true; }
    const id = newEditId();
    try {
      let music = null; let musicName = null;
      if (body.music && MUSIC_STYLES.includes(body.music)) { fs.mkdirSync(editDir(id), { recursive: true }); music = synthMusicFile(id, body.music); musicName = `synth music ${body.music}`; }
      else if (body.music && body.music !== 'none') music = body.music;
      const job = await createEdit({ id, video: body.path, style: body.style, ratio: body.ratio, music, musicName, content: body.content ?? body.notes, names: body.names, draft: !!body.draft, llm: body.llm, target: body.target, broll: body.broll });
      runEditJob(job.id).catch((e) => console.error('[edit]', job.id, e.message));
      send(res, 202, editView(job.id));
    } catch (e) {
      try { fs.rmSync(editDir(id), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
      send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message });
    }
    return true;
  }
  // ---- "Keep editing in Studio" from a built reel (Build from template tab): the edit is kept, tracks split if the reel still has separate audio ----
  if (p === '/api/edits/from-reel' && req.method === 'POST') {
    const ready = editReady();
    if (!ready.ready) { send(res, 503, { error: ready.note }); return true; }
    let body;
    try { body = await readBody(req, 4 * 1024); } catch { send(res, 400, { error: 'invalid JSON' }); return true; }
    const r = ReelImportSchema.safeParse(body);
    if (!r.success) { send(res, 400, { error: 'needs {job: "<video id>"}' }); return true; }
    const id = newEditId(); const dir = editDir(id);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const pr = await prepareReel(r.data.job, dir);
      // keep the reel's ratio (a 16:9 template job → a 16:9 edit, frame not cropped)
      const job = await createEdit({ id, video: pr.video, sourceName: pr.sourceName, style: 'sach-gon', ratio: pr.reel.aspect || '9:16', music: pr.music, musicName: pr.musicName, noMusic: !pr.music,
        content: pr.reel.content, llm: 'off', keepAll: true, reel: { ...pr.reel, split: pr.split }, script: pr.script, musicGainDb: pr.musicGainDb });
      runEditJob(job.id).catch((e) => console.error('[edit reel]', job.id, e.message));
      send(res, 202, editView(job.id));
    } catch (e) {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ }
      send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message });
    }
    return true;
  }
  let m = /^\/api\/edits\/([\w-]+)$/.exec(p);
  if (m && req.method === 'GET') {
    const v = ID_RE.test(m[1]) && editView(m[1]);
    send(res, v ? 200 : 404, v || { error: 'edit not found' });
    return true;
  }
  if (m && req.method === 'DELETE') {
    try { deleteEdit(m[1]); send(res, 200, { ok: true, id: m[1] }); }
    catch (e) { send(res, Number.isInteger(e.code) ? e.code : /no such|not found/i.test(e.message) ? 404 : 400, { error: e.message }); }
    return true;
  }
  m = /^\/api\/edits\/([\w-]+)\/revise$/.exec(p);
  if (m && req.method === 'POST') {
    const body = await readBody(req, 16 * 1024);
    try {
      if (!ID_RE.test(m[1]) || !readEditJob(m[1])) throw httpErr(404, 'edit not found');
      // synchronous input validation (throw → 4xx); the background part has its own .catch
      reviseEditJob(m[1], body.instruction).catch((e) => console.error('[edit revise]', m[1], e.message));
      send(res, 202, editView(m[1]));
    } catch (e) { send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message }); }
    return true;
  }
  m = /^\/api\/edits\/([\w-]+)\/manual$/.exec(p);
  if (m && req.method === 'GET') {
    try {
      const rev = new URL(req.url, 'http://x').searchParams.get('rev');
      const v = ID_RE.test(m[1]) && readEditJob(m[1]) && manualState(m[1], rev);
      send(res, v ? 200 : 404, v || { error: 'edit not found (or its first build is not finished)' });
    } catch (e) { send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message }); }
    return true;
  }
  if (m && req.method === 'POST') {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { sendAndClose(res, req, send, 415, { error: 'needs Content-Type: application/json' }); return true; }
    let body;
    try { body = await readBody(req, 256 * 1024); } catch (e) {
      const big = /too large/i.test(e.message);
      sendAndClose(res, req, send, big ? 413 : 400, { error: big ? 'patch too large (max 256 KB)' : 'invalid JSON' });
      return true;
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) { send(res, 400, { error: 'the patch must be a JSON object' }); return true; }
    try {
      if (!ID_RE.test(m[1]) || !readEditJob(m[1])) throw httpErr(404, 'edit not found');
      manualEditJob(m[1], body).catch((e) => console.error('[edit manual]', m[1], e.message));
      send(res, 202, editView(m[1]));
    } catch (e) { send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message }); }
    return true;
  }
  m = /^\/api\/edits\/([\w-]+)\/music$/.exec(p);
  if (m && req.method === 'POST') {
    const id = m[1];
    const job = ID_RE.test(id) && readEditJob(id);
    if (!job) { sendAndClose(res, req, send, 404, { error: 'edit not found' }); return true; }
    if (!currentOut(id)) { sendAndClose(res, req, send, 409, { error: 'this edit has not finished its first build' }); return true; }
    if (!/^multipart\/form-data/i.test(String(req.headers['content-type'] || ''))) { sendAndClose(res, req, send, 415, { error: 'needs multipart/form-data (music field)' }); return true; }
    const len = Number(req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) { sendAndClose(res, req, send, 411, { error: 'needs Content-Length' }); return true; }
    if (len > MAX_MUSIC) { sendAndClose(res, req, send, 413, { error: 'music file too large (max 200 MB)' }); return true; }
    if (musicUploading.has(id)) { sendAndClose(res, req, send, 429, { error: 'another music file is being received for this cut' }); return true; }
    musicUploading.add(id);
    const dir = editDir(id);
    let n = 1; while (n < 9999 && fs.readdirSync(dir).some((f) => f.startsWith(`music-up-${n}.`))) n++;
    let saved = null;
    try {
      const { files } = await parseMultipart(req, {
        maxBytes: MAX_MUSIC, tooBig: 'music file too large (max 200 MB)',
        fileTarget: (field, filename) => {
          if (field !== 'music') return null;
          const ext = path.extname(filename).toLowerCase();
          if (!AUDIO_EXT.has(ext)) throw httpErr(415, `music format ${ext || '?'} is not supported`);
          saved = path.join(dir, `music-up-${n}${ext}`);
          return saved;
        },
      });
      if (!files.music?.size) throw httpErr(400, 'missing music file (music field)');
      try { await checkMusic(files.music.path); } catch (e) { throw httpErr(422, e.message); }
      const name = path.basename(files.music.path);
      addMusicUpload(id, name, files.music.filename);
      send(res, 201, { file: name, name: files.music.filename });
    } catch (e) {
      if (saved) setTimeout(() => { try { fs.rmSync(saved, { force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* ignore */ } }, 50); // the just-cancelled write stream may still hold the file (Windows)
      const code = Number.isInteger(e.code) ? e.code : 422;
      if (res.headersSent) return true;
      if (req.complete) send(res, code, { error: e.message }); else sendAndClose(res, req, send, code, { error: e.message });
    } finally { musicUploading.delete(id); }
    return true;
  }
  // ---- Studio: graphic preview (same HTML/CSS as the HyperFrames layer) ----
  m = /^\/api\/edits\/([\w-]+)\/gfx-preview$/.exec(p);
  if (m && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 128 * 1024); } catch { sendAndClose(res, req, send, 400, { error: 'invalid JSON' }); return true; }
    try {
      if (!ID_RE.test(m[1]) || !readEditJob(m[1])) throw httpErr(404, 'edit not found');
      const edl = JSON.parse(fs.readFileSync(path.join(editDir(m[1]), 'edl.json'), 'utf8'));
      let accent; try { accent = loadStyle(edl.style).graphics?.accent; } catch { /* style deleted */ }
      send(res, 200, withFrame(edl, () => previewGraphics(edl, body, { accent: accent || lookOf(edl.captions.style).hi, graphicsScene })));
    } catch (e) { send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message }); }
    return true;
  }
  // ---- Studio: frame-strip images + music waveform peaks ----
  m = /^\/api\/edits\/([\w-]+)\/(strip|wave)$/.exec(p);
  if (m && req.method === 'GET') {
    try {
      if (!ID_RE.test(m[1]) || !readEditJob(m[1])) throw httpErr(404, 'edit not found');
      const q = new URL(req.url, 'http://x').searchParams;
      const dir = editDir(m[1]);
      if (m[2] === 'strip') send(res, 200, await stripOf(dir, m[1], q.get('out') || currentOut(m[1]) || ''));
      else {
        let cur = null; try { cur = JSON.parse(fs.readFileSync(path.join(dir, 'edl.json'), 'utf8')).music?.file || null; } catch { /* none yet */ }
        const f = q.get('file');
        const name = f && isMusicName(f) && fs.existsSync(path.join(dir, f)) ? f : musicFileFor(dir, q.get('src') || 'keep', cur);
        const w = await waveOf(dir, name);
        send(res, 200, { ...w, file: name, url: `/edits/${m[1]}/${name}?v=${Math.round(fs.statSync(path.join(dir, name)).mtimeMs)}` });
      }
    } catch (e) { send(res, Number.isInteger(e.code) ? e.code : 422, { error: e.message }); }
    return true;
  }
  if (p.startsWith('/api/')) return false;
  // ---- file ----
  m = /^\/edits\/([\w-]+)\/(out(?:-r\d{1,4})?\.mp4|preview\.jpg|preview-final\.jpg|edl\.json|base\.mp4|strip-out(?:-r\d{1,4})?\.jpg|[\w.-]{1,60})$/.exec(p);
  const fileOk = (f) => /^(out(-r\d{1,4})?\.mp4|preview\.jpg|preview-final\.jpg|edl\.json|base\.mp4|preview-clean\.mp4|strip-out(-r\d{1,4})?\.jpg)$/.test(f) || isMusicName(f);
  if (m && (req.method === 'GET' || req.method === 'HEAD') && ID_RE.test(m[1]) && fileOk(m[2])) { serveFile(req, res, editDir(m[1]), m[2]); return true; }
  send(res, 404, { error: 'file not found' });
  return true;
}

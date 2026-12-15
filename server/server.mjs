// Server API + UI. Binds 127.0.0.1:4400 only. No framework.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import {
  ROOT, JOBS, TEMPLATES, loadCatalog, templateName, createJob, runJob, renderJob, readJob, listJobs, readLog, markStale,
  dueJobs, resolveMode, submitScene, previewJob, createJobs, MAX_BATCH, deleteJob,
} from '../generator/jobs.mjs';
import { findOpencode, listOpencodeModels, readOpencodeDefaultModel, setOpencodeDefaultModel } from '../generator/opencode.mjs';
import { rewriteScript, resolveRewriteEngine, REWRITE_MAX_CHARS } from '../generator/rewrite.mjs';
import { generateStory, resolveStoryEngine, STORY_MAX_CHARS, STORY_PRESETS } from '../generator/story.mjs';
import { config } from '../generator/config.mjs';
import { llmReady, activeProviderId, providerConfig } from '../generator/llm.mjs';
import { reAudio, listVersions, audioBusy, saveAudioSpec } from '../generator/audio-job.mjs';
import { audioOptions, normalizeAudioPrefs, voiceEngine, sampleTextFor } from '../engine/audio/prefs.mjs';
import { MUSIC_STYLES, writeMusic } from '../engine/audio/music.mjs';
import { synthVoice } from '../engine/audio/voice.mjs';
import { handleEditRoute, initEdits } from '../edit/http.mjs';
import { handleLongRoute, initLongs } from '../edit/long-http.mjs';
import { handleBrollRoute } from '../edit/broll-http.mjs';
import { handleVoiceRoute, initVoices } from './voices-http.mjs';
import { handlePackRoute } from '../packs/http.mjs';
import { listTemplates, resolveTemplate, parsePackRef, BUILTIN_TEMPLATE_RE } from '../packs/registry.mjs';
import { originOk } from '../edit/http.mjs';
import { isCloneVoice, cloneRef } from '../engine/audio/voice-store.mjs';
import { handleDraftRoute, initDrafts } from '../packs/drafts-http.mjs';
import { handleLogRoute, installLogCapture, redact } from './logs.mjs';
import { readEditJob, EDITS } from '../edit/jobs.mjs';
import { handleDoctorRoute } from './doctor.mjs';
import { prereqStatus, startPrereqInstall } from './prereq.mjs';
import { openTerminal } from './terminal.mjs';

installLogCapture(ROOT); // log server vào ring buffer (GET /api/logs/server)

const AUDIO_SAMPLES = path.join(ROOT, 'engine', 'audio', 'samples');
/** Sample audio file (cached in engine/audio/samples/, generated only when missing). Returns the absolute path. */
async function audioPreviewFile(q) {
  const style = q.get('style'), voice = q.get('voice');
  if (style) {
    if (!MUSIC_STYLES.includes(style)) throw new Error('unknown music style: ' + style);
    const f = path.join(AUDIO_SAMPLES, `music-${style}.wav`);
    if (!fs.existsSync(f)) { fs.mkdirSync(AUDIO_SAMPLES, { recursive: true }); writeMusic(style, f, 8, 1); }
    return f;
  }
  if (voice) {
    const { voice: v } = normalizeAudioPrefs({ voice });
    const text = String(q.get('text') || sampleTextFor(v)).trim().slice(0, 160);
    if (v === 'auto' || v === 'none') throw new Error('pick a specific voice to preview it');
    // cloned voice: the sample line was already spoken when the voice was created
    if (isCloneVoice(v) && !q.get('text')) { const f = path.join(path.dirname(cloneRef(v).wav), 'sample.wav'); if (fs.existsSync(f)) return f; }
    const ve = voiceEngine(v);
    const [r] = await synthVoice([{ t: 0, text }], path.join(AUDIO_SAMPLES, 'voices'), { engine: ve.engine, voice: ve.speaker, log: (l) => console.log('[audio] ' + l) });
    return r.file;
  }
  throw new Error('needs ?style=<music> or ?voice=<voice>&text=...');
}

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 4400;
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const DEFAULT_MODE = process.env.VIDEOAI_MODE || 'auto';
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
// L9: pages only run the app's own scripts (external files, index.html has no inline script); pack text can never become code.
// frame-src: 'self' (the graphics preview frame) + exactly one external source — the youtube-nocookie player in the clip library's "Search YouTube"
// (controlled via postMessage, never loads the iframe_api script: script-src stays 'self').
const PAGE_CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-src 'self' https://www.youtube-nocookie.com; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const FRAME_CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'none'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8',
};

// ---- queue: one job runs at a time (rendering is heavy) ----
const queue = [];
let busy = false;
const queuedIds = new Set();
/** Queues one job (never twice). */
function enqueueJob(id, fn) {
  if (queuedIds.has(id)) return;
  queuedIds.add(id);
  enqueue(async () => { try { await fn(); } finally { queuedIds.delete(id); } });
}
function enqueue(fn) {
  queue.push(fn);
  pump();
}
async function pump() {
  if (busy) return;
  const fn = queue.shift();
  if (!fn) return;
  busy = true;
  try { await fn(); } catch (e) { console.error('[queue]', e); }
  busy = false;
  pump();
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

/** Serves static files under baseDir (blocks ../), supports Range for video. */
function serveFile(req, res, baseDir, rel) {
  const file = path.resolve(baseDir, '.' + path.sep + rel);
  if (!file.startsWith(path.resolve(baseDir) + path.sep)) return send(res, 403, { error: 'forbidden' });
  let st;
  try { st = fs.statSync(file); } catch { return send(res, 404, { error: 'file not found' }); }
  if (!st.isFile()) return send(res, 404, { error: 'file not found' });
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
  // Studio's graphics preview (studio/gfx-frame.html) is embedded in the app page itself (sandboxed iframe): frame-ancestors 'self'
  if (type.startsWith('text/html')) headers['Content-Security-Policy'] = path.basename(file) === 'gfx-frame.html' ? FRAME_CSP : PAGE_CSP;
  if (range && (range[1] || range[2])) {
    // "bytes=a-b", "bytes=a-" (to the end), "bytes=-n" (last n bytes)
    let start; let end;
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1; }
    else { const n = Number(range[2]); start = Math.max(0, st.size - n); end = st.size - 1; if (n === 0) start = st.size; }
    if (start >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}

// Thumbnail/demo video per template, in priority order:
//  image: 1. site/dist/media/<id>.webp (demo video poster, generated by site/build.mjs — not in the repo)
//        2. templates/thumbs/<id>.webp (360×640 keyframe checked into the repo; made by scripts/make-thumbs.mjs)
//        3. local reference-video frame (templates/ref/<id>/frames, tools/fetch_refs.py — not in the repo)
//        4. generated SVG poster (/poster/<id>.svg) from the template name + category
//  video: demo (site/dist/media/<id>.mp4) → local reference video → none
const DEMO = path.join(ROOT, 'site', 'dist', 'media');
const THUMBS = path.join(TEMPLATES, 'thumbs');
// WHYNOTFREE_NO_REF=1: skip templates/ref (simulates a fresh clone; used when taking docs screenshots).
const USE_REF = process.env.WHYNOTFREE_NO_REF !== '1';
function templateList() {
  // built-in + packs (packs/registry.mjs). Pack templates: thumbnail from the pack (/pack-thumbs/…) or an SVG poster; no demo video.
  return listTemplates().map((t) => {
    if (t.source !== 'builtin') {
      const pr = parsePackRef(t.ref);
      const r = resolveTemplate(t.ref);
      return {
        id: t.ref, ref: t.ref, name: t.name, nameEn: t.nameEn || '', blurb: t.blurb || '', blurbEn: t.blurbEn || '',
        category: t.category, genre: t.genre || '', genreEn: t.genreEn || '', technique: t.technique || [],
        difficulty: t.difficulty, narration: !!t.narration, source: t.source, packId: t.packId, restricted: true, hasGuidance: true, hasEn: false,
        thumb: r?.thumbFile ? `/pack-thumbs/${pr.packId}/template-${pr.slug}.webp` : `/poster/p/${pr.packId}/${pr.slug}.svg`,
        video: null, videoKind: null,
      };
    }
    const ref = path.join(TEMPLATES, 'ref', t.id);
    const refThumb = USE_REF && ['f_08.jpg', 'f_09.jpg', 'f_07.jpg'].find((f) => fs.existsSync(path.join(ref, 'frames', f)));
    const demo = fs.existsSync(path.join(DEMO, `${t.id}.mp4`));
    const demoPoster = fs.existsSync(path.join(DEMO, `${t.id}.webp`));
    const keyThumb = fs.existsSync(path.join(THUMBS, `${t.id}.webp`));
    const refVideo = USE_REF && fs.existsSync(path.join(ref, 'video.mp4'));
    return {
      id: t.id, ref: t.id, name: t.name, nameEn: t.nameEn || '', blurb: t.blurb || '', blurbEn: t.blurbEn || '',
      category: t.category, genre: t.genre, genreEn: t.genreEn || '', technique: t.technique,
      difficulty: t.difficulty, narration: t.narration, source: 'builtin', restricted: t.restricted,
      hasGuidance: t.hasGuidance, hasEn: !!t.hasEn,
      thumb: demoPoster ? `/demo/${t.id}.webp` : keyThumb ? `/thumbs/${t.id}.webp` : refThumb ? `/ref/${t.id}/frames/${refThumb}` : `/poster/${t.id}.svg`,
      video: demo ? `/demo/${t.id}.mp4` : refVideo ? `/ref/${t.id}/video.mp4` : null,
      videoKind: demo ? 'demo' : refVideo ? 'ref' : null,
      source: 'builtin',
    };
  });
}

/** SVG poster for a template with no demo video: gradient background keyed by id, style name, category. */
const CAT_LABEL = { faceless: 'Faceless', ads: 'Ads', 'multi-style': 'Multi-style', 'viet-nam': 'Vietnam' };
function posterSvg(t) {
  const n = BUILTIN_TEMPLATE_RE.test(t.id) ? Number(t.id) : [...String(t.id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);
  const h1 = (n * 47) % 360, h2 = (h1 + 40 + (n % 5) * 12) % 360;
  const x = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // wrap the name into at most 4 lines of ~12 characters (English name when there is one: the UI is English-only)
  const title = String(t.nameEn || t.name);
  const words = title.split(/\s+/); const lines = [''];
  for (const w of words) { if ((lines.at(-1) + ' ' + w).trim().length > 12 && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = (lines.at(-1) + ' ' + w).trim(); }
  const shown = lines.slice(0, 4);
  const tech = (t.technique || []).includes('three') ? '3D' : (t.technique || []).includes('webgl-shader') ? 'Shader' : '2D';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 960" width="540" height="960">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1} 45% 22%)"/><stop offset="1" stop-color="hsl(${h2} 55% 12%)"/></linearGradient></defs>
<rect width="540" height="960" fill="url(#g)"/>
<circle cx="${380 + (n % 7) * 10}" cy="${260 + (n % 4) * 30}" r="170" fill="hsl(${h2} 70% 60% / .18)"/>
<rect x="44" y="300" width="72" height="8" rx="4" fill="hsl(${h1} 80% 70%)"/>
<text x="44" y="270" font-family="'Be Vietnam Pro',sans-serif" font-size="30" font-weight="600" fill="#fff" fill-opacity=".7">${BUILTIN_TEMPLATE_RE.test(t.id) ? '#' + x(t.id) : x(String(t.id).split('/')[1] || '')}</text>
${shown.map((l, i) => `<text x="44" y="${390 + i * 74}" font-family="'Be Vietnam Pro',sans-serif" font-size="60" font-weight="800" fill="#fff">${x(l)}</text>`).join('\n')}
<text x="44" y="880" font-family="'Be Vietnam Pro',sans-serif" font-size="28" font-weight="500" fill="#fff" fill-opacity=".75">${x(CAT_LABEL[t.category] || t.category)} · ${tech}</text>
</svg>`;
}

// ---------- OpenCode: model in use (read from OpenCode itself, never guessed) ----------
let ocInfo = { at: 0, data: null };
/** OpenCode model list + default, cached for 30 seconds (each read spawns the opencode command). */
function opencodeInfo({ fresh = false } = {}) {
  if (!fresh && ocInfo.data && Date.now() - ocInfo.at < 30_000) return ocInfo.data;
  const installed = !!findOpencode();
  const list = installed ? listOpencodeModels() : { ok: false, models: [], error: 'opencode is not installed' };
  const def = installed ? readOpencodeDefaultModel(ROOT) : { model: null };
  const data = {
    installed,
    models: list.models || [],
    default: def.model || null,
    defaultSource: def.source || null,
    envModel: process.env.OPENCODE_MODEL || null,
    ...(list.ok ? {} : { error: list.error }),
  };
  ocInfo = { at: Date.now(), data };
  return data;
}

function jobView(job, withLog = false) {
  const dir = path.join(JOBS, job.id);
  const has = (f) => fs.existsSync(path.join(dir, f));
  const v = {
    ...job,
    templateTitle: templateName(job.templateId) || job.templateTitle,
    queued: queue.length,
    versions: listVersions(job.id).map((v) => ({ ...v, url: `/jobs/${job.id}/${v.file}` })),
    audioBusy: audioBusy(job.id),
    links: {
      mp4: has('out.mp4') && job.status === 'done' ? `/jobs/${job.id}/out.mp4` : null,
      preview: has('preview.jpg') ? `/jobs/${job.id}/preview.jpg` : null,
      prompt: `/jobs/${job.id}/PROMPT.md`,
      brief: has('brief.json') ? `/jobs/${job.id}/brief.json` : null,
    },
    paths: { dir, prompt: path.join(dir, 'PROMPT.md'), scene: path.join(dir, 'scene', 'index.html') },
  };
  if (v.error) v.error = redact(v.error);
  if (withLog) v.log = readLog(job.id, 120).map(redact);
  return v;
}

/** Newly created job: scheduled is left to the scheduler; manual just moves to waiting_agent; the rest are queued. */
async function startJob(job) {
  if (job.status === 'scheduled') return; // the scheduler runs it when due
  if (resolveMode(job.mode) === 'manual') await runJob(job.id);
  else enqueueJob(job.id, () => runJob(job.id));
}

/** Test-build job of a "Create a template from a video" draft: goes through the shared queue, returns the job when done. */
function draftTestRunner(id) {
  return new Promise((resolve) => {
    enqueueJob(id, async () => {
      try { resolve(await runJob(id, { force: true })); } catch (e) { console.error('[draft-test]', id, e.message); resolve(readJob(id)); }
    });
  });
}

let rewriteBusy = false;
let rewriteLast = 0;
let storyBusy = false;
let storyLast = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const p = decodeURIComponent(url.pathname);
  // DNS-rebinding protection: only accept Host 127.0.0.1/localhost on the right port.
  if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) return send(res, 421, { error: 'invalid host' });
  // Foreign websites must not be able to send write commands (create jobs, install packs, delete…): Origin must be the app itself (no Origin = local curl/agent).
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !originOk(req, ALLOWED_HOSTS)) {
    res.setHeader('Connection', 'close'); res.on('finish', () => req.destroy());
    return send(res, 403, { error: 'invalid origin' });
  }
  try {
    // ---- Logs (server/logs.mjs): read-only, secrets filtered out ----
    if (handleLogRoute(req, res, p, url, { send, originOk: (r) => originOk(r, ALLOWED_HOSTS), jobsDir: JOBS, editsDir: EDITS, readJob, readEdit: readEditJob })) return;
    // ---- Template packs .lumpack (packs/http.mjs) ----
    if (await handlePackRoute(req, res, p, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS })) return;
    // ---- B-roll: my clip library + free clips (edit/broll-http.mjs) — before edit/http.mjs (which has /edits/<id>/broll/…) ----
    if (await handleBrollRoute(req, res, p, url, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS })) return;
    // ---- Edit your video (edit/http.mjs) ----
    if (await handleEditRoute(req, res, p, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS })) return;
    // ---- Cut long clips into reels (edit/long-http.mjs) ----
    if (await handleLongRoute(req, res, p, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS })) return;
    // ---- My voices (server/voices-http.mjs) ----
    if (await handleVoiceRoute(req, res, p, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS })) return;
    // ---- Create a template from a video (packs/drafts-http.mjs): the test-build job goes through the shared queue ----
    if (await handleDraftRoute(req, res, p, { send, readBody, serveFile, allowedHosts: ALLOWED_HOSTS, runTest: draftTestRunner })) return;
    // ---- Machine check + Anthropic key (server/doctor.mjs) ----
    if (await handleDoctorRoute(req, res, p, url, { send, readBody, originOk: (r) => originOk(r, ALLOWED_HOSTS) })) return;
    // ---- API ----
    if (p === '/api/templates' && req.method === 'GET') return send(res, 200, templateList());
    if (p === '/api/version' && req.method === 'GET') return send(res, 200, { version: PKG_VERSION, update: updateState });
    if (p === '/api/config' && req.method === 'GET') {
      return send(res, 200, { defaultMode: DEFAULT_MODE, autoResolves: resolveMode('auto'), opencodeAvailable: !!findOpencode(), apiAvailable: llmReady(), apiProvider: activeProviderId(), apiProviderLabel: ((c) => (c.id === 'custom' && c.origin ? new URL(c.origin).host : c.label))(providerConfig()), apiOfficial: providerConfig().kind === 'anthropic', outputDir: !!config.outputDir(), rewriteEngine: resolveRewriteEngine(), storyEngine: resolveStoryEngine() });
    }
    if (p === '/api/opencode' && req.method === 'GET') return send(res, 200, opencodeInfo());
    if (p === '/api/prereqs' && req.method === 'GET') return send(res, 200, prereqStatus());
    if (p === '/api/prereqs/install' && req.method === 'POST') {
      const body = await readBody(req);
      const r = startPrereqInstall(body.id);
      return send(res, r.started ? 202 : 409, r.started ? prereqStatus() : { error: r.reason });
    }
    if (p === '/api/terminal/open' && req.method === 'POST') {
      const bin = findOpencode();
      if (!bin) return send(res, 409, { error: 'OpenCode is not installed (npm i -g opencode-ai)' });
      const r = await openTerminal(ROOT, bin, []);
      if (r.ok) console.log(`[terminal] opened OpenCode in a ${r.terminal} window`);
      return send(res, r.ok ? 200 : 500, r);
    }
    if (p === '/api/opencode/default' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        const r = setOpencodeDefaultModel(ROOT, body.model);
        ocInfo = { at: 0, data: null };
        console.log(`[opencode] default model → ${r.model} (${path.relative(ROOT, r.file)})`);
        return send(res, 200, { ok: true, ...r });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }
    if (p === '/api/rewrite' && req.method === 'POST') {
      // Double-click guard: one run at a time, at least 3 seconds apart.
      if (rewriteBusy) return send(res, 429, { error: 'A rewrite is already running, wait for it to finish' });
      if (Date.now() - rewriteLast < 3000) return send(res, 429, { error: 'Slow down a bit (3 seconds apart)' });
      const body = await readBody(req);
      if (String(body.content || '').length > REWRITE_MAX_CHARS) return send(res, 413, { error: `Content too long (max ${REWRITE_MAX_CHARS} characters)` });
      rewriteBusy = true;
      try {
        const r = await rewriteScript({ templateId: body.templateId, content: body.content, durationS: body.durationS, guidanceLang: body.guidanceLang });
        console.log(`[rewrite] template ${r.templateId}, ${r.durationS}s, ${r.engine}${r.fallbackFrom ? ' (after ' + r.fallbackFrom + ')' : ''}`);
        return send(res, 200, r);
      } catch (e) {
        return send(res, /AI is not configured/i.test(e.message) ? 503 : 422, { error: e.message });
      } finally {
        rewriteBusy = false; rewriteLast = Date.now();
      }
    }
    if (p === '/api/story' && req.method === 'POST') {
      // Story script: idea → structured JSON + content you can paste into the Content box. One run at a time.
      if (storyBusy) return send(res, 429, { error: 'A story is already being written, wait for it to finish' });
      if (Date.now() - storyLast < 3000) return send(res, 429, { error: 'Slow down a bit (3 seconds apart)' });
      const body = await readBody(req);
      if (String(body.idea || '').length > STORY_MAX_CHARS) return send(res, 413, { error: `Idea too long (max ${STORY_MAX_CHARS} characters)` });
      storyBusy = true;
      try {
        const r = await generateStory({
          idea: body.idea, durationS: body.durationS, tone: body.tone, audience: body.audience, brand: body.brand,
          cta: body.cta, sceneLenS: body.sceneLenS, lang: body.lang, engine: body.engine, opencodeModel: body.opencodeModel,
          platform: body.platform, hook: body.hook, structure: body.structure, ctaType: body.ctaType,
          series: body.series, keywords: body.keywords,
        });
        console.log(`[story] ${r.story.scenes.length} scenes, ${r.story.totalDurationS}s, ${r.engine}${r.fallbackFrom ? ' (sau khi ' + r.fallbackFrom + ')' : ''}`);
        return send(res, 200, r);
      } catch (e) {
        return send(res, /AI is not configured/i.test(e.message) ? 503 : 422, { error: e.message });
      } finally {
        storyBusy = false; storyLast = Date.now();
      }
    }
    if (p === '/api/story/presets' && req.method === 'GET') return send(res, 200, STORY_PRESETS);
    if (p === '/api/jobs' && req.method === 'GET') return send(res, 200, listJobs().map((j) => jobView(j)));
    if (p === '/api/jobs' && req.method === 'POST') {
      const body = await readBody(req);
      const job = createJob({ templateId: body.templateId, content: body.content, durationS: body.durationS, aspect: body.aspect, mode: body.mode || DEFAULT_MODE, model: body.model, opencodeModel: body.opencodeModel, runAt: body.runAt, source: body.source || 'web', audio: body.audio, guidanceLang: body.guidanceLang, story: body.story });
      await startJob(job);
      return send(res, 201, jobView(readJob(job.id), true));
    }
    if (p === '/api/jobs/batch' && req.method === 'POST') {
      // Several templates: one job each, same content + options. The whole batch is validated first; one bad id rejects all.
      const body = await readBody(req);
      if (!Array.isArray(body.templateIds)) return send(res, 400, { error: 'templateIds must be an array of template ids' });
      if (body.templateIds.length > MAX_BATCH) return send(res, 400, { error: `Max ${MAX_BATCH} templates per batch` });
      let jobs;
      try {
        jobs = createJobs({ templateIds: body.templateIds, content: body.content, durationS: body.durationS, aspect: body.aspect, mode: body.mode || DEFAULT_MODE, model: body.model, opencodeModel: body.opencodeModel, runAt: body.runAt, source: body.source || 'web', audio: body.audio, guidanceLang: body.guidanceLang, story: body.story });
      } catch (e) { return send(res, 400, { error: e.message, badIds: e.badIds || [] }); }
      for (const job of jobs) await startJob(job);
      console.log(`[batch] ${jobs.length} job: ${jobs.map((j) => j.templateId).join(', ')}`);
      return send(res, 201, { jobs: jobs.map((j) => jobView(readJob(j.id))) });
    }
    let ms = /^\/api\/jobs\/([\w-]+)\/scene$/.exec(p);
    if (ms && req.method === 'POST') {
      const body = await readBody(req, 2_500_000);
      if (body.audio !== undefined && body.audio !== null) await saveAudioSpec(ms[1], body.audio); // scene/audio.json (AUTHORING §9)
      const r = submitScene(ms[1], body.html, body.brief);
      return send(res, r.ok ? 200 : 422, r);
    }
    ms = /^\/api\/jobs\/([\w-]+)\/preview$/.exec(p);
    if (ms && req.method === 'POST') {
      const r = await previewJob(ms[1]);
      return send(res, r.ok ? 200 : 422, { ok: r.ok, errors: r.errors, preview: r.ok ? `/jobs/${ms[1]}/preview.jpg` : null });
    }
    let m = /^\/api\/jobs\/([\w-]+)$/.exec(p);
    if (m && req.method === 'GET') {
      const job = readJob(m[1]);
      return job ? send(res, 200, jobView(job, true)) : send(res, 404, { error: 'job not found' });
    }
    if (m && req.method === 'DELETE') {
      if (queuedIds.has(m[1])) return send(res, 409, { error: 'Job is running or queued, wait for it to finish before deleting' });
      try {
        const ok = deleteJob(m[1]);
        if (ok) console.log(`[jobs] deleted ${m[1]}`);
        return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: 'job not found' });
      } catch (e) {
        return send(res, e.code === 'busy' ? 409 : 400, { error: e.message });
      }
    }
    m = /^\/api\/jobs\/([\w-]+)\/render$/.exec(p);
    if (m && req.method === 'POST') {
      const job = readJob(m[1]);
      if (!job) return send(res, 404, { error: 'job not found' });
      enqueueJob(job.id, () => renderJob(job.id));
      return send(res, 202, jobView(job, true));
    }
    // ---- audio ----
    if (p === '/api/audio/options' && req.method === 'GET') return send(res, 200, audioOptions());
    if (p === '/api/audio/preview' && req.method === 'GET') {
      const f = await audioPreviewFile(url.searchParams);
      return serveFile(req, res, path.dirname(f), path.basename(f));
    }
    m = /^\/api\/jobs\/([\w-]+)\/audio$/.exec(p);
    if (m && req.method === 'POST') {
      const job = readJob(m[1]);
      if (!job) return send(res, 404, { error: 'job not found' });
      if (job.status !== 'done' && !fs.existsSync(path.join(JOBS, job.id, 'out.mp4'))) return send(res, 409, { error: 'video has not finished rendering' });
      if (audioBusy(job.id)) return send(res, 409, { error: 'audio is being mixed for this video' });
      const body = await readBody(req);
      const prefs = { music: body.music, voice: body.voice, sfx: body.sfx };
      normalizeAudioPrefs({ ...prefs }); // validate early, respond 400 if invalid
      reAudio(job.id, prefs).catch((e) => console.error('[audio]', job.id, e.message)); // runs in the background; the UI polls GET /api/jobs/:id
      return send(res, 202, { ...jobView(readJob(job.id), true), audioBusy: true });
    }
    m = /^\/api\/jobs\/([\w-]+)\/versions$/.exec(p);
    if (m && req.method === 'GET') return send(res, 200, listVersions(m[1]).map((v) => ({ ...v, url: `/jobs/${m[1]}/${v.file}` })));
    if (p.startsWith('/api/')) return send(res, 404, { error: 'no such API endpoint' });

    // ---- file ----
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' });
    if (p.startsWith('/ref/') && USE_REF) return serveFile(req, res, path.join(TEMPLATES, 'ref'), p.slice(5));
    m = /^\/demo\/(\d{3}\.(?:mp4|webp))$/.exec(p);
    if (m) return serveFile(req, res, DEMO, m[1]);
    m = /^\/thumbs\/(\d{3}\.webp)$/.exec(p);
    if (m) return serveFile(req, res, THUMBS, m[1]);
    m = /^\/poster\/(\d{3})\.svg$/.exec(p);
    if (m) {
      const t = loadCatalog().find((x) => x.id === m[1]);
      return t ? send(res, 200, posterSvg(t), 'image/svg+xml; charset=utf-8') : send(res, 404, { error: 'template not found' });
    }
    m = /^\/poster\/p\/([a-z0-9.-]{5,49})\/([a-z][a-z0-9-]{1,31})\.svg$/.exec(p);
    if (m) {
      const r = parsePackRef(`${m[1]}/${m[2]}`) && resolveTemplate(`${m[1]}/${m[2]}`);
      return r ? send(res, 200, posterSvg({ id: r.ref, name: r.meta.name, nameEn: r.meta.nameEn, category: r.meta.category, technique: r.meta.technique }), 'image/svg+xml; charset=utf-8') : send(res, 404, { error: 'template not found' });
    }
    m = /^\/jobs\/([\w-]+)\/(versions\/out-\d{1,4}\.mp4)$/.exec(p);
    if (m) return serveFile(req, res, path.join(JOBS, m[1]), m[2]);
    m = /^\/jobs\/([\w-]+)\/(out\.mp4|preview\.jpg|PROMPT\.md|brief\.json)$/.exec(p);
    if (m) return serveFile(req, res, path.join(JOBS, m[1]), m[2]);
    // fonts: Studio's graphics preview runs sandboxed (empty origin) → loading fonts needs CORS
    if (p.startsWith('/fonts/')) { res.setHeader('Access-Control-Allow-Origin', '*'); return serveFile(req, res, path.join(ROOT, 'engine', 'fonts'), p.slice(7)); }
    // Script Studio page (write the script before building): /script and /script/ both serve script.html
    if (p === '/script' || p === '/script/') return serveFile(req, res, PUBLIC, 'script.html');
    return serveFile(req, res, PUBLIC, p === '/' ? 'index.html' : p.slice(1));
  } catch (e) {
    return send(res, 400, { error: e.message });
  }
});

markStale();
initEdits(); // edits left running when the server stopped → mark them failed so they can be retried
initLongs(); // long-clip runs left scanning/building → "interrupted", use Resume
initVoices(); // voice clones left processing → mark them failed
initDrafts(); // "Create a template from a video" drafts left running → mark them failed
// Jobs left queued (server stopped before they ran) → run them again.
for (const j of listJobs()) if (j.status === 'queued' && resolveMode(j.mode) !== 'manual') enqueueJob(j.id, () => runJob(j.id));
// Scheduler: checks every 15 seconds, queues jobs that are due.
function tick() { for (const j of dueJobs()) enqueueJob(j.id, () => runJob(j.id, { force: true })); }
setInterval(tick, 15000);
tick();

// Check GitHub for a new release (in the background, never blocks the app): at startup and every 6 hours. The UI reads /api/version.
const PKG_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
let updateState = null;
function checkUpdateBg() {
  if (process.env.WHYNOTFREE_SKIP_UPDATE === '1') return;
  const p = spawn(process.execPath, [fileURLToPath(new URL('../scripts/update.mjs', import.meta.url)), '--json'], { windowsHide: true });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.on('error', () => {});
  p.on('close', () => { try { updateState = JSON.parse(out); } catch { /* ignore */ } });
}
setTimeout(checkUpdateBg, 3000);
setInterval(checkUpdateBg, 6 * 3600 * 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`WhynotFree: http://${HOST}:${PORT}  (default mode: ${DEFAULT_MODE} → ${resolveMode(DEFAULT_MODE)}; OUTPUT_DIR ${config.outputDir() ? 'set' : 'not set'})`);
});

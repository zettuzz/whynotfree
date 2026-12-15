// Job store + pipeline: create job → (schedule) → generate scene (api | opencode | manual) → preview → render → copy to OUTPUT_DIR.
// Shared by the CLI, the REST server and the MCP server.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, resolveModel } from './config.mjs';
import { buildPrompt, pickGuidance, normGuidanceLang } from './prompt.mjs';
import { runOpencode, findOpencode, normalizeOpencodeModel } from './opencode.mjs';
import { runApi, authMessage } from './api.mjs';
import { llmReady, llmKnownRejected } from './llm.mjs';
import { preview } from '../engine/preview.mjs';
import { render } from '../engine/render.mjs';
import { lintScene, syncLib } from '../engine/lib.mjs';
import { normalizeAudioPrefs, styleFromGuidance } from '../engine/audio/prefs.mjs';
import { isRestrictedSource } from '../engine/sandbox.mjs';
import { resolveTemplate, readGuidance } from '../packs/registry.mjs';
import { normRatio, dimsOf } from '../engine/ratio.mjs';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const JOBS = path.join(ROOT, 'jobs');
export const TEMPLATES = path.join(ROOT, 'templates');

// Status: scheduled → queued → generating → (waiting_agent) → previewing → rendering → done | error
export const STATUS = ['scheduled', 'queued', 'generating', 'waiting_agent', 'previewing', 'rendering', 'done', 'error'];
// Mode: auto (api → opencode → manual) | api | opencode | manual (= agent: an external agent writes the scene itself)
export const MODES = ['auto', 'api', 'opencode', 'manual'];
/** Old 'claude' mode (Claude Code) becomes 'opencode' so old job.json files still run. */
export const normMode = (m) => (m === 'claude' ? 'opencode' : m === 'agent' ? 'manual' : m);

/** Public template catalogue: [{id, name, blurb, category, genre, technique[], difficulty, narration}]. */
export function loadCatalog() {
  return JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'catalog.json'), 'utf8'));
}
/** 4×4 grid image of the reference video (only on machines that ran tools/fetch_refs.py; not shipped in the repo). */
export function refSheetPath(id) { return path.join(TEMPLATES, 'ref', id, 'sheet.jpg'); }
/** Current style name of the template (old jobs may still hold an old name in templateTitle). id = reference code (builtin or pack). */
export function templateName(id) {
  try { return resolveTemplate(id)?.meta.name || null; } catch { return null; }
}
/** Guidance file of the template (via packs/registry.mjs: builtin or installed pack); a builtin template without a file still returns the old path. */
export function guidancePath(id) {
  const t = resolveTemplate(id);
  return t?.file || path.join(TEMPLATES, 'guidance', `${id}.md`);
}
export function hasGuidance(id) { return !!resolveTemplate(id)?.file; }

/** Job directory, blocks path traversal: id is only letters/digits/_/-, the result must stay inside jobs/. */
export function jobDir(id) {
  if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)) throw new Error('invalid jobId');
  const d = path.resolve(JOBS, id);
  if (path.dirname(d) !== path.resolve(JOBS)) throw new Error('invalid jobId');
  return d;
}
const jobFile = (id) => path.join(jobDir(id), 'job.json');

export function readJob(id) {
  try { return JSON.parse(fs.readFileSync(jobFile(id), 'utf8')); } catch { return null; }
}
function writeJob(job) {
  job.updatedAt = new Date().toISOString();
  fs.writeFileSync(jobFile(job.id), JSON.stringify(job, null, 2));
  return job;
}
export function listJobs() {
  if (!fs.existsSync(JOBS)) return [];
  return fs.readdirSync(JOBS).filter((d) => /^[\w-]+$/.test(d)).map(readJob).filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}
export function logTo(job) {
  const f = path.join(jobDir(job.id), 'log.txt');
  return (line) => fs.appendFileSync(f, `[${new Date().toISOString().slice(11, 19)}] ${line}\n`);
}
export function readLog(id, max = 200) {
  try { return fs.readFileSync(path.join(jobDir(id), 'log.txt'), 'utf8').split('\n').filter(Boolean).slice(-max); } catch { return []; }
}
function update(id, patch) {
  const cur = readJob(id);
  Object.assign(cur, patch);
  return writeJob(cur);
}
function setStatus(job, status, extra = {}) {
  const cur = readJob(job.id) || job;
  Object.assign(cur, extra, { status });
  if (status !== 'error') delete cur.error;
  writeJob(cur);
  logTo(cur)(`status → ${status}${extra.error ? ': ' + extra.error : ''}`);
  return cur;
}

/** Converts a time string (ISO, or "2026-11-28T07:00" = local time) to ISO UTC. */
export function parseRunAt(v) {
  if (v === undefined || v === null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`Cannot understand the scheduled time: ${v} (use the 2026-11-28T07:00 form)`);
  return d.toISOString();
}

// Duration: 3 seconds → 10 minutes. Accepts seconds (8, 90) or a string "90", "90s", "1:30", "10:00".
export const MIN_DURATION_S = 3;
export const MAX_DURATION_S = 600;
/** Turns the duration the user typed into whole seconds. Empty → default (8). Malformed / outside 3s–10 minutes → error. */
export function parseDuration(v, fallback = 8) {
  if (v === undefined || v === null || v === '') return fallback;
  let s;
  if (typeof v === 'number') s = v;
  else {
    const t = String(v).trim().toLowerCase().replace(/\s+/g, '');
    let m;
    if ((m = /^(\d{1,4})(?:s|giây|giay)?$/.exec(t))) s = Number(m[1]);
    else if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(t))) s = Number(m[1]) * 60 + Number(m[2]);
    else if ((m = /^(\d{1,2})(?:m|p|phút|phut)$/.exec(t))) s = Number(m[1]) * 60;
    else throw new Error(`Cannot understand the duration: "${v}" (type seconds like 90, or minutes:seconds like 1:30)`);
  }
  if (!Number.isFinite(s)) throw new Error(`Invalid duration: ${v}`);
  s = Math.round(s);
  if (s < MIN_DURATION_S || s > MAX_DURATION_S) throw new Error(`Duration ${s}s outside the limit ${MIN_DURATION_S} seconds – 10 minutes`);
  return s;
}
/** 90 → "1:30"; 8 → "8s". */
export function fmtDuration(s) {
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Creates a job. input = {templateId, content, durationS=8, aspect='9:16' (| ratio: 9:16 · 16:9 · 4:3 · 3:4), mode, runAt?, source?, guidanceLang?: auto|vi|en} */
export function createJob(input) {
  const raw = String(input.templateId || '').trim();
  const t = resolveTemplate(raw);
  if (!t) throw new Error(`No template ${raw}`);
  const templateId = t.ref;
  if (!t.file) throw new Error(`Template ${templateId} has no guidance yet`);
  const tpl = { name: t.meta.name, technique: t.meta.technique };
  const content = String(input.content || '').trim();
  if (!content) throw new Error('Missing content');
  if (content.length > 4000) throw new Error('Content too long (max 4000 characters)');
  const durationS = parseDuration(input.durationS);
  const aspect = normRatio(input.aspect ?? input.ratio);
  const { width, height } = dimsOf(aspect);
  let mode = normMode(input.mode || 'manual');
  if (!MODES.includes(mode)) throw new Error(`Invalid mode: ${mode} (auto|api|opencode|manual|agent)`);
  const runAt = parseRunAt(input.runAt);
  const audio = normalizeAudioPrefs(input.audio); // {music, voice, sfx} — see engine/audio/prefs.mjs
  const guidanceLang = normGuidanceLang(input.guidanceLang); // guidance version the AI reads: auto (content language) | vi | en
  const model = resolveModel(input.model, tpl.technique); // auto → Opus (3D/shader) | Sonnet (2D)
  const opencodeModel = normalizeOpencodeModel(input.opencodeModel); // OpenCode model (provider/model), empty = OpenCode default
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(2, 14);
  // pack templates: the reference code has "." and "/" → the job id uses the first 6 hex of sha256(code), still matching ^[\w-]{1,80}$
  const tag = t.source === 'builtin' ? templateId : 'p' + crypto.createHash('sha256').update(templateId).digest('hex').slice(0, 6);
  const id = `${stamp}-${tag}-${crypto.randomBytes(2).toString('hex')}`;
  const dir = path.join(JOBS, id);
  fs.mkdirSync(path.join(dir, 'scene'), { recursive: true });
  const sheet = t.source === 'builtin' ? refSheetPath(templateId) : null; // L10: never give a pack's images to the AI
  const hasRef = !!sheet && fs.existsSync(sheet);
  if (hasRef) fs.copyFileSync(sheet, path.join(dir, 'ref-sheet.jpg'));
  const job = {
    id, templateId, templateTitle: tpl.name, templateSource: t.source, ...(t.packId ? { packId: t.packId } : {}), restricted: isRestrictedSource(t.source),
    content, durationS, aspect, width, height, mode, hasRef, audio, model, guidanceLang,
    ...(opencodeModel ? { opencodeModel } : {}),
    ...(input.story && typeof input.story === 'object' && JSON.stringify(input.story).length <= 100_000 ? { story: input.story } : {}),
    status: runAt && new Date(runAt) > new Date() ? 'scheduled' : 'queued',
    runAt, source: input.source || 'api', createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, 'PROMPT.md'), buildPrompt(job));
  if (job.story) fs.writeFileSync(path.join(dir, 'story.json'), JSON.stringify(job.story, null, 2));
  writeJob(job);
  const gl = pickGuidance(job);
  logTo(job)(`created job: template ${templateId} "${tpl.name}", ${durationS}s, frame ${aspect} (${width}×${height}), mode ${mode}, model ${model.alias} (${model.why})${runAt ? ', scheduled ' + runAt : ''} (from ${job.source}); on-screen text ${gl?.screen}, guidance version ${gl?.lang}${guidanceLang !== 'auto' ? ` (user chose ${guidanceLang}${gl?.lang !== guidanceLang ? ', the template has no such version' : ''})` : ''}`);
  return job;
}

/** Max templates in one batch (selecting several templates at once). */
export const MAX_BATCH = 12;
/** "009,45, 062" | ['009', 45] → ['009','045','062'] (deduped, order kept). */
export function parseTemplateIds(v) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/);
  const ids = [];
  for (const x of raw) {
    const s = String(x ?? '').trim();
    if (!s) continue;
    const id = /^\d{1,3}$/.test(s) ? s.padStart(3, '0') : s;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}
/**
 * Validates the whole batch BEFORE creating anything (one bad entry rejects the batch, no job is created): the id must be in the catalogue + have guidance,
 * and the shared fields (content, duration, mode, model, scheduled time, audio) must be valid. Returns the normalized id list.
 */
export function validateBatch(input) {
  const ids = parseTemplateIds(input.templateIds);
  if (!ids.length) throw new Error('Missing templateIds (pick at least 1 template)');
  if (ids.length > MAX_BATCH) throw new Error(`At most ${MAX_BATCH} templates per batch (got ${ids.length})`);
  const cat = new Map(ids.map((id) => [id, resolveTemplate(id)]).filter(([, t]) => t).map(([id, t]) => [id, { technique: t.meta.technique, file: t.file }]));
  const unknown = ids.filter((id) => !cat.has(id));
  const noGuide = ids.filter((id) => cat.has(id) && !cat.get(id).file);
  if (unknown.length || noGuide.length) {
    const parts = [];
    if (unknown.length) parts.push(`no template ${unknown.join(', ')}`);
    if (noGuide.length) parts.push(`template ${noGuide.join(', ')} has no guidance yet`);
    const err = new Error(`Whole batch rejected: ${parts.join('; ')}`);
    err.badIds = [...unknown, ...noGuide];
    throw err;
  }
  const content = String(input.content || '').trim();
  if (!content) throw new Error('Missing content');
  if (content.length > 4000) throw new Error('Content too long (max 4000 characters)');
  parseDuration(input.durationS);
  normRatio(input.aspect ?? input.ratio);
  const mode = normMode(input.mode || 'manual');
  if (!MODES.includes(mode)) throw new Error(`Invalid mode: ${mode} (auto|api|opencode|manual|agent)`);
  parseRunAt(input.runAt);
  normGuidanceLang(input.guidanceLang);
  normalizeAudioPrefs(input.audio && typeof input.audio === 'object' ? { ...input.audio } : input.audio);
  for (const id of ids) resolveModel(input.model, cat.get(id).technique);
  normalizeOpencodeModel(input.opencodeModel);
  return ids;
}
/** Creates one job per template (same content/duration/audio/mode/model). Validates everything first (validateBatch). Returns the array of jobs. */
export function createJobs(input) {
  const ids = validateBatch(input);
  const { templateIds: _ignored, ...common } = input;
  return ids.map((templateId) => createJob({ ...common, templateId }));
}

/** Frame size of the job (old jobs have no aspect → 9:16). */
export function jobDims(job) { return dimsOf(job?.aspect || '9:16'); }

/** Does the job run restricted (L1–L4): non-builtin templates are always restricted; builtin ones follow WHYNOTFREE_RESTRICT (evaluated at run time). */
export function jobRestricted(job) {
  return isRestrictedSource(job?.templateSource || 'builtin');
}

/** auto → api (Anthropic key, or another provider fully configured, see llm.mjs) → opencode (opencode command exists) → manual. */
export function resolveMode(mode) {
  mode = normMode(mode);
  if (mode !== 'auto') return mode;
  // the key is known to be bad (recent 401/403) and OpenCode is installed → go straight to OpenCode instead of eating a 401 first
  if (llmReady() && !(llmKnownRejected() && findOpencode())) return 'api';
  if (findOpencode()) return 'opencode';
  return 'manual';
}

/** Max time for OpenCode to write the scene: 25 minutes, longer videos add 5 minutes per minute of video (90-minute cap). */
function opencodeTimeoutMs(durationS = 8) {
  return Math.min(90, 25 + Math.ceil(Math.max(0, durationS - 60) / 60) * 5) * 60 * 1000;
}

/** Claims the right to run one job (prevents 2 processes running it: server + `cli run-due`). */
function claim(id) {
  const f = path.join(jobDir(id), '.claim');
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return true; } catch { /* someone else holds it */ }
    try { // the holder died → reclaim then retry
      const pid = Number(fs.readFileSync(f, 'utf8'));
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) return false;
      fs.rmSync(f, { force: true });
    } catch { return false; }
  }
  return false;
}
/** Is any process really running this job (a live process's .claim file). */
export function jobActive(id) {
  try {
    const pid = Number(fs.readFileSync(path.join(jobDir(id), '.claim'), 'utf8'));
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  } catch { return false; }
}
function release(id) { try { fs.rmSync(path.join(jobDir(id), '.claim'), { force: true }); } catch { /* ignore */ } }

/** Deletes a whole job (jobs/<id> directory): MP4, log, scene, every version. Refused while the job is running. */
export function deleteJob(id) {
  const s = String(id || '');
  if (!/^[\w-]{1,80}$/.test(s)) throw new Error('invalid job id');
  const dir = jobDir(s);
  if (!fs.existsSync(dir)) return false;
  if (jobActive(s)) throw Object.assign(new Error('Job is running, wait for it to finish then delete'), { code: 'busy' });
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

/** Runs a job: generates the scene per mode then renders; manual → stops at waiting_agent; scheduled but not due → stays scheduled. */
export async function runJob(id, { force = false } = {}) {
  let job = readJob(id);
  if (!job) throw new Error('Job not found ' + id);
  if (job.status === 'scheduled' && !force && job.runAt && new Date(job.runAt) > new Date()) return job;
  const engine = resolveMode(job.mode);
  if (engine === 'manual') {
    // The agent already submitted the scene and scheduled it → render when due.
    if (job.runAt && fs.existsSync(path.join(jobDir(id), 'scene', 'index.html'))) return renderJob(id);
    return setStatus(job, 'waiting_agent', { engine });
  }
  if (!claim(id)) return readJob(id);
  try {
    const restricted = jobRestricted(job);
    job = setStatus(job, 'generating', { engine, restricted });
    const log = logTo(job);
    const prompt = fs.readFileSync(path.join(jobDir(id), 'PROMPT.md'), 'utf8');
    const viaOpencode = () => runOpencode(jobDir(id), prompt, log, { timeoutMs: opencodeTimeoutMs(job.durationS), model: job.opencodeModel || process.env.OPENCODE_MODEL || undefined, restricted });
    let r = engine === 'api' ? await runApi(job, jobDir(id), prompt, log, (usage) => update(id, { usage })) : await viaOpencode();
    if (!r.ok && r.authError) {
      // Bad/revoked key (401/403): auto mode + OpenCode installed → build with OpenCode (same as rewrite.mjs)
      const opencodeOk = !!findOpencode();
      if (job.mode === 'auto' && opencodeOk) {
        log(`api error ${r.status} (${r.provider || 'Anthropic'} key invalid) → switching to OpenCode`);
        job = setStatus(readJob(id), 'generating', { engine: 'opencode', fallbackFrom: `api error ${r.status}` });
        r = await viaOpencode();
      } else r = { ...r, error: authMessage(r.status, { opencodeAvailable: opencodeOk, provider: r.provider || 'Anthropic' }) };
    }
    if (r.ok && engine === 'opencode' && !fs.existsSync(path.join(jobDir(id), 'scene', 'index.html'))) r = { ok: false, error: 'opencode finished but there is no scene/index.html' };
    if (!r.ok) return setStatus(job, 'error', { error: r.error });
    return await renderJob(id, { claimed: true });
  } finally {
    release(id);
  }
}

/** Scheduled jobs that are due → run them (one by one). Returns the ids that ran. */
export async function runDue({ log = () => {} } = {}) {
  const now = new Date();
  const due = listJobs().filter((j) => j.status === 'scheduled' && j.runAt && new Date(j.runAt) <= now)
    .sort((a, b) => (a.runAt < b.runAt ? -1 : 1));
  const done = [];
  for (const j of due) {
    log(`running scheduled job ${j.id} (scheduled ${j.runAt})`);
    const r = await runJob(j.id, { force: true });
    done.push({ id: j.id, status: r.status, error: r.error });
  }
  return done;
}
export function dueJobs() {
  const now = new Date();
  return listJobs().filter((j) => j.status === 'scheduled' && j.runAt && new Date(j.runAt) <= now);
}

/** An external agent submits the scene: writes scene/index.html, static-checks it like the engine. On error → keeps the old version. */
export function submitScene(id, html, brief) {
  const job = readJob(id);
  if (!job) throw new Error('Job not found ' + id);
  if (typeof html !== 'string' || html.length < 50) throw new Error('empty html');
  if (html.length > 2_000_000) throw new Error('html too large (> 2 MB)');
  const sceneDir = path.join(jobDir(id), 'scene');
  fs.mkdirSync(sceneDir, { recursive: true });
  const file = path.join(sceneDir, 'index.html');
  const prev = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.writeFileSync(file, html);
  syncLib(sceneDir);
  const lint = lintScene(sceneDir, { restricted: jobRestricted(job), expect: jobDims(job) });
  if (lint.errors.length) {
    if (prev) fs.writeFileSync(file, prev); else fs.rmSync(file);
    return { ok: false, errors: lint.errors, warnings: lint.warnings };
  }
  if (brief !== undefined && brief !== null) {
    const text = typeof brief === 'string' ? brief : JSON.stringify(brief, null, 2);
    fs.writeFileSync(path.join(jobDir(id), 'brief.json'), text);
  }
  logTo(job)(`received scene/index.html (${html.length} characters)${lint.warnings.length ? ', warnings: ' + lint.warnings.join('; ') : ''}`);
  return { ok: true, errors: [], warnings: lint.warnings, meta: lint.meta };
}

/** Preview only (no render). */
export async function previewJob(id) {
  const job = readJob(id);
  if (!job) throw new Error('Job not found ' + id);
  const dir = jobDir(id);
  if (!fs.existsSync(path.join(dir, 'scene', 'index.html'))) return { ok: false, errors: ['no scene/index.html yet'] };
  return preview(path.join(dir, 'scene'), path.join(dir, 'preview.jpg'), logTo(job), { restricted: jobRestricted(job), expect: jobDims(job) });
}

/** Preview + render a job that already has scene/index.html. */
export async function renderJob(id, { quality = 'looks', audio, claimed = false } = {}) {
  let job = readJob(id);
  if (!job) throw new Error('Job not found ' + id);
  if (!claimed && !claim(id)) return job;
  try {
    const dir = jobDir(id);
    const log = logTo(job);
    if (!fs.existsSync(path.join(dir, 'scene', 'index.html'))) return setStatus(job, 'error', { error: 'no scene/index.html yet' });
    const restricted = jobRestricted(job);
    job = setStatus(job, 'previewing');
    const pv = await preview(path.join(dir, 'scene'), path.join(dir, 'preview.jpg'), log, { restricted, expect: jobDims(job) });
    if (!pv.ok) return setStatus(job, 'error', { error: pv.errors.join('; ') });
    job = setStatus(job, 'rendering');
    // job.audio: string = a concatenated audio file (legacy); object = options {music, voice, sfx} applied to scene/audio.json
    const audioFile = audio || (typeof job.audio === 'string' ? path.join(dir, job.audio) : undefined);
    // pack removed: guidance can no longer be read → drop fallbackStyle (the scene + PROMPT.md are already in the job)
    const g = readGuidance(job.templateId);
    const audioPrefs = job.audio && typeof job.audio === 'object' ? { ...job.audio, ...(g ? { fallbackStyle: styleFromGuidance(g) } : {}) } : undefined;
    const rr = await render(path.join(dir, 'scene'), path.join(dir, 'out.mp4'), { quality, audio: audioFile, audioPrefs, log, restricted, expect: jobDims(job) });
    if (!rr.ok) return setStatus(job, 'error', { error: rr.errors.join('; ') });
    const v = rr.probe?.streams?.find((s) => s.width) || {};
    const output = { mp4: 'out.mp4', preview: 'preview.jpg', width: v.width, height: v.height, fps: v.r_frame_rate, duration: Number(rr.probe?.format?.duration) };
    const exported = exportOutput(job, log);
    if (exported) output.exported = exported;
    return setStatus(job, 'done', { output });
  } finally {
    if (!claimed) release(id);
  }
}

function slugify(s, max = 40) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[đĐ]/g, 'd')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'video';
}
function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Copies out.mp4 to OUTPUT_DIR (e.g. a Google Drive for Desktop folder). No OUTPUT_DIR → skipped. */
export function exportOutput(job, log = () => {}) {
  const outDir = config.outputDir();
  if (!outDir) return null;
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const base = `${localDate()}-${String(job.templateId).replace(/[^\w-]+/g, '-')}-${slugify(job.content)}`;
    let name = `${base}.mp4`;
    for (let i = 2; fs.existsSync(path.join(outDir, name)); i++) name = `${base}-${i}.mp4`;
    fs.copyFileSync(path.join(jobDir(job.id), 'out.mp4'), path.join(outDir, name));
    log(`copied to OUTPUT_DIR: ${path.join(outDir, name)}`);
    return path.join(outDir, name);
  } catch (e) {
    log(`copying to OUTPUT_DIR failed: ${e.message}`);
    return null;
  }
}

/** On server restart: a half-run job (no one holds it any more) is marked as an error. Scheduled jobs are left alone. */
export function markStale() {
  for (const j of listJobs()) {
    if (!['queued', 'generating', 'previewing', 'rendering'].includes(j.status)) continue;
    const lock = path.join(jobDir(j.id), '.claim');
    if (fs.existsSync(lock)) {
      const pid = Number(fs.readFileSync(lock, 'utf8'));
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { /* already dead */ }
      if (alive) continue;
      release(j.id);
    } else if (j.status === 'queued') continue; // queued with no holder: let the scheduler run it again
    setStatus(j, 'error', { error: 'server restarted while the job was running' });
  }
}

export function jobPaths(id) {
  const dir = jobDir(id);
  return { dir, scene: path.join(dir, 'scene'), sceneHtml: path.join(dir, 'scene', 'index.html'), mp4: path.join(dir, 'out.mp4'), preview: path.join(dir, 'preview.jpg'), prompt: path.join(dir, 'PROMPT.md') };
}

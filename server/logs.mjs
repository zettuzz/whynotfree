// Logs for the user: see why a job failed without opening a terminal.
//   GET /api/logs/job/:id   → template-built job (jobs/<id>/log.txt)
//   GET /api/logs/edit/:id  → job edit (edits/<id>/log.txt)
//   GET /api/logs/server    → latest server log (in-RAM ring buffer + tail of logs/server.log when that file exists)
//   add ?download=1 → text/plain with Content-Disposition (the "Download .txt" button)
// Read-only. id is strictly checked (^[\w-]{1,80}$, no "." so no ".."), foreign Origin → 403 like the write routes.
// Every returned string goes through redact(): API keys (sk-…), KEY=/TOKEN=, Authorization/Bearer headers, x-api-key, JWT,
// GitHub/Slack/AWS tokens, ?key=/&token= in URLs; the home directory path is shortened to "~".
// explain(): maps common errors to a code (the UI looks up i18n "log.why.<code>"); no code matches → the UI shows the redacted text as is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOG_TAIL = 300;          // last lines of the job log returned
const RING_MAX = 1000;                // server log lines kept in RAM
const MAX_LINE = 2000;                // truncate overlong lines (tracebacks, error JSON)
const ID_RE = /^[\w-]{1,80}$/;

// ---- secret filtering ------------------------------------------------------------------------------------------------
const HIDE = '[hidden]';
const homeForms = (() => {
  const h = os.homedir();
  if (!h || h.length < 3) return [];
  const fwd = h.replace(/\\/g, '/');
  const set = new Set([h, fwd, h.replace(/\\/g, '\\\\'), fwd.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`)]);
  return [...set].sort((a, b) => b.length - a.length);
})();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const HOME_RE = homeForms.length ? new RegExp(homeForms.map(reEsc).join('|'), 'gi') : null;
const RULES = [
  // KEY=..., TOKEN: ..., "api_key": "...", password=... (variable/property names containing key/token/secret/password)
  [/((?:["']?)[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token(?![sS])|passw(?:or)?d|auth[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(["']?)[^\s"',;&]{3,}\2/gi, `$1$2${HIDE}$2`],
  // header Authorization / Proxy-Authorization / x-api-key / Cookie
  [/((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]+/gi, `$1${HIDE}`],
  [/((?:x-api-key|x-goog-api-key|api-key|cookie|set-cookie)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, `$1${HIDE}`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDE}`],
  // keys shaped sk-… (Anthropic sk-ant-…, OpenAI sk-…/sk-proj-…), GitHub/Slack/Google/AWS/HuggingFace tokens, JWT
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}/g, `sk-${HIDE}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, HIDE],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, HIDE],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDE],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDE],
  [/\bhf_[A-Za-z0-9]{20,}/g, HIDE],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, HIDE],
  // ?key=… &token=… trong URL
  [/([?&](?:key|api_key|apikey|token|access_token|auth|sig|signature)=)[^&\s"']+/gi, `$1${HIDE}`],
  // password in a URL: scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${HIDE}@`],
];
/** Redact secrets + shorten the home path to "~". Takes any string, returns a string. */
export function redact(text) {
  let s = String(text ?? '');
  for (const [re, to] of RULES) s = s.replace(re, to);
  if (HOME_RE) s = s.replace(HOME_RE, '~');
  return s;
}
const clip = (l) => (l.length > MAX_LINE ? l.slice(0, MAX_LINE) + ' …' : l);

// ---- human-readable error codes ---------------------------------------------------------------------------------------------
// Order = priority (specific before general). UI: t('log.why.<code>') + t('log.fix.<code>').
const WHY = [
  ['opencode_login', /not logged in|run `?opencode auth|invalid api key|chưa đăng nhập|login required/i],
  ['api_key', /API 401|Khoá Anthropic không (?:hợp lệ|có quyền)|\b401\b\s*(?:\{|unauthori|authentication)|authentication_error|invalid[ _-]?(?:x-)?api[ _-]?key|incorrect api key|unauthori[sz]ed|permission_error/i],
  ['quota', /insufficient_quota|credit balance is too low|quota|billing|rate[_ ]limit|API 429|\b429\b\s*(?:\{|too many)|usage limit|hết hạn mức|limit reached|resets? at/i],
  ['overloaded', /overloaded_error|API 529|\b529\b\s*\{|overloaded|\b503\b service unavailable/i],
  ['disk', /ENOSPC|no space left|not enough space|disk (?:is )?full|ổ đĩa còn|hết dung lượng|There is not enough space/i],
  ['cuda', /CUDA|cudnn|cublas|libcudnn|nvcuda|CUBLAS_STATUS|out of memory.*GPU|GPU.*out of memory|ctranslate2.*cuda/i],
  ['ffmpeg', /(?:spawn|ENOENT).*ff(?:mpeg|probe)|ff(?:mpeg|probe)['"]? (?:is not recognized|not found)|không thấy ff(?:mpeg|probe)|ffmpeg: command not found|cần ffmpeg/i],
  ['python', /(?:spawn|ENOENT).*python|python(?:3)?['"]? (?:is not recognized|not found)|No module named|ModuleNotFoundError|môi trường Python|chưa cài đủ phần Edit/i],
  ['opencode_missing', /không thấy lệnh opencode|opencode['"]? (?:is not recognized|not found)|(?:spawn|ENOENT).*opencode/i],
  ['timeout', /timed? ?out|ETIMEDOUT|quá giờ|quá thời gian|hết giờ|timeout|render bị dừng|dừng sau \d+ phút|SIGTERM/i],
  ['interrupted', /server khởi động lại|bị ngắt giữa chừng|tiến trình .* đã tắt/i],
  ['network', /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|getaddrinfo|network error|fetch failed|socket hang up/i],
  ['no_scene', /chưa có scene\/index\.html|Không thấy .*index\.html/i],
  ['scene_invalid', /Thiếu <div id="root"|#root thiếu|snapshot chỉ ra|HyperFrames render (?:lỗi|failed)|SHADER_ERROR|lint/i],
  ['no_speech', /không nghe được lời nào|video không có tiếng/i],
  ['bad_video', /không đọc được video|video quá ngắn|hỏng \(dưới 1 giây\)|moov atom not found|Invalid data found/i],
  ['edl_invalid', /EDL không hợp lệ/i],
];
/** Finds a human-readable error code in the error message (first) then in the last log lines. Returns the code or null. */
export function explain(error, lines = []) {
  const hay = [String(error || ''), ...lines.slice(-60).reverse()];
  for (const h of hay) {
    if (!h) continue;
    for (const [code, re] of WHY) if (re.test(h)) return code;
  }
  return null;
}
export const WHY_CODES = WHY.map(([c]) => c);

// ---- read the log file tail -------------------------------------------------------------------------------------------
/** last n lines of a file (reads at most the last 2 MB, never loads a big file). */
export function tailFile(file, n = LOG_TAIL) {
  let fd;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { lines: [], total: 0, truncated: false };
    const len = Math.min(st.size, 2 * 1024 * 1024);
    const buf = Buffer.alloc(len);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, len, st.size - len);
    let all = buf.toString('utf8').split(/\r?\n/);
    if (st.size > len) all = all.slice(1); // the first line may be cut mid-way
    all = all.filter((l) => l.length);
    return { lines: all.slice(-n), total: all.length, truncated: all.length > n || st.size > len };
  } catch { return { lines: [], total: 0, truncated: false }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ } }
}

// ---- log server: ring buffer -------------------------------------------------------------------------------------
const ring = [];
let ringFile = null;
let installed = false;
/**
 * Captures console.log/info/warn/error into a ring buffer (keeps RING_MAX lines). If logs/server.log exists (or
 * WHYNOTFREE_LOG_FILE) it also appends there — never creates the file. Call once at server startup.
 */
export function installLogCapture(root) {
  if (installed) return;
  installed = true;
  const f = process.env.WHYNOTFREE_LOG_FILE || path.join(root, 'logs', 'server.log');
  try { if (fs.statSync(f).isFile()) ringFile = f; } catch { /* no file: RAM only */ }
  for (const level of ['log', 'info', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      orig(...args);
      try {
        const text = args.map((a) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
        const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        for (const l of text.split(/\r?\n/)) {
          if (!l) continue;
          const line = `[${stamp}]${level === 'error' ? ' ERROR' : level === 'warn' ? ' WARNING' : ''} ${clip(l)}`;
          ring.push(line);
          if (ringFile) try { fs.appendFileSync(ringFile, redact(line) + '\n'); } catch { ringFile = null; }
        }
        if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
      } catch { /* logging failed, ignore it */ }
    };
  }
}
/** Latest server log (redacted). Few ring lines (just restarted) → append the log file tail if present. */
export function serverLog(n = LOG_TAIL) {
  let lines = ring.slice(-n);
  let source = 'memory';
  if (lines.length < n && ringFile) {
    const ft = tailFile(ringFile, n);
    const have = new Set(lines);
    const older = ft.lines.filter((l) => !have.has(l));
    if (older.length) { lines = [...older.slice(-(n - lines.length)), ...lines]; source = 'memory+file'; }
  }
  return { kind: 'server', source, lines: lines.map((l) => clip(redact(l))), total: ring.length, truncated: ring.length > n, at: new Date().toISOString() };
}

// ---- one job's log ------------------------------------------------------------------------------------------------
const TPL_STEPS = ['generating', 'waiting_agent', 'previewing', 'rendering'];
/** Failing step of a template job: the last state before "error" in the log ("state → X"). */
function tplFailedStep(lines) {
  let last = null;
  for (const l of lines) {
    const m = /trạng thái → (\w+)/.exec(l);
    if (!m) continue;
    if (m[1] === 'error') return last;
    if (TPL_STEPS.includes(m[1])) last = m[1];
  }
  return null;
}
/**
 * Job log: {kind, id, status, step, error, why, lines[], total, truncated}. Everything redacted.
 * kind 'job' (template-built, step = status code: generating | previewing | rendering …) or 'edit' (step = edit step name).
 */
export function jobLog(kind, id, { jobsDir, editsDir, readJob, readEdit }) {
  if (!ID_RE.test(String(id))) return null;
  const base = kind === 'edit' ? editsDir : jobsDir;
  const dir = path.resolve(base, id);
  if (path.dirname(dir) !== path.resolve(base)) return null;
  const job = kind === 'edit' ? readEdit(id) : readJob(id);
  if (!job) return null;
  const t = tailFile(path.join(dir, 'log.txt'));
  const failed = job.status === 'error' || (kind === 'edit' && !!job.reviseError);
  const error = kind === 'edit' ? (job.status === 'error' ? job.error : job.reviseError) || null : job.status === 'error' ? job.error || null : null;
  let step = null;
  if (failed) step = kind === 'edit' ? job.step || null : tplFailedStep(t.lines);
  return {
    kind, id, status: job.status, failed, step, error: error ? clip(redact(error)) : null,
    why: failed ? explain(error, t.lines) : null,
    lines: t.lines.map((l) => clip(redact(l))), total: t.total, truncated: t.truncated,
    title: kind === 'edit' ? redact(job.sourceName || '') : redact(job.templateTitle || job.templateId || ''),
    at: new Date().toISOString(),
  };
}

/** .txt to download / copy (header: status, step, error; then the raw log). */
export function logText(v) {
  const head = v.kind === 'server'
    ? [`WhynotFree — server log (${v.at})`, `source: ${v.source}, ${v.lines.length} lines`]
    : [`WhynotFree — ${v.kind === 'edit' ? 'edit' : 'job'} log ${v.id}${v.title ? ` (${v.title})` : ''}`, `status: ${v.status}${v.step ? ` · failing step: ${v.step}` : ''}`,
      ...(v.error ? [`error: ${v.error}`] : []), ...(v.why ? [`error code: ${v.why}`] : []), `exported at: ${v.at}`];
  return `${head.join('\n')}\n${'-'.repeat(60)}\n${v.lines.join('\n')}\n`;
}

/** Route /api/logs/…; returns true when handled. ctx: {send, originOk(req), jobsDir, editsDir, readJob, readEdit}. */
export function handleLogRoute(req, res, p, url, ctx) {
  if (!p.startsWith('/api/logs')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { ctx.send(res, 405, { error: 'read-only' }); return true; }
  // Foreign Origin (another website calling fetch) → 403; no Origin (same page / local curl) is allowed.
  if (!ctx.originOk(req)) { ctx.send(res, 403, { error: 'invalid origin' }); return true; }
  let v = null;
  if (p === '/api/logs/server') v = serverLog();
  else {
    const m = /^\/api\/logs\/(job|edit)\/([^/]+)$/.exec(p);
    if (!m) { ctx.send(res, 404, { error: 'no such API endpoint' }); return true; }
    if (!ID_RE.test(m[2])) { ctx.send(res, 400, { error: 'invalid id' }); return true; }
    v = jobLog(m[1], m[2], ctx);
    if (!v) { ctx.send(res, 404, { error: 'job not found' }); return true; }
  }
  if (url.searchParams.get('download') === '1') {
    const name = v.kind === 'server' ? 'whynotfree-server-log.txt' : `whynotfree-${v.kind}-${v.id}-log.txt`;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : logText(v));
    return true;
  }
  ctx.send(res, 200, v);
  return true;
}

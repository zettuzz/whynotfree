// Nhật ký cho người dùng: xem vì sao 1 job hỏng mà không mở terminal.
//   GET /api/logs/job/:id   → job dựng từ mẫu (jobs/<id>/log.txt)
//   GET /api/logs/edit/:id  → job edit (edits/<id>/log.txt)
//   GET /api/logs/server    → log server gần nhất (ring buffer trong RAM + đuôi logs/server.log nếu file đó đã có)
//   thêm ?download=1 → text/plain kèm Content-Disposition (nút "Tải file .txt")
// Chỉ đọc. id kiểm chặt (^[\w-]{1,80}$, không có "." nên không ".."), Origin lạ → 403 như các route ghi.
// Mọi chữ trả ra đã qua redact(): khoá API (sk-…), KEY=/TOKEN=, header Authorization/Bearer, x-api-key, JWT,
// token GitHub/Slack/AWS, ?key=/&token= trong URL; đường dẫn thư mục nhà rút về "~".
// explain(): map lỗi hay gặp sang mã (UI tra i18n "log.why.<mã>"); không khớp mã nào → UI hiện nguyên văn (đã lọc).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LOG_TAIL = 300;          // số dòng cuối của log job trả ra
const RING_MAX = 1000;                // số dòng log server giữ trong RAM
const MAX_LINE = 2000;                // cắt dòng quá dài (traceback, JSON lỗi)
const ID_RE = /^[\w-]{1,80}$/;

// ---- lọc bí mật ------------------------------------------------------------------------------------------------
const HIDE = '[đã ẩn]';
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
  // KEY=..., TOKEN: ..., "api_key": "...", password=... (tên biến/thuộc tính chứa key/token/secret/password)
  [/((?:["']?)[A-Za-z0-9_.-]*(?:api[_-]?key|apikey|secret|token(?![sS])|passw(?:or)?d|auth[_-]?key|access[_-]?key|private[_-]?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(["']?)[^\s"',;&]{3,}\2/gi, `$1$2${HIDE}$2`],
  // header Authorization / Proxy-Authorization / x-api-key / Cookie
  [/((?:proxy-)?authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]+/gi, `$1${HIDE}`],
  [/((?:x-api-key|x-goog-api-key|api-key|cookie|set-cookie)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, `$1${HIDE}`],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${HIDE}`],
  // khoá dạng sk-… (Anthropic sk-ant-…, OpenAI sk-…/sk-proj-…), token GitHub/Slack/Google/AWS/HuggingFace, JWT
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{8,}/g, `sk-${HIDE}`],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, HIDE],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, HIDE],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, HIDE],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, HIDE],
  [/\bhf_[A-Za-z0-9]{20,}/g, HIDE],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, HIDE],
  // ?key=… &token=… trong URL
  [/([?&](?:key|api_key|apikey|token|access_token|auth|sig|signature)=)[^&\s"']+/gi, `$1${HIDE}`],
  // mật khẩu trong URL: scheme://user:pass@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, `$1${HIDE}@`],
];
/** Lọc bí mật + rút đường dẫn nhà về "~". Nhận chuỗi bất kỳ, trả chuỗi. */
export function redact(text) {
  let s = String(text ?? '');
  for (const [re, to] of RULES) s = s.replace(re, to);
  if (HOME_RE) s = s.replace(HOME_RE, '~');
  return s;
}
const clip = (l) => (l.length > MAX_LINE ? l.slice(0, MAX_LINE) + ' …' : l);

// ---- câu lỗi dễ hiểu ---------------------------------------------------------------------------------------------
// Thứ tự = độ ưu tiên (cụ thể trước chung). UI: t('log.why.<code>') + t('log.fix.<code>').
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
  ['scene_invalid', /Thiếu <div id="root"|#root thiếu|snapshot chỉ ra|HyperFrames render lỗi|SHADER_ERROR|lint/i],
  ['no_speech', /không nghe được lời nào|video không có tiếng/i],
  ['bad_video', /không đọc được video|video quá ngắn|hỏng \(dưới 1 giây\)|moov atom not found|Invalid data found/i],
  ['edl_invalid', /EDL không hợp lệ/i],
];
/** Tìm mã lỗi dễ hiểu trong câu lỗi (ưu tiên) rồi trong các dòng log cuối. Trả mã hoặc null. */
export function explain(error, lines = []) {
  const hay = [String(error || ''), ...lines.slice(-60).reverse()];
  for (const h of hay) {
    if (!h) continue;
    for (const [code, re] of WHY) if (re.test(h)) return code;
  }
  return null;
}
export const WHY_CODES = WHY.map(([c]) => c);

// ---- đọc đuôi file log -------------------------------------------------------------------------------------------
/** n dòng cuối của file (đọc tối đa 2 MB cuối, không nạp cả file lớn). */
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
    if (st.size > len) all = all.slice(1); // dòng đầu có thể bị cắt giữa chừng
    all = all.filter((l) => l.length);
    return { lines: all.slice(-n), total: all.length, truncated: all.length > n || st.size > len };
  } catch { return { lines: [], total: 0, truncated: false }; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* bỏ qua */ } }
}

// ---- log server: ring buffer -------------------------------------------------------------------------------------
const ring = [];
let ringFile = null;
let installed = false;
/**
 * Bắt console.log/info/warn/error vào ring buffer (giữ RING_MAX dòng). Có sẵn file logs/server.log (hoặc
 * LUMREELS_LOG_FILE) thì ghi thêm vào đó — không tự tạo file. Gọi 1 lần lúc server khởi động.
 */
export function installLogCapture(root) {
  if (installed) return;
  installed = true;
  const f = process.env.LUMREELS_LOG_FILE || path.join(root, 'logs', 'server.log');
  try { if (fs.statSync(f).isFile()) ringFile = f; } catch { /* không có file: chỉ RAM */ }
  for (const level of ['log', 'info', 'warn', 'error']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => {
      orig(...args);
      try {
        const text = args.map((a) => (a instanceof Error ? (a.stack || a.message) : typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
        const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        for (const l of text.split(/\r?\n/)) {
          if (!l) continue;
          const line = `[${stamp}]${level === 'error' ? ' LỖI' : level === 'warn' ? ' CẢNH BÁO' : ''} ${clip(l)}`;
          ring.push(line);
          if (ringFile) try { fs.appendFileSync(ringFile, redact(line) + '\n'); } catch { ringFile = null; }
        }
        if (ring.length > RING_MAX) ring.splice(0, ring.length - RING_MAX);
      } catch { /* log không được thì thôi */ }
    };
  }
}
/** Log server gần nhất (đã lọc). Ring ít dòng (vừa khởi động lại) → nối đuôi file log nếu có. */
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

// ---- nhật ký 1 job ------------------------------------------------------------------------------------------------
const TPL_STEPS = ['generating', 'waiting_agent', 'previewing', 'rendering'];
/** Bước hỏng của job dựng từ mẫu: trạng thái cuối cùng trước "error" trong log ("trạng thái → X"). */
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
 * Nhật ký job: {kind, id, status, step, error, why, lines[], total, truncated}. Mọi chữ đã lọc.
 * kind 'job' (dựng từ mẫu, step = mã trạng thái: generating | previewing | rendering …) hoặc 'edit' (step = tên bước edit).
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

/** Văn bản .txt để tải về / chép (đầu: trạng thái, bước, lỗi; rồi log thô). */
export function logText(v) {
  const head = v.kind === 'server'
    ? [`LumReels — nhật ký server (${v.at})`, `nguồn: ${v.source}, ${v.lines.length} dòng`]
    : [`LumReels — nhật ký ${v.kind === 'edit' ? 'edit' : 'job'} ${v.id}${v.title ? ` (${v.title})` : ''}`, `trạng thái: ${v.status}${v.step ? ` · bước hỏng: ${v.step}` : ''}`,
      ...(v.error ? [`lỗi: ${v.error}`] : []), ...(v.why ? [`mã lỗi: ${v.why}`] : []), `xuất lúc: ${v.at}`];
  return `${head.join('\n')}\n${'-'.repeat(60)}\n${v.lines.join('\n')}\n`;
}

/** Route /api/logs/…; trả true nếu đã xử lý. ctx: {send, originOk(req), jobsDir, editsDir, readJob, readEdit}. */
export function handleLogRoute(req, res, p, url, ctx) {
  if (!p.startsWith('/api/logs')) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { ctx.send(res, 405, { error: 'chỉ đọc' }); return true; }
  // Origin lạ (trang web khác gọi fetch) → 403; không có Origin (cùng trang / curl cục bộ) thì cho.
  if (!ctx.originOk(req)) { ctx.send(res, 403, { error: 'origin không hợp lệ' }); return true; }
  let v = null;
  if (p === '/api/logs/server') v = serverLog();
  else {
    const m = /^\/api\/logs\/(job|edit)\/([^/]+)$/.exec(p);
    if (!m) { ctx.send(res, 404, { error: 'không có API này' }); return true; }
    if (!ID_RE.test(m[2])) { ctx.send(res, 400, { error: 'id không hợp lệ' }); return true; }
    v = jobLog(m[1], m[2], ctx);
    if (!v) { ctx.send(res, 404, { error: 'không thấy job' }); return true; }
  }
  if (url.searchParams.get('download') === '1') {
    const name = v.kind === 'server' ? 'lumreels-server-log.txt' : `lumreels-${v.kind}-${v.id}-log.txt`;
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : logText(v));
    return true;
  }
  ctx.send(res, 200, v);
  return true;
}

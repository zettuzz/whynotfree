// Nhà cung cấp AI cho chế độ "api" (dựng cảnh, soát, viết lại kịch bản, lời đọc, viết guidance nháp).
// 3 loại:
//   anthropic             — mặc định, như trước: @anthropic-ai/sdk + ANTHROPIC_API_KEY (khoá trong app > env > .env, xem config.mjs).
//   anthropic-compatible  — @anthropic-ai/sdk với baseURL tuỳ chỉnh (SDK gửi khoá ở Authorization: Bearer).
//   openai-compatible     — POST <baseURL>/chat/completions bằng node:http(s) (không thêm thư viện, không stream,
//                            không dính headersTimeout 300 s của fetch). Đổi tin nhắn text+ảnh sang dạng OpenAI và
//                            trả lại đúng hình code đang đọc: { content:[{type:'text',text}], usage:{input_tokens,output_tokens}, stop_reason }.
// Cài đặt: màn "Kiểm tra máy" (~/.lumreels/credentials.json, xem user-key.mjs) thắng biến môi trường LLM_* (.env.example).
// An toàn:
//   - base URL chỉ http(s), http chỉ cho localhost/127.0.0.1/[::1]; không theo chuyển hướng 3xx (khoá không đi sang host khác);
//   - mỗi nhà cung cấp 1 khoá, gắn với origin lúc lưu (khoá trong app) hoặc origin của LLM_BASE_URL/preset (khoá .env):
//     base URL lệch origin đó thì KHÔNG gửi khoá;
//   - khoá không bao giờ vào log / response / câu lỗi; ANTHROPIC_CUSTOM_HEADERS / ANTHROPIC_AUTH_TOKEN không đi tới host tuỳ chỉnh.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { config, costOf } from './config.mjs';
import {
  readLlmSettings, saveLlmSettings, readProviderKey, providerKeyHints, saveProviderKey, removeProviderKey,
  providerKeyShapeOk, keyHint, markKeyRejected, cachedCheck, anthropicBaseURL, credCorruption,
} from './user-key.mjs';

// Khoá của LLM_API_KEY (env/.env): giữ trong bộ nhớ rồi xoá khỏi process.env để không lọt sang tiến trình con (Claude Code, python…).
const ENV_KEY = String(process.env.LLM_API_KEY || '').trim();
delete process.env.LLM_API_KEY;

export const KINDS = ['anthropic', 'anthropic-compatible', 'openai-compatible'];

// Preset điền sẵn (người dùng sửa được base URL, model, giá). URL lấy từ tài liệu chính thức (xem lúc 2026-12).
// maxTokens = trần token ra mặc định mỗi lượt (dựng cảnh xin 64000; nhiều máy chủ OpenAI-compatible từ chối số đó).
// Máy chủ vẫn báo vượt trần thì llm.mjs tự hạ và thử lại (xem openaiMessage), nên số này chỉ là điểm xuất phát an toàn.
export const PRESETS = {
  // FreeLLMAPI: router miễn phí chạy trên máy này (OpenAI-compatible), cần khoá riêng.
  // Mặc định http://127.0.0.1:31415/v1; model "auto" / "free-router" / tên model bất kỳ trong danh mục của nó.
  freellmapi: { label: 'FreeLLMAPI', kind: 'openai-compatible', baseURL: 'http://127.0.0.1:31415/v1', vision: true, maxTokens: 8192, modelHint: 'auto', defaultModel: 'auto', keyRequired: true, docs: 'https://freellmapi.co' },
  // https://openrouter.ai/docs/quickstart + /docs/api/reference/overview: baseURL https://openrouter.ai/api/v1, POST /api/v1/chat/completions
  openrouter: { label: 'OpenRouter', kind: 'openai-compatible', baseURL: 'https://openrouter.ai/api/v1', vision: true, maxTokens: 32000, docs: 'https://openrouter.ai/keys' },
  // https://api-docs.deepseek.com/: base_url https://api.deepseek.com (OpenAI). Model hiện tại: deepseek-v4-pro, deepseek-flash (không nhận ảnh).
  deepseek: { label: 'DeepSeek', kind: 'openai-compatible', baseURL: 'https://api.deepseek.com', vision: false, maxTokens: 8192, modelHint: 'deepseek-v4-pro', docs: 'https://platform.deepseek.com/api_keys' },
  // https://ai.google.dev/gemini-api/docs/openai (→ aistudio.google.com/docs/openai): base_url https://generativelanguage.googleapis.com/v1beta/openai/
  gemini: { label: 'Gemini', kind: 'openai-compatible', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', vision: true, maxTokens: 32000, modelHint: 'gemini-3.8-flash', docs: 'https://aistudio.google.com/apikey' },
  // https://docs.ollama.com/api/openai-compatibility: base_url http://localhost:11434/v1/ (máy local bỏ qua khoá)
  ollama: { label: 'Ollama', kind: 'openai-compatible', baseURL: 'http://localhost:11434/v1', vision: false, maxTokens: 16384, local: true, docs: 'https://docs.ollama.com/api/openai-compatibility' },
  // https://lmstudio.ai/docs/developer/openai-compat: base_url http://localhost:1234/v1
  lmstudio: { label: 'LM Studio', kind: 'openai-compatible', baseURL: 'http://localhost:1234/v1', vision: false, maxTokens: 16384, local: true, docs: 'https://lmstudio.ai/docs/developer/openai-compat' },
  custom: { label: 'Custom', kind: 'openai-compatible', baseURL: '', vision: true, maxTokens: 32000 },
};
export const PROVIDER_IDS = Object.keys(PRESETS);
/** Id nhà cung cấp hợp lệ (chỉ khoá RIÊNG của PRESETS: 'constructor', '__proto__'… không lọt). */
export const isProvider = (id) => typeof id === 'string' && Object.hasOwn(PRESETS, id);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MODEL_RE = /^[\w.:/@~+-]{1,200}$/;
const MAX_BODY = 32 * 1024 * 1024; // trần kích thước phản hồi (cả nhánh SDK stream)
const OTHER_TIMEOUT_MS = 20 * 60 * 1000; // nhà cung cấp khác: 20 phút (dựng cảnh không stream); Anthropic giữ mặc định SDK (600 s)
const fp = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 16);
const int0 = (n) => Math.max(0, Math.trunc(Number(n) || 0));

export class LLMError extends Error {
  constructor(message, { status = null, code = 'unknown', provider = null, detail = null } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.code = code;
    this.provider = provider;
    this.detail = detail; // câu máy chủ trả (đã lọc khoá)
  }
}

/** Kiểm + chuẩn hoá base URL. Trả { url, origin, local } hoặc ném LLMError code 'bad_url' (câu tiếng Việt). */
export function validateBaseURL(raw) {
  const s = String(raw || '').trim();
  let u;
  try { u = new URL(s); } catch { throw new LLMError('Base URL không hợp lệ: cần dạng https://ten-mien/duong-dan.', { code: 'bad_url' }); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LLMError('Base URL chỉ nhận http:// hoặc https://.', { code: 'bad_url' });
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol === 'http:' && !local) throw new LLMError('http:// chỉ dùng cho máy này (localhost / 127.0.0.1). Máy chủ ngoài phải dùng https://.', { code: 'bad_url' });
  if (u.username || u.password) throw new LLMError('Base URL không được chứa tên đăng nhập/mật khẩu. Dán khoá vào ô Khoá API.', { code: 'bad_url' });
  if (u.search || u.hash) throw new LLMError('Base URL không được có ?… hoặc #… (khoá dán vào ô Khoá API, không để trong URL).', { code: 'bad_url' });
  const url = (u.origin + u.pathname).replace(/\/+$/, '');
  return { url, origin: u.origin, local, host: u.host };
}
const originOf = (url) => { try { return validateBaseURL(url).origin; } catch { return null; } };
/** Địa chỉ IP mạng nội bộ / link-local (chỉ IP viết thẳng trong URL). */
export function isPrivateHost(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0;
  }
  return /^(fc|fd)[0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

// ---------- đọc cài đặt ----------
function envProviderId() {
  const e = String(process.env.LLM_PROVIDER || '').trim().toLowerCase();
  if (isProvider(e)) return e;
  if (e === 'openai-compatible' || e === 'anthropic-compatible') return 'custom';
  return null;
}
function normKind(k) { const s = String(k || '').trim().toLowerCase(); return s === 'openai-compatible' || s === 'anthropic-compatible' ? s : null; }
function numOrNull(v, max = 1e6) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n <= max ? n : null;
}
const given = (v) => v !== undefined && v !== null && String(v).trim() !== '';

/** Id nhà cung cấp đang dùng: cài trong app > LLM_PROVIDER > freellmapi. Id lạ trong file → freellmapi. */
export function activeProviderId() {
  const s = readLlmSettings();
  if (isProvider(s.active)) return s.active;
  return envProviderId() || 'freellmapi';
}

/** Nhãn hiện cho người dùng: Custom → host; preset bị đổi base URL sang host khác → host (không mạo danh tên preset). */
function labelFor(id, base) {
  const p = PRESETS[id];
  if (id === 'custom') return base?.host || 'Custom';
  const presetOrigin = originOf(p.baseURL);
  return base && presetOrigin && base.origin !== presetOrigin ? base.host : p.label;
}

/**
 * Cấu hình đầy đủ của 1 nhà cung cấp (có khoá: CHỈ dùng nội bộ, không trả ra ngoài).
 * { id, label, kind, baseURL, origin, local, models:{gen,review,rewrite}, price:{in,out}|null, vision, maxTokens, key, keySource, keyOtherHost }
 */
export function providerConfig(id = activeProviderId()) {
  if (!isProvider(id)) id = 'freellmapi';
  const p = PRESETS[id];
  if (p.kind === 'anthropic') {
    const base = anthropicBaseURL(); // ANTHROPIC_BASE_URL qua cùng luật; sai luật → null (không gửi khoá)
    return {
      id: 'anthropic', label: p.label, kind: 'anthropic', baseURL: base || '', origin: null, local: false, badBaseURL: !base,
      models: { gen: config.genModel(), review: config.reviewModel(), rewrite: process.env.REWRITE_MODEL || 'claude-haiku-5-5' },
      price: null, vision: true, maxTokens: null, key: process.env.ANTHROPIC_API_KEY || '', keySource: process.env.ANTHROPIC_API_KEY ? 'anthropic' : null, keyOtherHost: false,
    };
  }
  const all = readLlmSettings().providers;
  const s = Object.hasOwn(all, id) && all[id] && typeof all[id] === 'object' ? all[id] : {};
  const env = envProviderId() === id;
  const E = (k) => (env ? String(process.env[k] || '').trim() : '');
  const kind = id === 'custom' ? normKind(s.kind) || normKind(E('LLM_KIND')) || normKind(process.env.LLM_PROVIDER) || 'openai-compatible' : p.kind;
  const baseRaw = s.baseURL || E('LLM_BASE_URL') || p.baseURL;
  let base = null;
  try { base = baseRaw ? validateBaseURL(baseRaw) : null; } catch { base = null; }
  const m = s.models && typeof s.models === 'object' ? s.models : {};
  const gen = m.gen || E('LLM_GEN_MODEL') || p.defaultModel || '';
  const raw = { gen, review: m.review || E('LLM_REVIEW_MODEL') || '', rewrite: m.rewrite || E('LLM_REWRITE_MODEL') || '' };
  const models = { gen, review: raw.review || gen, rewrite: raw.rewrite || gen };
  const pIn = s.price ? numOrNull(s.price.in) : numOrNull(E('LLM_PRICE_IN'));
  const pOut = s.price ? numOrNull(s.price.out) : numOrNull(E('LLM_PRICE_OUT'));
  const price = pIn !== null && pOut !== null ? { in: pIn, out: pOut } : null;
  const vision = typeof s.vision === 'boolean' ? s.vision : E('LLM_VISION') ? !/^(0|false|no|off)$/i.test(E('LLM_VISION')) : p.vision !== false;
  const userMax = s.maxTokens ? int0(s.maxTokens) || null : int0(E('LLM_MAX_TOKENS')) || null;
  // khoá: trong app (chỉ khi origin lúc lưu = origin hiện tại) > LLM_API_KEY (chỉ cho nhà của LLM_PROVIDER, và chỉ khi
  // origin hiện tại = origin của LLM_BASE_URL hoặc base của preset). Lệch origin → không gửi, keyOtherHost = true.
  let key = ''; let keySource = null; let keyOtherHost = false;
  const saved = readProviderKey(id);
  if (saved && base && saved.origin === base.origin) { key = saved.key; keySource = 'app'; }
  else {
    if (saved) keyOtherHost = true;
    if (env && ENV_KEY) {
      const envOrigin = originOf(E('LLM_BASE_URL') || p.baseURL);
      if (base && envOrigin && envOrigin === base.origin) { key = ENV_KEY; keySource = 'env'; keyOtherHost = false; } else keyOtherHost = true;
    }
  }
  return { id, label: labelFor(id, base), kind, baseURL: base?.url || '', origin: base?.origin || null, host: base?.host || null, local: !!base?.local,
    models, rawModels: raw, price, vision, maxTokens: userMax || p.maxTokens || null, userMaxTokens: userMax, key, keySource, keyOtherHost,
    badBaseURL: !!baseRaw && !base };
}

/** Thiếu gì để gọi được: [] = sẵn sàng. Mã: base_url | model | key. */
export function missingFor(cfg) {
  if (cfg.kind === 'anthropic') return [...(cfg.baseURL ? [] : ['base_url']), ...(cfg.key ? [] : ['key'])];
  const miss = [];
  if (!cfg.baseURL) miss.push('base_url');
  if (!cfg.models.gen) miss.push('model');
  // máy local thường không cần khoá (Ollama, LM Studio), trừ khi preset ghi keyRequired (FreeLLMAPI)
  if (!cfg.key && (!cfg.local || PRESETS[cfg.id]?.keyRequired)) miss.push('key');
  return miss;
}
/** Chế độ api dùng được không (thay cho config.hasApiKey ở chỗ chọn engine). */
export function llmReady() { return missingFor(providerConfig()).length === 0; }

// ---------- kết quả thử / khoá bị từ chối (bộ nhớ) ----------
const lastTest = new Map(); // id → { ok, code, status, at, fp }
function noteResult(cfg, r) { lastTest.set(cfg.id, { ok: r.ok, code: r.code, status: r.status ?? null, at: new Date().toISOString(), fp: fp(`${cfg.baseURL}|${cfg.key}`) }); }
function lastFor(cfg) { const t = lastTest.get(cfg.id); return t && t.fp === fp(`${cfg.baseURL}|${cfg.key}`) ? t : null; }
/** Khoá đang dùng đã biết là bị từ chối (401/403) chưa — để chế độ Tự động đi thẳng Claude Code. */
export function llmKnownRejected() {
  const cfg = providerConfig();
  if (cfg.kind === 'anthropic') return cachedCheck(cfg.key)?.valid === false;
  const t = lastFor(cfg);
  return !!t && (t.code === 'invalid' || t.code === 'forbidden');
}
// trần token ra / tên tham số đã học được từ lỗi máy chủ (theo nhà + base + model), dùng lại cho lượt sau
const learned = new Map();

// ---------- câu lỗi (không bao giờ chứa khoá) ----------
function scrub(text, key) {
  let s = String(text ?? '');
  if (key) s = s.split(key).join('***');
  s = s.replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{6,}/g, '$1-***').replace(/\bAIza[0-9A-Za-z_-]{10,}/g, 'AIza***')
    .replace(/(bearer\s+)[^\s"']+/gi, '$1***').replace(/((?:api[_-]?key|token|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***');
  return s.replace(/\s+/g, ' ').trim().slice(0, 240);
}
/** Câu máy chủ báo: CHỈ lấy khi body là JSON có trường error (không đưa HTML/chữ lạ ra UI). */
function errDetail(j, key) {
  if (!j || typeof j !== 'object' || !j.error) return '';
  const e = j.error;
  return scrub(typeof e === 'string' ? e : e.message || e.type || '', key);
}
const MAXTOK_RE = /max_(?:completion_|output_)?tokens|maximum (?:output |completion )?tokens|output tokens|context (?:length|window)|too many tokens/i;
function classify(status, detail) {
  if (status >= 300 && status < 400) return 'redirect';
  if (status === 401) return 'invalid';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  if (status === 404 || status === 400 || status === 422 || status === 413) {
    if (MAXTOK_RE.test(detail || '')) return 'max_tokens'; // tách khỏi lỗi model ("This model's maximum context length…")
    return /model/i.test(detail || '') ? 'model' : status === 404 ? 'not_found' : 'bad_request';
  }
  return 'unknown';
}
/** Số giới hạn trong câu lỗi max_tokens (vd "must be <= 8192", "[1, 8192]"): số lớn nhất nhỏ hơn số đang xin, ≥ 256. */
function limitFrom(detail, current) {
  const nums = (String(detail).match(/\d{3,7}/g) || []).map(Number).filter((n) => n >= 256 && n < current);
  return nums.length ? Math.max(...nums) : null;
}
/** Câu tiếng Việt dễ hiểu cho 1 mã lỗi. */
export function friendly(code, { label = 'Nhà cung cấp AI', status, model, host, detail, timeoutS } = {}) {
  const d = detail ? ` Máy chủ báo: "${detail}".` : '';
  switch (code) {
    case 'invalid': return `${label}: khoá không hợp lệ hoặc đã bị thu hồi (lỗi 401). Mở "Kiểm tra máy" để dán khoá đúng.`;
    case 'forbidden': return `${label}: khoá không có quyền dùng model này (lỗi 403).${d}`;
    case 'not_found': return `${label}: không thấy đường dẫn API (lỗi 404). Kiểm tra Base URL (thường kết thúc bằng /v1).${d}`;
    case 'model': return `${label}: model "${model || '?'}" không có hoặc sai tên (lỗi ${status ?? '?'}). Kiểm tra lại tên model.${d}`;
    case 'max_tokens': return `${label}: model "${model || '?'}" không nhận số token ra đang xin (lỗi ${status ?? '?'}). Đặt "Giới hạn token ra mỗi lượt" nhỏ hơn.${d}`;
    case 'bad_request': return `${label}: máy chủ từ chối yêu cầu (lỗi ${status ?? '?'}).${d}`;
    case 'rate_limited': return `${label}: đang bị giới hạn lượt gọi hoặc hết hạn mức (lỗi 429). Thử lại sau.${d}`;
    case 'server': return `${label}: máy chủ đang lỗi (lỗi ${status ?? '?'}). Thử lại sau.`;
    case 'redirect': return `${label}: máy chủ chuyển hướng sang địa chỉ khác (lỗi ${status ?? '3xx'}). LumReels không theo chuyển hướng để khoá không bị gửi đi nơi khác: điền đúng Base URL cuối cùng.`;
    case 'timeout': return `${label}: quá ${timeoutS ?? '?'} giây không trả lời. Máy chủ chậm hoặc model quá nặng.`;
    case 'network': return `${label}: không kết nối được ${host || 'máy chủ'}. Kiểm tra mạng, Base URL, hoặc phần mềm local (Ollama/LM Studio) đã bật chưa.`;
    case 'bad_response': return `${label}: trả về dữ liệu không đúng dạng API (Base URL có trỏ đúng API không?).${d}`;
    case 'missing_key': return `${label}: chưa có khoá API. Dán khoá trong "Kiểm tra máy".`;
    case 'missing_model': return `${label}: chưa điền tên model dựng cảnh.`;
    case 'bad_url': return `${label}: Base URL không hợp lệ.`;
    case 'private_host': return `${label}: không thử kết nối https tới địa chỉ mạng nội bộ (10.x, 172.16–31.x, 192.168.x, 169.254.x).`;
    case 'refusal': return `${label}: model từ chối trả lời.`;
    default: return `${label}: lỗi không rõ${status ? ` (mã ${status})` : ''}.${d}`;
  }
}
/** Lỗi gọi model có phải khoá bị từ chối (401/403) không. */
export function isAuthError(e) {
  return (e instanceof Anthropic.APIError || e instanceof LLMError) && (e.status === 401 || e.status === 403);
}
/**
 * Lỗi tạm thời của nhà cung cấp: máy chủ 5xx, quá tải/giới hạn lượt, mạng, timeout, trả sai dạng.
 * Engine auto dùng cờ này để chuyển sang OpenCode khi provider đang sập (không chỉ khi khoá sai).
 */
export function isTransientError(e) {
  const code = e instanceof LLMError ? e.code : null;
  if (['server', 'rate_limited', 'network', 'timeout', 'bad_response', 'redirect'].includes(code)) return true;
  const status = Number(e?.status);
  return Number.isFinite(status) && (status === 429 || status >= 500);
}
/** Câu lỗi ngắn để ghi job/log (khoá đã được lọc). */
export function errText(e) {
  if (e instanceof LLMError) return e.message;
  if (e instanceof Anthropic.APIError) return `API ${e.status ?? ''} ${e.name}: ${scrub(e.message, process.env.ANTHROPIC_API_KEY).slice(0, 300)}`;
  return String(e?.message || e);
}

// ---------- HTTP (OpenAI-compatible) ----------
function postJSON(url, body, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = Buffer.from(JSON.stringify(body));
    const lib = u.protocol === 'https:' ? https : http;
    // node:http(s) không tự theo chuyển hướng: 3xx trả nguyên trạng → classify 'redirect'
    const req = lib.request(u, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'content-length': data.length, ...headers } }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BODY) { req.destroy(Object.assign(new Error('response too large'), { llmCode: 'bad_response' })); return; } chunks.push(c); });
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }); });
      res.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error('timeout'), { llmCode: 'timeout' })), timeoutMs);
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end(data);
  });
}

/** fetch cho SDK: không theo chuyển hướng (3xx → lỗi 400 có dấu riêng, không thử lại) + trần kích thước phản hồi (cả stream). */
const REDIRECT_MARK = 'LUMREELS_REDIRECT_BLOCKED';
async function guardedFetch(url, init) {
  const r = await fetch(url, { ...init, redirect: 'manual' });
  if (r.status >= 300 && r.status < 400) {
    try { await r.body?.cancel(); } catch { /* bỏ qua */ }
    return new Response(JSON.stringify({ type: 'error', error: { type: 'redirect_blocked', message: `${REDIRECT_MARK} ${r.status}` } }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (!r.body || [101, 204, 205, 304].includes(r.status)) return r;
  let size = 0;
  const cap = new TransformStream({ transform(chunk, ctl) { size += chunk.byteLength; if (size > MAX_BODY) ctl.error(new Error('response too large')); else ctl.enqueue(chunk); } });
  return new Response(r.body.pipeThrough(cap), { status: r.status, statusText: r.statusText, headers: r.headers });
}
/** Tạo client SDK khi đã tạm giấu biến môi trường SDK tự đọc (ANTHROPIC_CUSTOM_HEADERS, ANTHROPIC_AUTH_TOKEN…) để chúng không đi tới host tuỳ chỉnh. */
function withEnvHidden(names, fn) {
  const saved = {};
  for (const n of names) if (n in process.env) { saved[n] = process.env[n]; delete process.env[n]; }
  try { return fn(); } finally { Object.assign(process.env, saved); }
}

/** Tin nhắn kiểu Anthropic (chuỗi hoặc mảng khối text/image) → content kiểu OpenAI. */
export function toOpenAIContent(content, vision = true) {
  if (typeof content === 'string') return content;
  const parts = []; let dropped = 0;
  for (const b of content || []) {
    if (b?.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b?.type === 'image' && b.source?.type === 'base64') {
      if (vision) parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } });
      else dropped++;
    }
  }
  if (dropped) parts.unshift({ type: 'text', text: `(Có ${dropped} ảnh tham khảo nhưng model này không nhận ảnh: bỏ qua phần nói về ảnh, làm theo chữ.)` });
  // chỉ có chữ → 1 chuỗi (nhiều máy chủ OpenAI-compatible không nhận mảng)
  return parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n\n') : parts;
}
function textOfOpenAI(msg) {
  const c = msg?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  return '';
}
const STOP = { stop: 'end_turn', length: 'max_tokens', content_filter: 'refusal', tool_calls: 'tool_use', function_call: 'tool_use' };
const normUsage = (u = {}) => ({ ...u, input_tokens: int0(u.input_tokens), output_tokens: int0(u.output_tokens), cache_read_input_tokens: int0(u.cache_read_input_tokens), cache_creation_input_tokens: int0(u.cache_creation_input_tokens) });

// ---------- client ----------
/**
 * Tạo client theo nhà cung cấp đang dùng (hoặc cfg truyền vào).
 * .message({ model, maxTokens, content, stream }) → { content:[{type:'text',text}], usage, stop_reason, stop_details, model }
 * .cost(model, usage) → USD hoặc null (không rõ giá: KHÔNG đoán bằng giá Opus khi không phải Anthropic chính thức).
 * Lỗi: anthropic → Anthropic.APIError như cũ; nhà khác → LLMError (status, code, câu đã lọc khoá).
 * timeoutMs: bỏ trống → Anthropic dùng mặc định SDK (600 s, như cũ), nhà khác 20 phút.
 */
export function createLLM({ timeoutMs, maxRetries = 2, cfg = providerConfig(), track = true } = {}) {
  const official = cfg.kind === 'anthropic';
  const tmo = timeoutMs ?? (official ? undefined : OTHER_TIMEOUT_MS);
  const label = cfg.label;
  const ctx = { label, host: cfg.host || null, timeoutS: tmo ? Math.round(tmo / 1000) : 600 };
  const fail = (code, extra = {}) => new LLMError(friendly(code, { ...ctx, ...extra }), { code, status: extra.status ?? null, provider: cfg.id, detail: extra.detail || null });
  const onAuth = (status) => {
    if (!track) return;
    if (official) markKeyRejected(cfg.key, status);
    else noteResult(cfg, { ok: false, code: status === 403 ? 'forbidden' : 'invalid', status });
  };

  let sdk = null;
  if (official) {
    if (cfg.baseURL) sdk = new Anthropic({ apiKey: cfg.key, baseURL: cfg.baseURL, maxRetries, fetch: guardedFetch, ...(tmo ? { timeout: tmo } : {}) });
  } else if (cfg.kind === 'anthropic-compatible') {
    // SDK gửi khoá ở Authorization: Bearer (bản 1.x), không thêm x-api-key thừa. Biến môi trường ANTHROPIC_* bị giấu lúc tạo client.
    sdk = withEnvHidden(['ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'], () =>
      new Anthropic({ apiKey: cfg.key || 'not-needed', baseURL: cfg.baseURL, maxRetries, timeout: tmo, fetch: guardedFetch }));
  }
  const learnKey = (model) => `${cfg.id}|${cfg.baseURL}|${model}`;

  async function anthropicMessage({ model, maxTokens, content, stream }) {
    if (!sdk) throw fail('bad_url', { detail: 'ANTHROPIC_BASE_URL' });
    let mt = Math.min(maxTokens, cfg.maxTokens || Infinity, learned.get(learnKey(model))?.max || Infinity);
    for (let fix = 0; ; fix++) {
      const req = { model, max_tokens: mt, messages: [{ role: 'user', content }] };
      try {
        const msg = stream ? await sdk.messages.stream(req).finalMessage() : await sdk.messages.create(req);
        return { ...msg, usage: normUsage(msg.usage) };
      } catch (e) {
        if (isAuthError(e)) onAuth(e.status);
        if (!(e instanceof Anthropic.APIError)) throw e;
        const detail = scrub(e.error?.error?.message || e.error?.message || e.message, cfg.key);
        if (detail.includes(REDIRECT_MARK)) throw fail('redirect', { status: Number(detail.split(' ').pop()) || null });
        // nhà tương thích: vượt trần token ra → hạ rồi thử lại (tối đa 3 lần)
        if (!official && [400, 413, 422].includes(e.status) && MAXTOK_RE.test(detail) && fix < 3 && mt > 1024) {
          mt = limitFrom(detail, mt) || Math.max(1024, Math.floor(mt / 2));
          learned.set(learnKey(model), { max: mt });
          continue;
        }
        if (official) throw e;
        if (e instanceof Anthropic.APIConnectionTimeoutError) throw fail('timeout');
        if (e instanceof Anthropic.APIConnectionError) throw fail('network');
        throw fail(classify(e.status, detail), { status: e.status, model, detail });
      }
    }
  }

  // gửi 1 body, thử lại khi mạng rớt / 429 / 5xx / 200 kèm {error:{code:429|5xx}}
  async function send(body) {
    const headers = cfg.key ? { authorization: `Bearer ${cfg.key}` } : {};
    for (let attempt = 0; ; attempt++) {
      let err = null; let res = null; let j = null;
      try { res = await postJSON(`${cfg.baseURL}/chat/completions`, body, headers, tmo); } catch (e) { err = e; }
      if (res) { try { j = JSON.parse(res.text); } catch { j = null; } }
      const bodyCode = res?.status === 200 && j?.error && !j.choices ? Number(j.error.code) || 0 : 0;
      const retryable = err ? err.llmCode !== 'timeout' && err.llmCode !== 'bad_response'
        : res.status === 429 || res.status >= 500 || bodyCode === 429 || bodyCode >= 500;
      if (retryable && attempt < maxRetries) { await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt)); continue; }
      if (err) throw fail(err.llmCode || 'network');
      return { res, j };
    }
  }

  async function openaiMessage({ model, maxTokens, content }) {
    const lk = learnKey(model);
    const L = learned.get(lk) || {};
    let param = L.param || 'max_tokens';
    let mt = Math.min(maxTokens, cfg.maxTokens || Infinity, L.max || Infinity);
    const messages = [{ role: 'user', content: toOpenAIContent(content, cfg.vision) }];
    let res; let j;
    for (let fix = 0; ; fix++) {
      ({ res, j } = await send({ model, [param]: mt, messages }));
      if (res.status >= 200 && res.status < 300) break;
      const detail = errDetail(j, cfg.key);
      if ([400, 413, 422].includes(res.status) && fix < 4) {
        // máy chủ đòi max_completion_tokens (model OpenAI mới) → đổi tên tham số
        if (param === 'max_tokens' && /max_completion_tokens/i.test(detail)) { param = 'max_completion_tokens'; learned.set(lk, { max: mt, param }); continue; }
        // vượt trần token ra → hạ (theo số trong câu lỗi, không có thì chia đôi) rồi thử lại
        if (MAXTOK_RE.test(detail) && mt > 1024) { mt = limitFrom(detail, mt) || Math.max(1024, Math.floor(mt / 2)); learned.set(lk, { max: mt, param }); continue; }
      }
      break;
    }
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 401 || res.status === 403) onAuth(res.status);
      const detail = errDetail(j, cfg.key);
      throw fail(classify(res.status, detail), { status: res.status, model, detail });
    }
    // một số máy chủ trả 200 kèm { error }
    if (j?.error && !j?.choices) {
      const detail = errDetail(j, cfg.key);
      const st = Number(j.error.code) || null;
      throw fail(st ? classify(st, detail) : MAXTOK_RE.test(detail) ? 'max_tokens' : /model/i.test(detail) ? 'model' : 'bad_response', { status: st, model, detail });
    }
    const choice = j?.choices?.[0];
    if (!choice) throw fail('bad_response');
    const text = textOfOpenAI(choice.message);
    const refused = !!choice.message?.refusal;
    const u = j.usage || {};
    return {
      model: typeof j.model === 'string' ? j.model : model,
      content: [{ type: 'text', text }],
      usage: normUsage({ input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens }),
      stop_reason: refused ? 'refusal' : STOP[choice.finish_reason] || choice.finish_reason || 'end_turn',
      stop_details: refused ? { category: scrub(choice.message.refusal, cfg.key).slice(0, 80) } : null,
    };
  }

  return {
    id: cfg.id, kind: cfg.kind, label, models: cfg.models, official,
    async message(opts) {
      const r = cfg.kind === 'openai-compatible' ? await openaiMessage(opts) : await anthropicMessage(opts);
      if (track && !official) noteResult(cfg, { ok: true, code: 'ok' });
      return r;
    },
    cost(model, usage) {
      const u = normUsage(usage);
      if (official) return costOf(model, u);
      if (!cfg.price) return null;
      return ((u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens) * cfg.price.in + u.output_tokens * cfg.price.out) / 1e6;
    },
  };
}
/** Text của 1 message (dạng Anthropic). */
export const textOf = (msg) => (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

// ---------- cài đặt từ màn "Kiểm tra máy" ----------
function cleanModel(v, field) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!MODEL_RE.test(s)) throw new LLMError(`Tên model (${field}) chỉ gồm chữ, số và . : / @ ~ + - _ (tối đa 200 ký tự).`, { code: 'bad_model' });
  return s;
}
/**
 * Lưu cài đặt 1 nhà cung cấp (+ khoá nếu có) và (mặc định) chọn dùng nó.
 * input: { provider, kind?, baseURL?, models?:{gen,review,rewrite}, price?:{in,out}, vision?, maxTokens?, key?, activate? }
 * Đổi base URL sang origin khác mà không dán khoá mới → xoá khoá cũ của nhà đó (không gửi khoá sang host lạ).
 * Trả { provider, keyCleared, keySaved, restricted }.
 */
export function saveProvider(input = {}) {
  const id = String(input.provider || '').trim();
  if (!isProvider(id)) throw new LLMError('Nhà cung cấp không hợp lệ.', { code: 'bad_provider' });
  const all = readLlmSettings();
  if (id === 'anthropic') {
    const r = saveLlmSettings({ ...all, active: 'anthropic' });
    return { provider: id, keyCleared: false, keySaved: false, restricted: r.restricted };
  }
  const p = PRESETS[id];
  const kind = id === 'custom' ? normKind(input.kind) || 'openai-compatible' : p.kind;
  const baseRaw = String(input.baseURL ?? '').trim() || p.baseURL;
  if (!baseRaw) throw new LLMError('Điền Base URL của API.', { code: 'bad_url' });
  const base = validateBaseURL(baseRaw);
  const models = { gen: cleanModel(input.models?.gen, 'dựng cảnh'), review: cleanModel(input.models?.review, 'soát'), rewrite: cleanModel(input.models?.rewrite, 'viết lại') };
  const hasIn = given(input.price?.in); const hasOut = given(input.price?.out);
  if (hasIn !== hasOut) throw new LLMError('Nhập đủ cả giá vào và giá ra (hoặc để trống cả hai).', { code: 'bad_price' });
  const pin = numOrNull(input.price?.in, 10000); const pout = numOrNull(input.price?.out, 10000);
  if ((hasIn && pin === null) || (hasOut && pout === null)) throw new LLMError('Giá phải là số ≥ 0 (USD / 1 triệu token).', { code: 'bad_price' });
  let maxTokens = null;
  if (given(input.maxTokens)) {
    maxTokens = Math.trunc(Number(input.maxTokens));
    if (!Number.isFinite(maxTokens) || maxTokens < 256 || maxTokens > 1_000_000) throw new LLMError('Giới hạn token ra phải từ 256 đến 1.000.000.', { code: 'bad_max' });
  }
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if (key && !providerKeyShapeOk(key)) throw new LLMError('Khoá không đúng dạng (8–500 ký tự, không có dấu cách).', { code: 'shape' });

  const providers = { ...all.providers, [id]: {
    kind, baseURL: base.url, models,
    price: hasIn ? { in: pin, out: pout } : null,
    vision: typeof input.vision === 'boolean' ? input.vision : p.vision !== false, maxTokens,
  } };
  let restricted = saveLlmSettings({ active: input.activate === false ? all.active : id, providers }).restricted;
  let keyCleared = false; let keySaved = false;
  const old = readProviderKey(id);
  if (key) { restricted = saveProviderKey(id, key, base.origin).restricted; keySaved = true; }
  else if (old && old.origin !== base.origin) { removeProviderKey(id); keyCleared = true; }
  return { provider: id, keyCleared, keySaved, restricted };
}
export { removeProviderKey };

/** Cài đặt cho giao diện: KHÔNG có khoá, chỉ hasKey + 4 ký tự cuối. */
export function publicLlm() {
  const active = activeProviderId();
  const hints = providerKeyHints();
  const providers = PROVIDER_IDS.map((id) => {
    const p = PRESETS[id];
    const c = providerConfig(id);
    const t = lastFor(c);
    return {
      id, label: c.label, kind: c.kind, presetBaseURL: p.baseURL, baseURL: c.baseURL, local: c.local, docs: p.docs || null, modelHint: p.modelHint || '',
      models: c.rawModels || c.models, price: c.price, vision: c.vision, maxTokens: c.userMaxTokens ?? null, defaultMaxTokens: p.maxTokens || null,
      hasKey: !!c.key, keySource: c.keySource, hint: c.key ? keyHint(c.key) : null,
      keyOtherHost: !!c.keyOtherHost, // khoá (app hoặc .env) thuộc host khác → không dùng
      appKey: !!hints[id] && c.keySource === 'app',
      missing: missingFor(c), badBaseURL: !!c.badBaseURL,
      lastTest: t ? { ok: t.ok, code: t.code, status: t.status, at: t.at } : null,
    };
  });
  const cur = providers.find((x) => x.id === active);
  return { active, kind: cur.kind, label: cur.label, ready: cur.missing.length === 0, providers, envProvider: envProviderId(), credCorrupt: credCorruption() };
}

/**
 * "Thử kết nối": mỗi model khác nhau (dựng cảnh / soát / viết lại) 1 yêu cầu rất ngắn (max_tokens 16).
 * override = giá trị đang gõ trên form (chưa lưu): { provider, kind?, baseURL?, model?, models?:{review,rewrite}, key? }.
 * Không có key mới → chỉ dùng khoá đã lưu nếu cùng origin. https tới IP mạng nội bộ bị chặn.
 * Trả { ok, code, status, ms, model, models, detail, message } — không ném lỗi, không chứa khoá.
 */
export async function testConnection(override = {}, { timeoutMs = 25_000 } = {}) {
  const id = isProvider(override.provider) ? override.provider : activeProviderId();
  const saved = providerConfig(id);
  const cfg = { ...saved };
  const out = (code, extra = {}) => ({ ok: code === 'ok', code, status: extra.status ?? null, ms: extra.ms ?? null, model: extra.model || null, models: extra.models || null,
    detail: extra.detail || null, message: code === 'ok' ? null : extra.message || friendly(code, { label: cfg.label, host: cfg.host, ...extra }) });
  if (cfg.kind !== 'anthropic') {
    if (id === 'custom' && normKind(override.kind)) cfg.kind = normKind(override.kind);
    if (given(override.baseURL)) {
      let b;
      try { b = validateBaseURL(override.baseURL); } catch (e) { return out('bad_url', { message: e.message }); }
      if (b.origin !== cfg.origin) { cfg.key = ''; cfg.keySource = null; } // khoá đã lưu KHÔNG đi sang host khác
      Object.assign(cfg, { baseURL: b.url, origin: b.origin, host: b.host, local: b.local, label: labelFor(id, b) });
    }
    if (!cfg.baseURL) return out('bad_url', { message: cfg.badBaseURL ? 'Base URL đang lưu không hợp lệ.' : 'Chưa có Base URL.' });
  } else if (!cfg.baseURL) return out('bad_url', { message: 'ANTHROPIC_BASE_URL không hợp lệ (cần https://, hoặc http:// cho localhost).' });
  try { const u = new URL(cfg.baseURL); if (u.protocol === 'https:' && isPrivateHost(u.hostname)) return out('private_host'); } catch { return out('bad_url'); }
  if (given(override.key)) {
    if (!providerKeyShapeOk(String(override.key).trim())) return out('shape', { message: 'Khoá không đúng dạng (8–500 ký tự, không có dấu cách).' });
    cfg.key = String(override.key).trim();
  }
  const gen = String(override.model || '').trim() || cfg.models.gen;
  if (!gen) return out('missing_model');
  const pick = (k) => (override.models && given(override.models[k]) ? String(override.models[k]).trim() : override.models && k in override.models ? gen : cfg.models[k] === cfg.models.gen ? gen : cfg.models[k]);
  const models = [...new Set([gen, pick('review'), pick('rewrite')].filter(Boolean))];
  for (const m of models) if (!MODEL_RE.test(m)) return out('model', { model: m, message: `Tên model "${m.slice(0, 60)}" có ký tự lạ.` });
  if (!cfg.key && !cfg.local) return out('missing_key');
  const llm = createLLM({ cfg, timeoutMs, maxRetries: 0, track: false });
  // chỉ ghi "lần thử gần nhất" (trạng thái mục Kiểm tra máy) khi thử đúng cấu hình đã lưu
  const savedModels = [...new Set([saved.models.gen, saved.models.review, saved.models.rewrite].filter(Boolean))];
  const same = cfg.kind === saved.kind && cfg.baseURL === saved.baseURL && cfg.key === saved.key && models.join('|') === savedModels.join('|');
  const note = (r) => {
    if (!same) return;
    if (cfg.kind !== 'anthropic') noteResult(cfg, r);
    else if (r.code === 'invalid' || r.code === 'forbidden') markKeyRejected(cfg.key, r.status);
  };
  const t0 = Date.now();
  for (const model of models) {
    try {
      await llm.message({ model, maxTokens: 16, content: [{ type: 'text', text: 'Reply with just: OK' }] });
    } catch (e) {
      let r;
      if (e instanceof LLMError) r = out(e.code, { status: e.status, model, ms: Date.now() - t0, message: e.message, detail: e.detail });
      else if (e instanceof Anthropic.APIConnectionTimeoutError) r = out('timeout', { model, timeoutS: Math.round(timeoutMs / 1000) });
      else if (e instanceof Anthropic.APIConnectionError) r = out('network', { model });
      else if (e instanceof Anthropic.APIError) {
        const detail = scrub(e.error?.error?.message || '', cfg.key);
        r = detail.includes(REDIRECT_MARK) ? out('redirect', { model }) : out(classify(e.status, detail), { status: e.status, model, detail });
      } else r = out('unknown');
      note(r);
      return r;
    }
  }
  const r = out('ok', { ms: Date.now() - t0, model: models.join(', '), models });
  note(r);
  return r;
}

// AI providers for "api" mode (scene build, review, script rewrite, narration, draft guidance writing).
// 3 kinds:
//   anthropic             — default, as before: @anthropic-ai/sdk + ANTHROPIC_API_KEY (app key > env > .env, see config.mjs).
//   anthropic-compatible  — @anthropic-ai/sdk with a custom baseURL (the SDK sends the key as Authorization: Bearer).
//   openai-compatible     — POST <baseURL>/chat/completions via node:http(s) (no extra library, no stream,
//                            no fetch's 300 s headersTimeout). Converts text+image messages to the OpenAI form and
//                            returns the exact shape the calling code reads: { content:[{type:'text',text}], usage:{input_tokens,output_tokens}, stop_reason }.
// Settings: the "Machine check" screen (~/.whynotfree/credentials.json, see user-key.mjs) beats the LLM_* environment variables (.env.example).
// Safety:
//   - base URL only http(s), http only for localhost/127.0.0.1/[::1]; 3xx redirects are never followed (the key never goes to another host);
//   - one key per provider, bound to the origin when saved (app key) or the origin of LLM_BASE_URL/preset (.env key):
//     if the base URL differs from that origin the key is NOT sent;
//   - the key never appears in a log / response / error message; ANTHROPIC_CUSTOM_HEADERS / ANTHROPIC_AUTH_TOKEN never go to a custom host.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { config, costOf, applyKeyPriority } from './config.mjs';
import {
  readLlmSettings, saveLlmSettings, readProviderKey, providerKeyHints, saveProviderKey, removeProviderKey,
  providerKeyShapeOk, keyHint, markKeyRejected, cachedCheck, anthropicBaseURL, credCorruption, saveUserKey, removeUserKey,
} from './user-key.mjs';

// LLM_API_KEY (env/.env) key: kept in memory then removed from process.env so it does not leak into child processes (Claude Code, python…).
const ENV_KEY = String(process.env.LLM_API_KEY || '').trim();
delete process.env.LLM_API_KEY;

export const KINDS = ['anthropic', 'anthropic-compatible', 'openai-compatible'];

// Pre-filled presets (the user can edit the base URL, model, price). URLs from the official docs (checked 2026-12).
// maxTokens = default output token cap per call (scene build asks for 64000; many OpenAI-compatible servers reject that).
// If the server still reports the cap, llm.mjs lowers it and retries (see openaiMessage), so this number is only a safe starting point.
export const PRESETS = {
  // Official Claude: Anthropic key (key entered in the app > env > .env, see config.mjs)
  anthropic: { label: 'Claude', kind: 'anthropic', docs: 'https://console.anthropic.com/settings/keys' },
  // https://openrouter.ai/docs/quickstart + /docs/api/reference/overview: baseURL https://openrouter.ai/api/v1, POST /api/v1/chat/completions
  openrouter: { label: 'OpenRouter', kind: 'openai-compatible', baseURL: 'https://openrouter.ai/api/v1', vision: true, maxTokens: 32000, docs: 'https://openrouter.ai/keys' },
  // https://api-docs.deepseek.com/: base_url https://api.deepseek.com (OpenAI). Current models: deepseek-v4-pro, deepseek-flash (no images).
  deepseek: { label: 'DeepSeek', kind: 'openai-compatible', baseURL: 'https://api.deepseek.com', vision: false, maxTokens: 8192, modelHint: 'deepseek-v4-pro', docs: 'https://platform.deepseek.com/api_keys' },
  // https://ai.google.dev/gemini-api/docs/openai (→ aistudio.google.com/docs/openai): base_url https://generativelanguage.googleapis.com/v1beta/openai/
  gemini: { label: 'Gemini', kind: 'openai-compatible', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', vision: true, maxTokens: 32000, modelHint: 'gemini-3.8-flash', docs: 'https://aistudio.google.com/apikey' },
  // https://docs.ollama.com/api/openai-compatibility: base_url http://localhost:11434/v1/ (local machine, key ignored)
  ollama: { label: 'Ollama', kind: 'openai-compatible', baseURL: 'http://localhost:11434/v1', vision: false, maxTokens: 16384, local: true, docs: 'https://docs.ollama.com/api/openai-compatibility' },
  // https://lmstudio.ai/docs/developer/openai-compat: base_url http://localhost:1234/v1
  lmstudio: { label: 'LM Studio', kind: 'openai-compatible', baseURL: 'http://localhost:1234/v1', vision: false, maxTokens: 16384, local: true, docs: 'https://lmstudio.ai/docs/developer/openai-compat' },
  custom: { label: 'Custom', kind: 'openai-compatible', baseURL: '', vision: true, maxTokens: 32000 },
  // Kept so old settings still read, but no longer shown in the UI: use OpenCode (it connects to FreeLLMAPI itself).
  freellmapi: { label: 'FreeLLMAPI', kind: 'openai-compatible', baseURL: 'http://127.0.0.1:31415/v1', vision: true, maxTokens: 8192, modelHint: 'auto', defaultModel: 'auto', keyRequired: true, docs: 'https://freellmapi.co', hidden: true },
};
export const PROVIDER_IDS = Object.keys(PRESETS);
/** A valid provider id (only PRESETS' OWN keys: 'constructor', '__proto__'… never slip through). */
export const isProvider = (id) => typeof id === 'string' && Object.hasOwn(PRESETS, id);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MODEL_RE = /^[\w.:/@~+-]{1,200}$/;
const MAX_BODY = 32 * 1024 * 1024; // response size cap (both SDK stream and raw)
const OTHER_TIMEOUT_MS = 20 * 60 * 1000; // other providers: 20 minutes (non-streaming scene build); Anthropic keeps the SDK default (600 s)
const fp = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 16);
const int0 = (n) => Math.max(0, Math.trunc(Number(n) || 0));

export class LLMError extends Error {
  constructor(message, { status = null, code = 'unknown', provider = null, detail = null } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.code = code;
    this.provider = provider;
    this.detail = detail; // server message (key already scrubbed)
  }
}

/** Validates + normalizes the base URL. Returns { url, origin, local } or throws LLMError code 'bad_url'. */
export function validateBaseURL(raw) {
  const s = String(raw || '').trim();
  let u;
  try { u = new URL(s); } catch { throw new LLMError('Invalid Base URL: expected the https://domain/path form.', { code: 'bad_url' }); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new LLMError('Base URL accepts only http:// or https://.', { code: 'bad_url' });
  const local = LOCAL_HOSTS.has(u.hostname);
  if (u.protocol === 'http:' && !local) throw new LLMError('http:// is only for this machine (localhost / 127.0.0.1). Remote servers must use https://.', { code: 'bad_url' });
  if (u.username || u.password) throw new LLMError('Base URL must not contain a username/password. Paste the key into the API key field.', { code: 'bad_url' });
  if (u.search || u.hash) throw new LLMError('Base URL must not have ?… or #… (paste the key into the API key field, never in the URL).', { code: 'bad_url' });
  const url = (u.origin + u.pathname).replace(/\/+$/, '');
  return { url, origin: u.origin, local, host: u.host };
}
const originOf = (url) => { try { return validateBaseURL(url).origin; } catch { return null; } };
/** Private-network / link-local IP address (only literal IPs in the URL). */
export function isPrivateHost(hostname) {
  const h = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0;
  }
  return /^(fc|fd)[0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

// ---------- reading settings ----------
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

/** Provider id in use: app setting > LLM_PROVIDER > anthropic. Unknown id in the file → anthropic. */
export function activeProviderId() {
  const s = readLlmSettings();
  if (isProvider(s.active)) return s.active;
  return envProviderId() || 'anthropic';
}

/** Label shown to the user: Custom → host; a preset whose base URL was changed to another host → host (never impersonates the preset name). */
function labelFor(id, base) {
  const p = PRESETS[id];
  if (id === 'custom') return base?.host || 'Custom';
  const presetOrigin = originOf(p.baseURL);
  return base && presetOrigin && base.origin !== presetOrigin ? base.host : p.label;
}

/**
 * Full config of one provider (with key: INTERNAL use only, never returned outside).
 * { id, label, kind, baseURL, origin, local, models:{gen,review,rewrite}, price:{in,out}|null, vision, maxTokens, key, keySource, keyOtherHost }
 */
export function providerConfig(id = activeProviderId()) {
  if (!isProvider(id)) id = 'anthropic';
  const p = PRESETS[id];
  if (p.kind === 'anthropic') {
    const base = anthropicBaseURL(); // ANTHROPIC_BASE_URL through the same rules; invalid → null (key not sent)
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
  // key: app key (only when the origin at save time = current origin) > LLM_API_KEY (only for the LLM_PROVIDER provider, and only when
  // the current origin = origin of LLM_BASE_URL or the preset base). Different origin → not sent, keyOtherHost = true.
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

/** What is missing to make a call: [] = ready. Codes: base_url | model | key. */
export function missingFor(cfg) {
  if (cfg.kind === 'anthropic') return [...(cfg.baseURL ? [] : ['base_url']), ...(cfg.key ? [] : ['key'])];
  const miss = [];
  if (!cfg.baseURL) miss.push('base_url');
  if (!cfg.models.gen) miss.push('model');
  // local machines usually need no key (Ollama, LM Studio), unless the preset says keyRequired
  if (!cfg.key && (!cfg.local || PRESETS[cfg.id]?.keyRequired)) miss.push('key');
  return miss;
}
/** Whether api mode is usable (replaces config.hasApiKey where the engine is chosen). */
export function llmReady() { return missingFor(providerConfig()).length === 0; }

// ---------- test results / rejected keys (in memory) ----------
const lastTest = new Map(); // id → { ok, code, status, at, fp }
function noteResult(cfg, r) { lastTest.set(cfg.id, { ok: r.ok, code: r.code, status: r.status ?? null, at: new Date().toISOString(), fp: fp(`${cfg.baseURL}|${cfg.key}`) }); }
function lastFor(cfg) { const t = lastTest.get(cfg.id); return t && t.fp === fp(`${cfg.baseURL}|${cfg.key}`) ? t : null; }
/** Is the key in use known to be rejected (401/403) — so Auto mode can go straight to Claude Code. */
export function llmKnownRejected() {
  const cfg = providerConfig();
  if (cfg.kind === 'anthropic') return cachedCheck(cfg.key)?.valid === false;
  const t = lastFor(cfg);
  return !!t && (t.code === 'invalid' || t.code === 'forbidden');
}
// output token cap / parameter name learned from server errors (per provider + base + model), reused on the next call
const learned = new Map();

// ---------- error messages (never contain the key) ----------
function scrub(text, key) {
  let s = String(text ?? '');
  if (key) s = s.split(key).join('***');
  s = s.replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{6,}/g, '$1-***').replace(/\bAIza[0-9A-Za-z_-]{10,}/g, 'AIza***')
    .replace(/(bearer\s+)[^\s"']+/gi, '$1***').replace(/((?:api[_-]?key|token|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***');
  return s.replace(/\s+/g, ' ').trim().slice(0, 240);
}
/** Message the server reported: ONLY take it when the body is JSON with an error field (never show HTML/odd text in the UI). */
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
    if (MAXTOK_RE.test(detail || '')) return 'max_tokens'; // kept apart from model errors ("This model's maximum context length…")
    return /model/i.test(detail || '') ? 'model' : status === 404 ? 'not_found' : 'bad_request';
  }
  return 'unknown';
}
/** The limit number in a max_tokens error message (e.g. "must be <= 8192", "[1, 8192]"): the largest number below the requested one, ≥ 256. */
function limitFrom(detail, current) {
  const nums = (String(detail).match(/\d{3,7}/g) || []).map(Number).filter((n) => n >= 256 && n < current);
  return nums.length ? Math.max(...nums) : null;
}
/** Plain-language sentence for one error code. */
export function friendly(code, { label = 'AI provider', status, model, host, detail, timeoutS } = {}) {
  const d = detail ? ` The server said: "${detail}".` : '';
  switch (code) {
    case 'invalid': return `${label}: the key is invalid or has been revoked (401). Open "Machine check" to paste a correct key.`;
    case 'forbidden': return `${label}: the key is not allowed to use this model (403).${d}`;
    case 'not_found': return `${label}: API path not found (404). Check the Base URL (usually ends with /v1).${d}`;
    case 'model': return `${label}: model "${model || '?'}" does not exist or the name is wrong (${status ?? '?'}). Check the model name.${d}`;
    case 'max_tokens': return `${label}: model "${model || '?'}" does not accept the requested output tokens (${status ?? '?'}). Set "Output token limit per call" lower.${d}`;
    case 'bad_request': return `${label}: the server rejected the request (${status ?? '?'}).${d}`;
    case 'rate_limited': return `${label}: rate limited or out of quota (429). Try again later.${d}`;
    case 'server': return `${label}: the server is failing (${status ?? '?'}). Try again later.`;
    case 'redirect': return `${label}: the server redirected to another address (${status ?? '3xx'}). WhynotFree does not follow redirects so the key is never sent elsewhere: enter the final Base URL.`;
    case 'timeout': return `${label}: no answer for ${timeoutS ?? '?'} seconds. The server is slow or the model too heavy.`;
    case 'network': return `${label}: could not connect to ${host || 'the server'}. Check the network, the Base URL, or whether the local app (Ollama/LM Studio) is running.`;
    case 'bad_response': return `${label}: returned data that is not in the API shape (is the Base URL pointing at the right API?).${d}`;
    case 'missing_key': return `${label}: no API key yet. Paste a key in "Machine check".`;
    case 'missing_model': return `${label}: the scene-build model name is empty.`;
    case 'bad_url': return `${label}: invalid Base URL.`;
    case 'private_host': return `${label}: https test connections to private network addresses (10.x, 172.16–31.x, 192.168.x, 169.254.x) are not allowed.`;
    case 'refusal': return `${label}: the model refused to answer.`;
    default: return `${label}: unknown error${status ? ` (code ${status})` : ''}.${d}`;
  }
}
/** Whether a model error is a rejected key (401/403). */
export function isAuthError(e) {
  return (e instanceof Anthropic.APIError || e instanceof LLMError) && (e.status === 401 || e.status === 403);
}
/**
 * Transient provider error: 5xx server, overloaded/rate limited, network, timeout, malformed reply.
 * The auto engine uses this flag to switch to OpenCode when the provider is down (not only on a bad key).
 */
export function isTransientError(e) {
  const code = e instanceof LLMError ? e.code : null;
  if (['server', 'rate_limited', 'network', 'timeout', 'bad_response', 'redirect'].includes(code)) return true;
  const status = Number(e?.status);
  return Number.isFinite(status) && (status === 429 || status >= 500);
}
/** Short error text for the job/log (key already filtered). */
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
    // node:http(s) never follows redirects by itself: a 3xx comes back as is → classify 'redirect'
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

/** fetch for the SDK: no redirects (3xx → a 400 error with a marker, no retry) + response size cap (stream included). */
const REDIRECT_MARK = 'WHYNOTFREE_REDIRECT_BLOCKED';
async function guardedFetch(url, init) {
  const r = await fetch(url, { ...init, redirect: 'manual' });
  if (r.status >= 300 && r.status < 400) {
    try { await r.body?.cancel(); } catch { /* ignore */ }
    return new Response(JSON.stringify({ type: 'error', error: { type: 'redirect_blocked', message: `${REDIRECT_MARK} ${r.status}` } }), { status: 400, headers: { 'content-type': 'application/json' } });
  }
  if (!r.body || [101, 204, 205, 304].includes(r.status)) return r;
  let size = 0;
  const cap = new TransformStream({ transform(chunk, ctl) { size += chunk.byteLength; if (size > MAX_BODY) ctl.error(new Error('response too large')); else ctl.enqueue(chunk); } });
  return new Response(r.body.pipeThrough(cap), { status: r.status, statusText: r.statusText, headers: r.headers });
}
/** Creates the SDK client after temporarily hiding the env vars the SDK reads by itself (ANTHROPIC_CUSTOM_HEADERS, ANTHROPIC_AUTH_TOKEN…) so they never go to a custom host. */
function withEnvHidden(names, fn) {
  const saved = {};
  for (const n of names) if (n in process.env) { saved[n] = process.env[n]; delete process.env[n]; }
  try { return fn(); } finally { Object.assign(process.env, saved); }
}

/** Anthropic-style message (string or array of text/image blocks) → OpenAI-style content. */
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
  if (dropped) parts.unshift({ type: 'text', text: `(There are ${dropped} reference images but this model does not accept images: skip anything about the images and follow the text.)` });
  // text only → one string (many OpenAI-compatible servers reject arrays)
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
 * Creates a client for the active provider (or the cfg passed in).
 * .message({ model, maxTokens, content, stream }) → { content:[{type:'text',text}], usage, stop_reason, stop_details, model }
 * .cost(model, usage) → USD or null (unknown price: NEVER guessed from Opus pricing when not the official Anthropic).
 * Errors: anthropic → Anthropic.APIError as before; other providers → LLMError (status, code, key-scrubbed message).
 * timeoutMs: omitted → Anthropic uses the SDK default (600 s, as before), other providers 20 minutes.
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
    // The SDK sends the key as Authorization: Bearer (1.x), no redundant x-api-key. ANTHROPIC_* env vars are hidden while the client is created.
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
        // compatible providers: output token cap exceeded → lower it and retry (max 3 times)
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

  // sends one body, retries on network drop / 429 / 5xx / 200 with {error:{code:429|5xx}}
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
        // the server asks for max_completion_tokens (new OpenAI models) → rename the parameter
        if (param === 'max_tokens' && /max_completion_tokens/i.test(detail)) { param = 'max_completion_tokens'; learned.set(lk, { max: mt, param }); continue; }
        // output token cap exceeded → lower it (from the number in the error, or halve it) then retry
        if (MAXTOK_RE.test(detail) && mt > 1024) { mt = limitFrom(detail, mt) || Math.max(1024, Math.floor(mt / 2)); learned.set(lk, { max: mt, param }); continue; }
      }
      break;
    }
    if (res.status < 200 || res.status >= 300) {
      if (res.status === 401 || res.status === 403) onAuth(res.status);
      const detail = errDetail(j, cfg.key);
      throw fail(classify(res.status, detail), { status: res.status, model, detail });
    }
    // some servers return 200 with { error }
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
/** Text of one message (Anthropic shape). */
export const textOf = (msg) => (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

// ---------- settings from the "Machine check" screen ----------
function cleanModel(v, field) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!MODEL_RE.test(s)) throw new LLMError(`Model name (${field}) may only contain letters, digits and . : / @ ~ + - _ (max 200 characters).`, { code: 'bad_model' });
  return s;
}
/**
 * Saves one provider's settings (+ key if given) and (by default) selects it.
 * input: { provider, kind?, baseURL?, models?:{gen,review,rewrite}, price?:{in,out}, vision?, maxTokens?, key?, activate? }
 * Changing the base URL to another origin without pasting a new key → deletes that provider's old key (never sends a key to an unknown host).
 * Returns { provider, keyCleared, keySaved, restricted }.
 */
export function saveProvider(input = {}) {
  const id = String(input.provider || '').trim();
  if (!isProvider(id)) throw new LLMError('Invalid provider.', { code: 'bad_provider' });
  const all = readLlmSettings();
  if (id === 'anthropic') {
    let keySaved = false; let restricted;
    if (given(input.key)) {
      const saved = saveUserKey(String(input.key).trim());
      applyKeyPriority();
      keySaved = true; restricted = saved.restricted;
    }
    const r = saveLlmSettings({ ...all, active: 'anthropic' });
    return { provider: id, keyCleared: false, keySaved, restricted: restricted ?? r.restricted };
  }
  const p = PRESETS[id];
  const kind = id === 'custom' ? normKind(input.kind) || 'openai-compatible' : p.kind;
  const baseRaw = String(input.baseURL ?? '').trim() || p.baseURL;
  if (!baseRaw) throw new LLMError('Enter the API Base URL.', { code: 'bad_url' });
  const base = validateBaseURL(baseRaw);
  const models = { gen: cleanModel(input.models?.gen, 'scene build'), review: cleanModel(input.models?.review, 'review'), rewrite: cleanModel(input.models?.rewrite, 'rewrite') };
  const hasIn = given(input.price?.in); const hasOut = given(input.price?.out);
  if (hasIn !== hasOut) throw new LLMError('Enter both input and output price (or leave both empty).', { code: 'bad_price' });
  const pin = numOrNull(input.price?.in, 10000); const pout = numOrNull(input.price?.out, 10000);
  if ((hasIn && pin === null) || (hasOut && pout === null)) throw new LLMError('Price must be a number ≥ 0 (USD / 1 million tokens).', { code: 'bad_price' });
  let maxTokens = null;
  if (given(input.maxTokens)) {
    maxTokens = Math.trunc(Number(input.maxTokens));
    if (!Number.isFinite(maxTokens) || maxTokens < 256 || maxTokens > 1_000_000) throw new LLMError('Output token limit must be between 256 and 1,000,000.', { code: 'bad_max' });
  }
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if (key && !providerKeyShapeOk(key)) throw new LLMError('Key has the wrong shape (8–500 characters, no spaces).', { code: 'shape' });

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
/** Deletes one provider's key: Claude uses the Anthropic key file, the others use llmKeys. */
export function removeProviderKeyFor(id) {
  if (id === 'anthropic') {
    const removed = removeUserKey();
    applyKeyPriority();
    return removed;
  }
  return removeProviderKey(id);
}

/** Settings for the UI: NO key, only hasKey + the last 4 characters. */
export function publicLlm() {
  const active = activeProviderId();
  const hints = providerKeyHints();
  const providers = PROVIDER_IDS.filter((id) => !PRESETS[id].hidden || id === active).map((id) => {
    const p = PRESETS[id];
    const c = providerConfig(id);
    const t = lastFor(c);
    return {
      id, label: c.label, kind: c.kind, presetBaseURL: p.baseURL, baseURL: c.baseURL, local: c.local, docs: p.docs || null, modelHint: p.modelHint || '',
      models: c.rawModels || c.models, price: c.price, vision: c.vision, maxTokens: c.userMaxTokens ?? null, defaultMaxTokens: p.maxTokens || null,
      hasKey: !!c.key, keySource: c.keySource, hint: c.key ? keyHint(c.key) : null,
      keyOtherHost: !!c.keyOtherHost, // key (app or .env) belongs to another host → not used
      appKey: !!hints[id] && c.keySource === 'app',
      missing: missingFor(c), badBaseURL: !!c.badBaseURL,
      lastTest: t ? { ok: t.ok, code: t.code, status: t.status, at: t.at } : null,
    };
  });
  const cur = providers.find((x) => x.id === active);
  return { active, kind: cur.kind, label: cur.label, ready: cur.missing.length === 0, providers, envProvider: envProviderId(), credCorrupt: credCorruption() };
}

/**
 * "Test connection": one very short request (max_tokens 16) for each distinct model (scene build / review / rewrite).
 * override = values currently in the form (not saved yet): { provider, kind?, baseURL?, model?, models?:{review,rewrite}, key? }.
 * With no new key → the saved key is used only if it is the same origin. https to a private-network IP is blocked.
 * Returns { ok, code, status, ms, model, models, detail, message } — never throws, never contains the key.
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
      if (b.origin !== cfg.origin) { cfg.key = ''; cfg.keySource = null; } // the saved key does NOT go to another host
      Object.assign(cfg, { baseURL: b.url, origin: b.origin, host: b.host, local: b.local, label: labelFor(id, b) });
    }
    if (!cfg.baseURL) return out('bad_url', { message: cfg.badBaseURL ? 'The saved Base URL is invalid.' : 'No Base URL yet.' });
  } else if (!cfg.baseURL) return out('bad_url', { message: 'Invalid ANTHROPIC_BASE_URL (needs https://, or http:// for localhost).' });
  try { const u = new URL(cfg.baseURL); if (u.protocol === 'https:' && isPrivateHost(u.hostname)) return out('private_host'); } catch { return out('bad_url'); }
  if (given(override.key)) {
    if (!providerKeyShapeOk(String(override.key).trim())) return out('shape', { message: 'Key has the wrong shape (8–500 characters, no spaces).' });
    cfg.key = String(override.key).trim();
  }
  const gen = String(override.model || '').trim() || cfg.models.gen;
  if (!gen) return out('missing_model');
  const pick = (k) => (override.models && given(override.models[k]) ? String(override.models[k]).trim() : override.models && k in override.models ? gen : cfg.models[k] === cfg.models.gen ? gen : cfg.models[k]);
  const models = [...new Set([gen, pick('review'), pick('rewrite')].filter(Boolean))];
  for (const m of models) if (!MODEL_RE.test(m)) return out('model', { model: m, message: `Model name "${m.slice(0, 60)}" has unexpected characters.` });
  if (!cfg.key && !cfg.local) return out('missing_key');
  const llm = createLLM({ cfg, timeoutMs, maxRetries: 0, track: false });
  // only record the "last test" (Machine check item state) when testing the saved config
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

// Anthropic key entered by the user in the app (the "Machine check" screen), stored outside the repo: <LUMREELS_HOME|~/.lumreels>/credentials.json.
// Priority order (config.mjs applies it at startup and on every save/remove):
//   1. key entered in the app (this file)  2. the process environment variable ANTHROPIC_API_KEY  3. ANTHROPIC_API_KEY in .env at the repo root
// NEVER write a key to a log/response: the only thing that goes out is the last 4 characters (keyHint).
// File: POSIX chmod 600; on Windows icacls removes inheritance and grants only the current user (+ SYSTEM).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const userHome = () => path.resolve(process.env.LUMREELS_HOME || path.join(os.homedir(), '.lumreels'));
export const credFile = () => path.join(userHome(), 'credentials.json');

/** The key looks valid in shape (no network call): 20–300 characters, no spaces, no control characters. */
export function keyShapeOk(k) {
  return typeof k === 'string' && /^[\x21-\x7e]{20,300}$/.test(k);
}
/** Only the last 4 characters, so the user can recognise which key is in use. A short key (< 16 characters) reveals no characters. */
export const keyHint = (k) => (!k ? null : String(k).length < 16 ? '••••' : '…' + String(k).slice(-4));
const fp = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 16);

/**
 * ANTHROPIC_BASE_URL (if set) goes through the same rules as a provider base URL: https://, or http:// only for localhost;
 * no user:pass, no ?query/#. Returns the URL (without a trailing "/"), default https://api.anthropic.com; invalid -> null (do not send the key).
 */
export function anthropicBaseURL() {
  const raw = String(process.env.ANTHROPIC_BASE_URL || '').trim();
  if (!raw) return 'https://api.anthropic.com';
  try {
    const u = new URL(raw);
    const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname);
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local)) || u.username || u.password || u.search || u.hash) return null;
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch { return null; }
}

// Corrupt file (not JSON): rename it to credentials.json.corrupt-<timestamp> so the key is not overwritten, and remember it to report to the UI.
let corrupt = null; // { file, at }
/** A corrupt key file that was moved aside (so the machine check can report it), or null. */
export const credCorruption = () => corrupt;
/**
 * Reads credentials.json. No file -> {}. Corrupt JSON -> move the file to .corrupt-<ts>, return {}.
 * Other read errors (permissions, file lock…): forWrite -> throw (do NOT overwrite), normal read -> {}.
 */
function readCred({ forWrite = false } = {}) {
  const file = credFile();
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    if (forWrite) throw Object.assign(new Error('Cannot read the key file ~/.lumreels/credentials.json (' + e.code + '), not overwriting.'), { code: 'cred_unreadable' });
    return {};
  }
  try {
    const j = JSON.parse(text);
    if (j && typeof j === 'object' && !Array.isArray(j)) return j;
  } catch { /* corrupt -> move it aside below */ }
  const moved = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try { fs.renameSync(file, moved); corrupt = { file: path.basename(moved), at: new Date().toISOString() }; } catch (e) {
    throw Object.assign(new Error('The key file ~/.lumreels/credentials.json is corrupt and could not be moved aside, not overwriting.'), { code: 'cred_corrupt' });
  }
  return {};
}

/** Restricts file permissions so only the owner can read/write. Returns true if it succeeded. */
function restrict(file) {
  if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o600); return true; } catch { return false; } }
  const user = process.env.USERDOMAIN && process.env.USERNAME ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  if (!user) return false;
  const r = spawnSync('icacls', [file, '/inheritance:r', '/grant:r', `${user}:(R,W,D)`, '/grant:r', '*S-1-5-18:(F)'], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  return r.status === 0;
}

/** Whether the key file is currently readable only by the user: true | false | null (no file / cannot check). */
export function credFileRestricted() {
  const file = credFile();
  if (!fs.existsSync(file)) return null;
  if (process.platform !== 'win32') { try { return (fs.statSync(file).mode & 0o077) === 0; } catch { return null; } }
  const r = spawnSync('icacls', [file], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  if (r.status !== 0) return null;
  const out = String(r.stdout || '');
  // still has inherited permissions (I) or grants to a broad group -> not restricted yet
  if (/\(I\)/.test(out) || /Everyone|\\Users:|Authenticated Users|BUILTIN\\/i.test(out) || /\*S-1-1-0|\*S-1-5-11|\*S-1-5-32-545/.test(out)) return false;
  return true;
}

/**
 * Atomically overwrites the whole credentials.json (a temp file with restricted permissions -> rename). Returns true if the final file could be restricted.
 * If the temp file cannot be restricted -> delete the temp file, throw an error with code 'restrict' (do not write the key to a file others can read).
 */
function writeCred(data) {
  fs.mkdirSync(userHome(), { recursive: true });
  const file = credFile();
  if (!Object.keys(data).length) { fs.rmSync(file, { force: true }); return true; }
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  if (!restrict(tmp)) {
    fs.rmSync(tmp, { force: true });
    throw Object.assign(new Error('Could not lock down the key file permissions (so only your account can read it), so it was not saved. Use an environment variable instead.'), { code: 'restrict' });
  }
  fs.renameSync(tmp, file);
  return restrict(file);
}

// ---- third-party AI providers (generator/llm.mjs): settings + one key per provider, same file, same permission lockdown ----
//   credentials.json: { llm: { active, providers: { <id>: {kind, baseURL, models, price, vision, maxTokens} } },
//                       llmKeys: { <id>: { key, origin, savedAt } } }
//   origin = scheme://host:port of the base URL when the key was saved: if the base URL changes to a different host, the old key is NOT sent to the new host.
/** A provider key looks valid in shape: 8–500 printable characters, no spaces. */
export const providerKeyShapeOk = (k) => typeof k === 'string' && /^[\x21-\x7e]{8,500}$/.test(k);
/** Provider settings (without keys). */
export function readLlmSettings() {
  const l = readCred().llm;
  return l && typeof l === 'object' ? { active: typeof l.active === 'string' ? l.active : null, providers: l.providers && typeof l.providers === 'object' ? l.providers : {} } : { active: null, providers: {} };
}
/** Writes provider settings. Returns { restricted }. */
export function saveLlmSettings(settings) {
  const data = readCred({ forWrite: true });
  data.llm = { active: settings.active || null, providers: settings.providers || {} };
  return { restricted: writeCred(data) };
}
/** { key, origin } of one provider, or null. */
export function readProviderKey(id) {
  const all = readCred().llmKeys;
  const e = all && typeof all === 'object' && Object.hasOwn(all, id) ? all[id] : null; // 'constructor'/'__proto__' do not slip in
  return e && providerKeyShapeOk(e.key) ? { key: e.key, origin: typeof e.origin === 'string' ? e.origin : null } : null;
}
/** List of provider ids that have a key + the last 4 characters (never returns the key). */
export function providerKeyHints() {
  const out = {};
  for (const [id, e] of Object.entries(readCred().llmKeys || {})) if (e && providerKeyShapeOk(e.key)) out[id] = { hint: keyHint(e.key), origin: e.origin || null };
  return out;
}
export function saveProviderKey(id, key, origin) {
  const k = String(key || '').trim();
  if (!providerKeyShapeOk(k)) throw new Error('Key has the wrong shape (8–500 characters, no spaces)');
  const data = readCred({ forWrite: true });
  data.llmKeys = { ...(data.llmKeys || {}), [id]: { key: k, origin, savedAt: new Date().toISOString() } };
  return { hint: keyHint(k), restricted: writeCred(data) };
}
export function removeProviderKey(id) {
  const data = readCred({ forWrite: true });
  if (!data.llmKeys || !Object.hasOwn(data.llmKeys, id)) return false;
  delete data.llmKeys[id];
  if (!Object.keys(data.llmKeys).length) delete data.llmKeys;
  writeCred(data);
  return true;
}

// ---- free stock-footage keys (b-roll: Pexels, Pixabay — edit/broll-stock.mjs): same file, same permission lockdown ----
//   credentials.json: { brollKeys: { pexels: { key, origin: 'https://api.pexels.com', savedAt }, pixabay: {…} } }
//   origin is pinned at save time: the key is only sent to that exact origin (if the API address in the code changes, the old key does not follow).
export const BROLL_PROVIDERS = Object.freeze({ pexels: 'https://api.pexels.com', pixabay: 'https://pixabay.com' });
/** A stock-footage key looks valid in shape: 10–200 letters/digits/underscores/hyphens, no spaces. */
export const brollKeyShapeOk = (k) => typeof k === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(k);
/** { key, origin } of one footage source, only when the stored origin matches the official origin; otherwise null. */
export function readBrollKey(provider) {
  if (!Object.hasOwn(BROLL_PROVIDERS, provider)) return null;
  const all = readCred().brollKeys;
  const e = all && typeof all === 'object' && Object.hasOwn(all, provider) ? all[provider] : null;
  if (!e || !brollKeyShapeOk(e.key) || e.origin !== BROLL_PROVIDERS[provider]) return null;
  return { key: e.key, origin: e.origin };
}
/** Which sources have a key + the last 4 characters (never returns the key). */
export function brollKeyHints() {
  const out = {};
  for (const p of Object.keys(BROLL_PROVIDERS)) { const k = readBrollKey(p); out[p] = k ? { saved: true, hint: keyHint(k.key) } : { saved: false, hint: null }; }
  return out;
}
export function saveBrollKey(provider, key) {
  if (!Object.hasOwn(BROLL_PROVIDERS, provider)) throw new Error('invalid footage source');
  const k = String(key || '').trim();
  if (!brollKeyShapeOk(k)) throw Object.assign(new Error('Key has the wrong shape (10–200 letters/digits, no spaces)'), { code: 'shape' });
  const data = readCred({ forWrite: true });
  data.brollKeys = { ...(data.brollKeys || {}), [provider]: { key: k, origin: BROLL_PROVIDERS[provider], savedAt: new Date().toISOString() } };
  return { hint: keyHint(k), restricted: writeCred(data) };
}
export function removeBrollKey(provider) {
  const data = readCred({ forWrite: true });
  if (!data.brollKeys || !Object.hasOwn(data.brollKeys, provider)) return false;
  delete data.brollKeys[provider];
  if (!Object.keys(data.brollKeys).length) delete data.brollKeys;
  writeCred(data);
  return true;
}

/** The key saved in the app, or null. */
export function readUserKey() {
  const k = readCred().anthropicApiKey;
  return keyShapeOk(k) ? k : null;
}

/** Saves the key (overwrites). Returns { hint, restricted }. */
export function saveUserKey(key) {
  const k = String(key || '').trim();
  if (!keyShapeOk(k)) throw new Error('Key has the wrong shape (20–300 characters, no spaces)');
  const data = { ...readCred({ forWrite: true }), anthropicApiKey: k, savedAt: new Date().toISOString() };
  const restricted = writeCred(data);
  return { hint: keyHint(k), restricted };
}

/** Removes the key saved in the app (keeps the other credentials.json entries if any; writes atomically). */
export function removeUserKey() {
  const data = readCred({ forWrite: true });
  if (!('anthropicApiKey' in data)) return false;
  delete data.anthropicApiKey; delete data.savedAt;
  writeCred(data);
  return true;
}

// ---- validate the key with the cheapest API call: GET /v1/models?limit=1 (costs no tokens) ----
const cache = new Map(); // fingerprint → { at, result }
const CACHE_MS = 10 * 60 * 1000;

/**
 * Checks the key with Anthropic. Returns { valid: true|false|null, status, code, checkedAt }
 *   valid null = inconclusive (no network, server error, overloaded).
 *   code: ok | invalid (401) | forbidden (403) | rate_limited (429) | network | server | unknown
 * Does not throw, does not put the key in the result.
 */
export async function checkKey(key, { fresh = false, timeoutMs = 10000 } = {}) {
  if (!key) return { valid: false, status: null, code: 'missing', checkedAt: new Date().toISOString() };
  const f = fp(key);
  const hit = cache.get(f);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.result;
  const base = anthropicBaseURL();
  if (!base) return { valid: null, status: null, code: 'bad_url', checkedAt: new Date().toISOString() }; // ANTHROPIC_BASE_URL is invalid: do not send the key
  let result;
  try {
    const r = await fetch(`${base}/v1/models?limit=1`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(timeoutMs), redirect: 'manual', // do not follow redirects: the key does not go to another host
    });
    const s = r.status;
    const code = s === 200 ? 'ok' : s === 401 ? 'invalid' : s === 403 ? 'forbidden' : s === 429 ? 'rate_limited' : s >= 500 ? 'server' : 'unknown';
    // 429: the key is correct but currently rate-limited -> still treat it as valid
    result = { valid: s === 200 || s === 429 ? true : s === 401 || s === 403 ? false : null, status: s, code, checkedAt: new Date().toISOString() };
    try { await r.body?.cancel(); } catch { /* ignore */ }
  } catch {
    result = { valid: null, status: null, code: 'network', checkedAt: new Date().toISOString() };
  }
  if (result.valid !== null) cache.set(f, { at: Date.now(), result });
  return result;
}
/** The most recent check result for a key (no network call), or null. */
export function cachedCheck(key) {
  const hit = key && cache.get(fp(key));
  return hit && Date.now() - hit.at < CACHE_MS ? hit.result : null;
}
/** Records a key that the API just rejected with 401/403 during generation (so the machine check reports it without calling again). */
export function markKeyRejected(key, status) {
  if (key) cache.set(fp(key), { at: Date.now(), result: { valid: false, status, code: status === 403 ? 'forbidden' : 'invalid', checkedAt: new Date().toISOString() } });
}

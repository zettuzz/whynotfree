#!/usr/bin/env node
// Checks "Machine check" (server/doctor.mjs) + entering an AI provider key in the app (generator/llm.mjs), no real network calls:
//   - fake OpenAI-compatible server: key GOOD → 200, any other key → 401
//   - boots a separate WhynotFree server (port 4473, temporary WHYNOTFREE_HOME, fake OpenCode via OPENCODE_BIN)
//   - GET /api/doctor has the right shape; with no AI key the AI item passes thanks to OpenCode; enter a key via /api/doctor/llm, test the connection, delete the key
//   - no response/log contains the key; only the last 4 characters are shown; the key file is readable only by the user (Windows: icacls)
//   - runApi on 401 → authError + a plain-language message
//   node server/test/doctor-check.mjs           (all parts, no network needed)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4473;
const FAKE = 'sk-fake-LLMdoctorCheck0000000000000000000-zzQ1';
const GOOD = 'sk-good-LLMdoctorCheck1111111111111111111-ok77';
let fail = 0; let pass = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leaks = (s) => String(s).includes(FAKE) || String(s).includes(GOOD);

// ---- fake OpenAI-compatible server ----
const seen = [];
const mock = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  seen.push(`${req.method} ${url}`);
  req.resume();
  const auth = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (req.method === 'POST' && url === '/v1/chat/completions' && auth === GOOD) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ model: 'mock-gen', choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 4 } }));
  }
  res.writeHead(401, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error' } }));
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const MOCK = `http://127.0.0.1:${mock.address().port}`;

// repo .env: never read its contents, only compare mtime + size before/after
const envStamp = () => { try { const st = fs.statSync(path.join(ROOT, '.env')); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; } };
const ENV_BEFORE = envStamp();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-doctor-'));
const fakeHome = path.join(tmp, 'home'); fs.mkdirSync(fakeHome);
const lrHome = path.join(tmp, 'whynotfree');
// Settings from the outside environment must not affect the result.
for (const k of ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_BASE_URL', 'LLM_GEN_MODEL', 'LLM_REVIEW_MODEL', 'LLM_REWRITE_MODEL', 'LLM_KIND', 'REWRITE_ENGINE']) delete process.env[k];
process.env.ANTHROPIC_API_KEY = '';
// Fake OpenCode (never runs the real OpenCode): Windows = a .cmd calling .js, other platforms = an sh script.
const fakeOpencode = path.join(tmp, process.platform === 'win32' ? 'fake-opencode.cmd' : 'fake-opencode');
if (process.platform === 'win32') {
  fs.writeFileSync(path.join(tmp, 'fake-opencode.js'), "console.log('9.9.9');\n");
  fs.writeFileSync(fakeOpencode, '@echo off\r\nnode "%~dp0\\fake-opencode.js" %*\r\n');
} else {
  fs.writeFileSync(fakeOpencode, '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
}
process.env.OPENCODE_BIN = fakeOpencode;

// ---- 1. runApi gets 401 (in this process, does not touch .env) ----
process.env.WHYNOTFREE_HOME = lrHome;
const { runApi, authMessage } = await import('../../generator/api.mjs');
const L = await import('../../generator/llm.mjs');
L.saveProvider({ provider: 'freellmapi', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: FAKE });
const jobDir = path.join(tmp, 'job'); fs.mkdirSync(jobDir);
const r401 = await runApi({ id: 'x', templateId: '009', model: { id: 'mock-gen' } }, jobDir, 'test', () => {});
ok(r401.ok === false && r401.authError === true && r401.status === 401, 'runApi: 401 → authError', JSON.stringify({ ok: r401.ok, authError: r401.authError, status: r401.status }));
ok(/invalid/.test(r401.error) && /Machine check/.test(r401.error) && !leaks(r401.error), 'runApi: plain-language error message, contains no key', r401.error);
ok(/OpenCode/.test(authMessage(401, { opencodeAvailable: true })) && !/Claude Code/.test(authMessage(401, { opencodeAvailable: true })), 'authMessage: OpenCode available → suggests switching to OpenCode');
ok(/install OpenCode/.test(authMessage(401, { opencodeAvailable: false })), 'authMessage: no OpenCode → suggests installing OpenCode');

// ---- 2. doctor() in-process: AI passes thanks to OpenCode while no key is set ----
L.removeProviderKey('freellmapi');
const { doctor } = await import('../../server/doctor.mjs');
const dv = await doctor({ deep: true });
const ov = dv.items.find((i) => i.id === 'opencode'); const av = dv.items.find((i) => i.id === 'ai');
ok(ov?.installed === true && ov.status === 'ok' && ov.value === '9.9.9', 'doctor: OpenCode (fake) installed, version read', JSON.stringify(ov));
ok(av?.status === 'ok' && av.value === 'opencode' && !av.reason, 'doctor: no AI key but OpenCode present → AI scene building passes via OpenCode', JSON.stringify(av));
ok(dv.items.some((i) => i.id === 'opencode') && dv.items.every((i) => i.id !== 'claude' && i.id !== 'apikey'), 'doctor: claude/apikey items gone, opencode item present', dv.items.map((i) => i.id).join(','));
ok(typeof dv.videosCount === 'number', 'has videosCount (First video card counts produced videos, not jobs)');

// ---- 3. separate server ----
const env = { ...process.env, PORT: String(PORT), WHYNOTFREE_SKIP_UPDATE: '1', WHYNOTFREE_HOME: lrHome, OPENCODE_BIN: fakeOpencode, ANTHROPIC_API_KEY: '',
  USERPROFILE: fakeHome, HOME: fakeHome };
const srv = spawn(process.execPath, ['server/server.mjs'], { cwd: ROOT, env, windowsHide: true });
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; });
srv.stderr.on('data', (d) => { srvLog += d; });
const H = { Host: `127.0.0.1:${PORT}` };
function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { ...H, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (c) => { s += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, text: s, json: j }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const credFile = path.join(lrHome, 'credentials.json');
const credText = () => { try { return fs.readFileSync(credFile, 'utf8'); } catch { return ''; } };
try {
  for (let i = 0; i < 60; i++) { try { if ((await req('GET', '/api/version')).status === 200) break; } catch { /* not up yet */ } await sleep(500); }

  // result shape
  const d1 = await req('GET', '/api/doctor');
  const j = d1.json || {};
  ok(d1.status === 200, 'GET /api/doctor 200', d1.status);
  const IDS = ['node', 'ffmpeg', 'chrome', 'disk', 'ai', 'llm', 'opencode', 'voice', 'git', 'ollama'];
  ok(Array.isArray(j.items) && IDS.every((id) => j.items.some((i) => i.id === id)), 'all 10 items', (j.items || []).map((i) => i.id).join(','));
  ok((j.items || []).every((i) => ['required', 'optional'].includes(i.level) && ['ok', 'missing', 'warn', 'off', 'bad'].includes(i.status) && (i.fix === null || typeof i.fix === 'object')), 'every item has level/status/fix in the right shape');
  ok(['node', 'ffmpeg', 'chrome', 'disk', 'ai'].every((id) => j.items.find((i) => i.id === id)?.level === 'required'), 'node/ffmpeg/chrome/disk/ai are required');
  ok(typeof j.requiredOk === 'boolean' && typeof j.jobsCount === 'number' && typeof j.videosCount === 'number' && typeof j.platform === 'string', 'requiredOk/jobsCount/videosCount/platform');
  // V3: GET /api/doctor only accepts calls from the app itself + 30 s cache
  const ev = await req('GET', '/api/doctor', undefined, { Origin: 'https://evil.example' });
  ok(ev.status === 403, 'V3: GET /api/doctor from unknown Origin → 403', ev.status);
  const cs = await req('GET', '/api/doctor', undefined, { 'Sec-Fetch-Site': 'cross-site' });
  ok(cs.status === 403, 'V3: GET /api/doctor Sec-Fetch-Site cross-site (img/no-cors) → 403', cs.status);
  const so = await req('GET', '/api/doctor', undefined, { 'Sec-Fetch-Site': 'same-origin', Origin: `http://127.0.0.1:${PORT}` });
  ok(so.status === 200, 'V3: GET from the app itself (same-origin) → 200', so.status);
  const t0 = Date.now(); const c2 = await req('GET', '/api/doctor'); const dt = Date.now() - t0;
  ok(c2.json?.checkedAt === j.checkedAt && dt < 500, 'V3: repeat call within 30 s uses the cached result (no respawn)', `${dt} ms`);
  ok(j.firstVideo?.templateId === '009' && j.firstVideo.aspect === '9:16' && j.firstVideo.durationS >= 8 && j.firstVideo.durationS <= 15 && /[ạảãàáâậầấẩẫăắằặẳẵ]/.test(j.firstVideo.content?.vi || ''), 'firstVideo: template 009, 9:16, 8–15 s, Vietnamese content');
  const ai1 = j.items.find((i) => i.id === 'ai'); const oc1 = j.items.find((i) => i.id === 'opencode');
  ok(j.key?.present === false && ai1.status === 'ok' && ai1.value === 'opencode' && oc1.installed === true, 'no AI key but OpenCode present → AI scene building passes via OpenCode', JSON.stringify({ key: j.key, ai: ai1, oc: oc1 }));

  // block writes from another page, malformed key
  const bad = await req('POST', '/api/doctor/llm', { provider: 'freellmapi', baseURL: `${MOCK}/v1`, key: FAKE }, { Origin: 'https://evil.example' });
  ok(bad.status === 403 && !credText().includes(FAKE), 'unknown Origin → 403, no key saved', bad.status);
  await sleep(900);
  const shape = await req('POST', '/api/doctor/llm', { provider: 'custom', baseURL: `${MOCK}/v1`, key: 'abc def' });
  ok(shape.status === 400 && shape.json?.code === 'shape', 'malformed key → 400, code=shape (client translates it)', shape.status);

  // save a fake key → invalid
  await sleep(900);
  const s1 = await req('POST', '/api/doctor/llm', { provider: 'freellmapi', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: '', rewrite: '' }, price: { in: '', out: '' }, vision: true, maxTokens: '', key: FAKE });
  ok(s1.status === 200 && s1.json?.keySaved && s1.json.llm.active === 'freellmapi' && !leaks(s1.text), 'POST /api/doctor/llm: key saved + selected for use, response contains no key', s1.text.slice(0, 300));
  ok(s1.json?.restricted === true && s1.json.llm.providers.find((p) => p.id === 'freellmapi')?.hint === '…' + FAKE.slice(-4), 'key file is restricted, hint shows the last 4 characters', JSON.stringify({ restricted: s1.json?.restricted }));
  ok(credText().includes(FAKE), 'key stored at WHYNOTFREE_HOME/credentials.json');
  ok(envStamp() === ENV_BEFORE, 'the repo .env is untouched (only mtime + size compared, contents never read)');
  if (process.platform === 'win32') {
    const acl = spawnSync('icacls', [credFile], { encoding: 'utf8' }).stdout;
    ok(!/Everyone|BUILTIN\\Users|Authenticated Users|Administrators/i.test(acl) && new RegExp(process.env.USERNAME, 'i').test(acl), 'key file: only the user (+SYSTEM) has access', acl.trim());
  } else ok((fs.statSync(credFile).mode & 0o077) === 0, 'key file chmod 600');
  await sleep(900);
  const t1 = await req('POST', '/api/doctor/llm/test', { provider: 'freellmapi' });
  ok(t1.status === 200 && t1.json?.result?.ok === false && t1.json.result.code === 'invalid' && t1.json.result.status === 401 && !leaks(t1.text), 'fake key → invalid (401)', t1.text.slice(0, 200));
  const rate = await req('POST', '/api/doctor/llm/test', { provider: 'freellmapi' });
  ok(rate.status === 429, 'clicking repeatedly → 429', rate.status);
  const d2 = await req('GET', '/api/doctor');
  ok(d2.json?.items?.find((i) => i.id === 'llm')?.status === 'bad' && d2.json.items.find((i) => i.id === 'ai')?.value === 'opencode', 'Machine check: fake key = Bad key, AI still passes via OpenCode', JSON.stringify({ llm: d2.json?.items?.find((i) => i.id === 'llm'), ai: d2.json?.items?.find((i) => i.id === 'ai') }));
  ok(!leaks(d2.text), 'GET /api/doctor contains no key');

  // correct key → passes
  await sleep(900);
  const s2 = await req('POST', '/api/doctor/llm', { provider: 'freellmapi', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: GOOD });
  ok(s2.status === 200 && s2.json?.keySaved, 'correct key saved', s2.text.slice(0, 200));
  await sleep(900);
  const t2 = await req('POST', '/api/doctor/llm/test', { provider: 'freellmapi' });
  ok(t2.json?.result?.ok === true && t2.json.result.code === 'ok' && !leaks(t2.text), 'POST /api/doctor/llm/test passes, no key leaked', t2.text.slice(0, 200));
  const d3 = await req('GET', '/api/doctor');
  const ai3 = d3.json?.items?.find((i) => i.id === 'ai');
  ok(ai3?.status === 'ok' && ai3.value === 'api' && d3.json.items.find((i) => i.id === 'llm').status === 'ok', 'correct key → AI scene building passes via api', JSON.stringify(ai3));
  const cfg = await req('GET', '/api/config');
  ok(cfg.json?.apiAvailable === true && cfg.json.opencodeAvailable === true, '/api/config sees the new key right away, no restart needed');
  ok(seen.some((s) => s === 'POST /v1/chat/completions'), 'calls POST /v1/chat/completions (OpenAI-compatible)');

  // delete
  await sleep(900);
  const del = await req('DELETE', '/api/doctor/llm/key', { provider: 'freellmapi' });
  ok(del.json?.removed === true && del.json.llm.providers.find((p) => p.id === 'freellmapi').hasKey === false, 'DELETE: key deleted in the app');
  ok(!credText().includes(GOOD) && !credText().includes(FAKE), 'key file no longer contains the deleted keys');
  ok(!leaks(srvLog), 'server log contains no key');
} finally {
  srv.kill();
  mock.close();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

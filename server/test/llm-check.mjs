#!/usr/bin/env node
// Checks third-party AI providers (generator/llm.mjs) with a FAKE local server, no real network, never touches .env:
//   A. default FreeLLMAPI (OpenAI-compatible, router runs locally): default Base URL, keyRequired preset demands a key even for a local host,
//      script rewrite via POST /v1/chat/completions, test connection
//   B. custom OpenAI-compatible (fake /v1/chat/completions): scene build (generate + preview + 1 review round with image) + script rewrite
//   C. Anthropic-compatible (fake /anthropic/v1/messages, with SSE stream): scene build + script rewrite
//   D. Test connection: 401 / wrong path 404 / wrong model / timeout / cannot connect; URL only http(s), http only localhost
//   E. Keys: one key per provider, changing the host drops the old key, no response/log/error contains the key, LLM_API_KEY does not leak into child processes
//   F. Server: POST/DELETE /api/doctor/llm*, blocks unknown Origin, GET /api/doctor has an llm item + an AI item using OpenCode, no key leaked
//   node server/test/llm-check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 4474;
const K = {
  fl: 'sk-fl-LLMCHECKfreeLlmApi00000000000000000000-eeE5',
  oai: 'sk-or-v1-LLMCHECKopenaiCompat1111111111111111111-bbB2',
  cmp: 'sk-cmp-LLMCHECKanthropicCompat22222222222222222-ccC3',
  env: 'sk-env-LLMCHECKfromEnv3333333333333333333333333-ddD4',
};
let fail = 0; let pass = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, String(extra).slice(0, 400)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const leaks = (s) => Object.values(K).some((k) => String(s).includes(k));

// ---------- minimal valid scene (per engine/AUTHORING.md) ----------
const SCENE = `<!doctype html>
<html lang="vi"><head><meta charset="UTF-8" /><meta name="viewport" content="width=1080, height=1920" />
<link rel="stylesheet" href="./lib/fonts/fonts.css" />
<script src="./lib/vendor/gsap.min.js"></script>
<script src="./lib/runtime/scene.js"></script>
<style>html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:#076B87;}
#root{position:relative;width:1080px;height:1920px;overflow:hidden;}
#t{position:absolute;left:80px;top:860px;font:700 96px 'Be Vietnam Pro';color:#FCE802;}</style></head>
<body><div id="root" data-composition-id="main" data-start="0" data-duration="4" data-fps="30" data-width="1080" data-height="1920"><div id="t">Xin chào</div></div>
<script>VideoScene.define({ duration: 4, fps: 30, width: 1080, height: 1920, render(t) { document.getElementById('t').style.transform = 'translateY(' + (-40 * t) + 'px)'; } });</script>
</body></html>`;
const GEN_REPLY = '```json\n{"tieu_de":"Xin chào"}\n```\n\n```html\n' + SCENE + '\n```';
const REVIEW_REPLY = '1. Chữ rõ: có\n2. Không tràn: có\nKẾT LUẬN: OK';
const REWRITE_REPLY = '<kich_ban>\ntieu_de: Tiết kiệm 2 triệu mỗi tháng\n</kich_ban>\n<ghi_chu>\n- rút gọn tiêu đề\n</ghi_chu>';
const replyFor = (text) => (/Việc của mày bây giờ: DUYỆT/.test(text) ? REVIEW_REPLY : /<kich_ban>/.test(text) ? REWRITE_REPLY : /Reply with just: OK/.test(text) ? 'OK' : GEN_REPLY);

// ---------- fake server ----------
const seen = []; // { kind, path, model, hasImage, contentType, maxTokens, auth }
const readJSON = (req) => new Promise((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } }); });
const jsonRes = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const OAI_MODELS = new Set(['auto', 'free-router', 'mock-gen', 'mock-review', 'mock-rewrite', 'slow-model', 'cap-model', 'mct-model', 'cap-hard', 'flaky429']);
const OAI_KEYS = new Set([K.fl, K.oai]); // valid keys: FreeLLMAPI and Custom (one key per provider)
let flaky = 0; // flaky429 call count
const evilSeen = []; // redirect target host: must never receive the key
const CMP_MODELS = new Set(['cmp-gen', 'cmp-review']);
const textOfBlocks = (content) => (typeof content === 'string' ? content : (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));

const mock = http.createServer(async (req, res) => {
  const body = req.method === 'POST' ? await readJSON(req) : null;
  const url = req.url.split('?')[0];
  // --- 307 redirect to another host (the "evil" server): the key must not follow ---
  if (url.startsWith('/redir/')) {
    res.writeHead(307, { location: `${EVIL}${url.slice('/redir'.length)}` });
    return res.end();
  }
  // --- OpenAI-compatible (FreeLLMAPI, custom, ...) ---
  if (url.startsWith('/v1/chat/completions') || url.startsWith('/wrong/chat/completions')) {
    if (url.startsWith('/wrong')) return jsonRes(res, 404, { error: { message: 'Not Found' } });
    const auth = req.headers.authorization || '';
    const bearerKey = (auth.match(/^Bearer (.*)$/) || [])[1] || '';
    const msg = body?.messages?.[0]?.content;
    seen.push({ kind: 'oai', path: url, model: body?.model, hasImage: Array.isArray(msg) && msg.some((p) => p.type === 'image_url' && /^data:image\/jpeg;base64,/.test(p.image_url?.url || '')), contentType: Array.isArray(msg) ? 'array' : typeof msg, maxTokens: body?.max_tokens, maxCompletion: body?.max_completion_tokens, auth: OAI_KEYS.has(bearerKey), hasAuth: !!auth });
    if (!OAI_KEYS.has(bearerKey)) return jsonRes(res, 401, { error: { message: 'Incorrect API key provided: ' + auth.slice(7, 20) + '…', type: 'invalid_request_error' } });
    if (!OAI_MODELS.has(body?.model)) return jsonRes(res, 404, { error: { message: `The model \`${body?.model}\` does not exist` } });
    if (body.model === 'slow-model') await sleep(3000);
    // output token cap 8192 (DeepSeek/vLLM style)
    if (body.model === 'cap-model' && body.max_tokens > 8192) return jsonRes(res, 400, { error: { message: `Invalid max_tokens value, the valid range of max_tokens is [1, 8192]`, type: 'invalid_request_error' } });
    // model only accepts max_completion_tokens (OpenAI o-series style)
    if (body.model === 'mct-model' && 'max_tokens' in body) return jsonRes(res, 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error' } });
    if (body.model === 'cap-hard') return jsonRes(res, 400, { error: { message: `This model's maximum output tokens is 100, you requested ${body.max_tokens}`, type: 'invalid_request_error' } });
    if (body.model === 'flaky429' && flaky++ === 0) return jsonRes(res, 200, { error: { code: 429, message: 'Provider returned error: rate limited upstream' } });
    const text = Array.isArray(msg) ? msg.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : String(msg || '');
    return jsonRes(res, 200, { id: 'c1', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: replyFor(text) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1200, completion_tokens: 800, total_tokens: 2000 } });
  }
  // --- Anthropic-compatible (/anthropic/v1/messages) ---
  if (url === '/anthropic/v1/messages') {
    const xk = req.headers['x-api-key'] === K.cmp; const bearer = req.headers.authorization === `Bearer ${K.cmp}`;
    const hasImage = Array.isArray(body?.messages?.[0]?.content) && body.messages[0].content.some((b) => b.type === 'image');
    seen.push({ kind: 'cmp', path: url, model: body?.model, hasImage, stream: !!body?.stream, auth: xk || bearer, xk, bearer, customHdr: 'x-secret-hdr' in req.headers, maxTokens: body?.max_tokens });
    if (!xk && !bearer) return jsonRes(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    if (body?.model === 'cmp-cap' && body.max_tokens > 4096) return jsonRes(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: `max_tokens: ${body.max_tokens} > 4096, which is the maximum allowed number of output tokens for cmp-cap` } });
    if (!CMP_MODELS.has(body?.model) && body?.model !== 'cmp-cap') return jsonRes(res, 404, { type: 'error', error: { type: 'not_found_error', message: `model: ${body?.model}` } });
    const text = replyFor(textOfBlocks(body.messages[0].content));
    const usage = { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    if (!body.stream) return jsonRes(res, 200, { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    for (let i = 0; i < text.length; i += 400) ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 400) } });
    ev('content_block_stop', { index: 0 });
    ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 500 } });
    ev('message_stop', {});
    return res.end();
  }
  jsonRes(res, 404, { error: 'no' });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const MP = mock.address().port;
const MOCK = `http://127.0.0.1:${MP}`;
// redirect target host (different origin): records every header received
const evil = http.createServer((req, res) => { evilSeen.push({ url: req.url, headers: JSON.stringify(req.headers) }); jsonRes(res, 200, { ok: true }); });
await new Promise((r) => evil.listen(0, 'localhost', r));
const EVIL = `http://localhost:${evil.address().port}`;

// a closed port (cannot connect)
const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r)); const DEAD = dead.address().port; await new Promise((r) => dead.close(r));

const envStamp = () => { try { const st = fs.statSync(path.join(ROOT, '.env')); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; } };
const ENV_BEFORE = envStamp();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-llm-'));
const lrHome = path.join(tmp, 'whynotfree');
process.env.WHYNOTFREE_HOME = lrHome;
process.env.REVIEW_ROUNDS = '1';
// Settings from the outside environment (the test machine) must not affect the result: delete every LLM_* / engine variable.
for (const k of ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_BASE_URL', 'LLM_GEN_MODEL', 'LLM_REVIEW_MODEL', 'LLM_REWRITE_MODEL', 'LLM_KIND', 'LLM_MAX_TOKENS', 'LLM_PRICE_IN', 'LLM_PRICE_OUT', 'LLM_VISION', 'REWRITE_ENGINE', 'OPENCODE_MODEL', 'REWRITE_OPENCODE_MODEL']) delete process.env[k];
// Fake OpenCode (never runs the real OpenCode on the machine): Windows = a .cmd calling .js, other platforms = an sh script.
const fakeOpencode = path.join(tmp, process.platform === 'win32' ? 'fake-opencode.cmd' : 'fake-opencode');
if (process.platform === 'win32') {
  fs.writeFileSync(path.join(tmp, 'fake-opencode.js'), "console.log('9.9.9');\n");
  fs.writeFileSync(fakeOpencode, '@echo off\r\nnode "%~dp0\\fake-opencode.js" %*\r\n');
} else {
  fs.writeFileSync(fakeOpencode, '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
}
process.env.OPENCODE_BIN = fakeOpencode;

const L = await import('../../generator/llm.mjs');
const { runApi } = await import('../../generator/api.mjs');
const { rewriteScript, resolveRewriteEngine } = await import('../../generator/rewrite.mjs');
const { resolveMode } = await import('../../generator/jobs.mjs');
const allOut = []; // every string produced, to check for key leaks
const keep = (x) => { allOut.push(typeof x === 'string' ? x : JSON.stringify(x)); return x; };

async function build(label) {
  const dir = path.join(tmp, 'job-' + label); fs.mkdirSync(dir, { recursive: true });
  const logs = [];
  const r = await runApi({ id: 'x-' + label, templateId: '009', model: { id: 'mock-gen' } }, dir, 'Test scene build: text "Xin chào".', (l) => logs.push(l));
  keep(r); keep(logs.join('\n'));
  return { r, dir, logs };
}
const REWRITE_IN = { templateId: '009', content: 'Mỗi tháng để dành 2 triệu, lãi giả định 6%/năm. Kênh: WhynotFree.', durationS: 8, engine: 'api' };

// ===== A. default Claude =====
const def = L.providerConfig();
ok(L.activeProviderId() === 'anthropic' && def.kind === 'anthropic', 'A: nothing configured → Claude is the default (Anthropic)');
ok(def.baseURL === 'https://api.anthropic.com' && def.local === false && def.origin === null, 'A: default Base URL https://api.anthropic.com', def.baseURL);
ok(def.models.gen === 'claude-haiku-5-5' && def.models.review === 'claude-opus-5-5' && def.models.rewrite === 'claude-haiku-5-5' && def.maxTokens === null, 'A: default models of the Anthropic engine', JSON.stringify({ models: def.models, maxTokens: def.maxTokens }));
ok(L.missingFor(def).join(',') === 'key', 'A: local host but keyRequired preset → still missing a key', JSON.stringify(L.missingFor(def)));
ok(L.missingFor({ ...def, key: 'k-12345678' }).length === 0 && L.llmReady() === false, 'A: only complete with a key; without one the API is not ready');
ok(resolveMode('auto') === 'opencode' && resolveRewriteEngine() === 'opencode', 'A: no key, OpenCode present → Auto = OpenCode');
const sA = L.saveProvider({ provider: 'freellmapi', baseURL: `${MOCK}/v1`, models: { gen: 'auto' }, key: K.fl });
keep(sA);
ok(sA.keySaved && L.activeProviderId() === 'freellmapi' && L.providerConfig().keySource === 'app', 'A: saves the FreeLLMAPI key in the app (WHYNOTFREE_HOME)');
ok(resolveMode('auto') === 'api' && resolveRewriteEngine() === 'api', 'A: FreeLLMAPI key present → Auto = api');
seen.length = 0;
const ra = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(ra.script) && ra.engine === 'api', 'A: rewrites the script via FreeLLMAPI', JSON.stringify(ra));
ok(seen.length === 1 && seen[0].kind === 'oai' && seen[0].auth && seen[0].model === 'auto' && seen[0].path === '/v1/chat/completions', 'A: sends POST /v1/chat/completions, Bearer, default model auto', JSON.stringify(seen));
ok(ra.usage.costUSD === null && ra.usage.provider === `127.0.0.1:${MP}`, 'A: no price entered → cost unknown, provider = the host in use', JSON.stringify(ra.usage));
const tA = keep(await L.testConnection({ provider: 'freellmapi' }));
ok(tA.ok && tA.code === 'ok' && tA.model === 'auto', 'A: test FreeLLMAPI connection (fake server) OK', JSON.stringify(tA));
const tA401 = keep(await L.testConnection({ provider: 'freellmapi', key: 'sk-wrong-key-1234567890' }));
ok(!tA401.ok && tA401.code === 'invalid' && tA401.status === 401 && !tA401.message.includes('sk-wrong-key-1234567890'), 'A: wrong FreeLLMAPI key → invalid 401, error message contains no key', JSON.stringify(tA401));

// ===== B. OpenAI-compatible =====
const sB = L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1/`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'mock-rewrite' }, vision: true, key: K.oai });
keep(sB);
ok(sB.keySaved && L.activeProviderId() === 'custom' && L.providerConfig().kind === 'openai-compatible' && L.providerConfig().baseURL === `${MOCK}/v1`, 'B: saves a custom OpenAI-compatible provider, trailing "/" stripped from the base URL', JSON.stringify(L.publicLlm().providers.find((p) => p.id === 'custom')));
ok(resolveMode('auto') === 'api', 'B: Auto mode = api via the new provider');
seen.length = 0;
const b = await build('oai');
ok(b.r.ok === true && fs.existsSync(path.join(b.dir, 'scene', 'index.html')) && fs.existsSync(path.join(b.dir, 'preview.jpg')), 'B: scene build OK (generate + preview)', JSON.stringify(b.r).slice(0, 300) + ' | ' + b.logs.slice(-3).join(' | '));
const bGen = seen.find((x) => x.model === 'mock-gen'); const bRev = seen.find((x) => x.model === 'mock-review');
ok(bGen && bGen.auth && bGen.maxTokens === 32000, 'B: generation calls the "build scene" model, correct Bearer, max_tokens at the preset default cap (32000, not 64000)', JSON.stringify(seen));
ok(bRev && bRev.hasImage && bRev.contentType === 'array', 'B: review round sends the preview image as image_url data:image/jpeg;base64', JSON.stringify(seen));
ok(b.r.usage.costUSD === null && b.r.usage.inputTokens > 0 && b.r.usage.provider, 'B: no price entered → cost null ("unknown"), never guessed from Opus pricing', JSON.stringify(b.r.usage));
ok(b.logs.some((l) => /cost unknown/.test(l)), 'B: log says "cost unknown"');
seen.length = 0;
const rb = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(rb.script) && seen[0]?.model === 'mock-rewrite' && seen[0].contentType === 'string', 'B: rewrites the script via OpenAI-compatible (rewrite model, text-only content sent as a string)', JSON.stringify({ rb, seen }));
// user-entered price
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'mock-rewrite' }, price: { in: '2', out: '8' } });
const rb2 = keep(await rewriteScript(REWRITE_IN));
ok(Math.abs(rb2.usage.costUSD - (1200 * 2 + 800 * 8) / 1e6) < 1e-9, 'B: price per $/1M set → cost computed from it', JSON.stringify(rb2.usage));
ok(L.providerConfig().keySource === 'app', 'B: saving settings without a key (same host) → old key kept');
// model does not accept images → drop the image, send text only
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review' }, vision: false });
seen.length = 0;
const bNoVis = await build('oai-novision');
ok(bNoVis.r.ok && seen.every((x) => !x.hasImage && x.contentType === 'string'), 'B: "Model accepts images" off → no image sent, content is a string', JSON.stringify(seen));

// ===== C. Anthropic-compatible =====
L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/anthropic`, models: { gen: 'cmp-gen', review: 'cmp-review' }, key: K.cmp });
seen.length = 0;
process.env.ANTHROPIC_CUSTOM_HEADERS = 'X-Secret-Hdr: khong-duoc-gui'; // custom header for the official Anthropic API: must not go to a custom host
const c = await build('cmp');
delete process.env.ANTHROPIC_CUSTOM_HEADERS;
ok(seen.length >= 1 && seen.every((x) => !x.customHdr), 'C: ANTHROPIC_CUSTOM_HEADERS is not sent to a custom host', JSON.stringify(seen));
ok(c.r.ok === true && fs.existsSync(path.join(c.dir, 'preview.jpg')), 'C: scene build OK via Anthropic-compatible (SSE stream)', JSON.stringify(c.r).slice(0, 300) + ' | ' + c.logs.slice(-3).join(' | '));
ok(seen.length >= 2 && seen.every((x) => x.kind === 'cmp' && !x.xk && x.bearer && x.stream), 'C: sends to <base>/v1/messages, only Authorization: Bearer (redundant x-api-key dropped), stream', JSON.stringify(seen));
ok(seen.some((x) => x.model === 'cmp-review' && x.hasImage), 'C: review round sends the image as an image block (Anthropic)');
seen.length = 0;
const rc = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(rc.script) && seen[0]?.model === 'cmp-gen' && rc.usage.costUSD === null, 'C: rewrites the script (no rewrite model → use the generation model), cost unknown', JSON.stringify({ usage: rc.usage, seen }));

// ===== D. Test connection + plain-language errors =====
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: K.oai });
const tOk = keep(await L.testConnection({ provider: 'custom' }));
ok(tOk.ok && tOk.code === 'ok' && tOk.model === 'mock-gen', 'D: test connection OK', JSON.stringify(tOk));
const t401 = keep(await L.testConnection({ provider: 'custom', key: 'sk-wrong-key-1234567890' }));
ok(!t401.ok && t401.code === 'invalid' && t401.status === 401 && /401/.test(t401.message) && !t401.message.includes('sk-wrong-key-1234567890'), 'D: wrong key → invalid 401, error message contains no key', JSON.stringify(t401));
const t404 = keep(await L.testConnection({ provider: 'custom', baseURL: `${MOCK}/wrong` }));
ok(!t404.ok && t404.code === 'not_found' && /Base URL/.test(t404.message), 'D: wrong API path (same host, saved key used) → not_found 404, suggests checking the Base URL', JSON.stringify(t404));
seen.length = 0;
const tOther = keep(await L.testConnection({ provider: 'custom', baseURL: `http://localhost:${MP}/v1` }));
ok(!tOther.ok && tOther.code === 'invalid' && seen.length === 1 && seen[0].hasAuth === false, 'D: testing another host (localhost) without pasting a key → does NOT send the saved key', JSON.stringify({ tOther, seen }));
const tOther2 = keep(await L.testConnection({ provider: 'custom', baseURL: 'https://api.example-other.invalid/v1' }));
ok(!tOther2.ok && tOther2.code === 'missing_key', 'D: outside host, different origin, no key pasted → missing_key (no network call)', JSON.stringify(tOther2));
const tModel = keep(await L.testConnection({ provider: 'custom', model: 'khong-co-model' }));
ok(!tModel.ok && tModel.code === 'model' && /khong-co-model/.test(tModel.message), 'D: wrong model → code model, names the model', JSON.stringify(tModel));
const tSlow = keep(await L.testConnection({ provider: 'custom', model: 'slow-model' }, { timeoutMs: 800 }));
ok(!tSlow.ok && tSlow.code === 'timeout', 'D: past the deadline → timeout', JSON.stringify(tSlow));
const tDead = keep(await L.testConnection({ provider: 'custom', baseURL: `http://127.0.0.1:${DEAD}/v1`, key: K.oai }));
ok(!tDead.ok && tDead.code === 'network', 'D: port not listening → network', JSON.stringify(tDead));
const tHttp = keep(await L.testConnection({ provider: 'custom', baseURL: 'http://example.com/v1', key: K.oai }));
ok(!tHttp.ok && tHttp.code === 'bad_url' && /localhost/.test(tHttp.message), 'D: http:// to an outside machine → blocked', JSON.stringify(tHttp));
let thrown = null; try { L.validateBaseURL('ftp://x.example/v1'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: ftp:// blocked');
thrown = null; try { L.validateBaseURL('https://user:pass@x.example/v1'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: URL with user:pass blocked');
thrown = null; try { L.validateBaseURL('https://x.example/v1?key=abc'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: URL with ?query blocked');
ok(L.validateBaseURL('http://localhost:11434/v1').local && L.validateBaseURL('http://127.0.0.1:1234/v1').local && L.validateBaseURL('http://[::1]:1234/v1').local, 'D: http://localhost / 127.0.0.1 / [::1] allowed');
// runApi gets 401 from another provider → authError + message naming the provider
L.saveProvider({ provider: 'openrouter', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: 'sk-or-v1-definitelyWRONGkey000000000' });
const b401 = await build('oai-401');
ok(b401.r.ok === false && b401.r.authError === true && b401.r.error.includes(`127.0.0.1:${MP}`) && !/OpenRouter/.test(b401.r.error) && /Machine check/.test(b401.r.error), 'D: scene build with a wrong key → authError, message names the real host (an OpenRouter preset pointing elsewhere is not impersonated) + "Machine check"', JSON.stringify(b401.r));
ok(L.llmKnownRejected() === true, 'D: key got 401 during the build → recorded (Auto will switch to OpenCode if available)');

// ===== E. Keys =====
const credTxt = fs.readFileSync(path.join(lrHome, 'credentials.json'), 'utf8');
ok(credTxt.includes(K.oai) && credTxt.includes(K.fl) && credTxt.includes(K.cmp) === false, 'E: each provider keeps its own key, a new key replaces the old one for the same provider, stored in WHYNOTFREE_HOME/credentials.json');
const pub = JSON.stringify(L.publicLlm());
ok(!leaks(pub) && !pub.includes('definitelyWRONG') && /…bbB2/.test(pub), 'E: publicLlm has no key, only the last 4 characters');
// change the base URL to another host without pasting a new key → old key dropped
const moved = L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `http://localhost:${MP}/v1`, models: { gen: 'mock-gen' } });
ok(moved.keyCleared === true && !L.providerConfig('custom').key && !fs.readFileSync(path.join(lrHome, 'credentials.json'), 'utf8').includes(K.oai), 'E: Base URL changed to another host → old key deleted, never sent to the new host', JSON.stringify(moved));
// one provider's key is never used for another
ok(L.providerConfig('deepseek').key === '' && L.providerConfig('gemini').key === '', 'E: provider with no key pasted → never borrows another provider\'s key');
if (process.platform === 'win32') {
  const ic = spawnSync('icacls', [path.join(lrHome, 'credentials.json')], { encoding: 'utf8', windowsHide: true });
  ok(ic.status === 0 && !/\(I\)/.test(ic.stdout) && !/Everyone|BUILTIN\\Users|Authenticated Users/i.test(ic.stdout), 'E: key file: only the user (+SYSTEM) has access', ic.stdout);
}
// LLM_API_KEY from the environment: usable, but removed from process.env (never leaks into child processes)
const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const L = await import(${JSON.stringify(new URL('../../generator/llm.mjs', import.meta.url).href)});
  const c = L.providerConfig();
  console.log(JSON.stringify({ id: c.id, src: c.keySource, has: c.key === process.argv[1], gone: process.env.LLM_API_KEY === undefined, base: c.baseURL, gen: c.models.gen, review: c.models.review, price: c.price, pub: L.publicLlm() }));
`, K.env], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, WHYNOTFREE_HOME: path.join(tmp, 'empty-home'), LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env, LLM_GEN_MODEL: 'deepseek-v4-pro', LLM_PRICE_IN: '0.5', LLM_PRICE_OUT: '2' } });
let cj = null; try { cj = JSON.parse(child.stdout.trim().split('\n').pop()); } catch { /* error */ }
ok(cj && cj.id === 'deepseek' && cj.src === 'env' && cj.has && cj.gone && cj.base === 'https://api.deepseek.com' && cj.gen === 'deepseek-v4-pro' && cj.review === 'deepseek-v4-pro' && cj.price?.in === 0.5, 'E: .env LLM_PROVIDER/LLM_API_KEY/LLM_GEN_MODEL/LLM_PRICE_* work; LLM_API_KEY is removed from process.env', child.stdout + child.stderr);
ok(cj && !leaks(JSON.stringify(cj.pub)), 'E: publicLlm contains no key from env');

// ===== G. Post-QA / security-review fixes (one case per Block/Heavy bug) =====
// runs a child process WITHOUT blocking the event loop (the fake server can still answer)
function runChild(code, args, env) {
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, ['--input-type=module', '-e', code, ...args], { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true });
    let out = ''; ch.stdout.on('data', (d) => { out += d; }); ch.stderr.on('data', (d) => { out += d; });
    ch.on('close', () => { let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch { /* error */ } resolve({ j, out }); });
  });
}
const LLM_URL = JSON.stringify(new URL('../../generator/llm.mjs', import.meta.url).href);

// G1 (Block 1). LLM_API_KEY is only used when the current origin == origin of (LLM_BASE_URL || preset base)
{
  const home = path.join(tmp, 'g1-home');
  seen.length = 0;
  const { j, out } = await runChild(`
    const L = await import(${LLM_URL});
    L.saveProvider({ provider: 'deepseek', baseURL: process.argv[1] + '/v1', models: { gen: 'mock-gen' } }); // change the base URL in the app, do NOT paste a key
    const c = L.providerConfig('deepseek');
    const p = L.publicLlm().providers.find((x) => x.id === 'deepseek');
    const t = await L.testConnection({ provider: 'deepseek' });
    console.log(JSON.stringify({ key: c.key, other: c.keyOtherHost, label: c.label, pubOther: p.keyOtherHost, pubLabel: p.label, code: t.code }));
  `, [MOCK], { WHYNOTFREE_HOME: home, LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env });
  ok(j && j.key === '' && j.other === true && j.pubOther === true, 'G1: deepseek base URL changed to another host → does NOT use LLM_API_KEY, keyOtherHost=true', out);
  ok(j && j.label === `127.0.0.1:${MP}` && j.pubLabel === j.label, 'G1: preset points to another host → label shows the host instead of "DeepSeek"', out);
  ok(j && j.code === 'invalid' && seen.length === 1 && seen.every((x) => !x.hasAuth), 'G1: test connection to an unknown host (localhost, no key needed) → sent WITHOUT the env key, server returns 401', JSON.stringify({ code: j?.code, seen }));
  const same = await runChild(`
    const L = await import(${LLM_URL});
    const c = L.providerConfig('deepseek');
    console.log(JSON.stringify({ has: c.key === process.argv[1], src: c.keySource, other: c.keyOtherHost }));
  `, [K.env], { WHYNOTFREE_HOME: path.join(tmp, 'g1b-home'), LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env, LLM_BASE_URL: 'https://api.deepseek.com/' });
  ok(same.j && same.j.has && same.j.src === 'env' && !same.j.other, 'G1: same origin (LLM_BASE_URL = preset base) → env key still usable', same.out);
}

// G2 (Block 2). Provider ids checked with Object.hasOwn: 'constructor', '__proto__'
{
  ok(!L.isProvider('constructor') && !L.isProvider('__proto__') && !L.isProvider('toString') && L.isProvider('custom'), 'G2: isProvider blocks constructor/__proto__/toString');
  let e1 = null; try { L.saveProvider({ provider: 'constructor', baseURL: 'https://x.example/v1', models: { gen: 'a' } }); } catch (e) { e1 = e; }
  let e2 = null; try { L.saveProvider({ provider: '__proto__', baseURL: 'https://x.example/v1', models: { gen: 'a' } }); } catch (e) { e2 = e; }
  ok(e1?.code === 'bad_provider' && e2?.code === 'bad_provider', 'G2: saveProvider("constructor"/"__proto__") → bad_provider', `${e1?.code} ${e2?.code}`);
  ok(L.providerConfig('constructor').id === 'anthropic' && L.providerConfig('__proto__').id === 'anthropic', 'G2: providerConfig with an unknown id → anthropic');
  const home = path.join(tmp, 'g2-home'); fs.mkdirSync(home, { recursive: true });
  for (const bad of ['constructor', '__proto__']) {
    fs.writeFileSync(path.join(home, 'credentials.json'), `{"llm":{"active":"${bad}","providers":{"${bad}":{"baseURL":"https://x.example/v1"}}}}`);
    const r = await runChild(`
      const L = await import(${LLM_URL});
      const pub = L.publicLlm();
      console.log(JSON.stringify({ active: L.activeProviderId(), kind: L.providerConfig().kind, pubActive: pub.active }));
    `, [], { WHYNOTFREE_HOME: home, LLM_PROVIDER: '' });
    ok(r.j && r.j.active === 'anthropic' && r.j.kind === 'anthropic' && r.j.pubActive === 'anthropic', `G2: credentials with active="${bad}" → falls back to anthropic, no error`, r.out);
  }
}

// G3 (Block 3). corrupt credentials.json: moved to .corrupt-<ts>, never overwrites the keys, reported to the UI
{
  const home = path.join(tmp, 'g3-home'); fs.mkdirSync(home, { recursive: true });
  const broken = '{"apiKey":"sk-old-OLDKEYmustSURVIVE000000000000000000-xx", "llm": {  <<broken';
  fs.writeFileSync(path.join(home, 'credentials.json'), broken);
  const r = await runChild(`
    const L = await import(${LLM_URL});
    const s = L.saveProvider({ provider: 'custom', baseURL: 'https://api.example-g3.invalid/v1', models: { gen: 'm' }, key: 'sk-g3-newkey-000000000000' });
    console.log(JSON.stringify({ saved: s.keySaved, corrupt: L.publicLlm().credCorrupt }));
  `, [], { WHYNOTFREE_HOME: home });
  const files = fs.readdirSync(home);
  const moved = files.find((f) => /^credentials\.json\.corrupt-/.test(f));
  ok(moved && fs.readFileSync(path.join(home, moved), 'utf8') === broken, 'G3: the corrupt file is moved intact to credentials.json.corrupt-<ts>', JSON.stringify(files) + r.out);
  ok(r.j && r.j.saved && r.j.corrupt && r.j.corrupt.file === moved, 'G3: publicLlm().credCorrupt reports the moved file name (UI shows a warning)', r.out);
  ok(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8').includes('sk-g3-newkey'), 'G3: the next save writes to a new file (never reads/overwrites the corrupt one)');
}

// G4 (Block 4). 307 redirect to another host: not followed, target host receives no key
{
  L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/redir/anthropic`, models: { gen: 'cmp-gen' }, key: K.cmp });
  evilSeen.length = 0;
  const t = keep(await L.testConnection({ provider: 'custom' }));
  const llm = L.createLLM({ maxRetries: 2 });
  let e = null; try { await llm.message({ model: 'cmp-gen', maxTokens: 64000, content: 'hi', stream: true }); } catch (x) { e = x; }
  keep(e?.message || '');
  ok(!t.ok && t.code === 'redirect' && e?.code === 'redirect', 'G4: Anthropic-compatible gets 307 → redirect error (test connection + real build, stream)', JSON.stringify({ t, e: e?.code }));
  ok(evilSeen.length === 0, 'G4: the 307 target host receives no request at all (no key)', JSON.stringify(evilSeen));
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/redir/v1`, models: { gen: 'mock-gen' }, key: K.oai });
  const t2 = keep(await L.testConnection({ provider: 'custom' }));
  ok(!t2.ok && t2.code === 'redirect' && evilSeen.length === 0, 'G4: OpenAI-compatible gets 307 → redirect, target host receives no key', JSON.stringify({ t2, evilSeen }));
}

// G5 (Heavy 5). max_tokens: lower the cap then retry; switch to max_completion_tokens; separate max_tokens errors from model errors
{
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'cap-model' }, key: K.oai });
  const llm = L.createLLM();
  seen.length = 0;
  const r1 = await llm.message({ model: 'cap-model', maxTokens: 64000, content: 'Reply with just: OK' });
  const caps = seen.filter((x) => x.model === 'cap-model').map((x) => x.maxTokens);
  ok(L.textOf(r1) === 'OK' && caps[0] === 32000 && caps[caps.length - 1] === 8192, 'G5: 400 "max_tokens [1, 8192]" → lowered to 8192 then retried successfully', JSON.stringify(caps));
  seen.length = 0;
  await llm.message({ model: 'cap-model', maxTokens: 64000, content: 'Reply with just: OK' });
  ok(seen.length === 1 && seen[0].maxTokens === 8192, 'G5: the next call reuses the learned cap (1 request)', JSON.stringify(seen));
  seen.length = 0;
  const r2 = await llm.message({ model: 'mct-model', maxTokens: 64000, content: 'Reply with just: OK' });
  const last = seen[seen.length - 1];
  ok(L.textOf(r2) === 'OK' && last.maxTokens === undefined && last.maxCompletion > 0, 'G5: server demands max_completion_tokens → parameter switched, succeeds', JSON.stringify(seen));
  let e = null; try { await llm.message({ model: 'cap-hard', maxTokens: 64000, content: 'x' }); } catch (x) { e = x; }
  ok(e?.code === 'max_tokens' && /cap-hard/.test(e.message) && /Output token limit per call/.test(e.message), 'G5: "maximum output tokens" model error → code max_tokens (not mistaken for a model error)', `${e?.code} ${e?.message}`);
  L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/anthropic`, models: { gen: 'cmp-cap' }, key: K.cmp });
  seen.length = 0;
  const r3 = await L.createLLM().message({ model: 'cmp-cap', maxTokens: 64000, content: 'Reply with just: OK', stream: true });
  const ct = seen.filter((x) => x.model === 'cmp-cap').map((x) => x.maxTokens);
  ok(L.textOf(r3) === 'OK' && ct[ct.length - 1] === 4096, 'G5: Anthropic-compatible "max_tokens > 4096" → lowered to 4096, succeeds', JSON.stringify(ct));
}

// Minor: 200 with {error:{code:429}} → retry; https to a private IP blocked on test; only 1 price field → bad_price; tests all 3 models
{
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'flaky429' }, key: K.oai });
  flaky = 0;
  const r = await L.createLLM({ maxRetries: 2 }).message({ model: 'flaky429', maxTokens: 100, content: 'Reply with just: OK' });
  ok(L.textOf(r) === 'OK' && flaky === 2, 'Minor: 200 with {error:{code:429}} → retried then succeeds', `flaky=${flaky}`);
  const tp = await L.testConnection({ provider: 'custom', baseURL: 'https://192.168.1.20/v1', key: K.oai });
  const tp2 = await L.testConnection({ provider: 'custom', baseURL: 'https://169.254.169.254/v1', key: K.oai });
  ok(tp.code === 'private_host' && tp2.code === 'private_host', 'Minor: https test connection to 192.168.x / 169.254.x blocked', `${tp.code} ${tp2.code}`);
  let e = null; try { L.saveProvider({ provider: 'custom', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, price: { in: '2', out: '' } }); } catch (x) { e = x; }
  ok(e?.code === 'bad_price', 'Minor: only 1 price field entered → bad_price error', e?.code);
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'khong-co-model' }, key: K.oai });
  seen.length = 0;
  const t3 = await L.testConnection({ provider: 'custom' });
  ok(!t3.ok && t3.code === 'model' && t3.model === 'khong-co-model' && seen.map((x) => x.model).join(',') === 'mock-gen,mock-review,khong-co-model', 'Minor: test connection checks all 3 models (generate / review / rewrite)', JSON.stringify({ t3, seen: seen.map((x) => x.model) }));
}

// ===== F. Server =====
const env = { ...process.env, PORT: String(PORT), WHYNOTFREE_SKIP_UPDATE: '1', WHYNOTFREE_HOME: path.join(tmp, 'srv-home'), ANTHROPIC_API_KEY: '', OPENCODE_BIN: fakeOpencode };
const srv = spawn(process.execPath, ['server/server.mjs'], { cwd: ROOT, env, windowsHide: true });
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (x) => { s += x; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* not JSON */ } resolve({ status: res.statusCode, text: s, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
try {
  for (let i = 0; i < 60; i++) { try { if ((await req('GET', '/api/version')).status === 200) break; } catch { /* not up yet */ } await sleep(500); }
  const d0 = await req('GET', '/api/doctor');
  const llmItem = d0.json?.items?.find((i) => i.id === 'llm');
  const ai0 = d0.json?.items?.find((i) => i.id === 'ai');
  const oc0 = d0.json?.items?.find((i) => i.id === 'opencode');
  ok(d0.status === 200 && llmItem?.status === 'warn' && d0.json.llm?.active === 'anthropic' && d0.json.llm.providers.length === 7, 'F: GET /api/doctor has an llm item (default Claude, no key = warning) + 7 providers', JSON.stringify(llmItem));
  ok(ai0?.status === 'ok' && ai0.value === 'opencode' && oc0?.installed === true && oc0.value === '9.9.9', 'F: AI scene-building item passes thanks to OpenCode (fake), no key needed', JSON.stringify({ ai0, oc0 }));
  const evil = await req('POST', '/api/doctor/llm', { provider: 'custom', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: K.oai }, { Origin: 'https://evil.example' });
  ok(evil.status === 403, 'F: unknown Origin → 403, nothing saved', evil.status);
  const badUrl = await req('POST', '/api/doctor/llm', { provider: 'custom', baseURL: 'http://evil.example/v1', models: { gen: 'mock-gen' } });
  ok(badUrl.status === 400 && badUrl.json?.code === 'bad_url', 'F: http:// to an outside machine → 400 bad_url', badUrl.text);
  await sleep(900);
  const proto = await req('POST', '/api/doctor/llm', { provider: '__proto__', baseURL: 'https://x.example/v1', models: { gen: 'a' } });
  ok(proto.status === 400 && proto.json?.code === 'bad_provider', 'G2: server POST provider "__proto__" → 400 bad_provider', proto.text);
  await sleep(900);
  const sv = await req('POST', '/api/doctor/llm', { provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: '', rewrite: '' }, price: { in: '', out: '' }, vision: true, maxTokens: '', key: K.oai });
  ok(sv.status === 200 && sv.json.keySaved && sv.json.llm.active === 'custom' && !leaks(sv.text), 'F: POST /api/doctor/llm saves + selects it, response contains no key', sv.text.slice(0, 300));
  await sleep(900);
  const ts = await req('POST', '/api/doctor/llm/test', { provider: 'custom' });
  ok(ts.status === 200 && ts.json.result?.ok === true && !leaks(ts.text), 'F: POST /api/doctor/llm/test → connects', ts.text.slice(0, 300));
  await sleep(900);
  const tsBad = await req('POST', '/api/doctor/llm/test', { provider: 'custom', model: 'nope-model' });
  ok(tsBad.json?.result?.code === 'model', 'F: wrong model test → code model', tsBad.text.slice(0, 300));
  const cfg = await req('GET', '/api/config');
  ok(cfg.json?.apiAvailable === true && cfg.json.apiProvider === 'custom' && cfg.json.autoResolves === 'api', 'F: /api/config sees the new provider right away', cfg.text);
  const d1 = await req('GET', '/api/doctor');
  const ai1 = d1.json?.items?.find((i) => i.id === 'ai'); const llm1 = d1.json?.items?.find((i) => i.id === 'llm');
  ok(ai1?.status === 'ok' && ai1.value === 'api' && llm1?.status === 'ok' && !leaks(d1.text), 'F: AI scene building passes via the new provider; llm item = OK; no key leaked', JSON.stringify({ ai1, llm1 }));
  await sleep(900);
  const rm = await req('DELETE', '/api/doctor/llm/key', { provider: 'custom' });
  ok(rm.status === 200 && rm.json.removed === true && rm.json.llm.providers.find((p) => p.id === 'custom').hasKey === false, 'F: DELETE /api/doctor/llm/key deletes the key', rm.text.slice(0, 200));
  await sleep(900);
  const back = await req('POST', '/api/doctor/llm', { provider: 'freellmapi' });
  ok(back.status === 200 && back.json.llm.active === 'freellmapi', 'F: switch back to FreeLLMAPI');
  const d2 = await req('GET', '/api/doctor');
  ok(d2.json?.items?.find((i) => i.id === 'ai')?.value === 'opencode', 'F: FreeLLMAPI has no key → AI falls back to OpenCode', JSON.stringify(d2.json?.items?.find((i) => i.id === 'ai')));
  ok(!leaks(srvLog), 'F: server log contains no key');
  keep(srvLog);
} finally {
  srv.kill();
}

ok(!allOut.some(leaks), 'E: no result / error message / log contains the full key', allOut.filter(leaks).map((s) => s.slice(0, 120)).join(' || '));
ok(envStamp() === ENV_BEFORE, 'the repo .env is untouched (only mtime + size compared)');
mock.close(); evil.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

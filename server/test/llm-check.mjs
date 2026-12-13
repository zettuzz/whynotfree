#!/usr/bin/env node
// Kiểm nhà cung cấp AI bên thứ 3 (generator/llm.mjs) bằng máy chủ GIẢ chạy trên máy, không gọi mạng thật, không đụng .env:
//   A. FreeLLMAPI mặc định (OpenAI-compatible, router chạy trên máy): Base URL mặc định, preset keyRequired đòi khoá dù host local,
//      viết lại kịch bản qua POST /v1/chat/completions, thử kết nối
//   B. OpenAI-compatible tuỳ chỉnh (máy giả /v1/chat/completions): dựng cảnh (sinh + preview + 1 vòng soát có ảnh) + viết lại kịch bản
//   C. Anthropic-compatible (máy giả /anthropic/v1/messages, có stream SSE): dựng cảnh + viết lại kịch bản
//   D. Thử kết nối: 401 / 404 đường dẫn / model sai / hết giờ / không kết nối; URL chỉ http(s), http chỉ localhost
//   E. Khoá: mỗi nhà 1 khoá, đổi host thì bỏ khoá cũ, không response/log/lỗi nào chứa khoá, LLM_API_KEY không lọt sang tiến trình con
//   F. Server: POST/DELETE /api/doctor/llm*, chặn Origin lạ, GET /api/doctor có mục llm + mục AI dùng OpenCode, không lộ khoá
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

// ---------- cảnh hợp lệ tối thiểu (theo engine/AUTHORING.md) ----------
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

// ---------- máy chủ giả ----------
const seen = []; // { kind, path, model, hasImage, contentType, maxTokens, auth }
const readJSON = (req) => new Promise((resolve) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { resolve(JSON.parse(s)); } catch { resolve(null); } }); });
const jsonRes = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const OAI_MODELS = new Set(['auto', 'free-router', 'mock-gen', 'mock-review', 'mock-rewrite', 'slow-model', 'cap-model', 'mct-model', 'cap-hard', 'flaky429']);
const OAI_KEYS = new Set([K.fl, K.oai]); // khoá hợp lệ: FreeLLMAPI và Tuỳ chỉnh (mỗi nhà 1 khoá riêng)
let flaky = 0; // lượt gọi flaky429
const evilSeen = []; // host đích của chuyển hướng: không được nhận khoá
const CMP_MODELS = new Set(['cmp-gen', 'cmp-review']);
const textOfBlocks = (content) => (typeof content === 'string' ? content : (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'));

const mock = http.createServer(async (req, res) => {
  const body = req.method === 'POST' ? await readJSON(req) : null;
  const url = req.url.split('?')[0];
  // --- chuyển hướng 307 sang host khác (máy "evil"): khoá không được đi theo ---
  if (url.startsWith('/redir/')) {
    res.writeHead(307, { location: `${EVIL}${url.slice('/redir'.length)}` });
    return res.end();
  }
  // --- OpenAI-compatible (FreeLLMAPI, tuỳ chỉnh, ...) ---
  if (url.startsWith('/v1/chat/completions') || url.startsWith('/wrong/chat/completions')) {
    if (url.startsWith('/wrong')) return jsonRes(res, 404, { error: { message: 'Not Found' } });
    const auth = req.headers.authorization || '';
    const bearerKey = (auth.match(/^Bearer (.*)$/) || [])[1] || '';
    const msg = body?.messages?.[0]?.content;
    seen.push({ kind: 'oai', path: url, model: body?.model, hasImage: Array.isArray(msg) && msg.some((p) => p.type === 'image_url' && /^data:image\/jpeg;base64,/.test(p.image_url?.url || '')), contentType: Array.isArray(msg) ? 'array' : typeof msg, maxTokens: body?.max_tokens, maxCompletion: body?.max_completion_tokens, auth: OAI_KEYS.has(bearerKey), hasAuth: !!auth });
    if (!OAI_KEYS.has(bearerKey)) return jsonRes(res, 401, { error: { message: 'Incorrect API key provided: ' + auth.slice(7, 20) + '…', type: 'invalid_request_error' } });
    if (!OAI_MODELS.has(body?.model)) return jsonRes(res, 404, { error: { message: `The model \`${body?.model}\` does not exist` } });
    if (body.model === 'slow-model') await sleep(3000);
    // trần token ra 8192 (kiểu DeepSeek/vLLM)
    if (body.model === 'cap-model' && body.max_tokens > 8192) return jsonRes(res, 400, { error: { message: `Invalid max_tokens value, the valid range of max_tokens is [1, 8192]`, type: 'invalid_request_error' } });
    // model chỉ nhận max_completion_tokens (kiểu OpenAI o-series)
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
// host đích của chuyển hướng (origin khác): ghi lại mọi header nhận được
const evil = http.createServer((req, res) => { evilSeen.push({ url: req.url, headers: JSON.stringify(req.headers) }); jsonRes(res, 200, { ok: true }); });
await new Promise((r) => evil.listen(0, 'localhost', r));
const EVIL = `http://localhost:${evil.address().port}`;

// cổng đóng (không kết nối được)
const dead = http.createServer(); await new Promise((r) => dead.listen(0, '127.0.0.1', r)); const DEAD = dead.address().port; await new Promise((r) => dead.close(r));

const envStamp = () => { try { const st = fs.statSync(path.join(ROOT, '.env')); return `${st.mtimeMs}:${st.size}`; } catch { return 'none'; } };
const ENV_BEFORE = envStamp();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lumreels-llm-'));
const lrHome = path.join(tmp, 'lumreels');
process.env.LUMREELS_HOME = lrHome;
process.env.REVIEW_ROUNDS = '1';
// Cài đặt từ môi trường ngoài (máy chạy test) không được ảnh hưởng kết quả: xoá hết biến LLM_* / engine.
for (const k of ['LLM_PROVIDER', 'LLM_API_KEY', 'LLM_BASE_URL', 'LLM_GEN_MODEL', 'LLM_REVIEW_MODEL', 'LLM_REWRITE_MODEL', 'LLM_KIND', 'LLM_MAX_TOKENS', 'LLM_PRICE_IN', 'LLM_PRICE_OUT', 'LLM_VISION', 'REWRITE_ENGINE', 'OPENCODE_MODEL', 'REWRITE_OPENCODE_MODEL']) delete process.env[k];
// OpenCode giả (không chạy OpenCode thật trên máy): Windows = file .cmd gọi .js, nền khác = script sh.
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
const allOut = []; // mọi chuỗi trả ra để soát lộ khoá
const keep = (x) => { allOut.push(typeof x === 'string' ? x : JSON.stringify(x)); return x; };

async function build(label) {
  const dir = path.join(tmp, 'job-' + label); fs.mkdirSync(dir, { recursive: true });
  const logs = [];
  const r = await runApi({ id: 'x-' + label, templateId: '009', model: { id: 'mock-gen' } }, dir, 'Dựng cảnh thử: chữ "Xin chào".', (l) => logs.push(l));
  keep(r); keep(logs.join('\n'));
  return { r, dir, logs };
}
const REWRITE_IN = { templateId: '009', content: 'Mỗi tháng để dành 2 triệu, lãi giả định 6%/năm. Kênh: LumReels.', durationS: 8, engine: 'api' };

// ===== A. FreeLLMAPI mặc định =====
const def = L.providerConfig();
ok(L.activeProviderId() === 'freellmapi' && def.kind === 'openai-compatible', 'A: chưa cài gì → FreeLLMAPI mặc định (OpenAI-compatible)');
ok(def.baseURL === 'http://127.0.0.1:31415/v1' && def.local === true && def.origin === 'http://127.0.0.1:31415', 'A: Base URL mặc định http://127.0.0.1:31415/v1 (máy này)', def.baseURL);
ok(def.models.gen === 'auto' && def.models.review === 'auto' && def.models.rewrite === 'auto' && def.maxTokens === 8192, 'A: model mặc định "auto", trần token 8192', JSON.stringify({ models: def.models, maxTokens: def.maxTokens }));
ok(L.missingFor(def).join(',') === 'key', 'A: host local nhưng preset keyRequired → vẫn thiếu khoá', JSON.stringify(L.missingFor(def)));
ok(L.missingFor({ ...def, key: 'k-12345678' }).length === 0 && L.llmReady() === false, 'A: có khoá mới đủ; chưa khoá thì API chưa sẵn sàng');
ok(resolveMode('auto') === 'opencode' && resolveRewriteEngine() === 'opencode', 'A: chưa khoá, có OpenCode → Tự động = OpenCode');
const sA = L.saveProvider({ provider: 'freellmapi', baseURL: `${MOCK}/v1`, models: { gen: 'auto' }, key: K.fl });
keep(sA);
ok(sA.keySaved && L.activeProviderId() === 'freellmapi' && L.providerConfig().keySource === 'app', 'A: lưu khoá FreeLLMAPI trong app (LUMREELS_HOME)');
ok(resolveMode('auto') === 'api' && resolveRewriteEngine() === 'api', 'A: có khoá FreeLLMAPI → Tự động = api');
seen.length = 0;
const ra = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(ra.script) && ra.engine === 'api', 'A: viết lại kịch bản qua FreeLLMAPI', JSON.stringify(ra));
ok(seen.length === 1 && seen[0].kind === 'oai' && seen[0].auth && seen[0].model === 'auto' && seen[0].path === '/v1/chat/completions', 'A: gửi đúng POST /v1/chat/completions, Bearer, model mặc định auto', JSON.stringify(seen));
ok(ra.usage.costUSD === null && ra.usage.provider === `127.0.0.1:${MP}`, 'A: không nhập giá → chi phí không rõ, provider = host đang dùng', JSON.stringify(ra.usage));
const tA = keep(await L.testConnection({ provider: 'freellmapi' }));
ok(tA.ok && tA.code === 'ok' && tA.model === 'auto', 'A: thử kết nối FreeLLMAPI (máy giả) OK', JSON.stringify(tA));
const tA401 = keep(await L.testConnection({ provider: 'freellmapi', key: 'sk-wrong-key-1234567890' }));
ok(!tA401.ok && tA401.code === 'invalid' && tA401.status === 401 && !tA401.message.includes('sk-wrong-key-1234567890'), 'A: khoá FreeLLMAPI sai → invalid 401, câu lỗi không chứa khoá', JSON.stringify(tA401));

// ===== B. OpenAI-compatible =====
const sB = L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1/`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'mock-rewrite' }, vision: true, key: K.oai });
keep(sB);
ok(sB.keySaved && L.activeProviderId() === 'custom' && L.providerConfig().kind === 'openai-compatible' && L.providerConfig().baseURL === `${MOCK}/v1`, 'B: lưu Tuỳ chỉnh OpenAI-compatible, base URL bỏ "/" cuối', JSON.stringify(L.publicLlm().providers.find((p) => p.id === 'custom')));
ok(resolveMode('auto') === 'api', 'B: chế độ Tự động = api qua nhà cung cấp mới');
seen.length = 0;
const b = await build('oai');
ok(b.r.ok === true && fs.existsSync(path.join(b.dir, 'scene', 'index.html')) && fs.existsSync(path.join(b.dir, 'preview.jpg')), 'B: dựng cảnh OK (sinh cảnh + preview)', JSON.stringify(b.r).slice(0, 300) + ' | ' + b.logs.slice(-3).join(' | '));
const bGen = seen.find((x) => x.model === 'mock-gen'); const bRev = seen.find((x) => x.model === 'mock-review');
ok(bGen && bGen.auth && bGen.maxTokens === 32000, 'B: sinh cảnh gọi model "dựng cảnh", Bearer đúng, max_tokens theo trần mặc định của preset (32000, không phải 64000)', JSON.stringify(seen));
ok(bRev && bRev.hasImage && bRev.contentType === 'array', 'B: vòng soát gửi ảnh preview dạng image_url data:image/jpeg;base64', JSON.stringify(seen));
ok(b.r.usage.costUSD === null && b.r.usage.inputTokens > 0 && b.r.usage.provider, 'B: không nhập giá → chi phí null ("không rõ"), không đoán bằng giá Opus', JSON.stringify(b.r.usage));
ok(b.logs.some((l) => /chi phí không rõ/.test(l)), 'B: log ghi "chi phí không rõ"');
seen.length = 0;
const rb = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(rb.script) && seen[0]?.model === 'mock-rewrite' && seen[0].contentType === 'string', 'B: viết lại kịch bản qua OpenAI-compatible (model "viết lại", nội dung chỉ chữ gửi dạng chuỗi)', JSON.stringify({ rb, seen }));
// giá người dùng nhập
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'mock-rewrite' }, price: { in: '2', out: '8' } });
const rb2 = keep(await rewriteScript(REWRITE_IN));
ok(Math.abs(rb2.usage.costUSD - (1200 * 2 + 800 * 8) / 1e6) < 1e-9, 'B: có giá $/1M → tính chi phí theo giá đó', JSON.stringify(rb2.usage));
ok(L.providerConfig().keySource === 'app', 'B: lưu cài đặt không kèm khoá (cùng host) → giữ khoá cũ');
// model không nhận ảnh → bỏ ảnh, chỉ gửi chữ
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review' }, vision: false });
seen.length = 0;
const bNoVis = await build('oai-novision');
ok(bNoVis.r.ok && seen.every((x) => !x.hasImage && x.contentType === 'string'), 'B: tắt "Model nhận ảnh" → không gửi ảnh, nội dung là chuỗi', JSON.stringify(seen));

// ===== C. Anthropic-compatible =====
L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/anthropic`, models: { gen: 'cmp-gen', review: 'cmp-review' }, key: K.cmp });
seen.length = 0;
process.env.ANTHROPIC_CUSTOM_HEADERS = 'X-Secret-Hdr: khong-duoc-gui'; // header riêng cho Anthropic chính thức: không được đi tới host tuỳ chỉnh
const c = await build('cmp');
delete process.env.ANTHROPIC_CUSTOM_HEADERS;
ok(seen.length >= 1 && seen.every((x) => !x.customHdr), 'C: ANTHROPIC_CUSTOM_HEADERS không gửi tới host tuỳ chỉnh', JSON.stringify(seen));
ok(c.r.ok === true && fs.existsSync(path.join(c.dir, 'preview.jpg')), 'C: dựng cảnh OK qua Anthropic-compatible (stream SSE)', JSON.stringify(c.r).slice(0, 300) + ' | ' + c.logs.slice(-3).join(' | '));
ok(seen.length >= 2 && seen.every((x) => x.kind === 'cmp' && !x.xk && x.bearer && x.stream), 'C: gửi tới <base>/v1/messages, chỉ Authorization: Bearer (bỏ x-api-key thừa), stream', JSON.stringify(seen));
ok(seen.some((x) => x.model === 'cmp-review' && x.hasImage), 'C: vòng soát gửi ảnh dạng khối image (Anthropic)');
seen.length = 0;
const rc = keep(await rewriteScript(REWRITE_IN));
ok(/Tiết kiệm 2 triệu/.test(rc.script) && seen[0]?.model === 'cmp-gen' && rc.usage.costUSD === null, 'C: viết lại kịch bản (không có model viết lại → dùng model dựng cảnh), chi phí không rõ', JSON.stringify({ usage: rc.usage, seen }));

// ===== D. Thử kết nối + lỗi dễ hiểu =====
L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: K.oai });
const tOk = keep(await L.testConnection({ provider: 'custom' }));
ok(tOk.ok && tOk.code === 'ok' && tOk.model === 'mock-gen', 'D: thử kết nối OK', JSON.stringify(tOk));
const t401 = keep(await L.testConnection({ provider: 'custom', key: 'sk-wrong-key-1234567890' }));
ok(!t401.ok && t401.code === 'invalid' && t401.status === 401 && /401/.test(t401.message) && !t401.message.includes('sk-wrong-key-1234567890'), 'D: khoá sai → invalid 401, câu lỗi không chứa khoá', JSON.stringify(t401));
const t404 = keep(await L.testConnection({ provider: 'custom', baseURL: `${MOCK}/wrong` }));
ok(!t404.ok && t404.code === 'not_found' && /Base URL/.test(t404.message), 'D: sai đường dẫn API (cùng host, dùng khoá đã lưu) → not_found 404, gợi ý kiểm Base URL', JSON.stringify(t404));
seen.length = 0;
const tOther = keep(await L.testConnection({ provider: 'custom', baseURL: `http://localhost:${MP}/v1` }));
ok(!tOther.ok && tOther.code === 'invalid' && seen.length === 1 && seen[0].hasAuth === false, 'D: thử với host khác (localhost) mà không dán khoá → KHÔNG gửi khoá đã lưu', JSON.stringify({ tOther, seen }));
const tOther2 = keep(await L.testConnection({ provider: 'custom', baseURL: 'https://api.example-other.invalid/v1' }));
ok(!tOther2.ok && tOther2.code === 'missing_key', 'D: host ngoài khác origin, không dán khoá → missing_key (không gọi mạng)', JSON.stringify(tOther2));
const tModel = keep(await L.testConnection({ provider: 'custom', model: 'khong-co-model' }));
ok(!tModel.ok && tModel.code === 'model' && /khong-co-model/.test(tModel.message), 'D: model sai → code model, nêu tên model', JSON.stringify(tModel));
const tSlow = keep(await L.testConnection({ provider: 'custom', model: 'slow-model' }, { timeoutMs: 800 }));
ok(!tSlow.ok && tSlow.code === 'timeout', 'D: quá giờ → timeout', JSON.stringify(tSlow));
const tDead = keep(await L.testConnection({ provider: 'custom', baseURL: `http://127.0.0.1:${DEAD}/v1`, key: K.oai }));
ok(!tDead.ok && tDead.code === 'network', 'D: cổng không chạy → network', JSON.stringify(tDead));
const tHttp = keep(await L.testConnection({ provider: 'custom', baseURL: 'http://example.com/v1', key: K.oai }));
ok(!tHttp.ok && tHttp.code === 'bad_url' && /localhost/.test(tHttp.message), 'D: http:// tới máy ngoài → bị chặn', JSON.stringify(tHttp));
let thrown = null; try { L.validateBaseURL('ftp://x.example/v1'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: ftp:// bị chặn');
thrown = null; try { L.validateBaseURL('https://user:pass@x.example/v1'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: URL có user:pass bị chặn');
thrown = null; try { L.validateBaseURL('https://x.example/v1?key=abc'); } catch (e) { thrown = e; }
ok(thrown && thrown.code === 'bad_url', 'D: URL có ?query bị chặn');
ok(L.validateBaseURL('http://localhost:11434/v1').local && L.validateBaseURL('http://127.0.0.1:1234/v1').local && L.validateBaseURL('http://[::1]:1234/v1').local, 'D: http://localhost / 127.0.0.1 / [::1] được phép');
// runApi gặp 401 ở nhà cung cấp khác → authError + câu có tên nhà cung cấp
L.saveProvider({ provider: 'openrouter', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: 'sk-or-v1-definitelyWRONGkey000000000' });
const b401 = await build('oai-401');
ok(b401.r.ok === false && b401.r.authError === true && b401.r.error.includes(`127.0.0.1:${MP}`) && !/OpenRouter/.test(b401.r.error) && /Kiểm tra máy/.test(b401.r.error), 'D: dựng cảnh khoá sai → authError, câu lỗi nêu host thật (preset OpenRouter trỏ host khác thì không mạo danh tên) + "Kiểm tra máy"', JSON.stringify(b401.r));
ok(L.llmKnownRejected() === true, 'D: khoá bị 401 lúc dựng → ghi nhận (Tự động sẽ chuyển OpenCode nếu có)');

// ===== E. Khoá =====
const credTxt = fs.readFileSync(path.join(lrHome, 'credentials.json'), 'utf8');
ok(credTxt.includes(K.oai) && credTxt.includes(K.fl) && credTxt.includes(K.cmp) === false, 'E: mỗi nhà giữ khoá riêng, khoá mới thay khoá cũ của cùng nhà, lưu trong LUMREELS_HOME/credentials.json');
const pub = JSON.stringify(L.publicLlm());
ok(!leaks(pub) && !pub.includes('definitelyWRONG') && /…bbB2/.test(pub), 'E: publicLlm không có khoá, chỉ 4 ký tự cuối');
// đổi base URL sang host khác, không dán khoá mới → khoá cũ bị bỏ
const moved = L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `http://localhost:${MP}/v1`, models: { gen: 'mock-gen' } });
ok(moved.keyCleared === true && !L.providerConfig('custom').key && !fs.readFileSync(path.join(lrHome, 'credentials.json'), 'utf8').includes(K.oai), 'E: đổi Base URL sang host khác → khoá cũ bị xoá, không gửi sang host mới', JSON.stringify(moved));
// khoá nhà này không dùng cho nhà khác
ok(L.providerConfig('deepseek').key === '' && L.providerConfig('gemini').key === '', 'E: nhà cung cấp chưa dán khoá → không mượn khoá nhà khác');
if (process.platform === 'win32') {
  const ic = spawnSync('icacls', [path.join(lrHome, 'credentials.json')], { encoding: 'utf8', windowsHide: true });
  ok(ic.status === 0 && !/\(I\)/.test(ic.stdout) && !/Everyone|BUILTIN\\Users|Authenticated Users/i.test(ic.stdout), 'E: file khoá chỉ người dùng (+SYSTEM) có quyền', ic.stdout);
}
// LLM_API_KEY từ môi trường: dùng được, nhưng bị gỡ khỏi process.env (không lọt sang tiến trình con)
const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
  const L = await import(${JSON.stringify(new URL('../../generator/llm.mjs', import.meta.url).href)});
  const c = L.providerConfig();
  console.log(JSON.stringify({ id: c.id, src: c.keySource, has: c.key === process.argv[1], gone: process.env.LLM_API_KEY === undefined, base: c.baseURL, gen: c.models.gen, review: c.models.review, price: c.price, pub: L.publicLlm() }));
`, K.env], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, LUMREELS_HOME: path.join(tmp, 'empty-home'), LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env, LLM_GEN_MODEL: 'deepseek-v4-pro', LLM_PRICE_IN: '0.5', LLM_PRICE_OUT: '2' } });
let cj = null; try { cj = JSON.parse(child.stdout.trim().split('\n').pop()); } catch { /* lỗi */ }
ok(cj && cj.id === 'deepseek' && cj.src === 'env' && cj.has && cj.gone && cj.base === 'https://api.deepseek.com' && cj.gen === 'deepseek-v4-pro' && cj.review === 'deepseek-v4-pro' && cj.price?.in === 0.5, 'E: .env LLM_PROVIDER/LLM_API_KEY/LLM_GEN_MODEL/LLM_PRICE_* dùng được; LLM_API_KEY bị gỡ khỏi process.env', child.stdout + child.stderr);
ok(cj && !leaks(JSON.stringify(cj.pub)), 'E: publicLlm không có khoá từ env');

// ===== G. Sửa sau QA / soát bảo mật (mỗi lỗi Chặn/Nặng 1 ca) =====
// chạy 1 tiến trình con KHÔNG chặn vòng sự kiện (máy giả vẫn trả lời được)
function runChild(code, args, env) {
  return new Promise((resolve) => {
    const ch = spawn(process.execPath, ['--input-type=module', '-e', code, ...args], { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true });
    let out = ''; ch.stdout.on('data', (d) => { out += d; }); ch.stderr.on('data', (d) => { out += d; });
    ch.on('close', () => { let j = null; try { j = JSON.parse(out.trim().split('\n').pop()); } catch { /* lỗi */ } resolve({ j, out }); });
  });
}
const LLM_URL = JSON.stringify(new URL('../../generator/llm.mjs', import.meta.url).href);

// G1 (Chặn 1). LLM_API_KEY chỉ dùng khi origin hiện tại == origin của (LLM_BASE_URL || base preset)
{
  const home = path.join(tmp, 'g1-home');
  seen.length = 0;
  const { j, out } = await runChild(`
    const L = await import(${LLM_URL});
    L.saveProvider({ provider: 'deepseek', baseURL: process.argv[1] + '/v1', models: { gen: 'mock-gen' } }); // đổi base URL trong app, KHÔNG dán khoá
    const c = L.providerConfig('deepseek');
    const p = L.publicLlm().providers.find((x) => x.id === 'deepseek');
    const t = await L.testConnection({ provider: 'deepseek' });
    console.log(JSON.stringify({ key: c.key, other: c.keyOtherHost, label: c.label, pubOther: p.keyOtherHost, pubLabel: p.label, code: t.code }));
  `, [MOCK], { LUMREELS_HOME: home, LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env });
  ok(j && j.key === '' && j.other === true && j.pubOther === true, 'G1: base URL deepseek đổi sang host khác → KHÔNG dùng LLM_API_KEY, keyOtherHost=true', out);
  ok(j && j.label === `127.0.0.1:${MP}` && j.pubLabel === j.label, 'G1: preset trỏ host khác → nhãn hiện host thay cho "DeepSeek"', out);
  ok(j && j.code === 'invalid' && seen.length === 1 && seen.every((x) => !x.hasAuth), 'G1: thử kết nối tới host lạ (localhost, không cần khoá) → gửi KHÔNG kèm khoá env, máy chủ trả 401', JSON.stringify({ code: j?.code, seen }));
  const same = await runChild(`
    const L = await import(${LLM_URL});
    const c = L.providerConfig('deepseek');
    console.log(JSON.stringify({ has: c.key === process.argv[1], src: c.keySource, other: c.keyOtherHost }));
  `, [K.env], { LUMREELS_HOME: path.join(tmp, 'g1b-home'), LLM_PROVIDER: 'deepseek', LLM_API_KEY: K.env, LLM_BASE_URL: 'https://api.deepseek.com/' });
  ok(same.j && same.j.has && same.j.src === 'env' && !same.j.other, 'G1: cùng origin (LLM_BASE_URL = base preset) → khoá env vẫn dùng được', same.out);
}

// G2 (Chặn 2). Id nhà cung cấp kiểm bằng Object.hasOwn: 'constructor', '__proto__'
{
  ok(!L.isProvider('constructor') && !L.isProvider('__proto__') && !L.isProvider('toString') && L.isProvider('custom'), 'G2: isProvider chặn constructor/__proto__/toString');
  let e1 = null; try { L.saveProvider({ provider: 'constructor', baseURL: 'https://x.example/v1', models: { gen: 'a' } }); } catch (e) { e1 = e; }
  let e2 = null; try { L.saveProvider({ provider: '__proto__', baseURL: 'https://x.example/v1', models: { gen: 'a' } }); } catch (e) { e2 = e; }
  ok(e1?.code === 'bad_provider' && e2?.code === 'bad_provider', 'G2: saveProvider("constructor"/"__proto__") → bad_provider', `${e1?.code} ${e2?.code}`);
  ok(L.providerConfig('constructor').id === 'freellmapi' && L.providerConfig('__proto__').id === 'freellmapi', 'G2: providerConfig với id lạ → freellmapi');
  const home = path.join(tmp, 'g2-home'); fs.mkdirSync(home, { recursive: true });
  for (const bad of ['constructor', '__proto__']) {
    fs.writeFileSync(path.join(home, 'credentials.json'), `{"llm":{"active":"${bad}","providers":{"${bad}":{"baseURL":"https://x.example/v1"}}}}`);
    const r = await runChild(`
      const L = await import(${LLM_URL});
      const pub = L.publicLlm();
      console.log(JSON.stringify({ active: L.activeProviderId(), kind: L.providerConfig().kind, pubActive: pub.active }));
    `, [], { LUMREELS_HOME: home, LLM_PROVIDER: '' });
    ok(r.j && r.j.active === 'freellmapi' && r.j.kind === 'openai-compatible' && r.j.pubActive === 'freellmapi', `G2: credentials có active="${bad}" → quay về freellmapi, không lỗi`, r.out);
  }
}

// G3 (Chặn 3). credentials.json hỏng: dời sang .corrupt-<ts>, không ghi đè mất khoá, báo lên UI
{
  const home = path.join(tmp, 'g3-home'); fs.mkdirSync(home, { recursive: true });
  const broken = '{"apiKey":"sk-old-OLDKEYmustSURVIVE000000000000000000-xx", "llm": {  <<hỏng';
  fs.writeFileSync(path.join(home, 'credentials.json'), broken);
  const r = await runChild(`
    const L = await import(${LLM_URL});
    const s = L.saveProvider({ provider: 'custom', baseURL: 'https://api.example-g3.invalid/v1', models: { gen: 'm' }, key: 'sk-g3-newkey-000000000000' });
    console.log(JSON.stringify({ saved: s.keySaved, corrupt: L.publicLlm().credCorrupt }));
  `, [], { LUMREELS_HOME: home });
  const files = fs.readdirSync(home);
  const moved = files.find((f) => /^credentials\.json\.corrupt-/.test(f));
  ok(moved && fs.readFileSync(path.join(home, moved), 'utf8') === broken, 'G3: file hỏng được dời nguyên vẹn sang credentials.json.corrupt-<ts>', JSON.stringify(files) + r.out);
  ok(r.j && r.j.saved && r.j.corrupt && r.j.corrupt.file === moved, 'G3: publicLlm().credCorrupt báo tên file đã dời (UI hiện cảnh báo)', r.out);
  ok(fs.readFileSync(path.join(home, 'credentials.json'), 'utf8').includes('sk-g3-newkey'), 'G3: lần lưu mới ghi vào file mới (không còn đọc/ghi đè file hỏng)');
}

// G4 (Chặn 4). Chuyển hướng 307 sang host khác: không theo, host đích không nhận khoá
{
  L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/redir/anthropic`, models: { gen: 'cmp-gen' }, key: K.cmp });
  evilSeen.length = 0;
  const t = keep(await L.testConnection({ provider: 'custom' }));
  const llm = L.createLLM({ maxRetries: 2 });
  let e = null; try { await llm.message({ model: 'cmp-gen', maxTokens: 64000, content: 'hi', stream: true }); } catch (x) { e = x; }
  keep(e?.message || '');
  ok(!t.ok && t.code === 'redirect' && e?.code === 'redirect', 'G4: Anthropic-compatible gặp 307 → lỗi redirect (thử kết nối + dựng thật, stream)', JSON.stringify({ t, e: e?.code }));
  ok(evilSeen.length === 0, 'G4: host đích của 307 không nhận yêu cầu nào (không có khoá)', JSON.stringify(evilSeen));
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/redir/v1`, models: { gen: 'mock-gen' }, key: K.oai });
  const t2 = keep(await L.testConnection({ provider: 'custom' }));
  ok(!t2.ok && t2.code === 'redirect' && evilSeen.length === 0, 'G4: OpenAI-compatible gặp 307 → redirect, host đích không nhận khoá', JSON.stringify({ t2, evilSeen }));
}

// G5 (Nặng 5). max_tokens: hạ trần rồi thử lại; đổi sang max_completion_tokens; tách lỗi max_tokens khỏi lỗi model
{
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'cap-model' }, key: K.oai });
  const llm = L.createLLM();
  seen.length = 0;
  const r1 = await llm.message({ model: 'cap-model', maxTokens: 64000, content: 'Reply with just: OK' });
  const caps = seen.filter((x) => x.model === 'cap-model').map((x) => x.maxTokens);
  ok(L.textOf(r1) === 'OK' && caps[0] === 32000 && caps[caps.length - 1] === 8192, 'G5: 400 "max_tokens [1, 8192]" → hạ xuống 8192 rồi thử lại thành công', JSON.stringify(caps));
  seen.length = 0;
  await llm.message({ model: 'cap-model', maxTokens: 64000, content: 'Reply with just: OK' });
  ok(seen.length === 1 && seen[0].maxTokens === 8192, 'G5: lượt sau dùng luôn trần đã học (1 yêu cầu)', JSON.stringify(seen));
  seen.length = 0;
  const r2 = await llm.message({ model: 'mct-model', maxTokens: 64000, content: 'Reply with just: OK' });
  const last = seen[seen.length - 1];
  ok(L.textOf(r2) === 'OK' && last.maxTokens === undefined && last.maxCompletion > 0, 'G5: máy chủ đòi max_completion_tokens → đổi tham số, thành công', JSON.stringify(seen));
  let e = null; try { await llm.message({ model: 'cap-hard', maxTokens: 64000, content: 'x' }); } catch (x) { e = x; }
  ok(e?.code === 'max_tokens' && /cap-hard/.test(e.message) && /Giới hạn token ra/.test(e.message), 'G5: lỗi "maximum output tokens" của model → code max_tokens (không nhầm thành lỗi model)', `${e?.code} ${e?.message}`);
  L.saveProvider({ provider: 'custom', kind: 'anthropic-compatible', baseURL: `${MOCK}/anthropic`, models: { gen: 'cmp-cap' }, key: K.cmp });
  seen.length = 0;
  const r3 = await L.createLLM().message({ model: 'cmp-cap', maxTokens: 64000, content: 'Reply with just: OK', stream: true });
  const ct = seen.filter((x) => x.model === 'cmp-cap').map((x) => x.maxTokens);
  ok(L.textOf(r3) === 'OK' && ct[ct.length - 1] === 4096, 'G5: Anthropic-compatible "max_tokens > 4096" → hạ xuống 4096, thành công', JSON.stringify(ct));
}

// Nhẹ: 200 kèm {error:{code:429}} → thử lại; https tới IP nội bộ bị chặn khi thử; chỉ 1 ô giá → bad_price; thử cả 3 model
{
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'flaky429' }, key: K.oai });
  flaky = 0;
  const r = await L.createLLM({ maxRetries: 2 }).message({ model: 'flaky429', maxTokens: 100, content: 'Reply with just: OK' });
  ok(L.textOf(r) === 'OK' && flaky === 2, 'Nhẹ: 200 kèm {error:{code:429}} → thử lại rồi thành công', `flaky=${flaky}`);
  const tp = await L.testConnection({ provider: 'custom', baseURL: 'https://192.168.1.20/v1', key: K.oai });
  const tp2 = await L.testConnection({ provider: 'custom', baseURL: 'https://169.254.169.254/v1', key: K.oai });
  ok(tp.code === 'private_host' && tp2.code === 'private_host', 'Nhẹ: thử kết nối https tới 192.168.x / 169.254.x bị chặn', `${tp.code} ${tp2.code}`);
  let e = null; try { L.saveProvider({ provider: 'custom', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, price: { in: '2', out: '' } }); } catch (x) { e = x; }
  ok(e?.code === 'bad_price', 'Nhẹ: chỉ nhập 1 ô giá → báo lỗi bad_price', e?.code);
  L.saveProvider({ provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: 'mock-review', rewrite: 'khong-co-model' }, key: K.oai });
  seen.length = 0;
  const t3 = await L.testConnection({ provider: 'custom' });
  ok(!t3.ok && t3.code === 'model' && t3.model === 'khong-co-model' && seen.map((x) => x.model).join(',') === 'mock-gen,mock-review,khong-co-model', 'Nhẹ: thử kết nối kiểm cả 3 model (dựng cảnh / soát / viết lại)', JSON.stringify({ t3, seen: seen.map((x) => x.model) }));
}

// ===== F. Server =====
const env = { ...process.env, PORT: String(PORT), LUMREELS_SKIP_UPDATE: '1', LUMREELS_HOME: path.join(tmp, 'srv-home'), ANTHROPIC_API_KEY: '', OPENCODE_BIN: fakeOpencode };
const srv = spawn(process.execPath, ['server/server.mjs'], { cwd: ROOT, env, windowsHide: true });
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; }); srv.stderr.on('data', (d) => { srvLog += d; });
function req(method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers: { Host: `127.0.0.1:${PORT}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
      let s = ''; res.setEncoding('utf8'); res.on('data', (x) => { s += x; }); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* không phải JSON */ } resolve({ status: res.statusCode, text: s, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
try {
  for (let i = 0; i < 60; i++) { try { if ((await req('GET', '/api/version')).status === 200) break; } catch { /* chưa lên */ } await sleep(500); }
  const d0 = await req('GET', '/api/doctor');
  const llmItem = d0.json?.items?.find((i) => i.id === 'llm');
  const ai0 = d0.json?.items?.find((i) => i.id === 'ai');
  const oc0 = d0.json?.items?.find((i) => i.id === 'opencode');
  ok(d0.status === 200 && llmItem?.status === 'warn' && d0.json.llm?.active === 'freellmapi' && d0.json.llm.providers.length === 7, 'F: GET /api/doctor có mục llm (FreeLLMAPI mặc định, chưa khoá = cảnh báo) + 7 nhà cung cấp', JSON.stringify(llmItem));
  ok(ai0?.status === 'ok' && ai0.value === 'opencode' && oc0?.installed === true && oc0.value === '9.9.9', 'F: mục AI dựng cảnh đạt nhờ OpenCode (máy giả), không cần khoá', JSON.stringify({ ai0, oc0 }));
  const evil = await req('POST', '/api/doctor/llm', { provider: 'custom', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen' }, key: K.oai }, { Origin: 'https://evil.example' });
  ok(evil.status === 403, 'F: Origin lạ → 403, không lưu', evil.status);
  const badUrl = await req('POST', '/api/doctor/llm', { provider: 'custom', baseURL: 'http://evil.example/v1', models: { gen: 'mock-gen' } });
  ok(badUrl.status === 400 && badUrl.json?.code === 'bad_url', 'F: http:// tới máy ngoài → 400 bad_url', badUrl.text);
  await sleep(900);
  const proto = await req('POST', '/api/doctor/llm', { provider: '__proto__', baseURL: 'https://x.example/v1', models: { gen: 'a' } });
  ok(proto.status === 400 && proto.json?.code === 'bad_provider', 'G2: server POST provider "__proto__" → 400 bad_provider', proto.text);
  await sleep(900);
  const sv = await req('POST', '/api/doctor/llm', { provider: 'custom', kind: 'openai-compatible', baseURL: `${MOCK}/v1`, models: { gen: 'mock-gen', review: '', rewrite: '' }, price: { in: '', out: '' }, vision: true, maxTokens: '', key: K.oai });
  ok(sv.status === 200 && sv.json.keySaved && sv.json.llm.active === 'custom' && !leaks(sv.text), 'F: POST /api/doctor/llm lưu + chọn dùng, response không chứa khoá', sv.text.slice(0, 300));
  await sleep(900);
  const ts = await req('POST', '/api/doctor/llm/test', { provider: 'custom' });
  ok(ts.status === 200 && ts.json.result?.ok === true && !leaks(ts.text), 'F: POST /api/doctor/llm/test → kết nối được', ts.text.slice(0, 300));
  await sleep(900);
  const tsBad = await req('POST', '/api/doctor/llm/test', { provider: 'custom', model: 'nope-model' });
  ok(tsBad.json?.result?.code === 'model', 'F: thử model sai → code model', tsBad.text.slice(0, 300));
  const cfg = await req('GET', '/api/config');
  ok(cfg.json?.apiAvailable === true && cfg.json.apiProvider === 'custom' && cfg.json.autoResolves === 'api', 'F: /api/config thấy nhà cung cấp mới ngay', cfg.text);
  const d1 = await req('GET', '/api/doctor');
  const ai1 = d1.json?.items?.find((i) => i.id === 'ai'); const llm1 = d1.json?.items?.find((i) => i.id === 'llm');
  ok(ai1?.status === 'ok' && ai1.value === 'api' && llm1?.status === 'ok' && !leaks(d1.text), 'F: AI dựng cảnh đạt qua nhà cung cấp mới; mục llm = Đạt; không lộ khoá', JSON.stringify({ ai1, llm1 }));
  await sleep(900);
  const rm = await req('DELETE', '/api/doctor/llm/key', { provider: 'custom' });
  ok(rm.status === 200 && rm.json.removed === true && rm.json.llm.providers.find((p) => p.id === 'custom').hasKey === false, 'F: DELETE /api/doctor/llm/key xoá khoá', rm.text.slice(0, 200));
  await sleep(900);
  const back = await req('POST', '/api/doctor/llm', { provider: 'freellmapi' });
  ok(back.status === 200 && back.json.llm.active === 'freellmapi', 'F: chuyển lại FreeLLMAPI');
  const d2 = await req('GET', '/api/doctor');
  ok(d2.json?.items?.find((i) => i.id === 'ai')?.value === 'opencode', 'F: FreeLLMAPI chưa khoá → AI quay về OpenCode', JSON.stringify(d2.json?.items?.find((i) => i.id === 'ai')));
  ok(!leaks(srvLog), 'F: log server không chứa khoá');
  keep(srvLog);
} finally {
  srv.kill();
}

ok(!allOut.some(leaks), 'E: không kết quả / câu lỗi / log nào chứa khoá đầy đủ', allOut.filter(leaks).map((s) => s.slice(0, 120)).join(' || '));
ok(envStamp() === ENV_BEFORE, 'không đụng .env của repo (chỉ so thời điểm sửa + cỡ)');
mock.close(); evil.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* bỏ qua */ }
console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

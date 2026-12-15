#!/usr/bin/env node
// Checks the logs (server/logs.mjs): secret filtering, plain-language error messages, tail reading, path traversal + unknown Origin blocking.
//   node server/test/logs-check.mjs            → only the part that needs no server
//   node server/test/logs-check.mjs 4400       → plus the HTTP part on the running server (GET only, writes nothing)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { redact, explain, tailFile, jobLog, logText } from '../logs.mjs';

let fail = 0; let pass = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra); } };

// ---- 1. secret filtering ----
const home = os.homedir();
const SECRETS = [
  ['sk-ant-api03-AbCdEf1234567890_xyzXYZ-0987', 'Anthropic key sk-ant-'],
  ['sk-proj-ABCDEFGHIJKLMNOP1234567890', 'OpenAI key sk-proj-'],
  ['ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'GitHub token'],
  ['xoxb-1234567890-abcdefghijkl', 'Slack token'],
  ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'Google key'],
  ['AKIAABCDEFGHIJKLMNOP', 'AWS key'],
  ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'JWT'],
];
for (const [sec, name] of SECRETS) {
  const out = redact(`lỗi gọi API với ${sec} rồi`);
  ok(!out.includes(sec) && out.includes('[hidden]'), `redact ${name}`, out);
}
const lines = {
  'ANTHROPIC_API_KEY=abc123secretvalue': 'abc123secretvalue',
  'export OPENAI_API_KEY="qwe-rty-123456"': 'qwe-rty-123456',
  'MOTAPIS_API_KEY: zzzz9999': 'zzzz9999',
  'GITHUB_TOKEN=gho_short123': 'gho_short123',
  'Authorization: Bearer abcdef0123456789abcdef': 'abcdef0123456789abcdef',
  'authorization: Basic dXNlcjpwYXNzd29yZA==': 'dXNlcjpwYXNzd29yZA==',
  '{"headers":{"x-api-key":"k-1234567890"}}': 'k-1234567890',
  '{"api_key": "hunter2hunter2"}': 'hunter2hunter2',
  'password=Tr0ub4dor&3': 'Tr0ub4dor',
  'GET https://api.example.com/v1?key=SECRETKEY123&x=1': 'SECRETKEY123',
  'https://user:pa55word@host.example.com/repo.git': 'pa55word',
  'Cookie: session=abcdef123456': 'session=abcdef123456',
};
for (const [line, secret] of Object.entries(lines)) {
  const out = redact(line);
  ok(!out.includes(secret), `redact "${line.slice(0, 32)}…"`, out);
}
// does not mangle ordinary text: token counts, paths in a job, Vietnamese
ok(redact('in 12.3k / out 4.5k tokens, outputTokens: 4500').includes('4500'), 'redact keeps token counts (not a secret)');
ok(redact('trạng thái → error: HyperFrames render lỗi (mã 1)') === 'trạng thái → error: HyperFrames render lỗi (mã 1)', 'redact leaves Vietnamese sentences untouched');
// home path → ~
for (const p of [path.join(home, 'Videos', 'a.mp4'), home.replace(/\\/g, '/') + '/x/y.json', home.replace(/\\/g, '\\\\') + '\\\\z']) {
  const out = redact(`file ${p} error`);
  ok(!out.toLowerCase().includes(home.toLowerCase()) && !out.toLowerCase().includes(home.replace(/\\/g, '/').toLowerCase()) && out.includes('~'), `redact home path (${p.slice(-12)})`, out);
}

// ---- 2. plain-language error messages ----
const WHY = {
  'API 401 AuthenticationError: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}': 'api_key',
  'Invalid API key · Please run /login': 'opencode_login',
  'API 429 {"type":"error","error":{"type":"rate_limit_error"}}': 'quota',
  'Your credit balance is too low to access the Anthropic API': 'quota',
  'spawn ffmpeg ENOENT': 'ffmpeg',
  "No module named 'faster_whisper'": 'python',
  'ENOSPC: no space left on device, write': 'disk',
  'ổ đĩa còn 1.2 GB, cần ≥ 5.0 GB': 'disk',
  'Claude Code quá giờ (25 phút)': 'timeout',
  'phân tích lỗi: Library cublas64_12.dll is not found or cannot be loaded': 'cuda',
  'server khởi động lại khi job đang chạy': 'interrupted',
  'Overloaded (529)': 'overloaded',
  'không nghe được lời nào trong video': 'no_speech',
};
for (const [msg, code] of Object.entries(WHY)) ok(explain(msg) === code, `explain → ${code}`, `${explain(msg)} ← ${msg}`);
ok(explain('một lỗi lạ chưa ai gặp xyz') === null, 'explain unknown error → null (UI shows the text as is)');
ok(explain('HyperFrames render lỗi (mã 1)', ['render 40% capture 401/600']) === 'scene_invalid', 'explain does not mistake 401/600 frames for a 401 error');

// ---- 3. tail reading + job log (temp directory, the real jobs/ untouched) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'logs-check-'));
try {
  const jd = path.join(tmp, 'jobs'); const ed = path.join(tmp, 'edits');
  fs.mkdirSync(path.join(jd, 'j1'), { recursive: true }); fs.mkdirSync(path.join(ed, 'e1'), { recursive: true });
  const many = Array.from({ length: 500 }, (_, i) => `[10:00:${String(i % 60).padStart(2, '0')}] line ${i}`);
  many.push('[10:01:00] trạng thái → generating', `[10:01:01] gọi API với ANTHROPIC_API_KEY=sk-ant-api03-secretsecretsecret123`, `[10:01:02] đọc ${path.join(home, 'secret.txt')}`, '[10:01:03] trạng thái → error: API 401 AuthenticationError');
  fs.writeFileSync(path.join(jd, 'j1', 'log.txt'), many.join('\n') + '\n');
  const tf = tailFile(path.join(jd, 'j1', 'log.txt'));
  ok(tf.lines.length === 300 && tf.truncated && tf.total === 504, 'tailFile returns the last 300 lines', JSON.stringify({ n: tf.lines.length, t: tf.total }));
  const ctx = { jobsDir: jd, editsDir: ed, readJob: (id) => (id === 'j1' ? { id, status: 'error', error: 'API 401 AuthenticationError sk-ant-api03-secretsecretsecret123', templateId: '009' } : null),
    readEdit: (id) => (id === 'e1' ? { id, status: 'error', step: 'phân tích', error: 'phân tích lỗi: CUDA failed', sourceName: 'clip.mp4' } : null) };
  const v = jobLog('job', 'j1', ctx);
  const all = JSON.stringify(v);
  ok(v && v.failed && v.step === 'generating' && v.why === 'api_key', 'jobLog: failed step + error code', JSON.stringify({ step: v?.step, why: v?.why }));
  ok(!all.includes('secretsecret') && !all.toLowerCase().includes(home.toLowerCase().replace(/\\/g, '\\\\')), 'jobLog leaks no key / home path');
  ok(!logText(v).includes('secretsecret'), '.txt file leaks no key');
  const e = jobLog('edit', 'e1', ctx);
  ok(e && e.step === 'phân tích' && e.why === 'cuda', 'jobLog edit: step + CUDA error code', JSON.stringify({ step: e?.step, why: e?.why }));
  for (const bad of ['..', '../jobs', '..\\j1', 'j1/../j1', '', 'a'.repeat(81), 'j1.', '%2e%2e']) ok(jobLog('job', bad, ctx) === null, `jobLog blocks id "${bad.slice(0, 12)}"`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// ---- 4. HTTP on the running server (GET only) ----
const port = Number(process.argv[2]);
function get(p, headers = {}, method = 'GET') {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: b }));
    });
    req.on('error', (e) => resolve({ code: 0, body: e.message }));
    req.end();
  });
}
if (port) {
  const s = await get('/api/logs/server');
  ok(s.code === 200 && Array.isArray(JSON.parse(s.body).lines), 'GET /api/logs/server 200');
  ok(!/sk-ant-[A-Za-z0-9]{10}/.test(s.body) && !s.body.toLowerCase().includes(home.toLowerCase().replace(/\\/g, '\\\\')), 'server log leaks no key / home path');
  for (const p of ['/api/logs/job/..', '/api/logs/job/..%2F..%2Fpackage.json', '/api/logs/job/%2e%2e', '/api/logs/edit/..%5C..%5Cserver', '/api/logs/job/a%2Fb', '/api/logs/job/' + 'x'.repeat(81), '/api/logs/job/x.y', '/api/logs/foo/abc', '/api/logs/job/../../package.json']) {
    const r = await get(p);
    ok([400, 404].includes(r.code) && !r.body.includes('"version"') && !r.body.includes('"lines"'), `blocks ${p.slice(0, 44)} → ${r.code}`);
  }
  const nf = await get('/api/logs/job/khong-co-job-nay');
  ok(nf.code === 404, 'unknown job → 404');
  const evil = await get('/api/logs/server', { Origin: 'http://evil.example' });
  ok(evil.code === 403, 'unknown Origin → 403', String(evil.code));
  const own = await get('/api/logs/server', { Origin: `http://127.0.0.1:${port}` });
  ok(own.code === 200, "the app's own Origin → 200");
  const post = await get('/api/logs/server', {}, 'POST');
  ok(post.code === 403 || post.code === 405, 'POST → rejected (read-only)', String(post.code));
  const del = await get('/api/logs/job/abc', {}, 'DELETE');
  ok([403, 405].includes(del.code), 'DELETE → rejected', String(del.code));
  const rebind = await get('/api/logs/server', { Host: 'evil.example' });
  ok(rebind.code === 421, 'unknown Host (DNS rebinding) → 421');
  // one real failed job (if any): error code + .txt download
  const jobs = JSON.parse((await get('/api/jobs')).body);
  const bad = jobs.find((j) => j.status === 'error');
  if (bad) {
    const r = await get('/api/logs/job/' + bad.id);
    const v = JSON.parse(r.body);
    ok(r.code === 200 && v.failed && v.lines.length > 0, `failed job log ${bad.id}: ${v.why || 'no code'} · step ${v.step}`);
    const d = await get('/api/logs/job/' + bad.id + '?download=1');
    ok(d.code === 200 && /attachment; filename="whynotfree-job-[\w-]+-log\.txt"/.test(d.headers['content-disposition'] || '') && /^text\/plain/.test(d.headers['content-type']), '.txt download has Content-Disposition');
  } else console.log('(no failed job to test the .txt download)');
  const eds = JSON.parse((await get('/api/edits')).body);
  if (eds[0]) { const r = await get('/api/logs/edit/' + eds[0].id); ok(r.code === 200 && Array.isArray(JSON.parse(r.body).lines), 'edit log 200'); }
}

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

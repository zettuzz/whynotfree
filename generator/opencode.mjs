// Chế độ "opencode": chạy OpenCode headless (`opencode run`) trong thư mục job.
// Prompt dài được ghi ra file .opencode-task.md trong cwd rồi dặn agent đọc file đó
// (giới hạn độ dài dòng lệnh trên Windows thấp hơn nhiều so với PROMPT.md).
// Đầu ra: --format json = mỗi dòng 1 sự kiện JSON; gom các part text lại thành câu trả lời.
// Env của tiến trình con: bỏ biến mang bí mật (xem engine/sandbox.mjs stripSecrets), giữ LUMREELS_JAIL cho preview.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { stripSecrets } from '../engine/sandbox.mjs';

/** Tìm lệnh opencode: OPENCODE_BIN → PATH → vài chỗ quen thuộc. */
export function findOpencode() {
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) return process.env.OPENCODE_BIN;
  const which = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['opencode'], { encoding: 'utf8' });
  const hits = (which.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  // Windows: ưu tiên .exe (spawn được trực tiếp), rồi .cmd
  const hit = hits.find((h) => /\.exe$/i.test(h)) || hits.find((h) => /\.cmd$/i.test(h)) || hits[0];
  if (hit) return hit;
  const home = os.homedir();
  const cands = [
    path.join(home, '.bun', 'bin', 'opencode.exe'), path.join(home, '.bun', 'bin', 'opencode'),
    path.join(home, '.local', 'bin', 'opencode.exe'), path.join(home, '.local', 'bin', 'opencode'),
  ];
  return cands.find((c) => fs.existsSync(c)) || null;
}

/**
 * Lệnh thật để chạy OpenCode: { cmd, pre }. Trên Windows, shim .cmd / shim không đuôi của npm
 * không spawn được nếu không qua shell → đọc shim lấy file .js đích rồi chạy bằng chính node này.
 */
export function opencodeCommand() {
  const bin = findOpencode();
  if (!bin) return null;
  if (process.platform !== 'win32' || /\.exe$/i.test(bin)) return { cmd: bin, pre: [] };
  const dir = path.dirname(bin);
  const asCmd = (t) => (/\.exe$/i.test(t) ? { cmd: t, pre: [] } : { cmd: process.execPath, pre: [t] });
  const base = bin.replace(/\.(cmd|ps1)$/i, '');
  for (const shim of [base + '.cmd', base + '.ps1', base]) {
    let txt = '';
    try { txt = fs.readFileSync(shim, 'utf8'); } catch { continue; }
    const m = txt.match(/(?:%~?dp0%?|\$basedir)[\\/]([^"'\r\n%]+?\.(?:c?js|mjs|exe))/i);
    if (m) {
      const t = path.join(dir, ...m[1].split(/[\\/]/));
      if (fs.existsSync(t)) return asCmd(t);
    }
  }
  return { cmd: bin, pre: [] };
}

/** spawn opencode với tham số đã cho (qua opencodeCommand). */
export function spawnOpencode(args, opts) {
  const c = opencodeCommand();
  if (!c) throw new Error('Không tìm thấy lệnh opencode (cài OpenCode hoặc đặt OPENCODE_BIN)');
  return spawn(c.cmd, [...c.pre, ...args], opts);
}

/** Env cho tiến trình OpenCode: bỏ biến tên chứa KEY/TOKEN/SECRET/PASSWORD (L2). */
export function opencodeEnv(extra = {}) {
  return { ...stripSecrets(process.env), ...extra };
}

/** Tham số `opencode run`: JSON từng dòng, không cần tương tác. `model` = "provider/model" (bỏ trống = mặc định trong cấu hình OpenCode). */
export function opencodeArgs({ model, agent } = {}) {
  return ['run', '--format', 'json', ...(model ? ['--model', model] : []), ...(agent ? ['--agent', agent] : [])];
}

/**
 * Cấu hình dự án cho thư mục job (chỉ khi chạy khoá): agent "lumreels" chỉ sửa trong thư mục job,
 * chỉ chạy đúng lệnh preview; không mạng. Luật của agent được nối SAU cấu hình global nên thắng "allow" của người dùng.
 * opencode.json đã có thì thôi (không ghi đè cấu hình người dùng).
 */
export function writeJailConfig(cwd) {
  const f = path.join(cwd, 'opencode.json');
  if (fs.existsSync(f)) return false;
  fs.writeFileSync(f, JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    agents: {
      lumreels: {
        description: 'LumReels scene builder: edits only inside the job folder, runs the preview command only, no network.',
        mode: 'primary',
        permissions: [
          { action: 'external_directory', resource: '*', effect: 'deny' },
          { action: 'webfetch', resource: '*', effect: 'deny' },
          { action: 'websearch', resource: '*', effect: 'deny' },
          { action: 'shell', resource: '*', effect: 'deny' },
          { action: 'shell', resource: 'node ../../engine/preview.mjs *', effect: 'allow' },
        ],
      },
    },
  }, null, 2));
  return true;
}

/**
 * Chạy `opencode run` headless. Prompt ghi ra .opencode-task.md trong cwd (giữ nguyên văn).
 * Trả { ok, error?, result? } (result = chữ agent trả lời).
 * restricted: ghi cấu hình khoá thư mục job + dùng agent "lumreels".
 * timeoutMs: mặc định 25 phút.
 */
export function runOpencode(cwd, prompt, log = console.log, { timeoutMs = 25 * 60 * 1000, model, restricted = false } = {}) {
  const bin = findOpencode();
  if (!bin) return Promise.resolve({ ok: false, error: 'Không tìm thấy lệnh opencode (đặt OPENCODE_BIN hoặc thêm vào PATH)' });
  const taskFile = path.join(cwd, '.opencode-task.md');
  fs.writeFileSync(taskFile, prompt);
  const agent = restricted && writeJailConfig(cwd) ? 'lumreels' : undefined;
  const message = 'Read .opencode-task.md in the current directory and follow it exactly. Work only inside this directory.';
  return new Promise((resolve) => {
    log(`opencode: ${bin}${model ? ' · model ' + model : ''}${agent ? ' · agent ' + agent : ''} (cwd ${cwd})`);
    const env = opencodeEnv({ LUMREELS_JAIL: path.resolve(cwd) });
    let p;
    try { p = spawnOpencode([...opencodeArgs({ model, agent }), message], { cwd, windowsHide: true, env }); }
    catch (e) { return resolve({ ok: false, error: e.message }); }
    const raw = fs.createWriteStream(path.join(cwd, 'opencode.stream.jsonl'));
    let buf = '';
    const texts = new Map(); // part.id → text cuối cùng của part đó
    let lastError = '';
    const timer = setTimeout(() => { log('opencode: quá thời gian, dừng'); p.kill(); }, timeoutMs);
    p.stdout.on('data', (d) => {
      raw.write(d);
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        const part = ev.part;
        if (part?.type === 'text' && typeof part.text === 'string') texts.set(part.id || String(texts.size), part.text);
        else if (part?.type === 'tool') log(`opencode → ${part.tool || part.name || 'tool'} ${JSON.stringify(part.state?.input || part.input || {}).slice(0, 140)}`);
        else if (ev.type === 'error') lastError = ev.error?.data?.message || ev.error?.message || JSON.stringify(ev.error || {}).slice(0, 300);
        else if (ev.type === 'retry') { lastError = ev.error?.message || lastError; log(`opencode: thử lại (${ev.error?.type || 'lỗi'}) ${String(lastError).slice(0, 200)}`); }
      }
    });
    let errText = '';
    p.stderr.on('data', (d) => { errText += d.toString(); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: 'spawn opencode lỗi: ' + e.message }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      raw.end();
      if (errText.trim()) log('opencode stderr: ' + errText.trim().slice(-1500));
      const text = [...texts.values()].join('');
      if (code !== 0) {
        return resolve({ ok: false, error: `opencode thoát mã ${code}: ${(lastError || errText || text || '').toString().trim().slice(-800)}` });
      }
      resolve({ ok: true, result: text });
    });
    p.stdin?.end();
  });
}

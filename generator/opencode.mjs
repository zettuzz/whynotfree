// "opencode" mode: runs OpenCode headless (`opencode run`) in the job directory.
// Long prompts are written to a .opencode-task.md file in cwd and the agent is told to read it
// (the command-line length limit on Windows is far lower than PROMPT.md).
// Output: --format json = one JSON event per line; text parts are collected into the answer.
// Child-process env: secret-carrying variables removed (see engine/sandbox.mjs stripSecrets), WHYNOTFREE_JAIL kept for the preview.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { stripSecrets } from '../engine/sandbox.mjs';

/** Finds the opencode command: OPENCODE_BIN → PATH → a few well-known locations. */
export function findOpencode() {
  if (process.env.OPENCODE_BIN && fs.existsSync(process.env.OPENCODE_BIN)) return process.env.OPENCODE_BIN;
  const which = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['opencode'], { encoding: 'utf8' });
  const hits = (which.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  // Windows: prefer .exe (spawnable directly), then .cmd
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
 * The real command to run OpenCode: { cmd, pre }. On Windows the .cmd shim / extensionless npm shim
 * cannot be spawned without a shell → read the shim to find the target .js and run it with this same node.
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

/** spawns opencode with the given arguments (via opencodeCommand). */
export function spawnOpencode(args, opts) {
  const c = opencodeCommand();
  if (!c) throw new Error('opencode command not found (install OpenCode or set OPENCODE_BIN)');
  return spawn(c.cmd, [...c.pre, ...args], opts);
}

/** Runs opencode non-interactively, collecting stdout: { ok, out?, error? }. */
function runOpencodeCli(args, { timeoutMs = 30_000 } = {}) {
  const c = opencodeCommand();
  if (!c) return { ok: false, error: 'opencode command not found' };
  const r = spawnSync(c.cmd, [...c.pre, ...args], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, env: opencodeEnv() });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: String(r.stderr || r.stdout || '').trim().slice(-400) || `opencode exited with code ${r.status}` };
  return { ok: true, out: r.stdout || '' };
}

/** provider/model, the model may contain "/", plus #variant. */
export const OPENCODE_MODEL_RE = /^[A-Za-z0-9][\w.:@~+-]*\/[\w.:@~+/-]+(?:#[\w.:-]+)?$/;

/** Valid OpenCode model (empty = undefined). Throws if malformed. */
export function normalizeOpencodeModel(v) {
  const s = String(v ?? '').trim();
  if (!s) return undefined;
  if (s.length > 200 || !OPENCODE_MODEL_RE.test(s)) throw new Error(`Invalid OpenCode model: ${s.slice(0, 120)} (needs the provider/model form)`);
  return s;
}

/** The OpenCode models currently available: { ok, models: ['provider/model', …], error? }. */
export function listOpencodeModels() {
  const r = runOpencodeCli(['models']);
  if (!r.ok) return { ok: false, models: [], error: r.error };
  const models = [...new Set(r.out.split(/\r?\n/).map((s) => s.trim()).filter((s) => OPENCODE_MODEL_RE.test(s)))];
  return { ok: true, models };
}

/** Strips // and /* *\/ comments (outside strings) + trailing commas, so opencode.jsonc can be read. */
function scanJsonc(s) {
  let out = '', str = false, esc = false, line = false, block = false, comments = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (line) { if (c === '\n') { line = false; out += c; } continue; }
    if (block) { if (c === '*' && n === '/') { block = false; i++; } continue; }
    if (str) { out += c; if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') { str = true; out += c; continue; }
    if (c === '/' && n === '/') { line = true; comments = true; i++; continue; }
    if (c === '/' && n === '*') { block = true; comments = true; i++; continue; }
    out += c;
  }
  return { text: out.replace(/,\s*([}\]])/g, '$1'), comments };
}

/** The OpenCode default currently in effect: { model, source, file? }. */
export function readOpencodeDefaultModel(cwd = process.cwd()) {
  const dir = path.resolve(cwd);
  // 1) ask OpenCode itself (global + project already merged, in priority order)
  const loc = '?location%5Bdirectory%5D=' + encodeURIComponent(dir.replace(/\\/g, '/'));
  const r = runOpencodeCli(['api', 'get', `/api/config${loc}`]);
  if (r.ok) {
    try {
      let found = null;
      for (const e of JSON.parse(r.out)) {
        const m = e?.info?.model;
        if (!m) continue;
        if (typeof m === 'string') found = m;
        else if (m.providerID && m.model) found = `${m.providerID}/${m.model}`;
      }
      if (found) return { model: found, source: 'opencode' };
    } catch { /* fall through to reading the file */ }
  }
  // 2) fallback: read the config file directly, low → high priority
  const home = os.homedir();
  const files = [
    path.join(home, '.config', 'opencode', 'opencode.json'), path.join(home, '.config', 'opencode', 'opencode.jsonc'),
    path.join(dir, 'opencode.json'), path.join(dir, 'opencode.jsonc'),
    path.join(dir, '.opencode', 'opencode.json'), path.join(dir, '.opencode', 'opencode.jsonc'),
  ];
  let found = null, from = null;
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    try {
      const m = JSON.parse(scanJsonc(fs.readFileSync(f, 'utf8')).text).model;
      if (typeof m === 'string') { found = m; from = f; }
      else if (m && m.providerID && m.model) { found = `${m.providerID}/${m.model}`; from = f; }
    } catch { /* broken file: skip */ }
  }
  return found ? { model: found, source: 'file', file: from } : { model: null, source: null };
}

/**
 * Writes the default model into the PROJECT config (opencode.json at the repo root) so the CLI in this directory
 * and OpenCode jobs share it. Never touches the global config. A .jsonc file with comments is refused.
 */
export function setOpencodeDefaultModel(cwd, model) {
  const id = normalizeOpencodeModel(model);
  if (!id) throw new Error('Missing model (provider/model form)');
  const dir = path.resolve(cwd);
  const files = ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'].map((f) => path.join(dir, f));
  const existing = files.find((f) => fs.existsSync(f));
  if (existing) {
    const raw = fs.readFileSync(existing, 'utf8');
    const parsed = scanJsonc(raw);
    if (parsed.comments) throw new Error(`${path.basename(existing)} has comments so it is not edited automatically; change "model" by hand.`);
    let cfg;
    try { cfg = JSON.parse(parsed.text); } catch { throw new Error(`Could not read ${path.basename(existing)} to edit it`); }
    cfg.model = id;
    fs.writeFileSync(existing, JSON.stringify(cfg, null, 2) + '\n');
    return { file: existing, model: id };
  }
  const f = path.join(dir, 'opencode.json');
  fs.writeFileSync(f, JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: id }, null, 2) + '\n');
  return { file: f, model: id };
}

/** Env for the OpenCode process: removes variables whose names contain KEY/TOKEN/SECRET/PASSWORD (L2). */
export function opencodeEnv(extra = {}) {
  return { ...stripSecrets(process.env), ...extra };
}

/** `opencode run` arguments: JSON per line, no interaction needed. `model` = "provider/model" (empty = the OpenCode config default). */
export function opencodeArgs({ model, agent } = {}) {
  return ['run', '--format', 'json', ...(model ? ['--model', model] : []), ...(agent ? ['--agent', agent] : [])];
}

/**
 * Project config for the job directory (only when running restricted): agent "whynotfree" edits only inside the job directory,
 * runs only the exact preview command; no network. The agent's rules are appended AFTER the global config so they beat the user's "allow".
 * If opencode.json already exists, leave it alone (never overwrite the user's config).
 */
export function writeJailConfig(cwd) {
  const f = path.join(cwd, 'opencode.json');
  if (fs.existsSync(f)) return false;
  fs.writeFileSync(f, JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    agents: {
      whynotfree: {
        description: 'WhynotFree scene builder: edits only inside the job folder, runs the preview command only, no network.',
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
 * Runs `opencode run` headless. The prompt is written to .opencode-task.md in cwd (verbatim).
 * Returns { ok, error?, result? } (result = text the agent replied).
 * restricted: writes the job-folder jail config + uses the "whynotfree" agent.
 * timeoutMs: 25 minutes by default.
 */
export function runOpencode(cwd, prompt, log = console.log, { timeoutMs = 25 * 60 * 1000, model, restricted = false } = {}) {
  const bin = findOpencode();
  if (!bin) return Promise.resolve({ ok: false, error: 'opencode command not found (set OPENCODE_BIN or add it to PATH)' });
  const taskFile = path.join(cwd, '.opencode-task.md');
  fs.writeFileSync(taskFile, prompt);
  const agent = restricted && writeJailConfig(cwd) ? 'whynotfree' : undefined;
  const message = 'Read .opencode-task.md in the current directory and follow it exactly. Work only inside this directory.';
  return new Promise((resolve) => {
    log(`opencode: ${bin}${model ? ' · model ' + model : ''}${agent ? ' · agent ' + agent : ''} (cwd ${cwd})`);
    const env = opencodeEnv({ WHYNOTFREE_JAIL: path.resolve(cwd) });
    let p;
    try { p = spawnOpencode([...opencodeArgs({ model, agent }), message], { cwd, windowsHide: true, env }); }
    catch (e) { return resolve({ ok: false, error: e.message }); }
    const raw = fs.createWriteStream(path.join(cwd, 'opencode.stream.jsonl'));
    let buf = '';
    let timedOut = false;
    const texts = new Map(); // part.id → the last text of that part
    let lastError = '';
    const timer = setTimeout(() => { timedOut = true; log(`opencode: over ${Math.round(timeoutMs / 1000)} seconds, stopping`); p.kill(); }, timeoutMs);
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
        else if (ev.type === 'retry') { lastError = ev.error?.message || lastError; log(`opencode: retry (${ev.error?.type || 'error'}) ${String(lastError).slice(0, 200)}`); }
      }
    });
    let errText = '';
    p.stderr.on('data', (d) => { errText += d.toString(); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: 'spawn opencode failed: ' + e.message }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      raw.end();
      if (errText.trim()) log('opencode stderr: ' + errText.trim().slice(-1500));
      const text = [...texts.values()].join('');
      if (code !== 0) {
        const detail = (lastError || errText || text || '').toString().trim().slice(-800);
        const why = timedOut ? `ran over ${Math.round(timeoutMs / 1000)} seconds so it was stopped` : code === null ? 'was stopped midway' : `exited with code ${code}`;
        return resolve({ ok: false, timedOut, error: `OpenCode ${why}${detail ? ': ' + detail : ''}` });
      }
      resolve({ ok: true, result: text });
    });
    p.stdin?.end();
  });
}

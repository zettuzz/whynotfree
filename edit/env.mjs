// WhynotFree Edit's private Python environment: venv paths, environment when calling Python,
// and the function running `lumedit` (the Python CLI) on a line protocol: "@progress {...}" and a final "@result {...}" line.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const EDIT = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.dirname(EDIT);
export const PACK = path.join(EDIT, 'askeditor'); // AskEditor code vendored here (MIT)
export const VENV = path.join(EDIT, '.venv');
export const LUMEDIT = path.join(EDIT, 'py', 'lumedit.py');
export const WHISPER_MODEL = process.env.LUMEDIT_WHISPER || 'large-v3';

/** Python in the private venv (never the system Python). */
export function venvPython() {
  const win = path.join(VENV, 'Scripts', 'python.exe');
  const nix = path.join(VENV, 'bin', 'python');
  return process.platform === 'win32' ? win : nix;
}

export const READY_MARK = path.join(VENV, '.lumedit-ready.json');
/**
 * Fully installed: venv python + setup's READY marker + the files it recorded (whisper model, face/person models,
 * fonts) still present. Returns {ready, missing[]}. Python packages are import-checked by setup before the marker is written.
 */
export function setupStatus() {
  const missing = [];
  if (!fs.existsSync(venvPython())) missing.push('the edit/.venv Python environment');
  let mark = null;
  try { mark = JSON.parse(fs.readFileSync(READY_MARK, 'utf8')); } catch { /* none yet */ }
  if (!mark) missing.push('the install-complete marker (run setup again)');
  else for (const f of mark.files || []) if (!fs.existsSync(f)) missing.push(path.basename(path.dirname(f)) + '/' + path.basename(f));
  return { ready: missing.length === 0, missing };
}
export function venvReady() { return setupStatus().ready; }

/** Folder holding the CUDA libraries from nvidia-* wheels in the venv (Linux needs LD_LIBRARY_PATH before Python runs). */
function cudaLibDirs() {
  if (process.platform !== 'linux') return [];
  const lib = path.join(VENV, 'lib');
  if (!fs.existsSync(lib)) return [];
  const out = [];
  for (const py of fs.readdirSync(lib)) {
    const nv = path.join(lib, py, 'site-packages', 'nvidia');
    if (!fs.existsSync(nv)) continue;
    for (const sub of fs.readdirSync(nv)) {
      const d = path.join(nv, sub, 'lib');
      if (fs.existsSync(d)) out.push(d);
    }
  }
  return out;
}

/** Environment for every Edit Python process. */
export function pyEnv(extra = {}) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  const libs = cudaLibDirs();
  return {
    ...env,
    PYTHONUTF8: '1', // Windows: cp1252 by default breaks non-ASCII text
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: PACK + (env.PYTHONPATH ? path.delimiter + env.PYTHONPATH : ''),
    FX_LANG: env.FX_LANG || 'vi',
    FX_WHISPER: env.FX_WHISPER || WHISPER_MODEL,
    FX_DEVICE: env.FX_DEVICE || 'auto',
    GLOG_minloglevel: '2',
    TF_CPP_MIN_LOG_LEVEL: '3',
    HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    ...(libs.length ? { LD_LIBRARY_PATH: [...libs, env.LD_LIBRARY_PATH].filter(Boolean).join(':') } : {}),
    ...extra,
  };
}

/**
 * Runs `python -X utf8 edit/py/lumedit.py <args>`. onProgress receives each "@progress" line's object. env: extra variables (e.g. FX_VCODEC_ARGS).
 * Returns {ok, result, code, log}. result = JSON of the last "@result" line.
 */
export function runLumedit(args, { onProgress, onLine, env = {}, timeoutMs = 3 * 60 * 60 * 1000, signal = null } = {}) {
  return new Promise((resolve) => {
    if (!venvReady()) return resolve({ ok: false, code: 3, error: 'Edit environment is not installed: run node edit/setup.mjs', log: '' });
    const p = spawn(venvPython(), ['-X', 'utf8', LUMEDIT, ...args], { cwd: PACK, env: pyEnv(env), windowsHide: true });
    let log = ''; let buf = ''; let result = null;
    const timer = setTimeout(() => { log += '\n[lumedit] timed out, stopping\n'; p.kill(); }, timeoutMs);
    // signal (AbortSignal, optional — long-clip cutting: the Stop button): cancel → stop the Python process
    const stop = () => { log += '\n[lumedit] cancelled\n'; p.kill(); };
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    const feed = (d) => {
      const s = d.toString();
      log += s; buf += s;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1);
        if (line.startsWith('@progress ')) { try { onProgress?.(JSON.parse(line.slice(10))); } catch { /* ignore */ } }
        else if (line.startsWith('@result ')) { try { result = JSON.parse(line.slice(8)); } catch { /* ignore */ } }
        else if (line.trim()) onLine?.(line);
      }
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, error: String(e), log }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (buf.startsWith('@result ')) { try { result = JSON.parse(buf.slice(8)); } catch { /* ignore */ } }
      const ok = code === 0 && result?.ok === true;
      resolve({ ok, code, result, log, error: ok ? undefined : (result?.error || log.trim().split(/\r?\n/).slice(-6).join('\n')) });
    });
  });
}

/** Total size of a folder (bytes), walking the tree, skipping symlinks. */
export function dirSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(f);
      else { try { total += fs.statSync(f).size; } catch { /* ignore */ } }
    }
  }
  return total;
}

export const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.round(n / 1e3)} KB`);

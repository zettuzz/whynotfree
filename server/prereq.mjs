// Check and install what is needed before building video, right inside the webapp:
//   opencode  → npm i -g opencode-ai   (Windows)  |  curl -fsSL https://opencode.ai/install | bash (khác)
//   voicesEn  → <app python> -m pip install kokoro soundfile   (English voices running locally)
//   voicesFil → <app python> -m pip install piper-tts           (Filipino voice, CPU-only)
//   voicesEdge→ <app python> -m pip install edge-tts            (online fallback voice)
//   ffmpeg / chrome / git / node / ollama → winget on Windows, brew on macOS (the System check offers these)
// Python installs always go to the interpreter the TTS actually runs on (engine/audio/python.mjs), never
// the plain `python` on PATH: they can be different versions and installing into the wrong one broke voices.
// Only runs FIXED commands (never user input), one install at a time, keeps the tail of the log for the page to show.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { findOpencode } from '../generator/opencode.mjs';
import { resolvePython, pythonCommand } from '../engine/audio/python.mjs';

const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const MAX_LINES = 160;

/** Interpreter the app's TTS runs on, as [cmd, ...args] (resolved and cached by ./engine/audio/python.mjs). */
const pyCmd = () => pythonCommand(resolvePython());

/** Is this Python module available (same interpreter as the TTS run). */
function hasPy(mod) {
  try {
    const c = pyCmd();
    const r = spawnSync(c[0], [...c.slice(1), '-c', `import importlib.util,sys;sys.exit(0 if importlib.util.find_spec('${mod}') else 1)`], { windowsHide: true, timeout: 15_000 });
    return r.status === 0;
  } catch { return false; }
}

let voiceCache = { at: 0, kokoro: false, soundfile: false };
function voicesEn() {
  if (Date.now() - voiceCache.at > 10_000) {
    voiceCache = { at: Date.now(), kokoro: hasPy('kokoro'), soundfile: hasPy('soundfile') };
  }
  return voiceCache;
}

/** Fixed install command per item (no user input). */
function installCommand(id) {
  const winget = (pkg) => ({ cmd: 'winget', args: ['install', '--id', pkg, '-e', '--accept-source-agreements', '--accept-package-agreements'] });
  const pip = (...pkgs) => { const c = pyCmd(); return { cmd: c[0], args: [...c.slice(1), '-m', 'pip', 'install', '--disable-pip-version-check', ...pkgs] }; };
  if (id === 'opencode') {
    if (process.platform === 'win32') {
      // spawning .cmd needs a shell; prefer npm-cli.js run by node itself to avoid the shell
      const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (fs.existsSync(cli)) return { cmd: process.execPath, args: [cli, 'i', '-g', 'opencode-ai'] };
      return { cmd: 'npm.cmd', args: ['i', '-g', 'opencode-ai'], shell: true };
    }
    return { cmd: 'sh', args: ['-c', 'curl -fsSL https://opencode.ai/install | bash'] };
  }
  if (id === 'voicesEn') return pip('--only-binary=:all:', 'kokoro', 'soundfile');
  if (id === 'voicesFil') return pip('piper-tts');
  if (id === 'voicesEdge') return pip('edge-tts');
  if (id === 'ffmpeg') return WIN ? winget('Gyan.FFmpeg') : MAC ? { cmd: 'brew', args: ['install', 'ffmpeg'] } : null;
  if (id === 'chrome') return WIN ? winget('Google.Chrome') : null;
  if (id === 'git') return WIN ? winget('Git.Git') : MAC ? { cmd: 'xcode-select', args: ['--install'] } : null;
  if (id === 'node') return WIN ? winget('OpenJS.NodeJS.LTS') : MAC ? { cmd: 'brew', args: ['install', 'node'] } : null;
  if (id === 'ollama') return WIN ? winget('Ollama.Ollama') : null;
  return null;
}

// ---------- install state (one at a time) ----------
let run = null; // { id, lines[], startedAt, endedAt, code }

function push(line) {
  const s = String(line).replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!s.trim()) return;
  run.lines.push(s);
  if (run.lines.length > MAX_LINES) run.lines.splice(0, run.lines.length - MAX_LINES);
}
function feed(stream) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    const parts = buf.split(/\r\n|\n|\r/); // pip draws its progress bar with \r
    buf = parts.pop();
    for (const p of parts) push(p);
  });
  stream.on('end', () => { if (buf) push(buf); buf = ''; });
}

export function installStatus() {
  if (!run) return { running: false, started: false };
  const running = run.code === null;
  return {
    running, started: true, id: run.id,
    ok: !running && run.code === 0,
    code: run.code,
    elapsedS: Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000),
    log: run.lines.slice(-40),
  };
}

/** Starts installing one item. Returns {started:true} | {started:false, reason}. */
export function startPrereqInstall(id) {
  if (run && run.code === null) return { started: false, reason: 'already installing' };
  const c = installCommand(String(id || ''));
  if (!c) return { started: false, reason: 'invalid item' };
  run = { id, lines: [], startedAt: Date.now(), endedAt: 0, code: null };
  const proc = spawn(c.cmd, c.args, {
    windowsHide: true, shell: !!c.shell, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUNBUFFERED: '1', PIP_PROGRESS_BAR: 'off' },
  });
  feed(proc.stdout); feed(proc.stderr);
  const cur = run;
  proc.on('error', (e) => { push('Could not run the install command: ' + e.message); cur.code = -1; cur.endedAt = Date.now(); });
  proc.on('close', (code) => { if (cur.code === null) { cur.code = code ?? -1; cur.endedAt = Date.now(); } voiceCache.at = 0; });
  return { started: true };
}

/** Present/missing state + the install currently running. */
export function prereqStatus() {
  const bin = findOpencode();
  const v = voicesEn();
  return {
    items: [
      { id: 'opencode', ok: !!bin, value: bin ? path.basename(bin) : null, fix: process.platform === 'win32' ? 'npm i -g opencode-ai' : 'curl -fsSL https://opencode.ai/install | bash' },
      { id: 'voicesEn', ok: v.kokoro && v.soundfile, missing: [!v.kokoro && 'kokoro', !v.soundfile && 'soundfile'].filter(Boolean), fix: `${pyCmd().join(' ')} -m pip install kokoro soundfile` },
    ],
    install: installStatus(),
  };
}

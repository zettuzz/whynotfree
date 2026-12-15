// Runs edit/setup.mjs from the UI ("Install now" button): one install at a time, keeps the last ~200 log lines so the page can show progress.
// The last setup line is the status word: READY | NEED_PYTHON | NEED_FFMPEG | NEED_NETWORK | NEED_NPM.
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EDIT, ROOT } from './env.mjs';

const WORDS = new Set(['READY', 'NEED_PYTHON', 'NEED_FFMPEG', 'NEED_NETWORK', 'NEED_NPM']);
const MAX_LINES = 200;

// Steps the user sees, guessed from the setup log lines
const STEPS = [
  [/^ffmpeg\/ffprobe missing/i, 'Check ffmpeg'],
  [/^Creating a private Python environment/i, 'Creating the Python environment'],
  [/^Installing Python packages/i, 'Installing Python packages (a few hundred MB)'],
  [/cuBLAS|cuDNN/i, 'Installing GPU support (~2 GB)'],
  [/fetching the .*model/i, 'Downloading face and person models'],
  [/fonts ready/i, 'Preparing caption fonts'],
  [/^Transcription model/i, 'Downloading the transcription model (~3 GB, the longest step)'],
  [/^Disk usage/i, 'Final check'],
];

let run = null; // {proc, lines[], step, startedAt, endedAt, code, word}

function push(line) {
  const s = line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!s.trim()) return;
  for (const [re, step] of STEPS) if (re.test(s.trim())) run.step = step;
  const w = s.trim();
  if (WORDS.has(w)) run.word = w;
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
  // Errors the user must fix (install Python/ffmpeg): the line right before the status word is the instruction
  let hint = '';
  if (!running && run.word && run.word !== 'READY') {
    const i = run.lines.lastIndexOf(run.word);
    hint = run.lines.slice(Math.max(0, i - 3), i).join('\n');
  }
  return {
    running, started: true, step: run.step,
    ok: !running && run.code === 0 && run.word === 'READY',
    word: run.word, code: run.code, hint,
    elapsedS: Math.round(((run.endedAt || Date.now()) - run.startedAt) / 1000),
    log: run.lines.slice(-40),
  };
}

/** Starts the install. Returns {started:true} or {started:false, reason}. */
export function startInstall() {
  if (run && run.code === null) return { started: false, reason: 'already installing' };
  run = { proc: null, lines: [], step: 'Starting', startedAt: Date.now(), endedAt: 0, code: null, word: '' };
  const proc = spawn(process.execPath, [path.join(EDIT, 'setup.mjs')], {
    cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUNBUFFERED: '1', PIP_PROGRESS_BAR: 'off' },
  });
  run.proc = proc;
  feed(proc.stdout); feed(proc.stderr);
  const cur = run;
  proc.on('error', (e) => { push('Could not run setup: ' + e.message); cur.code = -1; cur.endedAt = Date.now(); });
  proc.on('close', (code) => { if (cur.code === null) { cur.code = code ?? -1; cur.endedAt = Date.now(); } });
  return { started: true };
}

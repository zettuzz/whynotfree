#!/usr/bin/env node
// Sets up the WhynotFree Edit environment (safe to re-run, only does what is missing):
//   1. find Python 3.10–3.12 (installs NOTHING into the system Python) → create edit/.venv
//   2. pip install edit/askeditor/requirements.txt (+ brotli to read woff2 fonts)
//   3. NVIDIA GPU (Windows/Linux) → add cuBLAS + cuDNN (nvidia-* wheels) so whisper uses the GPU; --cpu skips it
//   4. MediaPipe models (face, person) — downloaded from the official repo, SHA-256 checked
//   5. Be Vietnam Pro TTF (assembled from engine/fonts) for draft subtitles
//   6. whisper large-v3 (~2.9 GB, into ~/.cache/huggingface) — downloaded on first run
// Last line: READY | NEED_PYTHON | NEED_FFMPEG | NEED_NETWORK | NEED_NPM
//   7. (optional, --ytdlp) yt-dlp into the venv so the "Cut long clips" tab can download YouTube links — the app also installs it from the "Install yt-dlp" button
//   node edit/setup.mjs [--cpu] [--skip-model] [--ytdlp]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EDIT, ROOT, PACK, VENV, venvPython, pyEnv, dirSize, fmtBytes, WHISPER_MODEL, READY_MARK } from './env.mjs';
import { YTDLP_MIN } from './ytdlp.mjs';

const args = new Set(process.argv.slice(2));
const say = (s) => console.log(s);
const sh = (cmd, a, opts = {}) => spawnSync(cmd, a, { encoding: 'utf8', windowsHide: true, ...opts });
const has = (cmd) => { const r = sh(cmd, ['-version']); return !r.error && r.status === 0; };
const fail = (word, msg) => { say(msg); say(word); process.exit(word === 'NEED_NETWORK' ? 3 : 2); };

// ---- 0. ffmpeg -------------------------------------------------------------------------------------
if (!has('ffmpeg') || !has('ffprobe')) {
  fail('NEED_FFMPEG', 'ffmpeg/ffprobe missing. Windows: winget install Gyan.FFmpeg · macOS: brew install ffmpeg · Ubuntu: sudo apt install ffmpeg');
}

// ---- 1. Python 3.10–3.12 → venv ----------------------------------------------------------------------
const okVersion = (cmd, pre = []) => {
  const r = sh(cmd, [...pre, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
  if (r.error || r.status !== 0) return null;
  const v = r.stdout.trim();
  return ['3.10', '3.11', '3.12'].includes(v) ? v : null;
};
function findPython() {
  if (process.env.LUMEDIT_PYTHON && okVersion(process.env.LUMEDIT_PYTHON)) return { cmd: process.env.LUMEDIT_PYTHON, pre: [] };
  for (const v of ['3.12', '3.11', '3.10']) {
    if (process.platform === 'win32' && okVersion('py', [`-${v}`])) return { cmd: 'py', pre: [`-${v}`] };
    if (okVersion(`python${v}`)) return { cmd: `python${v}`, pre: [] };
  }
  for (const c of ['python3', 'python']) if (okVersion(c)) return { cmd: c, pre: [] };
  return null;
}

let PY = venvPython();
if (!fs.existsSync(PY) || !okVersion(PY)) {
  const base = findPython();
  if (!base) {
    fail('NEED_PYTHON', 'Needs Python 3.10, 3.11 or 3.12 (the face/person/voice libraries have no 3.13+ builds).\n'
      + '  Windows: winget install Python.Python.3.12 · macOS: brew install python@3.12 · Ubuntu: sudo apt install python3.12-venv\n'
      + '  Or set LUMEDIT_PYTHON=<python path>.');
  }
  say(`Creating a private Python environment: ${path.relative(ROOT, VENV)} (with ${[base.cmd, ...base.pre].join(' ')})…`);
  const r = sh(base.cmd, [...base.pre, '-m', 'venv', '--clear', VENV], { stdio: 'inherit' });
  if (r.status !== 0) fail('NEED_PYTHON', 'Could not create the venv.');
  PY = venvPython();
}
const pip = (a, what) => {
  say(what);
  const r = sh(PY, ['-m', 'pip', 'install', '--disable-pip-version-check', '--quiet', ...a], { stdio: 'inherit' });
  if (r.status !== 0) fail('NEED_NETWORK', 'pip install failed. Check your connection and run again: node edit/setup.mjs');
};

// ---- 2. Python packages (re-installed only when requirements change) -------------------------------------------------
const reqFile = path.join(PACK, 'requirements.txt');
const stamp = path.join(VENV, '.lumedit-requirements.sha256');
const want = crypto.createHash('sha256').update(fs.readFileSync(reqFile)).update('brotli').digest('hex');
const importsOk = () => sh(PY, ['-c', 'import mediapipe, faster_whisper, cv2, PIL, numpy, brotli, fontTools']).status === 0;
if ((fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '') !== want || !importsOk()) {
  pip(['-r', reqFile, 'brotli'], 'Installing Python packages (a few hundred MB the first time)…');
  fs.writeFileSync(stamp, want + '\n');
}

// ---- 3. CUDA cho whisper -------------------------------------------------------------------------------
const gpu = !args.has('--cpu') && process.platform !== 'darwin' && sh('nvidia-smi', ['-L']).status === 0;
if (gpu) {
  const cudaOk = sh(PY, ['-c', 'import importlib.util as u, sys; sys.exit(0 if u.find_spec("nvidia.cublas") and u.find_spec("nvidia.cudnn") else 1)']).status === 0;
  if (!cudaOk) pip(['nvidia-cublas-cu12==12.9.*', 'nvidia-cudnn-cu12==9.*'], 'NVIDIA GPU found: installing cuBLAS + cuDNN into the venv (~2 GB) so transcription can use the GPU…');
} else {
  say(args.has('--cpu') ? 'Skipping GPU (--cpu).' : 'No NVIDIA GPU found: whisper runs on the CPU (much slower).');
}

// ---- 3b. yt-dlp (optional) ------------------------------------------------------------------------------
if (args.has('--ytdlp')) pip(['--upgrade', `yt-dlp[default]>=${YTDLP_MIN}`], `Installing yt-dlp ≥ ${YTDLP_MIN} (downloads YouTube videos for the Cut long clips tab)…`);

// ---- 4. model MediaPipe ------------------------------------------------------------------------------
{
  const r = sh(PY, ['-X', 'utf8', '-m', 'fx.core.models', 'fetch-vision'], { cwd: PACK, env: pyEnv(), stdio: 'inherit' });
  if (r.status !== 0) fail('NEED_NETWORK', 'Could not download the face/person models.');
}

// ---- 5. font Be Vietnam Pro TTF -------------------------------------------------------------------------
{
  const fontsSrc = path.join(ROOT, 'engine', 'fonts');
  if (!fs.existsSync(path.join(fontsSrc, 'be-vietnam-pro-vietnamese-700-normal.woff2'))) {
    fail('NEED_NPM', 'engine/fonts is missing (npm install has not been run in the WhynotFree root).');
  }
  const dest = path.join(PACK, 'fonts', 'BeVietnamPro');
  const r = sh(PY, ['-X', 'utf8', path.join(EDIT, 'py', 'fonts.py'), fontsSrc, dest], { env: pyEnv(), stdio: 'inherit' });
  if (r.status !== 0) fail('NEED_PYTHON', 'Could not build the Be Vietnam Pro font.');
  const lic = path.join(ROOT, 'node_modules', '@fontsource', 'be-vietnam-pro', 'LICENSE');
  if (fs.existsSync(lic)) fs.copyFileSync(lic, path.join(dest, 'OFL.txt'));
}

// ---- 6. whisper -------------------------------------------------------------------------------------
let modelDir = '';
if (!args.has('--skip-model')) {
  say(`Transcription model: ${WHISPER_MODEL} (first run downloads ~2.9 GB into the Hugging Face cache)…`);
  const r = sh(PY, ['-X', 'utf8', '-c', `from faster_whisper import download_model; print(download_model(${JSON.stringify(WHISPER_MODEL)}))`],
    { env: pyEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
  if (r.status !== 0) fail('NEED_NETWORK', 'Could not download the whisper model.');
  modelDir = r.stdout.trim().split(/\r?\n/).pop();
}

// ---- disk usage ------------------------------------------------------------------------------------------
const venvB = dirSize(VENV);
const modelsB = dirSize(path.join(PACK, 'models'));
const fontsB = dirSize(path.join(PACK, 'fonts', 'BeVietnamPro'));
let whisperB = 0;
if (modelDir) {
  // snapshots on Linux/macOS are symlinks to blobs: measure the whole model folder in the cache
  const repoDir = modelDir.split(/[\\/]snapshots[\\/]/)[0];
  whisperB = dirSize(repoDir);
}
say('');
say('Disk usage:');
say(`  ${path.relative(ROOT, VENV)}: ${fmtBytes(venvB)}${gpu ? ' (including cuBLAS + cuDNN)' : ''}`);
say(`  face/person models (${path.relative(ROOT, path.join(PACK, 'models'))}): ${fmtBytes(modelsB)}`);
say(`  font Be Vietnam Pro: ${fmtBytes(fontsB)}`);
if (modelDir) say(`  whisper ${WHISPER_MODEL}: ${fmtBytes(whisperB)} (${modelDir.replace(os.homedir(), '~')})`);
say(`  total: ${fmtBytes(venvB + modelsB + fontsB + whisperB)}`);
// ---- final check + READY marker (venvReady() reads it) ---------------------------------------------------------
{
  const r = sh(PY, ['-X', 'utf8', '-c', 'import mediapipe, faster_whisper, cv2, PIL, numpy, fontTools, ctranslate2; print("ok")'], { env: pyEnv() });
  if (r.status !== 0) fail('NEED_PYTHON', 'Python packages are incomplete: ' + (r.stderr || '').trim().split(/\r?\n/).pop());
  const files = [
    ...['blaze_face_short_range.tflite', 'selfie_segmenter.tflite', 'face_landmarker.task'].map((f) => path.join(PACK, 'models', f)),
    ...[600, 700, 800].map((w) => path.join(PACK, 'fonts', 'BeVietnamPro', `BeVietnamPro-${w}.ttf`)),
    ...(modelDir ? [path.join(modelDir, 'model.bin')] : []),
  ];
  const lost = files.filter((f) => !fs.existsSync(f));
  if (lost.length) fail('NEED_NETWORK', 'Files missing after install: ' + lost.join(', '));
  if (!modelDir) say('(--skip-model: READY not written because the whisper model is missing)');
  else fs.writeFileSync(READY_MARK, JSON.stringify({ at: new Date().toISOString(), whisper: WHISPER_MODEL, gpu, files }, null, 1));
}
say(`PYTHON ${PY}`);
say('READY');

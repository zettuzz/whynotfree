// Downloads YouTube videos for "cut long clips" via yt-dlp — an OPTIONAL dependency, installed into the Edit venv (pip, like edit/setup.mjs
// installs the other packages) when the user presses "Install yt-dlp" or runs `node edit/setup.mjs --ytdlp`.
// Safety: only http(s) URLs of youtube.com / youtu.be, rebuilt into https://www.youtube.com/watch?v=<id> (playlist
// and unknown params dropped); called with an ARGUMENT ARRAY (no shell); --ignore-config, --no-plugin-dirs (never reads the machine's
// config or plugins); --no-playlist; 1080p max; can be stopped midway (kills the whole process tree).
// Users may only download videos they have the right to use (the UI says so).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { venvPython, pyEnv, venvReady } from './env.mjs';

/** Minimum version (YouTube changes constantly: old versions break). Older than OLD_DAYS days → the UI suggests updating. */
export const YTDLP_MIN = '2025.11.12';
const OLD_DAYS = 120;
export const MAX_SECONDS = 4 * 3600;
const ID_RE = /^[A-Za-z0-9_-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be']);

/** User-pasted string → {id, url (canonical)} or null if it is not a valid YouTube video link. */
export function parseYouTubeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s || s.length > 500 || /\s/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || (u.port && !['80', '443'].includes(u.port))) return null;
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return null;
  let id = null;
  if (host.endsWith('youtu.be')) id = u.pathname.split('/')[1] || null;
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else { const m = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(u.pathname); id = m ? m[1] : null; }
  if (!id || !ID_RE.test(id)) return null;
  return { id, url: `https://www.youtube.com/watch?v=${id}` };
}

const cmpVer = (a, b) => { const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
let cached = null; // {at, v}

/** {installed, version, ok (≥ minimum), old (too old, should update), min}. Result kept 60 s. */
export function ytdlpStatus({ fresh = false } = {}) {
  if (!venvReady()) return { installed: false, version: null, ok: false, old: false, min: YTDLP_MIN, needEdit: true };
  if (!fresh && cached && Date.now() - cached.at < 60e3) return cached.v;
  const r = spawnSync(venvPython(), ['-m', 'yt_dlp', '--version'], { encoding: 'utf8', windowsHide: true, env: pyEnv(), timeout: 30e3 });
  const version = r.status === 0 ? String(r.stdout).trim().split(/\r?\n/).pop() : null;
  let old = false;
  if (version) { const m = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(version); if (m) old = (Date.now() - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400e3 > OLD_DAYS; }
  const v = { installed: !!version, version, ok: !!version && cmpVer(version, YTDLP_MIN) >= 0, old, min: YTDLP_MIN };
  cached = { at: Date.now(), v };
  return v;
}

let installing = null; // {lines, code, startedAt}
/** Installs / updates yt-dlp in the venv (pip, background). Returns {started} | {started:false, reason}. */
export function installYtDlp() {
  if (!venvReady()) return { started: false, reason: 'the Edit video part is not installed (node edit/setup.mjs)' };
  if (installing && installing.code === null) return { started: false, reason: 'yt-dlp is already installing' };
  const run = { lines: [], code: null, startedAt: Date.now() };
  installing = run;
  const p = spawn(venvPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade', `yt-dlp[default]>=${YTDLP_MIN}`],
    { env: { ...pyEnv(), PIP_PROGRESS_BAR: 'off' }, windowsHide: true });
  const feed = (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) { run.lines.push(l.trim()); if (run.lines.length > 60) run.lines.shift(); } };
  p.stdout.on('data', feed); p.stderr.on('data', feed);
  p.on('error', (e) => { run.lines.push(String(e)); run.code = -1; });
  p.on('close', (code) => { run.code = code ?? -1; cached = null; });
  return { started: true };
}
export function ytdlpInstallState() {
  if (!installing) return { running: false };
  return { running: installing.code === null, code: installing.code, ok: installing.code === 0, log: installing.lines.slice(-12) };
}

/** Kills the whole process tree (yt-dlp spawns ffmpeg children to merge picture + audio). */
export function killTree(p) {
  if (!p || p.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-p.pid, 'SIGKILL'); } catch { try { p.kill('SIGKILL'); } catch { /* already stopped */ } } }
}

function baseArgs() {
  return ['-m', 'yt_dlp', '--ignore-config', '--no-plugin-dirs', '--no-playlist', '--no-warnings', '--js-runtimes', `node:${process.execPath}`, '--no-remote-components'];
}

/** Runs yt-dlp, collects stdout; onLine(line). signal: AbortSignal (cancel → kill the tree). Returns {code, out, err}. */
function runY(args, { onLine, signal, timeoutMs = 0 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(venvPython(), [...baseArgs(), ...args], { env: pyEnv(), windowsHide: true, detached: process.platform !== 'win32' });
    let out = ''; let err = ''; const bufs = { o: '', e: '' };
    const stop = () => killTree(p);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    const timer = timeoutMs ? setTimeout(stop, timeoutMs) : null;
    // progress may go to stdout or stderr (depending on --print/--quiet): split lines from both
    const lines = (k, s) => { bufs[k] += s; let i; while ((i = bufs[k].search(/\r\n|\n|\r/)) >= 0) { const l = bufs[k].slice(0, i); bufs[k] = bufs[k].slice(i + 1).replace(/^\n/, ''); if (l.trim()) onLine?.(l.trim()); } };
    p.stdout.on('data', (d) => { const s = String(d); if (out.length < 4e6) out += s; lines('o', s); });
    p.stderr.on('data', (d) => { const s = String(d); err = (err + s).slice(-8000); lines('e', s); });
    p.on('error', (e) => { err += String(e); });
    p.on('close', (code) => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', stop); for (const k of ['o', 'e']) if (bufs[k].trim()) onLine?.(bufs[k].trim()); resolve({ code, out, err }); });
  });
}

export { runY as runYtDlp };
export const lastErr = (s) => String(s || '').trim().split(/\r?\n/).filter((l) => /ERROR|error/i.test(l)).pop() || String(s || '').trim().split(/\r?\n/).pop() || '';

/** Video info (no download): {id, title, duration, uploader, license, isLive}. Error → throw. */
export async function youtubeInfo(url, { signal } = {}) {
  const yt = parseYouTubeUrl(url);
  if (!yt) throw Object.assign(new Error('link is not a valid YouTube video (youtube.com/watch?v=… or youtu.be/…)'), { code: 400 });
  const r = await runY(['--skip-download', '--dump-single-json', yt.url], { signal, timeoutMs: 90e3 });
  if (signal?.aborted) throw new Error('cancelled');
  if (r.code !== 0) throw new Error('yt-dlp could not read the video: ' + lastErr(r.err).replace(/^ERROR:\s*/, '').slice(0, 300));
  let j; try { j = JSON.parse(r.out.trim().split(/\r?\n/).pop()); } catch { throw new Error('yt-dlp returned unexpected data'); }
  return { id: yt.id, url: yt.url, title: String(j.title || yt.id).slice(0, 200), duration: Number(j.duration) || null, uploader: String(j.uploader || j.channel || '').slice(0, 120),
    license: j.license ? String(j.license).slice(0, 120) : null, isLive: !!j.is_live || j.live_status === 'is_live' || j.live_status === 'is_upcoming',
    estBytes: estimateBytes(j) };
}

/**
 * Estimates the download size (bytes) from yt-dlp JSON: sum of filesize/filesize_approx of the chosen streams; none → tbr × duration;
 * still none → 1080p ~ 5 Mbit/s × duration. null if the duration is unknown.
 */
export function estimateBytes(j) {
  const dur = Number(j?.duration) || 0;
  const one = (f) => Number(f?.filesize) || Number(f?.filesize_approx) || (Number(f?.tbr) && dur ? (Number(f.tbr) * 1000 / 8) * dur : 0);
  const parts = Array.isArray(j?.requested_formats) && j.requested_formats.length ? j.requested_formats : [j];
  const sum = parts.reduce((a, f) => a + one(f), 0);
  if (sum > 0) return Math.round(sum);
  return dur ? Math.round((5e6 / 8) * dur) : null;
}
/** Free space needed: 2 × estimate (video + audio streams are separate before merging) + 1 GB spare. */
export const needBytesFor = (est) => (est ? est * 2 + 1e9 : null);
function freeAt(dir) { try { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; } }

/**
 * Downloads the video (≤ 1080p, merged mp4) to dir/source.<ext>. onProgress({pct, bytes, total, stage}). Returns {file, info}.
 * Checked first: not live, has a duration, ≤ 4 hours.
 */
export async function downloadYouTube(url, dir, { onProgress, signal, log = () => {} } = {}) {
  const st = ytdlpStatus();
  if (!st.installed) throw Object.assign(new Error('yt-dlp is not installed: press "Install yt-dlp" in the Cut long clips tab (or node edit/setup.mjs --ytdlp)'), { code: 412 });
  if (!st.ok) throw Object.assign(new Error(`yt-dlp ${st.version} is too old (needs ≥ ${YTDLP_MIN}): press "Update yt-dlp"`), { code: 412 });
  const info = await youtubeInfo(url, { signal });
  if (info.isLive) throw Object.assign(new Error('video is live: wait until it ends to download'), { code: 422 });
  if (!info.duration) throw Object.assign(new Error('unknown video duration'), { code: 422 });
  if (info.duration > MAX_SECONDS) throw Object.assign(new Error(`video is ${Math.round(info.duration / 60)} minutes long; max ${MAX_SECONDS / 3600} hours`), { code: 422 });
  log(`YouTube ${info.id}: "${info.title}" · ${Math.round(info.duration)} s${info.license ? ' · license ' + info.license : ''}${info.estBytes ? ` · ~${(info.estBytes / 1e9).toFixed(2)} GB` : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  const need = needBytesFor(info.estBytes); const free = freeAt(dir);
  if (need && free < need) throw Object.assign(new Error(`disk has ${(free / 1e9).toFixed(1)} GB free, need ≥ ${(need / 1e9).toFixed(1)} GB to download this video`), { code: 507 });
  let stage = 0; let last = -1; let file = null;
  const r = await runY([
    '-f', 'bv*[height<=1080]+ba/b[height<=1080]', '-S', 'res:1080,ext:mp4:m4a', '--merge-output-format', 'mp4',
    '--max-filesize', '20G', '--no-mtime', '--newline', '--progress',
    '--progress-template', 'download:@yt %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
    '--print', 'after_move:@file %(filepath)s',
    '-o', path.join(dir, 'source.%(ext)s'), info.url,
  ], {
    signal,
    onLine: (l) => {
      let m = /^@yt (\S+) (\S+) (\S+)/.exec(l);
      if (m) {
        const got = Number(m[1]) || 0; const tot = Number(m[2]) || Number(m[3]) || 0;
        const p = tot ? Math.min(100, (got / tot) * 100) : 0;
        if (p + 5 < last) stage++; // the 2nd stream (audio) starts
        last = p;
        onProgress?.({ pct: Math.round(stage === 0 ? p * 0.85 : 85 + p * 0.14), bytes: got, total: tot, stage });
        return;
      }
      m = /^@file (.+)$/.exec(l);
      if (m) file = m[1].trim();
    },
  });
  if (signal?.aborted) throw new Error('download cancelled');
  if (r.code !== 0) throw new Error('YouTube download failed: ' + lastErr(r.err).replace(/^ERROR:\s*/, '').slice(0, 300));
  if (!file || !fs.existsSync(file) || path.dirname(path.resolve(file)) !== path.resolve(dir)) {
    file = fs.readdirSync(dir).filter((f) => /^source\.(mp4|mkv|webm|mov)$/i.test(f)).map((f) => path.join(dir, f))[0] || null;
  }
  if (!file) throw new Error('download finished but no video file was found');
  onProgress?.({ pct: 100, stage });
  return { file, info };
}

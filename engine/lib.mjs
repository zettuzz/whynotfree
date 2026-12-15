// Shared by preview.mjs / render.mjs. Engine: HyperFrames (npm "hyperframes"), invoked through its local CLI.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripSecrets } from './sandbox.mjs';

export const ENGINE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.dirname(ENGINE);
const HF_BIN = path.join(ROOT, 'node_modules', 'hyperframes', 'bin', 'hyperframes.mjs');

// No telemetry, no update check at render time.
// HyperFrames' machine-wide render lock (HYPERFRAMES_RENDER_LOCK) gets stuck on Windows when several processes run at once
// (2026-11-27: 14 snapshot processes waited forever, lock directory empty) -> disable it and use our own queue (acquireSlot) that limits
// how many HyperFrames run in parallel (WHYNOTFREE_HF_SLOTS, default 3).
export function hfEnv() {
  const env = stripSecrets(process.env); // HyperFrames needs no keys at all (L2)
  return {
    ...env,
    HYPERFRAMES_NO_TELEMETRY: '1',
    HYPERFRAMES_NO_UPDATE_CHECK: '1',
    HYPERFRAMES_SKIP_SKILLS: '1',
    HYPERFRAMES_RENDER_LOCK: 'off',
    DO_NOT_TRACK: '1',
  };
}
export const HF_ENV = hfEnv();

const SLOT_DIR = path.join(os.tmpdir(), 'whynotfree-hf-slots');
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** Grabs 1 HyperFrames execution slot (shared across every process on the machine). Returns a release function. */
export async function acquireSlot({ max = Number(process.env.WHYNOTFREE_HF_SLOTS) || 3, onWait } = {}) {
  fs.mkdirSync(SLOT_DIR, { recursive: true });
  let warned = false;
  for (;;) {
    for (let i = 0; i < max; i++) {
      const f = path.join(SLOT_DIR, `slot-${i}`);
      try {
        fs.writeFileSync(f, String(process.pid), { flag: 'wx' });
        return () => { try { if (fs.readFileSync(f, 'utf8') === String(process.pid)) fs.rmSync(f); } catch { /* already released */ } };
      } catch {
        try {
          const pid = Number(fs.readFileSync(f, 'utf8'));
          const age = Date.now() - fs.statSync(f).mtimeMs;
          if (!pid || !pidAlive(pid) || age > hfTimeoutMs(600) + 60 * 1000) fs.rmSync(f, { force: true }); // slot of a dead process / stuck longer than the longest render ceiling
        } catch { /* file was just released */ }
      }
    }
    if (!warned && onWait) { onWait(); warned = true; }
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** Copies engine/{vendor,fonts,runtime} into <scene>/lib so the scene can import offline through ./lib/... paths */
export function syncLib(sceneDir) {
  const lib = path.join(sceneDir, 'lib');
  for (const sub of ['vendor', 'fonts', 'runtime']) {
    fs.cpSync(path.join(ENGINE, sub), path.join(lib, sub), { recursive: true, force: true });
  }
  return lib;
}

// L4: scenes from locked templates add these checks too (secondary layer; the primary layer is CSP + network-less Chromium, engine/sandbox.mjs).
const RESTRICTED_PATTERNS = [
  [/\bWebSocket\b/, 'WebSocket'], [/\bEventSource\b/, 'EventSource'], [/\bsendBeacon\b/, 'navigator.sendBeacon'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bRTCPeerConnection\b/, 'RTCPeerConnection'],
  [/\blocation\s*(?:\.\s*href\s*)?=(?!=)|\blocation\s*\.\s*(?:assign|replace)\s*\(/, 'location change'],
  [/\bwindow\s*\.\s*open\s*\(|\bopen\s*\(\s*["'`]/, 'window.open'],
  [/<iframe\b/i, '<iframe'], [/<object\b/i, '<object'], [/<embed\b/i, '<embed'], [/<form\b/i, '<form'],
  [/\bfile:/i, 'file:'], [/\bimportScripts\b/, 'importScripts'], [/\beval\s*\(/, 'eval('], [/\bnew\s+Function\b/, 'new Function'],
  [/\batob\s*\(/, 'atob('], [/\bimport\s*\(/, 'dynamic import()'], [/\bnew\s+(?:Shared)?Worker\b/, 'Worker'],
  [/<meta[^>]+http-equiv\s*=\s*["']?refresh/i, '<meta refresh'], [/<base\b/i, '<base'],
  [/\biframe\b|\bframes\s*\[|\b(?:window|self|top|parent|globalThis)\s*\[\s*\d/i, 'iframe / frames[…]'], [/\bString\s*\.\s*fromCharCode\b/, 'String.fromCharCode'],
  [/\b(?:top|parent|opener)\s*\.\s*location\b/, 'top/parent.location'],
];
/** fetch( with a non-string argument or anything other than './lib/…' -> error (locked scenes may only read engine assets). */
function badFetches(html) {
  const out = [];
  for (const m of html.matchAll(/\bfetch\s*\(\s*([^)]{0,80})/g)) {
    if (!/^["'`]\.\/lib\/[\w./-]+["'`]/.test(m[1].trim())) out.push(m[0].slice(0, 60));
  }
  return out;
}

/** Quick lint of index.html against AUTHORING.md. Returns {errors, warnings, meta}. restricted: adds the L4 rules of locked templates. */
/** expect: job {width, height} (the chosen aspect ratio) -> #root must be exactly that size. */
export function lintScene(sceneDir, { restricted = false, expect = null } = {}) {
  const errors = [];
  const warnings = [];
  const file = path.join(sceneDir, 'index.html');
  if (!fs.existsSync(file)) return { errors: [`Cannot find ${file}`], warnings, meta: null };
  const html = fs.readFileSync(file, 'utf8');
  const remote = html.match(/(?:src|href)\s*=\s*["']\s*(?:https?:)?\/\/[^"']+/gi) || [];
  const remoteCss = html.match(/@import\s+url\(\s*["']?(?:https?:)?\/\//gi) || [];
  const fetches = html.match(/\bfetch\s*\(\s*["'`]https?:/gi) || [];
  for (const r of [...remote, ...remoteCss, ...fetches]) errors.push(`Network requests at render time are forbidden: ${r.slice(0, 80)}`);
  if (/Math\.random\s*\(/.test(html)) errors.push('Uses Math.random() -> not deterministic. Use VideoScene.rng(seed).');
  if (/Date\.now\s*\(|performance\.now\s*\(|new Date\s*\(\s*\)/.test(html)) errors.push('Uses the real clock (Date.now/performance.now) -> cannot be seeked. Everything must be a function of t.');
  if (/requestAnimationFrame\s*\(/.test(html)) warnings.push('requestAnimationFrame found: do not run your own animation loop, only draw inside render(t).');
  if (!/VideoScene\.define\s*\(/.test(html)) errors.push('Missing VideoScene.define({ duration, fps, render(t) }).');
  if (!/lib\/runtime\/scene\.js/.test(html)) errors.push('Missing <script src="./lib/runtime/scene.js">.');
  if (!/lib\/vendor\/gsap\.min\.js/.test(html)) errors.push('Missing <script src="./lib/vendor/gsap.min.js"> (the HyperFrames bridge needs GSAP).');
  const rootTag = html.match(/<div[^>]*id=["']root["'][^>]*>/i);
  let meta = null;
  if (!rootTag) errors.push('Missing <div id="root" ...> with data-duration/data-width/data-height.');
  else {
    const attr = (n) => (rootTag[0].match(new RegExp(`data-${n}=["']([^"']+)["']`)) || [])[1];
    meta = { duration: Number(attr('duration')), width: Number(attr('width')), height: Number(attr('height')), fps: Number(attr('fps') || 30) };
    if (!(meta.duration > 0)) errors.push('#root is missing data-duration (seconds).');
    if (!meta.width || !meta.height) errors.push('#root is missing data-width / data-height.');
    if (!rootTag[0].includes('data-composition-id')) errors.push('#root is missing data-composition-id="main".');
    if (expect && meta.width && meta.height && (meta.width !== expect.width || meta.height !== expect.height)) {
      errors.push(`Frame ${meta.width}×${meta.height} is wrong: this job chose the ${expect.width}×${expect.height} frame. Fix data-width/data-height of #root, the html/body/#root sizes and width/height in VideoScene.define.`);
    }
    const def = html.match(/VideoScene\.define\s*\(\s*\{[^]*?\bwidth\s*:\s*(\d+)\s*,\s*height\s*:\s*(\d+)/);
    if (def && meta.width && meta.height && (Number(def[1]) !== meta.width || Number(def[2]) !== meta.height)) {
      errors.push(`VideoScene.define width/height (${def[1]}×${def[2]}) does not match #root (${meta.width}×${meta.height}).`);
    }
  }
  if (restricted) {
    for (const [re, name] of RESTRICTED_PATTERNS) if (re.test(html)) errors.push(`Locked scenes may not use ${name} (only ./lib, no network requests, no opening other pages).`);
    for (const f of badFetches(html)) errors.push(`Locked scenes may only fetch('./lib/…'): ${f}`);
  }
  const fonts = lintFonts(html);
  errors.push(...fonts.errors);
  warnings.push(...fonts.warnings);
  return { errors, warnings, meta };
}

// ---------- font ----------
const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'emoji', 'math', 'inherit', 'initial', 'unset', 'revert']);
/** List of fonts the engine has (engine/fonts/fonts.json, generated by setup.mjs). */
export function availableFonts() {
  try { return JSON.parse(fs.readFileSync(path.join(ENGINE, 'fonts', 'fonts.json'), 'utf8')); } catch { return []; }
}
function splitFamilies(list) {
  return list.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}
/** Static check: every declared font-family (CSS, inline style, ctx.font, fontFamily in JS, CSS variables) must exist in fonts.css. */
export function lintFonts(html) {
  const errors = [];
  const warnings = [];
  const have = new Set(availableFonts().map((f) => f.family.toLowerCase()));
  if (!have.size) return { errors, warnings: ['No engine/fonts/fonts.json yet (run npm install) - skipping font check'] };
  const used = new Set();
  const add = (list) => { for (const f of splitFamilies(list)) if (!/^var\(/.test(f) && !/[${}]/.test(f)) used.add(f); };
  // CSS: font-family: …; and JS: fontFamily = '…' / style.fontFamily
  for (const m of html.matchAll(/font-family\s*:\s*([^;}{<>\n]+)/gi)) add(m[1]);
  for (const m of html.matchAll(/fontFamily\s*[:=]\s*(["'`])([^"'`]+)\1/g)) add(m[2]);
  // Shorthand / ctx.font: take quoted names, or the run after the font size (… 120px Oswald, sans-serif)
  for (const m of html.matchAll(/(?:\bfont\s*:|\.font\s*=)\s*([^;\n]+)/g)) {
    const v = m[1];
    for (const q of v.matchAll(/(["'])([A-Za-z][A-Za-z0-9 ]*[A-Za-z0-9])\1/g)) {
      if (/\d|\b(px|em)\b/.test(v) && !/^(px|em|rem|pt|bold|normal|italic)$/i.test(q[2])) used.add(q[2].trim());
    }
    const after = v.match(/\d(?:px|em|rem|pt|%)(?:\s*\/\s*[\d.]+\w*)?\s+([A-Za-z][^"'`;]*?)(?:["'`;]|$)/);
    if (after && !/var\(/.test(after[1])) add(after[1]);
  }
  // CSS variable holding a font list (e.g. --display: 'Oswald', sans-serif)
  for (const m of html.matchAll(/--[\w-]+\s*:\s*([^;}{]+)/g)) {
    if (/\b(serif|sans-serif|monospace|cursive)\b/.test(m[1]) || /^\s*["'][A-Z]/.test(m[1])) add(m[1]);
  }
  const bad = [...used].filter((f) => !GENERIC_FAMILIES.has(f.toLowerCase()) && !have.has(f.toLowerCase()));
  for (const f of bad) errors.push(`Font not in the list: "${f}" - not present in engine/fonts (it will fall back to a system font). See the mapping table in AUTHORING §4.`);
  if (/₫|&#8363;|&#x20ab;|\\u20ab/i.test(html)) {
    warnings.push('Contains the "₫" symbol: many fonts draw it wrong or misalign it -> write "đ" (e.g. 3.000.000đ) or "VNĐ" (AUTHORING §5).');
  }
  for (const m of html.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) {
    if (Number(m[1]) < 28) { warnings.push(`font-size ${m[1]}px is < 28px: text too small on a 1080 short edge (minimum 28px, primary text ≥ 40px).`); break; }
  }
  if (/-webkit-text-stroke/.test(html) && !/paint-order\s*:\s*stroke/.test(html)) {
    warnings.push('Has -webkit-text-stroke without paint-order: stroke fill -> the stroke eats into the glyphs. Add paint-order: stroke fill (AUTHORING §5).');
  }
  return { errors, warnings, used: [...used] };
}

/** Limit one HyperFrames run by scene duration: 10 minutes + 2 minutes per 8 seconds of video, capped at 3 hours. */
export function hfTimeoutMs(durationS = 8) {
  return Math.min(180, 10 + 2 * Math.ceil(Math.max(0, Number(durationS) || 8) / 8)) * 60 * 1000;
}
/** data-duration of <sceneDir>/index.html (args[1] of snapshot/render); if unreadable -> 8. */
function sceneDuration(sceneDir) {
  try { return Number(/data-duration=["']([\d.]+)["']/.exec(fs.readFileSync(path.join(sceneDir, 'index.html'), 'utf8'))?.[1]) || 8; } catch { return 8; }
}

/** Runs the HyperFrames CLI: waits for a free slot (acquireSlot) with a time limit (based on scene duration, hfTimeoutMs) so it never hangs forever. */
export async function runHF(args, { cwd, onLine, env, timeoutMs = hfTimeoutMs(sceneDuration(args[1] || cwd || '.')) } = {}) {
  const release = await acquireSlot({ onWait: () => onLine?.('waiting for a HyperFrames slot (several renders are running at once)…') });
  try {
    return await new Promise((resolve) => {
      const p = spawn(process.execPath, [HF_BIN, ...args], { cwd, env: { ...hfEnv(), ...(env || {}) }, windowsHide: true });
      let out = '';
      const timer = setTimeout(() => { out += `\n[whynotfree] HyperFrames exceeded ${Math.round(timeoutMs / 1000)}s, stopping\n`; p.kill(); }, timeoutMs);
      const feed = (d) => {
        const s = d.toString();
        out += s;
        if (onLine) for (const l of s.split(/\r?\n/)) if (l.trim()) onLine(l);
      };
      p.stdout.on('data', feed);
      p.stderr.on('data', feed);
      p.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + String(e) }); });
      p.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
    });
  } finally {
    release();
  }
}

export function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const { timeoutMs, ...rest } = opts;
    const p = spawn(cmd, args, { windowsHide: true, ...rest });
    let out = '';
    const timer = timeoutMs ? setTimeout(() => { out += `
[exceeded ${timeoutMs / 1000}s, stopping]`; p.kill('SIGKILL'); }, timeoutMs) : null;
    p.on('close', () => timer && clearTimeout(timer));
    p.stdout?.on('data', (d) => (out += d));
    p.stderr?.on('data', (d) => (out += d));
    p.on('error', (e) => resolve({ code: -1, out: String(e) }));
    p.on('close', (code) => resolve({ code, out }));
  });
}

export function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('-')) {
      const k = a.replace(/^-+/, '');
      const v = argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true;
      opt[k] = v;
    } else pos.push(a);
  }
  return { pos, opt };
}

export async function probe(file) {
  const r = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_frames,pix_fmt:format=duration', '-of', 'json', file]);
  try { return JSON.parse(r.out); } catch { return null; }
}

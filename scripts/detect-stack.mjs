#!/usr/bin/env node
// Classifies an animation-style repo before installing it as a WhynotFree template:
//   three3d   → a browser three.js engine (vendor the engine, engine: three3d)
//   browser2d → browser HTML/canvas/SVG/DOM (distil into standard guidance)
//   offline   → Blender / After Effects / Python renderer (guidance-only distillation)
//   unknown   → needs a human look
// Read-only, no network. Usage: node scripts/detect-stack.mjs <repo path> [--json]
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const repo = args.find((a) => !a.startsWith('--'));
const json = args.includes('--json');
if (!repo) { console.error('usage: node scripts/detect-stack.mjs <repo path> [--json]'); process.exit(2); }
if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) { console.error(`not a folder: ${repo}`); process.exit(2); }

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'venv', '.venv', '__pycache__', '.cache', 'coverage']);
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.html', '.htm', '.py', '.json', '.md', '.sh', '.ps1']);
const MAX_FILES = 4000, MAX_TEXT = 400, MAX_BYTES = 200 * 1024;

const ext = {};
const files = [];
let textSeen = 0;
(function walk(dir, depth = 0) {
  if (depth > 8 || files.length >= MAX_FILES) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (files.length >= MAX_FILES) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, depth + 1); continue; }
    if (!e.isFile()) continue;
    const x = path.extname(e.name).toLowerCase();
    ext[x] = (ext[x] || 0) + 1;
    files.push(p);
  }
})(repo);

const evidence = [];
const has = (k) => (ext[k] || 0) > 0;

// ---- package.json dependencies ----
const deps = new Set();
const pkgFile = files.find((f) => path.basename(f) === 'package.json' && !f.includes('node_modules'));
if (pkgFile) {
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    for (const k of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) })) deps.add(k);
    if (pkg.dependencies?.three || pkg.devDependencies?.three) evidence.push(`package.json depends on three`);
    for (const d of ['postprocessing', 'n8ao', '@react-three/fiber', 'remotion', 'puppeteer', 'puppeteer-core', 'gsap', 'p5']) if (deps.has(d)) evidence.push(`package.json depends on ${d}`);
  } catch { /* unreadable package.json: ignore */ }
}

// ---- text scans (bounded) ----
const patterns = [
  [/\bfrom\s+['"]three(\/|['"])|\brequire\s*\(\s*['"]three['"]\)|three\.module\.js/, 'imports three.js'],
  [/\bfrom\s+['"]postprocessing['"]|\bn8ao['"]/, 'imports a post-processing lib'],
  [/import\s+bpy\b|\bbpy\.(ops|data|context)\b/, 'Blender Python (bpy)'],
  [/\bpuppeteer\b/, 'puppeteer render script'],
  [/\bTHREE\.(Scene|WebGLRenderer|PerspectiveCamera)\b/, 'three.js scene code'],
  [/\bcanvas\.getContext\(\s*['"]2d['"]\s*\)|\brequestAnimationFrame\b.*\bctx\b/s, 'canvas 2D drawing'],
  [/\bnew\s+THREE\.(GLTFLoader|BoxGeometry|Mesh)\b/, 'three.js objects'],
];
const seen = new Set();
for (const f of files) {
  if (textSeen >= MAX_TEXT) break;
  if (!TEXT_EXT.has(path.extname(f).toLowerCase())) continue;
  let st; try { st = fs.statSync(f); } catch { continue; }
  if (st.size > MAX_BYTES) continue;
  textSeen++;
  let s = '';
  try { s = fs.readFileSync(f, 'utf8'); } catch { continue; }
  for (const [re, label] of patterns) if (re.test(s) && !seen.has(label)) { seen.add(label); evidence.push(`${label} (${path.relative(repo, f)})`); }
}

// ---- classification ----
const glb = (ext['.glb'] || 0) + (ext['.gltf'] || 0);
const blend = (ext['.blend'] || 0) + (ext['.blend1'] || 0);
if (glb) evidence.push(`${glb} .glb/.gltf asset(s)`);
if (blend) evidence.push(`${blend} .blend file(s)`);

const isOffline = blend > 0 || seen.has('Blender Python (bpy)');
const isThree = deps.has('three') || seen.has('imports three.js') || seen.has('three.js scene code') || seen.has('three.js objects');
const isBrowser = has('.html') || has('.js') || has('.mjs') || has('.ts') || has('.tsx');

let stack = 'unknown', recommended = 'manual-review', templateEngine = null;
if (isOffline) {
  stack = 'offline';
  recommended = 'distill-guidance-only (cannot run in the browser; absorb the style into guidance)';
} else if (isThree) {
  stack = 'three3d';
  recommended = 'vendor-engine (copy the engine into engine/vendor/3d-shorts, set engine: three3d)';
  templateEngine = 'three3d';
  if (glb) evidence.push('3D assets available for the cast');
} else if (isBrowser) {
  stack = 'browser2d';
  recommended = 'distil-guidance (write a standard template guidance; HyperFrames renders it)';
} else {
  evidence.push('no browser code, no 3D deps, no Blender files found');
}

const counts = Object.fromEntries(Object.entries(ext).sort((a, b) => b[1] - a[1]).slice(0, 12));
const result = { repo: path.resolve(repo), stack, template_engine: templateEngine, recommended, evidence, counts };

if (json) { console.log(JSON.stringify(result, null, 2)); process.exit(0); }
console.log(`Repo:    ${result.repo}`);
console.log(`Stack:   ${stack}`);
console.log(`Template engine: ${templateEngine || '(standard HyperFrames scene)'}`);
console.log(`Recommend: ${recommended}`);
console.log('Evidence:');
for (const e of evidence) console.log('  - ' + e);
console.log('Files:');
for (const [k, v] of Object.entries(counts)) console.log(`  ${String(v).padStart(5)}  ${k}`);

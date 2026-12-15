#!/usr/bin/env node
// Build the static WhynotFree site: site/src → site/dist.
//   node site/build.mjs            (incremental: skips videos already encoded whose source is unchanged)
//   node site/build.mjs --force    (re-encode everything)
// Only reads tests/lumfin/, jobs/, templates/catalog.json + guidance/. Only writes inside site/.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SITE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(SITE);
const SRC = path.join(SITE, 'src');
const DIST = path.join(SITE, 'dist');
const MEDIA = path.join(DIST, 'media');
const CACHE_FILE = path.join(SITE, '.build-cache.json');
const RESULTS = path.join(ROOT, 'tests', 'lumfin', 'results');
const SCRIPTS = path.join(ROOT, 'tests', 'lumfin', 'scripts');
const GUIDANCE = path.join(ROOT, 'templates', 'guidance');
const JOBS = path.join(ROOT, 'jobs');

const SITE_URL = 'https://reels.lumtek.net';
const GITHUB = 'https://github.com/zettuzz/whynotfree';
const MIN_SCORE = 6;
const MAX_BYTES = 1.5 * 1024 * 1024;
const ENC_VERSION = 'v1-720x1280-crf28';
const FORCE = process.argv.includes('--force');
const PARALLEL = 3;

// Style names + blurbs come from templates/catalog.json (our own wording, never the reference video's name or description).
const CATALOG = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'catalog.json'), 'utf8')).map((t) => [t.id, t]));
// Hero video: the first id present in the list, otherwise the highest score.
const FEATURED = ['017', '001', '007'];

const GROUPS = { faceless: 'Faceless storytelling', ads: 'Brand ads', 'multi-style': 'Faceless storytelling', 'viet-nam': 'Localised for Vietnam' };
const GROUP_KEY = { faceless: 'faceless', ads: 'ads', 'multi-style': 'faceless', 'viet-nam': 'viet-nam' };
const TECH_LABEL = { '2d': '2D', '3d': '3D', shader: 'Shader' };

// ---------- helpers ----------
const log = (...a) => console.log(...a);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const fmtMB = (b) => (b / 1024 / 1024).toFixed(2) + ' MB';

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited with code ${code}: ${err.slice(-600)}`))));
  });
}
async function probe(file) {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file]);
  const j = JSON.parse(out);
  return { hasAudio: (j.streams || []).some((s) => s.codec_type === 'audio'), duration: Number(j.format?.duration) || 8 };
}
function frontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const o = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*?)\s*$/);
    if (kv) o[kv[1]] = kv[2].replace(/^"|"$/g, '');
  }
  return o;
}
function techTags(raw) {
  const t = String(raw || '').toLowerCase();
  const tags = [];
  if (t.includes('three')) tags.push('3d');
  if (t.includes('webgl-shader')) tags.push('shader');
  if (!tags.length) tags.push('2d');
  return tags;
}
function autoName(genre) {
  const g = String(genre || 'Style template').split('/')[0].replace(/["()]/g, '').trim();
  return g.charAt(0).toUpperCase() + g.slice(1);
}
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) copyDir(a, b);
    else if (e.name !== 'index.html') fs.copyFileSync(a, b);
  }
}
function dirSize(d) {
  let n = 0, files = 0;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { const r = dirSize(p); n += r.n; files += r.files; } else { n += fs.statSync(p).size; files++; }
  }
  return { n, files };
}
async function pool(items, n, fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); }));
}

// ---------- 1. collect the video list ----------
function collect() {
  const items = [];
  if (!fs.existsSync(RESULTS)) return items;
  for (const f of fs.readdirSync(RESULTS).filter((x) => x.endsWith('.json')).sort()) {
    const r = readJson(path.join(RESULTS, f));
    if (!r || r.stage !== 'rendered' || !(Number(r.score) >= MIN_SCORE) || r.fontOk === false || !r.jobId) continue;
    const id = String(r.id).padStart(3, '0');
    const src = path.join(JOBS, r.jobId, 'out.mp4');
    const gPath = path.join(GUIDANCE, `${id}.md`);
    if (!fs.existsSync(src) || !fs.existsSync(gPath)) continue;
    const fm = frontmatter(fs.readFileSync(gPath, 'utf8'));
    const scriptFile = path.join(SCRIPTS, `${id}.txt`);
    const script = fs.existsSync(scriptFile) ? fs.readFileSync(scriptFile, 'utf8').trim() : '';
    const name = CATALOG[id]?.name || autoName(fm.genre);
    const blurb = CATALOG[id]?.blurb || '';
    items.push({
      id, name, blurb, score: Number(r.score),
      group: GROUP_KEY[fm.category] || 'faceless',
      tech: techTags(fm.technique),
      difficulty: Number(fm.difficulty) || null,
      script, src,
    });
  }
  items.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return items;
}

// ---------- 2. compress video + poster ----------
async function encode(item, cache) {
  const st = fs.statSync(item.src);
  const key = `${ENC_VERSION}|${st.size}|${Math.round(st.mtimeMs)}`;
  const mp4 = path.join(MEDIA, `${item.id}.mp4`);
  const webp = path.join(MEDIA, `${item.id}.webp`);
  if (!FORCE && cache[item.id]?.key === key && fs.existsSync(mp4) && fs.existsSync(webp)) {
    Object.assign(item, cache[item.id].meta);
    return 'skip';
  }
  const { hasAudio, duration } = await probe(item.src);
  const vf = 'scale=720:1280:flags=lanczos,format=yuv420p';
  const audio = hasAudio ? ['-c:a', 'aac', '-b:a', '96k', '-ac', '2'] : ['-an'];
  const tmp = mp4 + '.tmp.mp4';
  let crf = 28;
  for (let i = 0; i < 4; i++) {
    const rate = i < 3 ? ['-crf', String(crf)]
      // last pass: force a bitrate that fits the target size
      : ['-b:v', `${Math.floor((MAX_BYTES * 8 * 0.92) / duration / 1000) - (hasAudio ? 96 : 0)}k`, '-maxrate', '2000k', '-bufsize', '2000k'];
    await run('ffmpeg', ['-y', '-v', 'error', '-i', item.src, '-vf', vf, '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high',
      ...rate, ...audio, '-movflags', '+faststart', tmp]);
    if (fs.statSync(tmp).size <= MAX_BYTES) break;
    crf += 3;
  }
  fs.renameSync(tmp, mp4);
  const at = Math.min(3, Math.max(0, duration - 0.5));
  await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(at), '-i', item.src, '-frames:v', '1', '-vf', 'scale=720:1280:flags=lanczos',
    '-c:v', 'libwebp', '-quality', '72', webp]);
  const meta = { duration: Math.round(duration * 10) / 10, hasAudio, bytes: fs.statSync(mp4).size };
  Object.assign(item, meta);
  cache[item.id] = { key, meta };
  return 'encoded';
}

async function ogImage(item) {
  const out = path.join(DIST, 'og.jpg');
  const src = path.join(MEDIA, `${item.id}.webp`);
  const marker = path.join(SITE, '.og-source');
  const sig = `${item.id}|${fs.statSync(src).mtimeMs}`;
  if (!FORCE && fs.existsSync(out) && fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === sig) return;
  // 1200×630: the poster itself is the blurred background, with the portrait poster in the middle.
  await run('ffmpeg', ['-y', '-v', 'error', '-i', src, '-filter_complex',
    '[0:v]scale=1200:-1,crop=1200:630,gblur=sigma=30,eq=brightness=-0.12[bg];[0:v]scale=-1:570[fg];[bg][fg]overlay=(W-w)/2:30',
    '-frames:v', '1', '-q:v', '3', out]);
  fs.writeFileSync(marker, sig);
}

// ---------- 3. HTML ----------
// Media file version (from the encode time) so Cloudflare does not serve a stale copy when a video is rebuilt.
function V(id) {
  try { return Math.floor(fs.statSync(path.join(MEDIA, `${id}.mp4`)).mtimeMs / 1000).toString(36); } catch { return '0'; }
}
function cardHtml(it, i) {
  const tags = [GROUPS[it.group], ...it.tech.map((t) => TECH_LABEL[t])];
  return `<li class="card" data-group="${it.group}" data-tech="${it.tech.join(' ')}">
  <div class="card-media" data-id="${it.id}">
    <img src="media/${it.id}.webp?v=${V(it.id)}" alt="" width="720" height="1280" loading="${i < 4 ? 'eager' : 'lazy'}" decoding="async">
    <video muted loop playsinline preload="none" data-src="media/${it.id}.mp4?v=${V(it.id)}" width="720" height="1280" aria-label="Sample video #${it.id}: ${esc(it.name)}"></video>
    <button class="play" type="button" aria-label="Play sample #${it.id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-play" d="M8 5.5v13l11-6.5z"/><path class="i-pause" d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg></button>
  </div>
  <div class="card-body">
    <p class="card-id">Template #${it.id}</p>
    <h3 class="card-name">${esc(it.name)}</h3>
    ${it.blurb ? `<p class="card-blurb">${esc(it.blurb)}</p>` : ''}
    <p class="card-tags">${tags.map((t) => `<span>${esc(t)}</span>`).join('')}</p>
    ${it.script ? `<button class="card-more" type="button" data-id="${it.id}">See the content</button>` : ''}
  </div>
</li>`;
}

function render(items, featured) {
  const tpl = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
  const count = (k) => items.filter((it) => it.group === k).length;
  const techCount = (k) => items.filter((it) => it.tech.includes(k)).length;
  const vars = {
    SITE_URL, GITHUB,
    COUNT: String(items.length),
    COUNT_FACELESS: String(count('faceless')),
    COUNT_ADS: String(count('ads')),
    COUNT_VN: String(count('viet-nam')),
    COUNT_2D: String(techCount('2d')),
    COUNT_3D: String(techCount('3d')),
    COUNT_SHADER: String(techCount('shader')),
    HERO_ID: featured ? featured.id : '',
    HERO_NAME: featured ? esc(featured.name) : '',
    HERO_V: featured ? V(featured.id) : '0',
    GALLERY: items.map(cardHtml).join('\n'),
    DATA: JSON.stringify(Object.fromEntries(items.map((it) => [it.id, {
      name: it.name, script: it.script, v: V(it.id), tags: [GROUPS[it.group], ...it.tech.map((t) => TECH_LABEL[t])],
    }]))).replace(/</g, '\\u003c'),
    BUILD_DATE: new Date().toISOString().slice(0, 10),
  };
  return tpl.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

// ---------- main ----------
const t0 = Date.now();
fs.mkdirSync(MEDIA, { recursive: true });
const cache = FORCE ? {} : readJson(CACHE_FILE, {});
const items = collect();
log(`Videos that passed (rendered, score ≥ ${MIN_SCORE}): ${items.length}`);

let encoded = 0, skipped = 0, failed = 0;
await pool(items, PARALLEL, async (it) => {
  try {
    const r = await encode(it, cache);
    if (r === 'skip') skipped++; else { encoded++; log(`  encoded ${it.id}  ${fmtMB(it.bytes)}`); }
  } catch (e) {
    failed++; it.failed = true; log(`  ERROR ${it.id}: ${e.message}`);
  }
});
fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
const ok = items.filter((it) => !it.failed);

// clean up media for templates no longer in the list
const keep = new Set(ok.flatMap((it) => [`${it.id}.mp4`, `${it.id}.webp`]));
for (const f of fs.readdirSync(MEDIA)) if (!keep.has(f)) fs.rmSync(path.join(MEDIA, f), { force: true });

const featured = FEATURED.map((id) => ok.find((it) => it.id === id)).find(Boolean) || ok[0];

// static assets
copyDir(SRC, DIST);
fs.mkdirSync(path.join(DIST, 'fonts'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'engine', 'fonts', 'licenses', 'be-vietnam-pro.txt'), path.join(DIST, 'fonts', 'OFL-be-vietnam-pro.txt'));
if (featured) await ogImage(featured);

const data = {
  generatedAt: new Date().toISOString(),
  count: ok.length,
  featured: featured?.id || null,
  items: ok.map(({ id, name, blurb, group, tech, difficulty, score, duration, hasAudio, bytes, script }) => ({
    id, name, blurb, group, groupLabel: GROUPS[group], tech, difficulty, score, duration, hasAudio, bytes, script,
    video: `media/${id}.mp4?v=${V(id)}`, poster: `media/${id}.webp?v=${V(id)}`,
  })),
};
fs.writeFileSync(path.join(DIST, 'data.json'), JSON.stringify(data, null, 2));
fs.writeFileSync(path.join(DIST, 'index.html'), render(ok, featured));
fs.writeFileSync(path.join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`);
fs.writeFileSync(path.join(DIST, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${SITE_URL}/</loc><lastmod>${data.generatedAt.slice(0, 10)}</lastmod></url>\n</urlset>\n`);

const { n, files } = dirSize(DIST);
const biggest = ok.reduce((m, it) => (it.bytes > (m?.bytes || 0) ? it : m), null);
log(`Encoded: ${encoded}, skipped (unchanged): ${skipped}, failed: ${failed}`);
log(`Published: ${ok.length} videos  (hero: #${featured?.id || '-'}; largest file #${biggest?.id || '-'} ${biggest ? fmtMB(biggest.bytes) : ''})`);
log(`dist: ${files} files, ${fmtMB(n)} total  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (failed) process.exitCode = 1;

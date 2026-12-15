#!/usr/bin/env node
// Cut 1 keyframe as the template thumbnail in the UI grid (360×640 webp):
//   built-in template "106"            → templates/thumbs/106.webp (tracked in the repo)
//   self-made template "local.x/slug"  → ~/.whynotfree/packs/local.x/thumbs/template-slug.webp (also writes thumb:true into pack.json)
//   community pack template: refused (the image ships with the pack, other people's packs are not modified)
//   node scripts/make-thumbs.mjs <template code> <jobId | file.mp4> [--at 5.5] [--force] [-o file.webp]
//   e.g.: node scripts/make-thumbs.mjs 106 261128071500-106-ab12      (uses jobs/<jobId>/out.mp4)
// Cuts at second 5.5 by default (usually when the scene has all its elements); for shorter videos it takes near the end.
// Needs ffmpeg/ffprobe in PATH. Never overwrites an existing image unless --force.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, probe, run } from '../engine/lib.mjs';
import { resolveTemplate, parsePackRef, packDir, readPackManifest, TEMPLATES_DIR } from '../packs/registry.mjs';
import { lintWebp } from '../packs/lint.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT_DIR = path.join(TEMPLATES_DIR, 'thumbs');
const { pos, opt } = parseArgs(process.argv.slice(2));
const [idArg, src] = pos;
if (!idArg || !src) {
  console.log('Usage: node scripts/make-thumbs.mjs <templateId> <jobId | file.mp4> [--at 5.5] [--force]');
  process.exit(2);
}
const tpl = resolveTemplate(String(idArg));
if (!tpl) {
  if (/^\d{1,3}$/.test(String(idArg))) console.warn(`Warning: template ${String(idArg).padStart(3, '0')} is not in catalog.json yet (run node scripts/sync-catalog.mjs)`);
  else { console.error(`Template "${idArg}" not found (built-in 1–3 digits or an installed pack code author.pack-name/slug)`); process.exit(2); }
}
if (tpl && tpl.source === 'pack') { console.error(`Template ${tpl.ref} belongs to a community pack: the image ships with the pack, it cannot be changed.`); process.exit(2); }
const id = tpl ? tpl.ref : String(idArg).padStart(3, '0');
const packRef = tpl && tpl.source === 'local' ? parsePackRef(tpl.ref) : null;

let mp4 = src;
if (!/\.mp4$/i.test(src)) {
  if (!/^[\w-]{1,80}$/.test(src)) { console.error('invalid jobId'); process.exit(2); }
  mp4 = path.join(ROOT, 'jobs', src, 'out.mp4');
}
if (!fs.existsSync(mp4)) { console.error(`${mp4} not found (render the job first: node cli.mjs render <jobId>)`); process.exit(1); }

const out = typeof opt.o === 'string' ? path.resolve(opt.o)
  : packRef ? path.join(packDir(packRef.packId), 'thumbs', `template-${packRef.slug}.webp`) : path.join(OUT_DIR, `${id}.webp`);
if (fs.existsSync(out) && !opt.force) { console.error(`${out} already exists. Add --force to overwrite.`); process.exit(1); }

const dur = Number((await probe(mp4))?.format?.duration) || 0;
let at = opt.at === undefined || opt.at === true ? 5.5 : Number(String(opt.at).replace(',', '.'));
if (!Number.isFinite(at) || at < 0) { console.error('--at must be a number of seconds'); process.exit(2); }
if (dur && at > dur - 0.1) at = Math.max(0, dur - 0.5);

fs.mkdirSync(path.dirname(out), { recursive: true });
const r = await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(at), '-i', mp4, '-frames:v', '1',
  '-vf', 'scale=360:640:force_original_aspect_ratio=increase:flags=lanczos,crop=360:640', '-c:v', 'libwebp', '-quality', '80', out]);
if (r.code !== 0 || !fs.existsSync(out)) { console.error('ffmpeg failed:\n' + r.out); process.exit(1); }
if (packRef && typeof opt.o !== 'string') {
  const bad = lintWebp(fs.readFileSync(out)).errors;
  if (bad.length) { fs.rmSync(out, { force: true }); console.error('image did not pass the checks: ' + bad[0]); process.exit(1); }
  const man = readPackManifest(packRef.packId);
  const items = man.items.map((x) => (x.kind === 'template' && x.slug === packRef.slug ? { ...x, thumb: true } : x));
  fs.writeFileSync(path.join(packDir(packRef.packId), 'pack.json'), JSON.stringify({ ...man, items }, null, 2));
}
console.log(`${path.relative(ROOT, out)} (${Math.round(fs.statSync(out).size / 1024)} KB, frame at ${at}s of ${path.relative(ROOT, mp4)})`);

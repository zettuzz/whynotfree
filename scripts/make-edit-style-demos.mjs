#!/usr/bin/env node
// Cut short demo clips (5 s, 360×640, silent) for the edit-style library, from ALREADY BUILT edits in edits/.
// Rebuilds nothing (spends no AI calls): ffmpeg just cuts an existing out.mp4 → edit-styles/demos/<id>.mp4.
// Sources reviewed by hand: the "VGA ngáo giá" clip (the founder's LEO PC video) and the Lumfin synth clip (edits/_synth), no private information.
// Styles not in the table below keep their static image. To add one: build a demo edit, review the frames, add it to SOURCES and run again.
//   node scripts/make-edit-style-demos.mjs [--force]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDITS = path.join(ROOT, 'edits');
const OUT = path.join(ROOT, 'edit-styles', 'demos');
const DUR = 5;

// style id → [build folder in edits/, start second] — pick a stretch that shows the style clearly (graphics cards, captions, zoom)
const SOURCES = {
  'sach-gon': ['261201132830-e0d2', 0.5],
  'phu-de-nay-mau': ['261128165424-f12c', 0.5],
  'thong-tin-do-hoa': ['261129134216-976b', 2.5],
  'podcast-trich-doan': ['261129143957-ffe2', 1],
  'ke-chuyen': ['261129144940-d2e5', 3],
  'top-danh-sach': ['261129150007-65b7', 2.5],
  'review-san-pham': ['261129153457-b868', 17.5],
  'quan-diem-gat': ['261129141020-52c1', 0],
  'meo-15s': ['261129142229-5cf1', 0],
  'cau-noi-hay': ['261129141020-d8a7', 0.5],
};

const force = process.argv.includes('--force');
fs.mkdirSync(OUT, { recursive: true });
let made = 0; const skipped = [];
for (const [id, [dir, ss]] of Object.entries(SOURCES)) {
  const src = path.join(EDITS, dir, 'out.mp4');
  const dst = path.join(OUT, `${id}.mp4`);
  if (!fs.existsSync(src)) { skipped.push(`${id} (missing ${path.relative(ROOT, src)})`); continue; }
  if (fs.existsSync(dst) && !force) { console.log(`= ${id} (exists, --force to redo)`); continue; }
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(ss), '-i', src, '-t', String(DUR), '-an',
    '-vf', 'scale=360:640:force_original_aspect_ratio=increase,crop=360:640,fps=30,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '30', '-profile:v', 'main', '-movflags', '+faststart', dst], { stdio: 'inherit' });
  if (r.status !== 0) { skipped.push(`${id} (ffmpeg failed)`); continue; }
  made++;
  console.log(`+ ${id} ← ${dir} @${ss}s (${Math.round(fs.statSync(dst).size / 1024)} KB)`);
}
const styles = fs.readdirSync(path.join(ROOT, 'edit-styles')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
const none = styles.filter((id) => !fs.existsSync(path.join(OUT, `${id}.mp4`)));
console.log(`\nDone: ${made} new clips.${skipped.length ? ` Skipped: ${skipped.join(', ')}.` : ''}`);
if (none.length) console.log(`No demo yet (static image kept): ${none.join(', ')}`);

// T4 (THIET-KE template pack §3.3): export the 143 templates + 14 built-in styles and import them into a temporary WHYNOTFREE_HOME:
// 0 errors, text byte-identical to the repo files (CRLF repo files: identical after \r\n → \n, because L6 normalises line endings).
//   node packs/test/t4-roundtrip.mjs [--out <dir>]   (--out: also write the 2 official whynotfree.* pack files into that dir)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, info, done, ROOT } from './helpers.mjs';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-t4-'));
process.env.WHYNOTFREE_HOME = HOME;
const { exportPack, readPack, installPack } = await import('../pack.mjs');
const { packsDir, BUILTIN_STYLES, resolveTemplate, listTemplates } = await import('../registry.mjs');
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'templates', 'catalog.json'), 'utf8'));
const outDir = (() => { const i = process.argv.indexOf('--out'); return i > 0 ? path.resolve(process.argv[i + 1]) : null; })();

const tplItems = catalog.map((t) => 'template:' + t.id);
const styleItems = BUILTIN_STYLES.map((s) => 'style:' + s);
console.log(`== T4: ${tplItems.length} templates + ${styleItems.length} styles (WHYNOTFREE_HOME=${HOME})`);
const common = { author: { name: 'Lumtek', contact: 'reels.lumtek.net' }, license: 'MIT', provenance: 'original', version: '1.0.0' };
const packs = [
  { id: 't4.mau-goc', name: 'WhynotFree built-in templates', items: tplItems, kind: 'template', dir: 'templates', src: (slug) => path.join(ROOT, 'templates', 'guidance', `${slug.replace(/^mau-/, '')}.md`), thumb: (slug) => path.join(ROOT, 'templates', 'thumbs', `${slug.replace(/^mau-/, '')}.webp`) },
  { id: 't4.cach-dung-goc', name: 'WhynotFree built-in styles', items: styleItems, kind: 'edit-style', dir: 'styles', src: (slug) => path.join(ROOT, 'edit-styles', `${slug}.md`), thumb: (slug) => path.join(ROOT, 'edit-styles', 'thumbs', `${slug}.webp`) },
];
for (const p of packs) {
  const t0 = Date.now();
  const ex = exportPack({ ...common, id: p.id, name: p.name, items: p.items });
  info(`${p.id}: ${ex.manifest.items.length} items, ${(ex.buffer.length / 1024 / 1024).toFixed(2)} MB, ${ex.report.warnings.length} text warnings, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  check(ex.manifest.items.length === p.items.length, `${p.id}: exported all ${p.items.length} items`);
  check(ex.buffer.length <= 12 * 1024 * 1024, `${p.id}: file ≤ 12 MB`, `${ex.buffer.length} bytes`);
  const f = path.join(HOME, `${p.id}.lumpack`);
  fs.writeFileSync(f, ex.buffer);
  const rd = readPack(f);
  check(rd.report.errors.length === 0, `${p.id}: re-import 0 errors`, rd.report.errors.slice(0, 2).join(' | '));
  installPack(rd);
  let same = 0; let sameLf = 0; const diff = []; let thumbs = 0; let thumbOk = 0;
  for (const it of rd.items) {
    const repo = fs.readFileSync(p.src(it.slug));
    const got = fs.readFileSync(path.join(packsDir(), p.id, p.dir, `${it.slug}.md`));
    if (repo.equals(got)) same++;
    else if (Buffer.from(repo.toString('utf8').replace(/\r\n/g, '\n'), 'utf8').equals(got)) sameLf++;
    else diff.push(it.slug);
    if (fs.existsSync(p.thumb(it.slug))) {
      thumbs++;
      const g = path.join(packsDir(), p.id, 'thumbs', `${p.kind}-${it.slug}.webp`);
      if (fs.existsSync(g) && fs.readFileSync(g).equals(fs.readFileSync(p.thumb(it.slug)))) thumbOk++;
    }
  }
  check(diff.length === 0, `${p.id}: text matches the repo — ${same} byte-identical, ${sameLf} only CRLF→LF`, diff.slice(0, 5).join(', '));
  check(thumbOk === thumbs, `${p.id}: byte-identical images ${thumbOk}/${thumbs}`);
}
const lt = listTemplates();
check(lt.filter((t) => t.source === 'pack').length === tplItems.length, `listTemplates sees ${tplItems.length} pack templates + ${lt.filter((t) => t.source === 'builtin').length} built-in templates`);
const r = resolveTemplate('t4.mau-goc/mau-009');
check(!!r && r.restricted && r.source === 'pack' && r.meta.name === catalog.find((t) => t.id === '009').name, 'resolveTemplate("t4.mau-goc/mau-009"): pack source, locked, correct name');

if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const p of packs) {
    const id = p.id.replace(/^t4\./, 'whynotfree.');
    const ex = exportPack({ ...common, id, name: p.name, items: p.items });
    const f = path.join(outDir, `${id}-1.0.0.lumpack`);
    fs.writeFileSync(f, ex.buffer);
    info(`wrote ${f} (${(ex.buffer.length / 1024 / 1024).toFixed(2)} MB, sha256 ${ex.fileSha256})`);
  }
}
fs.rmSync(HOME, { recursive: true, force: true });
done('T4');

// T2 (THIET-KE template pack §3.3): 12 poisoned packs are all rejected, no file is written into HOME/packs.
//   node packs/test/t2-bad-packs.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, info, done } from './helpers.mjs';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-t2-'));
process.env.WHYNOTFREE_HOME = HOME;
const { exportPack, readPack, installPack, contentHash, MAX_ITEMS } = await import('../pack.mjs');
const { packsDir } = await import('../registry.mjs');

// valid base pack: 1 template + 1 style (taken from the repo), non-reserved id
const base = JSON.parse(exportPack({ id: 'thu.goi-tot', name: 'Good pack', author: 'Tester', items: ['template:009', 'style:thong-tin-do-hoa'] }).buffer.toString('utf8'));
const tpl = () => base.items.find((x) => x.kind === 'template');
const sty = () => base.items.find((x) => x.kind === 'edit-style');
/** Mutates a copy of the good pack and recomputes contentHash (so the failure comes from the rule under test, not the hash). */
function variant(mut) {
  const p = JSON.parse(JSON.stringify(base));
  mut(p);
  p.contentHash = contentHash(p.items.filter((x) => typeof x.text === 'string' && typeof x.slug === 'string'));
  return Buffer.from(JSON.stringify(p));
}
const withText = (p, kind, f) => { const it = p.items.find((x) => x.kind === kind); it.text = f(it.text); };
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>').toString('base64');

const cases = [
  ['slug "../x"', variant((p) => { p.items[0].slug = '../x'; }), /slug/],
  ['slug "con" (Windows device name)', variant((p) => { p.items[0].slug = 'con'; }), /slug/],
  ['author "local"', variant((p) => { p.id = 'local.thu'; }), /local/],
  ['author "whynotfree" without a signature', variant((p) => { p.id = 'whynotfree.gia-mao'; }), /signature/],
  ['text with <script>', variant((p) => withText(p, 'template', (t) => t.replace('## 11. Đừng làm', '<script>alert(1)</script>\n\n## 11. Đừng làm'))), /HTML tag/],
  ['text with a URL', variant((p) => withText(p, 'template', (t) => t.replace('## 11. Đừng làm', 'See more https://example.com/x\n\n## 11. Đừng làm'))), /URL/],
  ['text with U+202E', variant((p) => withText(p, 'template', (t) => t.replace('## 11. Đừng làm', 'abc‮def\n\n## 11. Đừng làm'))), /hidden\/bidi/],
  ['preset "accent":"red;} body{display:none"', variant((p) => withText(p, 'edit-style', (t) => t.replace(/"accent":\s*"#[0-9A-Fa-f]{6}"/, '"accent": "red;} body{display:none"'))), /accent: colour/],
  ['preset with __proto__', variant((p) => withText(p, 'edit-style', (t) => t.replace('"version": 1,', '"version": 1, "__proto__": { "polluted": true },'))), /forbidden key/],
  ['image is a renamed SVG', variant((p) => { p.items[0].thumb = svg; }), /WebP/],
  ['13 MB file', Buffer.concat([Buffer.from(JSON.stringify(base).slice(0, -1) + ',"pad":"'), Buffer.alloc(13 * 1024 * 1024, 97), Buffer.from('"}')]), /MB/],
  ['201 items', variant((p) => { const t = p.items[0]; p.items = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ ...t, slug: `mau-${String(i).padStart(3, '0')}` })); }), /max 200/],
];

console.log(`== T2: ${cases.length} poisoned packs (WHYNOTFREE_HOME=${HOME})`);
const okBase = readPack(Buffer.from(JSON.stringify(base)));
check(okBase.report.errors.length === 0, 'good pack (control) passes', okBase.report.errors[0] || '');
const before = fs.existsSync(packsDir()) ? fs.readdirSync(packsDir()) : [];
for (const [name, buf, re] of cases) {
  // exercise both the on-disk file path (size checked before reading) and the buffer
  const f = path.join(HOME, 'case.lumpack');
  fs.writeFileSync(f, buf);
  const r = readPack(f);
  let threw = null;
  try { installPack(r); } catch (e) { threw = e.message; }
  const hit = r.report.errors.find((e) => re.test(e));
  check(r.report.errors.length > 0 && !!threw && !!hit, `${name}: rejected`, (hit || r.report.errors[0] || 'NO ERROR').slice(0, 120));
  fs.rmSync(f, { force: true });
}
const after = fs.existsSync(packsDir()) ? fs.readdirSync(packsDir()) : [];
check(after.length === before.length && after.length === 0, `nothing was written into ${packsDir()}`, `${after.length} entries: ${after.join(', ')}`);
info('the good pack installs (control for installPack):');
const m = installPack(okBase);
check(fs.existsSync(path.join(packsDir(), m.id, 'templates', 'mau-009.md')), `install good pack: ${m.id}/templates/mau-009.md exists`);
fs.rmSync(HOME, { recursive: true, force: true });
done('T2');

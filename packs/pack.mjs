// Template pack format .lumpack (one JSON file) — read + check (L8, L6, L7, L10, L11), atomic install, uninstall, export.
// THIET-KE template pack §2. No path is ever taken from inside the pack: every written file is assembled from checked ids/slugs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { lintGuidance, lintEditStyle, lintWebp } from './lint.mjs';
import {
  packsDir, packDir, validPackId, validSlug, RESERVED_AUTHORS, KINDS, readPackManifest, resolveTemplate, resolveEditStyle,
  parsePackRef, listPacks,
} from './registry.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const ENGINE_VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
export const MAX_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_ITEMS = 200;
export const LICENSES = ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'MIT'];
export const PROVENANCE = ['original', 'own-video', 'style-study'];
const TOP_KEYS = ['lumpack', 'id', 'version', 'name', 'nameEn', 'description', 'author', 'license', 'engine', 'createdAt', 'provenance', 'items', 'contentHash', 'sig'];
const ITEM_KEYS = ['kind', 'slug', 'spec', 'text', 'blurb', 'thumb'];
const SEMVER = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
// eslint-disable-next-line no-control-regex
const PLAIN = /^[^<>{}`\\\u0000-\u001f\u007f]*$/u;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
export function cmpVersion(a, b) {
  const x = SEMVER.exec(a).slice(1).map(Number); const y = SEMVER.exec(b).slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
/** sha256 of "kind\nslug\nsha256(text)\nsha256(image bytes or empty)\n" in kind, slug order. */
export function contentHash(items) {
  const lines = [...items].sort((a, b) => (a.kind === b.kind ? (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0) : a.kind < b.kind ? -1 : 1))
    .map((it) => `${it.kind}\n${it.slug}\n${sha256(Buffer.from(it.text, 'utf8'))}\n${sha256(it.thumb ? Buffer.from(it.thumb, 'base64') : Buffer.alloc(0))}\n`);
  return 'sha256:' + sha256(lines.join(''));
}

/**
 * Reads + checks one pack. input: Buffer | file path. opts.source: 'file' | 'library' | 'local' | 'export'.
 * Returns {manifest, items:[{kind, slug, text (normalized), blurb, thumbBuf, preset?, frontmatter?, warnings[]}], report:{errors[], warnings[]}, fileSha256}.
 * On errors the items are still returned (for inspection) but installPack refuses them.
 */
export function readPack(input, { source = 'file' } = {}) {
  const errors = [];
  const warnings = [];
  const fail = (msg) => ({ manifest: null, items: [], report: { errors: [...errors, msg], warnings }, fileSha256: null });
  let buf;
  if (Buffer.isBuffer(input)) buf = input;
  else {
    let st;
    try { st = fs.statSync(input); } catch { return fail('could not read the pack file'); }
    if (!st.isFile()) return fail('not a file');
    if (st.size > MAX_FILE_BYTES) return fail(`pack file > ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    buf = fs.readFileSync(input);
  }
  if (buf.length > MAX_FILE_BYTES) return fail(`pack file > ${MAX_FILE_BYTES / 1024 / 1024} MB`);
  const fileSha256 = sha256(buf);
  let j;
  try { j = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf)); } catch { return { ...fail('not a pack file (.lumpack is UTF-8 JSON)'), fileSha256 }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ...fail('not a pack file'), fileSha256 };
  if (j.lumpack !== 1) return { ...fail('not a WhynotFree pack (missing "lumpack": 1) or a newer format'), fileSha256 };
  const extra = Object.keys(j).filter((k) => !TOP_KEYS.includes(k));
  if (extra.length) errors.push(`unknown keys in the pack: ${extra.slice(0, 5).join(', ')}`);
  const str = (v, max, name, { required = true } = {}) => {
    if (v === undefined && !required) return;
    if (typeof v !== 'string' || !v.trim() || v.length > max || !PLAIN.test(v)) errors.push(`${name}: text 1–${max} characters, no < > { } \` \\ or control characters`);
  };
  // id + reserved author (2.3)
  if (!validPackId(j.id)) errors.push('pack id must be author-name.pack-name (lowercase, digits, dashes; each half 2–24 characters)');
  else {
    const author = j.id.split('.')[0];
    if (author === 'local' && source !== 'local') errors.push('author "local" is only for templates created on this machine');
    if (['whynotfree', 'lumtek'].includes(author) && source !== 'export') errors.push(`author "${author}" is only accepted with a valid signature (this build does not verify signatures)`);
  }
  if (typeof j.version !== 'string' || !SEMVER.test(j.version)) errors.push('version must look like 1.0.0');
  str(j.name, 60, 'name'); str(j.nameEn, 60, 'nameEn', { required: false }); str(j.description, 300, 'description', { required: false });
  if (!j.author || typeof j.author !== 'object' || Array.isArray(j.author)) errors.push('author must be {name, contact?}');
  else {
    const ak = Object.keys(j.author).filter((k) => !['name', 'contact'].includes(k));
    if (ak.length) errors.push(`unknown keys in author: ${ak.join(', ')}`);
    str(j.author.name, 60, 'author.name'); str(j.author.contact, 100, 'author.contact', { required: false });
  }
  if (!LICENSES.includes(j.license)) errors.push(`license must be one of ${LICENSES.join(', ')}`);
  if (!j.engine || typeof j.engine !== 'object' || Object.keys(j.engine).some((k) => k !== 'min') || typeof j.engine.min !== 'string' || !SEMVER.test(j.engine.min)) errors.push('engine must be {min: "x.y.z"}');
  else if (cmpVersion(j.engine.min, ENGINE_VERSION) > 0) errors.push(`pack needs WhynotFree ≥ ${j.engine.min} (this machine: ${ENGINE_VERSION})`);
  if (j.createdAt !== undefined && (typeof j.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.createdAt))) errors.push('createdAt must be YYYY-MM-DD');
  if (!PROVENANCE.includes(j.provenance)) errors.push(`provenance must be one of ${PROVENANCE.join(', ')}`);
  if (j.sig !== null && j.sig !== undefined) warnings.push('the pack is signed but this build does not verify signatures: skipped (no extra trust)');
  if (!Array.isArray(j.items) || !j.items.length) return { ...fail('the pack has no items'), fileSha256 };
  if (j.items.length > MAX_ITEMS) return { ...fail(`the pack has ${j.items.length} items, max ${MAX_ITEMS}`), fileSha256 };

  const items = [];
  const seen = new Set();
  j.items.forEach((it, i) => {
    const at = `item ${i + 1}`;
    if (!it || typeof it !== 'object' || Array.isArray(it)) { errors.push(`${at}: must be an object`); return; }
    const ik = Object.keys(it).filter((k) => !ITEM_KEYS.includes(k));
    if (ik.length) errors.push(`${at}: unknown keys ${ik.slice(0, 5).join(', ')}`);
    if (!KINDS[it.kind]) { errors.push(`${at}: kind must be template | edit-style`); return; }
    if (!validSlug(it.slug)) { errors.push(`${at}: slug "${String(it.slug).slice(0, 40)}" is invalid (lowercase/digits/dashes, 2–32 characters, not a Windows device name)`); return; }
    const name = `${at} (${it.kind} ${it.slug})`;
    const key = `${it.kind}/${it.slug}`;
    if (seen.has(key)) errors.push(`${name}: duplicate slug`);
    seen.add(key);
    if (it.spec !== 1) errors.push(`${name}: spec must = 1`);
    if (typeof it.text !== 'string') { errors.push(`${name}: missing text`); return; }
    if (it.blurb !== undefined) str(it.blurb, 140, `${name} blurb`);
    const r = it.kind === 'template' ? lintGuidance(it.text) : lintEditStyle(it.text, { slug: it.slug });
    for (const e of r.errors) errors.push(`${name}: ${e}`);
    let thumbBuf = null;
    if (it.thumb !== undefined && it.thumb !== null) {
      if (typeof it.thumb !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(it.thumb) || it.thumb.length > 300 * 1024) errors.push(`${name}: image must be base64 ≤ 200 KB`);
      else {
        thumbBuf = Buffer.from(it.thumb, 'base64');
        for (const e of lintWebp(thumbBuf).errors) errors.push(`${name}: ${e}`);
      }
    }
    items.push({ kind: it.kind, slug: it.slug, text: r.text, rawText: it.text, blurb: it.blurb, thumbBuf, preset: r.preset, frontmatter: r.frontmatter, warnings: r.warnings });
    for (const w of r.warnings) warnings.push(`${name}: ${w}`);
  });
  if (typeof j.contentHash !== 'string') errors.push('missing contentHash');
  else if (!errors.length && contentHash(j.items) !== j.contentHash) errors.push('contentHash does not match the content (file edited?)');
  const { items: _i, ...rest } = j;
  const manifest = { ...rest, items: items.map((x) => ({ kind: x.kind, slug: x.slug, spec: 1, ...(x.blurb ? { blurb: x.blurb } : {}), thumb: !!x.thumbBuf })) };
  return { manifest, items, report: { errors, warnings }, fileSha256 };
}

/** One install at a time (L12). */
let installing = false;

/**
 * Installs a pack already read (readPack result). opts.replace: allow replacing the installed one (higher version).
 * Atomic: writes into packs/.tmp-<rand> then renames; on a mid-way error the temp folder is deleted. Returns the installed manifest.
 */
export function installPack(pack, { source = 'file', replace = false } = {}) {
  if (!pack?.manifest || pack.report.errors.length) throw new Error('pack rejected: ' + (pack?.report?.errors?.[0] || 'could not read'));
  if (installing) throw new Error('another pack is being installed');
  installing = true;
  const id = pack.manifest.id;
  const base = packsDir();
  const dest = packDir(id);
  let tmp = null;
  try {
    const cur = readPackManifest(id);
    if (cur) {
      const c = cmpVersion(pack.manifest.version, cur.version);
      if (c === 0 && cur.contentHash === pack.manifest.contentHash) throw new Error(`pack ${id} ${cur.version} is already installed`);
      if (c === 0) throw new Error(`pack ${id} ${cur.version} is installed; this one has the same version but different content: rejected`);
      if (c < 0) throw new Error(`${id} ${cur.version} is installed, newer than this one (${pack.manifest.version})`);
      if (!replace) throw new Error(`${id} ${cur.version} is installed; installing ${pack.manifest.version} needs --replace`);
    }
    fs.mkdirSync(base, { recursive: true });
    tmp = path.join(base, `.tmp-${crypto.randomBytes(6).toString('hex')}`);
    fs.mkdirSync(tmp);
    const inTmp = (...p) => {
      const f = path.resolve(tmp, ...p);
      if (!f.startsWith(tmp + path.sep)) throw new Error('path escapes the pack folder');
      return f;
    };
    for (const sub of ['templates', 'styles', 'thumbs']) fs.mkdirSync(inTmp(sub));
    for (const it of pack.items) {
      if (!validSlug(it.slug) || !KINDS[it.kind]) throw new Error('invalid item');
      fs.writeFileSync(inTmp(KINDS[it.kind], `${it.slug}.md`), it.text, { flag: 'wx' });
      if (it.thumbBuf) fs.writeFileSync(inTmp('thumbs', `${it.kind}-${it.slug}.webp`), it.thumbBuf, { flag: 'wx' });
    }
    const manifest = { ...pack.manifest, installedAt: new Date().toISOString(), source, fileSha256: pack.fileSha256, verified: false };
    fs.writeFileSync(inTmp('pack.json'), JSON.stringify(manifest, null, 2));
    let old = null;
    if (fs.existsSync(dest)) { old = path.join(base, `.old-${crypto.randomBytes(6).toString('hex')}`); fs.renameSync(dest, old); }
    try { fs.renameSync(tmp, dest); } catch (e) { if (old) fs.renameSync(old, dest); throw e; }
    tmp = null;
    if (old) fs.rmSync(old, { recursive: true, force: true });
    return manifest;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    installing = false;
  }
}

/** Uninstalls the whole pack. local.mine (your own templates) cannot be uninstalled as a whole. Old jobs still re-run (PROMPT.md snapshotted the guidance). */
export function uninstallPack(packId) {
  if (packId === 'local.mine') throw new Error('cannot uninstall all of local.mine, delete items one by one');
  const d = packDir(packId);
  if (!fs.existsSync(path.join(d, 'pack.json'))) throw new Error(`pack ${packId} is not installed`);
  fs.rmSync(d, { recursive: true, force: true });
  return true;
}

/** Removes one item from a self-made pack (local.*). Community packs are uninstalled as a whole. The pack folder goes too when the last item is removed. */
export function removeItem(packId, kind, slug) {
  if (!String(packId).startsWith('local.')) throw new Error('items can only be removed from your own templates; community packs are uninstalled as a whole');
  if (!KINDS[kind] || !validSlug(slug)) throw new Error('invalid item');
  const d = packDir(packId);
  const man = readPackManifest(packId);
  if (!man?.items?.some((x) => x.kind === kind && x.slug === slug)) throw new Error(`item ${kind} ${slug} not found in ${packId}`);
  const items = man.items.filter((x) => !(x.kind === kind && x.slug === slug));
  if (!items.length) { fs.rmSync(d, { recursive: true, force: true }); return { removed: true, packRemoved: true }; }
  const tmp = path.join(d, `.pack-${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(tmp, JSON.stringify({ ...man, items }, null, 2));
  fs.renameSync(tmp, path.join(d, 'pack.json'));
  fs.rmSync(path.join(d, KINDS[kind], `${slug}.md`), { force: true });
  fs.rmSync(path.join(d, 'thumbs', `${kind}-${slug}.webp`), { force: true });
  return { removed: true, packRemoved: false };
}

/** "009" | "template:009" | "style:sach-gon" | "author-name.pack-name/slug" → {kind, ref, file, thumbFile, slug, blurb} */
function resolveItem(spec) {
  const m = /^(template|style|edit-style):(.+)$/.exec(String(spec).trim());
  const want = m ? (m[1] === 'template' ? 'template' : 'edit-style') : null;
  const ref = m ? m[2] : String(spec).trim();
  const t = want !== 'edit-style' ? resolveTemplate(ref) : null;
  const s = want !== 'template' ? resolveEditStyle(ref) : null;
  if (t && s) throw new Error(`"${ref}" is both a template and an edit style: write template:${ref} or style:${ref}`);
  if (t) {
    if (!t.file) throw new Error(`template ${ref} has no guidance yet`);
    const slug = t.source === 'builtin' ? `mau-${t.ref}` : parsePackRef(t.ref).slug;
    return { kind: 'template', ref: t.ref, file: t.file, thumbFile: t.thumbFile, slug, blurb: t.meta.blurb || undefined, packId: t.packId };
  }
  if (s) return { kind: 'edit-style', ref: s.ref, file: s.file, thumbFile: s.thumbFile, slug: s.slug, packId: s.packId };
  throw new Error(`no template / edit style "${ref}" found`);
}

/** Export a pack → {buffer, report}. A pack that fails the import check is not exported (throws). */
export function exportPack({ id, version = '1.0.0', name, nameEn, description, author, license = 'CC-BY-4.0', provenance = 'original', items, createdAt }) {
  if (!Array.isArray(items) || !items.length) throw new Error('no items selected to export');
  const out = [];
  for (const spec of items) {
    const r = resolveItem(spec);
    const lint = r.kind === 'template' ? lintGuidance(fs.readFileSync(r.file)) : lintEditStyle(fs.readFileSync(r.file), { slug: r.slug });
    if (lint.errors.length) throw new Error(`${r.ref}: ${lint.errors[0]}`);
    // §4.3 rule 3: a self-made template's thumbnail must be cut from a test build on this machine (thumbFrom written at Save), never from the reference video
    if (r.packId === 'local.mine' && r.thumbFile && !readPackManifest('local.mine')?.items?.find((x) => x.kind === r.kind && x.slug === r.slug)?.thumbFrom) {
      throw new Error(`${r.ref}: the thumbnail does not record a source from a test build (missing thumbFrom) — not exported`);
    }
    const thumb = r.thumbFile ? fs.readFileSync(r.thumbFile) : null;
    out.push({ kind: r.kind, slug: r.slug, spec: 1, text: lint.text, ...(r.blurb ? { blurb: r.blurb.slice(0, 140) } : {}), ...(thumb ? { thumb: thumb.toString('base64') } : {}) });
  }
  const pack = {
    lumpack: 1, id, version, name, ...(nameEn ? { nameEn } : {}), ...(description ? { description } : {}),
    author: typeof author === 'string' ? { name: author } : author, license, engine: { min: ENGINE_VERSION },
    createdAt: createdAt || new Date().toISOString().slice(0, 10), provenance, items: out, contentHash: contentHash(out), sig: null,
  };
  const buffer = Buffer.from(JSON.stringify(pack, null, 1) + '\n', 'utf8');
  const check = readPack(buffer, { source: 'export' });
  if (check.report.errors.length) throw new Error('pack failed the check: ' + check.report.errors.slice(0, 3).join(' | '));
  return { buffer, report: check.report, manifest: check.manifest, fileSha256: check.fileSha256 };
}

/** Reference codes of every item in the installed packs (for `pack export --mine`). */
export function mineRefs() {
  const m = listPacks().find((p) => p.id === 'local.mine');
  return m ? m.items.map((x) => `${x.kind === 'template' ? 'template' : 'style'}:local.mine/${x.slug}`) : [];
}

#!/usr/bin/env node
// Sync templates/catalog.json from the frontmatter of templates/guidance/*.md.
//   node scripts/sync-catalog.mjs
// name = title in the frontmatter; category/genre/technique/difficulty/narration come from the frontmatter;
// blurb (1 sentence describing what you see) is kept from the old catalog — new templates leave it empty, write it by hand later.
import fs from 'node:fs';
import path from 'node:path';
import { GUIDANCE_DIR, TEMPLATES_DIR } from '../packs/registry.mjs';

// Built-in templates only (3-digit id, in the repo). Templates in packs (~/.whynotfree/packs) do not go into catalog.json:
// packs/registry.mjs listTemplates() merges built-in + packs itself.
const G = GUIDANCE_DIR;
const OUT = path.join(TEMPLATES_DIR, 'catalog.json');

export function frontmatter(md) {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const o = {};
  if (m) for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+):\s*(.*?)\s*(#.*)?$/);
    if (kv) o[kv[1]] = /^".*"$/.test(kv[2]) ? kv[2].slice(1, -1) : kv[2];
  }
  return o;
}
const list = (v) => String(v || '').replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : [];
const blurbs = Object.fromEntries(old.map((t) => [t.id, t.blurb || '']));
const items = fs.readdirSync(G).filter((f) => /^\d{3}\.md$/.test(f)).sort().map((f) => {
  const fm = frontmatter(fs.readFileSync(path.join(G, f), 'utf8'));
  const id = f.slice(0, 3);
  return {
    id, name: fm.title || `Template ${id}`, blurb: blurbs[id] || '',
    category: fm.category || 'faceless', genre: fm.genre || '',
    technique: list(fm.technique), difficulty: Number(fm.difficulty) || null, narration: fm.narration === 'true',
  };
});
fs.writeFileSync(OUT, JSON.stringify(items, null, 1) + '\n');
console.log(`catalog.json: ${items.length} templates`);
// Templates without a thumbnail in the repo (templates/thumbs/<id>.webp) → the UI grid only shows the SVG poster on a fresh clone.
const noThumb = items.filter((t) => !fs.existsSync(path.join(TEMPLATES_DIR, 'thumbs', `${t.id}.webp`))).map((t) => t.id);
if (noThumb.length) console.log(`no thumbnail yet: ${noThumb.join(', ')} → test-build 1 job then: node scripts/make-thumbs.mjs <id> <jobId>`);

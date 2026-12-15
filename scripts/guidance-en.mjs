#!/usr/bin/env node
// English version of guidance: templates/guidance/<id>.md → templates/guidance-en/<id>.md.
// Does not call the AI itself. 3 steps; step 2 is run by hand with any batch translation tool that takes JSONL {id, system, prompt} → {id, ok, output}:
//   node scripts/guidance-en.mjs prep  [--ids 017,018] [--all] [--out tmp/gen-in.jsonl]   → JSONL file of templates without an English version
//   <batch tool> tmp/gen-in.jsonl tmp/gen-out.jsonl                                       → the translations
//   node scripts/guidance-en.mjs apply tmp/gen-out.jsonl [--force]                          → check each one, write only the ones that pass
//   node scripts/guidance-en.mjs check [--ids 016]                                          → check the existing English versions
// Checks (check/apply): frontmatter keeps its keys + technical values, exactly 12 sections with the right names + order, §3 slot names unchanged,
// all hex colours kept, no Vietnamese characters left, length 75–135% of the Vietnamese version.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GUIDANCE_DIR, GUIDANCE_EN_DIR } from '../packs/registry.mjs';

export const EN_HEADS = [
  'One line', 'Fits which content', 'Content slots', 'Visual style', 'Layout', 'Timeline',
  'Motion rules', 'How to build in code', 'Sound (suggested)', 'When content runs longer than 8 seconds', "Don't", 'Self-check',
];
const VI = /[ăâđêôơưạảãấầẩẫậắằẳẵặẹẻẽếềểễệỉĩịọỏõốồổỗộớờởỡợụủũứừửữựỳỵỷỹàáèéìíòóùúýÀÁÈÉÌÍÒÓÙÚÝ]/i;
const SAME_FM = ['id', 'category', 'technique', 'difficulty', 'aspect', 'duration_s', 'narration'];

const norm = (s) => String(s).replace(/\r\n/g, '\n');
function frontmatter(md) {
  const m = norm(md).match(/^---\n([\s\S]*?)\n---/);
  const o = {};
  if (m) for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w+):\s*(.*?)\s*(#.*)?$/);
    if (kv) o[kv[1]] = kv[2];
  }
  return o;
}
const heads = (md) => norm(md).split('\n').filter((l) => /^## /.test(l));
function slotNames(md) {
  const sec = norm(md).split(/^(?=## )/m).find((p) => /^## 3\.\s/.test(p)) || '';
  return sec.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l)).slice(1)
    .map((l) => l.split('|')[1].trim().replace(/`/g, '')).filter(Boolean);
}
const hexes = (md) => [...new Set((norm(md).match(/#[0-9a-f]{6}\b/gi) || []).map((h) => h.toUpperCase()))].sort();

/** [] = passed; otherwise the list of errors. */
export function checkPair(vi, en) {
  const err = [];
  const fv = frontmatter(vi); const fe = frontmatter(en);
  const kv = Object.keys(fv).sort().join(','); const ke = Object.keys(fe).sort().join(',');
  if (kv !== ke) err.push(`frontmatter keys differ: [${ke}] ≠ [${kv}]`);
  for (const k of SAME_FM) if (fv[k] !== fe[k]) err.push(`frontmatter ${k}: "${fe[k]}" ≠ "${fv[k]}"`);
  const h = heads(en);
  const want = EN_HEADS.map((t, i) => `## ${i + 1}. ${t}`);
  if (h.join('\n') !== want.join('\n')) err.push(`wrong section headings: ${JSON.stringify(h)}`);
  const sv = slotNames(vi).join(','); const se = slotNames(en).join(',');
  if (sv !== se) err.push(`§3 slot names differ: [${se}] ≠ [${sv}]`);
  const missingHex = hexes(vi).filter((x) => !hexes(en).includes(x));
  if (missingHex.length) err.push(`missing colour codes: ${missingHex.join(' ')}`);
  const viLines = norm(en).split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => VI.test(l.replace(/`[^`]*`/g, '')));
  if (viLines.length) err.push(`Vietnamese characters left on line ${viLines.slice(0, 5).map(([i]) => i).join(', ')}${viLines.length > 5 ? '…' : ''}`);
  const r = norm(en).length / norm(vi).length;
  if (r < 0.75 || r > 1.35) err.push(`length off: ${(r * 100).toFixed(0)}% of the Vietnamese version`);
  return err;
}

export const SYSTEM = `You translate video-template "guidance" files from Vietnamese to English for an AI that builds animated video scenes. Output ONLY the translated Markdown file, no code fences, no commentary.
Rules:
1. Keep the YAML frontmatter keys and order. Translate only the values of "title" and "genre"; copy id, category, technique, difficulty, aspect, duration_s, narration exactly.
2. Section headings must be exactly, in this order: ${EN_HEADS.map((t, i) => `"## ${i + 1}. ${t}"`).join(', ')}. Translate "###" sub-headings normally.
3. In §3 the table's first column holds slot names (snake_case identifiers like tieu_de, gia_moi): copy them EXACTLY, do not translate them. Translate the other columns. The first line of §3 must be: "Examples only show the slot format; do not copy the examples into the video."
4. Rewrite every example value (in §3 and anywhere else) as natural, neutral English of similar length and role. Placeholders like <tên quán> become <shop name>. Character limits stay the same numbers.
5. Copy exactly: hex colors, CSS/JS identifiers and anything in backticks (except Vietnamese words inside backticks, which you translate), numbers, percentages, pixel sizes, font names, file paths, AUTHORING § references.
6. Use a decimal point instead of a decimal comma (0,5s → 0.5s). Prices in examples use $ (e.g. 590K → $59), not "K" or "đ".
7. "(đoán)" → "(guess)". Keep tables, bullet structure and line breaks the same as the source. No Vietnamese characters may remain except inside the slot names.
8. Do not add brand names, people or facts that are not in the source.`;

const arg = (name, def = null) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const ids = () => {
  const all = fs.readdirSync(GUIDANCE_DIR).filter((f) => /^\d{3}\.md$/.test(f)).map((f) => f.slice(0, 3)).sort();
  const only = arg('--ids');
  return only ? only.split(',').map((s) => s.trim().padStart(3, '0')).filter((i) => all.includes(i)) : all;
};
const viOf = (id) => fs.readFileSync(path.join(GUIDANCE_DIR, `${id}.md`), 'utf8');
const enFile = (id) => path.join(GUIDANCE_EN_DIR, `${id}.md`);
const strip = (s) => norm(s).trim().replace(/^```(?:markdown|md)?\n/, '').replace(/\n```$/, '').trim() + '\n';

const main = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const cmd = main ? process.argv[2] : null;
if (cmd === 'prep') {
  const out = arg('--out', path.join('tmp', 'guidance-en-in.jsonl'));
  const todo = ids().filter((id) => process.argv.includes('--all') || !fs.existsSync(enFile(id)));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, todo.map((id) => JSON.stringify({ id, system: SYSTEM, prompt: viOf(id) })).join('\n') + '\n');
  console.log(`${todo.length} templates → ${out}`);
} else if (cmd === 'apply') {
  const file = process.argv[3];
  if (!file) { console.error('missing the output JSONL file'); process.exit(2); }
  fs.mkdirSync(GUIDANCE_EN_DIR, { recursive: true });
  let ok = 0; let bad = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim())) {
    const r = JSON.parse(line);
    const id = String(r.id).padStart(3, '0');
    if (!r.ok || !r.output) { console.log(`FAIL ${id}: translation tool error ${r.error || ''}`); bad++; continue; }
    if (fs.existsSync(enFile(id)) && !process.argv.includes('--force')) { console.log(`SKIP ${id}: English version already exists (--force to overwrite)`); continue; }
    const en = strip(r.output);
    const err = checkPair(viOf(id), en);
    if (err.length) {
      const rej = path.join(path.dirname(file), `rejected-${id}.md`);
      fs.writeFileSync(rej, en);
      console.log(`FAIL ${id}: ${err.join('; ')} (draft: ${rej})`); bad++; continue;
    }
    fs.writeFileSync(enFile(id), en);
    console.log(`PASS ${id}`); ok++;
  }
  console.log(`wrote ${ok}, errors ${bad}`);
  process.exit(bad ? 1 : 0);
} else if (cmd === 'check') {
  let bad = 0; let n = 0;
  for (const id of ids()) {
    if (!fs.existsSync(enFile(id))) continue;
    n++;
    const err = checkPair(viOf(id), fs.readFileSync(enFile(id), 'utf8'));
    console.log(err.length ? `FAIL ${id}: ${err.join('; ')}` : `PASS ${id}`);
    if (err.length) bad++;
  }
  console.log(`${n} English versions, ${bad} errors`);
  process.exit(bad ? 1 : 0);
} else if (main) {
  console.log('usage: node scripts/guidance-en.mjs prep|apply <out.jsonl>|check  [--ids 016,017]');
}

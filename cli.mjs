#!/usr/bin/env node
// CLI for people and AI agents.
//   node cli.mjs make --template 009[,045,062] --content <file|string> [--duration 8] [--ratio 9:16|16:9|4:3|3:4] [--mode manual|agent|opencode|api|auto] [--at 2026-11-28T07:00] [--json]
//   node cli.mjs story --idea <file|string> [--duration 30] [--tone …] [--audience …] [--brand …] [--cta …] [--scene-len 8] [--lang en|vi] [--platform tiktok|reels|shorts|linkedin] [--hook …] [--structure …] [--cta-type …] [--series …] [--keywords …] [--engine auto|api|opencode] [--out story.json] [--json]
//   node cli.mjs rewrite --template 009 --content <file|string> [--duration 30] [--engine auto|api|opencode] [--json]
//   node cli.mjs run-due            (run scheduled jobs that are due — for Windows Task Scheduler)
//   node cli.mjs render <jobId> [--quality draft|looks|delivery] [--audio file]
//   node cli.mjs audio <jobId> [--export]   (mix + mux audio per scene/audio.json, without re-rendering the picture)
//   node cli.mjs list [--json]
//   node cli.mjs show <jobId>
//   node cli.mjs templates [--json]
//   node cli.mjs edit <video> --style <id> [--music file] [--content "extra direction"] [--names "Lumfin, …"] [--target 45] [--draft] [--llm off] [--json]
//   node cli.mjs edit-revise <editId> "<revision text>" [--file f]   ·   edit-show <editId>   ·   edit-run <editId>   ·   edit-rm <editId>
//   node cli.mjs long <video|YouTube link> [--lang auto|vi|en] [--count 12] [--min 20] [--max 60] [--style <id>] [--ratio 9:16] [--has-captions] [--auto N]
//   node cli.mjs long-show <id> [--json]  ·  long-build <id> [--top 8 | --pick c07,c02] [--style <id>]  ·  long-find <id> [--instruction "…"]  ·  long-resume <id>  ·  long-rm <id>  ·  longs
//   node cli.mjs pack inspect|install|list|rm|export …   (template packs .lumpack, see: node cli.mjs pack)
//   node cli.mjs learn <video> --kind template --consent [--name "…"] [--from 0] [--note "…"] [--no-test] [--json]
//   node cli.mjs drafts [--json]  ·  draft-show <id>  ·  draft-save <id> --slug <slug> --name "…"  ·  draft-rm <id>
//   node cli.mjs voices [--json]   ·   voice-add <file> --name "Name" --consent [--text "sample text"]   ·   voice-rename <id> "Name"   ·   voice-rm <id>
import fs from 'node:fs';
import path from 'node:path';
import { createJob, createJobs, parseTemplateIds, MAX_BATCH, runJob, renderJob, runDue, listJobs, readJob, readLog, jobPaths, loadCatalog, hasGuidance, exportOutput } from './generator/jobs.mjs';
import { parseArgs, probe } from './engine/lib.mjs';
import { rewriteScript } from './generator/rewrite.mjs';
import { generateStory } from './generator/story.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const { pos, opt } = parseArgs(rest);
const out = (o) => console.log(opt.json ? JSON.stringify(o, null, 2) : o);
/** --music <style|auto|none> --voice <name|auto|none> --no-sfx → {music, voice, sfx}; an omitted field = undefined (keep current). */
const audioOpts = () => ({ music: opt.music === true ? undefined : opt.music, voice: opt.voice === true ? undefined : opt.voice, sfx: opt['no-sfx'] ? false : opt.sfx ? true : undefined });

function usage() {
  console.log(`WhynotFree CLI
  make --template <id>[,<id>…] --content <file|string> [--duration 8] [--ratio 9:16] [--mode manual|opencode|api|auto] [--model auto|opus|sonnet|haiku] [--guidance-lang auto|vi|en] [--at <time>] [--json]
       --template 009,045,062 : several templates (max ${MAX_BATCH}) → one job per template, same content + options, run one after another.
                                Everything is checked first: one bad id / missing guidance and no job is created.
       --music <style|auto|none> --voice <voice name|vc-…|auto|none> --no-sfx : audio (default auto, auto, sfx on)
                                vc-xxxxxxxx = your cloned voice (see: node cli.mjs voices), speaks Vietnamese only
       --duration: 3 seconds → 10 minutes, seconds (90) or minutes:seconds (1:30, 10:00). Default 8.
       --ratio: frame ratio 9:16 (1080×1920, default) · 16:9 (1920×1080) · 4:3 (1440×1080) · 3:4 (1080×1440)
       --guidance-lang: which guidance file the AI reads. auto (default) = match the content language; en with an untranslated template → Vietnamese version.
                        On-screen text always follows the content language.
       manual (default): writes jobs/<id>/PROMPT.md, job stays waiting_agent. The agent writes
                          jobs/<id>/brief.json + scene/index.html then calls: node cli.mjs render <id>
       opencode: runs OpenCode headless to generate the scene, then renders it.
       api: calls the selected provider's API (Claude by default). auto: api → opencode → manual.
       --at 2026-11-28T07:00 : schedule (local time). Job is scheduled; a running server picks it up,
                              or Task Scheduler calls: node cli.mjs run-due
  story --idea <file|string> [--duration 30] [--tone …] [--audience …] [--brand …] [--cta …] [--scene-len 8] [--lang en|vi]
        [--platform tiktok|reels|shorts|linkedin] [--hook auto|stat|question|loop|contrarian|mistake|before_after]
        [--structure auto|pas|aida|listicle|story] [--cta-type auto|follow|comment|save|share|link|none]
        [--series «series name»] [--keywords «a, b»] [--engine auto|api|opencode] [--out story.json] [--json]
                       idea → structured story script (scenes, on-screen text, narration, CTA).
                       --platform/--hook/--structure/--cta-type inject the matching playbook (same as the /script page).
                       Prints a readable version; --out writes the full JSON. Feed it to: node cli.mjs make --content …
  rewrite --template <id> --content <file|string> [--duration 8] [--engine auto|api|opencode] [--guidance-lang auto|vi|en] [--json]
                       rewrites the content into a script that fits the template + duration (prints it, creates no job)
  run-due              runs every scheduled job that is due
  run <jobId>          runs one job end to end (generate scene + render), ignoring the scheduled time
  render <jobId> [--quality draft|looks|delivery] [--audio file]   preview.jpg + out.mp4
                       (with scene/audio.json it mixes music + sfx + voice and muxes it into out.mp4)
  audio <jobId> [--music <style|auto|none>] [--voice <name|auto|none>] [--no-sfx] [--export] [--json]
                       re-mixes audio per scene/audio.json (+ options) and muxes it into the rendered picture, WITHOUT re-rendering.
                       out.mp4 = latest cut, older cut → versions/out-<n>.mp4, silent picture: out.silent.mp4.
                       Picking a voice with no narration yet → the AI writes short lines. --export: copy to OUTPUT_DIR
  audio-options [--json]   music styles + voices available on this machine
  list [--json]        list jobs
  show <jobId>         status + log + paths
  templates [--json]   which templates have guidance (built-in + installed packs; source column)
  pack inspect <file.lumpack> [--json]             check a pack, print the report, do not install
  pack install <file.lumpack> [--yes] [--replace]  install (without --yes it prints the report then asks)
  pack list [--json]  ·  pack rm <packId>
  pack export --id <author.pack-name> --name "…" --author "…" [--license CC-BY-4.0] [--version 1.0.0]
              [--provenance original|own-video|style-study] [--description "…"]
              --items <ref,ref…> | --all-templates | --all-styles | --mine   -o <file.lumpack>
                       ref: 009 · sach-gon · author.pack-name/slug (prefix template:… / style:… when ambiguous)
                       Community packs run locked down: the AI only reads/writes inside the job folder. Template from a pack: make --template author.pack-name/slug
  edit <video> --style <id> [--ratio 9:16|16:9|4:3|3:4] [--music file] [--content "extra direction"] [--names "proper names, …"] [--target 45] [--draft] [--llm off] [--broll off|mine|free] [--json]
                       --broll mine: inserts clips from my library (broll-lib/) where the speech matches a tag; free: adds Pexels/Pixabay clips
                       into gaps (needs a key saved in the app). Default off.
                       rebuilds your own footage following an edit-style card (edit-styles/<id>.md) → edits/<id>/out.mp4
                       cuts filler/retakes (LLM), Vietnamese subtitles, zoom, reframe on faces for --ratio (default 9:16;
                       landscape clip + 16:9 keeps the frame), auto-ducked music, sfx, −14 LUFS.
                       --draft: PIL-drawn subtitles (fast), HyperFrames subtitles by default. Install first: node edit/setup.mjs
                       --target 45: long clip (5–20 minutes) → the LLM picks the best stretch (hook … ending) into a ≈ 45 s short
  broll-lib [--json] · broll-lib add <file…> · broll-lib tags <name> "tag, tag"
  broll-lib add-yt <YouTube link> [--from 0:10 --to 0:20]   downloads EXACTLY that stretch (≤ 60 s) into the library, records the source (link, channel, timestamps)
                       my clip library for b-roll (copies files in, tags stored in tags.txt); relocate: WHYNOTFREE_BROLL_LIB
  edit-revise <editId> "<text>" | --file <f>   revise in words ("drop the first 3 seconds", "zoom less") then re-render, no re-analysis
  edit-show <editId> [--json]     status, progress, LLM-fixed text, log
  edit-run <editId>               run one created edit (used by MCP/REST)
  edit-rm <editId>                delete one edit completely (edits/<id> folder)
  edit-styles [--json]            edit styles (edit-styles/<id>.md): id, name, default length, whether a thumbnail exists
  long <video|YouTube link> [--lang auto|vi|en] [--count 12] [--min 20] [--max 60] [--style podcast-trich-doan] [--ratio 9:16]
       [--has-captions] [--content "extra direction"] [--names "names, …"] [--auto N] [--json]
                       cuts a long clip (≤ 4 hours) into several reels: 540p preview → block transcript → face/scene scan
                       → AI picks the best stretches (score + reason) → stops for review (long-show), or --auto N: builds the N highest-scored ones.
                       YouTube link: needs yt-dlp (node edit/setup.mjs --ytdlp). Only download video you have the right to use.
  long-show <id> [--json]         candidate table: rank, score, time, length, title, treatment, reel built
  long-build <id> [--top 8 | --pick c07,c02] [--style <id>]   builds reels (each reel is a regular edit, openable in Studio)
  long-find <id> [--instruction "…"] [--count N]   re-select/find more stretches without re-scanning
  long-resume <id>  ·  long-rm <id>  ·  longs [--json]
  voices [--json]                 lists available voices + "My voices" (cloned voices, id vc-…)
  voice-add <file> --name "Name" --consent [--text "sample text"] [--json]
                                  clones a voice from one file (wav/mp3/m4a/ogg/webm, 10 seconds – 3 minutes, ≤ 30 MB).
                                  --consent: confirm this is your voice, or that the person allowed you to use it.
                                  Stored in ~/.whynotfree/voices/<id>/ (override with WHYNOTFREE_VOICES_DIR). Use: make … --voice <id>
  voice-rename <id> "Name"  ·  voice-rm <id>
  learn <video> --kind template --consent [--name "Template name"] [--from 0] [--note "what this video is"] [--category faceless|ads|multi-style|viet-nam] [--no-test] [--json]
                       creates a template from one local video (mp4/mov/webm, 4 seconds – 3 minutes, ≤ 200 MB): measure → AI writes guidance
                       → one test build (sandboxed) → compare with the original → one revision round → draft. Learns the STYLE, never copies text/logo/characters.
                       --consent: confirm this video is yours, or that you only use it to study the style.
                       --from: start second of the 8-second stretch learned (default 0). --no-test: skip the test build (at your own risk).
                       Draft in ~/.whynotfree/drafts/<id>/ (override with WHYNOTFREE_HOME); the reference video never enters a pack.
  drafts [--json]      list drafts  ·  draft-show <id> [--json] [--text]  (prints the draft guidance with --text)
  draft-save <id> --slug <slug> --name "Name"   saves it as a "Mine" template: make --template local.mine/<slug>
  draft-rm <id>        discard a draft (deletes the reference video + the draft)`);
}

// ---- cutting long clips (edit/long.mjs) ----
async function longCmd() {
  const Lg = await import('./edit/long.mjs');
  const str = (k) => (typeof opt[k] === 'string' ? opt[k] : undefined);
  const log = opt.json ? () => {} : console.log;
  const show = (id) => {
    const v = Lg.longView(id, { withLog: false });
    if (!v) { console.error('no such long-clip record: ' + id); process.exit(1); }
    if (opt.json) { out(v); return v; }
    const hms = (s) => { const x = Math.floor(s); return `${Math.floor(x / 3600)}:${String(Math.floor((x % 3600) / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
    console.log(`${v.id} · ${v.status}${v.stage ? ` · ${v.stage} ${v.pct}%` : ''}${v.note ? ' · ' + v.note : ''}${v.error ? ' · ERROR: ' + v.error : ''}`);
    console.log(`source: ${v.source?.name} · ${v.source?.duration ? (v.source.duration / 60).toFixed(1) + ' min' : '?'} · language ${v.lang?.detected || v.lang?.want}`);
    for (const [k, st] of Object.entries(v.stages || {})) console.log(`  ${k.padEnd(10)} ${st.done ? 'done' : '…'}${st.seconds != null ? ` ${st.seconds} s` : ''}${st.inputTokens != null ? ` · tokens in ${st.inputTokens} / out ${st.outputTokens}` : ''}`);
    for (const c of v.candidates) {
      const tr = c.effective || {};
      console.log(`${c.picked ? '●' : '○'} ${String(c.rank).padStart(2)} ${c.id} ${String(c.score ?? c.pre ?? '-').padStart(3)}  ${hms(c.start)}–${hms(c.end)} ${String(Math.round(c.seconds)).padStart(3)} s  ${c.title}`);
      console.log(`        ${tr.reframe}/${tr.captions === 'on' ? 'captions' : 'no captions'}/${tr.cut}${c.treat?.multi ? ' · 2 people (tracks the largest face)' : ''}${c.warnings?.length ? ' · ⚠ ' + c.warnings.join(',') : ''}${c.reel?.editId ? ` · reel ${c.reel.status}${c.reel.editId ? ' ' + c.reel.editId : ''}` : ''}`);
      if (c.why) console.log(`        ${c.why}`);
    }
    return v;
  };
  if (cmd === 'longs') { const list = Lg.listLongs(); if (opt.json) out(list); else for (const l of list) console.log(`${l.id} ${l.status.padEnd(11)} ${String(l.candidates).padStart(3)} clips ${String(l.reels).padStart(3)} reels  ${l.source.name}`); return; }
  if (!pos[0]) { usage(); process.exit(2); }
  if (cmd === 'long') {
    const isUrl = /^https?:\/\//i.test(pos[0]);
    const L = await Lg.createLong({ ...(isUrl ? { url: pos[0] } : { path: pos[0] }), lang: str('lang'), count: str('count'), minSec: str('min'), maxSec: str('max'), style: str('style'), ratio: str('ratio'),
      sourceCaptions: opt['has-captions'] ? 'yes' : 'no', content: str('content') ? readContent(str('content')) : '', names: str('names'), auto: str('auto') });
    log(`record ${L.id}: ${L.source.name}`);
    let last = '';
    const timer = setInterval(() => { const v = Lg.readLong(L.id); const s = `${v.status} ${v.stage || ''} ${v.pct}% ${v.note || ''}`; if (s !== last) { last = s; log('  ' + s); } }, 2000);
    await Lg.runLongScan(L.id, { log });
    clearInterval(timer);
    const v = show(L.id);
    process.exit(['error', 'interrupted'].includes(v.status) ? 1 : 0);
  }
  if (cmd === 'long-show') { show(pos[0]); return; }
  if (cmd === 'long-rm') { Lg.deleteLong(pos[0]); console.log('deleted record ' + pos[0] + ' (built reels stay in edits/)'); return; }
  if (cmd === 'long-find') { await Lg.findCandidates(pos[0], { instruction: str('instruction'), count: str('count') }, { log }); show(pos[0]); return; }
  if (cmd === 'long-resume') {
    const r = Lg.resumeLong(pos[0], { log });
    log('resuming: ' + (r.resumed || 'nothing left to do'));
    while (['queued', 'downloading', 'scanning', 'selecting', 'building'].includes(Lg.readLong(pos[0]).status)) await new Promise((x) => setTimeout(x, 2000));
    show(pos[0]); return;
  }
  if (cmd === 'long-build') {
    const body = { style: str('style') };
    if (str('pick')) body.ids = str('pick').split(',').map((x) => x.trim()).filter(Boolean);
    else if (str('top')) body.top = Number(str('top'));
    const b = Lg.buildReels(pos[0], body, { log });
    log(`building ${b.queue.length} reel(s): ${b.queue.join(', ')}`);
    const r = await b.done;
    show(pos[0]);
    process.exit(r.failed.length ? 1 : 0);
  }
}

async function learnCmd() {
  const D = await import('./packs/drafts.mjs');
  const fmtS = (ms) => `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}`;
  const summary = (v) => {
    console.log(`Draft ${v.id}  ${v.status}${v.error ? '  — ' + v.error : ''}`);
    for (const k of v.stepOrder) { const s = v.steps[k]; if (s) console.log(`  ${k.padEnd(10)} ${fmtS(s.ms).padStart(6)}  $${(s.costUSD || 0).toFixed(3)}${s.engine ? `  ${s.engine}/${s.model}` : ''}${s.note ? '  ' + s.note : ''}`); }
    console.log(`  total      ${fmtS(v.totals.ms).padStart(6)}  $${v.totals.costUSD.toFixed(3)}${v.tested === false ? '  (no test build)' : ''}`);
    if (v.compare) for (const r of v.compare.rows) console.log(`  ${r.off ? '≠' : '='} ${r.label}: original ${r.ref ?? '-'} · test ${r.test ?? '-'}${r.dev != null ? ` (off by ${Math.round(r.dev * 100)}%)` : ''}`);
    if (v.review?.diffs?.length) console.log('  differences the AI spotted:\n' + v.review.diffs.map((x) => '   - ' + x).join('\n'));
    if (v.lint) { for (const e of v.lint.errors) console.log('  ERROR: ' + e); for (const w of v.lint.warnings) console.log('  Warning: ' + w); }
    if (v.testJobId) console.log(`  test build: jobs/${v.testJobId}/out.mp4`);
    if (v.savedAs) console.log(`  saved: ${v.savedAs} "${v.savedName}"  (make --template ${v.savedAs})`);
  };
  if (cmd === 'learn') {
    if (!pos[0]) { usage(); process.exit(2); }
    if (opt.kind && opt.kind !== 'template') { console.error('This release only supports --kind template (learning an Edit style comes later)'); process.exit(2); }
    if (!opt.consent) { console.error(`Needs --consent: "${D.CONSENT_TEXT}"`); process.exit(2); }
    const src = path.resolve(pos[0]);
    const d = await D.prepareDraft({ src, filename: path.basename(src), consent: true, name: typeof opt.name === 'string' ? opt.name : undefined, from: opt.from, note: typeof opt.note === 'string' ? opt.note : undefined, category: opt.category, skipTest: !!opt['no-test'] });
    if (!opt.json) console.log(`Draft ${d.id} — ${D.draftDir(d.id)}`);
    const r = await D.runDraft(d.id, { log: (l) => { if (!opt.json) console.log('  ' + l); } });
    const v = D.draftView(r);
    if (opt.json) out(v); else { summary(v); if (r.status === 'ready') console.log(`View guidance: node cli.mjs draft-show ${r.id} --text · Save: node cli.mjs draft-save ${r.id} --slug <slug> --name "Name"`); }
    process.exit(r.status === 'ready' ? 0 : 1);
  }
  if (cmd === 'drafts') {
    const list = D.listDrafts().map((d) => D.draftView(d));
    if (opt.json) return out(list);
    if (!list.length) console.log('(no drafts yet)');
    for (const v of list) console.log(`${v.id}  ${v.status.padEnd(10)} ${fmtS(v.totals.ms).padStart(6)}  $${v.totals.costUSD.toFixed(3)}  ${v.savedAs || v.name || v.video?.filename || ''}`);
    return;
  }
  const v = D.draftView(D.readDraft(pos[0] || ''), { withText: !!opt.text || opt.json, withLog: !!opt.json });
  if (!v) { console.error('No such draft'); process.exit(1); }
  if (cmd === 'draft-show') { if (opt.json) out(v); else { summary(v); if (opt.text) console.log('\n' + (v.guidance || '(no guidance)')); } return; }
  if (cmd === 'draft-save') {
    const r = D.saveDraft(v.id, { slug: opt.slug, name: typeof opt.name === 'string' ? opt.name : undefined });
    if (opt.json) out(r); else console.log(`Saved to Mine: ${r.ref} "${r.name}"${r.thumb ? ` (thumbnail from job ${r.thumbFrom})` : ''}. Build: node cli.mjs make --template ${r.ref} --content "…"`);
    return;
  }
  if (cmd === 'draft-rm') { D.discardDraft(v.id); console.log(`Discarded draft ${v.id} (deleted the reference video + draft)`); }
}

async function packCmd() {
  const P = await import('./packs/pack.mjs');
  const R = await import('./packs/registry.mjs');
  const sub = pos[0];
  const printReport = (pk) => {
    const m = pk.manifest;
    if (m) {
      console.log(`Pack: ${m.id} ${m.version} — ${m.name}`);
      console.log(`Author: ${m.author?.name || '?'}${m.author?.contact ? ' (' + m.author.contact + ')' : ''} · license ${m.license} · provenance ${m.provenance} · needs WhynotFree ≥ ${m.engine?.min}`);
      const k = (kind) => pk.items.filter((x) => x.kind === kind).length;
      console.log(`Items: ${k('template')} templates, ${k('edit-style')} edit styles · file sha256 ${pk.fileSha256}`);
    }
    for (const e of pk.report.errors.slice(0, 30)) console.log('ERROR: ' + e);
    if (pk.report.errors.length > 30) console.log(`… and ${pk.report.errors.length - 30} more errors`);
    for (const w of pk.report.warnings.slice(0, 30)) console.log('Warning: ' + w);
    console.log(pk.report.errors.length ? `REJECTED (${pk.report.errors.length} errors)` : 'PASSED — community templates run locked down: the AI only reads/writes inside this video\'s folder');
  };
  if (sub === 'inspect' || sub === 'install') {
    if (!pos[1]) { usage(); process.exit(2); }
    const pk = P.readPack(pos[1], { source: 'file' });
    if (opt.json && sub === 'inspect') out({ manifest: pk.manifest, fileSha256: pk.fileSha256, report: pk.report, items: pk.items.map((x) => ({ kind: x.kind, slug: x.slug, warnings: x.warnings })) });
    else if (!opt.json) printReport(pk);
    if (sub === 'inspect') process.exit(pk.report.errors.length ? 1 : 0);
    if (pk.report.errors.length) { if (opt.json) out({ ok: false, errors: pk.report.errors }); process.exit(1); }
    if (!opt.yes) {
      if (!process.stdin.isTTY) { console.error('Add --yes to install (no keyboard to ask on)'); process.exit(2); }
      const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
      const a = (await rl.question('Install this pack? (y/n) ')).trim().toLowerCase(); rl.close();
      if (!['c', 'co', 'y', 'yes'].includes(a)) { console.log('Cancelled.'); process.exit(0); }
    }
    const m = P.installPack(pk, { source: 'file', replace: !!opt.replace });
    if (opt.json) out(m); else console.log(`Installed ${m.id} ${m.version} into ${R.packDir(m.id)}`);
    process.exit(0);
  }
  if (sub === 'list') {
    const list = R.listPacks();
    if (opt.json) return out(list.map(({ id, version, name, author, license, items, source, verified, installedAt }) => ({ id, version, name, author, license, items: items.length, source, verified, installedAt })));
    if (!list.length) console.log(`(no packs installed) — ${R.packsDir()}`);
    for (const m of list) console.log(`${m.id.padEnd(30)} ${m.version.padEnd(8)} ${String(m.items.length).padStart(3)} items  ${m.license.padEnd(12)} ${m.name}`);
    return;
  }
  if (sub === 'rm') {
    if (!pos[1]) { usage(); process.exit(2); }
    P.uninstallPack(pos[1]);
    console.log('uninstalled pack ' + pos[1]);
    return;
  }
  if (sub === 'export') {
    const str = (k) => (typeof opt[k] === 'string' ? opt[k] : undefined);
    let items = [];
    if (str('items')) items.push(...str('items').split(',').map((x) => x.trim()).filter(Boolean));
    if (opt['all-templates']) items.push(...loadCatalog().filter((t) => hasGuidance(t.id)).map((t) => 'template:' + t.id));
    if (opt['all-styles']) items.push(...R.BUILTIN_STYLES.map((x) => 'style:' + x));
    if (opt.mine) items.push(...P.mineRefs());
    items = [...new Set(items)];
    const file = str('o') || str('out');
    if (!str('id') || !str('name') || !str('author') || !file || !items.length) { usage(); process.exit(2); }
    const r = P.exportPack({ id: str('id'), version: str('version') || '1.0.0', name: str('name'), nameEn: str('name-en'), description: str('description'),
      author: { name: str('author'), ...(str('contact') ? { contact: str('contact') } : {}) }, license: str('license') || 'CC-BY-4.0', provenance: str('provenance') || 'original', items });
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, r.buffer);
    if (opt.json) out({ file: path.resolve(file), bytes: r.buffer.length, fileSha256: r.fileSha256, items: r.manifest.items.length, warnings: r.report.warnings.length });
    else console.log(`Exported ${r.manifest.items.length} items → ${path.resolve(file)} (${(r.buffer.length / 1024 / 1024).toFixed(2)} MB, sha256 ${r.fileSha256}, ${r.report.warnings.length} text warnings)`);
    return;
  }
  usage(); process.exit(2);
}

const readContent = (c) => (fs.existsSync(c) && fs.statSync(c).isFile() ? fs.readFileSync(c, 'utf8') : c);

try {
  if (cmd === 'story') {
    if (!opt.idea) { usage(); process.exit(2); }
    const sv = (k) => (typeof opt[k] === 'string' ? opt[k] : undefined);
    const r = await generateStory({
      idea: readContent(String(opt.idea)),
      durationS: opt.duration === true ? undefined : opt.duration,
      tone: sv('tone'), audience: sv('audience'), brand: sv('brand'), cta: sv('cta'),
      sceneLenS: opt['scene-len'] === true ? undefined : opt['scene-len'],
      lang: sv('lang'), engine: typeof opt.engine === 'string' ? opt.engine : undefined,
      platform: sv('platform'), hook: sv('hook'), structure: sv('structure'), ctaType: sv('cta-type'),
      series: sv('series'), keywords: sv('keywords'),
    });
    const outFile = typeof opt.out === 'string' ? opt.out : null;
    if (outFile) fs.writeFileSync(outFile, JSON.stringify(r, null, 2));
    if (opt.json) out(r);
    else {
      console.log(`# ${r.story.title}${r.story.logline ? `\n${r.story.logline}` : ''}\n`);
      for (const s of r.story.scenes) console.log(`[${s.from}–${s.to}s · ${s.beat}] ${s.onScreen.join(' / ')}${s.narration ? `\n  🗣 ${s.narration}` : ''}${s.visual ? `\n  🎨 ${s.visual}` : ''}`);
      if (r.story.cta) console.log(`\nCTA: ${r.story.cta}`);
      console.error(`\n(engine ${r.engine}${r.fallbackFrom ? ', after falling back from ' + r.fallbackFrom : ''}${r.usage ? `, ${r.usage.inputTokens} tokens in / ${r.usage.outputTokens} out${r.usage.costUSD != null ? ` ≈ $${r.usage.costUSD}` : ''}` : ''}${outFile ? `; wrote ${outFile}` : ''})`);
    }
    // --make --template 009: reuse the script to create a job (--run to render it right away)
    if (opt.make) {
      if (!opt.template || opt.template === true) { console.error('--make needs --template <id>'); process.exit(2); }
      const job = createJob({ templateId: String(opt.template), content: r.content, durationS: r.story.totalDurationS, mode: typeof opt.mode === 'string' ? opt.mode : 'manual', model: typeof opt.model === 'string' ? opt.model : undefined, story: r.story, source: 'cli' });
      console.log(`\njob ${job.id} · template ${job.templateId} · ${job.durationS}s · ${job.mode}`);
      if (opt.run) { const done = await runJob(job.id); console.log(`finished: ${done.status}${done.error ? ' — ' + done.error : ''}`); }
    }
    process.exit(0);
  } else if (cmd === 'rewrite') {
    if (!opt.template || !opt.content) { usage(); process.exit(2); }
    const r = await rewriteScript({ templateId: String(opt.template), content: readContent(String(opt.content)), durationS: opt.duration === true ? undefined : opt.duration, engine: typeof opt.engine === 'string' ? opt.engine : undefined, guidanceLang: typeof opt['guidance-lang'] === 'string' ? opt['guidance-lang'] : undefined });
    if (opt.json) out(r);
    else {
      console.log(r.script + (r.notes ? `\n\n--- notes ---\n${r.notes}` : ''));
      console.error(`\n(engine ${r.engine}${r.fallbackFrom ? ', after falling back from ' + r.fallbackFrom : ''}${r.usage ? `, ${r.usage.inputTokens} tokens in / ${r.usage.outputTokens} out${r.usage.costUSD != null ? ` ≈ $${r.usage.costUSD}` : ''}` : ''})`);
    }
    process.exit(0);
  } else if (cmd === 'make') {
    if (!opt.template || opt.template === true || !opt.content) { usage(); process.exit(2); }
    const content = readContent(String(opt.content));
    const mode = opt.mode || process.env.VIDEOAI_CLI_MODE || 'manual';
    const ids = parseTemplateIds(String(opt.template));
    const input = { content, durationS: opt.duration === true ? undefined : opt.duration, aspect: typeof opt.ratio === 'string' ? opt.ratio : undefined, mode, model: typeof opt.model === 'string' ? opt.model : undefined, runAt: opt.at, source: 'cli', guidanceLang: typeof opt['guidance-lang'] === 'string' ? opt['guidance-lang'] : undefined,
      audio: (({ music, voice, sfx }) => ({ music: music ?? 'auto', voice: voice ?? 'auto', sfx: sfx ?? true }))(audioOpts()) };
    // one template: as before. Several: validate the whole batch, create them all, then run each job in turn.
    const jobs = ids.length > 1 ? createJobs({ ...input, templateIds: ids }) : [createJob({ ...input, templateId: ids[0] || String(opt.template) })];
    const results = [];
    for (const [i, job] of jobs.entries()) {
      const p = jobPaths(job.id);
      const done = await runJob(job.id);
      results.push({ ...done, paths: p });
      if (opt.json) continue;
      if (jobs.length > 1) console.log(`\n[${i + 1}/${jobs.length}] template ${job.templateId}`);
      console.log(`job: ${job.id}  status: ${done.status}`);
      if (done.status === 'scheduled') console.log(`Scheduled for: ${new Date(done.runAt).toLocaleString('en-GB')} — a running server will pick it up, or: node cli.mjs run-due`);
      else if (done.status === 'waiting_agent') {
        console.log(`Prompt: ${p.prompt}\nWrite: ${p.scene}\\index.html (+ brief.json)\nThen run: node cli.mjs render ${job.id}`);
      } else if (done.status === 'done') console.log(`MP4: ${p.mp4}\nPreview: ${p.preview}`);
      else if (done.error) console.log('Error: ' + done.error);
    }
    if (opt.json) out(jobs.length > 1 ? { jobs: results } : results[0]);
    process.exit(results.some((d) => d.status === 'error') ? 1 : 0);
  } else if (cmd === 'broll-lib') {
    // my clip library: list · add files (COPIES, never moves the originals) · set tags
    const B = await import('./edit/broll.mjs');
    if (pos[0] === 'add') {
      const files = pos.slice(1); if (!files.length) { usage(); process.exit(2); }
      let bad = 0;
      for (const f of files) {
        const inc = path.join(B.libDir(), '.incoming'); fs.mkdirSync(inc, { recursive: true });
        const tmp = path.join(inc, `cli-${process.pid}-${Date.now()}.part`);
        try { fs.copyFileSync(f, tmp); const it = await B.addToLib(tmp, path.basename(f)); console.log(`+ ${it.name}  ${it.kind}${it.duration ? ' ' + it.duration + ' s' : ''}  tags: ${it.tags.join(', ') || '(none)'}`); }
        catch (e) { bad++; console.error(`! ${f}: ${e.message}`); }
        finally { fs.rmSync(tmp, { force: true }); }
      }
      process.exit(bad ? 1 : 0);
    }
    if (pos[0] === 'add-yt') {
      if (!pos[1]) { usage(); process.exit(2); }
      const Y = await import('./edit/broll-yt.mjs');
      const s = (k, d) => (typeof opt[k] === 'string' ? opt[k] : d);
      try {
        const j0 = Y.startYtJob({ url: pos[1], from: s('from', '0:00'), to: s('to', '0:10') });
        let j = j0; let last = '';
        while (!['done', 'error', 'cancelled'].includes(j.state)) {
          await new Promise((r) => setTimeout(r, 700)); j = Y.ytJob(j0.id);
          const line = `${j.state} ${j.pct}%`; if (!opt.json && line !== last) { last = line; console.log('  ' + line); }
        }
        if (j.state !== 'done') throw new Error(j.error || j.state);
        if (opt.json) out(j.item);
        else console.log(`+ ${j.item.name}  ${j.item.duration} s  source: ${j.item.source.url} (${j.item.source.channel || '?'})  tags: ${j.item.tags.join(', ') || '(none)'}`);
        process.exit(0);
      } catch (e) { console.error('! ' + e.message); process.exit(1); }
    }
    if (pos[0] === 'tags') {
      if (!pos[1] || pos[2] === undefined) { usage(); process.exit(2); }
      console.log(`${pos[1]}: ${B.setTags(pos[1], pos[2].split(/[,;]/)).join(', ')}`);
      process.exit(0);
    }
    const items = B.listLib();
    if (opt.json) out({ folder: B.libDir(), items });
    else { console.log(`Library: ${B.libDir()} (${items.length} clips)`); for (const it of items) console.log(`${it.name.padEnd(34)} ${it.kind.padEnd(5)} ${it.duration ? String(it.duration).padStart(6) + ' s' : '        '}  ${it.tags.join(', ')}`); }
    process.exit(0);
  } else if (['edit', 'edit-run', 'edit-revise', 'edit-show', 'edit-rm'].includes(cmd)) {
    const E = await import('./edit/jobs.mjs');
    const log = opt.json ? () => {} : console.log;
    let r;
    if (cmd === 'edit-rm') {
      if (!pos[0]) { usage(); process.exit(2); }
      E.deleteEdit(pos[0]);
      console.log('deleted edit ' + pos[0]);
      process.exit(0);
    }
    if (cmd === 'edit-show') {
      const v = pos[0] && E.editView(pos[0]);
      if (!v) { console.error('no such edit ' + (pos[0] || '')); process.exit(1); }
      if (opt.json) out(v);
      else {
        console.log(`${v.id} · ${v.status}${v.step ? ` · ${v.step} ${v.pct}%` : ''}`);
        console.log(`MP4: ${v.files.out || '-'}`);
        if (v.fixes.length) console.log('Text fixed by the LLM: ' + v.fixes.map((f) => `${f.heard} → ${f.text || '(hidden)'}`).join(', '));
        if (v.checks?.figures?.length) console.log('Uncertain figures (not drawn on graphics): ' + v.checks.figures.map((f) => `${f.text}: ${f.why}`).join('; '));
        console.log((v.log || []).slice(-8).join('\n'));
      }
      process.exit(0);
    }
    if (cmd === 'edit') {
      if (!pos[0]) { usage(); process.exit(2); }
      const job = await E.createEdit({ video: pos[0], style: typeof opt.style === 'string' ? opt.style : 'sach-gon', ratio: typeof opt.ratio === 'string' ? opt.ratio : undefined, music: typeof opt.music === 'string' ? opt.music : undefined,
        content: typeof opt.content === 'string' ? readContent(opt.content) : undefined, names: typeof opt.names === 'string' ? opt.names : undefined,
        draft: !!opt.draft, llm: opt.llm === 'off' ? 'off' : 'on', target: opt.target === undefined || opt.target === true ? undefined : opt.target,
        broll: typeof opt.broll === 'string' ? opt.broll : undefined });
      r = await E.runEditJob(job.id, { log });
    } else if (cmd === 'edit-run') {
      if (!pos[0]) { usage(); process.exit(2); }
      r = await E.runEditJob(pos[0], { log });
    } else {
      // revision text: argument, or --file <path> (MCP uses this: text starting with "--" is not mistaken for a flag)
      const text = typeof opt.file === 'string' ? fs.readFileSync(opt.file, 'utf8') : pos.slice(1).join(' ');
      if (!pos[0] || !text.trim()) { usage(); process.exit(2); }
      r = await E.reviseEditJob(pos[0], text, { log });
    }
    if (opt.json) out(E.editView(r.id));
    else {
      console.log(r.ok ? [`edit: ${r.id}`, `MP4: ${r.out}`, `EDL: ${r.edl}`, `Preview: ${path.join(r.dir, 'preview.jpg')}`].join('\n') : 'Error: ' + r.error);
      for (const f of r.checks?.figures || []) console.log(`Uncertain figure, not drawn on graphics: ${f.text} — ${f.why}`);
      for (const w of (r.warnings || []).filter((x) => x.startsWith('text still overflowing'))) console.log(w);
    }
    process.exit(r.ok ? 0 : 1);
  } else if (['long', 'long-show', 'long-build', 'long-find', 'long-resume', 'long-rm', 'longs'].includes(cmd)) {
    await longCmd();
  } else if (cmd === 'render') {
    if (!pos[0]) { usage(); process.exit(2); }
    const done = await renderJob(pos[0], { quality: opt.quality || 'looks', audio: opt.audio });
    const p = jobPaths(pos[0]);
    if (opt.json) out({ ...done, paths: p });
    else {
      console.log(`job: ${done.id}  status: ${done.status}${done.error ? '  error: ' + done.error : ''}`);
      if (done.status === 'done') console.log(`MP4: ${p.mp4}\nPreview: ${p.preview}`);
    }
    process.exit(done.status === 'done' ? 0 : 1);
  } else if (cmd === 'audio') {
    // Re-mix audio + mux into the rendered picture, WITHOUT re-rendering. Previous cut (if it had audio) → versions/out-<n>.mp4.
    if (!pos[0]) { usage(); process.exit(2); }
    const { reAudio } = await import('./generator/audio-job.mjs');
    const res = await reAudio(pos[0], audioOpts(), { log: (l) => console.log(l), exportOut: !!opt.export });
    if (opt.json) out(res);
    else console.log(`MP4: ${jobPaths(pos[0]).mp4} (version ${res.version})${res.warnings.length ? `
${res.warnings.length} audio warning(s) (see above)` : ''}`);
    process.exit(0);
  } else if (cmd === 'audio-options') {
    const { audioOptions } = await import('./engine/audio/prefs.mjs');
    const o = audioOptions();
    if (opt.json) out(o);
    else {
      console.log('Music: ' + o.music.map((m) => m.id).join(', '));
      console.log('Voices: ' + o.voices.map((v) => v.id).join(', '));
      if (o.hint) console.log(o.hint);
    }
  } else if (['voices', 'voice-add', 'voice-rm', 'voice-rename'].includes(cmd)) {
    const S = await import('./engine/audio/voice-store.mjs');
    if (cmd === 'voices') {
      const { audioOptions } = await import('./engine/audio/prefs.mjs');
      const mine = S.listClones().map(S.cloneView);
      const preset = audioOptions().voices.filter((v) => v.engine && !v.mine);
      if (opt.json) out({ mine, preset: preset.map((v) => ({ id: v.id, name: v.name, engine: v.engine, lang: v.lang })) });
      else {
        console.log(`My voices (${mine.length}) — stored in ${S.VOICES_DIR}`);
        for (const c of mine) console.log(`  ${c.id}  ${c.status.padEnd(10)} ${c.name}${c.refText ? `  · sample: "${c.refText.slice(0, 60)}"` : ''}${c.error ? '  · error: ' + c.error : ''}`);
        if (!mine.length) console.log('  (none yet) — node cli.mjs voice-add <file> --name "Name" --consent');
        console.log('Built-in voices: ' + preset.map((v) => v.id).join(', '));
      }
    } else if (cmd === 'voice-add') {
      if (!pos[0] || typeof opt.name !== 'string') { usage(); process.exit(2); }
      if (!opt.consent) { console.error('Error: add --consent to confirm this is your voice, or that you have the person\'s permission'); process.exit(2); }
      const C = await import('./engine/audio/voice-clone.mjs');
      if (!C.cloneSupport().vieneu) { console.error('Error: VieNeu-TTS is not installed (pip install vieneu)'); process.exit(1); }
      const log = opt.json ? () => {} : console.log;
      const meta = await C.prepareClone({ src: pos[0], filename: pos[0], name: opt.name, consent: true, refText: typeof opt.text === 'string' ? opt.text : undefined });
      log(`voice ${meta.id}: sample ${meta.ref.durS}s from second ${meta.ref.startS} (file ${meta.source.durS}s). Transcribing + encoding + speaking a test line…`);
      const done = await C.finishClone(meta.id, { log });
      const v = S.cloneView(done);
      if (opt.json) out({ ...v, dir: S.cloneDir(meta.id) });
      else console.log(done?.status === 'ready' ? `Done: ${v.id} "${v.name}"\nListen: ${path.join(S.cloneDir(v.id), 'sample.wav')}\nUse: node cli.mjs make --template <id> --content … --voice ${v.id}` : 'Error: ' + (done?.error || 'unknown'));
      process.exit(done?.status === 'ready' ? 0 : 1);
    } else if (cmd === 'voice-rename') {
      if (!pos[0] || !pos[1]) { usage(); process.exit(2); }
      const m = S.renameClone(pos[0], pos.slice(1).join(' '));
      console.log(`renamed ${m.id} → ${m.name}`);
    } else {
      if (!pos[0]) { usage(); process.exit(2); }
      S.deleteClone(pos[0]);
      console.log('deleted voice ' + pos[0]);
    }
    process.exit(0);
  } else if (cmd === 'run') {
    // Run one job end to end (generate the scene per mode + render). MCP uses this in a separate process.
    if (!pos[0]) { usage(); process.exit(2); }
    const done = await runJob(pos[0], { force: true });
    if (opt.json) out(done); else console.log(`job: ${done.id}  status: ${done.status}${done.error ? '  error: ' + done.error : ''}`);
    process.exit(done.status === 'error' ? 1 : 0);
  } else if (cmd === 'run-due') {
    const res = await runDue({ log: (l) => console.log(l) });
    if (opt.json) out(res); else if (!res.length) console.log('No scheduled job is due.'); else for (const r of res) console.log(`${r.id}  ${r.status}${r.error ? '  ' + r.error : ''}`);
    process.exit(res.some((r) => r.status === 'error') ? 1 : 0);
  } else if (cmd === 'list') {
    const jobs = listJobs();
    if (opt.json) out(jobs);
    else for (const j of jobs) console.log(`${j.id}  ${j.status.padEnd(13)} ${j.templateId}  ${j.content.slice(0, 50).replace(/\s+/g, ' ')}`);
  } else if (cmd === 'show') {
    const j = readJob(pos[0] || '');
    if (!j) { console.error('No such job'); process.exit(1); }
    out({ ...j, paths: jobPaths(j.id), log: readLog(j.id, 40) });
  } else if (cmd === 'pack') {
    await packCmd();
  } else if (['learn', 'drafts', 'draft-show', 'draft-save', 'draft-rm'].includes(cmd)) {
    await learnCmd();
  } else if (cmd === 'edit-styles') {
    const { editStyles } = await import('./edit/jobs.mjs');
    const list = editStyles();
    if (opt.json) out(list);
    else for (const s of list) console.log(`${String(s.order).padStart(2)} ${s.id.padEnd(20)} ${(s.source === 'builtin' ? 'built-in' : s.source === 'local' ? 'mine' : 'community').padEnd(9)} ${s.thumb ? '▣' : '·'} ${s.target ? `${s.target} s` : '   -'}  ${s.name} · ${s.summary}`);
  } else if (cmd === 'templates') {
    const { listTemplates } = await import('./packs/registry.mjs');
    const list = listTemplates().map((t) => ({ id: t.ref, name: t.name, category: t.category, genre: t.genre, technique: t.technique, difficulty: t.difficulty, guidance: t.hasGuidance, source: t.source, ...(t.packId ? { packId: t.packId } : {}), restricted: t.restricted }));
    const label = { builtin: 'Built-in', local: 'Mine', pack: 'Community' };
    if (opt.json) out(list);
    else for (const t of list) console.log(`${t.id} ${t.guidance ? '✓' : ' '} ${(label[t.source] || t.source).padEnd(9)} [${t.category}] ${t.name}`);
  } else usage();
} catch (e) {
  console.error('Error: ' + e.message);
  process.exit(1);
}

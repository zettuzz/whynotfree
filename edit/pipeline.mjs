// WhynotFree Edit — pipeline that rebuilds your own footage following an edit-style card.
//   1 ingest (probe, hash, CFR 30 proxy)   2 analyse (whisper large-v3, silences, faces)
//   3 LLM proposes → code builds the EDL → validate   4 16-frame grid preview
//   5 one background render (cut + 9:16 reframe + zoom; source audio joined 20 ms) + text-overshoot check (re-listen)
//   6 subtitles: HyperFrames transparent layer (main) or direct PIL drawing (--draft)
//   7 audio: original voice + auto-ducked music + sfx → −14 LUFS   8 mux → out.mp4   9 check (qc-check + dimensions + frame grid)
// Revise in words (reviseEdit): the LLM edits the proposal/cuts by output second/style knobs → rebuild the EDL → steps 4–9. NO re-analysis.
// Output: edits/<id>/ (edl.json, preview.jpg, out.mp4, preview-final.jpg, qc.json, result.json, state.json, log.txt,
//          every revision n writes a NEW out-r<n>.mp4 (Windows locks the file being played, so no overwrite), the previous one stays,
//          versions/edl-<n>.json = the EDL before revision n; state.json.out = the newest file name)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { run, runHF } from '../engine/lib.mjs';
import { SFX_NAMES } from '../engine/audio/sfx.mjs';
import { measureLoudness } from '../engine/audio/mix.mjs';
import { ROOT, runLumedit } from './env.mjs';
import { ingest, makeProxy } from './ingest.mjs';
import {
  loadStyle, wordList, propose, compileEdl, parseNames, proposeRevision, applyOverrides, applyExtraCuts, outputCutToSource,
  callOpencode, parseProposal, repairCuts, maxSecRequest,
} from './planner.mjs';
import { selectSegments, planGraphics, layoutGraphics, fillUnits, figureList, checkFigures, dropLowFigures } from './graphics.mjs';
import { fmtVi } from './numbers.mjs';
import { validateEdl, toOutputNearest, outputDuration, timelineOf, inKeep, OUT, SAFE, captionFloor, withFrame, frameOf } from './edl.mjs';
import { writeCaptionScene, writeGraphicScene, renderCaptionLayer, captionTop, LAYER, LAYERS, layerInput } from './captions-hf.mjs';
import { buildEditMix } from './audio.mjs';
import { pickEncoder, videoArgs } from './encoder.mjs';
import { applyPatch, applyManual } from './manual.mjs';
import { scriptFixes } from './reel.mjs';
import { applyTreat, alignRange } from './long-treat.mjs';
import { planBroll, fitBroll, prepBroll, brollOverlay, BROLL_MODES } from './broll.mjs';

export const EDITS = path.join(ROOT, 'edits');
const wordKey = (w) => w.toLowerCase().normalize('NFC').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
/** The steps (the UI draws the progress bar from them). Revising starts at "LLM builds EDL". */
export const STEPS = ['ingest', 'analyse', 'LLM builds EDL', 'preview', 'background render', 'subtitles', 'audio', 'mux', 'check'];

export function newEditId() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString('hex')}`;
}
export const editDir = (id) => path.join(EDITS, id);
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

/** Shared scaffolding for one run: log, per-step timing, progress reporting. */
function runner(dir, opts) {
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, 'log.txt');
  const log = (s) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${s}`; fs.appendFileSync(logFile, line + '\n'); (opts.log || console.log)(line); };
  const timings = {}; const checks = {}; const warnings = [];
  const progress = (step, pct = 0, note = '') => { try { opts.progress?.({ step, index: STEPS.indexOf(step), total: STEPS.length, pct, note }); } catch { /* ignore */ } };
  const step = async (name, fn) => {
    const t = Date.now(); log(`— ${name}`); progress(name, 0);
    const r = await fn((pct, note) => progress(name, pct, note));
    const took = +((Date.now() - t) / 1000).toFixed(1);
    timings[name] = +((timings[name] || 0) + took).toFixed(1); log(`  done ${name}: ${took} s`); progress(name, 100); // re-run steps (text repair) accumulate
    return r;
  };
  return { log, timings, checks, warnings, step };
}

/**
 * Fresh build. opts: {style, music?, noMusic? (ignore the style's default music), content?, names?, draft?, llm?: 'on'|'off', target?: seconds, id?, log?, progress?}
 * target: long source clip → the LLM picks the best stretches (hook … ending) into a short ≈ target seconds, then cuts filler.
 * Returns {ok, id, dir, out, edl, timings, checks, warnings, error?}
 */
export function editVideo(video, opts = {}) {
  // output frame ratio (9:16 by default): every inner step reads OUT/SAFE from it (edl.mjs withFrame)
  return withFrame(opts.ratio || '9:16', () => editVideoIn(video, opts));
}
async function editVideoIn(video, opts) {
  const id = opts.id || newEditId();
  const dir = editDir(id);
  const R = runner(dir, opts);
  const { log, timings, checks, warnings, step } = R;
  const result = { ok: false, id, dir, video: path.resolve(video), style: opts.style, draft: !!opts.draft, timings, checks, warnings };
  try {
    if (!fs.existsSync(video)) throw new Error(`video not found: ${video}`);
    if (opts.music && !fs.existsSync(opts.music)) throw new Error(`music file not found: ${opts.music}`);
    const style = { ...loadStyle(opts.style || 'sach-gon'), sfxNames: SFX_NAMES };
    const names = parseNames(opts.names);
    log(`edit ${id}: ${path.basename(video)} · frame ${OUT.ratio} (${OUT.width}×${OUT.height}) · style ${style.id}${opts.draft ? ' · draft (PIL subtitles)' : ''}${opts.music ? ' · music ' + path.basename(opts.music) : ''}${names.length ? ' · proper names: ' + names.join(', ') : ''}`);

    // reel cut from a long clip (edit/long.mjs): keepRange = the chosen stretch on the short source file (1 s padding each end),
    // treat = treatment decided by the machine/overridden by the user, lang = transcript language. Omitted = as before.
    const keepRange = opts.keepRange && Number.isFinite(opts.keepRange.start) && Number.isFinite(opts.keepRange.end) ? { start: +opts.keepRange.start, end: +opts.keepRange.end, ...(Array.isArray(opts.keepRange.head) ? { head: opts.keepRange.head } : {}), ...(Array.isArray(opts.keepRange.tail) ? { tail: opts.keepRange.tail } : {}) } : null;
    const treat = opts.treat && typeof opts.treat === 'object' ? opts.treat : null;
    const pyLang = ['vi', 'en'].includes(opts.lang) ? { FX_LANG: opts.lang } : {};
    if (keepRange || treat) log(`  reel from a long clip: range ${keepRange ? `${keepRange.start.toFixed(2)}–${keepRange.end.toFixed(2)} s` : 'whole file'}${treat ? ` · frame ${treat.reframe}, subtitles ${treat.captions}, graphics ${treat.graphics}, zoom ${treat.zoom}, cut ${treat.cut}` : ''}${opts.lang ? ` · ${opts.lang}` : ''}`);
    const ing = await step('ingest', () => ingest(path.resolve(video), path.join(dir, 'proxy.mov'), { log }));
    fs.writeFileSync(path.join(dir, 'ingest.json'), JSON.stringify(ing, null, 1));
    (checks.encoders ||= {}).proxy = ing.encoder === 'gpu' ? 'h264_nvenc' : 'libx264';

    const analysisFile = path.join(dir, 'analysis.json');
    const an = await step('analyse', async (pg) => {
      const r = await runLumedit(['analyze', ing.proxy.file, '--out', analysisFile], {
        env: pyLang,
        onProgress: (p) => { log(`  ${p.step}${p.note ? ': ' + p.note : ''}`); pg({ words: 10, quiet: 70, face: 80 }[p.step] ?? 50, p.step); },
      });
      if (!r.ok) throw new Error('analysis failed: ' + r.error);
      checks.whisperDevice = r.result.device || null;
      return { ...r.result, data: JSON.parse(fs.readFileSync(analysisFile, 'utf8')) };
    });
    log(`  ${an.words} confident words + ${an.unsure} unsure words · whisper ${an.seconds.words} s (${an.device || '?'}) · faces ${an.seconds.face} s (face visible in ${Math.round(an.data.face.found_share * 100)}% of frames)`);
    if (!an.words && !opts.keepAll) throw new Error('no speech heard in the video');

    const words = wordList(an.data);
    style.hesitations = new Set(an.data.hesitations || []);
    // length: the user's --target, otherwise the style card's (style.target; skipped when the source is already short)
    // reel from a long clip: the stretch is already chosen → no second selection by the style length
    const target = keepRange ? null : Number(opts.target) > 0 ? Math.round(Number(opts.target)) : Number(style.target) > 0 ? Math.round(style.target) : null;
    if (!(Number(opts.target) > 0) && target) log(`  length from the style: ${target} s${style.maxSec ? ` (cap ${style.maxSec} s)` : ''}`);
    const llmOn = (opts.llm || 'on') !== 'off' && !opts.keepAll;
    // reel from a long clip: find the first/last word of the stretch in the transcript by CONTENT (alignRange, the two transcripts use different timestamps);
    // words outside [start, end] → pre-dropped (propose/compileEdl treat "exclude" like the unused parts of --target)
    let selection = null;
    if (keepRange) {
      const al = alignRange(words, keepRange);
      selection = { exclude: new Set(words.filter((w, k) => !al || k < al.from || k > al.to).map((w) => w.i)), segments: null, warnings: [] };
      log(`  kept ${words.length - selection.exclude.size}/${words.length} words inside the chosen range${al ? ` ("${words[al.from].w}" … "${words[al.to].w}")` : ''}`);
    }
    // source already edited (keep as is, subtitles off): no LLM needed
    const keepAsIs = treat?.cut === 'keep' && treat?.captions === 'off';
    // imported from a reel (keep as is): no LLM, no cutting; whisper words fixed against the reel's TTS narration
    const plan = opts.keepAll || keepAsIs ? { proposal: { drop: [], highlights: [], zooms: [], sfx: [], fixes: opts.keepAll ? scriptFixes(words, opts.script) : [], notes: opts.keepAll ? 'Imported from a reel: keep as is, no auto-cut, no auto subtitles' : 'Cut from a long clip that already had subtitles: only cut on in/out, keep the picture' }, warnings: [], rounds: 0, graphics: [] } : await step('LLM builds EDL', async (pg) => {
      if (target && !llmOn) warnings.push('--target needs the LLM: skipped (LLM off)');
      else if (target && ing.source.duration < target * 1.15) log(`  source ${ing.source.duration.toFixed(0)} s is already close to ${target} s: no selection`);
      else if (target) {
        pg(5, 'picking the best parts');
        selection = await selectSegments({ words, target, style, content: opts.content, names, duration: ing.source.duration, callOpencode, parse: parseProposal, log });
        warnings.push(...selection.warnings);
        log(`  picked ${selection.segments.length} segments ≈ ${selection.seconds.toFixed(1)} s of speech: ${selection.segments.map((x) => `${x.role} ${words[x.from].s.toFixed(1)}–${words[x.to].e.toFixed(1)} s`).join(', ')}`);
      }
      pg(35, 'cutting filler');
      const p = await propose({ words, style, content: opts.content, names, duration: ing.source.duration, llm: opts.llm || 'on', log, exclude: selection?.exclude });
      if (style.graphics && llmOn && treat?.graphics !== 'off') {
        pg(70, 'planning graphics');
        const dropped = new Set(selection?.exclude || []);
        for (const d of p.proposal.drop) for (let i = d.from; i <= d.to; i++) dropped.add(i);
        if (style.cutFillers) for (const w of words) if (style.hesitations.has(wordKey(w.w))) dropped.add(w.i);
        const gp = await planGraphics({ words, dropped, style, content: opts.content, names, callOpencode, parse: parseProposal, log });
        p.warnings.push(...gp.warnings);
        log(`  graphics (round ${gp.rounds}): ${gp.graphics.map((g) => `${g.type}@${words[g.at].s.toFixed(1)}s`).join(', ') || 'none'}`);
        pg(85, 'units + re-listening to numbers');
        const fc = await checkGraphicNumbers({ graphics: gp.graphics, words, proxy: ing.proxy.file, dir, log, warnings: p.warnings, env: pyLang });
        p.graphics = fc.graphics; p.figures = fc.figures; p.units = fc.units;
      }
      return p;
    });
    fs.writeFileSync(path.join(dir, 'proposal.json'), JSON.stringify({ ...plan, words: words.map((w) => `${w.i}:${w.w}${w.unsure ? '?' : ''}`) }, null, 1));
    warnings.push(...plan.warnings);
    log(`  proposal (round ${plan.rounds}): drop ${plan.proposal.drop.length} spans, ${plan.proposal.zooms.length} zooms, ${plan.proposal.highlights.length} highlighted words, ${plan.proposal.fixes.length} word fixes${plan.proposal.notes ? ' · ' + plan.proposal.notes : ''}`);

    // the style has default music (e.g. thong-tin-do-hoa: light lofi) and the user picked none → synthesise it, looped to length
    let music = opts.music ? path.resolve(opts.music) : null;
    if (!music && !opts.noMusic && style.music?.default) {
      const { writeMusic, MUSIC_STYLES } = await import('../engine/audio/music.mjs');
      if (MUSIC_STYLES.includes(style.music.default)) { music = writeMusic(style.music.default, path.join(dir, `music-${style.music.default}.wav`), 60, 1); log(`  default background music of the style: ${style.music.default}`); }
    }
    const state = {
      version: 1, style: style.id, ratio: OUT.ratio, music, content: opts.content || '', names,
      draft: !!opts.draft, llm: opts.llm || 'on', proposal: plan.proposal, overrides: {}, extraCuts: [], revisions: [],
      target, segments: selection?.segments || null, exclude: selection ? [...selection.exclude] : [], graphics: plan.graphics || [],
      figures: plan.figures || [], units: plan.units || [], cutRepairs: [],
      ...(opts.keepAll ? { keepAll: true, reel: opts.reel || null, musicGainDb: Number.isFinite(opts.musicGainDb) ? opts.musicGainDb : null } : {}),
      // saved so every EDL rebuild (revise, manual tweak) keeps the reel-from-long-clip treatment
      ...(keepRange ? { keepRange } : {}), ...(treat ? { treat } : {}), ...(pyLang.FX_LANG ? { lang: pyLang.FX_LANG } : {}),
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 1));
    let edl = await buildEdl({ id, dir, ing, analysis: an.data, words, style, state, checks, warnings, log });
    // the style has a length cap (maxSec, e.g. meo-15s 20 s): if exceeded, the LLM does one "drop another X seconds" round; still over → warning only
    const over = maxSecRequest(style, outputDuration(timelineOf(edl)));
    if (over && llmOn) {
      log('  ' + over);
      const p2 = await step('LLM builds EDL', () => propose({ words, style, content: opts.content, names, duration: ing.source.duration, llm: 'on', log, exclude: selection?.exclude,
        extra: `${over}\nPrevious proposal: ${JSON.stringify(state.proposal)}` }));
      warnings.push(...p2.warnings);
      state.proposal = p2.proposal; state.maxSecRetry = { before: +outputDuration(timelineOf(edl)).toFixed(2) };
      edl = await buildEdl({ id, dir, ing, analysis: an.data, words, style, state, checks, warnings, log });
      state.maxSecRetry.after = +outputDuration(timelineOf(edl)).toFixed(2);
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 1));
      checks.maxSec = { max: style.maxSec, ...state.maxSecRetry };
    }
    // b-roll (Off / My clips only / Mine + free clips): pick spots from the speech, place them by the rules, save into state
    const brollMode = BROLL_MODES.includes(opts.broll) ? opts.broll : 'off';
    if (brollMode !== 'off') {
      const bp = await planBrollFor(edl, { mode: brollMode, dir, llmOn, log });
      state.broll = bp.items; state.brollMode = brollMode;
      warnings.push(...bp.warnings);
      const fit = fitBroll(edl, state.broll); edl.broll = fit.list;
      for (const w of fit.warnings) { log('  ' + w); warnings.push(w); }
      const v = validateEdl(edl, { sfxNames: SFX_NAMES });
      if (!v.ok) throw new Error('EDL (b-roll) is invalid: ' + v.errors.map((e) => `${e.code} ${e.path}: ${e.msg}`).join('; '));
      checks.broll = { mode: brollMode, engine: bp.engine, count: edl.broll.length, items: edl.broll.map((b) => ({ source: b.source, word: b.word })) };
      fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 1));
    }
    const still = maxSecRequest(style, outputDuration(timelineOf(edl)));
    if (still) warnings.push(`output ${outputDuration(timelineOf(edl)).toFixed(1)} s still exceeds the ${style.maxSec} s cap of style ${style.id} (not auto-cut, needs a human look)`);
    const repair = cutRepairer({ id, dir, ing, analysis: an.data, words, style, state, checks, warnings, log });
    const r = await renderEdl({ dir, edl, draft: state.draft, R, outName: 'out.mp4', repair });
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ ...state, out: 'out.mp4' }, null, 1));
    Object.assign(result, r, { ok: true });
  } catch (e) {
    result.error = e.message;
    log('ERROR: ' + e.message);
  }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result, null, 2));
  return result;
}

/**
 * Imported reel (keep as is): the whole source is kept, no auto zoom/sfx/hook/quote, subtitles OFF (the text is already in the picture;
 * the user turns them on in Studio), the frame is not cropped (the edit takes the reel's exact ratio), the reel's music keeps its original level.
 */
function keepWhole(edl, ing, state) {
  const d = ing.source.duration;
  const e = { ...edl, keep: [{ start: 0, end: +d.toFixed(3) }], removed: [], zooms: [], sfx: [], hook: null, hookText: null, quote: null, graphics: [], reframe: { mode: 'center' } };
  e.captions = { ...edl.captions, off: true };
  if (e.music && Number.isFinite(state.musicGainDb)) e.music = { ...e.music, gainDb: state.musicGainDb };
  return e;
}

/**
 * Numbers on graphics (planned from word indices): fill in the unit the speaker used (right after the number or in the surrounding sentence), re-listen
 * to each number spot (lumedit hear); an unsure number never goes on a graphic. Returns {graphics, figures, units}.
 */
async function checkGraphicNumbers({ graphics, words, proxy, dir, log, warnings, env = {} }) {
  const units = fillUnits(graphics, words);
  for (const u of units) log(`  unit ${u.inferred ? 'inferred from the surrounding sentence' : 'from the speech'}: ${u.type} "${u.text}" → ${u.unit} (speech: "${u.from}" at ${u.at.toFixed(1)} s)`);
  const figs = figureList(graphics, words);
  const spans = [...new Set(figs.filter((f) => f.span).map((f) => `${f.span[0].toFixed(2)}-${f.span[1].toFixed(2)}`))];
  let heard = {};
  if (spans.length) {
    const hf = path.join(dir, 'figures.heard.json');
    const r = await runLumedit(['hear', proxy, '--spans', spans.join(','), '--out', hf], { env });
    if (r.ok) heard = readJson(hf, {});
    else warnings.push('number re-listen failed, only whisper probability is considered: ' + r.error);
  }
  const low = checkFigures(figs, words, heard);
  const dl = dropLowFigures(graphics, low);
  const figures = low.map((f) => ({
    value: f.value, unit: f.unit, type: f.type, where: f.where, at: f.from != null ? +words[f.from].s.toFixed(2) : null,
    said: f.said, heard: f.heard, why: f.why, text: `${fmtVi(f.value)}${f.unit ? (/^[%°]/.test(f.unit) ? '' : ' ') + f.unit : ''}`,
  }));
  for (const f of figures) log(`  unsure number, not drawn on graphics: ${f.text} (${f.type}${f.at != null ? ` at ${f.at.toFixed(1)} s` : ''}, speech "${f.said}"): ${f.why}`);
  for (const d of dl.dropped) log(`    → ${d}`);
  log(`  number check: ${figs.length} numbers on graphics, ${spans.length} re-listen spots, ${figures.length} unsure numbers`);
  return { graphics: dl.plan, figures, units };
}

/** EDL notes: the LLM's notes + what the user needs to know (unsure numbers, inferred units, text repairs). */
function edlNotes(base, state) {
  const parts = [base || ''];
  if (state.figures?.length) parts.push(`The machine is unsure of these numbers, not drawn on graphics (needs a human look): ${state.figures.map((f) => `${f.text}${f.at != null ? ` at ${f.at.toFixed(1)} s source` : ''} — ${f.why}`).join('; ')}.`);
  if (state.units?.length) parts.push(`Units filled in: ${state.units.map((u) => `"${u.text}" → ${u.unit}${u.inferred ? ` (inferred from "${u.from}")` : ''}`).join('; ')}.`);
  if (state.cutRepairs?.length) parts.push(`Text repairs after re-listening to the cut: ${state.cutRepairs.map((r) => r.why).join('; ')}.`);
  return parts.filter(Boolean).join(' ');
}

/** After the background render: lost/overhanging words at seams → keep them/nudge the cut (repairCuts), rebuild the EDL. Once; returns the new EDL or null. */
function cutRepairer(ctx, rounds = 2) {
  let used = 0;
  return async (overcut) => {
    if (used >= rounds) return null;
    used++;
    const cur = readJson(path.join(ctx.dir, 'edl.json'));
    const fixes = repairCuts(cur, overcut, ctx.analysis);
    if (!fixes.length) return null;
    ctx.state.cutRepairs = [...(ctx.state.cutRepairs || []), ...fixes];
    for (const f of fixes) ctx.log(`  text repair: ${f.why}`);
    return buildEdl(ctx);
  };
}

/**
 * Place graphics away from faces on the EDL frame: drop graphics that fall into dropped spans, measure output face boxes (lumedit faces, after reframe +
 * zoom → faces-out.json, Studio reads it too), then layoutGraphics. Warnings go into gw. Returns faces.
 */
async function placeGraphics(edl, dir, st, gw) {
  const tlk = timelineOf(edl);
  const lost = edl.graphics.filter((g) => !inKeep(tlk, g.data.at));
  for (const g of lost) gw.push(`graphic ${g.type} at ${g.data.at} s falls into a dropped span, not shown`);
  edl.graphics = edl.graphics.filter((g) => inKeep(tlk, g.data.at));
  const tmp = path.join(dir, 'edl.faces.json');
  // old positions (other frame) no longer apply: drop the old squeeze before measuring (lumedit faces measures on the unsqueezed frame)
  fs.writeFileSync(tmp, JSON.stringify({ ...edl, graphics: edl.graphics.map((g) => ({ ...g, squeeze: null })) }));
  const facesFile = path.join(dir, 'faces-out.json');
  const fr = await runLumedit(['faces', tmp, '--out', facesFile, '--step', '0.25']);
  fs.rmSync(tmp, { force: true });
  if (!fr.ok) throw new Error('face-box measurement for graphics failed: ' + fr.error);
  const faces = JSON.parse(fs.readFileSync(facesFile, 'utf8'));
  for (const g of edl.graphics) { g.box = null; g.face = null; g.squeeze = null; }
  gw.push(...layoutGraphics(edl.graphics, tlk, faces, captionTop(edl.captions.style), { stepTracker: !!st?.graphics?.stepTracker }));
  return faces;
}

/** state (proposal + style knobs + extra cuts + graphics) → validated EDL (graphics placed away from faces). */
async function buildEdl({ id, dir, ing, analysis, words, style, state, checks, warnings, log }) {
  const st = applyOverrides(style, state.overrides);
  const byI = new Map(words.map((w) => [w.i, w.w]));
  checks.fixes = state.proposal.fixes.map((f) => ({ word: f.word, heard: byI.get(f.word), text: f.text }));
  if (checks.fixes.length) log(`  words fixed by the LLM (needs a human look): ${checks.fixes.map((f) => `${f.heard} → ${f.text || '(hidden)'}`).join(', ')}`);
  checks.figures = state.figures || [];
  checks.units = state.units || [];
  if (state.cutRepairs?.length) checks.cutRepairs = state.cutRepairs;
  let edl = compileEdl({ id, ingestRes: ing, analysis, words, proposal: state.proposal, style: st, music: state.music, draft: state.draft,
    exclude: state.exclude || [], graphics: state.graphics || [], restore: state.cutRepairs || [] });
  const gw = edl._warnings || []; delete edl._warnings;
  if (state.keepAll) edl = keepWhole(edl, ing, state);
  if (state.treat) edl = applyTreat(edl, state.treat, ing, state.keepRange);
  const kept = gw.filter((w) => w.startsWith('not dropped '));
  edl.notes = edlNotes(edl.notes, state) + (kept.length ? ` Kept by the code (spoken without a pause, cutting would land mid-word): ${kept.map((w) => w.slice('not dropped '.length)).join('; ')}.` : '');
  edl = applyExtraCuts(edl, state.extraCuts);
  if (state.broll?.length) { const fb = fitBroll(edl, state.broll); edl.broll = fb.list; gw.push(...fb.warnings); }
  gw.push(...applyManual(edl, state.manual)); // manual tweaks already made (music, voice, look, deleted zooms/graphics…) survive the rebuild
  if (edl.graphics.length) {
    // graphics: measure output face boxes (after reframe + zoom), place them away from faces, above the subtitles
    const tlk = timelineOf(edl);
    const faces = await placeGraphics(edl, dir, st, gw);
    checks.graphics = {
      count: edl.graphics.length, faceFound: faces.found_share,
      items: edl.graphics.map((g) => ({ type: g.type, at: +toOutputNearest(tlk, g.start).toFixed(2), until: +toOutputNearest(tlk, g.end).toFixed(2), estimate: g.estimate, box: g.box, faceAvoided: !!g.face, pinned: !!g.data.pin })),
      dropped: gw,
    };
    log(`  graphics: ${edl.graphics.map((g) => `${g.type} ${toOutputNearest(tlk, g.start).toFixed(1)}–${toOutputNearest(tlk, g.end).toFixed(1)} s @y${g.box.y}×${g.box.scale}`).join(', ')}`);
  }
  for (const w of gw) { log('  ' + w); warnings?.push(w); }
  const v = validateEdl(edl, { sfxNames: SFX_NAMES });
  if (!v.ok) throw new Error('EDL is invalid: ' + v.errors.map((e) => `${e.code} ${e.path}: ${e.msg}`).join('; '));
  const outDur = outputDuration(timelineOf(edl));
  if (state.segments) checks.selection = { target: state.target, segments: state.segments.map((x) => ({ role: x.role, from: x.from, to: x.to, why: x.why })) };
  checks.edl = { keep: edl.keep.length, removed: edl.removed.length, removedSeconds: +(ing.source.duration - outDur).toFixed(2), outSeconds: +outDur.toFixed(2), zooms: edl.zooms.length, sfx: edl.sfx.length, captionWords: edl.captions.words.length };
  if (edl.hook) checks.hook = { start: edl.hook.start, end: edl.hook.end, seconds: +(edl.hook.end - edl.hook.start).toFixed(2), repeat: edl.hook.repeat, text: edl.captions.words.filter((w) => w.start >= edl.hook.start - 0.05 && w.end <= edl.hook.end + 0.05).map((w) => w.w).join(' ') };
  if (edl.quote) checks.quote = { start: edl.quote.start, end: edl.quote.end, text: edl.captions.words.filter((w) => (w.start + w.end) / 2 >= edl.quote.start && (w.start + w.end) / 2 <= edl.quote.end).map((w) => w.w).join(' ') };
  if (edl.hookText) checks.hookText = edl.hookText.text;
  log(`  EDL: ${ing.source.duration.toFixed(2)} s → ${outDur.toFixed(2)} s, ${edl.keep.length} kept spans, ${edl.zooms.length} zooms, ${edl.sfx.length} sfx${edl.hook ? `, hook ${edl.hook.start.toFixed(2)}–${edl.hook.end.toFixed(2)} s of source moved to the front ("${checks.hook.text}")` : ''}${edl.quote ? `, quote "${checks.quote.text}"` : ''}${edl.hookText ? `, hook text "${edl.hookText.text}"` : ''}`);
  for (const r of edl.removed) log(`    drop ${r.start.toFixed(2)}–${r.end.toFixed(2)} s (${r.reason})${r.words ? ': ' + r.words : ''}`);
  return edl;
}

/**
 * Steps 4–9 from one EDL. Writes edl.json, <outName>… Returns {out, edl, ...}.
 * repair(overcut): after the background render, a re-listen finds lost/overhanging words at seams → returns the fixed EDL (one more background render) or null.
 */
async function renderEdl({ dir, edl, draft, R, outName = 'out.mp4', repair = null }) {
  const { log, checks, warnings, step } = R;
  const edlFile = path.join(dir, 'edl.json');
  fs.writeFileSync(edlFile, JSON.stringify(edl, null, 1));
  const preview = () => step('preview', async () => {
    const r = await runLumedit(['stills', edlFile, '--out', path.join(dir, 'preview.jpg'), '--count', '16', '--draft-captions']);
    if (!r.ok) throw new Error('preview failed: ' + r.error);
  });
  await preview();

  const base = path.join(dir, 'base.mp4');
  let rb = await renderBase({ edlFile, base, draft, R });
  const bad = (oc) => (oc?.lost?.length || 0) + (oc?.chopped?.length || 0);
  // a re-listen finds overshoot → repair the cuts, rebuild the background (max 2 times; ~1.5 min each for a 45 s clip)
  while (repair && bad(rb.overcut)) {
    const next = await repair(rb.overcut);
    if (!next) break;
    edl = next;
    fs.writeFileSync(edlFile, JSON.stringify(edl, null, 1));
    (checks.overcutBefore ||= []).push(rb.overcut);
    log('  rebuilding the background after text repairs');
    await preview();
    rb = await renderBase({ edlFile, base, draft, R });
  }
  if (bad(rb.overcut)) {
    const left = [...(rb.overcut.lost || []), ...(rb.overcut.chopped || [])].map((x) => `"${x.word}" at ${x.at} s`).join(', ');
    warnings.push(`text still overflowing (needs a human look): ${left}`);
    edl.notes = `${edl.notes ? edl.notes + ' ' : ''}Re-listening to the cut still finds text overshoot (needs a human look): ${left}.`;
    fs.writeFileSync(edlFile, JSON.stringify(edl, null, 1));
  }
  return finishRender({ dir, edl, edlFile, base, rb, draft, R, outName });
}

/**
 * One background render + re-listen to the cut (lumedit render). check=false: no re-listen (a manual tweak that does not change the cut).
 * Encoding: NVENC when available (edit/encoder.mjs, FX_VCODEC_ARGS), retry with libx264 on failure.
 */
async function renderBase({ edlFile, base, draft, R, check = true }) {
  const { log, timings, checks, step } = R;
  const enc = await pickEncoder();
  const dir = path.dirname(base);
  const edl = readJson(edlFile);
  // clean 540×960 cut for Studio (before zoom/squeeze/glass): only written when the cut/frame changed (same read pass, nearly free)
  const cSig = cleanSig(edl);
  const wantClean = !(sigOk(dir, 'clean', cSig) && fs.existsSync(path.join(dir, CLEAN)));
  const cleanTmp = path.join(dir, 'preview-clean.v.mp4');
  // re-listen to the cut in the edit's own language (an English reel cut from a long clip); a normal edit has no lang → as before
  const lang = readJson(path.join(dir, 'state.json'), {})?.lang;
  const langEnv = ['vi', 'en'].includes(lang) ? { FX_LANG: lang } : {};
  const rb = await step('background render', async (pg) => {
    const go = (kind) => runLumedit(['render', edlFile, '--out', base, '--no-glass', ...(wantClean ? ['--clean-out', cleanTmp] : []),
      ...(draft ? ['--draft-captions'] : []), ...(check ? [] : ['--no-check'])], {
      env: { ...langEnv, ...(kind === 'gpu' ? { FX_VCODEC_ARGS: JSON.stringify(videoArgs('gpu', { quality: 18 })) } : {}) },
      onProgress: (p) => {
        if (p.step === 'render') { pg(Math.round(p.pct * 0.6), `${p.done}/${p.total} khung`); if (p.pct % 25 === 0) log(`  render ${p.pct}% (${p.done}/${p.total})`); }
        else { pg(65, 're-listening to the cut'); log(`  ${p.step}${p.note ? ': ' + p.note : ''}`); }
      },
    });
    let r = await go(enc.kind);
    if (!r.ok && enc.kind === 'gpu') { log(`  background render with NVENC failed (${String(r.error).split(/\r?\n/).pop()}), retrying with libx264`); r = await go('cpu'); r.kind = 'cpu'; }
    if (!r.ok) throw new Error('background render failed: ' + r.error);
    return { ...r.result, encoder: r.kind || enc.kind };
  });
  timings['background render (frames)'] = rb.seconds.render;
  if (rb.seconds.overcut_check !== undefined) timings['text overshoot check (re-listen)'] = rb.seconds.overcut_check;
  (checks.encoders ||= {}).base = rb.encoder === 'gpu' ? 'h264_nvenc' : 'libx264';
  if (check) { checks.overcut = rb.overcut; log(`  text overshoot: ${rb.overcut?.verdict}`); }
  saveSig(dir, 'base', baseSig(edl, draft));
  saveSig(dir, 'baseSeconds', rb.seconds_out);
  if (wantClean && fs.existsSync(cleanTmp)) {
    // the background's original audio into the clean cut (stream copy, no re-encode)
    const tmp = path.join(dir, 'preview-clean.part.mp4');
    const r = await run('ffmpeg', ['-hide_banner', '-y', '-i', cleanTmp, '-i', base, '-map', '0:v:0', '-map', '1:a:0?', '-c', 'copy', '-shortest', '-movflags', '+faststart', tmp]);
    fs.rmSync(cleanTmp, { force: true });
    try {
      if (r.code !== 0) throw new Error(r.out.trim().split(/\r?\n/).pop());
      fs.rmSync(path.join(dir, CLEAN), { force: true }); fs.renameSync(tmp, path.join(dir, CLEAN));
      saveSig(dir, 'clean', cSig);
    } catch (e) { log(`  clean preview cut: could not write (${e.message})`); fs.rmSync(tmp, { force: true }); }
  }
  return rb;
}

/** Preview cut without zoom/glass/squeeze (Studio draws zoom in CSS). */
export const CLEAN = 'preview-clean.mp4';

// ---- frosted glass under graphics: drawn at the mux step with ffmpeg (like lumedit Glass: blur at ¼ size σ6, corner radius 38·scale, fade in 0.15 s / out 0.22 s) ----
/** Glass region of each graphic (output seconds, px). Price tags / stickers / pinned cards have no glass. */
export function glassItems(edl) {
  const tl = timelineOf(edl); const out = [];
  for (const g of edl.graphics || []) {
    const b = g.box;
    if (!b || ['price_tag', 'sticker'].includes(g.type) || g.data?.pin) continue;
    const x0 = Math.max(0, Math.round(b.x)); const y0 = Math.max(0, Math.round(b.y));
    const x1 = Math.min(OUT.width, Math.round(b.x + b.w)); const y1 = Math.min(OUT.height, Math.round(b.y + b.h));
    if (x1 - x0 < 8 || y1 - y0 < 8) continue;
    out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, r: Math.max(4, Math.trunc(38 * (b.scale ?? 1))), t0: +toOutputNearest(tl, g.start).toFixed(3), t1: +toOutputNearest(tl, g.end).toFixed(3) });
  }
  return out;
}
async function glassMask(dir, { w, h, r }) {
  const f = path.join(dir, 'glass', `mask-${w}x${h}-${r}.png`);
  if (fs.existsSync(f)) return f;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const R = r;
  const expr = `255*clip(${R}+0.5-hypot(max(max(${R}-X\\,X-(W-1-${R}))\\,0)\\,max(max(${R}-Y\\,Y-(H-1-${R}))\\,0))\\,0\\,1)`;
  const q = await run('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}:d=1:r=1,format=gray,geq=lum='${expr}'`, '-frames:v', '1', f]);
  if (q.code !== 0) throw new Error('glass mask failed: ' + q.out.trim().split(/\r?\n/).pop());
  return f;
}

/** Output range of one graphic, per frame (its own graphics layer renders only this range). */
export function gfxWindow(edl, g) {
  const tl = timelineOf(edl); const dur = outputDuration(tl);
  const a = Math.max(0, Math.floor(toOutputNearest(tl, g.start) * OUT.fps) / OUT.fps);
  const b = Math.min(Math.ceil(dur * OUT.fps) / OUT.fps, Math.ceil(toOutputNearest(tl, g.end) * OUT.fps) / OUT.fps);
  return { from: +a.toFixed(4), dur: +Math.max(1 / OUT.fps, b - a).toFixed(4) };
}
/**
 * Range (output seconds) of the subtitle layer that must be re-rendered: cards present now but not identical before, and vice versa
 * (+0.05 s before, +0.35 s after for the in/out animation). null = render the whole layer (font change, quote, hook text, length,
 * or changed ranges covering > 55% of the duration).
 */
export function dirtyRanges(prev, sc) {
  if (!prev || prev.global !== sc.global || Math.abs(prev.duration - sc.duration) > 1e-6 || !Array.isArray(prev.cards)) return null;
  const key = (c) => `${c.s}|${c.e}|${c.k}`;
  const left = new Map(); for (const c of prev.cards) left.set(key(c), (left.get(key(c)) || 0) + 1);
  const spans = [];
  for (const c of sc.cardsMeta) { const n = left.get(key(c)) || 0; if (n) left.set(key(c), n - 1); else spans.push([c.s, c.e]); }
  for (const c of prev.cards) { const n = left.get(key(c)) || 0; if (n) { left.set(key(c), n - 1); spans.push([c.s, c.e]); } }
  if (!spans.length) return [];
  const d = sc.duration;
  const rs = spans.map(([a, b]) => [Math.max(0, Math.floor((a - 0.05) * OUT.fps) / OUT.fps), Math.min(d, Math.ceil((b + 0.35) * OUT.fps) / OUT.fps)]).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const r of rs) { const m = merged[merged.length - 1]; if (m && r[0] <= m[1] + 3) m[1] = Math.max(m[1], r[1]); else merged.push([...r]); }
  // each HyperFrames run costs ~15 s of startup: merge several ranges into one
  const out = merged.length > 2 ? [[merged[0][0], merged[merged.length - 1][1]]] : merged;
  return out.reduce((s, [a, b]) => s + b - a, 0) > 0.55 * d ? null : out;
}
async function renderLayerRange(sceneDir, layerDir, a, b, { onPct } = {}) {
  const tmp = layerDir + '.part';
  fs.rmSync(tmp, { recursive: true, force: true });
  const r = await runHF(['render', sceneDir, '-o', tmp, ...LAYERS.png.hf, '-f', String(OUT.fps), '-q', 'looks', '--quiet', '--start', a.toFixed(3), '--end', b.toFixed(3)], {
    onLine: (l) => { const m = /^@hf-progress (.*)$/.exec(l); if (m) { try { onPct?.(JSON.parse(m[1]).pct); } catch { /* ignore */ } } },
  });
  if (r.code !== 0 || !fs.existsSync(tmp)) throw new Error('HyperFrames subtitle-range re-render failed: ' + r.out.trim().split(/\r?\n/).slice(-3).join(' | '));
  const first = Math.round(a * OUT.fps); // frame k (from 1) of the range = frame first + k of the full layer
  for (const f of fs.readdirSync(tmp)) {
    const m = /^frame_(\d+)\.png$/.exec(f); if (!m) continue;
    const dst = path.join(layerDir, `frame_${String(first + Number(m[1])).padStart(6, '0')}.png`);
    if (fs.existsSync(dst)) fs.copyFileSync(path.join(tmp, f), dst);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

/** Graphics drawn into the subtitle layer (legacy) when the style has a step tracker (stepTracker: all graphics must be visible at once). */
const gfxInCaptions = (style) => !!style?.graphics?.stepTracker;

/**
 * Sound effects in output seconds./**
 * Sound effects in output seconds. A repeated hook line (repeat): its sounds play both at the clip start and at the old spot;
 * sounds unique to the hook line (hook.sfx, e.g. "boom") play only at the clip start.
 */
export function outputSfx(edl) {
  const tl = timelineOf(edl); const H = edl.hook;
  const out = edl.sfx.map((s) => ({ t: toOutputNearest(tl, s.at), name: s.name, gainDb: s.gainDb }));
  if (H?.repeat) for (const s of edl.sfx) if (s.at >= H.start && s.at <= H.end) out.push({ t: s.at - H.start, name: s.name, gainDb: s.gainDb });
  if (H?.sfx) out.push({ t: Math.max(0, H.sfx.at - H.start), name: H.sfx.name, gainDb: H.sfx.gainDb });
  return out.sort((a, b) => a.t - b.t);
}

/**
 * Steps 6–9: subtitles, audio, mux, check. reuse.layer / reuse.mix: reuse the previous text layer / audio mix
 * (a music-only tweak does not re-render text, a text-only tweak does not re-mix audio). qc=false: skip qc-check.
 */
async function finishRender({ dir, edl, edlFile, base, rb, draft, R, outName, reuse = {}, qc = true }) {
  const { log, timings, checks, warnings, step } = R;
  const layerFile = path.join(dir, LAYER.file);
  const mixFile = path.join(dir, 'audio', 'mix.wav');
  let style = null; try { style = loadStyle(edl.style); } catch { /* style was deleted: default colours */ }
  const accent = style?.graphics?.accent;
  const comb = gfxInCaptions(style);
  // reuse only when the signature matches the current EDL (a previous run that failed midway leaves a mismatching file → rebuild)
  const lSig = layerSig(edl, draft, comb); const mSig = mixSig(edl);
  const capEdl = comb ? edl : { ...edl, graphics: [] };
  const capsOn = !draft && !edl.captions.off;
  const hasLayer = () => (comb && (edl.graphics || []).length > 0) || (capsOn && (edl.captions.words.length > 0 || !!edl.hookText || !!edl.quote));
  const capFresh = reuse.layer !== false && sigOk(dir, 'layer', lSig) && (!hasLayer() || fs.existsSync(layerFile));
  // one layer per graphic: only its range, its own signature (touching one graphic re-renders no subtitles / other graphics)
  const gl = comb ? [] : (edl.graphics || []).map((g) => {
    const w = gfxWindow(edl, g); const sig = gfxSig(g, accent, w);
    return { g, ...w, sig, dir: path.join(dir, 'gfx-layers', sig.slice(0, 16)) };
  });
  const gfxFresh = (x) => { try { return fs.readdirSync(x.dir).some((f) => /\.png$/i.test(f)); } catch { return false; } };
  const todo = gl.filter((x) => !gfxFresh(x));
  let overlay = capFresh ? (hasLayer() ? layerFile : null) : null;
  if (capFresh) log('  subtitles: reusing the previous text layer (unchanged)');
  if (gl.length && !todo.length) log(`  graphics: reusing ${gl.length} graphics layers (unchanged)`);
  if (!capFresh || todo.length) await step('subtitles', async (pg) => {
    const parts = (capFresh ? 0 : 1) + todo.length; let done = 0;
    const sub = (p) => pg(Math.round(((done + p / 100) / Math.max(1, parts)) * 100), 'HyperFrames');
    if (!capFresh) {
      if (!hasLayer()) { fs.rmSync(layerFile, { force: true, recursive: true }); overlay = null; saveSig(dir, 'layer', lSig); }
      else {
        const sc = writeCaptionScene(capEdl, path.join(dir, 'captions'), { captions: capsOn, accent, style });
        checks.captions = { cards: sc.cards, graphics: (edl.graphics || []).length, overlaps: 0, box: sc.box, safeZone: `${OUT.ratio}: ${Math.round(SAFE.x0 * OUT.width)}–${Math.round(SAFE.x1 * OUT.width)} px wide, bottom ≤ ${Math.round(captionFloor() * 100)}% of the frame`, quote: sc.quote, hookText: sc.hookText, ticker: sc.ticker, layer: LAYER.name, gfxLayers: comb ? 0 : gl.length };
        const metaFile = path.join(dir, 'captions.meta.json');
        const prev = readJson(metaFile);
        const ranges = LAYER.name === 'png' && fs.existsSync(layerFile) && sigOk(dir, 'layerMeta', prev ? sha(prev) : '-') ? dirtyRanges(prev, sc) : null;
        fs.rmSync(metaFile, { force: true });
        if (ranges) {
          // only re-render ranges where cards changed (HyperFrames --start/--end), overwrite frames into the old layer
          const t = Date.now();
          for (const [a, b] of ranges) await renderLayerRange(path.join(dir, 'captions'), layerFile, a, b, { onPct: sub });
          log(`  subtitles: re-rendered ${ranges.map(([a, b]) => `${a.toFixed(2)}–${b.toFixed(2)} s`).join(', ')} (${((Date.now() - t) / 1000).toFixed(1)} s), kept the rest`);
          overlay = layerFile;
        } else {
          fs.rmSync(layerFile, { force: true, recursive: true });
          overlay = await renderCaptionLayer(path.join(dir, 'captions'), layerFile, { log, onPct: sub, format: LAYER.hf });
        }
        const meta = { global: sc.global, cards: sc.cardsMeta, duration: sc.duration };
        fs.writeFileSync(metaFile, JSON.stringify(meta));
        saveSig(dir, 'layer', lSig); saveSig(dir, 'layerMeta', sha(meta));
      }
      done++;
    }
    for (const x of todo) {
      const scene = path.join(dir, 'gfx-scene');
      fs.rmSync(scene, { recursive: true, force: true }); fs.rmSync(x.dir, { recursive: true, force: true });
      writeGraphicScene(edl, x.g, scene, { accent, from: x.from, dur: x.dur });
      const t = Date.now();
      await renderCaptionLayer(scene, x.dir, { log: () => {}, onPct: sub, format: LAYERS.png.hf });
      log(`  graphic ${x.g.id} (${x.g.type}) ${x.from.toFixed(2)}–${(x.from + x.dur).toFixed(2)} s: ${((Date.now() - t) / 1000).toFixed(1)} s`);
      done++;
    }
  });
  // clean up unused graphics layers
  try { const keepDirs = new Set(gl.map((x) => path.basename(x.dir))); for (const f of fs.readdirSync(path.join(dir, 'gfx-layers'))) if (!keepDirs.has(f)) fs.rmSync(path.join(dir, 'gfx-layers', f), { recursive: true, force: true }); } catch { /* none yet */ }
  const glass = glassItems(edl);
  // b-roll: clips cropped to the frame + exact length (cached by file + length), overlaid at the mux step under glass/graphics/subtitles
  const brolls = (edl.broll || []).length ? await prepBroll(dir, edl, { log }) : [];

  const duration = rb.seconds_out;
  let mix;
  if (reuse.mix !== false && sigOk(dir, 'mix', mSig) && fs.existsSync(mixFile)) { mix = { wav: mixFile }; log('  audio: reusing the previous mix (unchanged)'); }
  else {
    mix = await step('audio', () => buildEditMix({
      base, duration, workDir: path.join(dir, 'audio'), lufs: edl.output.lufs, log,
      sfx: edl.audio?.sfxOff ? [] : outputSfx(edl), music: edl.music, voiceGainDb: edl.audio?.voiceGainDb || 0,
    }));
    saveSig(dir, 'mix', mSig);
  }

  const out = path.join(dir, outName);
  const enc = await pickEncoder();
  // output picture = background + text layer: both unchanged from the previous cut (audio-only tweak) → copy the previous picture stream, no re-encode
  const sigs = readJson(sigFile(dir), {});
  const vSig = sha([sigs.base || null, lSig, !!overlay, gl.map((x) => [x.sig, x.from]), glass, ...(brolls.length ? [brolls.map((b) => [b.sig, b.t0, b.t1])] : [])]);
  const masks = [];
  for (const gi of glass) masks.push(await glassMask(dir, gi));
  const fx = !!overlay || gl.length > 0 || glass.length > 0 || brolls.length > 0;
  const prevVideo = sigs.video === vSig && sigs.videoFile && sigs.videoFile !== outName && fs.existsSync(path.join(dir, sigs.videoFile)) ? path.join(dir, sigs.videoFile) : null;
  await step('ghép', async () => {
    const tmp = out.replace(/\.mp4$/, '.part.mp4');
    const mux = (kind) => {
      if (kind === 'reuse') {
        return run('ffmpeg', ['-hide_banner', '-y', '-i', prevVideo, '-i', mix.wav, '-map', '0:v:0', '-c:v', 'copy', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
          '-shortest', '-movflags', '+faststart', tmp], { timeoutMs: 60 * 60e3 });
      }
      const args = ['-hide_banner', '-y', '-i', base];
      const D = (rb.seconds_out + 1).toFixed(2);
      let n = 1; const fc = []; let cur = '[0:v]';
      cur = brollOverlay(brolls, { args, fc, cur, next: () => n++ });
      // frosted glass (region at ¼ size, gblur σ6, rounded mask, fade in/out alpha) — above the background, below the graphics cards
      glass.forEach((gi, k) => {
        args.push('-loop', '1', '-framerate', String(OUT.fps), '-t', D, '-i', masks[k]);
        const m = n++; const t1o = Math.max(gi.t0, gi.t1 - 0.22);
        fc.push(`${cur}split[gk${k}][gs${k}]`,
          `[gs${k}]crop=${gi.w}:${gi.h}:${gi.x}:${gi.y},scale=${Math.max(1, Math.floor(gi.w / 4))}:${Math.max(1, Math.floor(gi.h / 4))}:flags=area,gblur=sigma=6,scale=${gi.w}:${gi.h}:flags=bilinear,format=yuva420p[gb${k}]`,
          `[${m}:v]format=gray,scale=${gi.w}:${gi.h}[gm${k}]`,
          `[gb${k}][gm${k}]alphamerge,fade=t=in:st=${gi.t0.toFixed(3)}:d=0.15:alpha=1,fade=t=out:st=${t1o.toFixed(3)}:d=0.22:alpha=1[ga${k}]`,
          `[gk${k}][ga${k}]overlay=${gi.x}:${gi.y}:format=auto:enable='between(t,${gi.t0.toFixed(3)},${gi.t1.toFixed(3)})'[gv${k}]`);
        cur = `[gv${k}]`;
      });
      gl.forEach((x, k) => {
        args.push('-itsoffset', x.from.toFixed(4), ...layerInput(LAYERS.png, x.dir));
        const i = n++; fc.push(`${cur}[${i}:v]overlay=0:0:format=auto:eof_action=pass[ov${k}]`); cur = `[ov${k}]`;
      });
      if (overlay) { args.push(...layerInput(LAYER, overlay)); const i = n++; fc.push(`${cur}[${i}:v]overlay=0:0:format=auto:eof_action=pass[oc]`); cur = '[oc]'; }
      args.push('-i', mix.wav);
      const ai = n;
      if (fx) { fc.push(`${cur}format=yuv420p[v]`); args.push('-filter_complex', fc.join(';'), '-map', '[v]', ...videoArgs(kind, { quality: 18 }), '-pix_fmt', 'yuv420p', '-r', String(OUT.fps)); }
      else args.push('-map', '0:v:0', '-c:v', 'copy');
      args.push('-map', `${ai}:a:0`, '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-shortest', '-movflags', '+faststart', tmp);
      return run('ffmpeg', args, { timeoutMs: 60 * 60e3 });
    };
    let kind = prevVideo ? 'reuse' : fx ? enc.kind : 'copy';
    if (prevVideo) log(`  mux: picture unchanged, copying the picture stream of ${path.basename(prevVideo)} (no re-encode)`);
    let r = await mux(kind);
    if (r.code !== 0 && kind === 'reuse') { kind = fx ? enc.kind : 'copy'; r = await mux(kind); }
    if (r.code !== 0 && kind === 'gpu') { log(`  mux with NVENC failed (${r.out.trim().split(/\r?\n/).pop()}), retrying with libx264`); kind = 'cpu'; r = await mux('cpu'); }
    if (r.code !== 0) throw new Error('mux failed: ' + r.out.trim().split(/\r?\n/).slice(-3).join(' | '));
    (checks.encoders ||= {}).mux = kind === 'gpu' ? 'h264_nvenc' : kind === 'cpu' ? 'libx264' : kind === 'reuse' ? 'copy the previous picture' : 'copy';
    fs.renameSync(tmp, out);
    saveSig(dir, 'video', vSig); saveSig(dir, 'videoFile', outName);
  });

  await step('check', async () => {
    const pr = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size', '-of', 'json', out]);
    const j = JSON.parse(pr.out);
    const vs = j.streams.find((s) => s.codec_type === 'video'); const as = j.streams.find((s) => s.codec_type === 'audio');
    checks.file = { width: vs.width, height: vs.height, fps: vs.r_frame_rate, video: vs.codec_name, audio: as?.codec_name || null, duration: +Number(j.format.duration).toFixed(2), bytes: Number(j.format.size) || null };
    checks.file.ok = vs.width === OUT.width && vs.height === OUT.height && vs.r_frame_rate === '30/1' && !!as;
    const loud = await measureLoudness(out);
    checks.loudness = { lufs: +loud.lufs.toFixed(1), truePeak: +loud.truePeak.toFixed(1), ok: Math.abs(loud.lufs - OUT.lufs) <= 1 && loud.truePeak <= -1 };
    const n = 16; const d = checks.file.duration;
    const sel = Array.from({ length: n }, (_, k) => `eq(n\\,${Math.floor(((k + 0.5) / n) * d * OUT.fps)})`).join('+');
    await run('ffmpeg', ['-hide_banner', '-y', '-i', out, '-vf', `select='${sel}',scale=${Math.round(OUT.width / 4)}:${Math.round(OUT.height / 4)},tile=4x4:padding=6:color=0x181818`, '-frames:v', '1', '-q:v', '3', path.join(dir, 'preview-final.jpg')]);
    if (qc) {
      const q = await runLumedit(['qc', out, '--out', path.join(dir, 'qc.json')]);
      if (q.ok) {
        checks.qc = { verdict: q.result.verdict, fails: q.result.findings.filter((f) => f.level === 'fail').map((f) => `${f.check}: ${f.what}`), warns: q.result.findings.filter((f) => f.level === 'warn').map((f) => `${f.check}: ${f.what}`) };
      } else warnings.push('qc-check failed: ' + q.error);
    }
    log(`  file ${checks.file.width}×${checks.file.height} ${checks.file.fps} ${checks.file.duration} s · ${checks.loudness.lufs} LUFS / ${checks.loudness.truePeak} dBTP · qc ${qc ? checks.qc?.verdict || '?' : 'skipped (manual tweak)'}`);
    for (const f of checks.qc?.fails || []) log(`    qc FAIL ${f}`);
  });
  timings.total = +Object.entries(timings).filter(([k]) => !k.includes('(') && k !== 'total').reduce((s, [, v]) => s + v, 0).toFixed(1);
  log(`XONG ${out} (${timings.total} s)`);
  return { out, edl: edlFile };
}

/**
 * Revise in words: no re-analysis. Writes a new out-r<n>.mp4; the old EDL → versions/edl-<n>.json.
 * opts: {log?, progress?}. Returns like editVideo (+ revision).
 */
export function reviseEdit(id, instruction, opts = {}) {
  return withFrame(ratioOfEdit(id), () => reviseEditIn(id, instruction, opts));
}
/** Current frame ratio of an edit: state.ratio (rewritten when changed in Studio), else edl.json, else 9:16. */
export function ratioOfEdit(id, patch = null) {
  if (patch?.ratio) return patch.ratio;
  const dir = editDir(id);
  const st = readJson(path.join(dir, 'state.json'), {});
  if (st.ratio) return st.ratio;
  return frameOf(readJson(path.join(dir, 'edl.json'), null) || '9:16').ratio;
}
async function reviseEditIn(id, instruction, opts) {
  const dir = editDir(id);
  const R = runner(dir, opts);
  const { log, timings, checks, warnings, step } = R;
  const result = { ok: false, id, dir, revision: null, timings, checks, warnings };
  let backup = null;
  try {
    instruction = String(instruction || '').trim();
    if (!instruction) throw new Error('missing revision text');
    if (instruction.length > 1000) throw new Error('revision text too long (max 1000 characters)');
    const state = readJson(path.join(dir, 'state.json'));
    const ing = readJson(path.join(dir, 'ingest.json'));
    const analysis = readJson(path.join(dir, 'analysis.json'));
    const curEdl = readJson(path.join(dir, 'edl.json'));
    if (!state || !ing || !analysis || !curEdl) throw new Error('this edit has not finished its first build (missing state/ingest/analysis/edl');
    const style = { ...loadStyle(state.style), sfxNames: SFX_NAMES, hesitations: new Set(analysis.hesitations || []) };
    const words = wordList(analysis);
    const n = (state.revisions?.length || 0) + 1;
    log(`revision ${n}: "${instruction}"`);
    const rev = await step('LLM builds EDL', () => proposeRevision({
      words, edl: curEdl, proposal: state.proposal, style: applyOverrides(style, state.overrides), overrides: state.overrides, instruction, names: state.names, log,
      exclude: new Set(state.exclude || []),
    }));
    const newCuts = rev.cutsOut.flatMap((c) => outputCutToSource(timelineOf(curEdl), c.start, c.end, words));
    log(`  LLM: ${rev.notes || '(no notes)'}${newCuts.length ? ` · extra cuts ${newCuts.map((c) => `${c.start.toFixed(2)}–${c.end.toFixed(2)} s source`).join(', ')}` : ''}`);
    // keep the previous version
    const vdir = path.join(dir, 'versions');
    fs.mkdirSync(vdir, { recursive: true });
    backup = path.join(vdir, `edl-${n}.json`);
    fs.copyFileSync(path.join(dir, 'edl.json'), backup);
    const next = { ...state, proposal: rev.proposal, overrides: rev.overrides, extraCuts: [...(state.extraCuts || []), ...newCuts] };
    if (!fs.existsSync(ing.proxy.file)) {
      // the proxy was cleaned after the previous run (jobs.cleanupEdit): rebuild from the source, same settings → same file (x264 is deterministic),
      // so the word/face caches (proxy.words.json, proxy.face.json) are reused, no re-transcription
      if (!fs.existsSync(ing.source.file)) throw new Error('source file is gone: ' + ing.source.file);
      const t = Date.now();
      await makeProxy(ing.source.file, ing.info, ing.proxy.file, { log, encoder: ing.encoder || 'cpu' });
      log(`  rebuilding the proxy from the source: ${((Date.now() - t) / 1000).toFixed(1)} s`);
    }
    const edl = await buildEdl({ id, dir, ing, analysis, words, style, state: next, checks, warnings, log });
    const outName = `out-r${n}.mp4`;
    next.revisions = [...(state.revisions || []), { n, instruction, notes: rev.notes, at: new Date().toISOString(), previous: state.out || 'out.mp4', out: outName }];
    const repair = cutRepairer({ id, dir, ing, analysis, words, style, state: next, checks, warnings, log });
    const r = await renderEdl({ dir, edl, draft: state.draft, R, outName, repair });
    next.out = outName;
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(next, null, 1));
    Object.assign(result, r, { ok: true, revision: next.revisions[next.revisions.length - 1] });
  } catch (e) {
    result.error = e.message;
    log('ERROR: ' + e.message);
    // failure midway: restore edl.json to the pre-revision version (state.json is only written after a finished render, so it is still the old one)
    if (backup && fs.existsSync(backup)) fs.copyFileSync(backup, path.join(dir, 'edl.json'));
  }
  const prevResult = readJson(path.join(dir, 'result.json'), {});
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...prevResult, ...(result.ok ? result : {}), lastRevise: { ok: result.ok, error: result.error || null, at: new Date().toISOString() } }, null, 2));
  return result;
}

// for test scripts: rebuild the EDL + render from an existing state.json (no LLM, no re-analysis)
// ---- per-layer signatures (render.sig.json): a layer unchanged from the current EDL can be reused by a manual tweak ---
const sha = (x) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex');
/**
 * Background: ONLY what is drawn in the background — cuts, hook, zoom, frame, graphics squeeze, quote, draft subtitles.
 * Graphic text/numbers/times and the frosted glass are not here (own graphics layer + glass drawn at mux) → touching graphics never re-renders the background.
 */
const squeezes = (edl) => (edl.graphics || []).filter((g) => g.squeeze).map((g) => [g.start, g.end, g.squeeze]);
// frame ratio: only added to the signature when not 9:16 (an old 9:16 build keeps its signature, no re-render)
const fr = (x) => { const r = typeof x === 'string' ? x : x?.output?.ratio || '9:16'; return r === '9:16' ? [] : [r]; };
export const baseSig = (edl, draft) => sha(['background-v2', edl.proxy.file, edl.keep, edl.hook, edl.zooms, edl.reframe, squeezes(edl), edl.quote, draft ? edl.captions : null, !!draft, ...fr(edl)]);
/** Clean preview cut: the cuts + frame. */
export const cleanSig = (edl) => sha(['clean-v1', edl.proxy.file, edl.keep, edl.hook, edl.reframe, ...fr(edl)]);
/** Subtitle layer: subtitles + hook text + quote (+ graphics when the style has a step tracker). */
export const layerSig = (edl, draft, comb = false) => sha([LAYER.name, 'text-v2', edl.style, edl.keep, edl.hook, edl.captions, comb ? edl.graphics || [] : null, edl.hookText, edl.quote, !!draft, ...fr(edl)]);
/** One graphics layer: the graphic itself (text, number, time, position) + accent colour + render range (+ current frame ratio). */
export const gfxSig = (g, accent, w) => sha([LAYERS.png.name, 'gfx-v1', g, accent || null, w.from, w.dur, ...fr(OUT.ratio)]);
/** Audio: original voice (following the cuts) + music + sfx + manual voice/sfx + LUFS. */
export const mixSig = (edl) => sha([edl.keep, edl.hook, edl.audio, edl.music, edl.audio?.sfxOff ? [] : outputSfx(edl), edl.output.lufs]);
const sigFile = (dir) => path.join(dir, 'render.sig.json');
const sigOk = (dir, k, v) => readJson(sigFile(dir), {})[k] === v;
function saveSig(dir, k, v) { const all = readJson(sigFile(dir), {}); all[k] = v; fs.writeFileSync(sigFile(dir), JSON.stringify(all, null, 1)); }

/** Seconds of the background video (frames / 30): audio mix length when the background is not re-rendered. */
async function baseSeconds(base) {
  const r = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', base]);
  const n = parseInt(r.out, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error('could not read the background video ' + path.basename(base));
  return +(n / OUT.fps).toFixed(3);
}

/**
 * Manual tweak (edit/manual.mjs): no LLM, no re-analysis, only rebuilds the needed layers —
 * deleting a zoom → background render (no re-listen); subtitles/look/highlights/graphics → text layer; music/voice/sfx → audio mix; always mux.
 * Writes a new out-r<n>.mp4, the old EDL → versions/edl-<n>.json. patch already went through parseManual. opts: {log?, progress?, uploads?}.
 */
export function manualEdit(id, patch, opts = {}) {
  return withFrame(ratioOfEdit(id, patch), () => manualEditIn(id, patch, opts));
}
async function manualEditIn(id, patch, opts) {
  const dir = editDir(id);
  const R = runner(dir, opts);
  const { log, checks, warnings } = R;
  const result = { ok: false, id, dir, revision: null, timings: R.timings, checks, warnings };
  let backup = null;
  try {
    const state = readJson(path.join(dir, 'state.json'));
    const ing = readJson(path.join(dir, 'ingest.json'));
    const curEdl = readJson(path.join(dir, 'edl.json'));
    if (!state || !ing || !curEdl) throw new Error('this edit has not finished its first build (missing state/ingest/edl');
    let style = null;
    try { style = loadStyle(state.style); } catch { /* style deleted: default music −22 dB */ }
    const ap = applyPatch(curEdl, state, patch, { dir, style, uploads: opts.uploads || {} });
    const n = (state.revisions?.length || 0) + 1;
    log(`manual tweak ${n}: ${ap.summary.join('; ')}`);
    for (const w of ap.warnings) { log('  ' + w); warnings.push(w); }
    const edl = ap.edl;
    const base = path.join(dir, 'base.mp4');
    const ensureProxy = async () => {
      if (fs.existsSync(ing.proxy.file)) return;
      if (!fs.existsSync(ing.source.file)) throw new Error('source file is gone: ' + ing.source.file);
      const t = Date.now();
      await makeProxy(ing.source.file, ing.info, ing.proxy.file, { log, encoder: ing.encoder || 'cpu' });
      R.timings['rebuild proxy'] = +((Date.now() - t) / 1000).toFixed(1); // the proxy was cleaned after the previous run (jobs.cleanupEdit)
      log(`  rebuilding the proxy from the source: ${R.timings['rebuild proxy']} s`);
    };
    if (ap.relayout) {
      // frame ratio changed: output face boxes change → measure again, re-place graphics away from faces on the new frame
      log(`  new frame ${OUT.ratio} (${OUT.width}×${OUT.height}): reframing on faces, re-placing subtitles/graphics`);
      if ((edl.graphics || []).length || fs.existsSync(path.join(dir, 'faces-out.json'))) {
        await ensureProxy();
        const gw = [];
        await placeGraphics(edl, dir, style, gw);
        for (const w of gw) { log('  ' + w); warnings.push(w); }
      }
    }
    // the background is rebuilt only when what it draws changed (zoom, graphics with frosted glass) or the signature is missing/mismatched
    const redoBase = !fs.existsSync(base) || !sigOk(dir, 'base', baseSig(edl, state.draft));
    if (ap.redo.base && !redoBase) log('  background: unchanged, reusing');
    const v = validateEdl(edl, { sfxNames: SFX_NAMES, checkFiles: false });
    if (!v.ok) throw Object.assign(new Error('EDL after the manual tweak is invalid: ' + v.errors.slice(0, 4).map((e) => `${e.code} ${e.path}: ${e.msg}`).join('; ')), { code: 400 });
    if (edl.music && !fs.existsSync(edl.music.file)) throw new Error('music file not found: ' + path.basename(edl.music.file));
    const vdir = path.join(dir, 'versions');
    fs.mkdirSync(vdir, { recursive: true });
    backup = path.join(vdir, `edl-${n}.json`);
    fs.copyFileSync(path.join(dir, 'edl.json'), backup);
    const edlFile = path.join(dir, 'edl.json');
    fs.writeFileSync(edlFile, JSON.stringify(edl, null, 1));
    let rb;
    if (redoBase) {
      await ensureProxy();
      rb = await renderBase({ edlFile, base, draft: state.draft, R, check: false });
    } else rb = { seconds_out: readJson(sigFile(dir), {}).baseSeconds || await baseSeconds(base) };
    // text layer / mix are reused when the signature matches the new EDL (a zoom changes the background but the source audio is identical → the old mix is valid)
    const reuse = {};
    const outName = `out-r${n}.mp4`;
    const r = await finishRender({ dir, edl, edlFile, base, rb, draft: state.draft, R, outName, reuse, qc: false });
    const next = {
      ...state, ratio: OUT.ratio, manual: ap.manual, music: ap.music, out: outName, ...(ap.extraCuts?.length ? { extraCuts: [...(state.extraCuts || []), ...ap.extraCuts] } : {}),
      revisions: [...(state.revisions || []), { n, manual: true, instruction: ap.summary.join('; '), notes: ap.warnings.join('; '), at: new Date().toISOString(), previous: state.out || 'out.mp4', out: outName, seconds: R.timings.total }],
    };
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(next, null, 1));
    Object.assign(result, r, { ok: true, revision: next.revisions[next.revisions.length - 1] });
  } catch (e) {
    result.error = e.message;
    log('ERROR: ' + e.message);
    if (backup && fs.existsSync(backup)) fs.copyFileSync(backup, path.join(dir, 'edl.json'));
  }
  const prevResult = readJson(path.join(dir, 'result.json'), {});
  // keep the checks/timings of the full build (qc, text overshoot…), update the file/audio/time parts for the new cut
  const merged = result.ok ? { ...prevResult, out: result.out, edl: result.edl, checks: { ...prevResult.checks, ...checks }, lastManual: { timings: R.timings, warnings } } : prevResult;
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...merged, lastRevise: { ok: result.ok, manual: true, error: result.error || null, at: new Date().toISOString() } }, null, 2));
  return result;
}

/** First step a manual tweak must run (so the progress bar starts in the right place): background → subtitles → audio → mux. */
export function manualStartStep(dir, edl, draft) {
  return withFrame(edl, () => startStepIn(dir, edl, draft));
}
function startStepIn(dir, edl, draft) {
  if (!fs.existsSync(path.join(dir, 'base.mp4')) || !sigOk(dir, 'base', baseSig(edl, draft))) return STEPS.indexOf('background render');
  let style = null; try { style = loadStyle(edl.style); } catch { /* ignore */ }
  const comb = gfxInCaptions(style);
  const capOk = sigOk(dir, 'layer', layerSig(edl, draft, comb));
  const gfxOk = comb || (edl.graphics || []).every((g) => {
    const w = gfxWindow(edl, g); const d = path.join(dir, 'gfx-layers', gfxSig(g, style?.graphics?.accent, w).slice(0, 16));
    try { return fs.readdirSync(d).some((f) => /\.png$/i.test(f)); } catch { return false; }
  });
  if (!capOk || !gfxOk) return STEPS.indexOf('subtitles');
  if (!sigOk(dir, 'mix', mixSig(edl))) return STEPS.indexOf('audio');
  return STEPS.indexOf('ghép');
}

/** Calls broll.planBroll with the LLM (llm-text: API or Claude Code) and free clips (when "free" is chosen). */
async function planBrollFor(edl, { mode, dir, llmOn, log }) {
  const llmWanted = llmOn && process.env.WHYNOTFREE_BROLL_LLM !== 'off';
  const llm = llmWanted ? async (prompt) => { const { callText } = await import('./llm-text.mjs'); return (await callText(prompt, { log: () => {}, maxTokens: 1500, timeoutMs: 120e3 })).text; } : null;
  let stock = null;
  if (mode === 'free') { const { stockPicker } = await import('./broll-stock.mjs'); stock = stockPicker(); }
  return planBroll(edl, { mode, dir, llm, stock, log });
}

export const _internal = { buildEdl, renderEdl, runner, finishRender, planBrollFor };

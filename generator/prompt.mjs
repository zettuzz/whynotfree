// Builds the prompt for the scene-generating AI: the template's guidance + AUTHORING + the user's content.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLang, voiceLang, DEFAULT_VOICE_EN } from '../engine/audio/voice.mjs';
import { isCloneVoice } from '../engine/audio/voice-store.mjs';
import crypto from 'node:crypto';
import { readGuidanceLang, wrapUntrusted } from '../packs/registry.mjs';
import { normRatio, dimsOf, safeArea } from '../engine/ratio.mjs';

/**
 * Frame rules when the job is NOT 9:16: the guidance (143 templates) and AUTHORING are written for the 1080×1920 portrait frame — instead of editing every file,
 * one shared rule block: change the frame size, remap coordinates, font size by the short edge, safe area, how to re-lay out the composition.
 */
export function ratioRule(aspect) {
  const r = normRatio(aspect);
  if (r === '9:16') return '';
  const { width: W, height: H } = dimsOf(r);
  const sa = safeArea(r);
  const L = Math.round(sa.x0 * W); const T = Math.round(sa.y0 * H); const B = Math.round((1 - sa.y1) * H);
  const land = W > H;
  const layout = land ? `- **Re-lay out for the landscape frame** (the guidance stacks everything vertically; this frame is ${H}px tall and ${W}px wide):
  - Vertical stacks (title on top → image/subject in the middle → number/text below) → **stack into a column**: subject/illustration on one side (~45–55% of the width), text + numbers on the other, vertically centred. Or: title across the top, 2 columns below.
  - Lists / cards / steps stacked over many lines → a 2–3 column grid or a single row; max 3–4 lines per column.
  - Bar/line/progress charts: spread across the width, height ≤ 55% of the frame; axis labels no smaller than 28px.
  - Round/square subjects (clocks, rings, piggy banks, 3D models): keep the proportions, do NOT stretch horizontally; the largest side ≤ 70% of the frame height. Three.js: \`camera.aspect = ${W}/${H}\`, renderer.setSize(${W}, ${H}); position the camera so the subject still fits inside the short frame.
  - Long vertical slide motion (scroll, fall) → shorten the distance to the new height; may become a horizontal slide if it fits the template's feel.` : `- **Frame shorter than 9:16** (${H}px instead of 1920): keep the guidance's vertical composition but compress the empty space — every y mark ×${(H / 1920).toFixed(2)}; tall blocks (charts, lists) shrink their padding first, and if that is not enough shrink the block by ≤ 15%; do NOT shrink text below the minimum, drop secondary lines if it gets tight.`;
  return `
## Frame ${r} = ${W}×${H} (the guidance + AUTHORING are written for the 1080×1920 portrait frame — apply the rules below; this one wins)
- **Frame size**: everywhere it says 1080×1920 (the HTML boilerplate, \`<meta viewport>\`, html/body/#root, \`data-width\`/\`data-height\`, \`VideoScene.define({ width, height })\`, the canvas width/height attributes, the WebGL renderer) → **${W}×${H}**. The engine rejects the scene if #root has the wrong size.
- **px coordinates** in the guidance assume a 1080-wide × 1920-tall frame: horizontal position ×${(W / 1080).toFixed(3)}, vertical position ×${(H / 1920).toFixed(3)}; for elements that must not distort (text, circles, images, subjects) only move the centre, keep the size.
- **Font size by the short edge**: the short edge is still ${Math.min(W, H)}px so the guidance's px sizes stay; shrink only when a text block does not fit, never below 28px (main text ≥ 40px, main numbers/titles ≥ 72px). Long lines wrap or are shortened to fit the safe area.
- **Safe area**: main text and elements stay inside left/right margins ≥ ${L}px, top ≥ ${T}px, bottom ≥ ${B}px. Full-bleed background and patterns must cover all of ${W}×${H} (recompute grid cells/particles/stripes from both W and H, leave no empty edge).
${layout}
- \`ref-sheet.jpg\` (if present) is a portrait frame: take only its material, colours, type, rhythm; do NOT copy its vertical composition.
- **Extra self-check** (preview.jpg is a 4×4 grid of ${W}×${H} frames): no text cut at the edge or outside the frame, no overlapping elements, no large empty area (> 40% of the frame) that lasts, the subject not distorted.
`;
}

const fmt = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** The user's audio choices (job.audio = {music, voice, sfx}) → extra rules for audio.json. */
function audioRule(a, content = '') {
  if (!a || typeof a !== 'object') return '';
  const r = [];
  // narration language: a specific voice → per voice; "auto" → detect from the content (Vietnamese diacritics → vi, otherwise en)
  const lang = a.voice && a.voice !== 'auto' && a.voice !== 'none' ? voiceLang(a.voice) : detectLang(content);
  if (a.music === 'none') r.push('NO background music: `"music": null`');
  else if (a.music && a.music !== 'auto') r.push(`background music uses exactly \`"style": "${a.music}"\``);
  if (a.sfx === false) r.push('NO sound effects: `"sfx": []`');
  if (a.voice === 'none') r.push('NO narration: `"voice": null` (even for templates with narration)');
  else if (a.voice && a.voice !== 'auto') r.push(`HAS narration (even for templates without narration), \`"speaker": "${a.voice}"\`: 1–3 short sentences following the on-screen content, the last sentence says the brand/CTA if any`);
  if (isCloneVoice(a.voice)) r.push('narration written in VIETNAMESE (the user\'s cloned voice only speaks Vietnamese), even when the content is English');
  else if (a.voice !== 'none' && lang === 'en') r.push(`narration (if any) written in ENGLISH, ~2.7 words/second${a.voice === 'auto' || !a.voice ? `, \`"speaker": "${DEFAULT_VOICE_EN}"\`` : ''}`);
  return r.length ? `  - The user chose audio: ${r.join('; ')}.
` : '';
}

// ---- trim the prompt down (fewer tokens): keep only what relates to the template being built ----
// Turn off with WHYNOTFREE_FULL_PROMPT=1 (loads the whole AUTHORING + guidance as before).
const THREE_ONLY = ['10.1', '10.2', '10.3', '10.4', '10.7', '10.9', '10.10', '10.11'];

/** Splits markdown by ##/### headings → [{ head, body }] (the part before the first heading has head = ''). */
function sections(md) {
  const out = [];
  let cur = { head: '', body: '' };
  for (const line of md.split(/\r?\n/)) {
    if (/^#{2,3} /.test(line)) { out.push(cur); cur = { head: line, body: '' }; } else cur.body += line + '\n';
  }
  out.push(cur);
  return out;
}
const join = (secs) => secs.map((s) => (s.head ? s.head + '\n' : '') + s.body).join('').replace(/\n{3,}/g, '\n\n');

export function techniquesOf(guidance) {
  const m = guidance.match(/^technique:\s*\[?([^\]\n]*)\]?/m);
  return m ? m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean) : [];
}

/** "Guidance calls X → use Y" table: keep only rows this guidance's font mentions. */
function slimFontMap(body, guidance) {
  const g = guidance.toLowerCase();
  const lines = body.split('\n');
  const kept = lines.filter((l) => {
    if (!/^\|/.test(l) || /^\|\s*(Guidance ghi|---)/.test(l)) return true;
    const names = l.split('|')[1].split(',').map((s) => s.replace(/\(.*?\)/g, '').trim().toLowerCase()).filter(Boolean);
    return names.some((n) => g.includes(n));
  });
  return kept.filter((l) => /^\|/.test(l)).length > 2 ? kept.join('\n') : body;
}

export function slimAuthoring(authoring, guidance) {
  const tech = techniquesOf(guidance);
  const gl = tech.some((t) => /three|webgl|shader/i.test(t));
  return join(sections(authoring).filter((s) => {
    if (/^## 7\. Workflow/.test(s.head)) return false; // duplicates the steps already in the prompt
    const sub = s.head.match(/^### (10\.\d+)/);
    if (sub && THREE_ONLY.includes(sub[1]) && !gl) return false;
    return true;
  }).map((s) => (/^### Guidance says X/.test(s.head) ? { ...s, body: slimFontMap(s.body, guidance) } : s)));
}

export function slimGuidance(guidance, D) {
  // filter by section NUMBER (the Vietnamese "## 2. Hợp với nội dung…", the English "## 2. Fits which content") — GUIDANCE-SPEC keeps the section order
  return join(sections(guidance).filter((s) => {
    if (/^## 2\.\s/.test(s.head)) return false; // only used when picking a template
    if (/^## 10\.\s/.test(s.head) && D <= 8) return false; // only needed when the video is longer than 8 seconds
    return true;
  }));
}

/** On-screen text language = the user content's language (Vietnamese diacritics → vi, otherwise en). Independent of the narration voice. */
export function screenLang(job) {
  return detectLang(job?.content);
}

/** Which guidance version the user chose: auto (content language) | vi | en. Old jobs without the field → auto. */
export const GUIDANCE_LANGS = ['auto', 'vi', 'en'];
export function normGuidanceLang(v) {
  const s = String(v ?? 'auto').trim().toLowerCase() || 'auto';
  if (!GUIDANCE_LANGS.includes(s)) throw new Error(`invalid guidanceLang: ${v} (auto|vi|en)`);
  return s;
}

/**
 * Guidance for the job: {md, lang: language of the guidance version actually loaded, want: version the user wants, screen: on-screen text language} | null.
 * On-screen text ALWAYS follows the content language; job.guidanceLang only changes the guidance version the AI reads (en but the template is untranslated → the Vietnamese version).
 */
export function pickGuidance(job) {
  const screen = screenLang(job);
  const pref = GUIDANCE_LANGS.includes(job?.guidanceLang) ? job.guidanceLang : 'auto';
  const want = pref === 'auto' ? screen : pref;
  const g = readGuidanceLang(job.templateId, want);
  return g ? { ...g, want, screen } : null;
}

/** Text check sentence for the Self-check step / review round (api.mjs). */
export function screenTextCheck(lang) {
  return lang === 'en'
    ? 'every on-screen text is ENGLISH (no Vietnamese left, including fixed labels), not cut off'
    : 'Vietnamese on-screen text has full diacritics and is not cut off';
}

/** On-screen text language rule when it differs from the guidance version (or the content is English). guidanceLang 'vi' + screen 'en' = the fallback path. */
export function screenLangRule(screen, guidanceLang) {
  if (screen !== 'en') {
    return guidanceLang === 'en' ? `
## On-screen text language: VIETNAMESE (this rule wins over everything else in the prompt)
- The guidance below is the English version (the user's choice) only for STYLE, layout, rhythm. The user content is Vietnamese → EVERY on-screen text written in Vietnamese with full diacritics, including fixed labels (countdown, badges, buttons). English example text in the guidance must NOT end up in the video; field names (keys) in \`brief.json\` stay exactly as in §3.
` : '';
  }
  return `
## On-screen text language: ENGLISH (this rule wins over everything else in the prompt)
- The user content is written in English → EVERY on-screen text written in natural, native-sounding ENGLISH: §3 field values, fixed labels (countdown, badges, buttons, notes, units), text drawn in canvas/SVG/3D. Do NOT translate to Vietnamese, leave no Vietnamese behind.
- \`brief.json\` field values are English too; field names (keys) stay exactly as in §3. Brand names, currency and number notation stay as the user wrote them (\`$59\`, \`€20\`, \`40%\`), do not switch to "K"/"đ".${guidanceLang === 'vi' ? `
- This template's guidance has no English version yet: use it for STYLE, layout, rhythm. Vietnamese text in the guidance (§3 examples, fixed labels in §5–§6 like "CÒN", "GIỜ VÀNG", "MUA NGAY", "GIẢM") must NOT end up in the video — replace with the equivalent English phrase of the same length/role. The §3 character limits still apply.` : ''}
`;
}

export function buildPrompt(job) {
  const full = process.env.WHYNOTFREE_FULL_PROMPT === '1';
  const picked = pickGuidance(job);
  if (picked === null) throw new Error(`Could not read the guidance of template ${job.templateId}`);
  const guidanceRaw = picked.md;
  const lang = picked.screen;
  // L5: non-builtin template → the guidance is a stranger's DATA, wrapped in a nonce, placed BEFORE the prompt's rules
  const untrusted = !!job.templateSource && job.templateSource !== 'builtin';
  const authoringRaw = fs.readFileSync(path.join(ROOT, 'engine', 'AUTHORING.md'), 'utf8');
  const guidance = full ? guidanceRaw : slimGuidance(guidanceRaw, job.durationS);
  const authoring = full ? authoringRaw : slimAuthoring(authoringRaw, guidanceRaw);
  const D = job.durationS;
  const { width: FW, height: FH } = dimsOf(normRatio(job.aspect));
  const scaleNote = D === 8
    ? 'Duration 8 seconds: follow exactly the §6 Timeline table of the guidance.'
    : `Duration ${D} seconds (the guidance is written for 8 seconds): if ${D} < 8, scale the §6 marks by ${D}/8; if ${D} > 8, follow §10 "When the content is longer than 8 seconds".`;
  const scenes = Math.max(2, Math.round(D / 8));
  let longNote = D > 12 ? `

## Long video ${D} seconds (${fmt(D)}): several scenes in a row
The guidance is written for one 8-second screen. For ${D} seconds, follow §10 "When the content is longer than 8 seconds" of the guidance:
- Split the content into about ${scenes} consecutive scenes, 6–10 seconds each (no scene < 5s or > 12s). Write the scene list into \`brief.json\` field \`scenes\`: \`[{ "from": 0, "to": 8, "y": "main idea", "slots": {…} }, …]\`; each scene has its own content fields per §3.
- Keep the recurring elements §10 mentions (background frame, channel label, ticker…) flowing continuously across every scene; only the content part changes. Switch scenes the way §10 describes (if §10 says nothing: wipe/clear ≤ 0.5s, matching the template's feel). CTA/end card only in the last scene.
- Every frame is a PURE FUNCTION of t: compute the current scene with \`i = scene containing t\`, \`p = (t − from_i)/(to_i − from_i)\`; rebuild the state from scratch at t, do NOT accumulate variables across frames, do not depend on the previous frame (the engine seeks by jumping).
- Performance: every \`render(t)\` call must finish in < 1 second even at the last second. Create no new DOM elements/meshes inside render(t) (build once, only change attributes), no loop proportional to t, hide (display:none / visible=false) elements of scenes that are not showing.
- Audio: sfx about one every 1–1.5 seconds exactly on the motion marks; background music covers all ${D} seconds.` : '';
  const guidanceBlock = untrusted
    ? `---
${wrapUntrusted(guidance, crypto.randomBytes(8).toString('hex'), `GUIDANCE of template ${job.templateId}`)}
`
    : '';
  const story = job.story && Array.isArray(job.story.scenes) && job.story.scenes.length ? job.story : null;
  const storyBlock = story ? `
## Locked story script (WINNING SCRIPT: split scenes exactly at these marks, ignore the "~8 seconds per scene" estimate in the Long video section)
${story.title ? `Topic: ${story.title}\n` : ''}${story.logline ? `Summary: ${story.logline}\n` : ''}${story.characters?.length ? `Characters (keep the same appearance across every scene): ${story.characters.join('; ')}\n` : ''}${story.scenes.map((s) => `- Scene ${s.index} (${s.from}–${s.to}s, ${s.beat}): on screen ${JSON.stringify(s.onScreen)}; narration ${JSON.stringify(s.narration)}; visual: ${s.visual}${s.shot ? `; shot: ${s.shot}` : ''}`).join('\n')}
- \`brief.json\`: the \`scenes\` field uses EXACTLY the from/to of each scene above (no re-splitting, no changing the marks).
- \`scene/audio.json\`: voice.lines set \`t = from + 0.15\` for that scene's narration sentence (skip scenes without narration), same \`speaker\` matching the narration language.
` : '';
  // with a story, the scene marks come from the story, not from the 8-seconds-per-scene estimate
  if (story) longNote = longNote.replace(/^- Split the content into about \d+ consecutive scenes, 6–10 seconds each \(no scene < 5s or > 12s\)\./m,
    '- Split scenes EXACTLY as in the "Locked story script" section above: use each scene\'s exact from/to, do NOT re-split.');
  return `# Task: build 1 video scene from template ${job.templateId} "${job.templateTitle}"

You are a scene-building AI. Your current working directory is job folder \`${job.id}\`.
Output: \`brief.json\`, \`scene/index.html\` (${FW}×${FH}${FW !== 1080 || FH !== 1920 ? ` — frame ${job.aspect}, see the "Frame" section below` : ''}, ${D}s, 30fps) and \`scene/audio.json\` (music + sound effects), in the template's style, with the user's content.

## User content (verbatim)
"""
${job.content}
"""
${storyBlock}${screenLangRule(lang, picked.lang)}
## Steps (in this exact order)
1. Read the GUIDANCE (below) and AUTHORING (below) carefully.
2. Pull the "content fields" per §3 of the guidance from the user content. ${lang === 'en' ? 'Write in ENGLISH (see "On-screen text language").' : 'Write in Vietnamese with full diacritics.'} Compute REAL numbers where a field needs one (write the formula + assumptions). Write \`brief.json\`:
   \`{ "templateId": "${job.templateId}", "durationS": ${D}, "slots": { <field name>: <value> }, "calc": { "formula": "...", "assumptions": "...", "checks": "..." }, "notes": "what had to be shortened/guessed" }\`
   If the content lacks a required field, invent something reasonable and write it in notes. Never invent real figures (prices, actual interest rates) — use exactly the numbers the user gave, otherwise say "assumed".
3. Write \`scene/index.html\` per AUTHORING (mandatory frame, every frame a function of t, only ./lib, no network calls) and GUIDANCE §4–§8. ${scaleNote}
4. Run with Bash (not PowerShell): \`node ../../engine/preview.mjs scene -o preview.jpg\`
5. ${job.hasRef ? 'Open `preview.jpg` and `ref-sheet.jpg` (reference video, also a 4×4 grid) side by side.' : 'Open `preview.jpg` (this template ships no reference image: compare with the §4–§7 description in the guidance).'} Answer each §12 "Self-check" question (yes/no) + check: ${screenTextCheck(lang)}, numbers match the brief, no elements off frame, no example text from §3 copied into the video.
6. Fix every "no" answer then rerun step 4. At most ${full ? 2 : 1} fix rounds.
7. No need to render the MP4 (the system renders after you finish). End with 5–8 lines: the final Self-check result, what is still off.
${full ? '' : `
## Keep it lean (every tool call costs tokens: the fewer the better)
- Everything you need is in this prompt${job.hasRef ? ' and `ref-sheet.jpg`' : ''}. Do NOT ls / cat / glob / read other files (scene.js, job.json, log…).
- Write \`brief.json\`, \`scene/index.html\`, \`scene/audio.json\` with 3 Write commands sent in ONE go.
- Fixing: gather EVERY fix into one go (many Edits at once; more than 6 fixes → Write the whole file again), then preview once more. Take no extra stray frames unless you must check small text.
- Do not write long explanations between steps.
`}
${guidanceBlock}
## General rules (apply to every template)
- **Never copy examples**: the example column in §3 of the guidance only shows the field format. Every word, name and number on the video comes from the user content; if something is missing, invent from that content, never use the example text.
- **Brand end card**: if the content has a brand/channel name or CTA that §3 of the guidance has no field for → put one small line in the last ~1.5 seconds, using exactly the template's type and palette, in an empty spot that covers no main element and breaks no layout. If a field exists (nhan_kenh, cta…) use it, add no line.
- **Changing the subject**: the user may swap the template's character/object (tree → piggy bank, cat → dog…). Keep the material, background palette, layout, rhythm and NUMBER of states of the subject as in the template. The subject's own colours may be changed to fit, but the contrast between states (e.g. healthy/wilted, full/empty) must stay as clear as in the template.
- **Right technique**: if the guidance frontmatter \`technique\` has \`three\` or \`webgl-shader\`, that part MUST be built with real Three.js / WebGL shader (./lib/vendor/three.module.js), never downgraded to flat 2D. Only change it if you state the reason in brief.json (\`technique_note\` field).
- Fonts: only fonts in AUTHORING §4, per the mapping table there.
- **Audio (mandatory)**: also write \`scene/audio.json\` per AUTHORING §9 — without it the video comes out silent. Pick \`music.style\` matching §9 "Audio" of the guidance; 6–15 sfx for 8 seconds (scale up for longer video) with \`t\` exactly on the motion marks you just wrote in \`render(t)\`; \`voice\` only when the guidance frontmatter has \`narration: true\`, short sentences, each finished before the next one starts. The system mixes and muxes at render time.
${audioRule(job.audio, job.content)}${ratioRule(job.aspect)}
You may only: read/write/edit files INSIDE this job folder (relative paths \`./…\`), run exactly the preview command in step 4 (arguments only pointing at \`scene\` and files inside the job folder). Do not read files outside the job folder, install nothing, make no network calls.${longNote}

${untrusted ? '' : `---
# GUIDANCE of template ${job.templateId}
${guidance}

`}---
# AUTHORING
${authoring}
`;
}

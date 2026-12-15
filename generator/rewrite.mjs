// Rewrites the user's content into a script that fits one template + duration.
// Shared by REST (POST /api/rewrite), CLI (node cli.mjs rewrite) and MCP (rewrite_script).
// Engine: api (selected provider, REWRITE_MODEL) → opencode (OpenCode headless) → error "AI not configured".
// Never write an API key to a log/file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLLM, llmReady, isAuthError, isTransientError, errText, textOf } from './llm.mjs';
import { findOpencode, runOpencode } from './opencode.mjs';
import crypto from 'node:crypto';
import { parseDuration, fmtDuration } from './jobs.mjs';
import { resolveTemplate, readGuidanceLang, wrapUntrusted } from '../packs/registry.mjs';
import { detectLang } from '../engine/audio/voice.mjs';
import { normGuidanceLang } from './prompt.mjs';

export const REWRITE_MAX_CHARS = 4000;
export const REWRITE_TIMEOUT_MS = 90_000;
export const REWRITE_ENGINES = ['auto', 'api', 'opencode'];

/** Takes the frontmatter title + sections §1, §2, §3, §10 of the guidance (drops the rest to keep the prompt small). lang 'en' → the English version if the original template has one. */
export function guidanceForRewrite(id, lang = 'vi') {
  const g = readGuidanceLang(id, lang);
  if (g === null) throw new Error(`Template ${id} has no guidance yet`);
  const md = g.md;
  const title = (/^title:\s*(.+)$/m.exec(md) || [])[1]?.trim() || '';
  const narration = /^narration:\s*true/m.test(md);
  const parts = md.split(/^(?=## )/m);
  const keep = parts.filter((p) => /^## (1|2|3|10)\.\s/.test(p)).map((p) => p.trim());
  return { title, narration, lang: g.lang, text: keep.join('\n\n') };
}

export function buildRewritePrompt({ templateId, content, durationS, guidanceLang = 'auto' }) {
  const lang = detectLang(content); // the script = on-screen text → same language as the user's content
  const pref = normGuidanceLang(guidanceLang); // which guidance version to read: auto = follow the content | vi | en
  const g = guidanceForRewrite(templateId, pref === 'auto' ? lang : pref);
  const D = durationS;
  const scenes = D > 12 ? Math.max(2, Math.round(D / 8)) : 1;
  const shape = scenes > 1
    ? `Video ${fmtDuration(D)} long (${D} seconds): split the script into about ${scenes} consecutive scenes, 6–10 seconds each, per §10 of the guidance. For each scene write one line "Scene k (from–to seconds):" then each §3 content field's value for that scene. Recurring elements (channel name, labels…) written once at the top. CTA only in the last scene.`
    : `Video ${D} seconds = 1 screen. Write each §3 content field value, one field per line "field_name: value".`;
  return `You are a short vertical-video scriptwriter. Rewrite the USER CONTENT below into a script that is ready to use for template ${templateId} "${g.title}".

## Rules (mandatory)
- Keep the main idea, EVERY number, brand/channel names and the CTA the user gave. Do not change numbers, do not add real figures (prices, rates, statistics) the user did not give. If arithmetic is needed, compute it from the user's numbers and write "assumed" if you had to assume something.
- Brand, product and channel names the user mentions must survive in at least 1 field (if a field is too short, put it in a better-fitting field, never drop it).
- ${lang === 'en' ? `The content is English: write the script in NATURAL ENGLISH, short sentences, matching the template's voice; do not translate to Vietnamese${g.lang === 'vi' ? ' (the guidance below has no English version: its Vietnamese labels/examples only show the field format, switch them to the equivalent English phrase)' : ''}. Keep field names exactly as in §3. Write the <ghi_chu> part in Vietnamese.` : `Write in Vietnamese with full diacritics, short sentences, matching the template's voice.${g.lang === 'en' ? ' The guidance below is the English version, only to understand the field format: field values are still written in Vietnamese, field names stay exactly as in §3.' : ''}`}
- Follow §3 "Content fields": exact field name, exact character/uppercase limit of each field; required fields must be present. If the content lacks a required field, invent something reasonable from the content itself and say so in the notes.
- Do NOT copy text from the "Example" column of §3 or any example in the guidance: they only show the format.
- If the content does not fit the template (see §2 "Does not fit"), still write the closest version you can and say so clearly in the notes.
- ${shape}${g.narration ? '\n- The template has narration: add a "loi_doc:" line for each scene, short sentences, finishing within the scene duration.' : ''}

## Reply in EXACTLY this shape, nothing else
<kich_ban>
(script: "field_name: value" lines per §3${scenes > 1 ? ', grouped by scene' : ''})
</kich_ban>
<ghi_chu>
(1–4 short bullet points, never speaking as "I": what was shortened, fields you invented, assumptions, where the content does not fit the template)
</ghi_chu>

## User content (verbatim)
"""
${content}
"""

${resolveTemplate(templateId)?.source === 'builtin' ? `## Template guidance ${templateId} (§1–§3, §10)
${g.text}` : wrapUntrusted(g.text, crypto.randomBytes(8).toString('hex'), `Template guidance ${templateId} (§1–§3, §10)`)}
`;
}

/** Splits <kich_ban> and <ghi_chu> out of the reply. */
export function parseRewrite(text) {
  const tag = (n) => (new RegExp(`<${n}>\\s*([\\s\\S]*?)\\s*</${n}>`, 'i').exec(text) || [])[1];
  const script = tag('kich_ban') ?? (/<kich_ban>\s*([\s\S]*)$/i.exec(text) || [])[1]?.trim();
  return { script: script?.trim() || '', notes: tag('ghi_chu')?.trim() || '' };
}

function validate(input) {
  const t = resolveTemplate(String(input.templateId || '').trim());
  if (!t) throw new Error(`No template ${String(input.templateId || '').trim()}`);
  const templateId = t.ref;
  if (!t.file) throw new Error(`Template ${templateId} has no guidance yet`);
  const content = String(input.content || '').trim();
  if (content.length < 10) throw new Error('Content too short to rewrite (at least 10 characters)');
  if (content.length > REWRITE_MAX_CHARS) throw new Error(`Content too long (max ${REWRITE_MAX_CHARS} characters)`);
  return { templateId, content, durationS: parseDuration(input.durationS), guidanceLang: normGuidanceLang(input.guidanceLang) };
}

/** auto → api (provider fully configured) → opencode (opencode command exists) → null (not configured). */
export function resolveRewriteEngine(engine = process.env.REWRITE_ENGINE || 'auto') {
  if (!REWRITE_ENGINES.includes(engine)) throw new Error(`invalid engine: ${engine} (auto|api|opencode)`);
  if (engine === 'api') return llmReady() ? 'api' : null;
  if (engine === 'opencode') return findOpencode() ? 'opencode' : null;
  if (llmReady()) return 'api';
  if (findOpencode()) return 'opencode';
  return null;
}

const NO_AI = 'AI is not configured: open "Machine check" to pick an API provider (Claude, Gemini, OpenRouter, DeepSeek…), or install OpenCode (command opencode / OPENCODE_BIN).';

async function viaApi(prompt) {
  const llm = createLLM({ maxRetries: 1, timeoutMs: REWRITE_TIMEOUT_MS });
  const model = llm.models.rewrite; // the "rewrite" model in the provider settings (defaults to the scene-build model)
  const msg = await llm.message({ model, maxTokens: 4000, content: prompt }); // 401/403: llm.mjs records it so Machine check reports it right away
  if (msg.stop_reason === 'refusal') throw new Error(`${model} refused to rewrite`);
  const text = textOf(msg);
  const u = msg.usage || {};
  const c = llm.cost(model, u);
  return { text, usage: { model, ...(llm.official ? {} : { provider: llm.label }), inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0, costUSD: c === null ? null : +c.toFixed(5) } };
}

/** OpenCode headless in its own empty directory: reads no project config, only takes the reply. */
async function viaOpencode(prompt) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'whynotfree-rewrite-'));
  try {
    const r = await runOpencode(cwd, prompt, () => {}, { timeoutMs: REWRITE_TIMEOUT_MS, model: process.env.REWRITE_OPENCODE_MODEL || process.env.OPENCODE_MODEL || undefined });
    if (!r.ok) throw new Error(r.error);
    return { text: String(r.result || ''), usage: { model: 'opencode', inputTokens: 0, outputTokens: 0, costUSD: null } };
  } finally {
    fs.rm(cwd, { recursive: true, force: true }, () => {});
  }
}

/**
 * Rewrites a script. input = {templateId, content, durationS?, engine?: auto|api|opencode}
 * Returns {script, notes, engine, usage, templateId, durationS}. Error → throw Error.
 * auto: api fails with an auth error (401/403) or a transient error (5xx, 429, network, timeout) and the machine has OpenCode → try opencode, recorded in fallbackFrom.
 */
export async function rewriteScript(input) {
  const v = validate(input);
  const want = input.engine || process.env.REWRITE_ENGINE || 'auto';
  const engine = resolveRewriteEngine(want);
  if (!engine) throw new Error(NO_AI);
  const prompt = buildRewritePrompt(v);
  let used = engine; let fallbackFrom = null; let r;
  try {
    r = engine === 'api' ? await viaApi(prompt) : await viaOpencode(prompt);
  } catch (e) {
    if (engine === 'api' && want === 'auto' && (isAuthError(e) || isTransientError(e)) && findOpencode()) {
      fallbackFrom = isAuthError(e)
        ? `api error ${e.status} (invalid API key)`
        : `api error ${e.status ?? e.code ?? '?'} (provider is failing)`;
      used = 'opencode';
      r = await viaOpencode(prompt);
    } else if (engine === 'api') {
      throw new Error(errText(e));
    } else throw e;
  }
  const { script, notes } = parseRewrite(r.text);
  if (!script) throw new Error('The AI did not return a script in the <kich_ban>…</kich_ban> shape. Try again.');
  return { script, notes, engine: used, ...(fallbackFrom ? { fallbackFrom } : {}), usage: r.usage, templateId: v.templateId, durationS: v.durationS };
}

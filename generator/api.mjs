// "api" mode: calls the Anthropic Messages API directly (SDK @anthropic-ai/sdk, anthropic-version 2026-10-21 is the SDK default).
//  1) GEN_MODEL (default claude-haiku-5-5) writes brief.json + scene/index.html from PROMPT.md + the reference template grid image.
//  2) Engine preview -> REVIEW_MODEL (default claude-opus-5-5) looks at preview.jpg next to ref-sheet.jpg, checks it against §12 Self-check,
//     and returns "OK" or a corrected HTML version. At most 2 rounds.
// The key comes from ANTHROPIC_API_KEY (app key > env var > .env, see config.mjs). Never write a key to a log/file.
// Key rejected (401/403) -> return { authError: true } so jobs.mjs can fall back to Claude Code if the machine has it (same as rewrite.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.mjs';
import { createLLM, llmReady, isAuthError, errText, textOf } from './llm.mjs';
import { preview } from '../engine/preview.mjs';
import { lintScene, syncLib } from '../engine/lib.mjs';
import { screenLang, screenTextCheck } from './prompt.mjs';

const API_NOTE = `

---
# API mode (read carefully; replaces steps 4–7 above)
You cannot run commands. The system runs the preview itself and sends the image back for the review round.
Reply with EXACTLY 2 code blocks, nothing else:
1. \`\`\`json … \`\`\` = the contents of brief.json
2. \`\`\`html … \`\`\` = the WHOLE scene/index.html file (self-contained, per AUTHORING).
The attached image is a 4×4 grid of frames from the original template video (read left→right, top→bottom, duration/16 seconds apart) so you can match the style.`;

function img(file) {
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(file).toString('base64') } };
}
function block(text, lang) {
  const re = new RegExp('```' + lang + '\\s*\\n([\\s\\S]*?)\\n```', 'i');
  const m = text.match(re);
  if (m) return m[1];
  if (lang === 'html') { // last block truncated / not closed
    const i = text.search(/```html\s*\n/i);
    if (i >= 0) return text.slice(text.indexOf('\n', i) + 1).replace(/```\s*$/, '');
    const d = text.indexOf('<!doctype html');
    if (d >= 0) return text.slice(d);
  }
  return null;
}

/** A human-readable key error message (does not contain the key). */
export function authMessage(status, { opencodeAvailable = false, provider = 'API' } = {}) {
  const what = status === 403
    ? `The ${provider} key is not allowed to use this model (error 403).`
    : `The ${provider} key is invalid or has been revoked (error 401).`;
  const fix = opencodeAvailable
    ? ' OpenCode is available on this machine: choose "Scene builder: OpenCode" and rebuild, or open "Machine check" to paste a new key.'
    : ' Open "Machine check" to paste a new key, or install OpenCode to build without a key.';
  return what + fix;
}

export async function runApi(job, dir, prompt, log, saveUsage = () => {}) {
  if (!llmReady()) return { ok: false, error: 'AI via API is not configured (key / provider). Open "Machine check" to choose a provider, or choose Scene builder: OpenCode.' };
  const llm = createLLM({ maxRetries: 2 }); // keep this run's client + key (changing the key mid-job does not mistakenly mark the new key)
  // cost: official Anthropic uses the price table; other providers only when the user entered a price, otherwise null = "unknown"
  const usage = { calls: [], inputTokens: 0, outputTokens: 0, costUSD: 0, ...(llm.official ? {} : { provider: llm.label }) };
  const record = (model, purpose, u) => {
    const c = llm.cost(model, u);
    usage.calls.push({ model, purpose, input_tokens: u.input_tokens, output_tokens: u.output_tokens,
      cache_read_input_tokens: u.cache_read_input_tokens || 0, cache_creation_input_tokens: u.cache_creation_input_tokens || 0, costUSD: c === null ? null : +c.toFixed(5) });
    usage.inputTokens += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    usage.outputTokens += u.output_tokens || 0;
    usage.costUSD = c === null || usage.costUSD === null ? null : +(usage.costUSD + c).toFixed(5);
    saveUsage(usage);
    const money = c === null ? 'cost unknown' : `≈ $${c.toFixed(4)} (total $${usage.costUSD.toFixed(4)})`;
    log(`api ${purpose}: ${llm.official ? '' : llm.label + ' · '}${model} in ${u.input_tokens}+${u.cache_read_input_tokens || 0}c out ${u.output_tokens} ${money}`);
  };
  const call = async (model, purpose, content, maxTokens = 64000) => {
    const msg = await llm.message({ model, maxTokens, content, stream: true });
    record(model, purpose, msg.usage);
    if (msg.stop_reason === 'refusal') throw new Error(`${model} refused (${msg.stop_details?.category || 'unknown'})`);
    if (msg.stop_reason === 'max_tokens') log(`api ${purpose}: hit max_tokens, output may be truncated`);
    return textOf(msg);
  };

  const refSheet = path.join(dir, 'ref-sheet.jpg');
  const hasRef = fs.existsSync(refSheet);
  const sceneDir = path.join(dir, 'scene');
  const writeScene = (html) => {
    fs.mkdirSync(sceneDir, { recursive: true });
    fs.writeFileSync(path.join(sceneDir, 'index.html'), html);
    syncLib(sceneDir);
    return lintScene(sceneDir, { restricted: !!job.restricted });
  };

  try {
    // ---- 1. generate scene ----
    const genModel = llm.official ? job.model?.id || config.genModel() : llm.models.gen;
    log(`api: generating scene with ${genModel}`);
    const genContent = [...(hasRef ? [img(refSheet)] : []), { type: 'text', text: prompt + API_NOTE }];
    let text = await call(genModel, 'generate scene', genContent);
    const brief = block(text, 'json');
    if (brief) fs.writeFileSync(path.join(dir, 'brief.json'), brief);
    let html = block(text, 'html');
    if (!html) return { ok: false, error: 'GEN_MODEL did not return a ```html block' };
    let lint = writeScene(html);
    if (lint.errors.length) { // one round of fixing static-check errors
      log('api: static check failed -> asking for a fix: ' + lint.errors.join('; '));
      text = await call(genModel, 'fix static-check errors', [{ type: 'text', text: prompt + API_NOTE + '\n\n---\n# The version you just wrote was rejected by the engine\nErrors:\n- ' + lint.errors.join('\n- ') + '\n\nPrevious version:\n```html\n' + html + '\n```\nReturn the brief (```json) and the WHOLE fixed html (```html).' }]);
      html = block(text, 'html') || html;
      lint = writeScene(html);
      if (lint.errors.length) return { ok: false, error: 'the scene still fails the static check: ' + lint.errors.join('; ') };
    }

    // ---- 2. review using preview images, at most 2 rounds ----
    const reviewModel = llm.official ? config.reviewModel() : llm.models.review;
    const rounds = config.maxReviewRounds();
    for (let round = 1; round <= rounds; round++) {
      const pv = await preview(sceneDir, path.join(dir, 'preview.jpg'), log, { restricted: !!job.restricted });
      if (!pv.ok) {
        log(`api: preview failed on round ${round}: ${pv.errors.join('; ')}`);
      }
      const content = [
        { type: 'text', text: 'IMAGE 1: preview.jpg — 4×4 grid of frames of the scene just built.' },
        ...(pv.ok ? [img(path.join(dir, 'preview.jpg'))] : []),
        ...(hasRef ? [{ type: 'text', text: 'IMAGE 2: ref-sheet.jpg — 4×4 grid of the original template video.' }, img(refSheet)] : []),
        { type: 'text', text: prompt + `

---
# Your job now: REVIEW (round ${round}/${rounds})
Current scene (scene/index.html):
\`\`\`html
${html}
\`\`\`
${pv.ok ? '' : 'The preview FAILED, errors: ' + pv.errors.join('; ') + '\n'}
Compare IMAGE 1 with IMAGE 2 and the guidance. Answer each §12 "Self-check" question (yes/no) + check: ${screenTextCheck(screenLang(job))}, no overlap, numbers match the brief, no elements off frame, same feel as the template.
- If every answer is "yes" and there is no clear error: write the checklist then the last line exactly: KẾT LUẬN: OK
- If there are errors: write a short checklist, then return the WHOLE fixed index.html in 1 \`\`\`html block. Keep the AUTHORING contract (VideoScene.define, ./lib, no network calls).` },
      ];
      const r = await call(reviewModel, `review round ${round}`, content);
      const fixed = block(r, 'html');
      const verdict = r.split('\n').filter((l) => /KẾT LUẬN/i.test(l)).pop() || '';
      log(`api: review round ${round}: ${fixed ? 'has a fix' : verdict || 'no fix'}`);
      fs.writeFileSync(path.join(dir, `review-${round}.md`), r.replace(/```html[\s\S]*?```/i, '```html\n(… html written to scene/index.html …)\n```'));
      if (!fixed || /KẾT LUẬN:\s*OK/i.test(r) && !fixed) break;
      const l2 = writeScene(fixed);
      if (l2.errors.length) {
        log('api: the fix fails the static check, keeping the previous version: ' + l2.errors.join('; '));
        writeScene(html);
        break;
      }
      html = fixed;
    }
    return { ok: true, usage };
  } catch (e) {
    if (isAuthError(e)) { // llm.mjs already recorded the rejected key (so the machine check reports it correctly)
      return { ok: false, authError: true, status: e.status, provider: llm.label, error: authMessage(e.status, { provider: llm.label }), usage };
    }
    return { ok: false, error: errText(e), usage };
  }
}

// Calls the LLM for text in the Edit part where no tools are needed: API (the provider selected in "Machine check") when configured,
// otherwise OpenCode headless (callOpencode, like the cutting/graphics steps). Same selection rules as generator/rewrite.mjs resolveRewriteEngine.
//   LONG_LLM=auto|api|cli (auto by default) · LONG_MODEL=<model id> (default: the provider's "gen" model)
// Returns {text, usage:{inputTokens, outputTokens}, costUSD|null, engine, model}.
import { createHash } from 'node:crypto';
import { llmReady, createLLM, textOf, providerConfig } from '../generator/llm.mjs';
import { findOpencode } from '../generator/opencode.mjs';
import { MODEL_IDS } from '../generator/config.mjs';
import { callOpencode } from './planner.mjs';

export function textEngine(want = process.env.LONG_LLM || 'auto') {
  if (want === 'api') return llmReady() ? 'api' : null;
  if (want === 'cli') return findOpencode() ? 'cli' : null;
  if (llmReady()) return 'api';
  if (findOpencode()) return 'cli';
  return null;
}

const authErr = (e) => e?.status === 401 || e?.status === 403 || /40[13]|authentication_error|invalid x-api-key|permission_error/i.test(String(e?.message || ''));
// a bad API key (401/403) → use OpenCode for a while, no more calls with the bad key. Expires after 10 minutes or when the user
// saves/changes the key, provider or base URL (the config fingerprint changes). Only a hash is kept, never the key.
export const API_BROKEN_TTL = 10 * 60 * 1000;
let apiBroken = null; // { at, fp }
const cfgPrint = () => { try { const c = providerConfig(); return createHash('sha256').update(`${c.id}|${c.baseURL}|${c.key}`).digest('hex').slice(0, 16); } catch { return ''; } };
/** Is the API key currently considered broken (not expired, same config)? */
export function apiBrokenNow(now = Date.now()) {
  if (!apiBroken) return false;
  if (now - apiBroken.at > API_BROKEN_TTL || apiBroken.fp !== cfgPrint()) { apiBroken = null; return false; }
  return true;
}
export function markApiBroken(at = Date.now()) { apiBroken = { at, fp: cfgPrint() }; }
export function resetApiBroken() { apiBroken = null; }

/** The result also gets fallback: true when the API was intended but OpenCode had to take over (engine = 'cli'). */
export async function callText(prompt, opts = {}) {
  const want = process.env.LONG_LLM || 'auto';
  if (want === 'auto' && apiBrokenNow() && findOpencode()) return { ...(await callTextWith('cli', prompt, opts)), fallback: true };
  const engine = textEngine(want);
  try { return await callTextWith(engine, prompt, opts); } catch (e) {
    // auto: bad/expired API key but OpenCode is installed → switch to the CLI (like Edit), logged so the user knows to fix the key
    if (engine !== 'api' || want !== 'auto' || !authErr(e) || !findOpencode()) throw e;
    markApiBroken();
    (opts.log || (() => {}))(`API key rejected (${String(e.message).slice(0, 80)}) → using OpenCode`);
    return { ...(await callTextWith('cli', prompt, opts)), fallback: true };
  }
}

async function callTextWith(engine, prompt, { log = () => {}, maxTokens = 6000, timeoutMs = 6 * 60 * 1000 } = {}) {
  if (!engine) throw new Error('AI is not configured: open "Machine check" to pick a provider, or install OpenCode (command opencode)');
  if (engine === 'cli') {
    const model = process.env.LONG_MODEL || process.env.OPENCODE_MODEL || undefined;
    const r = await callOpencode(prompt, { model, log });
    const u = r.usage || {};
    return { text: r.text, engine, model: model || 'opencode', costUSD: r.costUSD ?? null,
      usage: { inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens || 0 } };
  }
  const llm = createLLM({ maxRetries: 1, timeoutMs });
  const model = process.env.LONG_MODEL || (llm.official ? MODEL_IDS.sonnet : llm.models.gen);
  log(`LLM (API ${llm.label}): ${model}`);
  const msg = await llm.message({ model, maxTokens, content: prompt });
  if (msg.stop_reason === 'refusal') throw new Error(`${model} refused to answer`);
  const u = msg.usage || {};
  const c = llm.cost(model, u);
  return { text: textOf(msg), engine, model, costUSD: c === null ? null : +c.toFixed(5),
    usage: { inputTokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), outputTokens: u.output_tokens || 0 } };
}

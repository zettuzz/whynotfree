// Run the Lumfin test batch through the Anthropic API (key in .env).
//  - Template already "rendered" → skip.
//  - Template "coded" (scene exists) → render only (no API cost).
//  - Template with nothing yet → Haiku writes the script (if missing) → api-mode job (Haiku builds the scene, Opus reviews 2 rounds) → render.
// Usage: node tools/batch-lumfin.mjs [--budget 40] [--concurrency 3] [--only 001,002]
import fs from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { config, costOf } from '../generator/config.mjs';
import { createJob, runJob, renderJob, readJob, loadCatalog, jobDir } from '../generator/jobs.mjs';

const ROOT = config.root;
const T = path.join(ROOT, 'tests', 'lumfin');
const RES = path.join(T, 'results');
const SCR = path.join(T, 'scripts');
const STATE = path.join(T, 'batch-state.json');
fs.mkdirSync(RES, { recursive: true });
fs.mkdirSync(SCR, { recursive: true });

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BUDGET = Number(arg('budget', 40));
const CONC = Number(arg('concurrency', 3));
const ONLY = arg('only', '') ? arg('only').split(',') : null;

const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { spentUSD: 0, jobs: {} };
const saveState = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
const log = (...a) => console.log(new Date().toTimeString().slice(0, 8), ...a);
const readRes = (id) => { try { return JSON.parse(fs.readFileSync(path.join(RES, id + '.json'), 'utf8')); } catch { return null; } };
const writeRes = (id, d) => fs.writeFileSync(path.join(RES, id + '.json'), JSON.stringify({ ...(readRes(id) || {}), ...d }, null, 1));

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 3 });

const LUMFIN = `Lumfin is a personal money-management app for young Vietnamese people: track daily spending, set budgets, save towards goals, learn money skills through short lessons. Voice: direct, friendly, a bit funny.`;

async function writeScript(id, guidance, category) {
  const kind = category === 'ads'
    ? 'An ad for the Lumfin app (one feature/benefit + the CTA "Download Lumfin for free"). Keep the visual style of the template, change the subject to something money-related (piggy bank, wallet, bills, spending notebook...).'
    : 'A short story / tip / money calculation, ending with "Lumfin – <short closing line>".';
  const msg = await client.messages.create({
    model: config.genModel(), max_tokens: 1500,
    messages: [{ role: 'user', content: `${LUMFIN}

Write a script for 1 8-second vertical video following the template below. ${kind}
Rules: 3–6 Vietnamese sentences with full diacritics; fits section 2 "Fits which content"; on-screen text within the character limits of each slot in section 3; round, computable numbers, correct arithmetic; no promised returns, no fake statistics presented as real (if a rate is needed, write "assumed"). Return only the script, no explanation.

SAMPLE GUIDANCE ${id}:
${guidance.split(/\n## 4\./)[0]}` }],
  });
  const c = costOf(config.genModel(), msg.usage);
  state.spentUSD += c;
  return { text: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(), cost: c };
}

async function doOne(t) {
  const id = t.id;
  const r = readRes(id);
  if (r?.stage === 'rendered') return;
  // scene already exists → render only
  if (r?.jobId && fs.existsSync(path.join(jobDir(r.jobId), 'scene', 'index.html'))) {
    log(id, 'render existing scene', r.jobId);
    const j = await renderJob(r.jobId);
    writeRes(id, { stage: j.status === 'done' ? 'rendered' : 'render_failed', error: j.error });
    log(id, j.status, j.error || '');
    return;
  }
  if (state.spentUSD >= BUDGET) { log(id, 'skip: budget reached', BUDGET); return; }
  const guidance = fs.readFileSync(path.join(ROOT, 'templates', 'guidance', id + '.md'), 'utf8');
  const sf = path.join(SCR, id + '.txt');
  let scriptCost = 0;
  if (!fs.existsSync(sf)) {
    const s = await writeScript(id, guidance, t.category);
    fs.writeFileSync(sf, s.text);
    scriptCost = s.cost;
  }
  const job = createJob({ templateId: id, content: fs.readFileSync(sf, 'utf8'), mode: 'api', source: 'batch-lumfin' });
  state.jobs[id] = job.id; saveState();
  writeRes(id, { id, jobId: job.id, stage: 'generating' });
  log(id, 'job', job.id);
  const done = await runJob(job.id);
  const cost = (done.usage?.costUSD || 0) + scriptCost;
  state.spentUSD += done.usage?.costUSD || 0; saveState();
  writeRes(id, { stage: done.status === 'done' ? 'rendered' : 'failed', engine: 'api', costUSD: +cost.toFixed(4), error: done.error });
  log(id, done.status, `$${cost.toFixed(3)}`, `total $${state.spentUSD.toFixed(2)}`, done.error || '');
}

const queue = loadCatalog().filter((t) => !ONLY || ONLY.includes(t.id));
log(`batch of ${queue.length} templates, budget $${BUDGET}, spent $${state.spentUSD.toFixed(2)}, concurrency ${CONC}`);
let i = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  while (i < queue.length) {
    const t = queue[i++];
    try { await doOne(t); } catch (e) { log(t.id, 'ERROR', e.message); writeRes(t.id, { id: t.id, stage: 'failed', error: e.message }); }
  }
}));
log(`DONE. Estimated total spent $${state.spentUSD.toFixed(2)}`);

// Viết lại nội dung người dùng thành kịch bản hợp với 1 mẫu + thời lượng.
// Dùng chung cho REST (POST /api/rewrite), CLI (node cli.mjs rewrite) và MCP (rewrite_script).
// Engine: api (nhà cung cấp đang chọn, REWRITE_MODEL) → opencode (OpenCode headless) → lỗi "chưa cấu hình AI".
// Không bao giờ ghi khoá API ra log/file.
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

/** Lấy frontmatter title + các mục §1, §2, §3, §10 của guidance (bỏ phần còn lại để prompt gọn). lang 'en' → bản Anh nếu mẫu gốc có. */
export function guidanceForRewrite(id, lang = 'vi') {
  const g = readGuidanceLang(id, lang);
  if (g === null) throw new Error(`Mẫu ${id} chưa có guidance`);
  const md = g.md;
  const title = (/^title:\s*(.+)$/m.exec(md) || [])[1]?.trim() || '';
  const narration = /^narration:\s*true/m.test(md);
  const parts = md.split(/^(?=## )/m);
  const keep = parts.filter((p) => /^## (1|2|3|10)\.\s/.test(p)).map((p) => p.trim());
  return { title, narration, lang: g.lang, text: keep.join('\n\n') };
}

export function buildRewritePrompt({ templateId, content, durationS, guidanceLang = 'auto' }) {
  const lang = detectLang(content); // kịch bản = chữ trên màn → cùng ngôn ngữ nội dung người dùng
  const pref = normGuidanceLang(guidanceLang); // bản guidance đọc: auto = theo nội dung | vi | en
  const g = guidanceForRewrite(templateId, pref === 'auto' ? lang : pref);
  const D = durationS;
  const scenes = D > 12 ? Math.max(2, Math.round(D / 8)) : 1;
  const shape = scenes > 1
    ? `Video dài ${fmtDuration(D)} (${D} giây): chia kịch bản thành khoảng ${scenes} cảnh nối nhau, mỗi cảnh 6–10 giây, theo §10 của guidance. Mỗi cảnh ghi 1 dòng "Cảnh k (từ–đến giây):" rồi giá trị từng ô nội dung §3 cho cảnh đó. Phần tử xuyên suốt (tên kênh, nhãn…) ghi 1 lần ở đầu. CTA chỉ ở cảnh cuối.`
    : `Video ${D} giây = 1 màn. Ghi giá trị từng ô nội dung §3, mỗi ô 1 dòng "tên_ô: giá trị".`;
  return `Mày là biên kịch video dọc ngắn. Viết lại NỘI DUNG NGƯỜI DÙNG dưới đây thành kịch bản dùng được ngay cho mẫu ${templateId} "${g.title}".

## Luật (bắt buộc)
- Giữ đúng ý chính, MỌI con số, tên thương hiệu/kênh và CTA người dùng đưa. Không đổi số, không thêm số liệu thật (giá, lãi suất, thống kê) mà người dùng không đưa. Cần phép tính thì tính từ số người dùng đưa và ghi rõ "giả định" nếu phải tự đặt.
- Tên thương hiệu, sản phẩm, kênh người dùng nêu phải còn nguyên ở ít nhất 1 ô (ô quá ngắn thì đặt vào ô khác hợp hơn, không bỏ hẳn).
- ${lang === 'en' ? `Nội dung là tiếng Anh: viết kịch bản bằng TIẾNG ANH tự nhiên, câu ngắn, hợp giọng mẫu; không dịch sang tiếng Việt${g.lang === 'vi' ? ' (guidance dưới chưa có bản tiếng Anh: nhãn/ví dụ tiếng Việt trong đó chỉ để hiểu định dạng ô, đổi sang cụm tiếng Anh tương đương)' : ''}. Tên ô giữ đúng như §3. Phần <ghi_chu> viết tiếng Việt.` : `Viết tiếng Việt đủ dấu, câu ngắn, hợp giọng mẫu.${g.lang === 'en' ? ' Guidance dưới là bản tiếng Anh chỉ để hiểu định dạng ô: giá trị các ô vẫn viết tiếng Việt, tên ô giữ đúng như §3.' : ''}`}
- Bám §3 "Ô nội dung": đúng tên ô, đúng giới hạn ký tự/in hoa của từng ô; ô bắt buộc phải có. Nội dung thiếu ô bắt buộc thì tự đặt hợp lý theo chính nội dung đó và nói trong phần ghi chú.
- KHÔNG chép chữ ở cột "Ví dụ" của §3 hay ví dụ nào trong guidance: chúng chỉ để hiểu định dạng.
- Nội dung không hợp mẫu (xem §2 "Không hợp") thì vẫn viết bản gần nhất có thể và nói rõ trong ghi chú.
- ${shape}${g.narration ? '\n- Mẫu có lời đọc: thêm dòng "loi_doc:" cho từng cảnh, câu ngắn, đọc xong trong thời lượng cảnh.' : ''}

## Trả lời ĐÚNG dạng này, không thêm gì khác
<kich_ban>
(kịch bản: các dòng "tên_ô: giá trị" theo §3${scenes > 1 ? ', nhóm theo cảnh' : ''})
</kich_ban>
<ghi_chu>
(1–4 gạch đầu dòng ngắn, không xưng "tôi": chỗ đã rút gọn, ô tự đặt, giả định, chỗ nội dung không hợp mẫu)
</ghi_chu>

## Nội dung người dùng (nguyên văn)
"""
${content}
"""

${resolveTemplate(templateId)?.source === 'builtin' ? `## Guidance mẫu ${templateId} (§1–§3, §10)
${g.text}` : wrapUntrusted(g.text, crypto.randomBytes(8).toString('hex'), `Guidance mẫu ${templateId} (§1–§3, §10)`)}
`;
}

/** Tách <kich_ban> và <ghi_chu> từ câu trả lời. */
export function parseRewrite(text) {
  const tag = (n) => (new RegExp(`<${n}>\\s*([\\s\\S]*?)\\s*</${n}>`, 'i').exec(text) || [])[1];
  const script = tag('kich_ban') ?? (/<kich_ban>\s*([\s\S]*)$/i.exec(text) || [])[1]?.trim();
  return { script: script?.trim() || '', notes: tag('ghi_chu')?.trim() || '' };
}

function validate(input) {
  const t = resolveTemplate(String(input.templateId || '').trim());
  if (!t) throw new Error(`Không có mẫu ${String(input.templateId || '').trim()}`);
  const templateId = t.ref;
  if (!t.file) throw new Error(`Mẫu ${templateId} chưa có guidance`);
  const content = String(input.content || '').trim();
  if (content.length < 10) throw new Error('Nội dung quá ngắn để viết lại (tối thiểu 10 ký tự)');
  if (content.length > REWRITE_MAX_CHARS) throw new Error(`Nội dung quá dài (tối đa ${REWRITE_MAX_CHARS} ký tự)`);
  return { templateId, content, durationS: parseDuration(input.durationS), guidanceLang: normGuidanceLang(input.guidanceLang) };
}

/** auto → api (nhà cung cấp đã cấu hình đủ) → opencode (có lệnh opencode) → null (chưa cấu hình). */
export function resolveRewriteEngine(engine = process.env.REWRITE_ENGINE || 'auto') {
  if (!REWRITE_ENGINES.includes(engine)) throw new Error(`engine không hợp lệ: ${engine} (auto|api|opencode)`);
  if (engine === 'api') return llmReady() ? 'api' : null;
  if (engine === 'opencode') return findOpencode() ? 'opencode' : null;
  if (llmReady()) return 'api';
  if (findOpencode()) return 'opencode';
  return null;
}

const NO_AI = 'Chưa cấu hình AI: mở "Kiểm tra máy" để chọn nhà cung cấp API (FreeLLMAPI…), hoặc cài OpenCode (lệnh opencode / OPENCODE_BIN).';

async function viaApi(prompt) {
  const llm = createLLM({ maxRetries: 1, timeoutMs: REWRITE_TIMEOUT_MS });
  const model = llm.models.rewrite; // model "viết lại" trong cài đặt nhà cung cấp (mặc định = model dựng cảnh)
  const msg = await llm.message({ model, maxTokens: 4000, content: prompt }); // 401/403: llm.mjs ghi nhận để Kiểm tra máy báo đúng ngay
  if (msg.stop_reason === 'refusal') throw new Error(`${model} từ chối viết lại`);
  const text = textOf(msg);
  const u = msg.usage || {};
  const c = llm.cost(model, u);
  return { text, usage: { model, ...(llm.official ? {} : { provider: llm.label }), inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0, costUSD: c === null ? null : +c.toFixed(5) } };
}

/** OpenCode headless trong thư mục trống riêng: không đọc cấu hình dự án nào, chỉ lấy câu trả lời. */
async function viaOpencode(prompt) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lumreels-rewrite-'));
  try {
    const r = await runOpencode(cwd, prompt, () => {}, { timeoutMs: REWRITE_TIMEOUT_MS, model: process.env.REWRITE_OPENCODE_MODEL || process.env.OPENCODE_MODEL || undefined });
    if (!r.ok) throw new Error(r.error);
    return { text: String(r.result || ''), usage: { model: 'opencode', inputTokens: 0, outputTokens: 0, costUSD: null } };
  } finally {
    fs.rm(cwd, { recursive: true, force: true }, () => {});
  }
}

/**
 * Viết lại kịch bản. input = {templateId, content, durationS?, engine?: auto|api|opencode}
 * Trả {script, notes, engine, usage, templateId, durationS}. Lỗi → throw Error (thông báo tiếng Việt).
 * auto: api lỗi xác thực (401/403) hoặc lỗi tạm thời (5xx, 429, mạng, timeout) mà máy có OpenCode → thử opencode, ghi lại trong fallbackFrom.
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
        ? `api lỗi ${e.status} (khoá API không hợp lệ)`
        : `api lỗi ${e.status ?? e.code ?? '?'} (nhà cung cấp đang lỗi)`;
      used = 'opencode';
      r = await viaOpencode(prompt);
    } else if (engine === 'api') {
      throw new Error(errText(e));
    } else throw e;
  }
  const { script, notes } = parseRewrite(r.text);
  if (!script) throw new Error('AI không trả kịch bản đúng dạng <kich_ban>…</kich_ban>. Bấm lại thử.');
  return { script, notes, engine: used, ...(fallbackFrom ? { fallbackFrom } : {}), usage: r.usage, templateId: v.templateId, durationS: v.durationS };
}

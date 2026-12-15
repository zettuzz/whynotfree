// Audio options for a job (shared by CLI / REST / MCP / UI):
//   audio: { music: <style>|"auto"|"none", voice: <voice name>|"auto"|"none", sfx: true|false }
// "auto" = let the AI choose from the §9 guidance and write scene/audio.json. At mix time the fixed options override audio.json.
import { MUSIC_STYLES, MUSIC_LIST } from './music.mjs';
import { DEFAULT_VOICE, DEFAULT_VOICE_EN, DEFAULT_VOICE_FIL, voiceLang, detectLang, isKokoroVoice, isPiperVoice, edgeVoiceFor } from './voice.mjs';
import { isCloneVoice, readClone, listClones } from './voice-store.mjs';
import { resolvePython, pythonLabel } from './python.mjs';

// NOTE: `gender` / `region` / `style` are shown verbatim in the UI (server/public/audio-panel.js), so they stay
// in the product language (Vietnamese) — only comments, logs and errors in this file are English.
/** VieNeu v3 Turbo presets. */
export const VIENEU_VOICES = [
  ['Hải Đăng', 'nam', 'Bắc', 'tự nhiên (mặc định)'], ['Thiện Minh', 'nam', 'Bắc', 'kể chuyện, trầm'], ['Xuân Vĩnh', 'nam', 'Bắc', 'tự nhiên'],
  ['Quốc Tuấn', 'nam', 'Bắc', 'tự nhiên'], ['Phạm Tuyên', 'nam', 'Bắc', 'tự nhiên'], ['Adam bựa', 'nam', 'Bắc', 'lầy'],
  ['Minh Đức', 'nam', 'Bắc', 'tin tức'], ['Thanh Bình', 'nam', 'Bắc', 'kể chuyện'], ['Quang Sơn', 'nam', 'Trung', 'tự nhiên'],
  ['Thái Sơn', 'nam', 'Nam', 'kể chuyện'], ['Đức Trí', 'nam', 'Nam', 'đọc truyện'],
  ['Trúc Ly', 'nữ', 'Bắc', 'tự nhiên'], ['Ngọc Huyền', 'nữ', 'Bắc', 'tự nhiên'], ['Đoan Trang', 'nữ', 'Bắc', 'tự nhiên'],
  ['Mai Anh', 'nữ', 'Bắc', 'tin tức'], ['Ngọc Linh', 'nữ', 'Bắc', 'kể chuyện'], ['Quỳnh Anh', 'nữ', 'Bắc', 'đọc truyện'],
  ['Ngọc Trân', 'nữ', 'Trung', 'tự nhiên'], ['Thùy Dung', 'nữ', 'Nam', 'tin tức'], ['Mỹ Duyên', 'nữ', 'Nam', 'đọc truyện'],
].map(([name, gender, region, style]) => ({ id: name, name, gender, region, style, engine: 'vieneu', lang: 'vi' }));
/** Kokoro-82M English voices (on-device). Listened to and re-checked with whisper (see docs/CHI-TIET.md, Audio section). */
export const KOKORO_VOICES = [
  ['af_heart', 'Heart', 'nữ', 'US', 'ấm, tự nhiên (mặc định)'], ['af_bella', 'Bella', 'nữ', 'US', 'sáng, nhiều cảm xúc'],
  ['am_michael', 'Michael', 'nam', 'US', 'trầm, điềm đạm'], ['am_fenrir', 'Fenrir', 'nam', 'US', 'khoẻ, dứt khoát'],
  ['bf_emma', 'Emma', 'nữ', 'UK', 'nhẹ nhàng, rõ chữ'], ['bm_george', 'George', 'nam', 'UK', 'trầm, kể chuyện'],
].map(([id, n, gender, region, style]) => ({ id, name: `${n} (${region}, ${gender})`, gender, region, style, engine: 'kokoro', lang: 'en' }));
/** Piper voices (VITS ONNX, CPU-only - the light option for low-end machines). */
export const PIPER_VOICES = [
  ['tl_PH-filipino-medium', 'Filipino', 'nữ', 'PH', 'Piper, runs on CPU'],
].map(([id, n, gender, region, style]) => ({ id, name: `${n} (${region}, ${gender})`, gender, region, style, engine: 'piper', lang: 'fil' }));
export const EDGE_VOICES = [
  { id: 'edge:en-US-AvaMultilingualNeural', name: 'Ava (US, nữ, edge-tts)', gender: 'nữ', region: 'US', style: 'cần mạng', engine: 'edge', lang: 'en' },
  { id: 'edge:en-US-AndrewNeural', name: 'Andrew (US, nam, edge-tts)', gender: 'nam', region: 'US', style: 'cần mạng', engine: 'edge', lang: 'en' },
  { id: 'edge:en-GB-SoniaNeural', name: 'Sonia (UK, nữ, edge-tts)', gender: 'nữ', region: 'UK', style: 'cần mạng', engine: 'edge', lang: 'en' },
  { id: 'edge:en-GB-RyanNeural', name: 'Ryan (UK, nam, edge-tts)', gender: 'nam', region: 'UK', style: 'cần mạng', engine: 'edge', lang: 'en' },
  { id: 'edge:fil-PH-BlessicaNeural', name: 'Blessica (PH, nữ, edge-tts)', gender: 'nữ', region: 'PH', style: 'needs network', engine: 'edge', lang: 'fil' },
  { id: 'edge:fil-PH-AngeloNeural', name: 'Angelo (PH, nam, edge-tts)', gender: 'nam', region: 'PH', style: 'needs network', engine: 'edge', lang: 'fil' },
];
export const VOICE_SAMPLE_TEXT = 'Xin chào, đây là giọng đọc thử của Lumfin.';
export const VOICE_SAMPLE_TEXT_EN = 'Hi there, this is a voice sample from Lumfin. Save twelve percent more every month.';
export const VOICE_SAMPLE_TEXT_FIL = 'Kumusta! Ito ang sample ng boses. Save twelve percent more every month.';
/** Sample sentence matching the language of a voice. */
export const sampleTextFor = (voice) => {
  const lang = voiceLang(voice);
  return lang === 'en' ? VOICE_SAMPLE_TEXT_EN : lang === 'fil' ? VOICE_SAMPLE_TEXT_FIL : VOICE_SAMPLE_TEXT;
};
export { voiceLang, detectLang };

let tools = null;
/**
 * What the chosen interpreter can do: { vieneu, kokoro, piper, edge, python }. Probed once per process (one spawn per
 * candidate interpreter, see ./python.mjs) and cached, so a missing TTS package never aborts a render later on.
 */
export function ttsAvailable(refresh = false) {
  const py = resolvePython({ refresh });
  if (!tools || refresh) {
    const m = py.mods || {};
    tools = { vieneu: !!m.vieneu, kokoro: !!m.kokoro && !!m.soundfile, piper: !!m.piper, edge: !!m.edge_tts, python: pythonLabel(py) };
  }
  return tools;
}

/** Default voice for a language ('vi' | 'en' | 'fil'). */
export const defaultVoiceFor = (lang) => (lang === 'en' ? DEFAULT_VOICE_EN : lang === 'fil' ? DEFAULT_VOICE_FIL : DEFAULT_VOICE);

/** { engine, speaker, lang } for a voice value. Missing local engines on this machine → edge-tts, same language and gender. */
export function voiceEngine(voice) {
  const lang = voiceLang(voice);
  // cloned voice (vc-…): only VieNeu can read it, and only in Vietnamese (Kokoro cannot clone voices)
  if (isCloneVoice(voice)) return ttsAvailable().vieneu ? { engine: 'vieneu', speaker: voice, lang: 'vi', clone: true } : { engine: 'edge', speaker: edgeVoiceFor(voice), lang: 'vi' };
  if (String(voice).startsWith('edge:')) return { engine: 'edge', speaker: voice.slice(5), lang };
  if (/^[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(voice)) return { engine: 'edge', speaker: voice, lang };
  if (isKokoroVoice(voice)) return ttsAvailable().kokoro ? { engine: 'kokoro', speaker: voice, lang } : { engine: 'edge', speaker: edgeVoiceFor(voice), lang };
  if (isPiperVoice(voice)) return ttsAvailable().piper ? { engine: 'piper', speaker: voice, lang } : { engine: 'edge', speaker: edgeVoiceFor(voice), lang };
  if (!ttsAvailable().vieneu) {
    const v = VIENEU_VOICES.find((x) => x.id === voice);
    return { engine: 'edge', speaker: v?.gender === 'nữ' ? 'vi-VN-HoaiMyNeural' : 'vi-VN-NamMinhNeural', lang };
  }
  return { engine: 'vieneu', speaker: voice, lang };
}

/** Normalise + validate the options. Missing fields → auto / auto / true. */
export function normalizeAudioPrefs(a) {
  if (a === undefined || a === null || a === '') return { music: 'auto', voice: 'auto', sfx: true };
  if (typeof a !== 'object') throw new Error('audio must be an object { music, voice, sfx }');
  const music = String(a.music ?? 'auto').trim() || 'auto';
  if (!['auto', 'none', ...MUSIC_STYLES].includes(music)) throw new Error(`audio.music "${music}" is not available (auto | none | ${MUSIC_STYLES.join(' | ')})`);
  const voice = String(a.voice ?? 'auto').trim() || 'auto';
  if (isCloneVoice(voice)) {
    const c = readClone(voice);
    if (!c) throw new Error(`audio.voice "${voice}": this cloned voice does not exist (deleted?). See: node cli.mjs voices`);
    if (c.status !== 'ready') throw new Error(`audio.voice "${voice}" (${c.name}): cloned voice is not ready (${c.status})`);
    const sfx = a.sfx === undefined ? true : !(a.sfx === false || a.sfx === 'false' || a.sfx === 0 || a.sfx === '0');
    return { music, voice, sfx };
  }
  const known = ['auto', 'none', ...VIENEU_VOICES.map((v) => v.id), ...KOKORO_VOICES.map((v) => v.id), ...PIPER_VOICES.map((v) => v.id), ...EDGE_VOICES.map((v) => v.id)];
  // anything outside the list is still accepted: other Kokoro/Piper voices and any edge-tts voice shaped edge:xx-XX-…Neural
  if (!known.includes(voice) && !isKokoroVoice(voice) && !isPiperVoice(voice) && !/^edge:[a-z]{2}-[A-Z]{2}-\w+Neural$/.test(voice)) {
    throw new Error(`audio.voice "${voice}" is not available (auto | none | voice name: ${[...VIENEU_VOICES, ...KOKORO_VOICES].map((v) => v.id).join(', ')})`);
  }
  const sfx = a.sfx === undefined ? true : !(a.sfx === false || a.sfx === 'false' || a.sfx === 0 || a.sfx === '0');
  return { music, voice, sfx };
}

/** Guess the music style from the §9 "Audio" section of the guidance (used when the AI did not write audio.json). */
export function styleFromGuidance(md = '') {
  const s = (String(md).match(/##\s*9\.[^\n]*\n([\s\S]*?)(\n##\s|$)/) || [, String(md)])[1].toLowerCase();
  if (/8-?bit|chiptune|pixel|game cũ/.test(s)) return 'retro-8bit';
  if (/trailer|dàn dây|trống trận|hùng tráng|điện ảnh|epic|orchestr/.test(s)) return 'epic';
  if (/căng|hồi hộp|drone|bí ẩn|rùng|kinh dị|thriller|suspense/.test(s)) return 'tense';
  if (/lo-?fi|piano|ấm|nhẹ nhàng|chill|thư giãn|acoustic/.test(s)) return 'chill';
  if (/vui nhộn|tung tăng|marimba|hoạt hình|ukulele|trẻ con|hài|playful|xylophone/.test(s)) return 'playful';
  return 'upbeat';
}

/**
 * Apply the options onto the audio.json spec (spec may be null = the AI wrote none). Returns the new spec, or null
 * when there is nothing to mix. prefs.fallbackStyle: style used when music is "auto" and the spec has no music.
 */
export function applyAudioPrefs(spec, prefs) {
  if (!prefs) return spec;
  const p = normalizeAudioPrefs(prefs);
  const out = spec ? JSON.parse(JSON.stringify(spec)) : { music: null, sfx: [], voice: null };
  if (p.music === 'none') out.music = null;
  else if (p.music !== 'auto') out.music = { ...(out.music || {}), style: p.music };
  else if (!out.music && !spec && prefs.fallbackStyle) out.music = { style: prefs.fallbackStyle };
  if (!p.sfx) out.sfx = [];
  if (p.voice === 'none') out.voice = null;
  else if (p.voice !== 'auto' && out.voice?.lines?.length) {
    const ve = voiceEngine(p.voice);
    out.voice = { ...out.voice, speaker: ve.speaker, engine: ve.engine };
  }
  if (!out.music && !(out.sfx || []).length && !out.voice?.lines?.length) return null;
  return out;
}

/** Ready cloned voices → voice menu entries (group "mine", Vietnamese, read by VieNeu). */
export function cloneVoices() {
  return listClones().filter((c) => c.status === 'ready').map((c) => ({ id: c.id, name: c.name, engine: 'vieneu', lang: 'vi', mine: true, style: 'giọng nhân bản' }));
}

/** List for the UI / API. */
export function audioOptions() {
  const t = ttsAvailable();
  const edge = (lang) => (t.edge ? EDGE_VOICES.filter((v) => v.lang === lang) : []);
  // `hints` are UI copy shown in the audio panel; the edge-tts install line is the only new (English) one.
  const hints = [
    t.kokoro ? null : `Install the English voice: pip install kokoro soundfile${t.edge ? ' (using edge-tts for now, needs network)' : ''}`,
    t.piper ? null : `Install the Filipino voice: pip install piper-tts (runs on CPU, no GPU)${t.edge ? ' - using edge-tts for now' : ''}`,
    t.edge ? null : `No edge-tts fallback in ${t.python}: pip install --upgrade edge-tts`,
  ].filter(Boolean);
  return {
    music: [{ id: 'auto', name: 'Tự chọn theo mẫu' }, { id: 'none', name: 'Không nhạc' }, ...MUSIC_LIST.map((m) => ({ id: m.name, name: m.name, desc: m.desc, descEn: m.descEn }))],
    // voices carry `lang` ('vi' | 'en' | 'fil'): the UI groups by <optgroup>. "auto" = guess the language from the content.
    voices: [{ id: 'auto', name: 'Theo mẫu (chỉ đọc khi mẫu có lời)' }, { id: 'none', name: 'Không lời đọc' },
      ...(t.vieneu ? cloneVoices() : []), ...(t.vieneu ? VIENEU_VOICES : []), ...edge('vi'), ...(t.kokoro ? KOKORO_VOICES : []), ...edge('en'),
      ...(t.piper ? PIPER_VOICES : []), ...edge('fil')],
    langs: [{ id: 'vi', name: 'Tiếng Việt' }, { id: 'en', name: 'English' }, { id: 'fil', name: 'Filipino' }],
    vieneu: t.vieneu, kokoro: t.kokoro, piper: t.piper, edgeTts: t.edge, python: t.python,
    hint: hints.length ? hints.join(' · ') : null,
    hints,
    sampleText: VOICE_SAMPLE_TEXT, sampleTextEn: VOICE_SAMPLE_TEXT_EN, sampleTextFil: VOICE_SAMPLE_TEXT_FIL,
  };
}

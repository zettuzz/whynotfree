// Picks the H.264 encoder for the Edit part: NVENC (NVIDIA card, ffmpeg with h264_nvenc) when available, otherwise libx264.
// WHYNOTFREE_ENCODER=cpu|gpu|auto (auto by default). gpu requested but NVENC unusable → still falls back to libx264 (reason logged).
// Really tries once per process (encodes 8 frames at 1080×1920), because h264_nvenc in ffmpeg does not guarantee the driver/card works.
// Quality: x264 CRF q ↔ NVENC VBR cq (q + 5), preset p6 (p4 for proxies), spatial + temporal AQ, 3 B-frames as references.
// Measured on a 32 s 1080×1920 output (against a lossless version): x264 CRF 18 medium VMAF 90.48 / 18.0 MB / 6.3 s;
// NVENC cq 19 90.74 / 42.8 MB (2.4× the size) · cq 21 90.62 / 33.2 MB · cq 23 (p6) 90.51 / 26.2 MB / 5.4 s · cq 25 90.17 / 21.3 MB
// → cq = CRF + 5: same VMAF as x264 CRF 18, ~45% bigger files. NVENC's main win is freeing the CPU (frame drawing, Chrome).
import { run } from '../engine/lib.mjs';

let probed = null; // Promise<{gpu: boolean, why: string}>

export const encoderMode = () => {
  const m = String(process.env.WHYNOTFREE_ENCODER || 'auto').trim().toLowerCase();
  return ['cpu', 'gpu', 'auto'].includes(m) ? m : 'auto';
};

/** Can NVENC run (real test encode). Result kept for the process. */
export function probeNvenc() {
  if (!probed) {
    probed = (async () => {
      const r = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30', '-frames:v', '8',
        ...videoArgs('gpu', { quality: 18 }), '-pix_fmt', 'yuv420p', '-f', 'null', '-'], { timeoutMs: 30e3 });
      if (r.code === 0) return { gpu: true, why: 'h264_nvenc works' };
      return { gpu: false, why: 'NVENC does not run: ' + (r.out.trim().split(/\r?\n/).pop() || `code ${r.code}`) };
    })();
  }
  return probed;
}

/** Encoder to use: {kind: 'gpu'|'cpu', why}. */
export async function pickEncoder() {
  const mode = encoderMode();
  if (mode === 'cpu') return { kind: 'cpu', why: 'WHYNOTFREE_ENCODER=cpu' };
  const p = await probeNvenc();
  if (p.gpu) return { kind: 'gpu', why: mode === 'gpu' ? 'WHYNOTFREE_ENCODER=gpu' : p.why };
  return { kind: 'cpu', why: p.why + (mode === 'gpu' ? ' (gpu was requested, falling back to libx264)' : '') };
}

/**
 * ffmpeg video-encoding arguments (excluding -pix_fmt). quality: x264-style CRF (16 proxy, 18 output).
 * speed: 'fast' (proxy, mux) | 'medium' (output). gop: frames between keyframes (optional).
 */
export function videoArgs(kind, { quality = 18, speed = 'medium', gop = null } = {}) {
  const g = gop ? ['-g', String(gop)] : [];
  if (kind === 'gpu') {
    return ['-c:v', 'h264_nvenc', '-preset', speed === 'fast' ? 'p4' : 'p6', '-tune', 'hq', '-rc', 'vbr', '-cq', String(quality + 5), '-b:v', '0',
      '-spatial-aq', '1', '-temporal-aq', '1', '-bf', '3', '-b_ref_mode', 'middle', '-rc-lookahead', '20', '-profile:v', 'high', ...g, ...(gop ? ['-forced-idr', '1'] : [])];
  }
  const x = ['-c:v', 'libx264', '-preset', speed === 'fast' ? 'veryfast' : 'medium', '-crf', String(quality), ...g];
  return gop ? [...x, '-keyint_min', String(gop), '-sc_threshold', '0'] : x;
}

/**
 * Runs fn(kind) with the chosen encoder; GPU error → retry with libx264 (reason logged). Returns {result, kind}.
 */
export async function withEncoder(fn, { log = () => {}, what = 'encoding' } = {}) {
  const enc = await pickEncoder();
  if (enc.kind === 'gpu') {
    try { return { result: await fn('gpu'), kind: 'gpu' }; } catch (e) {
      log(`  ${what}: NVENC failed (${String(e.message).slice(0, 200)}), retrying with libx264`);
    }
  }
  return { result: await fn('cpu'), kind: 'cpu' };
}

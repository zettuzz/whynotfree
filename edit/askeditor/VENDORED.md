# Code vendored from AskEditor (MIT)

- Source: https://github.com/AskEditor/ai-video-editing-skills, commit `e20000b262fb5f2b7e0e87f9354d44bc00e545ca` (vendored on 28/11/2026).
- License: MIT code (`LICENSE`, © AskEditor). Fonts OFL 1.1 (each font ships with its `OFL.txt`). Models are downloaded at install time, each keeps its own license (`NOTICE.md`).
- What was vendored: `fx/core/` (all of it), `fx/effects/{__init__,options,clean_cut,captions,qc_check}.py`, `fx/run.py`, `fx/meta.py`, `effects/{clean-cut,captions,qc-check}/effect.json`, `fonts/`, `requirements.txt`. The other 38 effects are NOT vendored.
- WhynotFree calls this part through `edit/py/lumedit.py` (not through `fx/run.py`).

## Where WhynotFree made changes (marked `[WhynotFree]` in the code)
1. `fx/core/words.py`
   - Language and transcription model come from environment variables: `FX_LANG` (e.g. `vi`), `FX_WHISPER` (e.g. `large-v3`), `FX_DEVICE` (`auto|cuda|cpu`). When unset, it stays as upstream (`small.en`, English, CPU).
   - Runs on GPU when CUDA is available: `cuda_libraries()` loads cuBLAS/cuDNN DLLs from `nvidia-*` wheels (Windows); Linux uses `LD_LIBRARY_PATH` set by `edit/env.mjs`; macOS runs on CPU. If the GPU fails, it falls back to CPU.
   - The word cache key (`model_key`) includes model + language, so changing the model re-transcribes.
   - No priming sentence (`initial_prompt`) outside English (it makes whisper invent Vietnamese sentences).
   - Vietnamese filler words (ờ, ờm, ừm, ơ, hừm); sentences whisper often invents ("hãy subscribe…", "ghiền mì gõ"…) are dropped right at the first listen pass.
   - Records the real whisper device (`DEVICE`: `cuda float16` or `cpu int8 (reason)`) into the word cache (`device`), so Edit logs show it when the GPU silently falls back to CPU.
2. `fx/core/text.py`: when `FX_LANG=vi`, the Poppins faces (which lack Vietnamese diacritics) are drawn with Be Vietnam Pro (OFL), assembled from `engine/fonts` by `node edit/setup.mjs`.
3. `fx/core/models.py`: adds the `fetch-vision` command (downloads only the face/person models; the voice model is handled by `FX_WHISPER`).
4. Every `read_text()` explicitly passes `encoding="utf-8"`. Additionally WhynotFree always runs Python with `-X utf8` / `PYTHONUTF8=1` because Windows defaults to cp1252, which corrupts Vietnamese text at `write_text()` sites.
5. `fx/core/video.py`: `FrameWriter` reads `FX_VCODEC_ARGS` (a JSON list of ffmpeg arguments, e.g. `h264_nvenc`) instead of libx264 when Node sets it (`edit/encoder.mjs`); when unset it keeps libx264 as upstream.

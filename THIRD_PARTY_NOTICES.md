# Third-party notices

WhynotFree' own source code is released under the [MIT License](LICENSE).
It depends on the third-party software below. These packages are **not bundled in this repository**: `npm install` / `pip install` downloads them, and each one stays under its own license.

| Package | Used for | License |
|---|---|---|
| [hyperframes](https://www.npmjs.com/package/hyperframes) | Headless Chrome frame capture and encoding | Apache-2.0 |
| [three](https://threejs.org) | 3D scenes | MIT |
| [gsap](https://gsap.com) | Timeline bridge required by HyperFrames | [GSAP Standard "No Charge" License](https://gsap.com/standard-license) (free, including commercial use; **not** an OSI open-source license) |
| [puppeteer-core](https://pptr.dev) | Browser control | Apache-2.0 |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | MCP server | MIT |
| [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript) | Claude API mode | MIT |
| [zod](https://zod.dev) | Schema validation | MIT |
| [@fontsource/*](https://fontsource.org) (25 families) | Fonts copied into `engine/fonts` at install | SIL Open Font License 1.1 (fonts), MIT (packaging) |
| [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) via `pip install kokoro` | Optional English voices | Apache-2.0 |
| VieNeu via `pip install vieneu` | Optional Vietnamese voices | Apache-2.0 (package); model weights per their model card |
| [edge-tts](https://github.com/rany2/edge-tts) | Optional online voice fallback (uses Microsoft's online TTS service) | LGPL-3.0 (package); service subject to Microsoft's terms |
| ffmpeg, Google Chrome | Installed separately by the user | Their own licenses |
| Edit video (`node edit/setup.mjs`, into `edit/.venv`): [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [CTranslate2](https://github.com/OpenNMT/CTranslate2) | Speech to text with word times | MIT |
| Edit video: [MediaPipe](https://github.com/google-ai-edge/mediapipe), NumPy, Pillow, fontTools, brotli | Face/person detection, arrays, drawing, building fonts | Apache-2.0, BSD-3-Clause, MIT-CMU, MIT, MIT |
| Edit video: [opencv-contrib-python](https://github.com/opencv/opencv-python) | Frames, warps, resizing | Apache-2.0 (OpenCV); the wheel bundles FFmpeg libraries under **LGPL-2.1** and Qt under LGPL-3.0 |
| Edit video: [PyAV](https://github.com/PyAV-Org/PyAV) (`av`, pulled in by faster-whisper) | Audio decoding for Whisper | BSD-3-Clause; the wheel bundles FFmpeg libraries under **LGPL-2.1+** |
| Edit video: [ONNX Runtime](https://github.com/microsoft/onnxruntime) (pulled in by faster-whisper) | Voice activity model runtime | MIT |
| Edit video: [Matplotlib](https://matplotlib.org) (pulled in by MediaPipe) | Not used directly | Matplotlib License (PSF-based, BSD-compatible) |
| Edit video, GPU only: `nvidia-cublas-cu12`, `nvidia-cudnn-cu12` | CUDA libraries for whisper on NVIDIA GPUs | NVIDIA proprietary license (redistribution terms of the CUDA/cuDNN EULA) |
| Edit video model: [Whisper large-v3](https://huggingface.co/Systran/faster-whisper-large-v3) (CTranslate2 conversion of OpenAI Whisper) | Vietnamese transcription | MIT |
| Edit video models: MediaPipe BlazeFace short range, Selfie Segmenter, Selfie Multiclass 256×256, Face Landmarker (fetched into `edit/askeditor/models/`, SHA-256 pinned) | Face and person | Apache-2.0 (model cards) |

## Files in this repository that are not MIT

- `edit/askeditor/`: code copied from [AskEditor ai-video-editing-skills](https://github.com/AskEditor/ai-video-editing-skills) (commit `e20000b2`), © AskEditor, **MIT License** (`edit/askeditor/LICENSE`, `edit/askeditor/NOTICE.md`). WhynotFree' changes are listed in `edit/askeditor/VENDORED.md`.
- `edit/askeditor/fonts/*`: Anton, DM Serif Display, Instrument Serif, Poppins, Caveat Brush, VT323, IBM Plex Mono from Google Fonts, SIL Open Font License 1.1 (an `OFL.txt` beside each). `edit/askeditor/fonts/BeVietnamPro/` is built at install time from `@fontsource/be-vietnam-pro` (OFL 1.1) and is not in the repository.
- `engine/vendor/animation-skills/`: animation templates from [claude-animation-skills](https://github.com/artemnovitckii/claude-animation-skills) by Artem Novitckii, **MIT License** (`engine/vendor/animation-skills/LICENSE`). The files are used as reference style kits for the corresponding guidance templates; nothing is executed from Claude Code.
- Fonts copied from that repository into `engine/fonts/` (Archivo Black, Newsreader, Poppins), SIL Open Font License 1.1 (license texts in `engine/fonts/licenses/`).

- `site/src/fonts/be-vietnam-pro-*.woff2`: Be Vietnam Pro, © The Be Vietnam Pro Project Authors, SIL Open Font License 1.1 (see `site/src/fonts/OFL.txt`).

## Content

- Style guidance files (`templates/guidance/*.md`) are original written descriptions of visual styles. They contain no third-party footage or images.
- Thumbnails (`templates/thumbs/`) and demo media are frames and renders produced by WhynotFree itself.

## Fonts and reference footage

- Fonts in `engine/fonts` are generated from @fontsource packages at install and stay under the SIL Open Font License 1.1; license texts are in `engine/fonts/licenses/`.
- `templates/ref/` and `templates/private/` are local-only folders (git-ignored) for each user's own reference footage. No reference videos are distributed with this repository.

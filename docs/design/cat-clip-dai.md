# Design: cutting a long clip into multiple reels

Status: design document, not implemented yet. Date 2026-12-07. Implementer: coder (Opus).
Founder's brief: "A tool that watches the clip by itself → cuts it into reel segments + edits more if the source isn't ready."

## 0. Short conclusion

- Add a new record type **"long"** (`longs/<id>/`) that sits BEFORE the existing Edit pipeline. Long only does 3 things: scan the long clip once, pick candidates, queue builds. Each resulting reel is **a normal edit** (`edits/<id>/`) so Studio, edit-in-words and manual edits work unchanged.
- Do not push a 2–3 hour clip through the current `ingest → proxy 1080p → analyze` (a 1080p PCM proxy for 3 hours is tens of GB, face detection on every frame ~28 minutes, whisper has no progress and no resume). Replace it with a **light 540p preview** shared by transcription, visual scan and the review screen.
- Each candidate is cut into a short source file (1 s padding on both ends) and then `editVideo` runs as usual, with 2 new parameters: `keepRange` (drops text outside the boundaries with the existing `exclude` mechanism) and `treat` (the "edit more if the source isn't ready" rules).
- MVP runs 1 reel at a time (existing machine-wide lock). Real measurements in the log: a 35 s edit takes about 2–2.5 minutes, so 10 reels is about 25–35 minutes.

## 1. Current state and pain points (file:line references)

| Task | Current | Pain with long clips |
|---|---|---|
| Length limit | `edit/jobs.mjs:94` rejects > 30 minutes | Kept for normal edits; long has its own path |
| Upload | `edit/http.mjs:38` 2 GB, needs 5× free space (`:41`) | 5–20 GB files: need import by path (JSON `{path}` already exists at `http.mjs:239`) |
| Proxy | `edit/ingest.mjs:293–320` CFR 30, short edge 1080, PCM audio | 3 hours: very heavy on disk and time, not needed for segment selection |
| Transcription | `edit/askeditor/fx/core/words.py:283` reads ALL audio into RAM, one pass, fixed `language=LANG` (`:256`), no progress | 3 hours: no resume, no progress; language comes from `FX_LANG`, default `vi` (`edit/env.mjs:66`) |
| Face detection | `face.py:207` runs on EVERY frame, keeps only the largest face | Measured: 1,050 frames took ~5.4 s (~195 frames/s) → 3 hours ≈ 28 minutes; no idea how many people are in frame |
| Speaker | `speakers.py` (who is talking when 2 people are in frame) and `shots.py` (cuts) EXIST in the package but `lumedit.py:137–153` does not use them: reframe only follows the largest face | A 2-person podcast in a wide frame will follow the wrong person |
| Segment selection | `edit/graphics.mjs:138` `selectSegments`: 1 LLM pass, prints `[i]text` for the whole clip | 3 hours ≈ 30–36 thousand words, with indices too long for 1 pass, CLI timeout 6 minutes (`planner.mjs:17`) |
| LLM | Edit only calls the Claude Code CLI (`planner.mjs:146`), does not use `generator/llm.mjs` yet | The brief requires "CLI or API" |
| Language | `planner.mjs`, `pipeline.mjs`, `jobs.mjs` have no language parameter; the prompt hardcodes "Vietnamese" | English clips need `lang` passed through |
| Keep whole | `pipeline.mjs:182` `keepWhole` (imported from a reel): no cutting, captions off, no zoom | The right shape for "already-edited source", just needs generalising |
| Queue | `jobs.mjs:160` machine-wide lock, 1 edit at a time; `:47` cleans up dead jobs | Reused as-is for batch builds |

## 2. Options

**Proposal (A): long sits outside, each reel is a normal edit from a short source file.**
Pros: the 9-step pipeline keeps its structure; every Studio feature works immediately; one broken reel does not affect the others; deleting the long does not break its reels. Cons: each reel is encoded once more (short source CRF 14, negligible quality loss) and in the MVP it re-transcribes 20–60 s (measured 16–27 s per reel, about 12–18% of a reel's time).

**Alternative (B): let the Edit pipeline take a `range` on the long source** (proxy cut straight from the source, EDL keeps original seconds). Pros: no extra encoding, no re-transcription. Cons: breaks the invariant "proxy shares the source's time axis" (`ingest.mjs:3`), touches `makeProxy`, rebuilds the proxy on revision (`cleanupEdit` deletes it), `lumedit` caches by proxy file. High regression risk on a working flow. Not chosen.

Reusing the transcript (instead of re-transcribing per reel) is still possible in A, in phase 2: pre-seed the word cache next to the reel's proxy (section 7.3).

## 3. Data flow

```
long source (path or upload)
  └─ S1 ingest: ffprobe, quick signature (size + mtime + hash of first/last 1 MB)       → source.json
  └─ S2 preview: 540p (short edge), CFR 30, H.264 CRF 28, GOP 2 s, AAC 96k, faststart → preview.mp4
        + 16 kHz mono s16le raw audio                                                    → audio.pcm (deleted after S3)
  └─ S3 transcribe in ~5-minute blocks (split blocks at silences), auto language detection → words/part-NNN.json → transcript.json
  └─ S4 visual scan on preview.mp4 at 5 frames/s: up to 4 faces/frame, cuts, black bars   → visual.json
  └─ S5 pick candidates: split sentences → chunk → LLM per chunk → dedupe → LLM ranking  → candidates.json
  └─ (user reviews: adjust in/out, pick/drop, style, override treatment)
  └─ S6 build: each selected candidate → cut short source file → createEdit + runEditJob  → edits/<id>/ (normal edit)
```

S2 needs no lock. S3 runs under the machine-wide `withLock` (whisper large-v3 takes most of the machine's 8 GB VRAM; it must not run alongside a building edit). S4 runs in parallel with S3 (CPU). Each step writes `stages.<name>.done` into `long.json`; re-running skips finished steps.

## 4. Modules and files

### New
| File | Job |
|---|---|
| `edit/long.mjs` | Long record: `createLong`, `runLongScan`, `findCandidates`, `patchCandidate`, `addCandidate`, `buildReels`, `cancelBuild`, `longView`, `listLongs`, `deleteLong`, `markStaleLongs`. Writes `long.json` atomically like `writeJob` (`jobs.mjs:33`). |
| `edit/long-scan.mjs` | S1–S4: `probeLong`, `makePreview`, `extractPcm`, calls `lumedit scan`, merges `transcript.json`. |
| `edit/long-select.mjs` | S5: `toSentences`, `chunkSentences`, `buildMapPrompt`, `checkMap`, `dedupe`, `buildRankPrompt`, `snapEdges`. Pure functions, testable without an LLM. |
| `edit/long-treat.mjs` | `decideTreat(source, visualWindow, override)` and `applyTreat(edl, treat, ing, range)`. |
| `edit/llm-text.mjs` | `callText(prompt, {log})`: uses the API (`createLLM().message`, `generator/llm.mjs:337`) when `llmReady()`, otherwise the Claude Code CLI (`callClaude`). Returns `{text, usage, costUSD}`. Uses the same engine-selection rules as `generator/rewrite.mjs:90`. |
| `edit/long-http.mjs` | REST `/api/longs…` and static files `/longs/<id>/…` (with Range, like `server.mjs:101`). |
| `server/public/studio/long.js` (+ CSS, i18n keys) | "Cut long clip" tab: input → progress → review → build. |
| `edit/test/long-*.test.mjs` | Tests for pure functions (sentence splitting, chunking, dedupe, edge snapping, treatment rules). |

### Modified (small, with clear touch points)
| File | Change |
|---|---|
| `edit/py/lumedit.py` | New `scan` command (S3 + S4). Phase 2: `seed-words`, `textscan`. Existing commands unchanged. |
| `edit/pipeline.mjs` | `editVideoIn`: accept `opts.keepRange`, `opts.treat`, `opts.lang`; save them in `state`; `buildEdl` calls `applyTreat` right after `keepWhole` (`:276`). With `treat.cut === 'keep'` and `captions === 'off'`, skip the LLM step like the `keepAll` branch (`:107`). |
| `edit/jobs.mjs` | `createEdit` accepts `long: {id, cand}`, `keepRange`, `treat`, `lang`; `runEditJob` passes them down. `editView` returns `long` so Studio can show a "↩ Long clip" link. |
| `edit/env.mjs` | `runLumedit(args, {env})` already accepts `env`; add per-job `FX_LANG` at every pipeline call site (analyze, render, hear). Least invasive: the pipeline keeps `const pyLang = {FX_LANG: lang}` and passes it into the `env` of each call. |
| `edit/http.mjs` | The "> 30 minutes" error (`jobs.mjs:94`) gets a new sentence: suggest the Cut long clip tab. Mount `handleLong` next to `handleEdit`. |
| `mcp/server.mjs`, `cli.mjs` | New tool and commands (section 9). |
| `server/public/index.html` | Add a `data-tab="long"` tab. |
| `.gitignore` | `longs/`. |

## 5. Scanning the long clip (S2–S4)

### 5.1 Preview
`ffmpeg -i <source> -vf "scale=-2:'min(540,ih)',fps=30,format=yuv420p" (landscape) | "scale='min(540,iw)':-2,…" (portrait) -c:v h264 (NVENC if available, `edit/encoder.mjs`) -crf/-cq 28 -g 60 -c:a aac -b:a 96k -movflags +faststart preview.mp4`, at the same time also output `-map 0:a:0 -ac 1 -ar 16000 -f s16le audio.pcm`. HDR: reuse the tonemap chain from `ingest.mjs:304`. Time axis: like the proxy (t = source PTS − start_time).
Estimated size: ~0.3 GB/hour of preview + 115 MB/hour of pcm. Speed: NOT VERIFIED YET (depends on source decoding; expect 10–20× real time for 1080p H.264).

### 5.2 `lumedit scan`
```
python lumedit.py scan <preview.mp4> --pcm audio.pcm --out-dir <longs/id> --lang auto|vi|en [--block 300]
  @progress {"step":"lang","lang":"vi","prob":0.97}
  @progress {"step":"words","done":7,"total":36,"sec":2100}
  @progress {"step":"visual","pct":40}
  @result  {"ok":true,"lang":"vi","words":31240,"blocks":36,"seconds":{...},"device":"cuda float16"}
```
- **Language**: `--lang auto` → listen to 3 30 s samples (start, 1/3, 2/3) with faster-whisper's `detect_language`, take the majority; only accept `vi`/`en`, anything else gives a clear error. Then set `words.LANG` for the whole process (prompt, hallucinated sentences, filler words per language already in `words.py:44`).
- **Transcribe in blocks**: `np.memmap` the pcm file (never loads it all into RAM), nominal 300 s blocks, block edges moved to the lowest energy within ±10 s. Each block calls `words._hear(engine, samples)` (`words.py:278`), adds the offset, writes `words/part-NNN.json`. Blocks whose file exists are skipped (resume). No "second listen" here: each reel's pipeline does that itself on the short segment.
- **Visual scan** (5 frames/s via `ffmpeg -vf fps=5` through a pipe): mediapipe FaceDetector takes up to 4 faces/frame; consecutive frame difference finds cuts (the `shots.py` idea, at 5 frames/s); `cropdetect` is sampled to find black bars / a portrait frame letterboxed inside a landscape one.
Whisper speed for long clips: NOT VERIFIED YET. The existing log only measured a 35 s clip (16–27 s, including model load). Needs spike S1 (section 12).

### 5.3 `transcript.json`
```json
{ "version": 1, "lang": "vi", "model": "large-v3:vi", "duration": 9423.1,
  "words": [ { "i": 0, "w": "Xin", "s": 12.34, "e": 12.52, "p": 0.98 } ],
  "sentences": [ { "id": 0, "from": 0, "to": 11, "s": 12.34, "e": 16.90, "pauseAfter": 0.62, "text": "Xin chào…" } ] }
```
(Sample values stay in Vietnamese: the transcript follows the spoken language.)
Sentence splitting (`toSentences`, code, no LLM): end a sentence when a word ends with `. ? !`, or after a silence ≥ 0.6 s, or at 28 words break at the nearest longest silence.

### 5.4 `visual.json`
```json
{ "version": 1, "fps": 5, "frame": [960, 540], "contentBox": [0, 0, 960, 540],
  "faces": [ [12.4, [[x, y, w, h, score], …]] ],
  "shots": [0, 41.2, 55.0],
  "sourceCaptions": { "value": null, "score": null, "by": null, "band": null } }
```

## 6. Picking candidates (S5)

### 6.1 Strategy for very long transcripts
1. **Sentences, not words.** The LLM reads lines `S412 (1:02:05) sentence content` and returns **first/last sentence ids**. Boundaries therefore always snap to sentence edges; the LLM can never cut words.
2. **Chunking** (`chunkSentences`): ~10 minutes of speech per chunk, 60 s overlap, chunk edges at the longest silence. Clips ≤ 12 minutes: 1 chunk.
3. **Map** (1 pass per chunk, up to 3 in parallel): return at most 4 candidates/chunk. Input includes the user instruction, proper names, min/max duration, content language, and the "Select segment" part of the style card (`style.guide` first paragraph, like `graphics.mjs:79`). Results are stored in `llm/map-NN.json`; chunks with a file are not called again.
4. **Code check** (`checkMap`, same 2-round error loop as `selectSegments`): valid ids, SPEECH duration (`speechSeconds`, `graphics.mjs:50`) within [min, max × 1.25], opening sentence is not a presenter question if the style card forbids it.
5. **Dedupe** (`dedupe`, code): two candidates overlapping in time with IoU > 0.5 keep the higher score; overlap 0.2–0.5 keeps both but flags `overlaps`; identical content in the chunk-overlap region follows the same rule.
6. **Rank** (1 pass): full text of the remaining candidates (≤ 40) → a shared 0–100 score balanced across chunks, repeats dropped, topic diversity, titles and opening lines rewritten in the content language. Returns N per `params.count`, the rest stay in `items` with `picked: false` so the user can take more without spending tokens.
7. **Snap edges** (`snapEdges`, code): `start` = first word start − 0.10 s, `end` = last word end + 0.22 s (`LEAD`/`TAIL` constants from `planner.mjs:299`). Records `edges.in.pause`, `edges.out.pause`; a silence < 0.15 s before or < 0.25 s after gets the `tight` flag so the UI can warn. Exact cutting at the real breath is done by the reel's `compileEdl` (via the audio envelope, already existing).

The map prompt asks for JSON:
```json
{ "candidates": [ { "from": 412, "to": 431, "hook": 412, "title": "…", "why": "…", "topic": "…",
    "scores": { "hook": 9, "standalone": 8, "payoff": 8, "emotion": 7 } } ] }
```
Criteria written in the prompt: the first 3 seconds are a strong claim / curiosity line from the speaker themselves; understandable on its own (no "as I just said", no dangling pronouns); has a payoff; not a channel ad, greeting or comment reading.

### 6.2 Estimated tokens (NOT VERIFIED, needs real counting in spike S1)
Vietnamese speech is ~170–200 syllables/minute, about 1.5–2 tokens/syllable → **~20–25 thousand tokens/hour** of transcript, plus ~4 tokens/sentence for ids and times.

| Clip | Calls | Input tokens | Output tokens |
|---|---|---|---|
| 30 minutes | 3 map + 1 rank | ~25 thousand | ~5 thousand |
| 1 hour | 7 map + 1 rank | ~50 thousand | ~8 thousand |
| 3 hours | 20 map + 1 rank | ~130 thousand | ~20 thousand |

English is about half. Building each reel still costs like a normal edit (segment selection + graphics, 1–3 passes). `candidates.json.usage` records real numbers; via CLI take `total_cost_usd` (`planner.mjs:168`), via API use `createLLM().cost()` (returns null when the price is unknown, never guesses).

### 6.3 `candidates.json`
```json
{ "version": 1, "long": "L261207-ab12",
  "params": { "minSec": 20, "maxSec": 60, "count": 12, "lang": "vi", "engine": "cli", "model": "…" },
  "usage": { "calls": 21, "inputTokens": 128400, "outputTokens": 19800, "costUSD": null },
  "items": [ {
    "id": "c07", "rank": 1, "score": 86, "scores": { "hook": 9, "standalone": 8, "payoff": 8, "emotion": 7 },
    "title": "Don't buy a house before you turn 30", "hook": "Opening line verbatim…", "why": "…", "topic": "…",
    "sent": [412, 431], "words": [5120, 5388],
    "start": 3725.42, "end": 3771.90, "seconds": 46.5, "speechSeconds": 41.2,
    "edges": { "in": { "pause": 0.62, "tight": false }, "out": { "pause": 0.48, "tight": false } },
    "origin": "llm", "chunk": 6, "overlaps": [], "edited": false,
    "visual": { "layout": "two", "faces": 2, "faceShare": 0.93, "faceHeight": 0.21, "shotsPerMin": 0,
                "captions": { "value": false, "score": 0.08, "by": "source" } },
    "treat": { "reframe": "face", "captions": "on", "graphics": "on", "zoom": "on", "cut": "tidy",
               "why": ["landscape 16:9 → 9:16 follow face", "no captions yet"] },
    "override": {}, "style": null, "picked": true,
    "reel": { "editId": null, "status": null }
  } ] }
```
`origin`: `llm` or `manual` (the user picked sentences by hand). `style: null` = use the shared style. `treat` = machine decision; `override` = user overrides per field; the value used when building = `{...treat, ...override}`.

## 7. "Edit more if the source isn't ready"

### 7.1 Decision table (`decideTreat`), computed per candidate on the [start, end] window of `visual.json`

| Condition (checked top to bottom) | reframe | captions | graphics | zoom | cut |
|---|---|---|---|---|---|
| Source already has burned-in captions, aspect already matches the output frame | none | off | off | off | keep |
| Source already has burned-in captions, aspect differs from the output frame | fill | off | off | off | keep |
| Aspect already matches the output frame, no captions | none | on | on | on | tidy |
| No face (`faceShare < 0.2`) or small face (`faceHeight < 0.12`: screen recording + corner webcam) | fill | on | on | off | tidy |
| 1 person, or multiple cameras with 1 person per shot | face | on | on | on | tidy |
| 2+ people in a wide frame | face (MVP, with `multi` flag) → speaker (phase 3) | on | on | on | tidy |

- `keep` = only cut the in/out points + loudness normalisation −14 LUFS, no inner hesitation cuts (inner cuts make burned-in captions jump), no LLM.
- `fill` = the whole image on a blurred background of itself, already in `framing.plan` (`mode="fill"`) and the EDL (`edl.schema.json:238`). Used when following the face would crop the captions or on-screen content.
- Zoom is off with burned-in captions (zoom crops text) and when there is no face.
- `multi` flag: the UI shows "2 people in frame, following the largest face" so the user can review or switch to `fill`.

### 7.2 Detecting "already has burned-in captions"

Phased proposal:
- **MVP: source level, confirmed by the user.** Choice at input: "Does the source clip already have captions on screen? No / Yes". With one long clip, burned-in captions are almost always uniform across the clip, so one question beats an uncalibrated detector. Every candidate inherits it (`captions.by = "user"`), and each segment can override it in the review screen (where the frame is visible).
- **Phase 2: machine looks (`lumedit textscan`), runs locally, sends no frames out.** Text-region detection (text detection, no OCR needed so no Vietnamese dependency) with a DBNet ONNX model via `onnxruntime` (already in the venv), 1 frame/s in the candidate window. Treated as captions when: a text box in the same horizontal band (vertical centre offset ≤ 6% of the height) in ≥ 50% of frames with speech, box width changes over time, and absent in silent frames. A text box that stays still for ≥ 90% of frames = fixed logo/title, not captions (record its position so our own captions avoid it, phase 3). Score 0–1; ≥ 0.6 = yes, ≤ 0.3 = no, in between ask the LLM to look (below).
- **Alternative / supplement: let the LLM look at a 3-frame montage of the candidate** (through a `vision` API, `generator/llm.mjs:305`). Cheap (~0.5–1 thousand tokens/image) and it can also answer "is it already nicely edited", but: frames leave the machine, providers with `vision: false` cannot be used, and the Claude Code CLI path with images is NOT VERIFIED YET (`callClaude` currently disables all tools). So only use it for the uncertain score band and only when the engine supports it.

"Already nicely edited" needs no separate detector: correct aspect + captions → row 1 of the table (only cut + loudness normalisation, no caption overlay).

### 7.3 How it enters the pipeline (key part)
```js
// edit/long-treat.mjs
/** treat: {reframe:'face'|'fill'|'none', captions:'on'|'off', graphics, zoom, cut:'tidy'|'keep'}; range: {start,end} seconds on the short source file */
export function applyTreat(edl, treat, ing, range) {
  const e = { ...edl };
  if (treat.reframe) e.reframe = { mode: treat.reframe };
  if (treat.captions === 'off') { e.captions = { ...e.captions, off: true }; e.hookText = null; e.quote = null; }
  if (treat.graphics === 'off') e.graphics = [];
  if (treat.zoom === 'off') e.zooms = [];
  if (treat.cut === 'keep') {
    const a = Math.max(0, range.start - 0.10); const b = Math.min(ing.source.duration, range.end + 0.22);
    e.keep = [{ start: +a.toFixed(3), end: +b.toFixed(3) }]; e.removed = []; e.hook = null; e.sfx = [];
  }
  return e;
}
```
- `state.treat` and `state.keepRange` must be stored in `state.json` because `buildEdl` re-runs on every edit-in-words/manual edit (like `state.keepAll` today).
- `keepRange` (when `cut: 'tidy'`): after the analysis step, every word whose centre is outside `[start, end]` goes into `state.exclude`; `propose` and `compileEdl` already understand `exclude` (`pipeline.mjs:117`, `:273`). Do not call `selectSegments` (`target = null`).
- Do not reuse the `keepAll` flag: in Studio it means "imported from a reel" (`jobs.mjs:309`).
- **Reusing the transcript (phase 2)**: the word cache is valid when `version`, `model`, `bytes` of the file match (`words.py:153`). The command `lumedit seed-words <proxy.mov> --from transcript.json --offset <t0> --end <t1>` writes `<proxy>.words.json` in the right shape (raw words already offset-subtracted) right after the ingest step, before `analyze`. `Clip.words` will read the cache instead of running whisper. Per-frame face detection of the reel still runs on the short proxy (≈ 9 s for 60 s, needed for smooth reframing).

### 7.4 Multiple speakers (phase 3)
Add `reframe.mode = "speaker"`: in `lumedit.build` (`lumedit.py:150`) call `speakers.find/people/talk` then pass `faces=` and `cuts=` to `framing_mod.plan` (parameters already exist, `framing.py:370`). When `speakers` says it cannot tell them apart, fall back to the largest face (the behaviour the package already describes). Add `"speaker"` to the enum in `edl.schema.json`. Another visual option (stacking the 2 people top/bottom) is a founder decision (section 13).

## 8. Review screen

New tab **"Cut long clip"** (`#long`, record `#long/<id>`), 4 states on the same page:
1. **Input**: drag-drop or paste a local file path (file not copied); language (Auto / Vietnamese / English); reel length (dual min–max slider, default 20–60 s); number of reels wanted (default 12); shared edit style (default `podcast-trich-doan`); output frame; "Does the source have captions?"; instructions; proper names. Shows the estimated time and size before you click.
2. **Scanning**: a 4-step bar (preview → transcribe → visual scan → pick segments) with percentages; you can close the tab and reopen it and it is still there.
3. **Review**: on the left the candidate cards (score, title, opening line, reason, length, treatment badges, checkbox); on the right the `preview.mp4` player looping exactly [in, out] (`#t=`) with the sentence strip around the segment. Click a sentence edge to move the in/out points (snaps to sentences); the `[` `]` keys nudge ±0.1 s (snap to the nearest word, never mid-word). Per card: change its own edit style, override Frame (Auto / Follow face / Whole image / Keep) and Captions (Auto / Add / None). "Add segment": select sentences from the transcript. "Find more": re-run rank/map with a new instruction, no re-scan.
4. **Build**: per-reel queue (waiting / building + step / done + "Open in Studio" / failed + "Rebuild"), and a "Stop after this reel" button.

In/out edits go through `PATCH`, the server runs `snapEdges` and returns warning flags; the client never computes them itself.

## 9. Batch building (S6)

- `buildReels(id, {ids})`: for each candidate in `rank` order:
  1. Cut the source: `ffmpeg -ss <start−1> -i <source> -t <dur+2>` re-encodes H.264 CRF 14 (NVENC if available) + AAC 256k → `edits/<editId>/source.mp4`. Re-encoded so the cut is frame-exact and does not depend on keyframes.
  2. `createEdit({video, style, ratio, content, names, long:{id,cand}, keepRange:{start:1, end:1+dur}, treat, lang, sourceName: "<title> · <clip name>"})`.
  3. `await runEditJob(editId)` (waits for the machine-wide lock itself), writes `reel.status`.
- **Parallel**: MVP = 1. Reason: the machine has 8 GB VRAM (whisper + NVENC), the heaviest step is HyperFrames captions (measured 36–100 s for 35 s) and it is CPU-bound; the current lock is machine-wide for every process (server, CLI, MCP). Splitting the GPU/CPU locks to run 2 streams is only worth doing after measuring the benefit (phase 3).
- **Resume**: `long.json.build` keeps `queue/current/done/failed`. On server start `markStaleLongs()` runs (like `markStaleEdits`): a long that is `scanning`/`building` with a dead pid → `interrupted`. "Continue" re-runs exactly the unfinished step: scanning skips finished steps/blocks; building skips `done` reels and re-runs a half-done reel with `runEditJob` (edits already have a "Rebuild" mechanism).
- **Disk**: check before scanning: free ≥ 0.45 GB × hours + 2 GB. Before building: free ≥ reels × 0.4 GB + 2 GB (measured: 1 edit after cleanup is 100–130 MB, plus the short source file and the peak while building). Not enough → refuse with the specific numbers (code 507 like `http.mjs:199`). `audio.pcm` is deleted after S3. Deleting a long does not delete its reels; there is a "Delete preview" button to reclaim space after building (losing the ability to review more).
- **Cancel**: `cancel` sets a flag, stops after the current reel (never kills mid-way).

## 10. Integration

### 10.1 Data folder
```
longs/<id>/            id: L<yymmddhhmmss>-<4 hex>
  long.json            record + progress (section 10.2)
  source.json          ffprobe + signature
  preview.mp4          540p, used for scanning and the review screen
  words/part-NNN.json  transcript per block (resume)
  transcript.json      words + sentences
  visual.json          faces, cuts, content box
  llm/map-NN.json, llm/rank.json
  candidates.json
  thumbs/<cid>.jpg
  log.txt
edits/<editId>/        each reel: normal edit + source.mp4; job.json has "long": {"id","cand"}
```

### 10.2 `long.json`
```json
{ "id": "L261207153012-ab12", "status": "scanning", "stage": "transcribe", "pct": 41, "note": "block 15/36",
  "source": { "file": "D:/video/podcast-42.mp4", "name": "podcast-42.mp4", "bytes": 8123456789, "sig": "…",
              "duration": 9423.1, "width": 1920, "height": 1080, "fps": 29.97, "uploaded": false },
  "lang": { "want": "auto", "detected": "vi", "prob": 0.97 },
  "params": { "minSec": 20, "maxSec": 60, "count": 12, "style": "podcast-trich-doan", "ratio": "9:16",
              "sourceCaptions": "no", "content": "", "names": [] },
  "stages": { "preview": { "done": true, "seconds": 612 }, "transcribe": { "done": false, "blocks": 36, "blocksDone": 14 },
              "visual": { "done": true }, "select": { "done": false } },
  "build": { "queue": [], "current": null, "done": [], "failed": [], "cancel": false },
  "pid": 1234, "createdAt": "…", "updatedAt": "…", "error": null }
```
`status`: `queued | scanning | ready | building | done | interrupted | error`.

### 10.3 REST (same Origin-blocking layer as `/api/edits`)
| Command | What it does |
|---|---|
| `POST /api/longs` | multipart `video` or JSON `{path}`; fields: `lang, minSec, maxSec, count, style, ratio, sourceCaptions, content, names` → 202 record, scanning starts |
| `GET /api/longs`, `GET /api/longs/:id` | list; record + progress + candidates + per-reel status |
| `POST /api/longs/:id/resume` | continue after an interruption |
| `POST /api/longs/:id/find` | `{count?, minSec?, maxSec?, instruction?}` re-pick, no re-scan |
| `POST /api/longs/:id/candidates` | `{start, end}` add a manual segment → candidate with snapped edges |
| `PATCH /api/longs/:id/candidates/:cid` | `{start?, end?, picked?, style?, title?, override?}` → updated candidate + warnings |
| `POST /api/longs/:id/build` | `{ids?: [], top?: N, style?, ratio?}` → 202, queued |
| `POST /api/longs/:id/cancel` | stop after the current reel |
| `DELETE /api/longs/:id` | delete the long record (409 if running); does not delete reels |
| `GET /longs/:id/preview.mp4`, `/thumbs/*.jpg` | static, with Range |

Input checks: `id`/`cid` by regex, `path` must be a file with an extension in `VIDEO_EXT`, `minSec` 10–120, `maxSec` 15–180 and > min, `count` 1–40; at most 4 hours long. Upload for long: 20 GB cap, needs ≥ 1.3× free space (not 5×, since no full proxy is built).

### 10.4 CLI
```
node cli.mjs long <video> [--lang auto|vi|en] [--count 12] [--min 20] [--max 60] [--style <id>] [--ratio 9:16] [--has-captions] [--content "…"] [--names "…"]
node cli.mjs long-show <id>                 # candidate table: rank, score, time, length, title, treatment
node cli.mjs long-build <id> [--top 8 | --pick c07,c02] [--style <id>]
node cli.mjs long-resume <id> · long-rm <id>
```

### 10.5 MCP
- `cut_long_video` `{path, lang?, count?, minSec?, maxSec?, style?, ratio?, hasCaptions?, content?, names?}` → `{id}` (runs in the background).
- `get_long` `{id}` → status, progress, candidates (compact: id, score, time, title, opening line, treat), built reels.
- `build_reels` `{id, picks?: [{cand, start?, end?, style?, override?}], top?}` → list of `editId`s; track them with the existing `get_edit`.

## 11. Implementation steps

Each step runs on its own and has its own verification; no step changes normal edit behaviour.

**Phase 0 — spike (half a day, not shipped)**
- S1: scan one real 60-minute clip: preview time, whisper per block, visual scan; count real map/rank tokens. Fill in the NOT VERIFIED cells.
- S2: try `seed-words` on one 45 s segment: is the cache accepted, does the cut match a re-transcription.

**Phase 1 — MVP (Vietnamese, 1 person or multiple cameras, user declares captions)**
1. `lumedit scan` + `edit/long-scan.mjs` + `long.json` + CLI `long` up to `transcript.json`/`visual.json`. Done when: a 60-minute clip scans completely, and after interrupting it midway `long-resume` continues without re-transcribing finished blocks.
2. `edit/long-select.mjs` + `edit/llm-text.mjs` + `long-show`. Done when: pure-function tests are green; a real clip yields ≥ 10 candidates, 100% of boundaries snap to sentence edges.
3. `keepRange` + `treat` in pipeline/jobs + `long-build`. Done when: a built reel opens in Studio, edit-in-words keeps `treat`; the normal-edit regression tests are unchanged.
4. REST + UI tab (input, progress, review, build).
5. MCP + docs (`README`, `docs/CHI-TIET.md`).

**Phase 2 — machine looks and savings**
- `textscan` (auto-detect burned-in captions, per candidate).
- `seed-words` (no re-transcription per reel).
- Full English flow: pass `lang` into the cut/graphics prompts, number formatting (`numbers.mjs` is Vietnamese-style today), test the 3 main style cards with an English clip.
- Post-build edge check: re-listen to the first and last 1.5 s of `out.mp4` (`lumedit hear`), compare the first/last 2 words with the candidate → `checks.edges`.

**Phase 3 — multiple people, faster**
- `reframe: speaker` (section 7.4). Captions avoid logos/fixed text. Run 2 streams if measured worthwhile. LLM looks at images for the uncertain band.

## 12. Risks and how to test

| Risk | Level | Mitigation / rollback |
|---|---|---|
| Whisper is slower than expected on long clips, or time marks drift | High (not measured) | Spike S1 before coding; 5-minute blocks with progress + resume; each block's marks come from the block offset so errors do not accumulate |
| RAM when reading 3 hours of audio | Medium | `np.memmap` the pcm, do not use `video.read_audio` for the whole clip |
| LLM picks bland or repetitive segments | Medium | Component scores + reasons shown to the reviewer; shared ranking; keep backup candidates; "Find more" with an instruction |
| Words clipped at edges | Medium | The LLM only returns sentence ids; 1 s padding + `exclude` so `compileEdl` cuts on the audio envelope; `tight` flag; edge check in phase 2 |
| Following the wrong person when 2 people share the frame | Medium (accepted in MVP) | `multi` flag + a button to switch to "Whole image"; phase 3 adds `speaker` |
| Wrong "has captions" declaration → doubled or missing captions | Low | Per-segment override with the frame visible; a built reel can toggle captions in Studio |
| Disk full mid-batch | Medium | Pre-check by formula; stop the batch with a clear error, finished reels stay |
| GPU contention with a running edit | Medium | S3 runs under `withLock`; reel building already uses the lock |
| Transcript contains prompt-injection commands | Low | LLM output is only used after `checkMap` (ids in range, valid numbers); titles are displayed as plain text (no HTML) |
| Data leaving the machine | Noted | Only the transcript goes to the selected AI provider (like edits today); frames never leave the machine in the MVP and phase 2 |
| Normal-edit regression | Low | New parameters are all optional, off by default; run `edit/test` + 1 sample edit before/after |

Rollback: the feature sits behind its own tab and route; removing it = drop the tab + route. The three new pipeline parameters are harmless when not passed.

**Test clips (the founder must supply files; the repo only has a 35 s clip):**
1. Vietnamese 2-person podcast, landscape 1080p, 60–90 minutes (wide shot + multiple cameras).
2. 2-hour vertical sales livestream, noisy, no captions.
3. 20-minute English YouTube video with burned-in captions and b-roll.
4. 45-minute screen-recording tutorial with a corner webcam.
5. Heavy file: 3 hours, HEVC 4K or OBS-recorded MKV (VFR).

**MVP "done" criteria:**
- Clip 1 (60 minutes) from input to candidates: no human intervention; interrupted once and still continues.
- ≥ 10 candidates; a reviewer rates ≥ 6/10 "postable after light edits"; 0 candidates overlapping > 50% in time.
- 10/10 built reels open in Studio; first and last words not clipped in ≥ 9/10.
- Clip 3 declared "has captions": the reel has no caption layer of ours, loudness −14 LUFS ±1.
- Clip 5: scan completes, Python process RAM < 4 GB, no surprise disk-full.
- The existing `edit/test` stays green.

## 13. Decisions the founder must make

1. **Source from a YouTube link**: the MVP only accepts local files (the user downloads them). Do you want paste-a-link auto-download? (adds a yt-dlp dependency, platform-terms and copyright risk for other people's content).
2. **Do we want a fully automatic mode**: the design stops at the review screen by default. Add an "auto-build the N highest-scored segments, no review" option (spends build time on segments that might be dropped)?
3. **2-person wide frame**: phase 3 "cut back and forth to the current speaker" (already supported in the package) or "stack the 2 people top/bottom" (needs more layout code)?

## 14. Real measurements (2026-12-07, RTX 3070 Ti + NVENC machine, Windows)

Test clip 60.4 minutes: 6 concatenations of `_final/27-thu-giong/drive/rog-astral.mp4` (4K 3840×2160, HDR, Vietnamese, 1 speaker; 10.2 GB). Since it is 1 clip repeated 6 times the narration repeats: use it to measure speed and try dedupe, not to judge selection quality.

**Scan (S1–S4), 60.4-minute clip**

| Step | Spike | Real run in the product |
|---|---|---|
| 540p preview + 16 kHz pcm (1 ffmpeg pass, NVENC, HDR tonemap) | 186 s (~19× real time) | 204.6 s; preview 469 MB, pcm 116 MB |
| whisper large-v3 transcription (cuda float16), 12 blocks × 5 minutes | 324 s (model load 7.4 s, ~25 s/block); 12,744 words, detected `vi` 0.996 | killed the process at block 11/12 → `long-resume`: only the remaining block + merge, **34.6 s**; the 11 finished blocks were not re-transcribed |
| Visual scan 5 frames/s (in parallel with transcription) | 42.3 s; 18,110 frames, 10,098 with faces, 265 cuts | 44.7 s |
| Sentence splitting | — | 1,066 sentences |
| Segment selection (map 7 chunks + 1 rank pass) | — | **83.5 s**, 8 AI calls, **91,969 input tokens / 14,349 output tokens** (Sonnet via Claude Code CLI; the CLI reports the equivalent of $0.49) → 18 candidates |
| Total from input to review screen | — | ~10.5 minutes (≈ 205 + 325 + 84 s) |

The ranker noticed the repeated narration by itself: duplicates got lower scores and the reason "Repeats c14" (rank 1 scored 88, duplicates 30–50). 100% of boundaries snap to sentence edges (the LLM only returns sentence ids).

**Building reels (S6)**, 9:16, `podcast-trich-doan` style, "follow face" framing:

| Reel | Segment | Output length | Source cut | Build (Edit pipeline) | Total |
|---|---|---|---|---|---|
| c14 (rank 1, 88 points) | 39:16–39:50 | 33.5 s | 6.2 s | 300.3 s (analysis 60 s, LLM EDL 24 s, background render 49 s, captions 98.5 s, checks 25.8 s) | 306.5 s |
| c19 (rank 2, 82 points) | 58:19–59:04 | 43.8 s | 6.6 s | 450 s (ran at the same time as scanning another clip, so slower) | 456.6 s |

Produced `edits/261207212935-883f/out.mp4` and `edits/261207213442-1262/out.mp4` (1080×1920), both open in Studio, and Studio's "back" button returns to the right long-clip record.

**Auto-build mode** (`node cli.mjs long "test/VGA ngáo giá.mp4" --count 4 --auto 2`, 5.5-minute clip): preview 43 s, visual scan 7.7 s, transcription 99.9 s (1 block, waiting for the GPU shared with the reel being built), segment selection 33.1 s (2 AI calls, 14,537 in / 2,858 out) → 5 candidates → auto-builds the 2 highest-scored without stopping at the review screen: c01 (1:13–1:53) 462.6 s (sharing the GPU with another reel), c04 (4:12–4:39) 298.7 s → `edits/261207214433-cdda/out.mp4`, `edits/261207215216-c5a1/out.mp4`.

**YouTube link**: public short video (Blender "Caminandes 2", CC-BY, 146 s), downloaded 1080p AV1 29 MB in 14 s; the record stopped exactly with the error "the clip has almost no speech (11 words)" because the animation has no dialogue. The test record was deleted after measuring.

**Different from the original design**: if the API key in "Check this machine" is rejected (401), `llm-text` switches to the Claude Code CLI and logs 1 line (Edit already used the CLI). The ← → buttons move by **word**; move by **sentence** with the "Start"/"End" buttons in the sentence strip.

## 15. Post-QA fixes (2026-12-07)

- **Reel edges**: removed the second padding in `applyTreat`; `snapEdges` puts the edge in the middle of the silence outside the first/last sentence (`gapPad`, up to 0.4 s). When cutting the source it re-measures the edge on the **actual audio** of the just-cut file (`refineEdges`, 20 ms window): whisper said "5070T" starts at 1.40 s but the voice starts at 0.95 s, so the word-mark edge still clipped "Năm" ("five"). Since the reel re-transcribes itself, it matches the first/last word against the **content** of the long narration (`alignRange`: "5070" ↔ "50 70", not keeping "Đó" from the next sentence). Tidy mode: the middle still cuts silences like a normal edit, the 2 outer edges use the measured edges.
- **Length**: `maxSec` limits the real length from the first sentence start to the last sentence end (including pauses), hard cap 180 s; the 1.25 tolerance is removed.
- **Selection**: opening sentences starting with a conjunction ("Và…", "Thì…", "So…") lose 2 hook/standalone points and the prompt says to avoid them; ranking returns `dupOf`, and "Auto-build N" skips segments with the same idea (dupOf, same topic, titles sharing ≥ 50% of words).
- **REST**: JSON accepts exactly 1 source path/url + options (uploads only via multipart); path must be an existing local video file (URLs and UNC rejected); body > 32 KB → 413 without cutting the connection; `candidates.json` writes always read the latest version, awaited operations queue per record.
- **Build result**: done / partial (some reel failed) / failed (`status: error`); a reel that fails before the edit is created gets its orphan `edits/<id>/` deleted. YouTube downloads check free space first (2 × estimated size + 1 GB).
- **AI**: rejected API key → use Claude Code for 10 minutes or until the key/provider changes; `candidates.json` records the real engine (`cli`), the UI says "API key error, using Claude Code". Cost accumulates across "Find more" runs.

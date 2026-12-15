# WhynotFree — detailed documentation

[← Back to README](../README.md)

## Run scope
Runs locally on one machine (currently Windows 11). The server only binds 127.0.0.1.

## Install and run
Requires: Node ≥ 22, ffmpeg/ffprobe in PATH, Google Chrome.
```
npm install          # postinstall: copies three/gsap into engine/vendor, 25 OFL font families with Vietnamese support into engine/fonts
npm start            # UI + API at http://127.0.0.1:4400 (binds 127.0.0.1 only)
```
`.env` at the root (optional, not committed):
| Variable | Meaning |
|---|---|
| `ANTHROPIC_API_KEY` | enables `api` mode (the app writes scenes itself with the Claude API) |
| `GEN_MODEL` / `REVIEW_MODEL` / `REVIEW_ROUNDS` | scene-writing model (default `claude-haiku-5-5`) / model that looks at the preview and fixes it (`claude-opus-5-5`) / number of review rounds (≤ 2) |
| `OUTPUT_DIR` | after rendering, copy the MP4 here, e.g. a Google Drive for Desktop folder |
| `PORT`, `VIDEOAI_MODE` | port; default web mode (`auto`) |
| `CLAUDE_BIN` | path to `claude` when it is not in PATH |
| `REWRITE_MODEL` / `REWRITE_ENGINE` | model for the "Fit script to template" button in api mode (default `claude-haiku-5-5`) / force the `api` or `claude` engine (default `auto`) |
| `WHYNOTFREE_HF_SLOTS` | number of parallel HyperFrames runs on the machine (default 3) |
| `VIDEOAI_FONTCHECK=0` | disable the font check during preview/render |
| Model per job | "Scene model" field in the UI, `model` in `POST /api/jobs` / MCP `create_video`, CLI `--model`: `auto` (default: Opus for 3D/shader templates, Sonnet for 2D templates), `opus`, `sonnet`, `haiku`. Applies to `claude` and `api` modes (api uses it instead of `GEN_MODEL`). Measured on template 010 (2D): Opus $1.25 → Sonnet $0.67 at API prices |
| `WHYNOTFREE_FULL_PROMPT=1` | load the full AUTHORING + guidance and allow 2 revision rounds like the old version (default: prompt trimmed to the template's technique/fonts, 1 revision round, actions grouped into fewer turns; measured on 3 templates: ~20% cheaper) |

Agent connection guide (with images): [docs/HUONG-DAN-KET-NOI-AGENT.md](HUONG-DAN-KET-NOI-AGENT.md).

## Flow
```
job {templateId, content, durationS=8 (3 seconds → 10 minutes; "90" or "1:30"), aspect=9:16, mode, runAt?}
  ├─ runAt in the future → scheduled; the server (every 15 seconds) or `node cli.mjs run-due` runs it when due
  └─ generator/prompt.mjs : PROMPT.md = content + templates/guidance/<id>.md + engine/AUTHORING.md + general rules
      ├─ auto   : api (key present) → opencode (opencode command present) → manual
      ├─ api    : Anthropic Messages API: GEN_MODEL writes brief.json + scene; REVIEW_MODEL looks at preview.jpg (+ ref-sheet.jpg if present),
      │           checks against §12 Self-check, fixes ≤ 2 rounds. Tokens + cost recorded in job.json (usage)
      ├─ opencode: `opencode run` (headless) in jobs/<id>/, no tools outside the job folder
      └─ manual (= agent) : stops at waiting_agent; an external agent writes the scene (submit_scene / writes files) then renders
  └─ engine/preview.mjs → preview.jpg (4×4 grid of frames 0.0 / 0.5 / … / 7.5s) + font check + shader error capture
  └─ engine/render.mjs  → out.mp4 (H.264, yuv420p, 1080×1920, 30fps) → copied to OUTPUT_DIR
```
States: `scheduled → queued → generating → (waiting_agent) → previewing → rendering → done | error`.

**Long video** (> 12 seconds): the PROMPT tells the AI to split it into several consecutive 6–10 second scenes following §10 of the guidance, keep recurring elements flowing, make every frame a pure function of t, `render(t)` < 1 second. Render time scales (an 8-second video ≈ 20–60 seconds to render → 1:30 ≈ 4–11 minutes; 10:00 ≈ 25–75 minutes). Each HyperFrames turn is limited to 10 minutes + 2 minutes per 8 seconds of video (3-hour cap); OpenCode gets 25 minutes to write the scene, plus 5 minutes per minute for videos > 1 minute (90-minute cap).

## Fit script to template
The **Fit script to template** button next to the Content field (and `POST /api/rewrite {templateId, content, durationS}` → `{script, notes, engine, usage}`, CLI `node cli.mjs rewrite`, MCP `rewrite_script`): the AI reads §1–§3 and §10 of the template's guidance, rewrites the content into content fields that respect the character limits, and splits scenes by duration; it keeps the idea, numbers, brand and CTA; it never invents real numbers. Content ≤ 4000 characters, at most 90 seconds per turn, the server runs only 1 turn at a time (≥ 3 seconds apart). Core: `generator/rewrite.mjs`. Scripts are usually created first in Script Studio (`/script`), then **Send to video builder** moves them into the Content field together with `story`, before picking a template and fitting.
Engine: `api` (the selected provider, Claude by default, model `REWRITE_MODEL`) → `opencode` (headless OpenCode in an empty temp folder) → if neither exists it reports "AI not configured". In `auto`, an API key error (401/403) or a temporary error (5xx, 429, network, timeout) falls back to `opencode` when the machine has OpenCode, and the result records it (`fallbackFrom`).

## Story & Script Studio
A separate page `/script` (**Script Studio**) writes the story script *before* picking a template: idea → structured JSON (beat, per-scene, on-screen, narration, matching duration) → sent to the video builder. Core: `generator/story.mjs`.

- UI: `server/public/script.html` + `script.css` + `script.js`; the form covers idea, platform, hook angle, structure, CTA type, duration, tone, audience, brand, series, keywords. Choice groups use chips with `role="radio"`, long labels live in `title`/`aria-label`.
- Playbook: `STORY_PRESETS` (platforms / hooks / structures / ctas, each entry `{id, label, rule}`) both fills the chips in the UI (`GET /api/story/presets`) and is inserted into the prompt sent to the AI (`## Playbook for this request`) — edit one place and both change.
- REST: `POST /api/story {idea, durationS, platform, hook, structure, ctaType, series, keywords, tone, audience, brand, cta, sceneLenS, lang, engine}` → `{story, content, engine, usage, fallbackFrom?}`; 1 turn at a time, ≥ 3 seconds apart (429); AI not configured → 503, other errors → 422.
- CLI: `node cli.mjs story --idea … [--platform --hook --structure --cta-type --series --keywords]`; MCP: `generate_story`.
- Handoff: Script Studio writes `whynotfree.pendingStory` (`{story, content, at}`) into `localStorage` and opens the main page; `app.js` reads it on load, fills content + duration, opens the template tab and shows a banner. When building, the job carries `story` only if the content field still matches the received content (if the user edits it by hand, `story` is dropped so the AI rewrites from the new content).
- Check: `node server/test/story-check.mjs [port]` (logic + optional HTTP, no AI key needed).

## Selecting multiple templates at once
Turn on the **Select multiple templates** switch next to the filters, click templates (up to 12; selected cards show their order number), type the content once, click **Build N videos**: the app creates **1 job per template** with the same content, duration, audio, mode, model and scheduled time. With the "Auto" model each job picks by its own template (3D/shader → Opus, 2D → Sonnet). The right panel shows a strip of the selected templates (× removes one, "Clear selection"). "Fit script to template" only works with a single template selected (each template has different content fields). Turning the switch off goes back to single selection (keeping the first template).
The whole batch is validated **before** creating anything (`validateBatch` in `generator/jobs.mjs`): one bad id or a template without guidance means no job is created and the bad ids are reported. Created jobs queue like single jobs (one job at a time).
- REST: `POST /api/jobs/batch {templateIds:["009","045"], content, durationS, mode, model, runAt, audio}` → `201 {jobs:[...]}`; error → `400 {error, badIds}`.
- CLI: `node cli.mjs make --template 009,045,062 --content nd.txt [--mode manual …]` — creates them all then runs them one by one, printing each job (`--json` → `{jobs:[...]}`).
- MCP: `create_video` accepts `templateIds` (array, up to 12) instead of `templateId`, and returns `{count, jobs:[{jobId, templateId, status, promptFile?}]}` (agent mode: read each job's `promptFile`).

## Edit video (re-edit your own footage)
The user brings self-shot footage (talking to camera) and picks an **edit style card**; WhynotFree trims hesitations/retakes, adds Vietnamese captions, zoom, 9:16 reframing, music that ducks under speech, sound effects, and normalises to −14 LUFS. There is an **Edit your video** tab in the UI, plus CLI, REST and MCP; edit in words and re-render without re-analysing.

- Setup (once, re-runnable): `node edit/setup.mjs [--cpu]` → its own venv `edit/.venv` (system Python untouched; needs Python 3.10–3.12 + ffmpeg), Python packages (~670 MB), cuBLAS + cuDNN if there is an NVIDIA GPU (~2 GB), MediaPipe face/person models (21 MB, SHA-256 checked), the Be Vietnam Pro TTF font (assembled from `engine/fonts`), whisper **large-v3** (~3 GB, into `~/.cache/huggingface`). Last line: `READY` / `NEED_PYTHON` / `NEED_FFMPEG` / `NEED_NETWORK` / `NEED_NPM`.
- Run: `node cli.mjs edit <video> --style sach-gon|phu-de-nay-mau|thong-tin-do-hoa [--music nhac.mp3] [--content "extra instructions"] [--target 45] [--draft] [--llm off] [--json]` → `edits/<id>/`.
- Style cards: `edit-styles/<id>.md` = a `---json` block (versioned preset: silence threshold, caption word count, zoom, density, sfx, music) + instructions for the LLM. There are `sach-gon` (trim hesitations, 2–3-word captions, gentle zoom), `phu-de-nay-mau` (word-by-word pop captions, zoom every 1–2 seconds, sfx on each) and `thong-tin-do-hoa` (hardware/price reviews: 2–4-word captions in the lower third, numbers colour themselves, table graphics, light push zoom + whoosh/pop when graphics enter, light lofi music by default).
- **Pick the good parts** (`--target <seconds>`, 15–180; REST/MCP `target`): a long source clip (5–20 minutes) → the LLM reads the whole transcript and picks segments (first segment `hook`, last `end`, in chronological order, whole sentences) so the total narration ≈ target (the code computes it, allowing 0.8–1.3×; if off, the LLM fixes it in one round, and if it is still too long the code drops middle segments). Words outside the segments → `removed` with reason `trim`; hesitations are then trimmed as usual (the LLM only sees the selected part). Segments are not reordered yet (keep[] is always ascending).
- **Graphics layer** (`graphics[]` in the EDL, `edit/graphics.mjs`; only enabled when the style card has a `graphics` block): `counter`, `bar_chart` (2–5 columns growing with the narration), `compare` (A vs B, rows appearing one by one), `spec_table`, `checklist` (ticking one by one), `price_tag`/`sticker` (stamped label), `line_chart` (3–7 points, line drawn progressively), `title_card`. Each item: `type`, `start/end` (source seconds, mapped through the cut trace like captions), `data` (the `at` marks of each row/column/point are also source seconds), `estimate`, `box` (output px, already avoids the face), `face` (face box union while visible).
  - The LLM plans by **word index** (a graphic appears at word `at`, each row at the word the speaker mentions it). The code checks: type/count/length; **every number on a graphic (value and numbers in labels/cells) must appear in the narration** (`edit/numbers.mjs` reads digits "12.990.000", "8GB", "6%" as well as numbers spelled out "mười hai triệu chín trăm", "1 triệu rưỡi", "9 rưỡi"; thousand/million/billion unit changes are allowed), otherwise it must be `estimate: true` (the graphic says "estimate"); large graphics must not overlap each other, small graphics must not overlap each other. Wrong → the LLM fixes it in one round → still wrong → the broken item is dropped.
  - The code keeps each graphic ≥ 1.5 s in the output (adds 0.7 s after the last word, max 14 s, without pushing into a later graphic of the same tier; if there is no room it is dropped + a warning), adds a 1.06× `push` zoom as large graphics enter (the LLM's zoom nearby gives way), sfx whoosh/pop/stamp/tick.
  - Face avoidance: `lumedit faces <edl>` returns the frame union (output, after reframe **and** zoom) every 0.25 s; each graphic takes the union while visible (+28 px), picks the largest free band above/below the face inside the safe area and above the captions, scales down ≥ 0.5× (if it does not fit → dropped + a warning). `validateEdl` re-checks: inside keep, ≥ 1.5 s, ≤ 1 large graphic at a time, no overflow out of the safe area, no face overlap, no mutual overlap.
  - Drawing: the same HyperFrames scene as the captions (`render(t)` pure in t via `VideoScene.define`, GSAP captions `tl.seek(t)`), dark rounded glass (38 px radius) + 1 accent colour (`graphics.accent`), Be Vietnam Pro + Manrope (numbers, `tabular-nums`), pop-in 0.35 s, out 0.22 s. The "frosted" part of the glass is the video blurred right under the graphic box by `lumedit render` (same in/out marks). Draft mode (`--draft`) still renders the graphics layer.
  - Editing in words keeps the graphics plan; graphics whose text got cut are dropped.

```
video ─ edit/ingest.mjs   : full ffprobe (rotation, VFR, HDR, start_time) + SHA-256 → proxy.mov CFR 30 fps, H.264 SDR BT.709,
                            rotated, GOP 1 s, PCM 48 kHz audio, same time axis as the source (t = PTS − start_time)
      ─ lumedit analyze   : whisper large-v3 Vietnamese (GPU) + re-listen to doubtful spots + align marks to the audio (AskEditor),
                            silences, faces (BlazeFace) → analysis.json
      ─ edit/planner.mjs  : Claude (Sonnet, no tools, `--tools ""`) reads the numbered transcript + style card → SEMANTIC PROPOSAL
                            (which word ranges to drop, emphasised words, zoom/sfx at which words, spelling fixes). Code checks it; wrong → LLM fixes one round;
                            still wrong → the broken item is dropped. Code builds the EDL: cut boundaries (+0.22 s after a word because whisper often reports words ending early, −0.10 s before a word), silence removal,
                            zoom density, sfx per zoom → edl.json (checked by edit/edl.mjs)
      ─ lumedit stills    : preview.jpg (16-frame grid, draft captions)
      ─ lumedit render    : 1 turn: Timeline (kept segments, source audio joined with 20 ms crossfade) + Framing (9:16 window around the face) + zoom
                            (+ PIL captions if --draft) → base.mp4; then RE-LISTEN to the cut, compare word by word (clipped/missing words at cuts)
      ─ edit/captions-hf  : main captions = transparent-background HyperFrames scene → captions.webm (VP9 alpha)
      ─ edit/audio.mjs    : original voice + user music (sidechained to the voice, fade at the end) + sfx engine/audio/sfx.mjs → −14 LUFS, ≤ −1.5 dBTP
      ─ ffmpeg            : base + captions + audio → out.mp4 (1080×1920, 30 fps, H.264 + AAC)
      ─ checks            : ffprobe size/fps, LUFS measurement, qc-check (AskEditor: black/still frames, silence, clipping, safe area…),
                            preview-final.jpg (16-frame grid of the output) → result.json
```
- **EDL** (`edit/edl.schema.json`, the source of truth is the zod schema in `edit/edl.mjs`; `node edit/edl.mjs <edl.json>` to check): `version`, `source` (sha256, rotation, VFR, HDR…), `proxy`, `output`, `keep[]` (kept segments, source seconds), `removed[]` (reason + dropped text), `reframe`, `zooms[]`, `captions{style, renderer, maxWords, position, words[], highlights[]}`, `sfx[]`, `music`, `audio{crossfadeMs: 20, keepSourceAudio}`. Every mark is in **source seconds**.
- AskEditor code (MIT) is vendored into `edit/askeditor/` (core + clean-cut/captions/qc-check only); changes are recorded in `edit/askeditor/VENDORED.md`. Python always runs with `-X utf8` (Windows cp1252 breaks Vietnamese text). Env vars: `LUMEDIT_WHISPER` (default `large-v3`), `FX_DEVICE` (`auto|cuda|cpu`; the actual whisper device is written to the analysis step log and `checks.whisperDevice`), `WHYNOTFREE_ENCODER` (`auto|gpu|cpu`, default `auto`: with NVENC the proxy, background and mux steps use `h264_nvenc`, falling back to libx264 on error; `edit/encoder.mjs`), `WHYNOTFREE_CAPTION_LAYER` (`png|webm|webm-fast|mov`, default `png`: a PNG RGBA sequence, ~30% faster than WebM VP9), `EDIT_MODEL` (Claude model, default Sonnet), `LUMEDIT_PYTHON` (Python used to create the venv).
- Synthetic test clip (when no real footage is available): `node edit/test/make-synth.mjs edits/_synth/synth.mp4 [--wide]` (joins the visuals + clean voice of a few jobs, inserts a 1.6 s silence and one aborted-then-retried sentence; writes `.truth.json` alongside).
- **UI**: the "Edit your video" tab next to "Build from template": drag and drop a video (≤ 2 GB), pick a style, music (bundled synth or upload a file), a "proper names" field (used by the AI to fix misheard words; apart from these names it only fixes clearly meaningless words), extra instructions, draft mode; a progress bar with 9 steps, the output video, the **list of words the AI fixed** for review, an edit-in-words field + Render again button, the revision history, the log. If `edit/setup.mjs` has not been run, the tab shows the setup command.
- **REST** (`edit/http.mjs`, same DNS-rebinding protection via Host as the other routes, plus foreign-`Origin` rejection for write calls):
  `GET /api/edit-options` (installed or not, edit styles, music) · `GET /api/edits` · `POST /api/edits` multipart (`video` ≤ 2 GB, `music`?, `style`, `musicStyle`?, `content`?, `names`?, `draft`?; written straight to `edits/<id>/source.*`, never held in RAM) or JSON `{path, style, music?, content?, names?, draft?}` when called from the same machine · `GET /api/edits/:id` (status, step, %, log, `fixes`, `revisions`, `checks`) · `POST /api/edits/:id/revise {instruction}` · `GET /api/edits/:id/manual` (manual edit form) · `POST /api/edits/:id/manual` (JSON patch, see below) · `POST /api/edits/:id/music` (multipart `music` ≤ 200 MB → `{file, name}`) · `DELETE /api/edits/:id` (delete for good; running → 409) · files `/edits/:id/(out.mp4|out-r<n>.mp4|preview.jpg|preview-final.jpg|edl.json)`.
  Upload: `Content-Length` is required, the disk must have ≥ 5× the upload size free (507 otherwise), one upload at a time (429), the multipart buffer always stays ≤ 64 KB + 1 chunk (before the first boundary, part headers, text fields, after the closing boundary; otherwise 400 and the connection is closed); any error after files were written also deletes the whole `edits/<id>` folder. Video and music are ffprobed right when created (no video/audio stream, < 1 s, > 30 minutes → 422) before whisper/LLM runs.
- **Queue**: one edit runs at a time on the whole machine (lock `edits/.edit.lock` created exclusively with `wx`, holding a pid; a dead process's lock is removed under a secondary `.edit.lock.break` lock, also `wx`, so two processes cannot break/hold it at once). Job record `edits/<id>/job.json`: `queued → running → done | error`, `step/pct`. Every time a job is read (UI, REST, MCP, CLI): a `queued/running` job whose pid is dead → automatically `error` (first build) or `done` + `reviseError` (revision), with the reason.
- **Disk cleanup**: after each turn (success or error) delete `proxy.mov`, `captions/lib`, `audio/` except `mix.wav`; keep the source, `edl.json`, `out*.mp4`, `base.mp4` (background), the caption layer (`captions-png/`), `audio/mix.wav`, `captions/index.html`, the log and the small JSON files (analysis, transcript, faces) — manual edits reuse the background/caption layer/mix when the signature in `render.sig.json` matches. Editing in words rebuilds the proxy from the source (~5 s; same parameters so it produces the same file, caption/face caches are reused). Delete for good: the "Delete this edit" button in the UI, `DELETE /api/edits/:id`, `node cli.mjs edit-rm <id>`.
- **Installed or not** (`setupStatus`): python in the venv + the `edit/.venv/.lumedit-ready.json` marker that setup writes after a successful import of every package, plus the list of files that must still exist (whisper model, face/person model, font). Whatever is missing, the UI/REST/MCP reports exactly that.
- **Edit in words** (`reviseEdit`): the LLM reads the transcript with CURRENT-OUTPUT second marks + the current proposal → returns a new proposal, `cut_output` (current-output seconds, the code converts to source seconds via keep and widens edges to whole words) and style knobs (`zoomScale`, `zoomMinGap`, `captionsMaxWords`, `musicGainDb`, `pause`, `sfxOff`). The code rebuilds the EDL and renders from the "preview" step. Each revision n writes a NEW file `out-r<n>.mp4` (Windows locks the file being played, so it never overwrites), the previous one stays; the EDL before revision n is at `versions/edl-<n>.json`; `state.json.out` = the latest. A mid-way error → `edl.json` is restored to the previous version. 2 failed LLM rounds → error reported, old version untouched.
- **Manual edit** (`edit/manual.mjs`, `manualEdit`): no LLM. The JSON patch is strictly validated (unknown keys → 400): `captions {lines: [{start, end, text}] (OUTPUT seconds, *word* = emphasised), highlights: bool, look: style id}`, `music {source: keep|none|synth:<name>|upload:music-up-<n>.<ext>, gainDb −40…0, duck: bool, fadeOut 0…10, start seconds into the track}`, `voice {gainDb −12…12}`, `sfx {on}`, `zooms {remove: [index]}`, `graphics {remove: [id]}`. Only the needed layer is rebuilt: captions/look/emphasis → caption layer + mux; music/voice/sfx → audio mix + mux (no video render); removing zoom/graphics → background (no re-listen) + mux. Produces `out-r<n>.mp4` like editing in words, previous EDL in `versions/edl-<n>.json`; manual edits are saved in `state.manual` and kept across edits in words (manual caption lines are kept only when the cut is unchanged). Draft mode (PIL captions in the background) cannot edit manual captions (409).
- **CLI**: `node cli.mjs edit <video> … [--names "Lumfin, …"]`, `edit-revise <id> "<words>"` (or `--file <f>`: MCP passes the revision text through a file, not argv), `edit-rm <id>`, `edit-show <id> [--json]`, `edit-run <id>`. **MCP**: `edit_video {path, style, music?, notes?, names?, draft?}` (runs in the background, returns editId), `revise_edit {editId, instruction}`, `get_edit {editId?}`.
- **Non-overlapping captions**: the word-group timing rule (the same in `captions-hf.mjs` and `lumedit.py`): join gaps < 0.4 s, minimum 0.25 s but never past the next group's start, groups forced below 0.1 s merge into the next one; `cardOverlaps` checks it — any overlap aborts. (Old bug: a quickly spoken 0.22 s word was stretched to 0.25 s so "TRÀ" overlapped "SỮA".)
- **HyperFrames caption speed** (measured on 23.8 s, 80 groups): 1080p 61 s; `-w 10` 59 s; build at 720p then upscale 51 s / 47 s (blurrier text, not used yet). The real speed-up direction (for later): capture only frames with motion (first 0.2 s of each group + frames where colour changes), keep static frames with ffmpeg.
- Limits: 1 speaker, Vietnamese; footage with loud background music makes the re-listen step drop many words; reframing from 1080p landscape scales a 608×1080 window up to 1080×1920 (blurrier).

## Cutting a long video into reels
A long video (podcast, livestream, talk; up to 4 hours; Vietnamese or English) → the AI listens to all of it, picks self-contained segments, scores them 0–100 with reasons → the user reviews → each segment is built as a normal **edit** (opened/edited in the Studio like any edit). Design: `docs/design/cat-clip-dai.md`.
- **Source**: local file path (file not copied), YouTube link (youtube.com / youtu.be, downloaded with yt-dlp, 1080p max, with progress and a Stop button; only download videos you have the right to use), or an upload (≤ 20 GB). yt-dlp is an optional dependency: the "Install yt-dlp" button in the tab, or `node edit/setup.mjs --ytdlp`; it is called with an argument array (never through a shell), `--ignore-config --no-plugin-dirs --no-playlist`, checks version ≥ 2025.11.12 and warns when older than 120 days.
- **Scan** (`longs/<id>/`): 540p preview + 16 kHz audio in one ffmpeg pass (NVENC if available) → whisper large-v3 in 5-minute chunks (`words/part-NNN.json`, interrupted scans **Resume** and skip finished chunks) in parallel with a visual scan at 5 frames/second (faces, cuts, black bars) → sentence splitting → the AI reads ~10-minute stretches (≤ 3 in parallel, cached) and returns **first/last sentence ids** (boundaries always snap to sentence edges) → dedupe → the AI ranks everything → word-accurate edge snapping (0.10 s / 0.22 s padding, `tight` flag when right next to a neighbouring sentence) → choose how to treat each segment (follow the face / fill the frame / keep the frame, captions, graphics, cut silences or keep the narration) → thumbnails.
- **AI**: uses the provider selected in "Check this machine" (official Anthropic: Sonnet); when unconfigured, or the key is rejected (401/403), it uses the Claude Code CLI like Edit. `LONG_LLM=auto|api|cli`, `LONG_MODEL=<id>`.
- **Review**: segment cards (score, rank, time, title, opening line, reason, treatment badges, warnings), preview the segment, sentence strip around it (click a sentence to listen, "Start"/"End" move the edge to it, ← → buttons nudge by one word), per-segment edit style, treatment override, add a custom segment (minutes:seconds), "Find more segments" (re-runs the AI with a new instruction, no re-scan).
- **Build**: "Build the N selected segments" or "Auto-build the N highest-scored segments"; the "Build automatically when scanning finishes" checkbox on the input screen (skips the review screen). Each reel: cut the segment ±1 s from the source (short edge ≤ 1080, HDR → SDR), create an edit with `keepRange` (only keep narration inside the segment) + `treat`, run the normal Edit pipeline; builds run one after another, Stop = stop after the reel currently building.
- **REST**: `GET /api/long-options`, `GET|POST /api/long-ytdlp`, `GET|POST /api/longs`, `GET|DELETE /api/longs/:id`, `GET /api/longs/:id/transcript?from=&to=`, `POST /api/longs/:id/(resume|cancel|find|build|candidates|drop-preview)`, `PATCH|DELETE /api/longs/:id/candidates/:cid` (`edit/long-http.mjs`).
- **CLI**: `node cli.mjs long <video|url> [--lang auto|vi|en] [--count 12] [--min 20] [--max 60] [--style podcast-trich-doan] [--ratio 9:16] [--has-captions] [--content "…"] [--names "…"] [--auto N]`, `long-show <id> [--json]`, `long-build <id> [--top N | --pick c07,c02] [--style <id>]`, `long-find <id> [--instruction "…"]`, `long-resume <id>`, `long-rm <id>`, `longs`. **MCP**: `cut_long_video {path|url, …, auto?}`, `get_long {longId?}`, `build_reels {longId, ids?|top?, style?}`.
- Current limits: with 2 people in frame it follows the clearest person (the card warns), it does not switch to the current speaker yet; burned-in captions must be declared by the user, they are not detected; each reel still re-transcribes its own short segment.

## Agent gateway
**MCP** (stdio): `node mcp/server.mjs` — tools `list_templates`, `get_template`, `rewrite_script`, `create_video` (`durationS` 3–600 or `"1:30"`; `templateIds` for several templates), `submit_scene`, `preview_job` (returns an image), `render_job`, `get_job`, `list_jobs`, `list_packs`, `inspect_pack`. Template codes: built-in `009` or a pack item `author.pack-name/slug` (pack templates always run locked; `get_template` returns the guidance wrapped as stranger data). MCP has no pack-install tool. Try it: `node scripts/mcp-smoke.mjs`.

**Template packs `.lumpack`** (REST `packs/http.mjs`, write calls reject a foreign Origin with 403): `GET /api/packs`, `GET /api/packs/:id`, `POST /api/packs/inspect` (multipart `file` ≤ 12 MB, writes nothing), `POST /api/packs/install {fileSha256, replace?}` (only the version just inspected, kept 10 minutes), `DELETE /api/packs/:id`, `DELETE /api/packs/:id/items/:kind/:slug` (self-made templates), `POST /api/packs/export`, images `/pack-thumbs/<pack>/<kind>-<slug>.webp`. UI: the *Import pack* button (preview before Install), *My packs* (view, remove, export), labels Built-in / Mine / Community.

**CLI**
```
node cli.mjs templates
node cli.mjs rewrite --template 009 --content nd.txt [--duration 30] [--engine auto|api|claude] [--json]
node cli.mjs make --template 009[,045,062] --content nd.txt [--duration 8|90|1:30] [--mode manual|agent|claude|api|auto] [--at 2026-11-28T07:00] [--json]
node cli.mjs render <jobId> [--quality draft|looks|delivery] [--audio voice.mp3]
node cli.mjs run-due                     # for Windows Task Scheduler
node cli.mjs list | show <jobId>

node engine/preview.mjs <sceneDir> [-o preview.jpg] [--frame 3.5]   # 16-frame grid, or one 1080×1920 frame
node engine/render.mjs  <sceneDir> -o out.mp4 [--audio file]
node engine/fontcheck.mjs <sceneDir> [--readonly]                  # FONT_FALLBACK / OUTSIDE / WEIGHT / DIGITS / SMALL / DONG
```
**REST** (127.0.0.1:4400): `GET /api/templates`, `GET|POST /api/jobs`, `POST /api/jobs/batch` `{templateIds[], …}`, `GET /api/jobs/:id`, `POST /api/rewrite`, `POST /api/jobs/:id/scene` `{html, brief}`, `POST /api/jobs/:id/preview`, `POST /api/jobs/:id/render`, `GET /api/config`. Only accepts Host `127.0.0.1`/`localhost`.

## Folder tree
```
engine/      AUTHORING.md (contract for writing scenes), preview.mjs, render.mjs, fontcheck.mjs, lib.mjs, setup.mjs
             runtime/scene.js (VideoScene + HyperFrames seek bridge + __fontReport), vendor/ & fonts/ (generated)
generator/   jobs.mjs (shared core), rewrite.mjs (script rewrite), prompt.mjs, api.mjs, opencode.mjs, config.mjs
mcp/         server.mjs (MCP stdio)
server/      server.mjs, public/ (single-page UI, no framework)
scripts/     sync-catalog.mjs, make-thumbs.mjs, mcp-smoke.mjs, font-audit.mjs, scan-guidance-fonts.mjs, docs-shots.mjs
docs/        HUONG-DAN-KET-NOI-AGENT.md, img/
templates/   catalog.json (template catalog), GUIDANCE-SPEC.md, guidance/<id>.md, thumbs/<id>.webp (360×640 thumbnail)
             ref/<id>/, private/ (your private reference videos — do not commit)
site/        build.mjs + src/ (intro site), dist/media (demo video, used as sample image/video in the UI if present)
tools/       fetch_refs.py, batch-lumfin.mjs
jobs/<id>/   job.json, PROMPT.md, brief.json, scene/index.html, preview.jpg, out.mp4, log.txt (not committed)
cli.mjs
```

## Template library
`templates/catalog.json` lists more than 100 style templates (id, name, group faceless/ads/multi-style, genre, technique, difficulty, whether it has narration). Each template has one `templates/guidance/<id>.md` file describing the **style in words**: palette, fonts, textures, layout in % of the frame, timeline in seconds, how to build it in code, sound, self-check questions. The scene AI only reads this text and never needs to watch a video.

The repo **does not ship reference videos**. Examples in guidance (venue names, slogans, prices…) are neutral examples only to explain the content-field format; every word on the video comes from your content. Images in the UI template grid are taken in this order: demo video poster (`site/dist/media/<id>.webp`, available after `node site/build.mjs`) → `templates/thumbs/<id>.webp` (keyframe rendered by WhynotFree itself, shipped in the repo so a fresh clone still shows images) → frame of your private reference video → generated SVG poster. Preview videos only exist when the machine has a demo or a private reference video.

## Adding a new template
1. Pick a reference video you own: self-shot, self-made, or one you have the right to use. Record it in `templates/private/refs.json` (private folder, not committed): `[{"id": "106", "file": "D:/quay/mau.mp4"}]` (or `"url"`).
2. `python tools/fetch_refs.py 106` (or `python tools/fetch_refs.py --file D:/quay/mau.mp4 106`) → `templates/ref/106/` with video.mp4, frames/f_01..16.jpg, sheet.jpg.
3. Write `templates/guidance/106.md` in the exact shape of `templates/GUIDANCE-SPEC.md`: describe the style with measurements, neutral content-field examples, only fonts from AUTHORING §4 (`node scripts/scan-guidance-fonts.mjs`) and techniques that run in the engine (AUTHORING §10).
4. `node scripts/sync-catalog.mjs` → adds the template to `templates/catalog.json` (name from the guidance `title`; add a one-sentence `blurb` yourself). The template appears in the UI automatically.
5. Test-build 1 `agent` job, compare `preview.jpg` with `ref/106/sheet.jpg`, and fix the guidance where the AI misunderstood.
6. After rendering, make the thumbnail for the template grid: `node scripts/make-thumbs.mjs 106 <jobId>` → `templates/thumbs/106.webp` (frame at 5.5 s; change with `--at 4`, overwrite with `--force`). Commit this file together with the guidance. `sync-catalog.mjs` lists templates still missing a thumbnail.

## Audio
The scene ships `scene/audio.json` (AUTHORING §9): the engine synthesises background music + sound effects itself (pure JS DSP), speaks Vietnamese narration (VieNeu, edge-tts fallback) or English (Kokoro, edge-tts fallback), mixes to −14 LUFS and muxes it into the MP4 when rendering. Already rendered: `node cli.mjs audio <jobId>`. Mux an existing file: `render.mjs --audio file`.

Music and sound effects need nothing extra (only ffmpeg). **Narration is optional** and needs Python 3.10+:
```
pip install vieneu      # Vietnamese voice on the machine (default, ~1 GB model download on first run; on a weak machine one sentence takes 1–10 minutes)
pip install kokoro soundfile   # English voice on the machine (Kokoro-82M, Apache-2.0, ~330 MB first download; CPU reads one sentence in seconds)
pip install edge-tts    # fallback when VieNeu/Kokoro is missing or broken (needs the network)
```
If VieNeu is missing the UI says "Install the voice: pip install vieneu", if Kokoro is missing it says "Install the English voice: pip install kokoro soundfile", and it automatically uses edge-tts with the same language and gender. Kokoro needs no separate espeak-ng install (the `espeakng-loader` package bundles it); on first run it downloads the model from Hugging Face and the `en_core_web_sm` package. On machines with old torch (< 2.6) it keeps `transformers<4.48` (`pip install "transformers>=4.40,<4.48"`), because transformers 5 disables old torch and Kokoro will not run. `WHYNOTFREE_PYTHON` = the python path when it is not `python`.

Choose audio when creating a job: `{ audio: { music: <style>|"auto"|"none", voice: <voice name>|"auto"|"none", sfx: true|false } }` (REST `POST /api/jobs`, MCP `create_video`, CLI `make --music chill --voice "Trúc Ly" --no-sfx`). `auto` = the AI chooses following §9 of the guidance.
Change the audio of an already built video (without re-rendering the visuals): UI "Audio · change music, voice" in each video, REST `POST /api/jobs/:id/audio {music, voice, sfx}`, MCP `set_audio`, CLI `node cli.mjs audio <jobId> --music epic --voice "Thiện Minh"`. `out.mp4` is always the latest version, older ones stay in `versions/out-<n>.mp4` (+ `audio-<n>.json`), the silent video is `out.silent.mp4`. Picking a voice when there is no narration yet → the AI writes a short narration (api → claude, like "Rewrite script").
**English voices** (`lang: "en"`, Kokoro): `af_heart` Heart (US, female, default) · `af_bella` Bella (US, female) · `am_michael` Michael (US, male) · `am_fenrir` Fenrir (US, male) · `bf_emma` Emma (UK, female) · `bm_george` George (UK, male). Other Kokoro voices are accepted too (`am_puck`…). edge-tts fallback: `af_*` → `en-US-AvaMultilingualNeural`, `am_*` → `en-US-AndrewNeural`, `bf_*` → `en-GB-SoniaNeural`, `bm_*` → `en-GB-RyanNeural`; you can also pick one directly with `edge:en-US-AvaMultilingualNeural`…
Every voice in `GET /api/audio/options` has `lang: "vi"|"en"`; the UI groups them as Vietnamese / English. `voice: "auto"` guesses the language from the content (Vietnamese diacritics → vi, otherwise en); for en the AI writes English narration, default voice `af_heart`. Picking a voice whose language differs from the current narration (e.g. Vietnamese narration, `am_michael` chosen) → the old narration is dropped and the AI rewrites it in the voice's language. English narration: the engine reads numbers the English way (`12%` → twelve percent, `$4.99` → four dollars and ninety-nine cents, `$1.5M` → one point five million dollars, `2024` → twenty twenty-four, `1st`, `the 1990s`).
Options + listening samples: `GET /api/audio/options`, `GET /api/audio/preview?style=chill`, `GET /api/audio/preview?voice=Hải Đăng&text=...`, `?voice=af_heart` (English sample sentence) (cached in `engine/audio/samples/`). Hear all sound effects: `engine/audio/samples/sfx-all.wav` (regenerate: `node engine/audio/samples.mjs`).
## Engine
HyperFrames (npm `hyperframes`, Apache-2.0) runs through the local CLI with telemetry/update checks disabled. HyperFrames' machine-wide render lock is disabled and replaced by our own queue (`WHYNOTFREE_HF_SLOTS`). Runtime `scene.js` registers `window.__timelines.main` for HyperFrames and exposes `window.__scene.seek(t)` so the capture backend can be swapped if needed.

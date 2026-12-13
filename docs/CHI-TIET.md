# LumReels — tài liệu chi tiết

[← Về README](../README.md)

## Phạm vi chạy
Chạy cục bộ trên 1 máy (đang dùng trên Windows 11). Server chỉ bind 127.0.0.1.

## Cài và chạy
Cần: Node ≥ 22, ffmpeg/ffprobe trong PATH, Google Chrome.
```
npm install          # postinstall: chép three/gsap vào engine/vendor, 25 họ font OFL có tiếng Việt vào engine/fonts
npm start            # UI + API ở http://127.0.0.1:4400 (chỉ bind 127.0.0.1)
```
`.env` ở gốc (tuỳ chọn, không commit):
| Biến | Ý nghĩa |
|---|---|
| `ANTHROPIC_API_KEY` | bật chế độ `api` (app tự viết cảnh bằng Claude API) |
| `GEN_MODEL` / `REVIEW_MODEL` / `REVIEW_ROUNDS` | model viết cảnh (mặc định `claude-haiku-5-5`) / model nhìn preview và sửa (`claude-opus-5-5`) / số vòng duyệt (≤ 2) |
| `OUTPUT_DIR` | render xong chép MP4 vào đây, vd thư mục Google Drive for Desktop |
| `PORT`, `VIDEOAI_MODE` | cổng; chế độ mặc định của web (`auto`) |
| `CLAUDE_BIN` | đường dẫn `claude` nếu không có trong PATH |
| `REWRITE_MODEL` / `REWRITE_ENGINE` | model cho nút "Khớp kịch bản vào mẫu" ở chế độ api (mặc định `claude-haiku-5-5`) / ép engine `api` hoặc `claude` (mặc định `auto`) |
| `LUMREELS_HF_SLOTS` | số HyperFrames chạy song song trên máy (mặc định 3) |
| `VIDEOAI_FONTCHECK=0` | tắt kiểm font lúc preview/render |
| Model theo job | ô "Model viết cảnh" trên UI, `model` trong `POST /api/jobs` / MCP `create_video`, CLI `--model`: `auto` (mặc định: Opus cho mẫu 3D/shader, Sonnet cho mẫu 2D), `opus`, `sonnet`, `haiku`. Áp cho chế độ `claude` và `api` (api dùng thay `GEN_MODEL`). Đo mẫu 010 (2D): Opus 1,25 USD → Sonnet 0,67 USD quy giá API |
| `LUMREELS_FULL_PROMPT=1` | nạp nguyên AUTHORING + guidance và cho 2 vòng sửa như bản cũ (mặc định: đề đã gọt theo kỹ thuật/font của mẫu, 1 vòng sửa, gom thao tác vào ít lượt; đo trên 3 mẫu: rẻ hơn ~20%) |

Hướng dẫn nối agent (có hình): [docs/HUONG-DAN-KET-NOI-AGENT.md](HUONG-DAN-KET-NOI-AGENT.md).

## Luồng
```
job {templateId, content, durationS=8 (3 giây → 10 phút; "90" hoặc "1:30"), aspect=9:16, mode, runAt?}
  ├─ runAt ở tương lai → scheduled; server (15 giây/lần) hoặc `node cli.mjs run-due` chạy khi tới giờ
  └─ generator/prompt.mjs : PROMPT.md = nội dung + templates/guidance/<id>.md + engine/AUTHORING.md + luật chung
      ├─ auto   : api (có khoá) → opencode (có lệnh opencode) → manual
      ├─ api    : Anthropic Messages API: GEN_MODEL viết brief.json + scene; REVIEW_MODEL nhìn preview.jpg (+ ref-sheet.jpg nếu máy có),
      │           đối chiếu §12 Tự kiểm, sửa ≤ 2 vòng. Token + chi phí ghi vào job.json (usage)
      ├─ opencode: `opencode run` (headless) trong jobs/<id>/, không tool ngoài thư mục job
      └─ manual (= agent) : dừng ở waiting_agent; agent ngoài viết cảnh (submit_scene / ghi file) rồi render
  └─ engine/preview.mjs → preview.jpg (lưới 4×4 khung 0,0 / 0,5 / … / 7,5s) + kiểm font + bắt lỗi shader
  └─ engine/render.mjs  → out.mp4 (H.264, yuv420p, 1080×1920, 30fps) → chép ra OUTPUT_DIR
```
Trạng thái: `scheduled → queued → generating → (waiting_agent) → previewing → rendering → done | error`.

**Video dài** (> 12 giây): PROMPT dặn AI chia thành nhiều cảnh 6–10 giây nối nhau theo §10 của guidance, giữ phần tử xuyên suốt, mỗi khung là hàm thuần của t, `render(t)` < 1 giây. Render tăng theo tỉ lệ (video 8 giây ≈ 20–60 giây render → 1:30 ≈ 4–11 phút; 10:00 ≈ 25–75 phút). Mỗi lượt HyperFrames được giới hạn 10 phút + 2 phút cho mỗi 8 giây video (trần 3 giờ); OpenCode viết cảnh được 25 phút, video > 1 phút thêm 5 phút mỗi phút (trần 90 phút).

## Khớp kịch bản vào mẫu
Nút **Khớp kịch bản vào mẫu** (Fit script to template) cạnh ô Nội dung (và `POST /api/rewrite {templateId, content, durationS}` → `{script, notes, engine, usage}`, CLI `node cli.mjs rewrite`, MCP `rewrite_script`): AI đọc §1–§3 và §10 guidance của mẫu, viết lại nội dung thành các ô nội dung đúng giới hạn ký tự, chia cảnh theo thời lượng; giữ ý, số liệu, thương hiệu, CTA; không bịa số liệu thật. Nội dung ≤ 4000 ký tự, tối đa 90 giây/lượt, server chỉ chạy 1 lượt một lúc (cách nhau ≥ 3 giây). Lõi: `generator/rewrite.mjs`. Kịch bản thường được tạo trước ở Script Studio (`/script`), bấm **Send to video builder** để đưa sang ô Nội dung kèm `story`, rồi mới chọn mẫu và khớp.
Engine: `api` (nhà cung cấp đang chọn, mặc định FreeLLMAPI, model `REWRITE_MODEL`) → `opencode` (OpenCode headless, chạy trong thư mục tạm trống) → chưa có cả hai thì báo "Chưa cấu hình AI". Ở `auto`, lỗi khoá API (401/403) hoặc lỗi tạm thời (5xx, 429, mạng, timeout) mà máy có OpenCode thì tự chuyển sang `opencode` và ghi rõ trong kết quả (`fallbackFrom`).

## Story & Script Studio
Trang riêng `/script` (**Script Studio**) viết kịch bản câu chuyện *trước khi* chọn mẫu: ý tưởng → JSON có cấu trúc (beat, từng cảnh, on-screen, lời đọc, thời lượng khớp) → gửi sang trang dựng video. Lõi: `generator/story.mjs`.

- Giao diện: `server/public/script.html` + `script.css` + `script.js`; form gồm ý tưởng, nền tảng, góc hook, cấu trúc, kiểu CTA, thời lượng, giọng điệu, người xem, thương hiệu, series, từ khoá. Các nhóm chọn dùng chip `role="radio"`, nhãn dài nằm trong `title`/`aria-label`.
- Playbook: `STORY_PRESETS` (platforms / hooks / structures / ctas, mỗi mục `{id, label, rule}`) vừa đổ vào chip trong UI (`GET /api/story/presets`) vừa được chèn vào đề gửi AI (`## Playbook for this request`) — sửa một chỗ là đổi cả hai.
- REST: `POST /api/story {idea, durationS, platform, hook, structure, ctaType, series, keywords, tone, audience, brand, cta, sceneLenS, lang, engine}` → `{story, content, engine, usage, fallbackFrom?}`; 1 lượt mỗi lúc, cách nhau ≥ 3 giây (429); chưa cấu hình AI → 503, lỗi khác → 422.
- CLI: `node cli.mjs story --idea … [--platform --hook --structure --cta-type --series --keywords]`; MCP: `generate_story`.
- Bàn giao: Script Studio ghi `lumreels.pendingStory` (`{story, content, at}`) vào `localStorage` rồi mở trang chính; `app.js` đọc khi tải, điền nội dung + thời lượng, mở tab mẫu và hiện banner. Khi dựng, job chỉ mang `story` nếu ô nội dung vẫn đúng nội dung đã nhận (người dùng sửa tay thì bỏ `story` để AI viết lại theo nội dung mới).
- Kiểm: `node server/test/story-check.mjs [port]` (logic + HTTP tuỳ chọn, không cần khoá AI).

## Chọn nhiều mẫu cùng lúc
Bật công tắc **Chọn nhiều mẫu** cạnh bộ lọc, bấm các mẫu (tối đa 12; thẻ đang chọn có số thứ tự), gõ nội dung một lần, bấm **Dựng N video**: app tạo **1 job cho mỗi mẫu**, cùng nội dung, thời lượng, âm thanh, chế độ, model, giờ hẹn. Model "Tự chọn" thì mỗi job tự chọn theo mẫu của nó (3D/shader → Opus, 2D → Sonnet). Khung bên phải hiện dải ảnh các mẫu đã chọn (× để bỏ từng mẫu, "Bỏ chọn hết"). "Khớp kịch bản vào mẫu" chỉ dùng khi chọn 1 mẫu (mỗi mẫu có ô nội dung khác nhau). Tắt công tắc thì quay về chọn 1 (giữ mẫu đầu tiên).
Cả lô được kiểm **trước** khi tạo (`validateBatch` trong `generator/jobs.mjs`): 1 id sai hoặc chưa có guidance thì không tạo job nào và báo rõ id nào. Job tạo xong xếp hàng như job đơn (mỗi lúc chạy 1 job).
- REST: `POST /api/jobs/batch {templateIds:["009","045"], content, durationS, mode, model, runAt, audio}` → `201 {jobs:[...]}`; lỗi → `400 {error, badIds}`.
- CLI: `node cli.mjs make --template 009,045,062 --content nd.txt [--mode manual …]` — tạo hết rồi chạy lần lượt, in từng job (`--json` → `{jobs:[...]}`).
- MCP: `create_video` nhận `templateIds` (mảng, tối đa 12) thay cho `templateId`, trả `{count, jobs:[{jobId, templateId, status, promptFile?}]}` (chế độ agent: đọc `promptFile` của từng job).

## Edit video (dựng lại video tự quay)
Người dùng đưa video tự quay (nói trước máy), chọn **thẻ kiểu edit**; LumReels tự cắt chỗ ngập ngừng/nói lại, thêm phụ đề tiếng Việt, zoom, reframe 9:16, nhạc tự hạ khi nói, tiếng động, chỉnh −14 LUFS. Có tab **Edit video của bạn** trên giao diện, CLI, REST và MCP; sửa bằng lời rồi render lại mà không phân tích lại.

- Cài (một lần, chạy lại được): `node edit/setup.mjs [--cpu]` → venv riêng `edit/.venv` (không đụng Python hệ thống; cần Python 3.10–3.12 + ffmpeg), gói Python (~670 MB), cuBLAS + cuDNN nếu có GPU NVIDIA (~2 GB), model mặt/người MediaPipe (21 MB, kiểm SHA-256), font Be Vietnam Pro TTF (ghép từ `engine/fonts`), whisper **large-v3** (~3 GB, vào `~/.cache/huggingface`). Dòng cuối: `READY` / `NEED_PYTHON` / `NEED_FFMPEG` / `NEED_NETWORK` / `NEED_NPM`.
- Chạy: `node cli.mjs edit <video> --style sach-gon|phu-de-nay-mau|thong-tin-do-hoa [--music nhac.mp3] [--content "dặn thêm"] [--target 45] [--draft] [--llm off] [--json]` → `edits/<id>/`.
- Thẻ kiểu: `edit-styles/<id>.md` = khối `---json` (preset có version: ngưỡng lặng, số chữ phụ đề, zoom, mật độ, sfx, nhạc) + hướng dẫn cho LLM. Có `sach-gon` (cắt ngập ngừng, phụ đề 2–3 chữ, zoom nhẹ), `phu-de-nay-mau` (từng chữ nảy màu, zoom 1–2 giây/cú, sfx mỗi cú) và `thong-tin-do-hoa` (review phần cứng/giá: phụ đề 2–4 chữ ở 1/3 dưới, số tự tô màu, đồ hoạ bảng biểu, zoom đẩy nhẹ + whoosh/pop khi đồ hoạ vào, nhạc lofi nhẹ mặc định).
- **Chọn đoạn hay** (`--target <giây>`, 15–180; REST/MCP `target`): clip nguồn dài (5–20 phút) → LLM đọc cả lời chép, chọn các đoạn (đoạn đầu `hook`, cuối `end`, theo thứ tự thời gian, trọn câu) sao cho tổng lời ≈ target (code tính, cho phép 0,8–1,3×; sai thì LLM sửa 1 vòng, vẫn quá dài thì code bỏ bớt đoạn giữa). Chữ ngoài các đoạn → `removed` lý do `trim`; sau đó cắt ngập ngừng như thường (LLM chỉ thấy phần đã chọn). Chưa đảo thứ tự đoạn (keep[] luôn tăng dần).
- **Lớp đồ hoạ** (`graphics[]` trong EDL, `edit/graphics.mjs`; thẻ kiểu có khối `graphics` mới bật): `counter`, `bar_chart` (2–5 cột mọc theo lời), `compare` (A vs B, dòng hiện dần), `spec_table`, `checklist` (tick dần), `price_tag`/`sticker` (tem dập), `line_chart` (3–7 điểm, đường vẽ dần), `title_card`. Mỗi mục: `type`, `start/end` (giây nguồn, map qua vết cắt như phụ đề), `data` (mốc `at` của từng dòng/cột/điểm cũng là giây nguồn), `estimate`, `box` (px bản ra, đã né mặt), `face` (hợp khung mặt lúc hiện).
  - LLM lập kế hoạch theo **chỉ số chữ** (đồ hoạ hiện ở chữ `at`, từng dòng ở chữ người nói nhắc tới). Code kiểm: loại/số mục/độ dài chữ; **mọi số trên đồ hoạ (value và số trong nhãn/ô) phải có trong lời** (`edit/numbers.mjs` đọc cả chữ số "12.990.000", "8GB", "6%" lẫn số đọc bằng chữ "mười hai triệu chín trăm", "1 triệu rưỡi", "9 rưỡi"; cho phép đổi đơn vị nghìn/triệu/tỷ), không thì phải `estimate: true` (đồ hoạ ghi "ước tính"); đồ hoạ lớn không chồng nhau, đồ hoạ nhỏ không chồng nhau. Sai → LLM sửa 1 vòng → vẫn sai thì bỏ mục hỏng.
  - Code giữ mỗi đồ hoạ ≥ 1,5 s bản ra (thêm 0,7 s sau chữ cuối, tối đa 14 s, không lấn đồ hoạ cùng hạng sau; không đủ chỗ thì bỏ + cảnh báo), thêm zoom `push` 1,06× khi đồ hoạ lớn vào (zoom của LLM gần đó nhường), sfx whoosh/pop/stamp/tick.
  - Né mặt: `lumedit faces <edl>` trả khung đầu (bản ra, sau reframe **và** zoom) mỗi 0,25 s; mỗi đồ hoạ lấy hợp khung trong lúc hiện (+28 px), chọn dải trống lớn nhất trên/dưới mặt trong vùng an toàn và trên phụ đề, thu nhỏ ≥ 0,5× (không vừa → bỏ + cảnh báo). `validateEdl` kiểm lại: trong keep, ≥ 1,5 s, ≤ 1 đồ hoạ lớn cùng lúc, không tràn vùng an toàn, không đè mặt, không đè nhau.
  - Vẽ: cùng cảnh HyperFrames của phụ đề (`render(t)` thuần theo t qua `VideoScene.define`, phụ đề GSAP `tl.seek(t)`), kính tối bo góc 38 px + 1 màu nhấn (`graphics.accent`), Be Vietnam Pro + Manrope (số, `tabular-nums`), vào bật nảy 0,35 s, ra 0,22 s. Phần "mờ" của kính do `lumedit render` làm mờ video ngay dưới khung đồ hoạ (cùng mốc vào/ra). Bản nháp (`--draft`) vẫn render lớp đồ hoạ.
  - Sửa bằng lời giữ nguyên kế hoạch đồ hoạ; đồ hoạ có chữ bị cắt thì bỏ.

```
video ─ edit/ingest.mjs   : ffprobe đủ (xoay, VFR, HDR, start_time) + SHA-256 → proxy.mov CFR 30 fps, H.264 SDR BT.709,
                            đã xoay, GOP 1 s, tiếng PCM 48 kHz, cùng trục thời gian với nguồn (t = PTS − start_time)
      ─ lumedit analyze   : whisper large-v3 tiếng Việt (GPU) + nghe lại chỗ nghi ngờ + canh mốc theo tiếng (AskEditor),
                            khoảng lặng, mặt (BlazeFace) → analysis.json
      ─ edit/planner.mjs  : Claude (Sonnet, không tool, `--tools ""`) đọc lời chép đánh số + thẻ kiểu → ĐỀ XUẤT NGỮ NGHĨA
                            (bỏ khoảng chữ nào, chữ nhấn, zoom/sfx ở chữ nào, sửa chính tả). Code kiểm; sai → LLM sửa 1 vòng;
                            vẫn sai → bỏ mục hỏng. Code dựng EDL: biên cắt (+0,22 s sau chữ vì whisper hay báo hết chữ sớm, −0,10 s trước chữ), rút lặng,
                            mật độ zoom, sfx theo zoom → edl.json (kiểm bằng edit/edl.mjs)
      ─ lumedit stills    : preview.jpg (lưới 16 khung, phụ đề nháp)
      ─ lumedit render    : 1 lượt: Timeline (đoạn giữ, tiếng gốc nối crossfade 20 ms) + Framing (cửa sổ 9:16 theo mặt) + zoom
                            (+ phụ đề PIL nếu --draft) → base.mp4; rồi NGHE LẠI bản cắt, so từng chữ (lẹm/mất chữ ở vết cắt)
      ─ edit/captions-hf  : phụ đề bản chính = cảnh HyperFrames nền trong suốt → captions.webm (VP9 alpha)
      ─ edit/audio.mjs    : giọng gốc + nhạc người dùng (sidechain theo giọng, fade cuối) + sfx engine/audio/sfx.mjs → −14 LUFS, ≤ −1,5 dBTP
      ─ ffmpeg            : base + phụ đề + tiếng → out.mp4 (1080×1920, 30 fps, H.264 + AAC)
      ─ kiểm              : ffprobe kích thước/fps, đo LUFS, qc-check (AskEditor: khung đen/đứng, lặng, clipping, vùng an toàn…),
                            preview-final.jpg (lưới 16 khung bản ra) → result.json
```
- **EDL** (`edit/edl.schema.json`, nguồn sự thật là zod trong `edit/edl.mjs`; `node edit/edl.mjs <edl.json>` để kiểm): `version`, `source` (sha256, xoay, VFR, HDR…), `proxy`, `output`, `keep[]` (đoạn giữ, giây nguồn), `removed[]` (lý do + chữ bị bỏ), `reframe`, `zooms[]`, `captions{style, renderer, maxWords, position, words[], highlights[]}`, `sfx[]`, `music`, `audio{crossfadeMs: 20, keepSourceAudio}`. Mọi mốc là **giây của nguồn**.
- Mã AskEditor (MIT) chép vào `edit/askeditor/` (chỉ lõi + clean-cut/captions/qc-check); chỗ sửa ghi trong `edit/askeditor/VENDORED.md`. Python luôn chạy với `-X utf8` (Windows cp1252 làm vỡ chữ Việt). Biến: `LUMEDIT_WHISPER` (mặc định `large-v3`), `FX_DEVICE` (`auto|cuda|cpu`; thiết bị whisper thật ghi trong log bước phân tích và `checks.whisperDevice`), `LUMREELS_ENCODER` (`auto|gpu|cpu`, mặc định `auto`: có NVENC thì proxy, nền và bước ghép mã hoá `h264_nvenc`, lỗi thì tự quay về libx264; `edit/encoder.mjs`), `LUMREELS_CAPTION_LAYER` (`png|webm|webm-fast|mov`, mặc định `png`: chuỗi PNG RGBA, nhanh hơn WebM VP9 ~30%), `EDIT_MODEL` (model Claude, mặc định Sonnet), `LUMEDIT_PYTHON` (Python dùng để tạo venv).
- Clip thử tổng hợp (khi chưa có clip người thật): `node edit/test/make-synth.mjs edits/_synth/synth.mp4 [--wide]` (nối hình + giọng sạch của vài job, chèn 1 khoảng lặng 1,6 s và 1 câu nói dở rồi nói lại; ghi kèm `.truth.json`).
- **Giao diện**: tab "Edit video của bạn" cạnh "Dựng từ mẫu": kéo thả video (≤ 2 GB), chọn kiểu, nhạc (tổng hợp có sẵn hoặc tải file), ô "tên riêng" (AI dùng để sửa chữ máy nghe sai, ngoài các tên này chỉ sửa chữ vô nghĩa rõ ràng), ô dặn thêm, bản nháp; thanh tiến độ theo 9 bước, video ra, **danh sách chữ AI đã sửa** để người xem lại, ô sửa bằng lời + nút Render lại, các lần sửa, nhật ký. Chưa cài `edit/setup.mjs` thì tab hiện lệnh cài.
- **REST** (`edit/http.mjs`, cùng chống DNS rebinding qua Host như các route khác, thêm chặn `Origin` lạ cho lệnh ghi):
  `GET /api/edit-options` (đã cài chưa, kiểu edit, nhạc) · `GET /api/edits` · `POST /api/edits` multipart (`video` ≤ 2 GB, `music`?, `style`, `musicStyle`?, `content`?, `names`?, `draft`?; ghi thẳng ra `edits/<id>/source.*`, không giữ trong RAM) hoặc JSON `{path, style, music?, content?, names?, draft?}` khi gọi từ máy · `GET /api/edits/:id` (trạng thái, bước, %, log, `fixes`, `revisions`, `checks`) · `POST /api/edits/:id/revise {instruction}` · `GET /api/edits/:id/manual` (bảng chỉnh tay) · `POST /api/edits/:id/manual` (bản vá JSON, xem dưới) · `POST /api/edits/:id/music` (multipart `music` ≤ 200 MB → `{file, name}`) · `DELETE /api/edits/:id` (xoá hẳn; đang chạy → 409) · file `/edits/:id/(out.mp4|out-r<n>.mp4|preview.jpg|preview-final.jpg|edl.json)`.
  Upload: phải có `Content-Length`, ổ đĩa phải trống ≥ 5× cỡ upload (507 nếu không), mỗi lúc nhận 1 upload (429), bộ đệm multipart luôn ≤ 64 KB + 1 chunk (trước dấu phân cách đầu, đầu phần, trường chữ, sau dấu kết thúc; quá thì 400 và đóng kết nối); lỗi nào sau khi đã ghi file cũng xoá cả thư mục `edits/<id>`. Video và nhạc được ffprobe ngay khi tạo (không có hình/tiếng, < 1 s, > 30 phút → 422) trước khi chạy whisper/LLM.
- **Hàng chờ**: mỗi lúc 1 edit chạy trên cả máy (khoá `edits/.edit.lock` tạo độc quyền `wx`, có pid; khoá của tiến trình đã chết được gỡ dưới khoá phụ `.edit.lock.break` cũng `wx`, nên 2 tiến trình không thể cùng gỡ/cùng giữ). Hồ sơ `edits/<id>/job.json`: `queued → running → done | error`, `step/pct`. Mỗi lần đọc job (UI, REST, MCP, CLI): job `queued/running` mà pid đã chết → tự chuyển `error` (dựng lần đầu) hoặc `done` + `reviseError` (lần sửa), kèm lý do.
- **Dọn đĩa**: xong mỗi lượt (được hay lỗi) xoá `proxy.mov`, `captions/lib`, `audio/` trừ `mix.wav`; giữ nguồn, `edl.json`, `out*.mp4`, `base.mp4` (nền), lớp chữ (`captions-png/`), `audio/mix.wav`, `captions/index.html`, log và các JSON nhỏ (phân tích, chép lời, mặt) — chỉnh tay dùng lại nền/lớp chữ/bản trộn khi chữ ký trong `render.sig.json` khớp. Sửa bằng lời dựng lại proxy từ nguồn (~5 s; cùng thông số nên ra đúng file cũ, cache chữ/mặt dùng lại). Xoá hẳn: nút "Xoá bản dựng này" trên UI, `DELETE /api/edits/:id`, `node cli.mjs edit-rm <id>`.
- **Đã cài chưa** (`setupStatus`): python trong venv + dấu `edit/.venv/.lumedit-ready.json` do setup ghi sau khi import thử đủ gói, kèm danh sách file phải còn (model whisper, model mặt/người, font). Thiếu gì UI/REST/MCP báo đúng cái thiếu.
- **Sửa bằng lời** (`reviseEdit`): LLM đọc lời chép kèm mốc giây BẢN HIỆN TẠI + đề xuất hiện tại → trả đề xuất mới, `cut_output` (giây bản hiện tại, code đổi sang giây nguồn theo keep và nới mép cho trọn chữ) và núm kiểu (`zoomScale`, `zoomMinGap`, `captionsMaxWords`, `musicGainDb`, `pause`, `sfxOff`). Code dựng lại EDL, render từ bước "xem trước". Mỗi lần sửa n ra file MỚI `out-r<n>.mp4` (Windows khoá file đang phát nên không ghi đè), bản trước giữ nguyên; EDL trước lần sửa n ở `versions/edl-<n>.json`; `state.json.out` = bản mới nhất. Lỗi giữa chừng → trả `edl.json` về bản trước. LLM sai 2 vòng → báo lỗi, bản cũ giữ nguyên.
- **Chỉnh tay** (`edit/manual.mjs`, `manualEdit`): không LLM. Bản vá JSON kiểm chặt (khoá lạ → 400): `captions {lines: [{start, end, text}] (giây BẢN RA, *chữ* = chữ nhấn), highlights: bool, look: id kiểu}`, `music {source: keep|none|synth:<tên>|upload:music-up-<n>.<đuôi>, gainDb −40…0, duck: bool, fadeOut 0…10, start giây bài nhạc}`, `voice {gainDb −12…12}`, `sfx {on}`, `zooms {remove: [số thứ tự]}`, `graphics {remove: [id]}`. Chỉ dựng lại lớp cần: phụ đề/look/chữ nhấn → lớp chữ + ghép; nhạc/giọng/sfx → trộn tiếng + ghép (không render hình); xoá zoom/đồ hoạ → nền (không nghe lại) + ghép. Ra `out-r<n>.mp4` như sửa bằng lời, EDL trước ở `versions/edl-<n>.json`; chỉnh tay lưu ở `state.manual` và được giữ khi sửa bằng lời (dòng phụ đề tay chỉ giữ khi phần cắt không đổi). Bản nháp (phụ đề PIL trong nền) không sửa phụ đề tay được (409).
- **CLI**: `node cli.mjs edit <video> … [--names "Lumfin, …"]`, `edit-revise <id> "<lời>"` (hoặc `--file <f>`: MCP truyền lời sửa qua file, không qua argv), `edit-rm <id>`, `edit-show <id> [--json]`, `edit-run <id>`. **MCP**: `edit_video {path, style, music?, notes?, names?, draft?}` (chạy nền, trả editId), `revise_edit {editId, instruction}`, `get_edit {editId?}`.
- **Phụ đề không chồng nhau**: luật thời gian nhóm chữ (giống nhau ở `captions-hf.mjs` và `lumedit.py`): nối khe < 0,4 s, tối thiểu 0,25 s nhưng không bao giờ quá điểm bắt đầu của nhóm sau, nhóm bị ép < 0,1 s gộp vào nhóm sau; kiểm `cardOverlaps` — có chồng là dừng. (Lỗi cũ: chữ nói nhanh 0,22 s bị kéo lên 0,25 s nên "TRÀ" đè "SỮA".)
- **Tốc độ phụ đề HyperFrames** (đo trên 23,8 s, 80 nhóm): 1080p 61 s; `-w 10` 59 s; dựng ở 720p rồi phóng 51 s / 47 s (chữ mờ hơn, chưa dùng). Hướng tăng tốc thật (để sau): chỉ chụp khung có chuyển động (0,2 s đầu mỗi nhóm + khung đổi màu), giữ các khung tĩnh bằng ffmpeg.
- Giới hạn: 1 người nói, tiếng Việt; footage có nhạc nền to làm bước nghe lại loại nhiều chữ; reframe từ 1080p ngang phóng cửa sổ 608×1080 lên 1080×1920 (mờ hơn).

## Cắt clip dài thành reels
Video dài (podcast, livestream, buổi nói chuyện; tới 4 giờ; tiếng Việt hoặc Anh) → AI nghe hết, chọn các đoạn đứng riêng được, chấm điểm 0–100 kèm lý do → người dùng duyệt → mỗi đoạn dựng thành 1 **edit thường** (mở/sửa trong Studio như mọi edit). Thiết kế: `docs/design/cat-clip-dai.md`.
- **Nguồn**: đường dẫn file trên máy (không chép file), link YouTube (youtube.com / youtu.be, tải bằng yt-dlp, tối đa 1080p, có tiến độ và nút Dừng; chỉ tải video người dùng có quyền dùng), hoặc tải lên (≤ 20 GB). yt-dlp là phụ thuộc tuỳ chọn: nút "Cài yt-dlp" trong tab, hoặc `node edit/setup.mjs --ytdlp`; gọi bằng mảng tham số (không qua shell), `--ignore-config --no-plugin-dirs --no-playlist`, kiểm phiên bản ≥ 2025.11.12 và báo khi quá 120 ngày.
- **Quét** (`longs/<id>/`): bản xem trước 540p + tiếng 16 kHz trong 1 lượt ffmpeg (NVENC nếu có) → whisper large-v3 theo khối 5 phút (`words/part-NNN.json`, ngắt giữa chừng thì **Chạy tiếp** bỏ qua khối đã xong) song song với quét hình 5 khung/giây (mặt, cảnh cắt, viền đen) → tách câu → AI đọc từng khúc ~10 phút (≤ 3 lượt song song, có cache) trả **id câu đầu/cuối** (ranh giới luôn trùng mép câu) → khử trùng → AI xếp hạng chung → bắt mép theo chữ (đệm 0,10 s / 0,22 s, cờ `tight` khi sát câu bên cạnh) → chọn cách xử lý từng đoạn (bám mặt / lấp khung / giữ khung, phụ đề, đồ hoạ, cắt khoảng lặng hay giữ nguyên lời) → ảnh nhỏ.
- **AI**: dùng nhà cung cấp đang chọn trong "Kiểm tra máy" (Anthropic chính chủ: Sonnet); chưa cấu hình, hoặc khoá bị từ chối (401/403), thì dùng Claude Code CLI như Edit. `LONG_LLM=auto|api|cli`, `LONG_MODEL=<id>`.
- **Duyệt**: thẻ đoạn (điểm, hạng, giờ, tiêu đề, câu mở, lý do, huy hiệu cách xử lý, cảnh báo), xem đoạn trên bản xem trước, dải câu quanh đoạn (bấm câu để nghe, "Đầu"/"Cuối" dời mép tới câu đó, nút ← → nhích 1 chữ), kiểu edit riêng từng đoạn, ghi đè cách xử lý, thêm đoạn tự chọn (phút:giây), "Tìm thêm đoạn" (chạy lại AI với lời dặn mới, không quét lại).
- **Dựng**: "Dựng N đoạn đã chọn" hoặc "Tự dựng N đoạn điểm cao nhất"; ô "Quét xong tự dựng luôn" ở màn nhập (không dừng ở màn duyệt). Mỗi reel: cắt nguồn đoạn ±1 s (cạnh ngắn ≤ 1080, HDR → SDR), tạo edit với `keepRange` (chỉ giữ lời trong đoạn) + `treat`, chạy pipeline Edit bình thường; dựng lần lượt, Dừng = dừng sau reel đang dựng.
- **REST**: `GET /api/long-options`, `GET|POST /api/long-ytdlp`, `GET|POST /api/longs`, `GET|DELETE /api/longs/:id`, `GET /api/longs/:id/transcript?from=&to=`, `POST /api/longs/:id/(resume|cancel|find|build|candidates|drop-preview)`, `PATCH|DELETE /api/longs/:id/candidates/:cid` (`edit/long-http.mjs`).
- **CLI**: `node cli.mjs long <video|url> [--lang auto|vi|en] [--count 12] [--min 20] [--max 60] [--style podcast-trich-doan] [--ratio 9:16] [--has-captions] [--content "…"] [--names "…"] [--auto N]`, `long-show <id> [--json]`, `long-build <id> [--top N | --pick c07,c02] [--style <id>]`, `long-find <id> [--instruction "…"]`, `long-resume <id>`, `long-rm <id>`, `longs`. **MCP**: `cut_long_video {path|url, …, auto?}`, `get_long {longId?}`, `build_reels {longId, ids?|top?, style?}`.
- Giới hạn hiện tại: khung có 2 người thì bám người rõ nhất (thẻ có cảnh báo), chưa tự đổi theo người đang nói; phụ đề cháy hình do người dùng khai, chưa tự nhận; mỗi reel vẫn chép lời lại đoạn ngắn của mình.

## Cổng cho agent
**MCP** (stdio): `node mcp/server.mjs` — tool `list_templates`, `get_template`, `rewrite_script`, `create_video` (`durationS` 3–600 hoặc `"1:30"`; `templateIds` cho nhiều mẫu), `submit_scene`, `preview_job` (trả ảnh), `render_job`, `get_job`, `list_jobs`, `list_packs`, `inspect_pack`. Mã mẫu: gốc `009` hoặc mục gói `tac-gia.ten-goi/slug` (mẫu gói luôn chạy khoá; `get_template` trả guidance bọc như dữ liệu người lạ). MCP không có tool cài gói. Thử: `node scripts/mcp-smoke.mjs`.

**Gói mẫu `.lumpack`** (REST `packs/http.mjs`, lệnh ghi chặn Origin lạ 403): `GET /api/packs`, `GET /api/packs/:id`, `POST /api/packs/inspect` (multipart `file` ≤ 12 MB, không ghi gì), `POST /api/packs/install {fileSha256, replace?}` (chỉ bản vừa xem, giữ 10 phút), `DELETE /api/packs/:id`, `DELETE /api/packs/:id/items/:kind/:slug` (mẫu tự tạo), `POST /api/packs/export`, ảnh `/pack-thumbs/<gói>/<kind>-<slug>.webp`. UI: nút *Nhập gói* (xem trước rồi mới Cài), *Gói của tôi* (xem, gỡ, xuất), nhãn Gốc / Của tôi / Cộng đồng.

**CLI**
```
node cli.mjs templates
node cli.mjs rewrite --template 009 --content nd.txt [--duration 30] [--engine auto|api|claude] [--json]
node cli.mjs make --template 009[,045,062] --content nd.txt [--duration 8|90|1:30] [--mode manual|agent|claude|api|auto] [--at 2026-11-28T07:00] [--json]
node cli.mjs render <jobId> [--quality draft|looks|delivery] [--audio voice.mp3]
node cli.mjs run-due                     # cho Windows Task Scheduler
node cli.mjs list | show <jobId>

node engine/preview.mjs <sceneDir> [-o preview.jpg] [--frame 3.5]   # lưới 16 khung, hoặc 1 khung 1080×1920
node engine/render.mjs  <sceneDir> -o out.mp4 [--audio file]
node engine/fontcheck.mjs <sceneDir> [--readonly]                  # FONT_FALLBACK / OUTSIDE / WEIGHT / DIGITS / SMALL / DONG
```
**REST** (127.0.0.1:4400): `GET /api/templates`, `GET|POST /api/jobs`, `POST /api/jobs/batch` `{templateIds[], …}`, `GET /api/jobs/:id`, `POST /api/rewrite`, `POST /api/jobs/:id/scene` `{html, brief}`, `POST /api/jobs/:id/preview`, `POST /api/jobs/:id/render`, `GET /api/config`. Chỉ nhận Host `127.0.0.1`/`localhost`.

## Cây thư mục
```
engine/      AUTHORING.md (contract viết cảnh), preview.mjs, render.mjs, fontcheck.mjs, lib.mjs, setup.mjs
             runtime/scene.js (VideoScene + cầu nối seek HyperFrames + __fontReport), vendor/ & fonts/ (sinh)
generator/   jobs.mjs (lõi dùng chung), rewrite.mjs (viết lại kịch bản), prompt.mjs, api.mjs, opencode.mjs, config.mjs
mcp/         server.mjs (MCP stdio)
server/      server.mjs, public/ (UI 1 trang, không framework)
scripts/     sync-catalog.mjs, make-thumbs.mjs, mcp-smoke.mjs, font-audit.mjs, scan-guidance-fonts.mjs, docs-shots.mjs
docs/        HUONG-DAN-KET-NOI-AGENT.md, img/
templates/   catalog.json (danh mục mẫu), GUIDANCE-SPEC.md, guidance/<id>.md, thumbs/<id>.webp (ảnh đại diện 360×640)
             ref/<id>/, private/ (video tham chiếu riêng của mày — không commit)
site/        build.mjs + src/ (trang giới thiệu), dist/media (video demo, dùng làm ảnh/video mẫu trong UI nếu có)
tools/       fetch_refs.py, batch-lumfin.mjs
jobs/<id>/   job.json, PROMPT.md, brief.json, scene/index.html, preview.jpg, out.mp4, log.txt (không commit)
cli.mjs
```

## Thư viện mẫu
`templates/catalog.json` liệt kê hơn 100 mẫu phong cách (id, tên, nhóm faceless/ads/multi-style, thể loại, kỹ thuật, độ khó, có lời đọc hay không). Mỗi mẫu có 1 file `templates/guidance/<id>.md` mô tả **phong cách bằng chữ**: bảng màu, font, chất liệu, bố cục theo % khung, dòng thời gian theo giây, cách dựng bằng code, âm thanh, câu Tự kiểm. AI dựng cảnh chỉ đọc chữ này, không cần xem video nào.

Repo **không kèm video tham chiếu**. Ví dụ trong guidance (tên quán, khẩu hiệu, giá…) là ví dụ trung tính chỉ để hiểu định dạng ô nội dung; mọi chữ trên video lấy từ nội dung của mày. Ảnh trong lưới mẫu của UI lấy theo thứ tự: poster video demo (`site/dist/media/<id>.webp`, có sau khi chạy `node site/build.mjs`) → `templates/thumbs/<id>.webp` (khung keyframe do chính LumReels dựng, có sẵn trong repo nên máy vừa clone vẫn thấy ảnh) → khung video tham chiếu riêng trên máy → poster SVG tự sinh. Video xem thử chỉ có khi máy có demo hoặc video tham chiếu riêng.

## Thêm mẫu mới
1. Chọn video tham chiếu của chính mày: tự quay, tự dựng, hoặc video mày có quyền dùng. Ghi vào `templates/private/refs.json` (thư mục riêng, không commit): `[{"id": "106", "file": "D:/quay/mau.mp4"}]` (hoặc `"url"`).
2. `python tools/fetch_refs.py 106` (hoặc `python tools/fetch_refs.py --file D:/quay/mau.mp4 106`) → `templates/ref/106/` có video.mp4, frames/f_01..16.jpg, sheet.jpg.
3. Viết `templates/guidance/106.md` đúng khuôn `templates/GUIDANCE-SPEC.md`: tả phong cách bằng số đo, ví dụ ô nội dung trung tính, chỉ dùng font trong AUTHORING §4 (`node scripts/scan-guidance-fonts.mjs`) và kỹ thuật chạy được với engine (AUTHORING §10).
4. `node scripts/sync-catalog.mjs` → thêm mẫu vào `templates/catalog.json` (tên lấy từ `title` của guidance; tự viết thêm `blurb` 1 câu). Mẫu tự hiện trong UI.
5. Dựng thử 1 job `agent`, so `preview.jpg` với `ref/106/sheet.jpg`, sửa guidance chỗ AI hiểu sai.
6. Render xong, tạo ảnh đại diện cho lưới mẫu: `node scripts/make-thumbs.mjs 106 <jobId>` → `templates/thumbs/106.webp` (khung giây 5,5; đổi bằng `--at 4`, ghi đè bằng `--force`). Commit file này cùng guidance. `sync-catalog.mjs` liệt kê mẫu nào còn thiếu ảnh.

## Âm thanh
Cảnh kèm `scene/audio.json` (AUTHORING §9): engine tự tổng hợp nhạc nền + tiếng động (DSP thuần JS), đọc lời tiếng Việt (VieNeu, dự phòng edge-tts) hoặc tiếng Anh (Kokoro, dự phòng edge-tts), trộn −14 LUFS rồi ghép vào MP4 lúc render. Đã render rồi: `node cli.mjs audio <jobId>`. Ghép file có sẵn: `render.mjs --audio file`.

Nhạc và tiếng động không cần cài gì thêm (chỉ ffmpeg). **Giọng đọc là tuỳ chọn**, cần Python 3.10+:
```
pip install vieneu      # giọng Việt chạy trên máy (mặc định, ~1 GB mô hình tải lần đầu; máy yếu đọc 1 câu mất 1–10 phút)
pip install kokoro soundfile   # giọng Anh chạy trên máy (Kokoro-82M, Apache-2.0, ~330 MB tải lần đầu; CPU đọc 1 câu vài giây)
pip install edge-tts    # dự phòng khi chưa có VieNeu/Kokoro hoặc chúng lỗi (cần mạng)
```
Thiếu VieNeu thì UI ghi "Cài giọng đọc: pip install vieneu", thiếu Kokoro thì ghi "Cài giọng Anh: pip install kokoro soundfile", và tự dùng edge-tts cùng ngôn ngữ, cùng giới. Kokoro không cần cài espeak-ng riêng (gói `espeakng-loader` kèm sẵn); lần chạy đầu tự tải mô hình từ Hugging Face và gói `en_core_web_sm`. Máy có torch cũ (< 2.6) thì giữ `transformers<4.48` (`pip install "transformers>=4.40,<4.48"`), vì transformers 5 tắt torch cũ và Kokoro không chạy. `LUMREELS_PYTHON` = đường dẫn python nếu không phải `python`.

Chọn âm thanh khi tạo job: `{ audio: { music: <style>|"auto"|"none", voice: <tên giọng>|"auto"|"none", sfx: true|false } }` (REST `POST /api/jobs`, MCP `create_video`, CLI `make --music chill --voice "Trúc Ly" --no-sfx`). `auto` = AI chọn theo §9 guidance.
Đổi tiếng video đã dựng (không dựng lại hình): UI "Âm thanh · đổi nhạc, giọng đọc" trong mỗi video, REST `POST /api/jobs/:id/audio {music, voice, sfx}`, MCP `set_audio`, CLI `node cli.mjs audio <jobId> --music epic --voice "Thiện Minh"`. `out.mp4` luôn là bản mới nhất, bản cũ ở `versions/out-<n>.mp4` (+ `audio-<n>.json`), hình không tiếng ở `out.silent.mp4`. Chọn giọng mà chưa có lời → AI viết lời ngắn (api → claude, như "Viết lại kịch bản").
**Giọng Anh** (`lang: "en"`, Kokoro): `af_heart` Heart (US, nữ, mặc định) · `af_bella` Bella (US, nữ) · `am_michael` Michael (US, nam) · `am_fenrir` Fenrir (US, nam) · `bf_emma` Emma (UK, nữ) · `bm_george` George (UK, nam). Giọng Kokoro khác cũng nhận (`am_puck`…). Dự phòng edge-tts: `af_*` → `en-US-AvaMultilingualNeural`, `am_*` → `en-US-AndrewNeural`, `bf_*` → `en-GB-SoniaNeural`, `bm_*` → `en-GB-RyanNeural`; chọn thẳng được bằng `edge:en-US-AvaMultilingualNeural`…
Mỗi giọng trong `GET /api/audio/options` có `lang: "vi"|"en"`; UI nhóm theo Tiếng Việt / English. `voice: "auto"` đoán ngôn ngữ từ nội dung (có chữ có dấu tiếng Việt → vi, không thì en); en thì AI viết lời đọc tiếng Anh, giọng mặc định `af_heart`. Chọn giọng khác ngôn ngữ với lời đang có (vd lời Việt, chọn `am_michael`) → bỏ lời cũ, AI viết lại đúng ngôn ngữ giọng. Lời tiếng Anh: engine tự đọc số kiểu Anh (`12%` → twelve percent, `$4.99` → four dollars and ninety-nine cents, `$1.5M` → one point five million dollars, `2024` → twenty twenty-four, `1st`, `the 1990s`).
Lựa chọn + nghe thử: `GET /api/audio/options`, `GET /api/audio/preview?style=chill`, `GET /api/audio/preview?voice=Hải Đăng&text=...`, `?voice=af_heart` (câu mẫu tiếng Anh) (cache trong `engine/audio/samples/`). Nghe toàn bộ tiếng động: `engine/audio/samples/sfx-all.wav` (sinh lại: `node engine/audio/samples.mjs`).
## Engine
HyperFrames (npm `hyperframes`, Apache-2.0) chạy bằng CLI cục bộ, tắt telemetry/kiểm cập nhật. Khoá render toàn máy của HyperFrames được tắt và thay bằng hàng chờ riêng (`LUMREELS_HF_SLOTS`). Runtime `scene.js` đăng ký `window.__timelines.main` cho HyperFrames và xuất `window.__scene.seek(t)` để có thể đổi bộ chụp nếu cần.

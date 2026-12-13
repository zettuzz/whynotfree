<p align="center">
  <a href="https://reels.lumtek.net"><img src="docs/img/readme/banner.jpg" alt="LumReels: gõ nội dung, chọn 1 mẫu phong cách, AI viết cảnh bằng code và xuất video dọc 9:16" width="100%"></a>
</p>

<p align="center"><a href="README.md">English</a> · <b>Tiếng Việt</b></p>

<p align="center">
  <a href="https://reels.lumtek.net"><img alt="Xem các mẫu" src="https://img.shields.io/badge/xem_m%E1%BA%ABu-reels.lumtek.net-ff4f6d?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-a46bff?style=for-the-badge"></a>
  <img alt="Node 22+" src="https://img.shields.io/badge/node-22%2B-3c873a?style=for-the-badge&logo=node.js&logoColor=white">
  <img alt="MCP" src="https://img.shields.io/badge/MCP-s%E1%BA%B5n_s%C3%A0ng-111?style=for-the-badge">
  <a href="https://pahadiji.github.io/star-catcher/r/lumtekvn/lumreels/"><img alt="Star Catcher" src="https://pahadiji.github.io/star-catcher/badge/lumtekvn/lumreels/trending.svg"></a>
</p>

<p align="center">
  <b>LumReels</b> biến một đoạn chữ thành video dọc 1080×1920 theo một trong hơn 160 mẫu phong cách (mỗi tuần thêm mẫu mới).<br>
  Không cắt ghép footage, không kho template kéo thả: AI đọc bản mô tả phong cách rồi <b>viết một cảnh HTML/SVG/WebGL mới</b>, máy render ra MP4 có nhạc, tiếng động và giọng đọc tiếng Việt hoặc tiếng Anh.
</p>

<p align="center">
  <img src="docs/img/readme/demo.webp" alt="6 video dựng bằng LumReels: hố đen, mười chất liệu, poster risograph, sa mạc xà cừ, game PS1, vệt sáng phơi sáng" width="100%">
  <br><sub>Hố đen giả định · Mười chất liệu · Poster risograph · Sa mạc xà cừ · Game 3D PS1 · Vệt sáng phơi sáng</sub>
</p>

---

## Làm được gì

|  |  |
|---|---|
| 🎬 **Hơn 160 mẫu phong cách** | Faceless, quảng cáo, đa phong cách, văn hoá Việt: shader vũ trụ, 3D low-poly, giấy cắt, pixel 8-bit, risograph, terminal… Mỗi mẫu là một file mô tả bằng chữ (màu, font, bố cục, nhịp theo giây), không kèm video gốc. |
| ✍️ **AI viết cảnh, không ghép template** | Claude viết cảnh mới cho từng nội dung, tự xem ảnh xem thử và sửa. Nút **Khớp kịch bản vào mẫu** xếp kịch bản của bạn vào đúng ô của mẫu. |
| 🔊 **Âm thanh trọn gói** | 6 kiểu nhạc nền, ~30 tiếng động gắn theo chuyển động, giọng đọc tiếng Việt (VieNeu) và tiếng Anh (Kokoro), đều chạy trên máy, dự phòng edge-tts; chuẩn −14 LUFS. Đổi nhạc/giọng không phải dựng lại hình. |
| 🧩 **Nhiều mẫu một lần** | Bật **Chọn nhiều mẫu**, chọn tối đa 12 mẫu, gõ nội dung một lần: mỗi mẫu ra 1 video (cả `POST /api/jobs/batch`, `--template 009,045`, MCP `templateIds`). |
| 🤖 **Cho AI agent gọi thẳng** | MCP server, CLI và REST. Claude, Codex hay agent bất kỳ: tạo video, gửi cảnh, xem thử, render, hẹn giờ, chép MP4 ra Google Drive. |
| ⏱️ **3 giây tới 10 phút** | Gõ `90` hoặc `1:30`. Video dài tự chia cảnh, mỗi khung là hàm thuần theo thời gian nên render ổn định. |
| 🇻🇳 **Tiếng Việt chuẩn** | 25 họ font có dấu tiếng Việt, tự kiểm font thiếu dấu, chữ tràn khung, chữ quá nhỏ trước khi render. |
| ✂️ **Edit video bạn tự quay** (thử nghiệm) | Thả clip nói trước máy, chọn kiểu edit: LumReels chép lời (Whisper large-v3 tiếng Việt), Claude cắt chỗ ngập ngừng, nói dở, nói lại, rồi thêm phụ đề theo từng chữ, zoom nhấn, reframe 9:16 theo mặt, nhạc của bạn tự hạ khi nói, tiếng động, chuẩn −14 LUFS. Sửa bằng lời ("bỏ 3 giây đầu", "zoom ít lại") mà không phân tích lại. Cài một lần: `node edit/setup.mjs` (Python 3.10–3.12, ~6 GB gồm model giọng). Tab trên giao diện, `node cli.mjs edit`, REST `/api/edits`, MCP `edit_video`. |
| 🎞️ **Cắt clip dài thành reels** (beta) | Dán đường dẫn file hoặc link YouTube (yt-dlp, chỉ video bạn có quyền dùng) của podcast, livestream tới 4 giờ: LumReels chép lời theo khối 5 phút (ngắt giữa chừng chạy tiếp được), Claude chọn các đoạn đứng riêng được, chấm điểm 0–100 và nói lý do. Duyệt, chỉnh mép, chọn kiểu từng đoạn rồi dựng thành reel 9:16 sửa tiếp được trong Studio, hoặc để nó tự dựng N đoạn điểm cao nhất. Tab giao diện, `node cli.mjs long`, REST `/api/longs`, MCP `cut_long_video`. |
| 🎥 **B-roll** (beta) | Trong Edit, LumReels đọc lời bạn nói rồi gợi ý cảnh chèn hợp ý: cảnh miễn phí từ Pexels, Pixabay (khoá miễn phí của bạn), clip tự quay trong **Kho cảnh của tôi** (đặt nhãn, nói đúng nhãn là app chèn), hoặc một đoạn YouTube chọn ngay trong app (tìm theo từ khoá, mặc định chỉ video CC, xem rồi đặt điểm đầu/cuối, tối đa 60 giây). Studio có hàng B-roll riêng trên timeline. CLI `broll-lib`, MCP `add_broll`. |

## Thư viện mẫu

<p align="center">
  <a href="https://reels.lumtek.net"><img src="docs/img/readme/mau.jpg" alt="Lưới mẫu phong cách của LumReels" width="100%"></a>
  <br><sub>Mẫu nào cũng đã dựng thử bằng chính LumReels. Bấm để xem video có tiếng trên <a href="https://reels.lumtek.net">reels.lumtek.net</a>.</sub>
</p>

## Cài đặt

### Windows: một file, bấm đúp

1. Tải [`LumReels-Setup.cmd`](https://github.com/lumtekvn/lumreels/releases/latest/download/LumReels-Setup.cmd) ở [bản phát hành mới nhất](https://github.com/lumtekvn/lumreels/releases/latest), bấm đúp.
2. Bộ cài tự kiểm và cài thứ còn thiếu qua `winget`: **Node 22+**, **ffmpeg**, **Google Chrome**, **Git** (thứ đã có thì bỏ qua), tải LumReels vào `%LOCALAPPDATA%\LumReels\app`, chạy `npm install`, tạo shortcut **LumReels** ở Desktop và Start Menu rồi mở app.
3. Lần đầu mở, màn **Kiểm tra máy** hiện ra: dán khoá Anthropic hoặc đăng nhập Claude Code, rồi bấm **Làm video đầu tiên**.

Hoặc dán 1 lệnh vào PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/lumtekvn/lumreels/main/install/windows/install.ps1 | iex"
```

- Không cần quyền admin khi gói có bản cho riêng người dùng (`winget --scope user`); Node và Chrome có thể hỏi quyền admin một lần.
- Bộ cài lấy **tag phát hành mới nhất** (`v*`); repo chưa có tag thì dùng `main` và in cảnh báo. Ghim bản khác: `-Ref v0.2.0` (tag, commit hoặc nhánh).
- Chạy lại an toàn: bản đã cài thì chỉ cập nhật về đúng `-Ref` + `npm install`. Chỉ kiểm, không cài gì: `LumReels-Setup.cmd -DryRun`.
- Log: `%LOCALAPPDATA%\LumReels\install.log`. Máy chưa có `winget`: cài **App Installer** từ Microsoft Store rồi chạy lại.
- Gỡ: `powershell -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\LumReels\app\install\windows\uninstall.ps1"`. Video đã dựng được chuyển sang `~/.lumreels/backup-…`; khoá và giọng trong `~/.lumreels` giữ nguyên, thêm `-Purge` để xoá cả.

**Cho người phát hành (dev):** bộ cài chỉ thấy bản mới khi có tag `v*` trên GitHub. Phát hành: cập nhật `version` trong `package.json`, commit lên `main`, rồi
`git tag -a v0.2.0 -m "LumReels 0.2.0" && git push origin v0.2.0`. Tag theo dạng `vX.Y.Z` (bộ cài sắp theo số phiên bản, `v0.10.0` mới hơn `v0.9.0`).

### Cài thủ công (macOS, Linux, hoặc tự làm trên Windows)

Cần **Node 22+**, **ffmpeg** và **Google Chrome**.

```bash
git clone https://github.com/lumtekvn/lumreels.git
cd lumreels
npm install      # tự chép three/gsap và 25 họ font tiếng Việt
npm start        # mở http://127.0.0.1:4400
```

`npm start` kiểm bản mới trên GitHub trước và hỏi có cập nhật không (`git pull`, tự `npm install` nếu thư viện đổi). Giao diện cũng hiện thông báo khi có bản mới. Bỏ qua: `LUMREELS_SKIP_UPDATE=1`; tự đồng ý: `LUMREELS_AUTO_UPDATE=1`.

Chọn mẫu → gõ nội dung → chọn thời lượng, nhạc, giọng → **Tạo video**.

<p align="center"><img src="docs/img/ui-luoi-mau.png" alt="Giao diện LumReels: lưới mẫu bên trái, nội dung, thời lượng và âm thanh bên phải" width="88%"></p>

**AI nào dựng cảnh?** LumReels tự chọn theo thứ tự:

1. `api`: có khoá Anthropic (xem dưới).
2. `claude`: máy có [Claude Code](https://claude.com/claude-code) đã đăng nhập (`claude auth login`).
3. `agent`: không có cả hai thì job dừng chờ, agent bên ngoài viết cảnh qua MCP/REST rồi render.

Khoá Anthropic sai hoặc bị thu hồi (lỗi 401/403) mà máy có Claude Code thì job ở chế độ *Tự động* tự chuyển sang Claude Code; không có thì job báo lỗi kèm cách sửa.

**Khoá Anthropic.** Dán khoá trong app: nút **Kiểm tra máy** → ô *Dán khoá Anthropic* → **Lưu và kiểm tra** (app gọi `GET /v1/models`, không tốn token, báo khoá hợp lệ hay không). Khoá lưu ở `~/.lumreels/credentials.json` (đổi thư mục bằng `LUMREELS_HOME`), chỉ tài khoản của bạn đọc được (Windows: `icacls`, macOS/Linux: `chmod 600`), không ghi vào `.env` của repo, không hiện ra log hay giao diện (chỉ 4 ký tự cuối). Khi có nhiều nguồn, LumReels dùng theo thứ tự:

1. khoá nhập trong app (`~/.lumreels/credentials.json`);
2. biến môi trường `ANTHROPIC_API_KEY` của tiến trình;
3. `ANTHROPIC_API_KEY` trong file `.env` ở thư mục LumReels.

Bấm **Xoá khoá trong app** thì quay về khoá ở mục 2 hoặc 3 (nếu có). Đổi khoá trong app có hiệu lực ngay, không cần khởi động lại.

**Nhà cung cấp AI khác (tuỳ chọn).** Engine `api` cũng có thể đi qua nhà cung cấp bên thứ 3: **Kiểm tra máy** → mục *Nhà cung cấp AI (API)* → chọn **OpenRouter**, **DeepSeek**, **Gemini**, **Ollama** hoặc **LM Studio** (hai cái sau chạy trên máy này), hoặc **Tuỳ chỉnh** (API bất kỳ tương thích OpenAI `/chat/completions` hoặc tương thích Anthropic `/v1/messages`). Điền Base URL (đã điền sẵn theo tài liệu từng nhà), khoá API, tên model cho dựng cảnh / soát / viết lại kịch bản (gõ tự do; soát và viết lại để trống thì dùng model dựng cảnh), bấm **Thử kết nối** (gửi 1 yêu cầu rất ngắn, báo rõ lỗi 401, sai đường dẫn 404, sai tên model, quá giờ) rồi **Lưu và dùng**.

- Mỗi nhà cung cấp một khoá, lưu cùng file `~/.lumreels/credentials.json`, cùng cách khoá quyền, chỉ hiện 4 ký tự cuối. Khoá gắn với máy chủ lúc lưu: đổi Base URL sang máy chủ khác thì khoá cũ bị bỏ, không gửi sang máy chủ mới.
- Base URL phải là `https://`; `http://` chỉ cho `localhost` / `127.0.0.1`.
- Chi phí: nhập giá $ / 1 triệu token vào/ra nếu muốn theo dõi; không nhập thì chi phí hiện "không rõ" (không lấy giá Anthropic đoán). Ô chọn model Opus/Sonnet/Haiku chỉ áp cho Anthropic.
- Model chỉ đọc chữ (DeepSeek, phần lớn model local): bỏ tick *Model nhận ảnh*, app sẽ không gửi ảnh mẫu.
- Cài trong app thắng `.env`: `LLM_PROVIDER`, `LLM_KIND`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_GEN_MODEL`, `LLM_REVIEW_MODEL`, `LLM_REWRITE_MODEL`, `LLM_PRICE_IN`, `LLM_PRICE_OUT`, `LLM_VISION`, `LLM_MAX_TOKENS` (xem `.env.example`).
- Engine **Claude Code** giữ nguyên, luôn dùng tài khoản Claude của bạn. LumReels cố ý không truyền `ANTHROPIC_BASE_URL` của bên thứ 3 cho Claude Code, vì như vậy sẽ gửi token đăng nhập Claude của bạn sang nhà cung cấp đó.

**Kiểm tra máy** (`GET /api/doctor`) liệt kê Node, ffmpeg, Chrome, ổ đĩa trống, AI dựng cảnh (bắt buộc) và khoá API, Claude Code, giọng đọc, Git, Ollama (tuỳ chọn), mỗi mục có cách sửa. Lần đầu mở app mà thiếu mục bắt buộc thì màn này tự hiện; đủ rồi mà chưa có video nào thì app hiện thẻ **Làm video đầu tiên** (mẫu 009, dọc 9:16, 10 giây, nội dung mẫu sẵn), bấm một nút là dựng.

**Giọng đọc** là tuỳ chọn: `pip install vieneu` (tiếng Việt), `pip install kokoro soundfile` (tiếng Anh), đều chạy trên máy; `pip install edge-tts` để dự phòng qua mạng. Nhạc và tiếng động không cần cài gì thêm.

## Nối với AI agent

```jsonc
// claude_desktop_config.json, .mcp.json, hay cấu hình MCP của agent bất kỳ
{
  "mcpServers": {
    "lumreels": { "command": "node", "args": ["/đường/dẫn/lumreels/mcp/server.mjs"] }
  }
}
```

Agent có các tool `list_templates`, `rewrite_script`, `create_video`, `submit_scene`, `preview_job`, `render_job`, `set_audio`… Ví dụ nhờ agent: *"Mỗi sáng 7h lấy tin mới, dựng video mẫu 009 dài 30 giây rồi để vào Drive."*

```bash
node cli.mjs make --template 009 --content nd.txt --duration 30 --at 2026-12-01T07:00
node cli.mjs make --template 009 --content nd.txt --ratio 16:9   # 9:16 (mặc định) · 16:9 · 4:3 · 3:4
```

Hướng dẫn có hình từng bước: **[docs/HUONG-DAN-KET-NOI-AGENT.md](docs/HUONG-DAN-KET-NOI-AGENT.md)**.

## Cách hoạt động

```
nội dung + mẫu ──► PROMPT (guidance của mẫu + luật viết cảnh)
                    │
                    ▼
           AI viết scene/index.html ──► xem thử 16 khung + kiểm font ──► AI tự sửa
                    │
                    ▼
     HyperFrames (Chrome headless) render 1080×1920 30fps ──► trộn nhạc · tiếng động · giọng ──► out.mp4
```

Mỗi cảnh là một trang HTML khai báo `VideoScene.define({ duration, render(t) })`: khung hình là hàm thuần theo `t`, nên dùng được DOM, SVG, Canvas, shader WebGL và Three.js mà vẫn render đúng từng khung.

## Tài liệu

| | |
|---|---|
| [docs/CHI-TIET.md](docs/CHI-TIET.md) | Biến `.env`, luồng job, CLI/REST/MCP đầy đủ, cây thư mục, âm thanh, **thêm mẫu mới** |
| [docs/HUONG-DAN-KET-NOI-AGENT.md](docs/HUONG-DAN-KET-NOI-AGENT.md) | Nối Claude, ChatGPT/Codex, hẹn giờ, xuất Google Drive |
| [engine/AUTHORING.md](engine/AUTHORING.md) | Luật viết cảnh cho AI (hoặc cho người) |
| [templates/GUIDANCE-SPEC.md](templates/GUIDANCE-SPEC.md) | Khuôn 12 mục để mô tả một phong cách |

## Giấy phép

[MIT](LICENSE). Render bằng [HyperFrames](https://www.npmjs.com/package/hyperframes) (Apache-2.0); font OFL. Repo không kèm video tham chiếu: mẫu nào cũng chỉ là bản mô tả phong cách bằng chữ, mọi chữ trên video lấy từ nội dung của bạn. Giấy phép bên thứ ba (GSAP không phải MIT): [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>Làm bởi Lumtek · Việt Nam</sub></p>

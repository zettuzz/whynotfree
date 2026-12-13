# Nối AI agent vào LumReels

Tài liệu này chỉ cách để Claude, ChatGPT/Codex tự làm video bằng LumReels, hẹn giờ dựng, và tự đẩy video lên Google Drive.
Không cần biết code. Làm theo từng bước, chép-dán đúng khối lệnh.

Máy trong tài liệu: Windows 11, LumReels nằm ở `F:\Video AI`. Máy khác thì thay đường dẫn này.

---

## 1. Toàn cảnh

![Luồng: agent → MCP/CLI/REST → LumReels → MP4 → thư mục Drive](img/luong.svg)

(Trình xem không hiện SVG thì mở [bản PNG](img/luong.png).)

- **Agent** là AI mày đang chat: Claude Desktop, Claude Code, Codex CLI.
- Agent gọi LumReels qua 1 trong 3 cổng:
  - **MCP**: agent thấy LumReels như một bộ công cụ. Dễ nhất.
  - **CLI**: agent chạy lệnh `node cli.mjs …`.
  - **REST**: gọi web `http://127.0.0.1:4400/api/...`. Dùng cho script.
- LumReels dựng cảnh, render MP4 1080×1920, rồi chép ra **thư mục xuất**. Trỏ thư mục này vào Google Drive là video tự lên Drive.
- Tất cả chạy trên máy mày. Server chỉ nghe `127.0.0.1`, máy khác không gọi vào được.

## 2. Chuẩn bị (làm 1 lần)

1. Cài Node 22+, ffmpeg, Google Chrome.
2. Mở PowerShell:
   ```powershell
   cd "F:\Video AI"
   npm install
   ```
3. Bật app:
   ```powershell
   npm start
   ```
   Mở trình duyệt vào **http://127.0.0.1:4400**.

![Lưới mẫu của LumReels, mẫu 009 đang được chọn](img/ui-luoi-mau.png)

Mẫu sáng màu là dùng được. Bấm nút ▶ trên ảnh để xem video gốc của mẫu.

### File `.env` (ở `F:\Video AI\.env`)
Mở bằng Notepad. Mỗi dòng một thiết lập:
```ini
# Khoá Claude API, để app tự viết cảnh. Không có thì app dùng Claude Code hoặc chờ agent.
ANTHROPIC_API_KEY=...

# Thư mục xuất: render xong chép MP4 vào đây (xem mục 6)
OUTPUT_DIR=G:\My Drive\LumReels

# Tuỳ chọn: model viết cảnh / model duyệt ảnh preview
GEN_MODEL=claude-haiku-5-5
REVIEW_MODEL=claude-opus-5-5
```
Không gửi file `.env` cho ai. Không dán khoá vào chat với agent.

---

## 3. Nối Claude

### 3a. Claude Desktop
1. Mở Claude Desktop → **Settings** → **Developer** → **Edit Config**. Nó mở file:
   `%APPDATA%\Claude\claude_desktop_config.json`
2. Dán (nếu file đã có `mcpServers` thì chỉ thêm khối `"lumreels"` vào trong):
   ```json
   {
     "mcpServers": {
       "lumreels": {
         "command": "node",
         "args": ["F:\\Video AI\\mcp\\server.mjs"]
       }
     }
   }
   ```
   Chú ý: trong JSON, dấu `\` phải viết đôi `\\`.
3. Tắt hẳn Claude Desktop (cả biểu tượng dưới khay đồng hồ) rồi mở lại.
4. Trong ô chat, bấm biểu tượng công cụ. Thấy **lumreels** với 8 công cụ là xong.

(Tài liệu này không có ảnh chụp cửa sổ cài đặt của Claude/ChatGPT, vì không chụp được giao diện app hãng khác trên máy này. Làm theo chữ là đủ.)

### 3b. Claude Code
Chạy 1 lệnh trong PowerShell:
```powershell
claude mcp add --scope user lumreels -- node "F:\Video AI\mcp\server.mjs"
```
Kiểm tra:
```powershell
claude mcp list
```
Thấy `lumreels: ... ✓ Connected` là xong. Trong Claude Code gõ `/mcp` cũng xem được.

## 4. Nối ChatGPT / Codex

### 4a. Codex CLI (khuyên dùng)
Mở file `%USERPROFILE%\.codex\config.toml` (chưa có thì tạo), thêm:
```toml
[mcp_servers.lumreels]
command = "node"
args = ["F:\\Video AI\\mcp\\server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 180
```
Mở lại Codex, gõ `/mcp` để xem `lumreels` đã có chưa.

### 4b. ChatGPT app (desktop/web)
Nói thẳng: lúc viết tài liệu này (11/2026), app ChatGPT chỉ nhận MCP **từ xa qua địa chỉ https**. Nó không chạy được lệnh `node …` trên máy mày như Claude Desktop. LumReels cố ý chỉ nghe `127.0.0.1` nên ChatGPT trên mây không gọi vào được. Tao chưa mở app ChatGPT để thử lại.
Muốn dùng ChatGPT thì:
- Dùng **Codex CLI** (mục 4a). Codex chạy trên máy mày nên gọi được MCP.
- Hoặc nhờ ChatGPT viết nội dung, rồi mày tự dán vào ô nội dung trên web app.
- Hoặc cho một agent chạy trên máy gọi CLI/REST (mục 7).

## 5. Nói gì với agent

Sau khi nối xong, nói bình thường. Ví dụ:

> Làm video mẫu 009 về: mỗi tháng bỏ 3 triệu vào quỹ chỉ số, lãi giả định 10%/năm, 20 năm có bao nhiêu. Kênh Lumfin, CTA "Theo dõi để biết thêm mẹo tiền".

> Liệt kê mẫu nhóm ads hợp với quảng cáo app tài chính, chọn 1 mẫu rồi làm video giới thiệu Lumfin 8 giây.

> Làm video mẫu 042 về 3 thói quen tiết kiệm, **hẹn 7h sáng mai** dựng.

> Tự viết cảnh (mode agent) cho mẫu 009, xem preview, sửa tới khi giống mẫu rồi mới render.

Agent sẽ dùng các công cụ:
| Công cụ | Làm gì |
|---|---|
| `list_templates` | Tìm mẫu theo nhóm/từ khoá, có độ khó |
| `get_template` | Đọc hướng dẫn phong cách của mẫu + luật viết cảnh |
| `rewrite_script` | Viết lại nội dung thô thành kịch bản đúng ô nội dung của mẫu + thời lượng (giữ số liệu, tên kênh, CTA). Mất 20–90 giây |
| `create_video` | Tạo job. `auto` = app tự dựng; `agent` = agent tự viết cảnh. `durationS` 3 giây → 10 phút (`90` hoặc `"1:30"`, mặc định 8). Có `runAt` để hẹn giờ |
| `submit_scene` | Agent nộp cảnh HTML (app kiểm lỗi trước khi nhận) |
| `preview_job` | Trả ảnh 16 khung để agent tự nhìn, kèm ảnh mẫu gốc để so |
| `render_job` | Ra MP4, chép ra thư mục xuất |
| `get_job` / `list_jobs` | Xem trạng thái, lỗi, chi phí |
| `list_packs` / `inspect_pack` | Xem gói mẫu `.lumpack` đã cài (mã tham chiếu `tac-gia.ten-goi/slug` dùng cho `create_video`, `edit_video`) / kiểm 1 file gói trên máy. **Không có tool cài gói**: người dùng tự bấm *Nhập gói* trên app |

Video dài hơn 60 giây: AI chia thành nhiều cảnh 6–10 giây nối nhau, render lâu theo tỉ lệ (video 8 giây mất 20–60 giây render, nên 1:30 mất khoảng 4–11 phút) và tốn token hơn.

`auto` dùng Claude API (tốn tiền theo token, chi phí ghi trong job). `agent` dùng chính gói Claude/ChatGPT của mày để viết cảnh, app chỉ render.

## 6. Tự lên Google Drive

1. Cài **Google Drive for Desktop**, đăng nhập. Drive hiện thành ổ, thường là `G:\My Drive`.
2. Tạo thư mục, ví dụ `G:\My Drive\LumReels`.
3. Trong `.env` thêm:
   ```ini
   OUTPUT_DIR=G:\My Drive\LumReels
   ```
4. Tắt app (Ctrl+C) rồi `npm start` lại.

Mỗi video render xong được chép vào đó với tên `<ngày>-<mẫu>-<vài chữ đầu nội dung>.mp4`, ví dụ `2026-11-27-009-moi-thang-bo-3-trieu-vao-quy-chi-so-lai.mp4`. Drive tự đồng bộ lên mây. LumReels không giữ mật khẩu hay token Google nào.

## 7. Hẹn giờ dựng

### Cách 1: ngay trong app (app phải đang bật)
Trên web: điền nội dung, ô **Hẹn giờ dựng** chọn giờ, bấm **Hẹn dựng video**.

![Form nội dung: thời lượng tự gõ 1:30 kèm cảnh báo video dài, ô hẹn giờ 7:00 sáng mai](img/ui-form-hen-gio.png)

Ô **Thời lượng** nhận số giây (`90`) hoặc phút:giây (`1:30`, `10:00`), từ 3 giây tới 10 phút; nút 8s/15s/30s/60s để chọn nhanh.

Nút **Khớp kịch bản vào mẫu** (Fit script to template, cạnh ô Nội dung): AI xếp kịch bản vào đúng ô của mẫu đang chọn và thời lượng đang nhập, giữ nguyên số liệu, tên kênh, CTA. Kịch bản thường được viết trước ở Script Studio (`/script`), bấm **Send to video builder** để đưa sang đây. Xem trước rồi bấm **Dùng bản này** (bấm **Hoàn tác** để lấy lại bản cũ).

![Bản viết lại cho mẫu 009, 15 giây](img/ui-viet-lai.png)

Job hiện nhãn **Đã hẹn** kèm giờ. Tới giờ, app tự dựng (app kiểm 15 giây một lần).

![Danh sách job: trạng thái, player, chi phí](img/ui-danh-sach-job.png)

Bằng lệnh:
```powershell
node cli.mjs make --template 009 --content "nội dung…" --at "2026-11-28T07:00"
```
Giờ ghi theo giờ máy. Agent qua MCP thì dùng `create_video` với `runAt`.

Mẹo: hẹn với `--mode agent`, agent nộp cảnh trước (`submit_scene`), tới giờ app chỉ render rồi chép lên Drive.

### Cách 2: Windows Task Scheduler (khi app không bật)
Lệnh `node cli.mjs run-due` chạy mọi job đã tới giờ rồi thoát. Cho Windows gọi nó 5 phút một lần.

**Nhanh, 1 lệnh** (PowerShell):
```powershell
schtasks /Create /TN "LumReels run-due" /SC MINUTE /MO 5 /F /TR "\"C:\Program Files\nodejs\node.exe\" \"F:\Video AI\cli.mjs\" run-due"
```

**Hoặc bấm chuột:**
1. Mở Start, gõ **Task Scheduler**, mở.
2. Bên phải bấm **Create Task…**
3. Tab **General**: Name `LumReels run-due`. Chọn *Run only when user is logged on* (cần cho Chrome và ổ Drive).
4. Tab **Triggers** → **New…** → *Daily*, tick **Repeat task every: 5 minutes**, *for a duration of: Indefinitely* → OK.
5. Tab **Actions** → **New…**:
   - Program/script: `C:\Program Files\nodejs\node.exe`
   - Add arguments: `cli.mjs run-due`
   - Start in: `F:\Video AI`
6. Tab **Conditions**: bỏ tick *Start the task only if the computer is on AC power* nếu dùng laptop.
7. OK. Chuột phải task → **Run** để thử. Cột *Last Run Result* là `0x0` là chạy được.

App đang bật cũng không sao. Hai bên tranh nhau một job thì chỉ một bên chạy (có khoá trong thư mục job).

## 8. Gọi bằng CLI / REST (cho script, agent không có MCP)

```powershell
node cli.mjs templates                       # mẫu nào dùng được
node cli.mjs rewrite --template 009 --content noidung.txt --duration 30   # in kịch bản viết lại
node cli.mjs make --template 009 --content noidung.txt --mode agent --duration 1:30
#   → in đường dẫn PROMPT.md; agent viết jobs\<id>\scene\index.html
node cli.mjs render <jobId>                   # preview + MP4 (+ chép ra OUTPUT_DIR)
node cli.mjs list
```
REST (app đang bật):
```powershell
$body = @{ templateId="009"; content="…"; mode="agent"; runAt="2026-11-28T07:00:00+07:00" } | ConvertTo-Json
Invoke-RestMethod -Method Post http://127.0.0.1:4400/api/jobs -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
```
| Lệnh | Việc |
|---|---|
| `GET /api/templates` | danh sách mẫu |
| `POST /api/jobs` | tạo job `{templateId, content, durationS, mode, runAt}` (`durationS` 3–600 hoặc `"1:30"`) |
| `POST /api/rewrite` | viết lại kịch bản `{templateId, content, durationS}` → `{script, notes, engine, usage}` |
| `POST /api/jobs/<id>/scene` | nộp cảnh `{html, brief}` |
| `POST /api/jobs/<id>/preview` | dựng preview.jpg |
| `POST /api/jobs/<id>/render` | render MP4 |
| `GET /api/jobs/<id>` | trạng thái + log |

## 9. Lỗi hay gặp

| Thấy gì | Vì sao | Làm gì |
|---|---|---|
| Claude Desktop không thấy `lumreels` | Sai JSON hoặc chưa tắt hẳn app | Kiểm dấu `\\` và dấu phẩy, thoát app ở khay đồng hồ rồi mở lại |
| `spawn node ENOENT` | Máy không thấy lệnh `node` | Đổi `"command"` thành `"C:\\Program Files\\nodejs\\node.exe"` |
| Agent báo render quá giờ | Render lâu hơn ~110 giây (máy bận) | Render vẫn chạy ở tiến trình nền, kể cả khi tắt agent. Bảo agent gọi `get_job` lại sau 1 phút |
| `preview_job` báo hết giờ (timeout) | Máy đang render nhiều video, preview phải xếp hàng (mỗi lúc tối đa 3) | Đợi rồi gọi lại; Codex đặt `tool_timeout_sec = 180` như mục 4a |
| Job hẹn giờ không chạy | App tắt và chưa có Task Scheduler | Bật `npm start`, hoặc làm mục 7 cách 2 |
| Không có file trong Drive | Chưa đặt `OUTPUT_DIR`, hoặc chưa khởi động lại app | Sửa `.env`, tắt app rồi `npm start` lại. Log job có dòng "đã chép ra OUTPUT_DIR" là được |
| `Font ngoài danh sách: "X"` | Cảnh dùng font máy không có | Đổi theo bảng font trong `engine/AUTHORING.md` mục 4 |
| Dòng `FONT_FALLBACK …` trong log | Có ký tự font không có (▲, →, ★…) | Vẽ ký hiệu bằng SVG, hoặc đổi font |
| `Gọi mạng lúc render bị cấm` | Cảnh nạp file từ internet | Chỉ dùng `./lib/...` |
| `host không hợp lệ` (421) | Gọi bằng tên máy hoặc IP khác | Chỉ dùng `127.0.0.1:4400` hoặc `localhost:4400` |
| Chế độ "Claude API" bị mờ trên web | Chưa có `ANTHROPIC_API_KEY` trong `.env` | Thêm khoá, khởi động lại app; hoặc dùng "Agent bên ngoài" |
| Cổng 4400 bị chiếm | App đang chạy ở cửa sổ khác | Tắt cửa sổ đó, hoặc chạy `$env:PORT=4410; npm start` |

Cửa sổ trình duyệt hẹp thì giao diện tự xếp 1 cột, nút **Dựng video** nằm dưới đáy:

![Giao diện ở cửa sổ hẹp](img/ui-dien-thoai.png)

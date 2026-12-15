# Connecting an AI agent to WhynotFree

This guide shows how to let Claude or ChatGPT/Codex make videos with WhynotFree, schedule builds, and push videos to Google Drive by itself.
No coding knowledge needed. Follow it step by step and copy-paste the command blocks exactly.

The machine used in this guide: Windows 11, WhynotFree at `F:\Video AI`. On another machine, replace that path.

---

## 1. Overview

![Flow: agent → MCP/CLI/REST → WhynotFree → MP4 → Drive folder](img/luong.svg)

(If your viewer does not show SVG, open the [PNG version](img/luong.png).)

- **Agent** is the AI you are chatting with: Claude Desktop, Claude Code, Codex CLI.
- The agent calls WhynotFree through 1 of 3 gateways:
  - **MCP**: the agent sees WhynotFree as a set of tools. Easiest.
  - **CLI**: the agent runs `node cli.mjs …`.
  - **REST**: calls the web API `http://127.0.0.1:4400/api/...`. Use this for scripts.
- WhynotFree builds the scene, renders a 1080×1920 MP4, then copies it to the **output folder**. Point that folder at Google Drive and videos land on Drive by themselves.
- Everything runs on your machine. The server only listens on `127.0.0.1`, so other machines cannot reach it.

## 2. Preparation (once)

1. Install Node 22+, ffmpeg and Google Chrome.
2. Open PowerShell:
   ```powershell
   cd "F:\Video AI"
   npm install
   ```
3. Start the app:
   ```powershell
   npm start
   ```
   Open a browser at **http://127.0.0.1:4400**.

![WhynotFree template grid, template 009 selected](img/ui-luoi-mau.png)

Bright templates are usable. Click the ▶ button on an image to watch the template's original video.

### The `.env` file (at `F:\Video AI\.env`)
Open it with Notepad. One setting per line:
```ini
# Claude API key, so the app writes scenes itself. Without it the app uses Claude Code or waits for an agent.
ANTHROPIC_API_KEY=...

# Output folder: after rendering, MP4s are copied here (see section 6)
OUTPUT_DIR=G:\My Drive\WhynotFree

# Optional: scene-writing model / preview-reviewing model
GEN_MODEL=claude-haiku-5-5
REVIEW_MODEL=claude-opus-5-5
```
Never send the `.env` file to anyone. Never paste a key into a chat with an agent.

---

## 3. Connecting Claude

### 3a. Claude Desktop
1. Open Claude Desktop → **Settings** → **Developer** → **Edit Config**. It opens this file:
   `%APPDATA%\Claude\claude_desktop_config.json`
2. Paste this (if the file already has `mcpServers`, just add the `"whynotfree"` block inside it):
   ```json
   {
     "mcpServers": {
       "whynotfree": {
         "command": "node",
         "args": ["F:\\Video AI\\mcp\\server.mjs"]
       }
     }
   }
   ```
   Note: in JSON, backslashes `\` must be doubled `\\`.
3. Quit Claude Desktop completely (including the tray icon) and open it again.
4. In the chat box, click the tools icon. Seeing **whynotfree** with 8 tools means it works.

(This guide has no screenshots of the Claude/ChatGPT settings windows, because I could not capture other vendors' app UIs on this machine. Following the text is enough.)

### 3b. Claude Code
Run 1 command in PowerShell:
```powershell
claude mcp add --scope user whynotfree -- node "F:\Video AI\mcp\server.mjs"
```
Check it:
```powershell
claude mcp list
```
Seeing `whynotfree: ... ✓ Connected` means it works. You can also type `/mcp` inside Claude Code.

## 4. Connecting ChatGPT / Codex

### 4a. Codex CLI (recommended)
Open `%USERPROFILE%\.codex\config.toml` (create it if missing) and add:
```toml
[mcp_servers.whynotfree]
command = "node"
args = ["F:\\Video AI\\mcp\\server.mjs"]
startup_timeout_sec = 30
tool_timeout_sec = 180
```
Reopen Codex and type `/mcp` to see whether `whynotfree` is there.

### 4b. ChatGPT app (desktop/web)
Straight answer: when this guide was written (11/2026), the ChatGPT app only accepts MCP **remotely over an https address**. It cannot run a `node …` command on your machine like Claude Desktop. WhynotFree deliberately only listens on `127.0.0.1`, so cloud ChatGPT cannot reach it. I did not open the ChatGPT app to re-test this.
If you want to use ChatGPT:
- Use **Codex CLI** (section 4a). Codex runs on your machine so it can call MCP.
- Or ask ChatGPT to write the content, then paste it into the content field of the web app yourself.
- Or have an agent running on your machine call the CLI/REST (section 7).

## 5. What to say to the agent

Once connected, just talk normally. For example:

> Make a video with template 009 about: putting 3 million a month into an index fund, assuming 10%/year interest, how much after 20 years. Channel Lumfin, CTA "Follow for more money tips".

> List the ads templates that fit a finance app ad, pick 1 template, then make an 8-second intro video for Lumfin.

> Make a video with template 042 about 3 saving habits, **schedule it for 7am tomorrow**.

> Write the scene yourself (agent mode) for template 009, look at the preview, fix it until it matches the template, then render.

The agent will use these tools:
| Tool | What it does |
|---|---|
| `list_templates` | Find templates by group/keyword, with difficulty |
| `get_template` | Read a template's style guidance + scene-writing rules |
| `rewrite_script` | Rewrite raw content into a script that fits the template's content fields + duration (keeps numbers, channel name, CTA). Takes 20–90 seconds |
| `create_video` | Create a job. `auto` = the app builds it; `agent` = the agent writes the scene. `durationS` 3 seconds → 10 minutes (`90` or `"1:30"`, default 8). `runAt` schedules it |
| `submit_scene` | The agent submits the HTML scene (the app validates it before accepting) |
| `preview_job` | Returns a 16-frame image so the agent can look at it, plus the original template image for comparison |
| `render_job` | Produces the MP4 and copies it to the output folder |
| `get_job` / `list_jobs` | Check status, errors, cost |
| `list_packs` / `inspect_pack` | List installed `.lumpack` template packs (reference code `author.pack-name/slug` used by `create_video`, `edit_video`) / inspect one pack file on the machine. **There is no pack-install tool**: the user clicks *Import pack* in the app |

Videos longer than 60 seconds: the AI splits them into several consecutive 6–10 second scenes, rendering takes longer in proportion (an 8-second video takes 20–60 seconds to render, so 1:30 takes about 4–11 minutes) and uses more tokens.

`auto` uses the Claude API (costs money per token, cost recorded in the job). `agent` uses your own Claude/ChatGPT subscription to write the scene; the app only renders.

## 6. Getting to Google Drive automatically

1. Install **Google Drive for Desktop** and sign in. Drive appears as a drive, usually `G:\My Drive`.
2. Create a folder, for example `G:\My Drive\WhynotFree`.
3. Add this to `.env`:
   ```ini
   OUTPUT_DIR=G:\My Drive\WhynotFree
   ```
4. Stop the app (Ctrl+C) and `npm start` again.

Every rendered video is copied there as `<date>-<template>-<first words of content>.mp4`, for example `2026-11-27-009-moi-thang-bo-3-trieu-vao-quy-chi-so-lai.mp4` (Vietnamese content produces Vietnamese slugs). Drive syncs it to the cloud by itself. WhynotFree keeps no Google password or token.

## 7. Scheduling builds

### Option 1: inside the app (the app must be running)
On the web page: fill in the content, pick a time in the **Schedule build** field, click **Schedule video**.

![Content form: duration typed as 1:30 with a long-video warning, schedule field 7:00 tomorrow morning](img/ui-form-hen-gio.png)

The **Duration** field accepts seconds (`90`) or minutes:seconds (`1:30`, `10:00`), from 3 seconds to 10 minutes; the 8s/15s/30s/60s buttons are shortcuts.

The **Fit script to template** button (next to the Content field): the AI fits the script into the selected template's fields and the duration you entered, keeping numbers, channel name and CTA. Scripts are usually written first in Script Studio (`/script`); click **Send to video builder** to bring them here. Preview it, then click **Use this version** (click **Undo** to get the old one back).

![Rewrite for template 009, 15 seconds](img/ui-viet-lai.png)

Jobs show a **Scheduled** label with the time. When the time comes the app builds them itself (it checks every 15 seconds).

![Job list: status, player, cost](img/ui-danh-sach-job.png)

From the command line:
```powershell
node cli.mjs make --template 009 --content "content…" --at "2026-11-28T07:00"
```
Times are in the machine's local time zone. Agents over MCP use `create_video` with `runAt`.

Tip: schedule with `--mode agent`, have the agent submit the scene first (`submit_scene`), then when the time comes the app only renders and copies to Drive.

### Option 2: Windows Task Scheduler (when the app is not running)
The command `node cli.mjs run-due` runs every job that is due and exits. Have Windows call it every 5 minutes.

**Quick, 1 command** (PowerShell):
```powershell
schtasks /Create /TN "WhynotFree run-due" /SC MINUTE /MO 5 /F /TR "\"C:\Program Files\nodejs\node.exe\" \"F:\Video AI\cli.mjs\" run-due"
```

**Or click through it:**
1. Open Start, type **Task Scheduler**, open it.
2. On the right, click **Create Task…**
3. **General** tab: Name `WhynotFree run-due`. Choose *Run only when user is logged on* (needed for Chrome and the Drive drive).
4. **Triggers** tab → **New…** → *Daily*, tick **Repeat task every: 5 minutes**, *for a duration of: Indefinitely* → OK.
5. **Actions** tab → **New…**:
   - Program/script: `C:\Program Files\nodejs\node.exe`
   - Add arguments: `cli.mjs run-due`
   - Start in: `F:\Video AI`
6. **Conditions** tab: untick *Start the task only if the computer is on AC power* on a laptop.
7. OK. Right-click the task → **Run** to try it. A `0x0` in the *Last Run Result* column means it works.

It is fine if the app is running too. If both race for the same job, only one runs (there is a lock in the job folder).

## 8. Calling via CLI / REST (for scripts, or agents without MCP)

```powershell
node cli.mjs templates                       # which templates are available
node cli.mjs rewrite --template 009 --content noidung.txt --duration 30   # print the rewritten script
node cli.mjs make --template 009 --content noidung.txt --mode agent --duration 1:30
#   → prints the PROMPT.md path; the agent writes jobs\<id>\scene\index.html
node cli.mjs render <jobId>                   # preview + MP4 (+ copy to OUTPUT_DIR)
node cli.mjs list
```
REST (app running):
```powershell
$body = @{ templateId="009"; content="…"; mode="agent"; runAt="2026-11-28T07:00:00+07:00" } | ConvertTo-Json
Invoke-RestMethod -Method Post http://127.0.0.1:4400/api/jobs -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
```
| Command | What it does |
|---|---|
| `GET /api/templates` | template list |
| `POST /api/jobs` | create a job `{templateId, content, durationS, mode, runAt}` (`durationS` 3–600 or `"1:30"`) |
| `POST /api/rewrite` | rewrite a script `{templateId, content, durationS}` → `{script, notes, engine, usage}` |
| `POST /api/jobs/<id>/scene` | submit a scene `{html, brief}` |
| `POST /api/jobs/<id>/preview` | build preview.jpg |
| `POST /api/jobs/<id>/render` | render the MP4 |
| `GET /api/jobs/<id>` | status + log |

## 9. Common problems

| What you see | Why | What to do |
|---|---|---|
| Claude Desktop does not show `whynotfree` | Bad JSON, or the app was not fully quit | Check `\\` and commas, quit the app from the tray and reopen it |
| `spawn node ENOENT` | The machine cannot find the `node` command | Change `"command"` to `"C:\\Program Files\\nodejs\\node.exe"` |
| The agent reports a render timeout | Rendering took longer than ~110 seconds (busy machine) | Rendering keeps running in a background process, even after the agent stops. Tell the agent to call `get_job` again after a minute |
| `preview_job` times out | The machine is rendering many videos, previews must queue (max 3 at a time) | Wait and call again; Codex sets `tool_timeout_sec = 180` as in section 4a |
| A scheduled job does not run | The app is off and Task Scheduler is not set up | Start `npm start`, or do section 7 option 2 |
| No file in Drive | `OUTPUT_DIR` is not set, or the app was not restarted | Fix `.env`, stop the app and `npm start` again. A job log line "copied to OUTPUT_DIR" means it worked |
| `Font not in the list: "X"` | The scene uses a font the machine does not have | Switch to a font from the table in `engine/AUTHORING.md` section 4 |
| A `FONT_FALLBACK …` line in the log | A character is missing from the font (▲, →, ★…) | Draw the symbol with SVG, or change the font |
| Network call during render is blocked | The scene loads a file from the internet | Only use `./lib/...` |
| `invalid host` (421) | Called via a machine name or another IP | Only use `127.0.0.1:4400` or `localhost:4400` |
| The "Claude API" mode is greyed out on the web page | No `ANTHROPIC_API_KEY` in `.env` | Add the key and restart the app; or use "External agent" |
| Port 4400 is taken | The app is already running in another window | Close that window, or run `$env:PORT=4410; npm start` |

In a narrow browser window the UI switches to one column and the **Build video** button sits at the bottom:

![UI in a narrow window](img/ui-dien-thoai.png)

<p align="center">
  <a href="https://github.com/zettuzz/whynotfree"><img alt="WhynotFree" src="https://img.shields.io/badge/WhynotFree-fork_of_LumReels-111?style=for-the-badge"></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-a46bff?style=for-the-badge"></a>
  <img alt="Node 22+" src="https://img.shields.io/badge/node-22%2B-3c873a?style=for-the-badge&logo=node.js&logoColor=white">
  <img alt="MCP ready" src="https://img.shields.io/badge/MCP-ready-111?style=for-the-badge">
</p>

<p align="center">
  <b>WhynotFree</b> turns a piece of text into a 1080×1920 vertical video in one of 180 visual styles.<br>
  No stock footage and no drag-and-drop templates. The AI reads a written description of the style and
  <b>codes a brand-new HTML/SVG/WebGL scene</b> for your content, then the engine renders an MP4 with music,
  sound effects and a voice-over.
</p>

**WhynotFree is a fork of [LumReels](https://github.com/lumtekvn/lumreels)** (MIT), maintained at
[zettuzz/whynotfree](https://github.com/zettuzz/whynotfree). The core engine comes from LumReels; the changes in
this copy are our own. It is not affiliated with Lumtek or the LumReels project.

## What is different in this fork

- **English-only interface and docs** (the Vietnamese README is dropped; the UI has no language switch).
- **Dark monochrome redesign** of the web app.
- **First-run onboarding tour** that walks through the video builder and opens Script Studio, replayable from the Guide button.
- **17 more style cards** (ids 165–181) with English guidance and thumbnails: PS2-era game scene, 2004 life-sim house, blocky game-world story, locked-horizon launch film, paper-collage map explainer, PS1 low-poly world, voxel build, flat-vector space, line-art tree, 3D map route, exploded view, graph, minimal steps, stick-figure reel, 3D cartoon what-if.
- **Self-contained 3D**: the three.js engine and the animation kits are vendored in this repo instead of being downloaded at install.
- **Script Studio first**: write the script in Script Studio, send it to the builder, then pick a template. The template-guide language selector is gone (English guide always).
- **OpenCode first**: the scene writer runs on [OpenCode](https://opencode.ai), not on Claude. Auto mode falls back to OpenCode when no API key is set, and the Engine section lets you pick OpenCode directly.
- **FreeLLMAPI**: still supported as an OpenAI-compatible provider (`http://127.0.0.1:31415/v1`); OpenCode can connect to it itself, and old FreeLLMAPI settings keep working.
- **Filipino voice-over** through Piper (CPU-only, light) with edge-tts as fallback. The Vietnamese edge voices and the voice-clone panel are removed in this copy.
- **No updates pulled from LumReels**: this fork tracks its own repository, so the app only updates from `zettuzz/whynotfree`.

Internal identifiers were renamed too: the npm package is `whynotfree`, the config folder is `~/.whynotfree` (override with `WHYNOTFREE_HOME`), and the environment variables use the `WHYNOTFREE_` prefix. Existing data in `~/.lumreels` is moved to `~/.whynotfree` on first start, and saved browser settings are carried over.

## Quick start

You need **Node 22+**, **ffmpeg** and **Google Chrome**.

```bash
git clone https://github.com/zettuzz/whynotfree.git
cd whynotfree
npm install      # copies three/gsap and the font families
npm start        # opens http://127.0.0.1:4400
```

`npm start` checks **this** repository for a newer version first and offers to update (`git pull` + `npm install`
when dependencies changed). Skip with `WHYNOTFREE_SKIP_UPDATE=1`, auto-accept with `WHYNOTFREE_AUTO_UPDATE=1`.

The Windows installer scripts in `install/windows/` (`WhynotFree-Setup.cmd`, installs into `%LOCALAPPDATA%\WhynotFree`)
work, but the manual install above is the tested path in this fork.

## What it does (inherited engine)

|  |  |
|---|---|
| 🎬 **180 styles** | Faceless explainers, ads and mixed media: cosmic shaders, low-poly 3D, paper cut-outs, 8-bit pixel art, risograph, terminal UIs… Each style is a text file (palette, fonts, layout, beat-by-beat timing), not a video. |
| ✍️ **AI writes the scene** | The AI writes a fresh scene for every piece of content, then checks its own preview frames and fixes what it sees. **Fit script to template** fits your script into the style's slots. |
| 📝 **Script Studio** | A separate page (`/script`): platform, hook angle, structure and CTA type in, beat-by-beat scenes with time ranges, on-screen text, narration and shot notes out — all editable, then **Send to video builder**. |
| 🔊 **Sound included** | 6 music styles and ~30 sound effects, synthesized and synced to the motion. English voices from Kokoro, Filipino from Piper, both local, edge-tts as fallback. Mixed to −14 LUFS. Swap music or voice without re-rendering the picture. |
| 🧩 **Many styles at once** | Pick multiple, up to 12 styles, type your content once: one video per style. |
| 🤖 **Built for AI agents** | MCP server, CLI and REST: create a video, submit a scene, preview, render, schedule. |
| ⏱️ **3 seconds to 10 minutes** | Type `90` or `1:30`. Every frame is a pure function of time, so renders are deterministic. |
| ✂️ **Edit your own footage** (beta) | Drop a talking-head clip, pick an edit style: transcription, pause cutting, word-timed captions, zooms, reframe, ducked music, sound effects. |
| 🎞️ **Long video to reels** (beta) | Paste a podcast or livestream (file or YouTube link): it finds moments that stand on their own, scores them, and builds each into a reel. |
| 🎥 **B-roll** (beta) | Matching cutaways from Pexels/Pixabay, your own tagged clips, or a YouTube segment, on their own timeline row. |

## Voices

Voice-over is optional; music and sound effects need nothing extra.

```bash
pip install kokoro soundfile   # English voices, runs locally
pip install piper-tts          # Filipino voice (CPU-only, light)
pip install edge-tts           # online fallback
```

Chinese, Japanese and other Piper voices also work: any voice id shaped `<lang>_<REGION>-<name>-<quality>` is
accepted.

## Connect an AI agent

```jsonc
// claude_desktop_config.json, .mcp.json, or any MCP client config
{
  "mcpServers": {
    "whynotfree": { "command": "node", "args": ["/path/to/whynotfree/mcp/server.mjs"] }
  }
}
```

Tools include `list_templates`, `rewrite_script`, `create_video`, `submit_scene`, `preview_job`, `render_job` and
`set_audio`.

```bash
node cli.mjs make --template 009 --content script.txt --duration 30 --at 2026-12-01T07:00
node cli.mjs make --template 009 --content script.txt --ratio 16:9   # 9:16 (default) · 16:9 · 4:3 · 3:4
```

## How it works

```
content + style ──► PROMPT (style guidance + scene-authoring rules)
                     │
                     ▼
          AI writes scene/index.html ──► 16-frame preview + font check ──► AI fixes
                     │
                     ▼
   HyperFrames (headless Chrome) renders 1080×1920 @ 30fps ──► mix music · SFX · voice ──► out.mp4
```

Each scene is an HTML page that declares `VideoScene.define({ duration, render(t) })`. Every frame is a pure
function of `t`, so DOM, SVG, Canvas, WebGL shaders and Three.js all render frame-exact.

## Docs

|  |  |
|---|---|
| [docs/FAQ.md](docs/FAQ.md) | Is this the same app as LumReels, what changed, compatibility, updates |
| [docs/CHI-TIET.md](docs/CHI-TIET.md) | `.env` options, job lifecycle, full CLI/REST/MCP reference, folder layout, audio, adding a new style |
| [docs/HUONG-DAN-KET-NOI-AGENT.md](docs/HUONG-DAN-KET-NOI-AGENT.md) | Connecting Claude, ChatGPT/Codex, scheduling, Google Drive export |
| [engine/AUTHORING.md](engine/AUTHORING.md) | Scene-authoring rules for the AI (or for you) |
| [templates/GUIDANCE-SPEC.md](templates/GUIDANCE-SPEC.md) | The 12-section format for describing a style |

## License

[MIT](LICENSE) — Copyright (c) 2026 Lumtek (the original project); the fork's changes are released under the same
license. Rendering by [HyperFrames](https://www.npmjs.com/package/hyperframes) (Apache-2.0); fonts under OFL;
English TTS by [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache-2.0); Filipino TTS by
[Piper](https://github.com/OHF-Voice/piper1-gpl) (GPL-3.0, runs as a separate process; the Filipino voice is
CC BY-NC-SA 4.0). Third-party licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<p align="center"><sub>Original project by Lumtek · Vietnam · this fork maintained by zettuzz</sub></p>

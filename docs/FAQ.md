# FAQ

## Is WhynotFree the same app as LumReels?

No. **WhynotFree is a fork of [LumReels](https://github.com/lumtekvn/lumreels)** - it starts from the LumReels codebase and adds its own changes on top. The original project is MIT-licensed (Copyright (c) 2026 Lumtek); the fork keeps that license and that copyright notice, and its own changes are under the same MIT terms.

## What is inherited from LumReels?

The core product:

- The pipeline: an AI reads a written style description (a guidance file), writes a brand-new HTML/SVG/WebGL scene for the content, HyperFrames renders it in headless Chrome, and the engine mixes audio and muxes the final MP4.
- The CLI (`cli.mjs`), the MCP server (`mcp/server.mjs`), the packs system (`.lumpack`), the template catalog and the 12-section guidance format.
- The video editing tools (Edit your video), long-video-to-reels, b-roll and the install scripts.
- The documentation and project layout.

## What does this fork change?

- **Brand.** The user-facing name is **WhynotFree** instead of LumReels (page titles, header, docs, server log line).
- **Language.** The UI is **English-only**; the original ships a Vietnamese-first interface, and the fork drops the Vietnamese README.
- **Look.** The web interface is a dark, monochrome redesign (the original uses a warm light theme).
- **Onboarding.** A first-run guided tour walks through the video builder and into Script Studio, and can be replayed from the Guide button.
- **Templates.** New style cards were added (ids 165-181), with guidance written directly in English - including PS2-era game scene, 2004 life-sim house, blocky game-world story, locked-horizon launch film, paper-collage map explainer, voxel build, exploded-view product, line-art tree and 3D cartoon what-if.
- **3D.** A three.js engine is vendored for the 3D styles.
- **Template cards** show what each style is built with (three.js, WebGL, SVG, canvas, DOM).
- **Script Studio first.** The script-writing flow leads: write the script in Script Studio, send it to the builder, then pick a template.

## What stays the same?

The pack format, the template and guidance formats, the CLI and MCP interfaces, and the MIT license. Packs made for LumReels still load here. The config folder was renamed to `~/.whynotfree` - on first start the old `~/.lumreels` folder is moved over, so keys, voices and packs carry.

## Did the fork rename internal identifiers?

Yes. The npm package is `whynotfree`, the config folder is `~/.whynotfree` (`WHYNOTFREE_HOME`), the environment variables use the `WHYNOTFREE_` prefix, and the browser storage keys and events use `whynotfree`. Nothing is lost: the old `~/.lumreels` folder is migrated on first start and the old `lumreels.*` browser settings are copied over. The `.lumpack` pack extension stays as it is, because it is the shared pack format.

## Where can I see exactly what changed?

In the git history: the original LumReels repo is kept as a reference remote named `upstream` (`git remote -v` → `github.com/lumtekvn/lumreels`), never merged from. The shared history is below, and the fork's commits sit on top of it. `git log --oneline upstream/main..main` lists the fork's commits; `git status` shows the working changes not yet committed.

## Does WhynotFree update itself from LumReels?

No. This fork intentionally does not track the original repository's branch, so the app's self-update check has nothing to follow from LumReels and stays quiet. Updates come from this fork's maintainers: if you fork this copy, you pull from this repository - not from LumReels - by setting it as your `origin` and tracking its `main` branch.

## Does this fork work with LumReels templates and packs?

Yes. The catalog entry format and the guidance format are unchanged, so packs and custom templates made for LumReels load here. The fork's own templates live in the same `templates/` folders.

## Is it affiliated with LumReels or Lumtek?

No. It is an independent fork under the MIT license. LumReels and Lumtek are the original authors; bugs in the fork's changes belong to the fork.

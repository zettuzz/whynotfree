# Guidance authoring format for 1 video template

Each template in `templates/catalog.json` has exactly 1 `templates/guidance/<id>.md` file.
The reader of this file is the **scene-building AI**: it receives the user's new content + the guidance file, then writes new scene code into a video in the same style as the template. It does NOT watch the original video, so the guidance must be enough to rebuild the style without looking at the template.

## What to write from
- Your own reference video (self-shot, self-made, or one you have the right to use), frames extracted with `python tools/fetch_refs.py` (see README, "Adding a new template"). `templates/ref/` lives only on your machine, it is never pushed to the repo.
- `templates/ref/<id>/sheet.jpg`: 4x4 grid, 16 frames, 0.5 seconds apart, read left→right, top→bottom (frame 1 = 0.0s, frame 16 = 7.5s).
- `templates/ref/<id>/frames/f_01..16.jpg`: each frame larger, open when you need detail (small text, patterns, transitions).
- `templates/catalog.json`: style name, group (faceless / ads / multi-style).
- If you cannot hear the audio: infer the sound part from the image + description and mark it clearly as a "suggestion".

## Writing rules
1. Describe what is visible, with measurements: colours as estimated hex codes, positions as % of the 1080×1920 frame, timing in seconds.
2. Separate **style** (constant across all content) from **sample content** (replaceable). Do NOT copy brand names, venue/channel/handle names, character names, slogans, prices or specs of the reference video into the guidance — including in the example column: the scene AI copies examples straight into the video. Example slots use placeholders (`<tên quán>` → `<shop name>`, `@tenkenh` → `@channelhandle`) or neutral self-made Vietnamese examples.
3. Every rule must be checkable on a frame ("title on 2 lines, line 2 has 1 yellow phrase"), never "pretty, modern".
4. Do not invent details you cannot see in the frame. Guesses are marked "(đoán)" → "(guess)".
5. 80–160 lines. In Vietnamese (the English version goes to `templates/guidance-en/`).
6. The technique must run in the engine: Three.js core only (no `examples/jsm` addons), fonts from AUTHORING §4, performance budget AUTHORING §10.8.

## Mandatory structure (keep the exact section names, in order)

```
---
id: "009"
title: Compound-interest chart growing   # style name = name in catalog.json
category: faceless            # faceless | ads | multi-style
genre: personal finance
technique: [svg, dom]         # svg | dom | canvas2d | webgl-shader | three
difficulty: 2                 # 1 easy (flat 2D) … 5 hard (3D + shader + acting characters)
aspect: "9:16"
duration_s: 8
narration: false              # does the original template have narration? (guess from the description)
---

## 1. One line
What this video is, for which channel/industry, what makes viewers stop.

## 2. Fits which content
3–5 bullets: kinds of content that fit this template; 1–2 bullets: kinds that don't.

## 3. Content slots
The first line of the section is always: "Examples only show the slot format; do not copy the examples into the video."
Table: slot name | required? | limit (words, lines, data type) | neutral example (never text from the reference video).
This is what the AI must extract from the user content before building.

## 4. Visual style
Palette (hex + role), fonts (typeface + closest Google font), material/texture,
line work, lighting, grain/noise, depth. What is always present on the frame.

## 5. Layout
Regions of the 1080×1920 frame in % (top to bottom), what sits where, safe margins.

## 6. Timeline
Rhythm table: second mark | what happens | which element enters/leaves | motion type (easing, duration).
Must cover all 0–8s. State the hook beat (0–1s), the climax, and the closing frame.

## 7. Motion rules
Overall rhythm (how often a new element appears), characteristic easing, continuous background motion,
camera (static / push / fly), transitions. What NEVER stands still.

## 8. How to build in code
Concrete technique hints to get the exact look: which parts SVG, which canvas/shader/three,
procedural texture tricks (no external images), formulas if any.

## 9. Sound (suggested)
What kind of background music, sound effects on which marks, whether there is narration and what the voice is like.

## 10. When content runs longer than 8 seconds
How to multiply the template into several scenes: which scene repeats, what stays continuous, how transitions work.

## 11. Don't
3–6 mistakes that would push the video away from the template style.

## 12. Self-check
5–8 yes/no questions to compare the rendered frame with the template.
```

Finished reference example: `templates/guidance/009.md`.

## English version (`templates/guidance-en/<id>.md`)
English user content → `generator/prompt.mjs` loads the English version if present (otherwise the Vietnamese version + the rule "all on-screen text in English").
The English version keeps the frontmatter (only translate `title`, `genre`), keeps the §3 slot names, and has all 12 sections with the names: 1. One line · 2. Fits which content · 3. Content slots · 4. Visual style · 5. Layout · 6. Timeline · 7. Motion rules · 8. How to build in code · 9. Sound (suggested) · 10. When content runs longer than 8 seconds · 11. Don't · 12. Self-check.
Check: `node scripts/guidance-en.mjs check`. Batch translation: `prep` → batch tool → `apply` (see the top of the script).

---json
{
  "id": "huong-dan-buoc",
  "name": "Hướng dẫn từng bước",
  "nameEn": "Step-by-step tutorial",
  "summary": "Hướng dẫn: Bước 1/2/3, chữ gõ từng ký tự, tick dần",
  "summaryEn": "Tutorial: Step 1/2/3, typewriter captions, ticks as you go",
  "fit": "Hướng dẫn làm theo từng bước",
  "fitEn": "Step-by-step tutorials",
  "aboutEn": "For tutorials: installing an app, cooking, opening an account, changing a setting. Viewers follow along, so they always see which step they are on and how many are left. Opens with the result, then each step in order, ends with the result or a tip.",
  "version": 1,
  "order": 8,
  "pause": 0.4,
  "cutFillers": true,
  "captions": { "style": "huong-dan-buoc", "maxWords": 4, "position": "lower", "font": "Space Grotesk", "highlightsPerMinute": 6, "numbers": true },
  "look": { "font": "'Space Grotesk'", "weight": 700, "size": 70, "upper": false, "color": "#FFFFFF", "hi": "#5EA2FF", "karaoke": false, "cy": 0.72, "enter": "typewriter" },
  "zoom": { "kind": "push", "scale": 1.06, "dur": 2.0, "minGap": 7, "perMinute": [2, 5] },
  "sfx": { "onZoom": null, "max": 25, "gainDb": -12 },
  "music": { "gainDb": -26, "duckDb": 12, "fadeOut": 1.5, "default": "chill" },
  "graphics": {
    "accent": "#5EA2FF", "perMinute": [4, 10], "zoom": 1.05, "types": ["title_card", "checklist", "spec_table", "counter"], "stepTracker": true,
    "sfxBig": "click", "sfxSmall": "pop", "sfxStamp": "stamp", "sfxTick": "tick", "sfxGainDb": -11
  }
}
---
# Step-by-step tutorial

For tutorials: installing an app, cooking, opening an account, changing a setting. Viewers follow along, so they must always know which step they are on and how many are left. Opens with the result ("3 steps to…"), then each step in order, and ends with the result or a tip.

## Cutting
- Drop retakes (keep the last one), lines about the recording session, filler words.
- Keep every step, even short ones. One missing step makes viewers do it wrong.
- Keep button names, menu names and numbers (temperature, minutes, amounts) verbatim.
- Silences under 0.4 seconds while the speaker is doing something are left alone so viewers can follow.

## Captions
- 3–4 words at a time low in the frame, regular case (Space Grotesk 700, 70 px).
- Shown as letters typed one by one like a typewriter (the engine will do this; until then it slides up).
- Highlights in blue #5EA2FF: button/menu names ("Settings", "Save"), numbers, the word "not" in warnings. About 1 word every 10 seconds.

## Zoom
- Gentle 1.06× push when the speaker points at the screen or the object being worked on. 2–5 times per minute, ≥ 7 seconds apart. No punch.

## Graphics
- Each step gets 1 `title_card` at the words where the speaker starts the step ("step one", "first", "next", "after that"):
  - `kicker`: "BƯỚC 1", "BƯỚC 2"… (STEP 1, STEP 2) in the right order,
  - `title`: the task ≤ 28 characters, starting with a verb ("Open the app, go to Settings").
- If the speaker does not number the steps, you still number them in order of appearance.
- Steps with values (temperature, time, dosage): `counter` or `spec_table` on the words of that number.
- At the end of the clip, 1 `checklist` of the steps done, `ok: true`, each entry ≤ 30 characters. If the speaker summarises, follow their words; if not, spread `word` evenly over the last sentence, ≥ 0.4 seconds apart.
- When the engine has a step progress bar (`stepTracker`), steps tick along in the top corner for the whole clip; the final checklist stays.

## Sound effects
- The code attaches "click" when a step card enters, "tick" for each checklist entry.
- You add "success" on the final result sentence (just 1).

## Music
- "chill" (lofi) at −26 dB, low so it does not cover the instructions.

## Self-check
- The number of STEP cards equals the steps the speaker does, in order, no skipped numbers.
- Button/menu names on cards are spelled exactly as on screen (per the proper names the user declared).
- The final checklist matches the number of steps.

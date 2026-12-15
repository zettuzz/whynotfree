---json
{
  "id": "meo-15s",
  "name": "Mẹo nhanh 15 giây",
  "nameEn": "15-second tip",
  "summary": "Một mẹo duy nhất, ≤ 20 giây, chữ móc to đầu clip",
  "summaryEn": "One tip only, ≤ 20 s, big hook text up front",
  "fit": "Một mẹo nhanh duy nhất",
  "fitEn": "One quick tip",
  "aboutEn": "For ONE tip only. Output is 12–20 s, no longer. Hook states the tip's benefit (≤ 2 s), body shows how, and the ending shows the result. No intro, no follow call.",
  "version": 1,
  "order": 13,
  "pause": 0.15,
  "cutFillers": true,
  "target": 15,
  "maxSec": 20,
  "hook": { "pullToFront": true, "maxSec": 2, "repeatInPlace": false, "text": { "maxChars": 24, "until": 2.0, "font": "'Bangers'", "size": 150, "cy": 0.22, "color": "#FFFFFF", "hi": "#00FF87" } },
  "captions": { "style": "meo-15s", "maxWords": 2, "position": "middle", "font": "Bangers", "highlightsPerMinute": 15 },
  "look": { "font": "'Bangers'", "weight": 400, "size": 128, "upper": true, "color": "#FFFFFF", "hi": "#00FF87", "karaoke": false, "cy": 0.64, "enter": "pop" },
  "zoom": { "kind": "punch", "scale": 1.25, "dur": 0.5, "minGap": 1.5, "perMinute": [20, 35] },
  "sfx": { "onZoom": "bubble", "max": 16, "gainDb": -10 },
  "music": { "gainDb": -20, "duckDb": 9, "fadeOut": 0.6, "default": "playful" },
  "graphics": {
    "accent": "#00FF87", "perMinute": [2, 8], "zoom": null, "types": ["title_card", "sticker"],
    "sfxBig": "zap", "sfxSmall": null, "sfxStamp": "stamp", "sfxTick": null, "sfxGainDb": -10
  }
}
---
# 15-second tip

For ONE tip only ("how to stop hidden app charges", "the 3-second shirt fold"). Output is 12–20 seconds, no longer. The hook states the tip's benefit (≤ 2 seconds), the body shows how, the end shows the result. No intro, no follow call.

## Cutting
- Cut hardest of all styles. Drop greetings, lead-ins, retakes, filler words, follow/like calls.
- Clip with several tips: keep only the best one or the one the user asked for. Drop the rest.
- Each how-to sentence keeps verb + object, drop extra explanations if the total goes over 20 seconds.
- Never drop numbers, button names, negation.
- Hook sentence: the shortest benefit line. Record it in notes as `HOOK: [i]–[j]`. When the engine has `hook.pullToFront`, the code moves it to the front (not repeated in place). Until then: drop every word before the hook sentence that carries no meaning.
- The user runs with `--target 15` so the code picks the segment. If the output is still over 20 seconds, drop more explanation sentences.

## Captions
- 1–2 words at a time, comic-style uppercase (Bangers, 128 px), lower mid-frame, popping hard.
- Highlights in neon green #00FF87: numbers, the main verb of the tip. About 1 word every 4 seconds.
- First 0–2 seconds: big hook text (≤ 24 characters) high in the frame (the engine will do this via `hook.text`).

## Zoom
- Short 1.25× punch (0.5 s) on every action verb and number. 20–35 times per minute (i.e. 5–9 for a 15-second clip), ≥ 1.5 seconds apart.

## Graphics
- Hook text 0–2 seconds: for now use 1 `title_card` on the first kept word, `kicker` "MẸO 15 GIÂY" (15-SECOND TIP), `title` = the tip's benefit ≤ 28 characters, `until` = end of the hook sentence. Once the engine has `hook.text`, drop this card.
- Final result sentence: 1 `sticker` ≤ 16 characters taken from the narration ("XONG!" (DONE!), "HẾT BỊ TRỪ TIỀN" (NO MORE CHARGES)). Never invent a result.

## Sound effects
- The code attaches "bubble" to every zoom, "zap" when the hook card enters, "stamp" when the sticker stamps.
- You add "success" on the last word (1).

## Music
- "playful" (marimba, 112 BPM) at −20 dB, cutting off quickly at the end (0.6-second fade).

## Self-check
- Total kept duration ≤ 20 seconds (estimate from the second marks of the first and last kept words minus what was dropped).
- Exactly one tip, with enough how-to for viewers to follow it.
- The hook sentence is within the first 2 seconds.

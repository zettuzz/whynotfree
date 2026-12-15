---json
{
  "id": "quan-diem-gat",
  "name": "Quan điểm gắt",
  "nameEn": "Hot take",
  "summary": "Câu gắt nhất kéo lên đầu, chữ đập, zoom mạnh",
  "summaryEn": "Spiciest line pulled to the front, slam captions, hard zooms",
  "fit": "Hot take, tranh luận",
  "fitEn": "Hot takes, debates",
  "aboutEn": "For hot takes and debates. The most controversial line is heard in the very first second, then the argument. Hook is the spiciest claim (≤ 4 s), body is 2–3 reasons, and the ending challenges the viewer.",
  "version": 1,
  "order": 10,
  "pause": 0.22,
  "cutFillers": true,
  "hook": { "pullToFront": true, "maxSec": 4, "repeatInPlace": true, "sfx": "boom", "flash": true },
  "captions": { "style": "quan-diem-gat", "maxWords": 2, "position": "middle", "font": "Alfa Slab One", "highlightsPerMinute": 14 },
  "look": { "font": "'Alfa Slab One'", "weight": 400, "size": 104, "upper": true, "color": "#FFFFFF", "hi": "#FF1F1F", "karaoke": true, "cy": 0.50, "enter": "slam" },
  "zoom": { "kind": "punch", "scale": 1.35, "dur": 0.7, "minGap": 2, "perMinute": [15, 25] },
  "sfx": { "onZoom": "punch", "max": 30, "gainDb": -8 },
  "music": { "gainDb": -22, "duckDb": 10, "fadeOut": 0.8, "default": "epic" },
  "graphics": {
    "accent": "#FF1F1F", "perMinute": [1, 3], "zoom": null, "types": ["sticker"],
    "sfxBig": null, "sfxSmall": null, "sfxStamp": "impact", "sfxTick": null, "sfxGainDb": -9
  }
}
---
# Hot take

For hot takes and debates ("saving is useless if…", "don't listen to home-buying advice"). The most controversial line must be heard in the very first second, then the argument. When picking the segment: the hook is the spiciest claim (≤ 4 seconds), the body is 2–3 reasons, the end is a closing line that challenges the viewer.

## Cutting
- Cut very hard: drop greetings, hedging ("in my personal opinion…" if long), retakes, filler words.
- Silences are trimmed by the code to a very short length. Relentless rhythm, no room to breathe.
- Never drop negation or conditions ("if", "unless") because dropping them changes the meaning and makes it wrong.
- Find the hook sentence: the spiciest, shortest line that still makes sense alone. Record it in notes as `HOOK: [i]–[j]` (first and last word indices). When the engine has `hook.pullToFront`, the code pulls it to the front of the clip, inserts a white flash + "boom", then plays the clip from the start (the line stays in its original place too). Before the engine can do that: drop every sentence before the hook that carries no meaning, so the hook lands in the first 2 seconds as much as possible.

## Captions
- 1–2 words at a time, thick square-serif uppercase (Alfa Slab One, 104 px), dead centre.
- Words slam down (big then settle, slight shake; the engine will do it, until then use a pop). Karaoke: the spoken word turns red #FF1F1F.
- Red highlights (about 1 word every 4 seconds): judgment words ("wrong", "useless", "scam"), numbers, negation words.

## Zoom
- Hard 1.35× punch (0.7 s) on the heaviest word of each sentence. 15–25 times per minute, ≥ 2 seconds apart.
- The hook sentence always gets 1 zoom on its spiciest word.

## Graphics
- 1–2 `sticker`s of short text ≤ 16 characters on the hook and closing lines, taken from the speaker's own words ("SAI BÉT" (DEAD WRONG), "ĐỪNG MUA" (DON'T BUY)). Never invent a claim the speaker did not make.

## Sound effects
- The code attaches "punch" to every zoom, "impact" when the sticker stamps.
- You add "boom" on the last word of the hook (1) and at most 1 "braam" on the closing line.

## Music
- "epic" (strings, war drums) at −22 dB, ducked under speech.

## Self-check
- notes has a `HOOK:` line covering exactly one complete sentence, ≤ 4 seconds.
- No kept sentence lost a condition that changes its meaning.
- No sticker attacking a specific person/group.

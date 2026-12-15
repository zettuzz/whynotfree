---json
{
  "id": "sach-gon",
  "name": "Sạch và gọn",
  "nameEn": "Clean and tight",
  "summary": "Cắt ngập ngừng, phụ đề gọn dưới khung, zoom nhẹ",
  "summaryEn": "Trims hesitations, tidy captions low in frame, gentle zoom",
  "fit": "Nói trước máy, người mới",
  "fitEn": "Talking to camera, beginners",
  "aboutEn": "For beginners talking to camera. Goal: viewers hear one smooth take, with no stumbles and no effects pulling focus.",
  "version": 1,
  "order": 1,
  "pause": 0.35,
  "cutFillers": true,
  "captions": { "style": "sach-gon", "maxWords": 3, "position": "lower", "font": "Be Vietnam Pro", "highlightsPerMinute": 6 },
  "zoom": { "kind": "punch", "scale": 1.1, "dur": 1.6, "minGap": 5, "perMinute": [3, 8] },
  "sfx": { "onZoom": null, "max": 3, "gainDb": -10 },
  "music": { "gainDb": -22, "duckDb": 10, "fadeOut": 1.5 }
}
---
# Clean and tight

For beginners talking to camera. Goal: viewers hear one smooth take, with no stumbles and no effects pulling focus.

## Cutting
- Drop every retake: if a sentence or half a sentence is botched and said again, **keep the last take**, drop the earlier ones (including the unfinished part).
- Drop lines about the recording itself ("hold on", "let's go again", "mic test", "let me say that again").
- Drop filler words "ờ, ừm, à…" (Vietnamese fillers: uh, um) when they stand alone. Do not drop "à, ạ, nhé, nha" when they are sentence-final particles.
- Long silences are trimmed by the code, do not list them.
- Never drop words that carry meaning (numbers, names, negation "không" (not), "chưa" (not yet)).

## Captions
- 2–3 words at a time, white text with a black outline, highlighted words in yellow.
- Highlights: numbers, proper names, the most important word of a sentence. About 1 word every 10 seconds, never highlight particles.
- Fix the spelling of proper names/terms the ASR got wrong (e.g. "luôn phin" → "Lumfin" if the user asked for it).

## Zoom
- Gentle zoom (1.1×) on the most important word of an idea, at least 5 seconds apart, 3–8 times per minute.

## Sound effects
- Almost none; at most 3 "pop" sounds on main ideas.

## Self-check
- Re-read the kept part: every sentence is complete in meaning, no first/last word lost.
- Never two zooms in a row.

---json
{
  "id": "thong-tin-do-hoa",
  "name": "Thông tin, nhiều đồ hoạ bảng biểu",
  "nameEn": "Info graphics heavy",
  "summary": "Bảng giá, biểu đồ, thông số hiện đúng lúc nói",
  "summaryEn": "Price tags, charts and spec tables timed to speech",
  "fit": "Review phần cứng, giá cả, so sánh",
  "fitEn": "Hardware reviews, prices, comparisons",
  "aboutEn": "For hardware reviews, pricing and product comparisons. A 30–60 s info short: every number spoken turns into a graphic (counter, bar chart, comparison, spec table, price tag), so viewers hear it and see it.",
  "version": 1,
  "order": 3,
  "pause": 0.3,
  "cutFillers": true,
  "captions": { "style": "thong-tin-do-hoa", "maxWords": 4, "position": "lower", "font": "Be Vietnam Pro", "highlightsPerMinute": 8, "numbers": true },
  "zoom": { "kind": "push", "scale": 1.06, "dur": 2.0, "minGap": 6, "perMinute": [2, 6] },
  "sfx": { "onZoom": null, "max": 40, "gainDb": -12 },
  "music": { "gainDb": -24, "duckDb": 10, "fadeOut": 1.5, "default": "chill" },
  "graphics": {
    "accent": "#FCE802", "perMinute": [6, 14], "zoom": 1.06,
    "sfxBig": "whoosh", "sfxSmall": "pop", "sfxStamp": "stamp", "sfxTick": "tick", "sfxGainDb": -11
  }
}
---
# Info graphics heavy

For hardware reviews, prices and product comparisons (the speaker talks about a GPU, price, performance, with a PC/keyboard in frame). A 30–60 second "info" short: every number spoken becomes a graphic (counter, bar chart, comparison table, spec table, price tag), so viewers hear it and see the number.

## Cutting
- Drop every retake (keep the last one), unfinished sentences, long greetings/channel intros, lines about the recording session.
- Drop filler words "ờ, ừm, à…" (uh, um) when they stand alone. Do not drop sentence-final particles ("nhá, ạ, nha").
- Never drop words carrying numbers, product names, units, negation.

## Captions
- 2–4 words at a time in the lower third, white text with black outline, digits and their units ("20 triệu" (20 million), "16GB") coloured with the accent automatically.
- Extra highlights: product name, important words ("up", "cut", "sold out"). Never highlight particles.
- Fix product names/terms the ASR got wrong using the proper-names list (e.g. "vờ ga" → "VGA", "5060T" → "5060 Ti").

## Graphics
- When the speaker says ONE memorable number (price, %, FPS, capacity): `counter` or `price_tag` exactly when that number is said.
- When the speaker compares 2–5 products on one number (price, FPS): `bar_chart`, each column growing exactly when that product is mentioned.
- When comparing 2 products across criteria: `compare` (A vs B), rows appearing when a criterion is mentioned.
- When listing specs (VRAM, clock, power, bus): `spec_table`, rows rising with the narration.
- When telling how a price changes over marks (before/now/soon): `line_chart`.
- When listing reasons/advice: `checklist`, ticking along with each point.
- When moving to a big idea (reason 1, reason 2…): a short `title_card`.
- A strong, short claim ("NGÁO GIÁ" (OVERPRICED), "HẾT HÀNG" (SOLD OUT)): `sticker`.
- Numbers must match the speaker. If they say "9 rưỡi" (half past nine / 9.5) write 9.5 million; if they say roughly "22–23" write exactly that range in the text box. Never add/subtract/convert by yourself.
- Every number carries the unit the speaker used (million, %, GB, FPS…): "sát 30 triệu" (close to 30 million), not "sát 30". If the speaker leaves the unit implied and the neighbouring sentence talks about the same kind of number, still write that unit (the code fills it in if missing).
- Numbers the ASR is unsure about (low probability, different on re-listen, wrong unit) are not printed on graphics by the code, only recorded in a note for the viewer to re-check.
- Do not crowd: at least 1 empty second between 2 large graphics, and not every sentence gets a graphic.

## Zoom and sound
- A gentle push zoom (1.06×) when a large graphic enters (the code adds it); otherwise very few zooms.
- Large graphics enter with "whoosh", numbers/tags with "pop"/"stamp", checklists "tick" per point (the code adds them).
- Light background music (lofi) sits under the voice, ducked when speaking.

## Self-check
- Every number on a graphic was said by the speaker (or the graphic says "estimate").
- Graphics do not cover the face or captions, and text does not overflow the frame.

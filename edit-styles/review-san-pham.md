---json
{
  "id": "review-san-pham",
  "name": "Review sản phẩm",
  "nameEn": "Product review",
  "summary": "Đập hộp, đánh giá: tem giá, bảng thông số, kết luận",
  "summaryEn": "Unboxing and review: price tag, spec table, verdict",
  "fit": "Đập hộp, đánh giá đồ",
  "fitEn": "Unboxing, product reviews",
  "aboutEn": "For unboxing and reviewing gear (phones, earbuds, cosmetics, home goods). Viewers want three things: the price, what is in it, and whether to buy. Opens on the price or a curious take, then pros and cons, then the verdict.",
  "version": 1,
  "order": 7,
  "pause": 0.32,
  "cutFillers": true,
  "captions": { "style": "review-san-pham", "maxWords": 3, "position": "lower", "font": "Oswald", "highlightsPerMinute": 8, "numbers": true },
  "look": { "font": "'Oswald'", "weight": 700, "size": 88, "upper": true, "color": "#FFFFFF", "hi": "#A78BFA", "karaoke": false, "cy": 0.77, "enter": "pop-soft" },
  "zoom": { "kind": "push", "scale": 1.08, "dur": 1.4, "minGap": 4, "perMinute": [5, 10] },
  "sfx": { "onZoom": null, "max": 30, "gainDb": -12 },
  "music": { "gainDb": -24, "duckDb": 10, "fadeOut": 1.5, "default": "playful" },
  "graphics": {
    "accent": "#A78BFA", "perMinute": [5, 12], "zoom": 1.05, "types": ["price_tag", "spec_table", "compare", "counter", "sticker", "checklist"],
    "sfxBig": "swoosh", "sfxSmall": "pop", "sfxStamp": "stamp", "sfxTick": "tick", "sfxGainDb": -11
  }
}
---
# Product review

For unboxing and reviewing gear (phones, earbuds, cosmetics, home goods). Viewers need 3 things: the price, what is in it, and whether to buy. Opens on the price or a curious take, then pros and cons, and ends with a buy-or-not verdict.

## Cutting
- Drop greetings, retakes (keep the last one), and stretches of silent fumbling with the box longer than 1 second (the code trims silences).
- Keep every sentence with a price, spec, pro, con, or comparison with another device.
- Never drop the final verdict sentence. Never drop negation ("not worth it", "not smooth yet").

## Captions
- 2–3 words at a time, condensed uppercase (Oswald 700) in the lower quarter, popping in gently.
- Numbers and units ("7 triệu" (7 million), "5000 mAh") are coloured purple #A78BFA automatically. Also highlight the product name, "worth it", "bug", "smooth".

## Zoom
- Gentle 1.08× push over 1.4 seconds when the speaker holds the product up or states a big pro/con. 5–10 times per minute, ≥ 4 seconds apart.

## Graphics
- Price: `price_tag` exactly when the price is said, `label` = product name. If the speaker gives an old and a new price, fill `old`.
- Specs (battery, RAM, screen, weight): `spec_table`, rows appearing with the narration, 6 rows at most.
- Comparing with a rival across criteria: `compare`, `winner` exactly as the speaker praises it.
- Pros/cons listed back to back: `checklist` (`ok: true` pro, `ok: false` con).
- At the end of the clip, 1 verdict `sticker` on the speaker's verdict sentence:
  - "ĐÁNG MUA" (WORTH BUYING) when the speaker clearly recommends it,
  - "CÂN NHẮC" (THINK TWICE) when the speaker likes it but there is a big downside or the price is criticised,
  - "BỎ QUA" (SKIP) when the speaker advises against it.
  - If the speaker gives no verdict, do NOT add a sticker, record the reason in notes. Never decide on the speaker's behalf.
- Numbers on graphics must match the narration. If they say "more than 7 million", write 7 million with that wording in the label, never guess 7.2.

## Sound effects
- The code attaches: "swoosh" when a board enters, "stamp" when a price tag or sticker stamps, "tick" for each checklist row.
- You add at most 2 "pop"s when unboxing or revealing the product.

## Music
- "playful" (marimba) at −24 dB, ducked under speech.

## Self-check
- A price_tag exists if the speaker says a price.
- The final sticker matches the speaker's actual verdict.
- Graphics do not cover the product held in hand (place them above the captions, the code avoids the face).

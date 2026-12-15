---json
{
  "id": "chot-don-livestream",
  "name": "Cắt livestream bán hàng",
  "nameEn": "Livestream sales cut",
  "summary": "Clip bán hàng: giá, giảm giá, kêu gọi đặt",
  "summaryEn": "Sales clip: price, discount, call to order",
  "fit": "Clip cắt từ livestream bán hàng",
  "fitEn": "Clips from live-selling streams",
  "aboutEn": "For clips cut from live-selling streams: the item, the price, the deal and the call to order. A 30–45 s short where viewers remember the item name, the price and how to order.",
  "version": 1,
  "order": 11,
  "pause": 0.25,
  "cutFillers": true,
  "target": 40,
  "captions": { "style": "chot-don-livestream", "maxWords": 3, "position": "middle", "font": "Baloo 2", "highlightsPerMinute": 12, "numbers": true },
  "look": { "font": "'Baloo 2'", "weight": 800, "size": 96, "upper": false, "color": "#FFFFFF", "hi": "#FFB020", "karaoke": false, "cy": 0.62, "enter": "pop" },
  "zoom": { "kind": "punch", "scale": 1.18, "dur": 0.8, "minGap": 2.5, "perMinute": [10, 18] },
  "sfx": { "onZoom": "pop", "max": 30, "gainDb": -10 },
  "music": { "gainDb": -20, "duckDb": 9, "fadeOut": 1.0, "default": "upbeat" },
  "graphics": {
    "accent": "#FFB020", "perMinute": [4, 10], "zoom": 1.06, "types": ["price_tag", "sticker", "counter", "checklist"],
    "sfxBig": "whoosh", "sfxSmall": "coin", "sfxStamp": "stamp", "sfxTick": "tick", "sfxGainDb": -10
  }
}
---
# Livestream sales cut

For clips cut from live-selling streams: the item, the price, the deal, the call to order. A 30–45 second short where viewers remember the item name, the price and how to order. The hook is a price or deal line that grabs attention, the body is what makes the item special, the end is the call to order.

## Cutting
- Long livestream: keep only the part about ONE product. Drop reading viewer names, welcoming newcomers, answering unrelated questions, and parts about other products.
- Drop retakes, filler words, "wait a sec", "the connection lags".
- Keep the price line, old/new price, gifts, remaining stock and how to order intact.
- Never drop the deal conditions ("today only", "from 2 boxes") because dropping them turns it into a false ad.

## Captions
- 2–3 words at a time, chubby round font (Baloo 2, 800, 96 px), slightly below mid-frame, popping in.
- Prices and numbers are coloured amber #FFB020 automatically. Also highlight the item name, "gift", "free shipping", "left". About 1 word every 5 seconds.

## Zoom
- 1.18× punch on price words, on "gift", and when the seller holds up the product. 10–18 times per minute, ≥ 2.5 seconds apart.

## Graphics
- Price: `price_tag` on the price words themselves, `label` = item name ≤ 24 characters. If the seller says the original price too, fill `old` (struck-through original price).
- Discount %, remaining stock, number of gift slots: `counter` if the seller says the number outright.
- Listed gifts/deals ("comes with…, free shipping…, warranty…"): `checklist` with `ok: true`.
- At the end of the clip, 1 `sticker` call-to-action on the order line:
  - default "BÌNH LUẬN ĐỂ ĐẶT" (COMMENT TO ORDER, 16 characters),
  - if the seller names another channel, follow them: "INBOX ĐỂ ĐẶT" (INBOX TO ORDER), "BẤM GIỎ HÀNG" (TAP THE CART).
  - If there is no call-to-action line, put it on the last kept sentence.
- Write prices exactly as said: "199 nghìn" (199 thousand) → value 199, suffix "nghìn"; "1 triệu 2" (1.2 million) → 1.2 million. Never compute the discount % yourself.

## Sound effects
- The code attaches "pop" to every zoom, "stamp" when a price tag/sticker stamps, "coin" when a number counts.
- You add "ding" on "gift" or "free shipping" (2 at most).

## Music
- "upbeat" at −20 dB, louder than other styles for a market-day feel, ducked under speech.

## Self-check
- At least 1 price_tag, numbers matching the narration.
- The deal conditions are intact in the kept part.
- The call-to-action sticker is within the last 4 seconds.

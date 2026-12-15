---json
{
  "id": "ban-tin-nhanh",
  "name": "Bản tin nhanh",
  "nameEn": "Quick news",
  "summary": "Tin nóng: thanh tin chạy dưới khung, nhịp nhanh",
  "summaryEn": "Breaking news: ticker bar captions, fast pace",
  "fit": "Tin tức, cập nhật nhanh",
  "fitEn": "News and quick updates",
  "aboutEn": "For news and updates (today's gold price, a new law, an app changing its fees). Fast pace, captions run like a TV news ticker, and viewers get the news in 30–45 s. Opens with the headline and key number, then details, then how it affects the viewer.",
  "version": 1,
  "order": 9,
  "pause": 0.18,
  "cutFillers": true,
  "captions": { "style": "ban-tin-nhanh", "maxWords": 5, "position": "lower", "font": "Barlow Condensed", "highlightsPerMinute": 8, "numbers": true },
  "look": {
    "font": "'Barlow Condensed'", "weight": 700, "size": 64, "upper": true, "color": "#FFFFFF", "hi": "#00E5FF", "karaoke": false, "cy": 0.775, "enter": "ticker",
    "box": { "bg": "#0B1E3F", "full": true, "align": "left", "stroke": 0, "tag": "TIN NÓNG", "tagBg": "#E8202A" }
  },
  "zoom": { "kind": "punch", "scale": 1.08, "dur": 0.5, "minGap": 2.5, "perMinute": [12, 20] },
  "sfx": { "onZoom": null, "max": 14, "gainDb": -13 },
  "music": { "gainDb": -22, "duckDb": 10, "fadeOut": 0.8, "default": "news" },
  "graphics": {
    "accent": "#E8202A", "perMinute": [4, 10], "zoom": 1.06, "types": ["sticker", "counter", "line_chart", "bar_chart", "title_card"],
    "sfxBig": "whoosh", "sfxSmall": "pop", "sfxStamp": "glitch", "sfxTick": "tick", "sfxGainDb": -10
  }
}
---
# Quick news

For news and updates ("today's gold price", "the new law from July 1", "app X just changed its fees"). Fast pace, captions run like a TV news ticker, and viewers get the news in 30–45 seconds. Opens with the main story and the most important number, then details, and ends with "how it affects you".

## Cutting
- Cut hard: drop greetings, channel intros, retakes, and rambling commentary that adds no information.
- Silences are trimmed by the code to a very short length (under 0.2 s kept as is, longer cut).
- Never drop: numbers, effective dates, agency/company names, negation.
- With several stories, keep the speaker's order, at most 3 sentences per story.

## Captions
- 4–5 words at a time, condensed uppercase (Barlow Condensed 700, 64 px), left-aligned on a dark blue bar #0B1E3F spanning the full width, right above the bottom of the safe area.
- The bar slides in from the left, with a red "TIN NÓNG" (BREAKING) box on its left (the engine will do this; until then it shows a light pop-in with black-outlined text).
- Numbers, dates and units are coloured cyan #00E5FF automatically. Also highlight "up", "down", "banned", "starts".

## Zoom
- Short 1.08× punch (0.5 s) on every number and every new story. 12–20 times per minute, ≥ 2.5 seconds apart. Keep it light, it is mostly for rhythm.

## Graphics
- The first words are kept: a `sticker` "TIN NÓNG" (or "MỚI" (NEW), "CẬP NHẬT" (UPDATE) if the news is not urgent), shown for 1.5–2 seconds.
- One main number (price, %, penalty): a `counter` with exactly that text.
- A price changing over marks (yesterday, today): `line_chart`. Comparing 2–4 sides: `bar_chart`.
- Several stories in one clip: each story after the first gets a `title_card`, `kicker` "TIN 2", "TIN 3", and a `title` summarising it in ≤ 28 characters.
- Never show a number the speaker did not say. Write dates exactly as spoken ("1/7"), never add the year yourself.

## Sound effects
- The code attaches "glitch" when the sticker stamps, "whoosh" when a board enters.
- You add "notification" on the first word of each new story (4 at most). No sound on zooms.

## Music
- "news" (news bed, steady beat + pad, 120 BPM) at −22 dB, ducked under speech.

## Self-check
- The TIN NÓNG sticker is within the first 2 seconds.
- Every number in captions and graphics matches the narration.
- Output clip ≤ 60 seconds; if longer, drop secondary stories and keep the main one.

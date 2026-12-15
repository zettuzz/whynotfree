---json
{
  "id": "phu-de-nay-mau",
  "name": "Phụ đề nảy màu, zoom dồn dập",
  "nameEn": "Bold pop captions, rapid zooms",
  "summary": "Chữ hoa to nảy màu từng chữ, zoom dồn dập",
  "summaryEn": "Big uppercase karaoke captions, fast punch zooms",
  "fit": "Kinh doanh, tài chính, giữ chân người xem",
  "fitEn": "Business and finance, high retention",
  "aboutEn": "A retention style for business and finance channels. Fast pace with a zoom every 1–2 seconds; one big word at a time mid-frame, and the spoken word pops and changes colour.",
  "version": 1,
  "order": 2,
  "pause": 0.25,
  "cutFillers": true,
  "captions": { "style": "phu-de-nay-mau", "maxWords": 1, "position": "middle", "font": "Anton", "highlightsPerMinute": 12 },
  "zoom": { "kind": "punch", "scale": 1.22, "dur": 0.9, "minGap": 1.2, "perMinute": [25, 45] },
  "sfx": { "onZoom": "swoosh", "max": 60, "gainDb": -9 },
  "music": { "gainDb": -18, "duckDb": 8, "fadeOut": 1.0 }
}
---
# Bold pop captions, rapid zooms

The "keep viewers watching" style for business and finance channels. Fast pace, a zoom every 1–2 seconds, big one-word captions mid-frame, and the spoken word pops and changes colour.

## Cutting
- Cut hard: drop every retake (keep the last one), unfinished sentences, lines about the recording session, filler words, and long-winded greetings at the start if they carry no meaning.
- Silences are trimmed by the code to a very short length.
- Never drop words that carry meaning (numbers, names, negation).

## Captions
- One word at a time, bold uppercase (Anton), mid-frame slightly low, the spoken word pops up.
- Highlights (turned yellow, bigger): amounts, numbers, strong verbs, curiosity words. About 1 word every 5 seconds.

## Zoom
- Punch zoom on most strong words, 1.2–2 seconds apart, 25–45 times per minute. Pick the heaviest word of the phrase, never a particle.

## Sound effects
- The code attaches a "swoosh" to every zoom. You may add "pop" or "ding" on important numbers (a few at most).

## Self-check
- Every kept sentence must be complete in meaning.
- No zoom lands on a filler word.

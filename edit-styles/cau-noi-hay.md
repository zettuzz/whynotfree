---json
{
  "id": "cau-noi-hay",
  "name": "Trích câu nói hay",
  "nameEn": "Quote of the day",
  "summary": "Câu chốt to giữa khung kiểu trích dẫn, nền mờ tối",
  "summaryEn": "Key line as a big centred quote over a dimmed video",
  "fit": "Truyền cảm hứng, lời khuyên, câu nói hay",
  "fitEn": "Inspiration, life advice, quotable lines",
  "aboutEn": "For inspirational clips, life advice and memorable lines. The whole clip leads to ONE key line, shown large mid-frame as a quote while the video behind dims and blurs. 15–40 s.",
  "version": 1,
  "order": 14,
  "pause": 0.7,
  "pauseKeep": 0.6,
  "cutFillers": true,
  "target": 30,
  "captions": { "style": "cau-noi-hay", "maxWords": 4, "position": "lower", "font": "Lora", "highlightsPerMinute": 3 },
  "look": {
    "font": "'Lora'", "weight": 600, "size": 66, "upper": false, "color": "#F5F1E8", "hi": "#D4AF37", "karaoke": false, "cy": 0.74, "enter": "fade-slow",
    "quote": { "font": "'Playfair Display'", "weight": 700, "italic": true, "size": 88, "cy": 0.48, "color": "#F5F1E8", "marks": "#D4AF37", "dimTo": 0.35, "blurPx": 8, "dimIn": 0.8, "wordStagger": 0.12 }
  },
  "zoom": { "kind": "push", "scale": 1.10, "dur": 6.0, "minGap": 10, "perMinute": [1, 3] },
  "sfx": { "onZoom": null, "max": 2, "gainDb": -15 },
  "music": { "gainDb": -25, "duckDb": 11, "fadeOut": 3.0, "default": "piano" }
}
---
# Quote of the day

For inspirational clips, life advice and memorable lines. The whole clip leads to ONE main line, shown large mid-frame as a quote while the video behind dims and blurs. The hook sets up the question or tells a short story, the end is the main line said in full, 15–40 seconds long.

## Cutting
- Drop greetings, retakes (keep the last one), filler words, and lines about the recording session.
- Keep a slow rhythm: silences under 0.7 seconds are left alone. The pause right before the main line must stay (the code trims long ones down to about 0.6 seconds).
- Keep the main line verbatim, never cut any word in it, not even particles.
- Do not end the clip right after the main line: keep at most 1 short sentence more if it makes the line land harder, otherwise end on the main line.

## Captions
- Lead-in: 3–4 words at a time, serif font (Lora 600, 66 px), cream colour #F5F1E8, low in the frame, fading in slowly.
- Main line: shown as a quote (the engine will do this): italic Playfair Display 88 px mid-frame, brass-gold quote marks #D4AF37, words appearing one by one with the narration, the video behind dimmed to 35% and blurred 8 px over 0.8 seconds. Normal captions are off during that.
- Record the main line in notes as `QUOTE: [i]–[j]`. Before the engine can do it: highlight EVERY word of the main line so the whole line shows in brass gold.
- The lead-in has very few highlighted words (about 1 word every 20 seconds).

## Zoom
- A very slow 1.10× push over 6 seconds, placed on the first word of the main line (1 is mandatory). Add at most 1–2 more on emotional lead-in lines. No punch.

## Graphics
- No tables/charts. The main line is the only graphic.

## Sound effects
- At most 2: "riser" on the word about 1.5 seconds before the main line, "chime" on the first word of the main line. No loud sounds.

## Music
- "piano" (slow piano, 70 BPM, no drums) at −25 dB, with a long 3-second fade at the end.

## Self-check
- notes has exactly 1 `QUOTE:` line covering one complete sentence, 6–25 words.
- No word of the main line was cut.
- There is a zoom on the first word of the main line.

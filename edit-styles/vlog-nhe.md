---json
{
  "id": "vlog-nhe",
  "name": "Vlog nhẹ nhàng",
  "nameEn": "Chill vlog",
  "summary": "Đời thường, chữ nhỏ mờ vào, ít cắt khoảng lặng",
  "summaryEn": "Everyday life, small soft captions, pauses kept",
  "fit": "Vlog đời thường, không khí chill",
  "fitEn": "Everyday vlogs, chill mood",
  "aboutEn": "For everyday vlogs: coffee runs, tidying up, a day at work. Chill and unhurried; viewers stay for the mood. Keeps scenery and ambient sound and cuts only real mistakes. Opens on a nice moment or a natural line, ends softly.",
  "version": 1,
  "order": 12,
  "pause": 1.5,
  "pauseKeep": 0.8,
  "cutFillers": false,
  "captions": { "style": "vlog-nhe", "maxWords": 5, "position": "lower", "font": "Patrick Hand", "highlightsPerMinute": 2 },
  "look": { "font": "'Patrick Hand'", "weight": 400, "size": 60, "upper": false, "color": "#FFFDF7", "hi": "#F5C6A5", "karaoke": false, "cy": 0.77, "enter": "fade-slow", "stroke": 3, "shadow": "0 3px 10px rgba(0,0,0,.45)" },
  "zoom": { "kind": "push", "scale": 1.03, "dur": 6.0, "minGap": 20, "perMinute": [1, 2] },
  "sfx": { "onZoom": null, "max": 2, "gainDb": -16 },
  "music": { "gainDb": -19, "duckDb": 8, "fadeOut": 3.0, "default": "chill" }
}
---
# Chill vlog

For everyday vlogs: coffee runs, tidying up, a day at work. Chill and unhurried; viewers stay for the mood. Keep the scenery and ambient sound, cut only real mistakes. When picking the segment: the hook is a nice moment or a charming natural line, the end is a soft closing line.

## Cutting
- Cut little. Only drop clear retakes (keep the last one) and lines about the recording session ("quay lại nhé" (let's redo)).
- Do NOT drop filler words, laughter or "ừm" (um) while thinking: that is the natural texture of a vlog. This style turns automatic filler cutting off.
- Silences under 1.5 seconds are left alone (rain, coffee brewing). Longer ones are trimmed to about 0.8 seconds by the code.
- Do not drop any sentence just because it carries no information.

## Captions
- 4–5 words at a time, small handwriting font (Patrick Hand, 60 px), cream #FFFDF7, thin outline, close to the bottom of the frame.
- Fades in and out slowly (the engine will do this; until then it slides up).
- Very few highlights (about 1 word every 30 seconds), peach #F5C6A5: food names, place names, feelings ("thích" (like), "mệt" (tired)).
- Do not capitalise whole sentences. Keep the speaker's phrasing ("hong", "nè" — Vietnamese colloquial "no", "hey") if the ASR got it right.

## Zoom
- Almost none. At most 1–2 very slow pushes (1.03×, 6 seconds) per minute, on a beautiful shot or an emotional line. No punch.

## Graphics
- None.

## Sound effects
- At most 2, very soft: "sparkle" on a cute moment, "chime" on the closing line. None is fine too.

## Music
- "chill" (lofi, vinyl crackle) at −19 dB, louder than other styles because it is part of the mood. Duck it slightly while speaking (8 dB).

## Self-check
- The clip still sounds natural, no constant jump cuts.
- No laughter or exclamations lost.
- Zoom count ≤ 2 per minute.

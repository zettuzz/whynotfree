---json
{
  "id": "ke-chuyen",
  "name": "Kể chuyện",
  "nameEn": "Storytime",
  "summary": "Kể chuyện, karaoke từng chữ, giữ nhịp thở",
  "summaryEn": "Story or experience, word-by-word karaoke, room to breathe",
  "fit": "Storytime, kể trải nghiệm thật",
  "fitEn": "Storytime, real experiences",
  "aboutEn": "For storytime and real experiences. Viewers stay to find out how it ends, so it keeps the story flow and the speaker's breathing room. Opens on the problem or a curious outcome, then the events, then the twist or lesson.",
  "version": 1,
  "order": 5,
  "pause": 0.6,
  "pauseKeep": 0.55,
  "cutFillers": true,
  "captions": { "style": "ke-chuyen", "maxWords": 4, "position": "lower", "font": "Nunito", "highlightsPerMinute": 6 },
  "look": { "font": "'Nunito'", "weight": 800, "size": 80, "upper": false, "color": "#FFFFFF", "hi": "#7CF0C8", "karaoke": true, "cy": 0.66, "enter": "pop-soft" },
  "zoom": { "kind": "push", "scale": 1.12, "dur": 4.5, "minGap": 8, "perMinute": [2, 5] },
  "sfx": { "onZoom": null, "max": 4, "gainDb": -13 },
  "music": { "gainDb": -26, "duckDb": 12, "fadeOut": 2.5, "default": "tense" }
}
---
# Storytime

For storytime and real experiences ("when I got scammed out of 20 million…", "my first job interview…"). Viewers stay because they want to know how it ends, so keep the story flow and the speaker's breathing room. Opens on the problem or a curious outcome, then the events, and ends with the twist or the lesson.

## Cutting
- Drop retakes (keep the last one), lines about the recording session, and filler words "ờ, ừm" (uh, um) when they stand alone.
- Do NOT cut deliberate pauses before the twist ("and then… you know what happened?"). Silences under 0.6 seconds are left alone by the code; longer ones are trimmed to about 0.3–0.55 seconds.
- Keep the details that make the story vivid (place names, amounts, times), even if they sound like rambling. Only drop side branches unrelated to the story.
- Do not drop emotional exclamations ("trời ơi" (oh my god), "thôi xong" (I'm done for)) because that is what makes this style.

## Captions
- 3–4 words at a time low in the frame (about 2/3 of the height), round regular case (Nunito 800, 80 px).
- Karaoke: the word being spoken glows mint #7CF0C8, spoken words return to white. The code follows the word marks itself.
- Highlights (stay mint for the whole card): amounts, time marks, words at the twist. About 1 word every 10 seconds.

## Zoom
- Slow push only (push 1.12×, 4.5 seconds). No punch.
- Place the zoom on the FIRST word of the tensest stretch: when the story is about to turn, when the speaker tells the surprise. 2–5 times per minute, ≥ 8 seconds apart.
- Keep the frame still during ordinary narration.

## Graphics
- None. The storyteller's face is the main image.

## Sound effects
- At most 4, only where they matter:
  - "riser" on the word about 1.5 seconds before the twist,
  - "impact" or "heartbeat" right on the twist word,
  - "ding" on the final lesson sentence (optional).
- No sound on zooms.

## Music
- "tense" (drone, heartbeat) kept low at −26 dB, ducked under speech. For a funny story with no tension the user switches to "playful".

## Self-check
- Re-read the kept part: the story has a beginning, events and an ending. No twist sentence lost.
- The pause before the twist is intact.
- Zooms and sound effects concentrate on the climax, not spread evenly.

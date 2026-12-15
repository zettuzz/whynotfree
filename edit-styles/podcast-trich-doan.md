---json
{
  "id": "podcast-trich-doan",
  "name": "Trích đoạn podcast",
  "nameEn": "Podcast clip",
  "summary": "Cắt 1 ý hay từ buổi nói dài, tiêu đề ghim trên",
  "summaryEn": "One strong idea from a long talk, pinned title",
  "fit": "Podcast, phỏng vấn, buổi nói dài",
  "fitEn": "Podcasts, interviews, long talks",
  "aboutEn": "Cuts ONE strong, complete idea from a long talk (podcast, interview, chat livestream) into a 40–60 s short: a clear claim, a reason or example, and a closing line. Opens on the speaker's own hook, not a long question from the host.",
  "version": 1,
  "order": 4,
  "pause": 0.45,
  "pauseKeep": 0.4,
  "cutFillers": true,
  "target": 50,
  "captions": { "style": "podcast-trich-doan", "maxWords": 3, "position": "middle", "font": "Montserrat", "highlightsPerMinute": 5 },
  "look": { "font": "'Montserrat'", "weight": 800, "size": 96, "upper": false, "color": "#FFFFFF", "hi": "#FF8A3D", "karaoke": false, "cy": 0.56, "enter": "fade" },
  "zoom": { "kind": "push", "scale": 1.04, "dur": 4.0, "minGap": 15, "perMinute": [1, 3] },
  "sfx": { "onZoom": null, "max": 2, "gainDb": -14 },
  "music": { "gainDb": -30, "duckDb": 12, "fadeOut": 2.0, "default": null },
  "graphics": {
    "accent": "#FF8A3D", "perMinute": [1, 2], "zoom": null, "types": ["title_card"], "pinFirst": true,
    "sfxBig": "whoosh", "sfxSmall": null, "sfxStamp": null, "sfxTick": null, "sfxGainDb": -16
  }
}
---
# Podcast clip

Cut ONE strong, complete idea from a long talk (podcast, interview, chat livestream) into a 40–60 second short. Pick a segment with a clear claim, a reason or example alongside it, and end on a closing line. The opening must be a curiosity line or a strong claim from the speaker themselves, not a long lead-in question from the host ("so what do you think about…") if it is longer than 3 seconds.

## Cutting
- Keep one thread of meaning. If the speaker veers off mid-way, drop the whole side branch ("aside") and rejoin where the main idea resumes.
- Drop retakes (keep the last one), standalone filler words, and the listener's "yeah, yeah" interjections.
- Keep the conversational rhythm: short silences under 0.45 seconds are left alone, do not cut just to be fast. This is a listening style, not a jump-cut style.
- Do not drop example sentences or numbers that back up the main idea.

## Captions
- 2–3 words at a time, bold regular case (Montserrat 800), size 96 px, mid-frame (a bit below the face).
- Slides up gently, no pop. Highlights in orange #FF8A3D: the most important word of the claim, numbers. About 1 word every 12 seconds, keep it sparse.
- Fix guest names and show names correctly using the proper-names list.

## Zoom
- Almost no zoom. Only 1–3 very slow pushes (1.04×, 4 seconds) per minute, placed on the closing line or where the speaker lowers their voice to say something important.
- At least 15 seconds apart. Never zoom on the host's question.

## Graphics
- Exactly 1 `title_card` on the first kept word: `kicker` is the show name or the speaker's name (≤ 20 characters, from the instructions/proper names), `title` is the segment's main idea as a short sentence ≤ 28 characters (e.g. "Don't buy a house before you turn 30").
- `until` extends to the end of the 2nd–3rd sentence (the card shows for 6–12 seconds). The code currently keeps it for at most 14 seconds; when the engine pins the title (`pinFirst`), the card stays fixed at the top for the whole clip.
- No other graphics. Without a show name, drop `kicker`.

## Sound effects
- The code attaches a small "whoosh" when the title card enters. Nothing else, at most 1 very soft "ding" on the closing line if it really matters.

## Music
- No music by default: the voice is the main thing. If the user picks music, keep it very low (−30 dB) and duck it deeply under speech.

## Self-check
- Listening from start to end feels like one complete segment: there is an opening, a reason, a closing. It does not end mid-sentence.
- The card title matches what the speaker meant, without overstating it.
- Zoom ≤ 3 times in the whole clip.

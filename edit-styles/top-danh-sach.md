---json
{
  "id": "top-danh-sach",
  "name": "Top N",
  "nameEn": "Top N list",
  "summary": "\"3 cách…\", \"5 lỗi…\": thẻ #1 #2 #3, tổng kết cuối",
  "summaryEn": "\"3 ways…\", \"5 mistakes…\": #1 #2 #3 cards, recap at the end",
  "fit": "Liệt kê: 3 cách, 5 lỗi, 4 app…",
  "fitEn": "Lists: 3 ways, 5 mistakes, 4 apps…",
  "aboutEn": "For list clips (\"3 ways…\", \"5 mistakes…\"). Viewers count along, so every new item shows a clear number. Opens with the topic and the count, then each item in order, and ends with a recap or the standout item.",
  "version": 1,
  "order": 6,
  "pause": 0.3,
  "cutFillers": true,
  "captions": { "style": "top-danh-sach", "maxWords": 2, "position": "lower", "font": "Bungee", "highlightsPerMinute": 8 },
  "look": { "font": "'Bungee'", "weight": 400, "size": 78, "upper": true, "color": "#FFFFFF", "hi": "#FF2E93", "karaoke": false, "cy": 0.74, "enter": "slide-left" },
  "zoom": { "kind": "punch", "scale": 1.15, "dur": 0.6, "minGap": 3, "perMinute": [8, 15] },
  "sfx": { "onZoom": "swipe", "max": 24, "gainDb": -11 },
  "music": { "gainDb": -23, "duckDb": 10, "fadeOut": 1.0, "default": "retro-8bit" },
  "graphics": {
    "accent": "#FF2E93", "perMinute": [4, 10], "zoom": 1.08, "types": ["title_card", "checklist", "counter", "sticker"],
    "sfxBig": "whoosh", "sfxSmall": "pop", "sfxStamp": "stamp", "sfxTick": "tick", "sfxGainDb": -11
  }
}
---
# Top N

For list clips "3 ways…", "5 mistakes…", "4 apps…". Viewers count along, so each new item must clearly show its number. Opens with a line stating the topic and the count N, then each item in order, and ends with a recap or the most memorable item.

## Cutting
- Drop greetings, channel intros, retakes (keep the last one), filler words.
- Per item keep: the item name + 1–2 explaining sentences. If the explanation is longer than 3 sentences, drop the secondary ones and keep the sentence with an example or number.
- Never drop the line that states the item number ("thứ hai là" (second is), "cách cuối cùng" (the last way)) because the graphics follow it.

## Captions
- 1–2 words at a time, blocky uppercase (Bungee), low in the frame, sliding in from the right.
- Highlights in lotus pink #FF2E93: item names, numbers. About 1 word every 7 seconds.

## Zoom
- Short 1.15× punch (0.6 s) on the first word of each item and on strong words in the explanation. 8–15 times per minute, ≥ 3 seconds apart.
- A zoom near a graphic card yields to the graphic automatically.

## Graphics
- Each item gets 1 `title_card`, `at` = the words where the speaker starts the item ("thứ nhất" (first), "số một" (number one), "cách 1" (way 1)), `until` = end of the sentence naming the item.
  - `kicker`: "#1", "#2", "#3"… in the speaker's order.
  - `title`: item name ≤ 28 characters, using the speaker's exact words ("Không mua trả góp" (No installments)).
- If an item has one memorable number: a small `counter` on those number words, not overlapping the title_card.
- At the end of the clip, 1 recap `checklist`, each entry the name of an item (≤ 30 characters), `ok: true`.
  - If the speaker repeats the items: each entry's `word` is the words where they repeat it.
  - If the speaker does not repeat them: put the checklist on the last sentence and spread the entries' `word`s evenly over that sentence's words, ≥ 0.4 seconds apart.
- For a "mistakes / don'ts" clip the checklist uses `ok: false` (X mark).
- Card numbers must match the narration. If the speaker counts down (#5 → #1), the cards count down too.

## Sound effects
- The code attaches "swipe" to every zoom, "whoosh" when a title_card enters, "tick" for each checklist entry.
- You add "success" on the last word of the clip if it is positive advice.

## Music
- "retro-8bit" (level-complete game vibe) at −23 dB.

## Self-check
- N title_cards for N items, none missing, no repeated numbers.
- The final checklist has exactly N entries in the same order as the cards.
- No 2 large graphics overlap.

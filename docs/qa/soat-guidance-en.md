# Review + fix the Vietnamese → English guidance translation

For each template: compare `templates/guidance/<id>.md` (source) with `templates/guidance-en/<id>.md` (translation). Original translation rules: the `SYSTEM` constant in `scripts/guidance-en.mjs`.
Only edit files in `templates/guidance-en/`. Do not read `.env`. Do not commit.

## Must catch and FIX (mistakes that make the video wrong)
1. **Colour**: colour names written as words must match the source AND the hex code next to them (e.g. "xanh" in Vietnamese can be green or blue — look at the hex code and pick green/blue). Never lose a colour (e.g. "gạch đỏ" → "red strike-through").
2. **Numbers**: every number in the source (px, seconds, %, counts, time, values in examples) must still be there and correct. Times stay in 24h form like the source (21:00, do not change to 9 PM). Examples with the number 0 (e.g. "0 ĐỒNG") must keep the 0 ("$0"). Allowed: 0,5 → 0.5; VND prices in examples → $.
3. **Meaning**: missing sentences/ideas, wrongly translated terms (e.g. "tua ▸▸" = fast-forward, not rewind; "bụp" = soft thump), wrong direction/position/order, wrong §6 time marks.
4. **Character limits**: every example value in §3 (and on-screen text examples elsewhere) must be ≤ that field's limit. Count for real. Over the limit: rewrite it shorter, naturally.
5. Awkward, hard-to-read sentences → rewrite them clearly.

## Ignore
- "1 lần" → "once", "2 bên" → "both sides" when the meaning does not change.
- Small style differences.

## Must not change
§3 field names, the 12 `## N.` headings, frontmatter keys, hex codes, code in backticks.

## Done
Run `node scripts/guidance-en.mjs check --ids <your ids>` and everything must PASS.
Report briefly: one line per id (OK / fixed N spots: short list of error types), total serious errors fixed.

## Errors Codex already found (fix them if the id is in your batch)
See `C:\Users\namnt\AppData\Local\Temp\claude\3c7f5b1c345152ec\28577171-1770-4908-a03e-0a9540c0d1dd\scratchpad\codex-guidance-en-qa.txt` for ids 135 003 107 119 021 089 032 040 017 090.

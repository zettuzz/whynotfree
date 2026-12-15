# UI redesign — WhynotFree front end

Scope: `server/public/index.html`, `style.css`, `script.html`, `script.css`.
No server API, request/response shape or app logic changed. `app.js` and `script.js`
were not modified, and every element ID they query is still present.

The design language is adapted from the reference "Analytics Bento" component
(shadcn-style neutral surfaces, hairline borders, mono numerals, segmented controls,
restrained accents) and re-implemented in plain CSS/HTML. No React, Tailwind or
TypeScript was added.

## Design tokens (`style.css`, on `html:root`)

| Token | Value | Role |
| --- | --- | --- |
| `--bg` | `#0D0D0F` | page |
| `--bg-2` | `#111113` | raised page / bars |
| `--panel` | `#151518` | card |
| `--panel-2` | `#1C1C20` | muted / inner well |
| `--panel-3` | `#242429` | popover / elevated control |
| `--line` / `--line-2` | `#26262B` / `#34343B` | hairline / stronger hairline |
| `--ink` / `--ink-2` / `--ink-3` / `--ink-4` | `#F2F1ED` / `#B4B2AC` / `#8C8A82` / `#57554F` | foreground → decorative |
| `--accent` | `#FF6B2C` | single brand accent (kept) |
| `--ok` / `--warn` / `--bad` | `#5DD39E` / `#F2C94C` / `#FF6464` | status only (kept) |

Radius scale: `8` small chips · `10` segmented tracks · `14` tiles/controls ·
`18` inner wells · `28` major cards · `999` pills. Dialogs use `24`.

Type: Be Vietnam Pro for UI, Barlow Condensed for display headings and the brand,
JetBrains Mono with `tabular-nums` for every number, ID and metadata line. Micro
labels are 10.5px uppercase with wide tracking; captions are 11.5–13px muted;
headings use tight tracking (−0.01 to −0.04em).

Motion: one easing (`cubic-bezier(.2,.9,.25,1)`) and 180/350/700ms durations.
Cards rise in on load, segmented thumbs slide, hover raises brightness/border
instead of adding heavy shadows. `prefers-reduced-motion: reduce` disables all
transitions and animations.

## What changed

### Shared shell
- Header rebuilt as an airy app bar: brand, one-line tagline, quiet "My packs"
  button and a branded **01 Script Studio** entry CTA (the first step of the flow).
- Tabs restyled as a compact segmented track (small sans labels, elevated selected
  thumb) instead of large inverted pills.
- New layered background: near-black page with a faint warm glow and 22px dot grid.
- Global tokens were re-pointed so the existing sub-panels (packs, doctor, audio,
  edit/studio, long-video) inherit the same neutral palette without being edited.

### Video builder (`/`)
- Flow is explicit: **01 Script Studio → 02 Pick a template → 03 Content & build**
  (step badges renumbered, section subtitles added, Script Studio hint kept in the
  compose card).
- Template grid: 14px cards with inset 10px thumbnails, chip-style ready badges,
  glass play button, mono metadata, accent selection ring with a soft glow.
- Filters grouped into search/import, category pills and toggles; the selected
  chip gets an accent dot.
- Compose panel is now a 28px card with grouped sections (Script / Format /
  Engine), micro group headings, inner-well inputs, segmented duration, aspect and
  guidance controls with sliding thumbs, and a dedicated build footer.
- Jobs: 18px cards with mono status pills (emerald done, red error, amber running),
  media wells, compact link pills and a styled log disclosure. On desktop the
  recent-jobs column stays above the template picker so new renders remain in view.
- Mobile: the 163-template grid is bounded to `min(60vh, 540px)` with its own scroll
  (the picker was ~30,000px tall before the compose form); the build button stays
  fixed at the bottom as before. Zero horizontal overflow at 375/390px.
- Viewer dialog, update banner, multi-pick strip and empty/loading/error states
  restyled to the same system.

### Script Studio (`/script`)
- Same app bar with a back action; two 28px cards on a 430px + fluid grid.
- Brief is grouped into The idea / Format / Voice & context / Details, with the
  required field first and optional fields marked.
- Chips are quiet pills; the length control is a four-option segmented control with
  a sliding thumb. Inputs are dark inner wells with accent focus rings.
- Primary **Write script** action uses the brand gradient; `⌘/Ctrl + Enter` hint.
- Result: mono meta tags, beat-coloured scene chips, per-scene editable wells,
  a warnings block and a toolbar for send/copy/JSON/another take.
- Empty state is an illustrated placeholder explaining the two-step flow.

## UX rationale
1. **Script first.** The header CTA carries step 01, the picker is 02 and the
   compose/build card is 03, matching the existing "Script Studio is the first
   step" hint. Users who prefer pasting text can still skip step 01.
2. **One accent, many neutrals.** Orange is reserved for the primary action,
   active selection and step markers; emerald only signals success/ready. This
   keeps a 163-card library from becoming a rainbow.
3. **Numbers in mono.** Durations, IDs, counts, dimensions and costs use tabular
   mono so values don't jitter when they update.
4. **Reachable compose on mobile.** Bounding the template grid removes a ~30k px
   scroll before the form while keeping every card available.
5. **States stay readable.** Empty, loading, warning, error and disabled states
   keep AA-contrast text and explicit copy instead of relying on colour alone.

## Verification
- `node --check` on `app.js`, `script.js`, `audio-panel.js`, `log-panel.js` — OK
  (no JS file was changed).
- Suites from the repo root, all green: `llm-check` 91 PASS, `doctor-check`
  38 PASS, `logs-check` 52 PASS, `story-check` (PORT 4455) 81 PASS = **262 tests,
  0 failures**.
- Browser smoke (Chrome headless, puppeteer-core) at 1440×1000 and 390×844 for
  `/` and `/script`: **zero console/page errors**, zero horizontal overflow,
  163 templates rendered, all sampled thumbnail images loaded.
- Contrast of every sampled text style was ≥ 5.27:1 on its background (AA for
  normal text, AAA for most).
- Interaction checks: tab switching, category/search filters, template pick,
  duration/aspect/guidance segmented thumbs, multi-pick strip, Script Studio
  chip selection, draft load → scene edit → copy → send-to-builder (content,
  duration and story banner applied on `/`), reset, packs/doctor dialogs, and
  edit/long tab rendering. No errors.

## Risks / follow-ups
- The sliding segmented thumb uses `:has()`; on very old browsers the thumb stays
  at the first option while the selected label still updates (no functional loss).
- Sub-panels with their own CSS (studio editor, packs, doctor, audio, long video)
  inherit the new tokens but were not structurally redesigned in this pass.
- Many HTML defaults still carry Vietnamese source strings that `i18n.js` replaces
  with English at runtime; removing them would mean touching `i18n.js` (out of
  scope for this change).

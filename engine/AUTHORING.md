# AUTHORING — rules for writing one video scene

Read all of it before writing. A scene = one folder with a self-contained `index.html`. The engine (HyperFrames + Chromium) opens the page, seeks to each time t, captures the frame, and muxes an H.264 MP4 1080×1920 30fps.

## 1. Folder structure
```
<job>/scene/
  index.html        ← what you write (one file, inline CSS + JS)
  lib/              ← copied in by the engine on every preview/render, DO NOT edit, DO NOT create yourself
    runtime/scene.js     (VideoScene: define, rng, ease, prog, lerp, clamp, fmtNum)
    vendor/gsap.min.js   (must be loaded: HyperFrames' seek bridge)
    vendor/three.module.js (+ three.core.js) — Three.js, loaded as an ES module
    fonts/fonts.css      (5 font families with full Vietnamese support)
```
You may add your own files next to index.html (hand-drawn SVG images, JSON data). NO network calls: `http(s)://`, CDNs, Google Fonts, external `fetch` are forbidden. The engine will refuse to render.

## 2. Mandatory frame
```html
<!doctype html>
<html lang="vi">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=1080, height=1920" />
<link rel="stylesheet" href="./lib/fonts/fonts.css" />
<script src="./lib/vendor/gsap.min.js"></script>
<script src="./lib/runtime/scene.js"></script>
<style>
  html, body { margin:0; width:1080px; height:1920px; overflow:hidden; background:#000; }
  #root { position:relative; width:1080px; height:1920px; overflow:hidden; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="8" data-fps="30" data-width="1080" data-height="1920">
  <!-- the scene's DOM / SVG / <canvas> -->
</div>
<script>
  VideoScene.define({
    duration: 8, fps: 30, width: 1080, height: 1920,   // MUST match #root's data-*
    setup() { /* optional: build DOM/shapes once, SYNCHRONOUSLY (no await) */ },
    render(t) { /* draw the WHOLE frame at second t */ },
  });
</script>
</body>
</html>
```
- Duration/fps/size are declared in 2 places: `data-*` on `#root` (read statically by the engine) and `VideoScene.define` (at run time). Both must be the same.
- Using Three.js: `<script type="module"> import * as THREE from './lib/vendor/three.module.js'; ... VideoScene.define({...}) </script>`. Calling `define` inside a module is fine.

## 3. Time rules (the most important)
- **Every frame is a pure function of t.** `render(t)` must reset everything it touches (style, text, transform, canvas) based only on t. The engine seeks by jumping, backwards, and in many tabs in parallel.
- Forbidden: `Math.random()` (use `const r = VideoScene.rng(42)`, build random arrays ONCE outside render), `Date.now()`, `performance.now()`, `setTimeout/setInterval` for animation, a self-running `requestAnimationFrame` loop, CSS `animation`/`transition` (cannot be seeked), autoplaying `<video>`.
- Accumulating effects (flying particles, motion trails): recompute from t (position = p0 + v·t), never accumulate across frames.
- `VideoScene.rng(seed)` takes one integer and returns **a function** `r()`; each `r()` call returns a float in [0, 1), and the same seed always gives the same number sequence. Call it in setup (or outside render) to build fixed data:
  ```js
  const r = VideoScene.rng(1234);
  const stars = Array.from({ length: 200 }, () => ({ x: r() * 1080, y: r() * 1920, s: 1 + r() * 3, ph: r() * Math.PI * 2 }));
  // inside render(t): the flicker is a function of t, do not call r() any more
  // const a = 0.5 + 0.5 * Math.sin(t * 3 + star.ph);
  ```
  Never call `r()` inside render(t): the numbers would depend on the seek order.
- Helpers: `VideoScene.prog(t, start, dur)` → 0..1; `VideoScene.ease.outCubic/inOutCubic/outBack/outExpo/linear`; `VideoScene.lerp(a,b,k)`; `VideoScene.fmtNum(n, '.')` → `1.234.567`.
- GSAP: you may use your own timeline but it must be `paused: true` and `render(t)` must call `myTl.seek(t)`. Simplest: compute everything yourself inside render.
- Canvas: `clearRect` at the start of every render. WebGL/Three: `new THREE.WebGLRenderer({ canvas, antialias:true, preserveDrawingBuffer:true })`, call `renderer.render(scene, camera)` inside render(t).
- Shaders: pass `uTime = t` through a uniform, never use a clock.

## 4. Fonts (full Vietnamese support, OFL)
ONLY use the 25 font families below (all have a real `vietnamese` subset, inside `./lib/fonts/fonts.css`). The engine **refuses to render** a scene that declares a font outside the list (error `Font not in the list: "<name>"`), and during preview/render it prints `FONT_FALLBACK` / `FONT_OUTSIDE` / `FONT_WEIGHT` / `FONT_DIGITS` / `FONT_SMALL` / `FONT_DONG` warnings if the text is showing in a system font, is missing glyphs, has the wrong weight, or numbers are set in a script/handwriting font. Always put a generic fallback (`sans-serif`, `serif`, `monospace`) at the end, but the fallback must not be the main font.

| Type | font-family | available weights | used for |
|---|---|---|---|
| bold condensed sans | `'Barlow Condensed'` | 500 600 700 800 | uppercase headlines, narrow figures |
| condensed sans | `'Oswald'` | 400 500 600 700 | Oswald / Bebas style |
| condensed poster | `'Anton'` | 400 (already very bold, do not set 700/800) | posters, big titles |
| sans | `'Be Vietnam Pro'` | 400 500 600 700 800 | body text, captions |
| geometric sans | `'Montserrat'` | 400–900 | bold geometric titles, solid black lettering |
| UI sans | `'Manrope'` | 400–800 | app UI, Inter/DM Sans/Outfit |
| grotesk | `'Space Grotesk'` | 400 500 700 | tech, engineering |
| rounded | `'Nunito'` | 400 600 700 800 900 | friendly, education |
| chunky rounded | `'Baloo 2'` | 500 600 700 800 | cartoons, kids, stickers |
| high-contrast serif | `'Playfair Display'` | 400 600 700 900, italic 400 700 | elegant, serif titles |
| reading serif | `'Lora'` | 400 600 700, italic 400 700 | quotes, paragraphs |
| classic serif | `'Cormorant Garamond'` | 400 500 600 700, italic 400 600 | ONLY unaccented text/decorative numbers — it places Vietnamese diacritics wrongly (see §10.5); for Vietnamese text use `'Playfair Display'` |
| slab | `'Alfa Slab One'` | 400 | slab posters, western |
| blocky display | `'Bungee'` | 400 | signage, retro, neon |
| comic | `'Bangers'` | 400 | comics, memes, "BÙM!" |
| legible handwriting | `'Patrick Hand'` | 400 | notes, chalkboards |
| rounded handwriting | `'Mali'` | 400 500 600 700 | notebooks, journals |
| script | `'Dancing Script'` | 400 700 | signatures (NOT for numbers) |
| bold script | `'Lobster'` | 400 | logos, retro titles (NOT for numbers) |
| rounded script | `'Pacifico'` | 400 | fun, summer (NOT for numbers) |
| mono | `'JetBrains Mono'` | 400 500 700 | counters, terminals (no ▲▼★: draw them with SVG/CSS) |
| technical mono | `'IBM Plex Mono'` | 400 500 600 | data sheets, machinery |
| retro mono | `'Space Mono'` | 400 700 | typewriters, retro |
| pixel | `'VT323'` | 400 | pixel, CRT, old games |
| gothic | `'Grenze Gotisch'` | 400 500 600 700 800 | blackletter, medieval manuscripts, metal |

Excluded because they have **no Vietnamese subset** (do not use, the engine reports an error): Bebas Neue, Fredoka, Poppins, DM Serif Display, DM Sans, Outfit, Rubik, Abril Fatface, Cinzel, Bodoni Moda, Archivo Black, Caveat, Kalam, Permanent Marker, Press Start 2P, Silkscreen, Pixelify Sans, Special Elite, Chewy, Monoton, Righteous, Titan One, Luckiest Guy, Bowlby One, Share Tech Mono, Varela Round. Inter, Roboto Mono, Itim, Noto Serif do support Vietnamese but were not included (we already have fonts of the same kind).

### Guidance says X → use Y
Scans every `templates/guidance/*.md` (command `node scripts/scan-guidance-fonts.mjs`). The number in brackets = how many templates mention it.
| Guidance says | Use |
|---|---|
| Nunito (21), Varela Round | `'Nunito'` same weight |
| Baloo 2 (15), Fredoka (13), Chewy, Titan One, Luckiest Guy, Bowlby One | `'Baloo 2'` (Fredoka 500–600 → 600; Chewy/Titan/Luckiest/Bowlby → 800) |
| Playfair Display (16), DM Serif Display (11), Abril Fatface, Bodoni Moda | `'Playfair Display'` (DM Serif → 700; Abril/Bodoni → 900) |
| Montserrat (11), Archivo Black, Josefin Sans, Futura | `'Montserrat'` (Archivo Black → 900; Josefin/Futura → 500–600) |
| Poppins (8) | `'Montserrat'` same weight (closest in geometric shape) |
| Inter (9), Manrope (5), DM Sans (4), Outfit (4) | `'Manrope'` same weight (long body text → `'Be Vietnam Pro'`) |
| Be Vietnam Pro | `'Be Vietnam Pro'` |
| Space Grotesk | `'Space Grotesk'` |
| JetBrains Mono (8) | `'JetBrains Mono'` |
| IBM Plex Mono (6), Courier/Courier New (3), Share Tech Mono | `'IBM Plex Mono'` (typewriter Courier → `'Space Mono'`) |
| Space Mono (3), Special Elite | `'Space Mono'` |
| Oswald (8), Bebas Neue (5) | `'Oswald'` (Bebas → 600–700, uppercase, letter-spacing 0.02em) |
| Anton (5) | `'Anton'` 400 |
| Barlow Condensed, Roboto/Saira Condensed, League Gothic, Teko | `'Barlow Condensed'` |
| Cormorant Garamond (7), Cormorant (3), EB Garamond (2), Cinzel (3), Fraunces, Recoleta, Cooper | `'Playfair Display'` (Cormorant/Garamond 300–500 → 400; 600+ → 700; italic → italic 400/700; Cinzel → 700 uppercase, letter-spacing 0.08em; Fraunces/Recoleta/Cooper → 700–900). Do not use Cormorant for Vietnamese text (§10.5) |
| Jost | `'Montserrat'` 500 |
| Shrikhand, Bungee Shade | `'Bungee'` or `'Lobster'` (decorative titles, not for numbers) |
| Rye, Ultra, Courier Prime | Rye/Ultra → `'Alfa Slab One'`; Courier Prime → `'Space Mono'` |
| Noto Serif JP, Shippori, Han/Japanese/Korean text | NO CJK font: write Vietnamese text (for vertical: `writing-mode: vertical-rl; text-orientation: upright`), draw East Asian seals/characters with SVG |
| DSEG7 / 7-segment LED | draw the 7 segments yourself with SVG/canvas |
| Lora (5), Noto Serif, Merriweather, Georgia | `'Lora'` |
| Alfa Slab One (3), Rockwell | `'Alfa Slab One'` |
| Bungee (4), Monoton, Righteous | `'Bungee'` |
| Bangers | `'Bangers'` |
| Patrick Hand (3), Caveat (3), Kalam (2), Permanent Marker | `'Patrick Hand'` (Permanent Marker → `'Patrick Hand'` + `font-weight:400`, large size) |
| Mali / Itim / rounded handwriting | `'Mali'` |
| Dancing Script | `'Dancing Script'` |
| Pacifico | `'Pacifico'` |
| Lobster | `'Lobster'` |
| VT323 (3), Press Start 2P (3), Silkscreen (3), Pixelify Sans | `'VT323'` (Press Start/Silkscreen: font size ×1.6 because VT323 is smaller) |
| Rubik (4) | `'Nunito'` 700–800 |
| Helvetica, Arial, Roboto, Open Sans, Lato | `'Be Vietnam Pro'` |
| Impact | `'Anton'` |
| gothic, Blackletter, Fraktur, UnifrakturMaguntia/Cook, Pirata One, MedievalSharp, New Rocker, Old English | `'Grenze Gotisch'` (titles 700–800; long gothic body text 500, with a big first letter). The other gothic fonts have no Vietnamese. |

### Waiting for fonts before drawing to canvas / WebGL
CSS fonts only load when a DOM element uses them. `VideoScene.define` waits for the DOM elements' fonts by itself, but text drawn with `ctx.fillText` or a Three.js texture must be waited for by hand:
```js
// define is called SYNCHRONOUSLY at the top of the script (no await before it); wait for fonts INSIDE async setup
VideoScene.define({
  duration: 8, fps: 30, width: 1080, height: 1920,
  async setup() {
    await VideoScene.fontsReady(["800 120px 'Barlow Condensed'", "700 64px 'Baloo 2'"]);
    // now ctx.font = "800 120px 'Barlow Condensed'"; ctx.fillText('ĐƯỢC', …) uses the right font, full diacritics
  },
  render(t) { /* ... */ },
});
```
Do not write `await VideoScene.fontsReady(...)` and only then call `define`: the engine checks the scene as soon as the page loads (StaticGuard), and a late `define` makes the scene invalid. If `setup` returns a Promise the runtime waits for it before drawing frames.
`VideoScene.fontsReady()` with no arguments = wait for every font used by the text elements in the DOM. Three.js text textures: draw the canvas after waiting, then `new THREE.CanvasTexture(canvas)`; when the text changes with t, redraw and set `texture.needsUpdate = true`.

## 5. Vietnamese text
- Write full diacritics, correct spelling. Check text with marks above/below (Ữ, Ặ, Ỷ, Ệ, Ọ) for clipping or line overlap: multi-line uppercase headings use `line-height ≥ 1.08` (the underdot of Ệ/Ọ on one line lands right on the next line's letters if lines are too tight), leave 0.15em above the first line. `overflow:hidden` on a text block can clip marks.
- Vietnamese is ~20–30% longer than English: the character limits in the guidance apply to the Vietnamese version; if the text does not fit, shorten the sentence, never squeeze the font below 32px.
- Money: `3.000.000đ`, `3 triệu` or `VNĐ` — do NOT use the `₫` symbol (many fonts draw it wrong, the engine warns `FONT_DONG`); large round numbers are fine (`2,07 tỷ`). The thousands separator is a dot, the decimal separator a comma. Put counter numbers in a mono font so the width doesn't jitter.
- Figures must be COMPUTED for real from the formula, with assumptions written down; the parts must add up to the total.
- **Minimum font size 28px** on a 1080 frame (main text ≥ 40px), including after scaling down; the engine warns `FONT_SMALL`.
- **Numbers never in a script/handwriting font** (Dancing Script, Lobster, Pacifico, Patrick Hand, Mali): dates, prices, scores, clocks → use sans/condensed/mono. Script only for signatures, names, short decorative phrases.
- **Outlined text**: `-webkit-text-stroke` draws the outline INTO the glyph (thin strokes disappear, Vietnamese marks get filled). Always add `paint-order: stroke fill` and set the thickness to twice the visible outline:
  ```css
  .vien { color:#fff; -webkit-text-stroke: 12px #000; paint-order: stroke fill; }  /* shows a ~6px outline outside */
  ```
  Or use a multi-layer `text-shadow` (round outline, safe for marks): `text-shadow: 0 0 0 #000, 3px 0 #000, -3px 0 #000, 0 3px #000, 0 -3px #000, 2px 2px #000, -2px 2px #000, 2px -2px #000, -2px -2px #000;`. Canvas: `ctx.lineJoin='round'; ctx.strokeText(...)` FIRST then `ctx.fillText(...)`.
- Non-letter symbols (▲ ▼ ★ ✓ → ♥) are missing from many fonts: draw them with SVG/CSS, do not type the character (the engine reports `FONT_FALLBACK … missing glyph`).

## 6. 9:16 frame and safe area
- Frame 1080×1920. Left/right margin ≥ 54px (5%).
- Above 0–8% (0–150px) and below 82–100% (from ~1580px) is the app area (TikTok/Reels/Shorts) that can be covered by the channel name, caption, buttons. Main text (title, key number, CTA) stays within 8%–82%. If the template's guidance puts something at the edge (ticker, channel label), follow the guidance, but never let mandatory information live only there.
- The right column 85–100% of the width in the lower half is covered by like/share buttons: avoid putting important numbers there.

## 7. Workflow
1. Read the template's guidance: §3 Content fields → pull fields from the user content, write `brief.json`.
2. Write `scene/index.html` per §4–§8 of the guidance.
3. `node ../../engine/preview.mjs scene -o preview.jpg` (from the job folder) → 4×4 grid of 16 evenly spaced frames (8s → 0.0 / 0.5 / … / 7.5s), same shape as the template's `ref-sheet.jpg`.
   To check text at one full-size frame: `node ../../engine/preview.mjs scene --frame 3.5 -o khung.jpg` (1080×1920). A `FONT_…` line in the output is a font error you must fix.
4. Open `preview.jpg` + `ref-sheet.jpg`, answer each §12 "Self-check" question of the guidance yes/no. Fix every wrong answer.
5. Render: `node ../../engine/render.mjs scene -o out.mp4` (the system runs it after you finish).

## 8. Common mistakes
- Empty frame at 0.0s: the first element must show at t=0 (hook), don't let everything fade in from 0.
- Forgetting to reset the style in the else branch → seeking backwards leaves the element in the old state.
- Animating with CSS transition/animation → renders frozen or jittery.
- Font not loaded: always use the exact family names from the §4 table. Don't measure text (offsetWidth) in setup and keep it: the font may load later; measure again in render.
- `render` called before setup finishes → `null.setAttribute` error: build every element in setup (synchronously) or have it in the HTML.
- Blurry canvas: set the `width/height` attributes to the real px size (1080×1920 or the area size), not just CSS.
- SVG `stroke-dashoffset` needs the path length: take `path.getTotalLength()` in setup, never guess.
- Large `text-shadow`/`filter: blur` on many elements makes rendering slow: keep ≤ 20 glowing elements.
- `NaN`/`undefined` shown when t is outside the range: always clamp progress with `prog()`.

## 9. Audio (`scene/audio.json`)
If the video has no such file it comes out **silent**. Write `audio.json` next to `index.html`; the engine synthesizes the music + sound effects itself (pure-JS DSP, no files downloaded), speaks the narration with VieNeu (Vietnamese) or Kokoro (English), falls back to edge-tts, mixes, normalizes to −14 LUFS, and muxes AAC 192k into the MP4 at render time. Once rendered, `node cli.mjs audio <jobId>` is enough (no re-render of the video).
```json
{
  "music": { "style": "upbeat", "gain": -8 },
  "sfx": [
    { "t": 0.4, "name": "pop", "gain": -9 },
    { "t": 5.2, "name": "ding", "gain": -6 }
  ],
  "voice": null
}
```
- `t` = seconds, **exactly on the real motion marks in `render(t)`** (from the scene's constants / `prog(t, start, …)`: element enters, number lands, scene switch). Never scatter sfx by feel.
- **6–15 sfx for 8 seconds.** One sound per main mark; never put two prominent sounds less than 0.15s apart. Repeated sounds (tick, pop) get lower gain than the landing sound.
- `gain` (dB, optional): sfx default −6 (background sounds −12…−14, landing sounds −4…−6); music 0 = as loud as the voice, default −6 without narration, −12 with narration (music also ducks under the voice).
- A `riser` lasts 1.5s and rises to the end: set `t` = landing mark − 1.5. `boom`/`impact`/`braam` have long tails: max 2–3 per video.
- `seed` (optional) on `music` changes the melody; on each sfx it changes the noise variant.

**Sound effects** (`name`): `whoosh` (air sweep, left→right) · `swoosh` (fast bright swipe) · `swipe` (screen swipe) · `pop` (chat bubble pop) · `bubble` (rising bloop) · `water-drop` · `click` (button press) · `tick` (clock/counter) · `typing` (7 keystrokes, 0.75s) · `ding` (bright bell) · `chime` (3-note bell) · `coin` · `notification` · `success` (rising chord) · `error` · `riser` (1.5s tension rise) · `impact` (cinematic low hit) · `boom` (longer, deeper) · `thud` (heavy object drop) · `punch` · `stamp` (rubber stamp) · `glitch` · `sparkle` · `paper` · `page-flip` · `heartbeat` · `camera-shutter` · `zap` · `braam` (trailer horn) · `hiss` (air release) · `beep`. To listen: `engine/audio/samples/sfx-all.wav` (the time of each sound is in `sfx-all.txt`).

**Background music** (`music.style`), pick per §9 "Audio" of the guidance:
| style | fits |
|---|---|
| `chill` | warm lofi/piano, slow: everyday stories, messages, gentle emotion |
| `upbeat` | bright 4-on-the-floor pop: figures, tips, products, steady synth |
| `tense` | tense drone + heartbeat: mystery, warning, countdown, true crime |
| `playful` | bouncy marimba: cartoons, kids, comedy, stickers |
| `epic` | strings + war drums: trailers, launches, victory |
| `retro-8bit` | 8-bit game: pixel, CRT, old games |
If the guidance says "no music", drop `music` (set it to `null`).

**Narration** (`voice`): write ONLY when the guidance frontmatter has `narration: true` (or the user asked); otherwise `"voice": null`.
```json
"voice": { "speaker": "Hải Đăng", "lines": [ { "t": 0.4, "text": "Giữa tháng, tiền bay mất." }, { "t": 6.0, "text": "Lumfin. Tải ngay." } ] }
```
(Sample lines above are Vietnamese data; speaker names below are Vietnamese voice names.)
- Each line is one short sentence, reading starts exactly at `t`. Estimate ~4.5 syllables/second: the sentence must finish before the next line's `t` and before the end of the video (the engine warns if it overruns).
- Write text normally (`Lumfin`, `5 triệu`); the engine converts proper names to their pronunciation ("Lum phin"). To read something differently, add `"say": "..."`.
- `speaker` Vietnamese (VieNeu): male `Hải Đăng` (default), `Thiện Minh` (storytelling, deep), `Xuân Vĩnh`, `Quốc Tuấn`; female `Trúc Ly`, `Ngọc Huyền`, `Đoan Trang`, `Mai Anh` (news). `"engine": "edge"` uses edge-tts (needs network).
- **English content** (no Vietnamese diacritics): write the narration in English (~2.7 words/second), English `speaker` (Kokoro): female `af_heart` (US, default), `af_bella` (US), `bf_emma` (UK); male `am_michael` (US, deep), `am_fenrir` (US, energetic), `bm_george` (UK, storytelling). Leave `speaker` out and the engine picks by the narration's language. Numbers, `%`, `$`, years written normally (`$4.99`, `12%`, `2024`), the engine reads them the English way. Install: `pip install kokoro soundfile`; if missing or failing it falls back to English edge-tts.

## 10. Lessons from 104 test scenes
Drawn from building the whole template library once (one 8-second scene per template, rendered on a machine without a discrete GPU). If a template's guidance still says otherwise, follow this section.

### 10.1 Three.js colours look dark / washed out
- Textures drawn from a canvas (text, patterns): `tex.colorSpace = THREE.SRGBColorSpace` right after `new THREE.CanvasTexture(canvas)`. Without this line colours look pale and washed out.
- Hand-written `ShaderMaterial`: add `#include <colorspace_fragment>` at the end of the fragment shader (after the `gl_FragColor` assignment), otherwise the whole scene looks much darker than standard materials. If you use tone mapping, add `#include <tonemapping_fragment>` before it.
- `RawShaderMaterial` has none of these chunks: convert yourself with `pow(c, vec3(1.0/2.2))` or use `ShaderMaterial`.

### 10.2 Cheap bloom (instead of UnrealBloomPass)
`engine/vendor` has only core Three.js (`three.module.js` + `three.core.js`), NOT `examples/jsm` (no UnrealBloomPass, BokehPass, EffectComposer, Reflector, RoomEnvironment, RoundedBoxGeometry, TextGeometry, Line2, mergeGeometries, ContactShadows). Do not import them. Bloom like this:
- **Three.js**: create a `WebGLRenderTarget` at ¼ of the frame size (270×480). Each frame: hide the non-glowing objects (or swap them to a black material), render the scene into that target; show them again, render the main scene; then draw one full-frame plane sampling the target texture (`LinearFilter`, upscaling = free blur), `blending: THREE.AdditiveBlending`, `depthTest:false`, intensity 0.6–1.2. For a wider glow: add a ⅛ target and add both.
- **Canvas 2D**: draw the glowing objects onto a small canvas (¼ frame), then `ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(blurred, 0, 0, 1080, 1920)` (upscaling blurs). Neon glow of a stroke: draw 3 strokes on the same path, widening (×1, ×3, ×6) and fading (alpha 1 / 0.25 / 0.08), instead of `shadowBlur` or `filter: blur()` every frame.
- Glow sprite: one round gradient texture drawn once in setup, placed behind each light with `AdditiveBlending`.

### 10.3 Fake depth of field (instead of BokehPass)
- Split the scene into 2–3 layers (far / middle / near). Render the far layer into a ½ or ¼ resolution target then upscale (natural blur), and draw the sharp layer at full resolution on top.
- Single objects (leaves, dust, blurred lights in front): pre-draw the blurred version into a texture in setup (canvas `filter='blur(12px)'` called once), each frame only picks the version by depth.
- 2D/DOM: give the far layer a static `filter: blur()` (not changing with t) or draw it first onto a small canvas.

### 10.4 Floor reflections by flipping the axis (instead of Reflector)
- Three.js: `const refl = obj.clone(); refl.scale.y = -1; refl.position.y = 2*floorY - obj.position.y;` (update every frame from the real object), place it below a semi-transparent floor plane (`MeshBasicMaterial` in the floor colour, `transparent:true, opacity:0.7–0.85`) and add a gradient plane fading with distance. Give the flipped material `side: THREE.DoubleSide` (flipping the axis inverts the normals).
- Canvas: `ctx.save(); ctx.translate(0, 2*floorY); ctx.scale(1, -1); drawObj(); ctx.restore();` then paint a floor-colour gradient from alpha 0.4 → 1.

### 10.5 Fonts
- **Cormorant Garamond places diacritics wrongly**: the circumflex of ê/ô/â (and stacked marks on ế, ộ, ẩ…) sits far too high. For Vietnamese text use `'Playfair Display'` (400 instead of Cormorant 300–500, 700 instead of 600+). Playfair uses old-style figures: for numbers set `font-variant-numeric: lining-nums`.
- Playfair Display has no 900 italic: use italic 700. Be Vietnam Pro has no 900 and no italic in the bundle: use `'Baloo 2'` 800 or `transform: skewX(-10deg)`.
- VT323 is the only pixel font (thin strokes): bolden it with `text-shadow: 2px 0 currentColor, 0 2px currentColor, 2px 2px currentColor`.
- Patrick Hand is the only brush/handwriting font (thin): thicken it with an outline `paint-order: stroke fill` in the text colour.
- Uppercase titles with marks over multiple lines (Á, Í, Ỗ, Ế): `line-height ≥ 1.05` with narrow fonts, `≥ 1.12` with serifs.
- No CJK font, no slab font besides Alfa Slab One, no ▲▼★✓→¡ glyphs in most fonts: draw them with SVG.

### 10.6 Initialization order
- `VideoScene.define({...})` is called synchronously at the top of the script, with no `await` before it. Anything that must wait (fonts for canvas/textures, building text textures) goes inside `async setup()` (see §4).
- Draw WebGL then reuse it as an image for 2D canvas/DOM: the renderer enables `preserveDrawingBuffer:true` and you call `ctx.drawImage(glCanvas, …)` right inside render(t). Do not use `toDataURL()` for a `background-image` (asynchronous, often captures an empty frame).
- "Accumulation trail" effects (drawing over the background with low alpha across frames) break the §3 rule: recompute the trail from the motion history — draw the N previous positions `p(t - k·dt)` with decreasing alpha.

### 10.7 Multi-material / multi-scene shaders
- Each pixel only evaluates the material that is showing: branch on a uniform (`if (uScene < 0.5) {...} else {...}`), during a scene switch only evaluate the 2 materials in the transition band, don't call all 8 functions and then `mix`.
- Source textures (a canvas with text/shapes fed into the shader): use ½ resolution and only upload again (`needsUpdate = true`) when the content changes, not every frame.
- Full-frame noise: read one prebuilt 256×256 noise texture instead of many layers of on-the-fly `sin`/fbm.

### 10.8 Performance budget
The render machine is CPU-only (software WebGL). Each frame must be captured in **under 1 second at 1080×1920**; an 8-second scene = 240 frames, and rendering is killed at 10 minutes. Things that pushed scenes over the limit during the build:
| Don't | Do instead |
|---|---|
| `feTurbulence` / `feDisplacementMap` with parameters changing over t | prebuild 3–4 static noise/stroke variants in setup, pick one per frame (changing 8–12 times/second) or jitter coordinates |
| SVG `<pattern>` rotated/moved over t, halftone dots with SVG pattern | canvas `createPattern` drawn once, rotate with `ctx.rotate` |
| `mix-blend-mode`, `filter`, `backdrop-filter` on full-frame layers | pre-draw the texture/aging layer to a canvas once; blend colours with a normal gradient or in the shader |
| `filter: blur()`, `shadowBlur`, large `text-shadow` changing over t | prebuilt blurred version (§10.3), stroke-stacked glow (§10.2), ≤ 20 glowing elements |
| 2048 shadow map + `PCFSoftShadowMap`, a shadow-casting `PointLight` per light | 1024 shadow map + `PCFShadowMap`, at most 1 shadow-casting light; ground shadow = a dark gradient disc under the object; small lights bake their light into vertex colours/`MeshBasicMaterial` |
| Dozens of shell layers (fur, wool) × many objects | ≤ 18 shell layers for the whole scene |
| Thousands of canvas strokes redrawn every frame | draw the finished part into a buffer canvas once (cached per mark), each frame only draw the growing part; or one WebGL draw (`InstancedMesh`/`Points`) |
| Uploading 2 1080×1920 canvases into textures every frame | ½-resolution textures, upload only when changed |
Quick check: `node ../../engine/preview.mjs scene --frame 4 -o k.jpg` — if one frame takes more than a few seconds, the scene will render past its deadline.

### 10.9 Replacing the other Three.js addons
| What old guidance asked for | Do it with core Three.js |
|---|---|
| RoomEnvironment / PMREM from an HDR | `scene.environment = pmrem.fromScene(room).texture` with `const pmrem = new THREE.PMREMGenerator(renderer)` and `room` = a `BoxGeometry` box facing inward (`side: BackSide`) + 2–3 bright `MeshBasicMaterial` planes as softboxes; build it once in setup. Or skip the environment and use `HemisphereLight` + 1 `DirectionalLight` |
| RoundedBoxGeometry / CapsuleGeometry addon | `THREE.CapsuleGeometry` is in the core; rounded box = `ExtrudeGeometry` from a rounded-rectangle `Shape` (`bevelEnabled:true, bevelSize` small) |
| TextGeometry / FontLoader | fake 3D text: draw the text to a canvas → `CanvasTexture` on a `PlaneGeometry`, stack 6–10 planes going back in darker colours for the extruded thickness; or DOM text over the WebGL canvas |
| Line2 / thick strokes | a `PlaneGeometry`/`TubeGeometry` ribbon along the curve, or draw the stroke on a 2D canvas then use it as a texture |
| mergeGeometries | `InstancedMesh` for repeated objects; for different objects just use many meshes (a few dozen is still cheap) |
| ContactShadows | `CircleGeometry` disc + a dark round gradient texture, placed just above the floor under the object, scaled with the object's height |

### 10.10 GLSL shaders failing silently
- Do not name GLSL variables/functions like GLSL ES 3.0 keywords or reserved words (Three.js compiles shaders as WebGL2): `patch`, `sample`, `input`, `output`, `filter`, `active`, `common`, `partition`, `smooth`, `flat`, `centroid`, `buffer`, `shared`, `resource`, `texture` (already a function), `half`, `fixed`, `superp`, `namespace`, `using`. If a shader does not compile, Three.js only prints an error to the console, the preview still runs but that object disappears or turns black — the effect is lost and nobody is told.
- Use prefixed names (`vPatch`, `uSample`, `colIn`) to be safe. Preview/fontcheck print a `SHADER_ERROR` warning line when a compile error is caught: seeing that line means you must fix it.

### 10.11 Fake reflection environment (no HDR)
Metal/glass/glossy enamel objects need something to reflect. Build a small "softbox room" in setup and bake it into an environment:
```js
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: 0x202024, side: THREE.BackSide })));
for (const [x, y, z, w, h, c] of [[0, 4.9, 0, 6, 2, 0xffffff], [-4.9, 1, 0, 3, 4, 0xffe2c0], [4.9, 0, 1, 2, 5, 0xc0d8ff]]) {
  const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide }));
  p.position.set(x, y, z); p.lookAt(0, 0, 0); envScene.add(p);   // a glowing flat panel = softbox
}
scene.environment = pmrem.fromScene(envScene, 0.02).texture;     // once, not every frame
```
Change the softbox panels' colour/position to change the reflected "room light" on the object; the scene's real background is still its own `scene.background`.

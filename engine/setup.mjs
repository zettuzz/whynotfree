// Copies shared libraries + OFL fonts (with Vietnamese diacritics) from node_modules into engine/vendor and engine/fonts.
// Runs automatically after `npm install` (postinstall). Safe to re-run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(ENGINE);
const NM = path.join(ROOT, 'node_modules');
const VENDOR = path.join(ENGINE, 'vendor');
const FONTS = path.join(ENGINE, 'fonts');

function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// ---- vendor ----
const vendorFiles = [
  ['gsap/dist/gsap.min.js', 'gsap.min.js'],
  ['three/build/three.module.js', 'three.module.js'],
  ['three/build/three.core.js', 'three.core.js'],
  ['three/LICENSE', 'LICENSE-three.txt'],
  ['gsap/README.md', 'README-gsap.md'],
];
for (const [src, dst] of vendorFiles) {
  const s = path.join(NM, src);
  if (fs.existsSync(s)) copy(s, path.join(VENDOR, dst));
  else console.warn('[setup] missing', src);
}

// ---- fonts ----
// Only OFL fonts that REALLY have the "vietnamese" subset (setup checks the file exists; if missing, drop the whole family and report).
// [fontsource package, family, css files (weight[-italic]), kind, role]
const fontSets = [
  ['barlow-condensed', 'Barlow Condensed', ['500', '600', '700', '800'], 'condensed', 'heavy condensed sans: all-caps headlines'],
  ['oswald', 'Oswald', ['400', '500', '600', '700'], 'condensed', 'narrow sans, Oswald/Bebas style'],
  ['anton', 'Anton', ['400'], 'condensed', 'very heavy narrow poster'],
  ['be-vietnam-pro', 'Be Vietnam Pro', ['400', '500', '600', '700', '800'], 'sans', 'regular sans: body text, subtitles'],
  ['montserrat', 'Montserrat', ['400', '500', '600', '700', '800', '900'], 'sans', 'bold geometric sans'],
  ['manrope', 'Manrope', ['400', '500', '600', '700', '800'], 'sans', 'modern UI sans (Inter/DM Sans/Outfit)'],
  ['space-grotesk', 'Space Grotesk', ['400', '500', '700'], 'sans', 'technical grotesk'],
  ['nunito', 'Nunito', ['400', '600', '700', '800', '900'], 'rounded', 'rounded sans'],
  ['baloo-2', 'Baloo 2', ['500', '600', '700', '800'], 'rounded', 'chunky rounded: cartoon, playful'],
  ['playfair-display', 'Playfair Display', ['400', '600', '700', '900', '400-italic', '700-italic'], 'serif', 'high-contrast serif'],
  ['lora', 'Lora', ['400', '600', '700', '400-italic', '700-italic'], 'serif', 'serif for long reads'],
  ['cormorant-garamond', 'Cormorant Garamond', ['400', '500', '600', '700', '400-italic', '600-italic'], 'serif', 'elegant, classic serif'],
  ['alfa-slab-one', 'Alfa Slab One', ['400'], 'slab', 'slab/poster'],
  ['bungee', 'Bungee', ['400'], 'display', 'chunky display, signage, retro'],
  ['bangers', 'Bangers', ['400'], 'comic', 'comic book'],
  ['patrick-hand', 'Patrick Hand', ['400'], 'hand', 'readable handwriting'],
  ['mali', 'Mali', ['400', '500', '600', '700'], 'hand', 'rounded handwriting, notes'],
  ['dancing-script', 'Dancing Script', ['400', '700'], 'script', 'signature, script'],
  ['lobster', 'Lobster', ['400'], 'script', 'bold script, logo'],
  ['pacifico', 'Pacifico', ['400'], 'script', 'rounded, playful script'],
  ['jetbrains-mono', 'JetBrains Mono', ['400', '500', '700'], 'mono', 'mono: numbers, terminal'],
  ['ibm-plex-mono', 'IBM Plex Mono', ['400', '500', '600'], 'mono', 'technical/records mono'],
  ['space-mono', 'Space Mono', ['400', '700'], 'mono', 'retro mono, typewriter'],
  ['vt323', 'VT323', ['400'], 'pixel', 'pixel/retro CRT'],
  ['grenze-gotisch', 'Grenze Gotisch', ['400', '500', '600', '700', '800'], 'gothic', 'gothic/blackletter, medieval'],
];
const SUBSETS = ['vietnamese', 'latin-ext', 'latin'];
let css = '/* Generated automatically by engine/setup.mjs. OFL fonts from @fontsource. Do not edit by hand. */\n';
const manifest = [];
for (const [pkg, family, weights, kind, role] of fontSets) {
  const dir = path.join(NM, '@fontsource', pkg);
  if (!fs.existsSync(dir)) { console.warn('[setup] missing font package', pkg); continue; }
  const missingVi = weights.filter((w) => {
    const [wt, it] = w.split('-');
    return !fs.existsSync(path.join(dir, 'files', `${pkg}-vietnamese-${wt}-${it || 'normal'}.woff2`));
  });
  if (missingVi.length) { console.warn(`[setup] SKIP ${family}: no vietnamese subset for ${missingVi.join(',')}`); continue; }
  css += `\n/* ${family} (${kind}): ${role} */\n`;
  for (const w of weights) {
    const src = fs.readFileSync(path.join(dir, `${w}.css`), 'utf8');
    for (const b of src.split('@font-face').slice(1)) {
      const m = b.match(/url\(\.\/files\/([^)]+?\.woff2)\)/);
      if (!m) continue;
      const file = m[1];
      if (!SUBSETS.some((s) => file.includes(`-${s}-`))) continue;
      copy(path.join(dir, 'files', file), path.join(FONTS, file));
      const body = b.replace(/src:[^;]+;/, `src: url(./${file}) format('woff2');`).replace(/font-display:\s*swap/, 'font-display: block');
      css += '@font-face' + body.trimEnd() + '\n';
    }
  }
  manifest.push({ family, kind, role, weights: weights.filter((w) => !w.includes('italic')).map(Number), italic: weights.filter((w) => w.includes('italic')).map((w) => Number(w.split('-')[0])) });
  const lic = ['LICENSE', 'LICENSE.md', 'OFL.txt'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  if (lic) copy(lic, path.join(FONTS, 'licenses', `${pkg}.txt`));
}
fs.writeFileSync(path.join(FONTS, 'fonts.css'), css);
fs.writeFileSync(path.join(FONTS, 'fonts.json'), JSON.stringify(manifest, null, 2));
console.log(`[setup] engine/vendor + engine/fonts ready (${manifest.length} font families with Vietnamese support)`);


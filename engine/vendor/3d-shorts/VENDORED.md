# Code and assets vendored from claude-3d-animated-shorts

- Source: https://github.com/thuann-vn/claude-3d-animated-shorts
- Commit: `f5b4c4aebfc5eeb7acc51fac1f29bfef10389ff5`
- Vendored on: 15/12/2026
- Upstream license: MIT for code and docs (`LICENSE-upstream-MIT.txt` here). Third-party assets keep their own licenses (below).

## What was vendored

| Path | From upstream | Notes |
|---|---|---|
| `stickrig.js`, `world.js`, `post.js`, `main.js` | `engine/` | The 3D character builder, world builder, post chain and reference scenes |
| `three/three.module.js` | `three@0.170.0` (private copy) | Pinned for this engine; LumReels core keeps its own three at `engine/vendor/three.module.js` |
| `three/addons/` | `three@0.170.0` `examples/jsm/` | All addons so transitive imports resolve (GLTFLoader, SkeletonUtils, RoundedBoxGeometry, BufferGeometryUtils, …) |
| `postprocessing/index.js` | `postprocessing@6.39.6` | Bloom, DOF, SMAA, effect composer |
| `n8ao/N8AO.js` | `n8ao@2.0.1` | Ambient occlusion |
| `assets/props/kaykit/` | upstream `engine/assets/props/kaykit/` | Furniture Bits by KayKit (CC0, `LICENSE-KayKit.txt`) |
| `assets/props/kenney/` | upstream `engine/assets/props/kenney/` | Furniture Kit by Kenney (CC0, `LICENSE-Kenney.txt`) |
| `assets/rigs/Xbot.glb` | three.js r170 examples (Mixamo rig) | Fetched from `mrdoob/three.js`; Mixamo terms apply to the model |
| `assets/horse/Horse.glb` | three.js r170 examples | Only used by the chase demo |
| `film/Anton.ttf` | Google Fonts (SIL OFL) | Captions and cards |
| `film/Inter-Black.otf` | rsms/inter (SIL OFL) | Captions and cards |

## Not vendored yet

- The Poly Haven CC0 office props from `scripts/fetch-assets.sh` (the office set falls back to the KayKit/Kenney furniture until they are fetched).

## How LumReels uses it

The engine is copied into each scene as `./lib/vendor/3d-shorts/` by `engine/lib.mjs` (`syncLib`). Scenes import it with an import map:

```html
<script type="importmap">
{ "imports": {
  "three": "./lib/vendor/3d-shorts/three/three.module.js",
  "three/addons/": "./lib/vendor/3d-shorts/three/addons/",
  "postprocessing": "./lib/vendor/3d-shorts/postprocessing/index.js",
  "n8ao": "./lib/vendor/3d-shorts/n8ao/N8AO.js"
}}
</script>
```

Rendering stays on HyperFrames (headless Chrome frame capture); the upstream `render.cjs`/`puppeteer-core` is not used.

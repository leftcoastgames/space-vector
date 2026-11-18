# Phaser 4 Upgrade Notes

The arcade folder was upgraded from Phaser **3.70.0** to **Phaser 4.2.1**
(release "Giedi") on 2026-11-14. This doc records what was learned, for
future upgrades and for SPACE_VECTOR itself (which targets Phaser 4 + TS
per the design doc).

## What ships in the folder now

- Each game folder loads `<script src="phaser4.min.js"></script>` — the
  classic UMD global build (`window.Phaser`), same loading model as v3.
  All five copies are byte-identical (single md5).
- `phaser.min.js` (3.70.0) was kept in each folder as the instant rollback:
  flip the script tag back and you're on 3.70 again.
- pointdefense previously loaded Phaser 3.80.1 from a CDN — that dependency
  is gone; everything is bundled and offline-capable.

## Verification kit (`tools/`, never deployed)

- `node tools/apicompat.mjs [--bundle phaser4.min.js]` — scans every game
  source for `Phaser.*` statics and scene-system calls and checks each
  against the bundle text; also flags any API removed in v4. Zero deps.
- `node tools/smoke.mjs [--bundle ...] [--label v4] [--compare tools/last-smoke-v3.json]`
  — headless Chromium (Playwright, dev-dep isolated in `tools/`, browser
  cached in `~/.cache/ms-playwright`): loads each game, waits for
  `window.gameLoaded`, plays a scripted 10s input session, asserts no page
  errors / console errors / FATAL overlay and that the canvas is painting,
  and screenshots to `tools/shots/`. With `--compare` the v4 run must be
  no worse than the saved v3 baseline. The Phaser bundle is served via
  route interception, so baselines never touch game files.

## Result (2026-11-14)

- apicompat: 9 unique Phaser statics + 16 unique scene calls across five
  games, all present in 4.2.1, zero removed-API hits.
- smoke: all five games PASS on v4 (loaded, painted, zero errors) with
  zero regressions vs the v3 baseline; screenshots verified visually
  (Collisteroids body bakes, fault lines, ping ring, crosshair; Phix
  border/sparks/particles; Point Defense terrain/particles all correct).
- Manual playtest passed before the bump: phix + pointdefense, one level
  each, no errors.

## What changed in v4 that mattered (and didn't)

- `dist/phaser.min.js` still ships as a UMD global build — loading model
  unchanged. Bundle grew 1.17 MB → 1.38 MB.
- Whole WebGL renderer replaced (render nodes instead of pipelines): no
  impact — the games use only the standard object API.
- `input.mouse.disableCursor()` does **not** exist in 3.70.0 or 4.2.1
  bundles — cursor hiding is done with CSS (`cursor: none` on
  `#game-container`). Avoid Phaser cursor APIs.
- `roundPixels` now defaults to false; no visible effect on these games at
  their render scale, revisit if pixel crispness ever looks off.
- Not used by any game (all removed/changed in v4): pipelines, masks/FX,
  shaders, ColorMatrix, Geom.Point, Math.TAU/PI2, Struct.Set/Map,
  Mesh/Plane, TileSprite cropping, Create.GenerateTexture, setTintFill.

## Upgrade runbook (next time)

1. `curl -L -o <game>/phaserN.min.js https://cdn.jsdelivr.net/npm/phaser@X.Y.Z/dist/phaser.min.js`
2. `node tools/apicompat.mjs --bundle phaserN.min.js`
3. `node tools/smoke.mjs --bundle phaserN.min.js --label vX --seconds 10`
   (compare against the previous label's JSON for regressions)
4. Flip the script tag in each game's index.html; playtest; deploy manually.
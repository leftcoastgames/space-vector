# Hub performance plan — the potato profile

Measured 2026-12-04 against `deploy/hub` (fast travel v3.2, park state), with
the instrumentation + harness added in this pass
(`tools/hub-devkit/harness/perftest.mjs`). Every number below is a real
headless-Chromium run: SwiftShader (ANGLE/Vulkan) software WebGL, CPU
throttled 4x via CDP for the potato pass, verified by a per-scene calibration
probe (171 ms vs 43 ms for a fixed 2e7-sqrt workload — the throttle was
active in every scene sampled). 1280×800, 10 s per scene, 9 scenes × 4 passes.

## 1. The goal

The hub is pure algebra + vector draws — no assets, no images except the
gradient sun kit — so it should run on a potato. Today it does not: the potato
pass holds **19.5–25.6 fps** (target: 30+ everywhere, 60 on desktop). The
baseline (same software renderer, full-speed CPU) holds **43.6–59.6 fps**, so
this is a CPU-time problem, not a missing-GPU problem.

## 2. How to reproduce

```sh
npm run build                                     # stage deploy/hub
cd tools && node hub-devkit/harness/perftest.mjs  # full profile (~12 min)
node hub-devkit/harness/perftest.mjs --gate       # enforce the gates below
node hub-devkit/harness/perftest.mjs --seconds 5 --passes potato --scenes belt   # spot run
```

Outputs: `tools/hub-devkit/harness/results/perftest.json` (full data),
`results/perfreport.md` (tables), `results/profiles/*.cpuprofile` (9 potato +
9 baseline flame charts, open in Chrome DevTools → Performance → Load
profile).

Measurement notes (learned this pass, worth keeping):
- The old perf ring computed percentiles over zero-filled slots — at 22 fps a
  10 s window filled ~220/600 slots, so p50 read 0 and p95 was really the
  ~86th percentile. `solarDebug.perf()` now reports percentiles over REAL
  samples only (`n` since `perfReset`), plus mean/max.
- Phaser 4's scene bus never emits `postrender` (it emits `prerender`/
  `render`); `postrender` fires on the GAME bus. The hub's new `render` phase
  hooks `game.events` — the only way to see the tessellate+raster cost that
  lands after `update()` returns. Probe: `tools/__hubevents.mjs`.
- `predict` is a subset of `sim` (the replan runs inside the sim window) —
  never add them.
- Synthetic Escape/Enter keypresses race the capture in headless runs; the
  docked/autopilot scenes drive `dockAt()`/`startFastTravel()` through
  `solarDebug.scene()` instead.

## 3. Baseline (the numbers)

### Frame budget on potato (means, ms/frame)

| scene | fps | JS phases | predict replan (p95) | render (Phaser) | unaccounted | frame p95 |
|---|---|---|---|---|---|---|
| idle-spawn | 22.6 | 5.1 | 4.0 | 22.7 | 3.9 | 50.1 |
| fast-flight | 25.6 | 7.8 | 19.4 | 20.0 | 3.1 | 50.1 |
| belt | 24.6 | 8.1 | 19.8 | 20.0 | 3.9 | 66.7 |
| sun-near | 24.7 | 8.2 | 19.6 | 20.7 | 2.6 | 66.6 |
| menu | 23.2 | 5.4 | 3.4 | 22.9 | 4.9 | 50.1 |
| overlay | 20.8 | 4.7 | 2.8 | 22.8 | — | 50.1 |
| ghosts12 | 23.0 | 5.4 | 3.6 | 23.4 | 3.0 | 50.1 |
| docked | 23.7 | 5.0 | 3.4 | 22.8 | 4.5 | 50.1 |
| autopilot | 19.5 | 8.8 | 19.4 | 28.3 | 1.6 | 83.4 |

("unaccounted" = frame − JS − render: browser compositing + drift. The
overlay row's negative value is an artifact of the parked-game iframe sharing
the window — see §4.3.)

### Pass comparison (the attribution experiment)

| pass | calibration | idle fps | belt fps | autopilot fps | render p95 (idle) |
|---|---|---|---|---|---|
| potato (softwareGL + 4x) | 171 ms | 22.6 | 24.6 | 19.5 | 24.1 |
| cpu4x only | 170 ms | 25.0 | 27.3 | 18.9 | 23.7 |
| softwareGL only | 43 ms | 60 | 60 | 48.6 | 5.9 |
| baseline | 43 ms | 58.7 | 59.6 | 43.6 | 6.2 |

Potato ≈ cpu4x-only within noise: **the potato bottleneck is CPU time**, and
the headless "GPU" is SwiftShader in every pass — the same software raster a
no-GPU potato runs. The render phase scales linearly with the throttle
(5.9 ms → 24.1 ms at 4x), i.e. it is pure CPU work (Graphics tessellation +
command submission + software raster), not fill rate.

### Where the CPU time goes (CPU profiles, potato pass)

- phaser (minified renderer) ~50% + native `(program)` ~30–40% → **~85% of
  wall time is the render side** in every scene.
- hub JS 8–13% total: `hub sim (system.ts)` 0.9–9.3% (peaks when the
  predictor replans), `hub draw (render.ts)` ~4%, `hub scene (hub.ts)` 1–2%,
  glue ~0%.
- GC ~1%; DOM layout ~1% of budget (0.08–0.2 s per 10 s window), style recalc
  ~0.2%. DOM is NOT a potato problem; don't spend there first.
- Top hub functions: `bodyPos` / `gravAt` (the predictor's ephemeris) lead
  whenever a long prediction runs.

## 4. Work items

Priority by measured cost. Estimates are from this profile, to be re-gated
after each item lands (`perftest.mjs --gate`).

### 4.1 P0 — `predictPath`: the 19 ms replan spike

Evidence: `sim` p95 ≈ 19 ms exactly in the scenes whose prediction runs long
(fast-flight, belt, sun-near, autopilot); `bodyPos`/`gravAt` top the CPU
profile there; a single replan (7 Hz) alone exceeds the whole 16.6 ms budget.

Why it's slow: `predictPath` integrates 1200 × 0.2 s steps; every `stepShip`
runs `gravAt` twice, and each `gravAt` + each step's `soiAt` recomputes the
whole ephemeris with trig — and satellite `bodyPos` does a `BODIES.find`
linear scan per call. ≈ 70k `bodyPos` calls per replan.

Changes (all in `hub/system.ts`, pure, harness-tested):
1. Resolve parent references ONCE at module init (index map) — kills the
   `BODIES.find` inside `bodyPos`/`bodyVel`.
2. Per-call ephemeris table: build the 12 body positions once per frame (or
   once per predict call); `soiAt`/`gravAt` read the table instead of
   recomputing trig. The live ship step shares the same table.
3. Adaptive step: 0.2 s near any SOI, 1–2 s in deep space (bodies move
   ≤ 9 px per 0.2 s step; deep-space arcs are near-Keplerian) → 5–10× fewer
   steps on the common path.

Expected: replan 19 ms → ≤ 2–3 ms potato; also trims the steady-state `sim`
(~2.9 ms) and every other `soiAt` call site. Risk: prediction shape fidelity —
fasttraveltest (106) + orbitstest (55) gate it.

### 4.2 P0 — the render side: ~20–28 ms of tessellation + raster per frame

Evidence: render p95 20–24 ms in EVERY scene (even idle at spawn), 48.9 ms in
autopilot; ~85% of profiled time sits in phaser + native; render scales with
CPU, not fill rate. The hub re-issues every Graphics command each frame.

Changes (`hub/hub.ts`, `hub/render.ts`, game config in `hub/hub.ts`):
1. **Off-screen culling**: `drawBody` currently draws all 12 bodies at any
   zoom (rocky ≈ 70 Graphics commands each, gas bands ≈ 100-vertex polygons,
   stations ≈ 60 commands). Cull to `cam.worldView` + margin before drawing
   (labels already cull — extend the same test).
2. **Bake rigid art to textures**: rocky/gas planets and both stations never
   change shape — render each once to a texture, draw as `Image` (stations
   rotate with tidal lock — `Image.rotation` is free). Removes the largest
   per-frame command volume.
3. **Starfield**: bake a tile (or a few twinkle variants) once and scroll it
   with the camera instead of issuing ~60–90 `fillCircle`s per frame; keep
   velocity streaks as the only per-frame geometry (fast-flight only).
4. **Belt**: 260 rocks + 500 dust cull to view but still hash + sqrt + build
   7–10-vertex paths per rock per frame. Bake the annulus into a few ring
   textures per radius band (differential Kepler rotation per band reads
   identically), or at minimum pre-tessellate the rock shapes.
5. **Prediction dots**: cap the chain (e.g. ≤ 600 dots) and draw only dots in
   view; today a hyperbolic path emits ~5,900 `fillCircle`s per frame.
6. **Config**: try `antialias: false`, `roundPixels: true` (AA is on by
   default; SwiftShader pays for it). Measure — visual check required.

Expected: render 20–28 ms → ~8–12 ms potato. The single biggest lever.

### 4.3 P0 — park the hub loop while a game overlay is open

Evidence: the hub does NOT pause under the overlay (20.8 fps potato; 220
update() calls in the 10 s window — the old 60 fps reading was a stale
`fpsSmooth`). A hidden scene burns a full potato frame budget (~50 ms/frame)
that the actual game needs.

Change: on `openGame()` sleep the loop (`this.game.loop.sleep()`), wake on
pause/resume/end (the scene keeps its DOM handlers; hub input is already
locked while parked). Verify the ESC-chain still works. Expected: overlay
scenes cost ~0 hub CPU.

### 4.4 P1 — per-frame `pred` phase: SOI walk + dot drawing

Evidence: `pred` p95 7.3 ms in autopilot — the ship plus every predicted dot
× 12 bodies of `bodyPos`, recomputed per frame even though the dot chain only
changes at replan (every 0.15 s).

Change: compute the SOI-dash set once per replan and store it on `this.pred`;
draw only dots within the view. Expected: 7.3 → <1 ms; complements 4.1.

### 4.5 P1 — DOM writes: small but free

Evidence: layout ≈ 1% of budget (0.08–0.23 s per 10 s), style ~0.2%; the menu
scene doubles it (0.203 s vs 0.097 s idle) — `refreshMenu()` re-positions and
rewrites 12 rows per frame while open.

Change: cache the five `getElementById` handles; write HUD/prompt text only
on change; throttle the minimap 2D-canvas redraw and `refreshMenu()` to
~10 Hz. Expected: ~1–2 ms potato back, plus battery on desktop.

### 4.6 REJECTED — adaptive quality governor

DECIDED AGAINST (owner, 2026-12-04): no runtime quality tiers, no hardware
profiling in the shipping path, no `?quality`/`?aa` flags. The hub ships ONE
code truth; every constant (replan rate, star density, belt counts, dot cap,
AA) is fixed at build time from this profile and identical on a potato and a
workstation. Measurement knobs live only in the devkit harness. The P0/P1
items above landed without a governor and cleared the gates.

## Results after the pass (2026-12-04, official gated run)

All P0/P1 items landed. Potato (4x CPU + software GL), before → after:

| scene | fps before | fps after | sim p95 | render p95 | note |
|---|---|---|---|---|---|
| idle-spawn | 22.6 | 35.8 | 19 → 1.2 ms (of which predict replan) | 24.1 → 11.2 ms | |
| fast-flight | 25.6 | 54.0 | 18.9 → 0.9 | 21.0 → 5.2 | |
| belt | 24.6 | 51.7 | 18.8 → 1.0 | 21.5 → 5.4 | |
| sun-near | 24.7 | 47.4 | 19.2 → 1.0 | 21.9 → 8.2 | |
| menu | 23.2 | 37.5 | 3.2 → 1.2 | 24.1 → 9.4 | |
| overlay | 20.8 | 57.7 | — | — | hub loop PARKED: sim/render read 0.00 |
| ghosts12 | 23.0 | 38.1 | 3.5 → 1.6 | 24.7 → 9.9 | |
| docked | 23.7 | 35.3 | 3.2 → 1.2 | 24.2 → 11.3 | |
| autopilot | 19.5 | 32.8 | 16.0 → 1.6 | 48.9 → 12.5 | frame p95 83 → 50 ms (3-vsync quantized) |

Baseline (1× CPU, same software GL): 52.3–59.6 fps everywhere (autopilot
52.3). The `pred` phase (per-frame SOI walk) went 7.3 → 0.7 ms; DOM stays
noise (~0.8 ms).

Decisions recorded with the landing:
- `antialias: false` — kept: belt render p95 20.8 → 8.7 ms measured, no
  visible aliasing in the dark art at 1280×800.
- Gas band-wave drift + storm wander are static (baked) — the one visual
  concession; everything else keeps its look (rocky rims still face the sun
  via texture rotation, stations still tidal-lock).
- Star tiles REVERTED: 12 fully-tiled 1024 px quads moved ~12 Mpx of
  transparent blend per frame into the GPU process — invisible to the phase
  timers but paid by presentation (fps dropped while "render" improved).
  The starfield stays per-star Graphics circles (~1000 px of raster total).
- NO adaptive quality governor — see §4.6.

## 5. Gates (already wired: `perftest.mjs --gate`)

- potato: fps ≥ 30 AND frame p95 ≤ 50 ms in every scene (overlay is gated
  separately: the game must be open AND the hub loop parked — ≤ 5 update()
  frames per window; tighten to an fps floor once parked scenes need one).
  p95 = 50, not 34: under 60 Hz vsync quantization the intervals step
  16.7 → 33.3 → 50, so 34 is unsatisfiable just above the 30 fps floor while
  50 still fails any real stall (4+ vsyncs).
- baseline: fps ≥ 55 (autopilot ≥ 40 — it carries the predictor at 1× CPU;
  measured 52.3 after §4.1, so the floor has margin).
- The functional suites must stay green (fasttraveltest 106, orbitstest 55,
  scenecheck 53, embedtest 85, smoke 7/7) — prediction changes gate on
  fasttraveltest in particular.

## 6. Files

- Harness: `tools/hub-devkit/harness/perftest.mjs` (passes/scenes/gates/probes)
- Results: `tools/hub-devkit/harness/results/{perftest.json,perfreport.md}`,
  `results/profiles/*.cpuprofile`
- Instrumentation: `hub/hub.ts` (perf ring + `render` phase + `solarDebug`
  handle), `hub/page.d.ts` (types)
- Event probe: `tools/__hubevents.mjs` (Phaser 4 postrender wiring)




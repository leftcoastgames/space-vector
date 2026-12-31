# platinumbelt-devkit

Development kit and session history for **Platinum Belt** (`platinumbelt/`, the
Collisteroids-style rock-mining game — code-locked, live at
https://dunaway.io/platinumbelt). Everything here is left over from that game's
development: perf harnesses, regression tests, measurement results, screenshots,
and pre-change source snapshots. It lives in its own folder so it can't be
confused with kit that serves the whole arcade (`tools/smoke.mjs`,
`tools/apicompat.mjs`, `tools/devserver.mjs` — see
`docs/phaser4_upgrade_notes.md`).

> **Where the harness lives now:** the pure-Node regression tests (simtrace,
> solvertest, fragtest, outlinetest, seamtest, pgmleaktest) have their live
> copies in `tools/` — run them as `npm run pb:simtrace` etc. from the repo
> root (`tools/simtrace.mjs` imports `../deploy/platinumbelt/*.js`, so run
> `npm run build` first). `harness/` remains the session archive; the
> browser-side scripts (`perf.mjs`, `rendprofile.mjs`) still need the copy
> dance below. Everything under `results/`, `shots/`, and `snapshots/` is
> inert data (git-ignored, regenerated in place by the scripts).
>
> **Important:** nothing in `harness/` runs from this location as-is. Every
> script resolves the repo root relative to its own file
> (`join(dirname(fileURLToPath(import.meta.url)), '..')`), i.e. it expects to
> sit in `tools/`. If Platinum Belt ever reopens, copy the needed script back:
> `cp harness/<script>.mjs ../` — then run it as `node tools/<script>.mjs`
> (fixing its `../../../deploy/` import paths to `../deploy/`, as the six
> already-copied sim tests in `tools/` show).
> Everything under `results/`, `shots/`, and `snapshots/` is inert data.

## harness/ — Platinum Belt-only scripts

| Script | Purpose |
|---|---|
| `perf.mjs` | The "potato simulator": drives the real game in headless Chromium with a deterministic heavy session, measures rAF frame stats at CPU throttle rates (CDP `setCPUThrottlingRate`, e.g. 1x/4x/6x). `--save` writes `perf-baseline.json`. |
| `rendprofile.mjs` | Inside-the-frame profiler: where frame time goes per Graphics layer/command, and whether anything is hiding (stale/dead layers). |
| `simtrace.mjs` | Headless behavior-identity + sim-cost harness: seeded PRNG, scripted input, hashes world state every 60 frames. Any optimization pass must reproduce the exact hash list: `--expect simtrace-baseline.txt`. Also writes a fresh baseline. |
| `solvertest.mjs` | Regression: the rock-splitting solver's prediction (embed point + split verdict) must match what actually happens through the real bullet pipeline. |
| `fragtest.mjs` | Regression: a dumbbell asteroid explodes at the neck and must separate into two lobe bodies, neck eroded to dust. |
| `outlinetest.mjs` | Regression: `computeContours()` boundary chains close into proper cycles and the outline renderer's invariants hold. |
| `seamtest.mjs` | Regression: a mote fired across the world wrap seam still collides with an asteroid parked on the opposite edge; ship-across-seam and NaN safety. |
| `pgmleaktest.mjs` | Regression: the bug chain behind the stuck ORE counter and ghost pure-platinum motes stays dead. Drives real modules headlessly (Phaser + rendering stubbed). |

All browser-side scripts depend on `playwright` (devDependency isolated in
`tools/`; browsers installed there too). The pure-Node regression tests
(`simtrace`, `solvertest`, `fragtest`, `pgmleaktest`) stub Phaser themselves
and only need Node.

## results/ — measurement & verdict history

- `perf-*.json` — `perf.mjs` runs across the optimization campaign, in order:
  `prerewrite` → `probe`/`probe2` → `baseline` (the accepted pre-campaign
  reference) → `after`..`afterC` → `impact-impactA..E` (+`impact-predeploy`) →
  `outline1` → `predeploy` → `still4x`. `perf-baseline.json` is the last
  accepted baseline — the reference to beat if the game reopens.
- `rendprofile-*.json` — render-side profiling runs (`flight`, `flight-trace`,
  `probe`).
- `simtrace-baseline.txt` — the hash list `simtrace.mjs --expect` checks
  against (the "behavior identical" proof).
- `last-smoke-*.json` — `tools/smoke.mjs` verdict records. The single-game
  (`collisteroids` only) runs are PB iteration sessions: v4 Phaser-4 migration
  labels (`ph4`, `iter1`, `iter3`, `ship`, `bigship`, `halfship`, `plume`,
  `trailfix`, `wireframe`, `callfix`) and perf-campaign labels (`nanfix`,
  `outline1`, `predeploy`). `v4.json` and `v4-iter2.json` are superseded
  full-arcade runs kept for the migration record. The **live** full-arcade
  compare baselines (`last-smoke-v3.json`, `last-smoke-v4-final.json`) stayed
  in `tools/`.

## shots/ — screenshots from PB sessions

- `collisteroids-*.png` — smoke-test captures, one per labeled run above
  (PB's final `collisteroids-v4-final.png` is still in `tools/shots/` as part
  of the standing arcade baseline).
- `platinumbelt-*.png` — perf/rendprofile captures named after their
  `perf-*.json` runs.

## snapshots/ — pre-change source copies (no git history exists)

Each was a safety copy taken before a risky session; filenames inside are
`platinumbelt/` (and sometimes `tools/`) modules.

| Snapshot | Taken before |
|---|---|
| `perf-backup/` | the perf optimization campaign (bodies, physics, solver, collisteroids, perf) |
| `pgmfix-backup/` | the pure-platinum-mote leak fix (stuck ORE counter / ghost rocks) |
| `vector-backup/` | a body/physics vectorization change (incl. `ping.js`) |
| `outline-backup/` | the outline-caching rework (`outline.js` era); `tools/` subfolder holds older test versions — `contourtest.mjs` is the predecessor of `outlinetest.mjs` |

## Related, intentionally NOT moved

- `platinumbelt/perf.js` — opt-in `?perf=1` frame-attribution module imported
  by shipped game code. The game folder is code-locked; don't touch it.
- The old `phaser.min.js` (v3 bundle) still sitting in every game folder —
  unused by current `index.html` files, but removing it touches game folders
  and is a separate decision.

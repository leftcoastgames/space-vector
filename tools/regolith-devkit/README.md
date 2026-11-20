# regolith-devkit

Development kit for **Regolith** (`regolith/`) during the Sortie upgrade
(docs/`Regolith_Sortie_Upgrade_Plan.md` — the design bible — and
docs/`Regolith_Sortie_Test_Plan.md` — the testable path and decision ledger).

Unlike the `platinumbelt-devkit` archive (whose scripts expect to be copied
back into `tools/` to run), these harnesses resolve the repo root relative to
themselves and **run in place**:

```sh
node tools/regolith-devkit/harness/simtrace.mjs --save     # take/refresh baseline
node tools/regolith-devkit/harness/simtrace.mjs --expect   # behavior-identity check
node tools/regolith-devkit/harness/massecon.mjs            # economy spec asserts
```

or via aliases from `tools/`: `npm run rego:simtrace -- --expect` ·
`npm run rego:massecon`.

## harness/

| Script | Tier | Purpose |
|---|---|---|
| `simtrace.mjs` | T1 | Behavior-identity + sim-cost trace: runs the real `lander.js` + `terrain.js` (incl. DustField) headlessly with a seeded `Math.random` and a scripted 900-frame flight program (fall → burn → rotate → RCS drift → approach burn → touchdown → twist), digesting lander + terrain + dust + events every 60 frames (FNV-1a over quantized state). `--expect` must reproduce `results/simtrace-baseline.txt` exactly — the proof that a refactor (notably the M2 mass retrofit) changed nothing at reference load. Also prints per-system ms/frame. Phaser is stubbed (`globalThis.Phaser` + absorb-anywhere Graphics/Image proxies + canvas-texture stub); the trace hashes state, not pixels. Runs on the TRAINING_GROUNDS strip since M1b (`buildStrip`). |
| `massecon.mjs` | T1 | The fuel-mass economy as an executable spec: carries the launch ship/world constants in real units (kg, N, Isp, 6 px/m) until M2's `regolith/config.js` takes over, derives burn rates/hover times/the ascent-capacity curve, and asserts the economy's shape (feel-continuity TWR ≈ 2.5, pacing bands, capacity plateau ≥ 20% of tank, the "burn fuel, lift more" trade, interior optimum). Deterministic, no RNG. |
| `landertest.mjs` | T1 | Acceptance for the probe retrofit's fuel-mass physics (M2d/M2e): drives the real lander headlessly (Phaser stubbed, seeded RNG, flat-floor stub) through scripted burn sessions — main burn linear in spool **exactly** (mirrored recurrence vs mdot, err ~1e-14), RCS at the RCS-Isp rate, tank-out cuts the engine and decays the spool, **mass sag** (half-tank net accel ≈ 1.5–1.8× full), and the **ascent-margin contract** (matches a mirrored climb, monotone in remaining fuel: 39% → 19% → 0%, and the massecon full-hold cross-check 19.9% ∈ band). M3g rest & slope suite: rest equilibrium at 600/1200/1550 kg (≤1 px drift, no sink — the pad sink-through regression), slide-stop, 20° slope park, 45° breakaway. |
| `landbench.mjs` | T1 | The landing-reliability benchmark (M3h): 100 scripted descents across real-sand sites, analytic slopes 10-25 deg, and mass loads, measuring settle time, hops, tips, crashes, sink-throughs, and rest jitter. The before/after record for the contact-model rewrite: BEFORE 58% clean (sand mean settle 5.6 s, 24 tips), AFTER 92% (sand/soft 50/50, slope/soft 6/6, settle ~1.3 s). Records, does not gate. |
| `stratatest.mjs` | T1 | Acceptance for the deterministic rock (`regolith/strata.js`, M1a): checks over the pure generator — a **Math.random canary that throws** (purity invariant, mechanically enforced), byte-identical regeneration (negative pages included), hash avalanche, seed divergence, page-seam continuity, distribution bands over ±10k px, **feel-parity against the frozen wilds sine stack** (the deleted builders' formula, kept as the reference), feature-support-inside-cell (the page±1 consultation guarantee), feature density bands, monolith/shelf formula checks, fresh-page quiescence (100% of SAND→SAND steps within sand repose), and **world structures** (TRAINING_GROUNDS pads: flat BEDROCK at spec tops, cliff-free ramps). |
| `seamtest.mjs` | T1 | Acceptance for the windowed terrain + journals (M1b + M1c): drives the real windowed `Regolith` headlessly — fresh-window byte-equality vs strata; **30k px of scripted travel** (no NaN, window == strata unedited, seam steps ≤ 5.0 tripwire vs the measured 4.17 world max, array identity across 1000+ slides); in-window carve persistence; **eviction truth: edits journaled and byte-identically restored** (M1c flipped M1b's pristine-regen contract); dust glued to world coords across slides, evicted dust gone; plume carving paced across a page seam; **round-trip**: explosion + glass bore + CA-settle session, 20k px eviction, return → byte-identical everywhere; **journal bounded** (carried columns == edits, travel-independent); **out-of-window honesty** (`surfaceY` answers journaled values 20k px away); **stepped evict/return ×3 + boundary oscillation** (the playtest-crater regression suite — 64-px steps, never teleports); **perf guard** (slide cost ≤ 5 ms, was 10.09 pre-M1e, 0.27 after); carried journals + periodic capture + run holder (M1d); **M3a volatile reactions** — dig exposes the buried band (derived surface material, journaled), ablation sinks exposed columns at their rate, plume rules per composition (CO2 sublimates, clathrate ignites with a legible scene kill, ice inert). |
| `scenariotest.mjs` | T2 | The milestone-gate browser suite (M1e+): **travel** (real input traverse — slides happen, probe alive, camera zoom-extreme screenshots into `results/`), **persistence** (dig far away → real-slide evict/replay oscillation → dug value read back byte-exact), **reissue** (dig → R → relaunch → crater reads through the journaled fallback, scene identity stable), **soak** (60 s scripted mash with click-throughs: zero page/console errors, canvas painting, heap growth < 40 MB via `performance.memory` samples, sorties flowing through the reissue loop). `--only travel,persist,reissue,soak` / `--soak-secs N`. **camera** (landing-gated zoom: pure-gate asserts, cruise keeps zoom ≤ 0.6 with the ship center-offset 0.0 px, landing zooms to 1.27, takeoff eases to 0.51), **bank** (climb → BANKED → SORTIE 2 reissued into the same run → hold-J stages cargo away — this scenario caught the missing-`gravPx` NaN launch bug), **gauges** (M2g BINGO cluster: the tick rises/falls with hold mass at pinned depth, fuel below the tick arms the banking warning — caught the unreachable-warning bug). **ping** (charges drain/refill via the bridge, the front crossing discovers the tutorial claim, discovery survives reissue with fresh charges), **decay** (M3d boil-off: test-driven exposure drains ov0 in-window with the boil-ring screenshot, a far generated claim drains **exactly** off-window, and the stamps survive R and keep draining), **drill** (M3e/M3h: settled over the ov0 beacon auto-engages — cargo climbs, claim drains, BINGO rises together; liftoff from the bore alive; the non-terminal landing flow proved live — verdict caption with gameState PLAYING; geode puncture launches the probe; sustained clathrate drilling cooks off into a crash with the claim stripped). `--only travel,persist,reissue,soak,camera,bank,gauges,ping,decay,drill` / `--soak-secs N`. Runtime ~6 min for all ten. |

| `pingtest.mjs` | T1 | Acceptance for the radar state machine (M3c): charge accounting exact (+1 per 2.5 s, dry-fire null, partial preserved, epsilon-guarded tick drift), wavefront radius == speed·t with expiry, crossing reveal at the exact tick, disclosure rules (discovered claims + geodes never re-reveal), concurrent fronts. |
| `decaytest.mjs` | T1 | Acceptance for the boil-off clock (M3d): inert-while-buried (the ping reveals, nothing more), exact exponential for all three compositions (1e-9), the errata row as shipped spec (exposed 80 kg clathrate → 35/15/7/3 kg at 30/60/90/120 s), dead floor + geode exemption, the `drainMass` re-baseline seam exact (3e's drill drains through it), real-terrain integration (carve stamps → 3000 px eviction → journal fallback → mass read unchanged — off-window == in-window), run persistence + reset purity. |
| `drilltest.mjs` | T1 | Acceptance for the drill & siphon (M3e): siphon rate exact at the §5.4 anchors + the 0.9 tail slope, deploy delay, mass conservation (claim lost == cargo gained), hold plateau, real-terrain bore (surface drops ~px/kg, the probe sinks into its own hole), clathrate cook-off at ~25 kg on a real generated claim, the neighbour EDGE fuse, non-vacuous stable-type gate (ICE/CO2 driven past threshold, no fire), dead-claim refusal, the sprint number, discovery-blind detection. |
Planned (see the test plan §6–§10): `drilltest.mjs` (siphon rates + heat, M3e), `predtest.mjs` (PNR honesty after the verdict swap, M3f), `dronetest.mjs` (honest-ETA invariant, M4).

## results/

- `simtrace-baseline.txt` — the live-build digest list on the TRAINING_GROUNDS
  strip (seed `0x5EED1234`, 900 frames @ 60 Hz). Re-take only deliberately,
  reason in the commit message. `simtrace-baseline-m0.txt` is the archived
  pre-M1b baseline (fixed 1600-wide map, chevron era) — kept for the record.
- `massecon.json` — the last massecon run: constants, derived tables,
  asserts, pass verdict. Re-generated by every massecon run.

## The game-side bridge

`regolith/regolith.js` exposes `window.__rg` (`version`, `state()`,
`terrainHash()`) — the T2 scenario-test surface, following the house
`window.__hive` pattern. Inert unless queried. Relational asserts only in the
browser (hash equal before/after scroll, unchanged across probe death);
run-to-run identity lives in the Node harness, not the browser.

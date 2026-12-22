# Schuss — Design Spec

**SkiFree's mountain, redrawn as an '80s vector blizzard.**

- **Version:** 0.1 — 2026-12-22
- **Status:** draft brainstorm doc (unstandardized, not part of the bank);
  pre-issue — promotion to ROADMAP/issues is the owner's call
- **Cabinet:** SLOPE (working title; the bible's rename rule applies)
- **Stack:** Phaser 4 · TypeScript · zero assets
- **Ships as:** `games/schuss/` → https://schu.dunaway.io (the four-letter
  hostname pattern), entry `schuss.js`

---

## 1. Pitch

An endless downhill in pure line art. The player is a stick-figure skier
on a slope that never stops; they steer left and right, tuck for speed,
thread slalom gates, launch off moguls and ramps, and try not to meet a
tree at speed. The mountain has exactly two living things — the skier and
the yeti — and everything else is geometry. Density rises forever, every
run ends, and the score is how far you got and how pretty it looked.
There is no winning Schuss, only a longer run than yesterday.

## 2. Why this cabinet

- **The genre gap.** The fleet has shooters (BATTERY, HULK), landers
  (LANDER, CONVOY) and miners (BELT, Regolith); nothing dodges. SLOPE is
  the chase/dodge verb, and the cheapest cabinet in the fleet to build:
  one scrolling axis, no projectiles, one chaser AI.
- **The ontology thesis.** Bible §3 says living things render as
  paper-doll sprites and manufactured things as vectors. Schuss is the
  rule at its purest: two sprites on a mountain of line art, so threat
  type parses at a glance — everything is geometry except the thing
  chasing you.
- **SPACE_VECTOR role:** deferred (archive mode). When revived, natural
  slots are surface travel on ice worlds or the stress-recovery /
  entertainer cabinet. The results manifest keeps the hooks
  (`distance`, `score`, `styleLedger`) so the contract needs nothing
  re-designed later.

## 3. Core loop

Descend → dodge → thread → launch → flee → tumble → compare. The run is
the unit of play; distance is the spine of the score; style (gates,
air, escapes) is the second ledger. Difficulty is a function of
distance, not time — a cautious skier slows the ramp by exactly as much
as they slow themselves.

## 4. Controls

| Action | Keyboard | Pad (`sv-embed`) |
|---|---|---|
| Steer | ← / → (A / D) | joystick x |
| Tuck — hold to speed up | ↓ (S) | pad A, hold |
| Pause / quit | P / Esc | START |

- Steering is analog on the pad, key-ramped to full authority in ~80 ms
  on keyboard. Both live in `controls.ts` behind one input-frame shape.
- **Tuck is the commitment button:** +35% reachable top speed, steering
  authority halved while held. Speed lives on the risk side of the
  ledger.
- **No jump button (decided).** Air comes from the mountain — moguls
  and ramps — honoring the SkiFree grammar and the two-verb control
  list. A pole-plant hop is parked in open questions.
- Exact `sv-embed` button IDs get pinned when `page.html` declares the
  pad; the mapping above is the intent.

## 5. The mountain

- **Corridor:** 240 m wide, soft-clamped — the edge is a fog wall that
  curves the skier back, never a hard stop.
- **Generation:** 100 m vertical bands rolled from `simStream`, seeded
  by `runSeed + bandIndex` — no lookahead storage, any band
  regenerates on demand (the ghost/rerun guarantee).
- **Band patterns** (weights shift with the difficulty function D):
  forest (tree clusters), rock field (rocks + stumps), mogul line
  (rhythm bumps), slalom run (6–10 gate pairs), jump ramp + landing
  zone (the SkiFree cameo), clearing (breather — and yeti drama space).
- Distance markers every 100 m; the HUD meters the drop, the world
  rolls.

## 6. The skier

- **Physics.** Downhill speed eases toward a grade-limited terminal
  (12 m/s cruise at run start, 30 m/s deep in a run); tuck raises the
  cap; hard steering bleeds a little speed (carves cost, tucks pay).
  Moguls convert speed to air; ramps more so. Landing flat keeps
  speed; landing more than ~45° off the fall line after real air is a
  wipe.
- **The doll.** Bible §3 grammar, ≈15 bytes: legs (tuck, carve-L,
  carve-R, air), arms (poles out, tucked), one head, a 4-color palette
  whose only visible member on the white slope is the jacket. The
  jacket is the loudest pixel on screen — that is the point.

## 7. Scoring

| Source | Value |
|---|---|
| Distance | 1 per meter |
| Gate threaded (pass between the pair) | 50 × streak, streak caps ×8 |
| Air | height (m) × 10 + carry (m) × 4, ×2 off a ramp |
| Near-miss tree (inside 1.2 m) | 5 |
| Yeti escape | 500 flat |

- Missing a gate breaks the streak (no death — the mountain kills; the
  rules only keep score).
- High score: `saveHighScore('schuss.hiscore')` + the `sv:score`
  handshake for the hub's YOU label; seed display in the HUD per the
  boot chrome (bible §3).

## 8. The yeti

- **The cameo.** The first spawn is scripted at 400 m: it crests the
  ridge behind the skier, roars (music ducks), and gives chase. The
  homage beat, exactly once, exactly there.
- **The chase.** The yeti runs 3.5 m/s faster than the skier downhill —
  it cannot be outrun, only juked: its lateral homing has a capped
  turn rate, so hard carves shed it. If it fails to close inside 4 m
  for 6 s it gives up, roars, and despawns into the treeline (+500,
  the escape).
- **The catch.** A 1.5 m contact radius is the classic end: tumble,
  roar, frozen score.
- **The asymmetry.** Yetis do not dodge trees — they run through them
  and the trees burst (pure `fxStream`, no sim effect). The mountain's
  apex does not obey the mountain's rules; that is what makes it
  scary.
- **Escalation.** Spawn cadence tightens from every ~600 m toward every
  ~180 m as D rises; late runs spawn pairs.

## 9. Difficulty — one function, every knob

`D(d) = 1 − e^(−d/900)`, d = meters dropped. Every knob hangs off D:

| Knob | D = 0 | D → 1 |
|---|---|---|
| Obstacle density (per 100 m band) | ~30% | ~100%, clustered |
| Cruise speed floor | 12 m/s | 30 m/s |
| Gate spacing in slalom runs | 40 m | 22 m |
| Yeti cadence | 600 m | 180 m |

Reaction windows shrink monotonically and every run ends — records, not
victories. Every number above is a `config.ts` tunable, decided at
playtest, not here.

## 10. Rendering

- White slope field, blue-gray contour lines; trees as stacked dark
  triangles, rocks as polygons, moguls as dimple arcs, ramps as bold
  chevrons, gates as flag pairs.
- **The only solid color on the mountain is meaning:** the jacket, the
  gate flags, the yeti's shag. Living things and rules wear fills;
  everything else is line art.
- Camera pins the skier to the upper third; speed streaks and snow
  spray scale with velocity (fx layer); distance markers tick by.
- Fixed palette in v1 (decided); a seed-derived night palette is parked
  in open questions.

## 11. Audio — all synthesized (`createAudioGraph`)

- **The wind is the speedometer:** bandpassed noise, cutoff rising with
  speed; carve hiss on hard steer; the moment of air goes quiet — the
  lift — then the landing crunch.
- Gate ping ascends with the streak; the yeti roar is a saw + noise
  growl that ducks everything else (the scare is audible before it is
  visible); the tumble is a noise burst and a thud.
- No music in v1 (decided): wind plus a sparse bass pulse keyed to the
  streak. PeriLune's licensed track is the fleet's one exception;
  Schuss stays pure synth.

## 12. Determinism — the cartridge shape

- `mulberry32` ×2: `simStream` (mountain rolls, spawns, outcomes) and
  `fxStream` (spray, shake, tree bursts). Cosmetic randomness never
  touches outcomes (bible §5).
- Fixed 60 Hz step; input log recorded every session; **a replay is
  seed + log**; `?seed=` and replay export ship as public features
  (bible §4).
- The split is by module, not folder (the house flat layout): `sim.ts`
  and `mountain.ts` are pure TypeScript — no Phaser imports, no wall
  clock, injected RNG — and the view modules never touch the RNG.

## 13. Folder plan (`games/schuss/`)

| File | Job |
|---|---|
| `config.ts` | every tunable: physics, the D function, densities, palette |
| `controls.ts` | keyboard + `svPad` → one input-frame shape |
| `sim.ts` | the pure run state machine: init / step / results |
| `mountain.ts` | band generation from `simStream` |
| `skier.ts` | paper-doll renderer + pose state |
| `yeti.ts` | chase AI + render |
| `gates.ts` | slalom runs, streaks, the ping |
| `fx.ts` | spray, streaks, shake, tree bursts (`fxStream`) |
| `sound.ts` | the synth voices |
| `page.html` / `page.d.ts` | HUD fragment + page bridge types |
| `tsconfig.json`, `sv-core.ts`, `phaser4.min.js` | the house set |
| `schuss.ts` | the entry scene (`entry: 'schuss.js'`) |

## 14. Ship checklist

1. One row in `GAMES` (`tools/games.mjs`): `games/schuss` · "Schuss" ·
   remote `schuss` · `schuss-web` · https://schu.dunaway.io ·
   `schuss.js` · "An endless vector downhill — thread the gates,
   outrun the yeti in Schuss, a free browser arcade ski game. No ads,
   no accounts."
2. Build, deploy "live, unlisted"; the site tile cell is uncommented
   only when code-locked (the README ritual).
3. Cloudflare hostname `schu`; `og.png` captured from the live build
   (self-made, CC-BY-SA-4.0, `LICENSE.ASSETS`).
4. Boot chrome: attract mode (a seeded demo run), context check-in,
   seed display.

## 15. Open questions (owner rulings wanted)

1. **Wipe policy** — any solid hit ends the run (classic, proposed) vs
   one grace wipe per run?
2. **Gate rule** — pass between the pair in any order (proposed) vs
   strict alternate-side slalom (harder, truer)?
3. **Pole-plant hop** — add a jump button after all?
4. **Night palette** from the seed — cosmetic only; worth it?
5. **The name** — does "Schuss" survive the rename rule?

## 16. Milestones

- **M1 — the white room:** skier doll, slope, steering, tuck, speed.
  Exit: it already feels like a hill.
- **M2 — the mountain:** bands, trees, crashes, distance HUD.
- **M3 — the rules:** gates, moguls, ramps, scoring, streaks.
- **M4 — the monster:** yeti cameo, chase, escape, escalation.
- **M5 — the chrome:** audio, boot, `?seed=`, replay export, polish.
  Ship.

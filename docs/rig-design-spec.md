# RIG — Design Spec

**A quarter mile of vaporwave: throttle, gears, and the grid.**

- **Version:** 0.1 — 2026-12-22
- **Status:** draft brainstorm doc (unstandardized, not part of the bank);
  pre-issue — realizes the bible's RIG catalog slot (concept → spec);
  promotion to ROADMAP/issues is the owner's call
- **Cabinet:** RIG — already canon (bible §4: Dragster-like, time-trial
  betting, ghost replays as the opposition)
- **Stack:** Phaser 4 · TypeScript · zero assets
- **Ships as:** `games/rig/` → https://rig.dunaway.io, entry `rig.js`

---

## 1. Pitch

A side-view drag race down a neon grid. One engine, five gears, and a
redline that will absolutely blow. The Dragster bloodline — launch,
shift, don't cook the motor — with a modern layer: three lanes to
thread (dodge the bumps, hunt the boost pads), ramps that launch, and
mid-air backflips and frontflips for style. Beat the clock, race the
ghost of your best run, land it flat.

## 2. Why this cabinet

- **RIG is already canon.** Bible §4 reserves the slot (Dragster-like;
  time-trial betting; ghost replays are the opposition — status:
  concept). This spec is the standalone realization; nothing in the
  bible changes.
- **Vaporwave is vector-native.** Grid horizons, a slit sun, wireframe
  chrome, pink on indigo — the entire aesthetic is line art and
  gradients. It is a palette direction, not an asset regime; zero
  assets holds.
- **The lanes already exist in the house vocabulary.** The bar moves on
  four depth lanes (bible §7, the Tapper homage); RIG borrows the same
  side-on depth-lane engine. Two cabinets, one trick.
- **The ghost is the replay system.** Bible §5: a replay is seed + log
  — so the ghost is not a bolted-on feature, it is the determinism
  contract wearing a chrome body. RIG ships the thing the bible
  promises.

## 3. The Run (core loop)

Countdown → launch → strip → ET + style at the line. A blown engine or
a bad landing is a DNF. Three strips ship, all open from day one (no
unlock gates — arcade honesty): the quarter (402 m), the half (805 m),
the mile (1,609 m), each with its own PB and ghost. `?seed=` practice
rides alongside.

## 4. Controls

| Action | Keyboard | Pad (`sv-embed`) |
|---|---|---|
| Throttle (hold) | Space | pad A, hold |
| Lane up / down | ↑ / ↓ (W / S) | joystick y |
| Shift down / shift up | ← / → | pad C / pad B |
| In air: rotate | ← backflip · → frontflip | pad C / pad B |

- **The shift keys are the flip keys** (decided): you cannot shift
  mid-air anyway, so one grammar covers both contexts.
- Lane input is ignored mid-air — the car is a projectile; commit to
  the line before you fly (decided).
- Exact `sv-embed` button IDs get pinned when `page.html` declares the
  pad; the mapping above is the intent.

## 5. The engine — the Dragster core

- **RPM is the game's true HUD:** 0–100%, a tach rendered as the
  centerpiece. Throttle pushes it up; the rate falls as the gear's
  speed span fills; drag and engine braking pull it down. There is no
  brake — throttle discipline and shift timing are the whole pedal
  box.
- **Five gears**, speed spans in mph (internal units are SI; mph is the
  display, per heritage):

| Gear | Span (mph) |
|---|---|
| 1 | 0–28 |
| 2 | 24–54 |
| 3 | 48–84 |
| 4 | 76–118 |
| 5 | 110–160 |

- **The sweet window.** Shifting at 88–96% RPM is a *perfect shift*: a
  +6 mph surge, a cyan flash, +100 style. Shifting low is a bog — RPM
  collapses into the dead zone, ~1 s of mush. Riding above 96% builds
  heat (the tach glows pink); 0.6 s cumulative in the red is a **blown
  engine** — the run ends where the motor died. The homage, kept.
- **The holeshot.** Gear 1 off the line has its own sweet spot; a
  full-throttle slam buys 0.4 s of wheelspin before grip. Launch
  timing is a skill, deterministically.

## 6. The strip

- Three lanes × strip length, generated in 50 m segments from
  `simStream` + seed; weights shift with distance into the strip and
  with strip tier.
- **Features:**
  - *Boost pad* — +12 mph, chevron flash, feeds the pad streak.
  - *Bump* — a grounded hit costs 10 mph, a 0.4 s wobble, and the
    streak. Never fatal (decided): RIG's failure states are the
    redline and the landing, not the road.
  - *Ramp* — launches; the arc scales with speed at contact.
  - *The fork* — bumps across two lanes, a pad in the third.
  - *The stack* — a pad placed to be hit immediately before a ramp:
    **boost into the jump** — the trick play, and the only way an arc
    fits a double flip.
- The strip always remains passable: generation guarantees at least one
  bump-free lane per 50 m segment (the fairness rule).

## 7. Air & flips

- Off a ramp the car is a projectile: rotation unlocks at ~240°/s (←
  backflip, → frontflip). A full 360 inside the arc is a flip: +250
  style, ×2 if boost-launched.
- Air is lane-blind — road hazards pass beneath — but the landing
  inherits the lane you left, bumps included. The greedy line lands on
  a pad; the punished line lands on a bump.
- **Landing tolerance:** within ±30° of level = clean, 85% of speed
  kept, streak lives, +50 style; 30–75° = hard landing, half speed,
  streak reset; beyond 75° = the bounce-out crash, DNF.

## 8. Camera & aesthetic — the vaporwave pass

- Side view; the car pinned center-left; three depth lanes (near, mid,
  far) with a vertical offset, a scale step, and a palette step per
  lane — the bar's trick, side-on. The road scrolls; the grid horizon
  and the slit sun hold still; a parallax skyline sits behind.
- **Palette:** indigo night `#14002E`, hot pink `#FF2D95`, cyan
  `#00E5FF`, sunset bands between. Scanlines and the CRT vignette are
  CSS overlays — cheap, no canvas cost.
- **The car is chrome wireframe** — manufactured = vector (ontology,
  bible §3). The driver is a paper-doll silhouette in the canopy, the
  one living thing on the strip, the same ≈15-byte grammar as the
  skier and the bar patrons.
- Boot chrome: attract mode is a ghost demo run; the seed is on
  screen.

## 9. Ghosts & scoring

- **ET is the headline** (drag-racing heritage); style is the second
  ledger.
- **Style ledger:** perfect shift +100 · flip +250 (×2 boost-launched)
  · pad streak +25 × n (cap ×10) · clean landing +50.
- **The ghost is your PB run's seed + log replayed** in the far lane,
  translucent chrome, from the same green light — bit-identical by
  construction, because it is the same sim. Mid-strip, the HUD shows
  the delta.
- Storage: `rig.et.qmile` / `rig.et.half` / `rig.et.mile` (times) and
  `rig.hiscore` (style, also posted via the `sv:score` handshake).
- **Betting-rig / bar integration:** deferred with SPACE_VECTOR
  (archive mode). The results manifest keeps the hooks — `et`,
  `style`, `engineBlown`, `perfectShifts`, `flips` — and the future
  manifest need is one field: `rig.mass` (a haul slows the strip —
  cargo mass is lander handling, the bible §6 trick, in a gearbox).

## 10. Audio — all synthesized

- **The tach you can hear:** dual oscillators (saw + sub) with pitch
  mapped to RPM and a harmonic buzz that grows with heat. Wind noise
  scales with speed. The shift is a clack; the perfect shift adds the
  chime — the dopamine spike.
- Boost whoosh; the ramp's pitch drop; the flip's air; the landing
  thud.
- **The blow is a vaporwave joke (decided):** the engine pitch
  collapses and the music slows, lowpasses, and reverbs out — *slowed
  + reverb* as the fail state, diegetic.
- Music: a four-chord synthwave pad (detuned saws into a lowpass), an
  LFO sidechain pump, bass locked to the grid. Synthesized, zero
  samples.

## 11. Determinism — the cartridge shape

- `mulberry32` ×2: `simStream` (strip rolls, wheelspin, outcomes) and
  `fxStream` (trails, shake, scanline flicker). Fixed 60 Hz; input log
  every session; a replay is seed + log; `?seed=` and replay export
  are public features (bible §4).
- Pure-sim modules (`engine.ts`, `air.ts`, `strip.ts`): no Phaser
  imports, no wall clock, injected RNG. View modules never touch the
  RNG. Ghost playback calls the same `step()` — never a replayed
  animation.

## 12. Folder plan (`games/rig/`)

| File | Job |
|---|---|
| `config.ts` | gearing, spans, palette, feature weights |
| `controls.ts` | keyboard + `svPad` → one input-frame shape |
| `engine.ts` | RPM, heat, shifts, wheelspin — pure |
| `strip.ts` | lane/feature generation from `simStream` |
| `car.ts` | wireframe render, poses, lane tween |
| `air.ts` | ballistics, rotation, landing rules — pure |
| `ghost.ts` | seed + log playback |
| `hud.ts` | the tach, ET, the delta, style |
| `fx.ts` | trails, shake, sparks (`fxStream`) |
| `sound.ts` | the engine voice, music, the blow |
| `page.html` / `page.d.ts` | HUD fragment + page bridge types |
| `tsconfig.json`, `sv-core.ts`, `phaser4.min.js` | the house set |
| `rig.ts` | the entry scene (`entry: 'rig.js'`) |

## 13. Ship checklist

1. One row in `GAMES` (`tools/games.mjs`): `games/rig` · "RIG" ·
   remote `rig` · `rig-web` · https://rig.dunaway.io · `rig.js` ·
   "Hold the redline, thread the boost pads, stick the landing — RIG,
   a vaporwave dragster time trial. A free browser arcade game. No
   ads, no accounts."
2. Build, deploy "live, unlisted"; the site tile cell is uncommented
   only when code-locked (the README ritual).
3. Cloudflare hostname `rig`; `og.png` captured from the live build
   (self-made, CC-BY-SA-4.0, `LICENSE.ASSETS`).

## 14. Open questions (owner rulings wanted)

1. **Lane count** — three (proposed, readability) vs four (bar parity)?
2. **Throttle** — hold to burn (proposed: the button is the
   discipline) or default-on with a brake added?
3. **Daily seed** — a date-derived seed of the day, post-v1?
4. **The name** — RIG is the bible's own working title; keep it?

## 15. Milestones

- **M1 — the Dragster core:** engine, tach, dead-straight strip, the
  blow. Exit: shifting already feels like something.
- **M2 — the road:** lanes, pads, bumps, the fork.
- **M3 — the air:** ramps, rotation, flips, landing rules.
- **M4 — the rival:** ghost, PBs, `?seed=`.
- **M5 — the vaporwave pass:** palette, parallax, audio, boot chrome.
  Ship.

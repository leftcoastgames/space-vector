# SOLAR SYSTEM — the diegetic site interface

**Design doc, ratified 2026-11-29.** The hub replaces the flat landing page as the front
door of dunaway.io: a small solar system the player flies through with platinumbelt
physics, one planet per shipped game, a station for Numero and ship customization,
presence ghosts of other visitors, and a self-hosted IRC chat. This document is the
law; implementation notes go in code comments, changes go through this file.

---

## 1. Vision

The player flies a vector ship through a small solar system. Each planet is one game;
flying over a planet and pressing FIRE runs that game in a viewport that takes over the
window while IRC chat stays live. Everything else on the site is presence: other
players' ships in orbit, their trails, NOW PLAYING lists per planet, daily high scores
on each planet. No synced multiplayer — ghosts only, non-physical.

## 2. Prototype search — verdict

The remembered prototype (solar-system hub + IRC) was searched for exhaustively on
2026-11-29 and **does not exist on this machine, its repos' histories, VS Code local
history, the Cline session logs, or the server**. Built from scratch per this doc.

## 3. Topology

| URL | Content | System slot |
|---|---|---|
| `dunaway.io/` | **the hub** (this project) | — |
| `pdef.dunaway.io` | point defense | **planet 3** — hosts the moon, the customization station |
| `rego.dunaway.io` | regolith — **coming soon** | **planet 4** — hosts the numero station |
| `phix.dunaway.io` | phix | **planet 5** |
| `hist.dunaway.io` | hivestrike — **coming soon** | **planet 6** |
| `lunp.dunaway.io` | perilune | **moon of planet 3** |
| — | platinumbelt | **the asteroid belt**, between planets 4 and 5 |
| `bj21.dunaway.io` | numero (the numero station's game, new tab) | station orbiting planet 4 |
| `irc.dunaway.io` | ergo websocket listener | — |

Slots 1, 2, 7 and 8 are ghost planets ("????") awaiting games. Planets 1 and 2 are
rocky, 5-8 gaseous. `tools/games.mjs` + the hub's body table are the source of truth
for local dir → route → slot.

## 4. World model

- **Map**: unbounded-feeling flight on a **play disc** — fly past the boundary
  radius (`TORUS = 1.5·R_max`, the minimap's rim) and you re-enter at the exact
  antipode, same radius, opposite side. Distances and bearings on the disc are true.
- **The eight slots**: planets at orbital periods of **1, 2, 3, 4, 6, 8, 12 and 24
  hours**, UTC-locked: `orbitR = R_max·(T/24h)^{2/3}` and
  `μ_sun = ω_24h²·R_max³`, so every prescribed UTC orbit is exactly a free orbit under
  real gravity — and every body's `ω` is **derived Kepler-style** (`ω = √(μ_parent/r³)`:
  sun for planets/belt, parent planet for the moon and stations) rather than tabulated,
  so the kinematics can never drift from the gravity model (the identity with `2π/T` is
  exact by the anchor). The **inner four are rocky, the outer four are gaseous**. Absolute
  speeds are low (planet 8 circles at ~1.4 px/s): the system is slow and majestic;
  the ship is the fast thing on the map.
- **Ghost planets**: the four unclaimed slots are named "????" with seeded random
  colors and no games — the system reads as fully populated.
- **SOI discipline**: no planet's SOI ever intersects another's. The constraint is
  adjacent-only (nested circular orbits make it transitive), solved as
  1000/430/**785/370**/600/700/1400/3000 px; `orbitstest` K7 sweeps a full 24 h to prove
  it (tightest pair: planet 3/4 — 8 px at conjunction). Planet 4's 370 exists to hold
  numero's whole dock band (240+88 = 328) inside it (K13). Wells stay soft:
  `μ_p = 100·r_p²`.
- **Not every game is a planet.**
  - **PERILUNE is a MOON of planet 3** (orbit 545, SOI 200 nested inside the
    planet's 785; `soiAt` resolves nesting by nearest containing body;
    `bodyPos`/`bodyVel` compose the parent frame). The moon rides the OUTER part of
    the planet's SOI — the customization station sits inside it — and it is denser than the
    `100·r²` convention (`200·r²`) so its well dominates planet 3's tides and the
    landing orbit holds.
  - **PLATINUM BELT is the asteroid belt**: a PLACE between planets 4 and 5 (annulus
    7060–7800, clear of both SOIs). Inside it at low relative velocity to the local
    rocks' Kepler drift, the prompt offers a round; fast travel aims at the nearest
    point of the donut (a per-trip virtual target riding its own Kepler orbit) and
    arrives speed matched; while a round is open the ship rides the local circular
    speed so it never drifts out. The rocks are Platinum-Belt-style jagged outlines
    with **no collisions or other physics**.
  - **POINT DEFENSE** is planet 3; **PHIX** is planet 5; **REGOLITH** (planet 4) and
    **HIVESTRIKE** (planet 6) say COMING SOON and are not wired for play yet.
- **Two space stations**, both massless (μ 0, SOI 0 — they dock, they do not pull):
  **CUSTOMIZATION** (callsign + ship color, half-size frame) orbits planet 3 at
  240 (the inner part of its SOI, below the moon's SOI band at 345); **NUMERO**
  (the Numero game link) orbits planet 4 at 240. Each station's whole
  dock band (orbit + r + 40) stays inside its parent's SOI (K13) — parked on the
  outward face you are still inside the frame that governs your gravity. Both are
  **tidally locked** (their art rotates at the orbital rate, one face to the
  planet). Docking is **rigid**: the ship pins to a recorded pixel in the
  station's local frame and rotates with it; its *reported* velocity is the
  local circular orbit at its own radius (station-keeping), so the predicted
  path stays a clean ring inside the SOI and undocking continues on it.
  **NUMERO launches its window immediately on interaction** — it has no
  customization features, so SPACE/TAP docks you and opens the game link.
- **The comet**: purely visual — a Kepler ellipse (a 9000, e 0.82, ~6.3 h) swept
  honestly (Newton on the eccentric anomaly), drawn as a white ball with an
  anti-sunward tail that grows as it nears the sun. No SOI, no menu row, no minimap
  blip.
- **UTC lock**: every body's angle is `θ_i(t) = θ0_i + ω_i·(t − t0)`, evaluated from
  wall clock every frame — all clients see the same sky, reloads never desync, and
  server + client agree by construction.
- **The position saver**: bodies are pure UTC ephemerides; the ship is integrated —
  and the two only agree while frames run. So any frame gap (a backgrounded tab, an
  open game scene) reconciles the ship through a **park snapshot**: its position is
  frozen in its current frame (SOI body, or the sun for deep space) as a circular
  ride at the snapshot radius, in the ship's own orbit sense, advancing at the
  Kepler rate — derived, never integrated, O(1) for any gap length. A parked ship
  can only wake inside the frame it parked in (a nested SOI may sweep over it;
  patched conics takes over) — **never in deep space**. Game scenes park the ship
  for their whole session (this replaces the belt-play velocity hold); docking to a
  station is still the rigid pixel+rotation lock; hands-off free flight keeps the
  per-frame tidal lock.
- **No collisions anywhere.** Nothing is solid. Gravity is the only interaction;
  docking is a velocity lock (§7).
- **Spawn**: a random spot on the **customization station's own orbit** around planet 3
  (radius 240 — below the moon's SOI band, which starts at 345, so the orbit is
  permanently stable), phased so the station is within ~450 px — on screen at rest
  zoom from frame one. Exact circular speed around the planet: hands-off it holds
  forever.
- **Sun**: visual overhaul (§10) — a harsh, unstable lens flare that swamps the
  camera and dims the stars when it is on screen.

## 5. Flight model (platinumbelt-identical constants)

State `{x, y, vx, vy, angle, av, spool}`; per frame, `dt` clamped <= 0.05:

| Control | Effect | Constant |
|---|---|---|
| W/A/S/D | screen-relative RCS | `115 px/s^2` |
| Q / E | rotate | `+-5 rad/s^2`, clamped `+-3.4 rad/s` |
| Shift (or ENG pad) | main engine, spool-jerk | `253 px/s^2` at spool 1, spool rate up 2.2 / down 5.0 |
| T (with a target selected) | MATCH SPEED — burn onto the target's composed velocity; completes at relv < 6 px/s; any input cancels | servo = fast travel's |
| idle | no auto-brake — the hub is pure Newtonian; stopping means flipping and burning, or MATCH SPEED against a target |
| Space / click / tap | FIRE (interact / ping) | sections 6, 9 |

Touch mirrors platinumbelt's drag-joystick + ENG model (section 12).

## 6. Gravity — patched conics

- Sun: `mu_sun` from the 24 h slot (section 4). Weak enough that a lazy pilot
  drifts sunward slowly; a proximity alert (SOLAR PROXIMITY) fires near the sun —
  no death, and no auto-eject assist (that idea was cancelled: gravity there is
  gentle and the uniform-sphere interior removes the singularity).
- Planets: two-body `mu_p = 100·r_p²` inside a solved SOI (section 4 — no two
  planets' SOIs touch). Wells are soft on purpose: gravity at the target orbit sits
  an order of magnitude under the RCS (115 px/s²), so a thrusters-only capture can
  hold and recover instead of lucking through a tolerance window.
  **Satellites nest**: the moon's SOI sits inside planet 3's; `soiAt` answers the
  nearest containing body, and inside an SOI the ship integrates that body's gravity
  inertially (inherits orbital velocity on entry, so real captures and slingshots
  happen) **plus the parent's pull evaluated at the satellite** — the frame
  acceleration; without it a moon landing orbit slings out within a single pass.
  Leapfrog split (half kick, drift, half kick) — symmetric, so bound
  orbits do not spiral.
  **Stations and the belt are massless** — they dock and host, they do not pull.
- Camera: centers on the ship every frame and zooms out mildly with speed, drawing
  fading gravity-well rings while an SOI governs gravity. (The ratified
  "inside an SOI it targets the planet" was never built — ship-centered follow won;
  amend here if that ever changes.)

## 7. Docking

- **Two dock rules.** **Stations: kinetic** — speed-matched and close: prompt within 60 px
  of the hull at relative speed < 60, dock within 40 px at relative speed < 15 (the prompt
  band encloses the dock band). **Planets and moons no longer dock at all** — capture shows
  the prompt and FIRE plays their game; T is never a planet-dock.
- **MATCH SPEED is local**: only bodies inside your current SOI, excluding the SOI's
  origin body — from planet 3's SOI you can match Perilune or the customization station,
  but no other planet; in deep space there is nothing to match.
- Prompt: `SPACE / CLICK / TAP — <NAME>`.
- Docked when the player presses **T** in the dock state — or FIRE inside a station's
  prompt band: the ship **rigidly pins** to a recorded pixel in the station's LOCAL
  frame and rotates with it (stations are tidally locked, so the ship turns at the
  orbital rate — a real docked spacecraft). Its *reported* velocity is the local
  circular orbit at its own radius (station-keeping): the predicted path stays a clean
  ring inside the parent's SOI and undocking continues on it. Floating text
  **`DOCKED — <NAME>`** rises from the ship and fades (~1.5 s). The dock is explicit —
  nothing auto-sticks.
- **Station exception**: FIRE inside the station's prompt band docks you (locks the
  offset, same as T) and opens the station panel in one action — docking is the price
  of admission to the customization menu. BACK TO FLIGHT closes the panel; the dock
  persists until thrust.
- While docked, FIRE opens the game (station: the customization panel). Any thrust
  undocks, leaving at the body's velocity (you leave in orbit).

## 8. Fast travel (ESC menu)

- ESC lists planets + stations in orbital order (inner top), NAME ROWS ONLY —
  DAILY/YOU live on the planet board beside the selected planet, NOW PLAYING
  awaits hubd, and the distance/ETA estimates were removed (the menu is a map,
  not a planner). Unclaimed ("????") and unfinished planets wear COMING SOON —
  navigable, not playable. Selecting brackets the (moving) target and offers
  **FAST TRAVEL**. Arrows + Enter also navigate the rows; flight keys stay live
  while the menu is open.
- **The cadence** (executable spec, `fasttraveltest.mjs` F1-F16) — five phases, one
  commit each, in order: **burn** (main engine, nose steered so the *velocity vector*
  rides at the insertion point's lead position — the point on the near side of the
  target at its landing-orbit altitude, aimed where it will be on arrival); **flip**
  (engine DARK, rotate to retrograde — a real ~1.7 s turn-around); **brake** (main
  engine, retrograde only, inside a tight cone, until nearly speed matched to the
  target body); **zero** (thrusters only: null the residual relative speed — the dive
  drift, nearly radial); **circularize** (thrusters only: prograde onto a near-circular
  orbit at `b.lowOrbit`; the massless station walks into its dock band instead).
  The main engine never fires on a velocity servo, and nothing after the brake ever
  touches the main engine again; the RCS never fires before the brake releases.
- **The flip is algebra, not simulation** — the energy form of the stopping distance,
  exact for a radial constant-thrust dive, one line for any geometry:
  trip the flip when `h − safeDive ≤ [ (v_rel² − V_MATCH²)/2 + μ·(1/arrive − 1/d) ] /
  MAIN_ACC + v_rel·T_LEAD`. `v_rel` is the speed relative to the target body (its own
  orbital velocity subtracted), `MAIN_ACC` is the ship's thrust-to-weight, the `μ` term
  is the kinetic energy gained falling into the well (`b.mu`), and `T_LEAD = T_TURN +
  1/SPOOL_UP + 1/SPOOL_DOWN` is the coast through the dark turn plus both spool
  integrals: the ramp the brake pays on re-ignition AND the ~0.2 s of fading prograde
  thrust the ship still gets while the spool decays through the flip. An aim gate
  (impact parameter `d·|v_t|/v` within 2.5× the ring, or lateral ≤ 40 px/s absolute)
  holds a gross miss until the burn's **vector-form cross-track nuller** converges —
  the off-axis thrust is exactly what cancels the lateral velocity with time constant
  `NULL_T = 2 s` (d(v_lat)/dt = −v_lat/NULL_T, speed-independent — an angular lead of
  any gain crawls at τ = v/(A·k) once the ship is at speed); at the safe floor the
  flip fires regardless — late beats never.
- **The brake is a pure attitude burn**: nose retrograde of the relative velocity,
  engine lit only inside `BRAKE_CONE` (±0.55 rad — the old velocity servo fired through
  87° of error and spun), heading latched below `V_LATCH` (250 px/s — a shrinking
  vector's direction is noise). Release at `V_MATCH` (20 px/s): nearly speed matched,
  and done with the main engine for the trip. A hysteretic coast guard (cut at
  `COAST_BAND`, re-ignite at zero slack) glides an early flip down to the ring without
  flickering; a **go-around latch** arrests a dive that would have been committed
  unaimed (main-engine servo to zero relative velocity, minDv 80 — near the arrest the
  correction direction is noise), then the thrusters walk the ship in.
- **Arrival**: planets — release at/around the insertion radius (dips ≤ `SAFE_DIVE`
  are fine), thrusters null the residue, then the RCS walk puts the ship on a prograde
  circular orbit at `b.lowOrbit` (220-280) inside the near-circular completion band
  (±15 px / ±10 px/s), typically 2-4 s and 2-7 pulses; station — massless, so the RCS
  approach walks it into the dock band matched, one T press from docking.
- **Discipline (F5/F16)**: zero RCS frames in burn/flip/brake, zero main frames in
  flip/zero/circularize, exactly one flip in order, one brake ignition on nominal legs,
  flip ≤ 2.5 s, zero ≤ 3 s, circularize ≤ 10 s.
- **Overshoot re-target**: if the ship passes the insertion radius with the dive
  already arrested (`h < 0`, closing < 40 px/s) but still skimming fast (> 80 px/s —
  mostly tangential), or recedes past the body, the brake hands to the thruster
  endgame immediately: **the nearest spot on the target orbit becomes the target** —
  zero nulls the residue and the radial walk settles onto the ring. Chasing the
  original point with the main engine wrapped the body nose-first into the rotating
  retro vector — the oscillation race. Hard closing dives (≥ 40 px/s closing) and hot
  states (> 300 px/s) stay on the main engine; the RCS cannot absorb those safely.
- **Close hops burn main**: engaging fast travel from another planet's orbit (relative
  speed 40-60 px/s, crossing) is latch-gated — the slow unaimed handoff to the
  thrusters only fires after a go-around arrest, never at engagement. Without the
  gate, close hops skipped burn/flip/brake entirely and crawled on RCS. The burn
  phase is always main-engine; its cross-track lead nulls a slow crossing in under a
  second, then the normal flip algebra takes over.
- Runs against full gravity (SOI handoffs included); the flip algebra re-evaluates
  every frame and corrects itself, and the brake re-runs the same line as the coast
  guard. **Movement input cancels instantly** (`AUTOPILOT OFF`); ESC / FIRE / R do not.
- Fast travel is NOT torus-aware: the plain delta always crosses the system center,
  never the seam. **Compute: the whole autopilot is algebra** — p99 ≤ 0.05 ms per
  frame, ~0.2 µs average (the old predictor cost 200 µs/frame and stalled the hub);
  30 simultaneous ghosts cost ~10 ms per minute of flight. Nominal trips run 8-21 s;
  odd-start recoveries (a hot cancel re-target) may detour through the go-around and
  take up to ~2 min — always safe, always ending on the ring.

## 9. Radar ping

- Key `R` (pad: PING), same sound effect as platinumbelt (`sound.ts` ping), no gameplay
  purpose — pure cool.
- Visual: an expanding circular sweep from the ship; planets, the station, and ghost
  ships swept by the front get the platinum-belt treatment — the object's OWN LINES
  shimmer (strokes lerp toward the accent, width +1, bright at the hit, decaying over
  1.25 s with a fast flutter). No highlight circles, no label glow (cancelled).

## 10. Planet and station visuals (vector generators, deterministic)

- **Ghost planets** ("????"): seeded random two-tone palettes (golden-angle hue
  walk) through the same rocky/gas generators — the system reads fully populated.
- **The sun**: an unstable, harsh lens flare — white-hot core, sharp contrast
  rings, noise-jittered radial spikes, an anamorphic streak. When it swamps the
  camera (near the view center) a sensor wash bleeds over the frame and the
  **stars dim** by the same factor (`sunSwamp`).
- **The belt**: 260 deterministic jagged rock outlines + 500 dust motes on
  individual Kepler orbits, culled to the view, baked to shared shape sprites —
  Platinum Belt's look with none of its physics. The minimap draws the annulus
  as a faint band.
- **The comet**: baked gradient kit — a glowing white-blue core, an icy coma,
  three fanned teardrop tail streaks and a dozen drifting motes; length ∝ 1/d —
  grows near the sun. Purely visual; ≤ 18 additive quads, culled off-screen.

Two generators, seeded by `hash(game id)` so every client renders identical planets
with zero assets. Two colors per planet, taken from the game's own palette:

| Body | Generator | Base | Accent |
|---|---|---|---|
| perilune (1, rocky) | rocky | `#9fdcff` pale ice | `#ffffff` |
| platinumbelt (2, rocky) | rocky | `#00ffcc` | `#ff8800` |
| pointdefense (3, gas) | gas giant | `#66ffff` | `#ffff66` |
| phix (4, gas) | gas giant | `#ff00ff` | `#ff5500` |
| station | ring-station (wheel + spokes + bay) | `#34d399` | `#ffffff` |

- **Rocky**: noise-displaced limb at ±1.5% (texture, not lumps — the dark edge is
  stroked along the actual silhouette polygon), 8-20 craters with sun-lit rims and
  dark floors, all fully on the disc, 2-3 maria blotches. Reads as the moon, drawn
  as a circle.
- **Gas giant**: a base disc under everything; 7-12 bands in the two colors whose
  wavy, slowly drifting boundaries (~0.1 Hz, same seed everywhere) are SHARED between
  neighbours and clipped per-column onto the disc, so bands tile edge-to-edge and the
  rim is the exact circle — no transparent slivers at the poles, no lens gaps at the
  limb. 1-2 oval storms, kept on the disc; limb darkening. Reads as Jupiter/Uranus.
- Inner half rocky, outer half gas giants (N=4, so 2 + 2). Each game's two colors are
  sampled from its own code (table above is the initial audit; re-audit on reskin).
- Labels (scale-free): the name survives far zoom; a `DOCKED` sub-label rides
  the docked station. DAILY/YOU live on the scale-free planet BOARD that flanks
  the selected planet; NOW PLAYING names await hubd. Details fade with distance.

## 11. Game overlay

- FIRE on a planet opens a full-window **same-origin iframe** (`/lunp/`, `/cola/`,
  `/pdef/`, `/phix/` reverse-proxied by the hub's nginx onto the game containers), over
  the live canvas — IRC and presence keep running underneath.
- **Pause injection (implemented)**: the hub posts `postMessage({type:'sv:pause'})` /
  `sv:resume`; a shim in each game's `index.html` calls `game.loop.sleep()/wake()` and
  pauses the running scenes **via their ScenePlugin** — `s.scene.pause()` per scene:
  a Phaser Scene object has no `.pause()` of its own (that was the `s.pause is not a
  function` trap). Each game exposes its Phaser instance as `window.svGame` at boot.
  The shim also **suspends the game's raw AudioContext** on pause and resumes it on
  return — a sleeping loop stops *triggering* sounds but sustained beds (Phix rumble,
  engine hum) keep sounding, which made "is it paused?" impossible to tell. Phaser's
  own `sound.suspend/resume` are gated by its gesture lock (an iframe may never see
  one), so the shim drives `svGame.sound.context` directly; the hub's FIRE gesture
  reaches the same-origin frame's context.
  ESC inside the overlay toggles the GAME'S OWN pause menu (v7): the hub listens on
  BOTH windows (a focused iframe swallows the parent's keydown), swallows ESC before
  the game sees it, and forwards `sv:pausemenu` / `sv:resume` into the frame. There is
  no parked-in-hub state anymore: the overlay stays open, the frame renders the menu
  centered on the game view, and QUIT (a menu button) is the only way out
  (`sv:quit` -> the hub tears the frame down). The hub's PAUS system button forwards
  the same way; the frame reports `sv:paused` so the badge and the button's lit state
  always agree.
- **The pause menu (implemented, v7)**: the contract renders `#sv-pause` INSIDE
  `[data-sv-root]` — centered on the game view, standalone and hosted alike. It
  hosts the Settings contract's first tenants: a **VOLUME** knob on every game and a
  **MUSIC** knob where the page declares `data-sv-music` (PeriLune). Knobs persist
  `sv.vol.master` / `sv.vol.music` and feed the page's `window.svVolume` adapter
  (each sound manager scales its master gain; PeriLune maps music to its music
  bus). Buttons: **BACK** (resume) and **QUIT**. ESC toggles the menu (never
  quits); visibilitychange-to-hidden pauses with the menu up, so coming back from a
  screen-off shows the menu instead of a game that ran unseen; a screen Wake Lock is
  held while a game runs. Phaser's hard-coded `sound.pauseOnBlur` is disabled by the
  contract — a hosted frame loses window focus to every hub system button and must
  not go silent (the hub also refocuses the frame after system-button taps).
- **Embed sizing**: Phix relaxes its standalone 800px wrapper cap when
  `window.parent !== window` (`html.sv-embed`), so its 4:3 FIT canvas fills the
  overlay frame (the hub bar is the only reservation; coarse-pointer pads get their
  own tighter bound). Other games have no DOM cap.
- **Scores (client half implemented)**: game-over paths post
  `parent.postMessage({type:'sv:score', score})` to the hub (guarded by
  `window.parent !== window`) — exactly ONCE per run, only when the run beat
  the stored best (no mid-play checkpoints: wave clears / lap-WON screens are
  milestones, not the end of play). The hub rejects a post that would LOWER
  the stored best (games persist their own key first — same origin — so the
  hub's write is the idempotent second half), then records it in the personal
  history and toasts `SCORE POSTED`. The ESC menu shows `YOU <best>`
  (same-origin read of each game's own key:
  `lpHighScore`, `collisteroidsHighScore`, `pdHighScore`, `phixHighScore`). The
  `DAILY <server daily high>` half lands with `hubd` (phase 3). Dev serving:
  **every** local server aliases the live nginx routes from one table
  (`tools/routes.mjs`, read from the staged `deploy/hub/system.js` +
  `games.mjs remoteOf`): `tools/devserver.mjs` (what `serve.sh` runs) and
  `tools/hub-devkit/serve.mjs` both map `/lunp/` -> deploy/lunarpatrol,
  `/cola/` -> platinumbelt, `/pdef/` -> pointdefense, `/phix/` -> phix. A naive
  static server over `deploy/` 404s every route whose folder name differs from its
  hubPath — only Phix loads (its names coincide) — that asymmetry was the "three
  games don't load" report.
- Scores: game-over paths `postMessage({type:'sv:score', score})` to hub to `hubd`.
  Personal bests also read the existing localStorage keys. Planets show
  `DAILY <server daily high> / YOU <personal best>`.
- **Numero**: the station's FIRE opens `bj21.dunaway.io` in a new tab (cross-origin;
  multiplayer upgrade is out of scope for now). Embedding + pause there is phase-5
  material. Ship customization (section 15) lives on the station too — hub-side panel.

### 11.1 The game embed contract, v7

One file — `tools/embed/sv-embed.js` — stamped **byte-identical** into every game's
deploy folder **and the hub** by `tools/build.mjs` (embedtest verifies the copies).
A page includes it from `<head>` and declares geometry, buttons and hints with data
attributes; no bespoke caps, shims or hand constants per game (that era produced:
only-phix-loads routing, HUD rows clipped by the hub bar, an 800 px canvas in a
1080 p frame, and a pause that could not silence Platinum Belt's private AudioContext).

**v7.1 (2026-12-12, the web-audit pass)**: `restructure()` mounts `#sv-main`
into the page's `<main>` when it has one — every page emits `<main>` now (axe's
landmark rules); the layout stays byte-identical because the same function's
`display: contents` pass already collapses ancestor wrappers. The contract
initializes at `interactive` (parser done) instead of `DOMContentLoaded`:
deferred scripts (phaser4.min.js, the module graph) execute before
DOMContentLoaded, so waiting for it left the first paint unarranged and
shifted the whole pad band into place after paint (game pages measured CLS
0.12–0.26 on throttled mobile). The viewport metas no longer lock zoom —
`touch-action: none` moved onto the game surface (`[data-sv-root]`, the hub's
`#game-container`) instead of the whole document (WCAG 1.4.4). The station
dialog and the ESC menu close with `visibility: hidden` so they leave the
a11y tree and tab order.

**v7.2 (2026-12-24, the source loop, #22)**: the pause menu gains a **SRC** row when
the page declares `data-sv-source` — the game's source URL on GitHub (`tools/page.mjs`
renders the repo-tree link per game; the hub declares its own). It opens in a new tab
(`target="_blank" rel="noopener"`, spoken aria-label) and keeps the ≤4-character button
law — the title carries the words. The repo's homepage links back to the arcade: the
player → code → profile loop runs both ways.

| Clause | Game declares | sv-embed.js provides |
|---|---|---|
| Layout | `data-sv-root data-sv-aspect="4/3"`, HUD rows `data-sv-hud` | the whole arcade is **4:3**: the root is sized to the largest 4:3 box inside the **safe area** (1% of the window per side) — converging on real overflow, re-fitting on body resize and twice after first paint (the observer watches `document.body`; `documentElement` never changes and `document.body` is null at head time — both bit us). v6 standard: TWO contract sets — the FRAME set (`#sv-title`, `#sv-status`, the page's `#sv-frame-extra` slot, `#sv-fs`, `#sv-pad-toggle`) and the GAME set (every `data-sv-hud` row) — placed **identically on every page, standalone or hosted**: pad OFF = the **letterbox** (SYSTEM top row, GAME bottom row, the game fills what is left, the widget overlaying its bottom-right corner); pad ON = SYSTEM in the **left** column/band-half above the joystick, GAME in the **right** column/band-half above the widget + tip + buttons. Phaser's refresh always follows a fresh `getParentBounds()` (plus next-frame and +120 ms re-fits) — a pad toggle can never leave a stale canvas. **Every game must expose `window.svGame`** or the re-fit silently skips it (regolith + hivestrike shipped without it — standardizetest caught them) |
| Boot | `<body data-sv-game="…">`, sets `window.gameLoaded` | polls and posts `sv:ready {game}`; posts `sv:fatal` only when a `[data-sv-fatal]` element is **marked** (`dataset.svFatal='1'` by `showFatalError`) — a loading label alone is not an error |
| Pause | `window.svGame` | `sv:pause`/`sv:resume`: loop sleep/wake, scenes via ScenePlugin, and **suspend/resume of every registered AudioContext** (`svGame.sound.context` + private ones in `window.svAudioContexts` — Platinum Belt registers its own; Phaser's manager is gesture-locked, the raw context follows the hub's gesture) |
| Scores | `window.svScore(n)` helper (direct posts keep working) | hub keeps a top-10 `YOU` history per game (`solar.scores.<id>`, seeded from the game's best) shown on the **planet board** — a scale-free DAILY/YOU panel beside the selected planet; `DAILY` fills with `hubd` (phase 3); the ESC menu meta is flight info only |
| Touch | `data-sv-buttons="id:LABEL[:KEY],…"` + `data-sv-touch-hint="…"` on `<body>` | the contract BUILDS the shared pad (v3): GENESIS grid — 3 across × 3 down, filled `1 2 5 / 3 4 6 / 7 8 9`, unused slots hidden; a declared `:KEY` is dispatched as real keydown/keyup while held (one button path serves keyboard games); the joystick quantizes to 8-way and dispatches BOTH WASD and arrows (`data-sv-keys="off"` opts out — the hub consumes the analog state); gamepad: left stick/d-pad = joystick, A/B/X/Y+LB/RB/LT/RT = buttons in order, right stick = `svPad.state().aim()`, Start = show/hide; `window.svPad.state()` → `{x, y, held(id), aim()}` identical standalone and embedded |
| ESC | never reaches the game: the hub captures it on both windows | open → pause+hide; **parked → chip arms (`ESC AGAIN TO END`, 4 s) → second ESC ends** — pause/arm/end/menu is keyboard-only |
| Focus | — | the hub focuses the frame on open **and** resume (no click to retake control) and reclaims it on pause |
| Boot watchdog | — | 15 s without `sv:ready` → `✕ FAILED TO LOAD` badge instead of a black frame |

**Dev routing**: both local servers (`tools/devserver.mjs` via serve.sh, and
`tools/hub-devkit/serve.mjs`) alias the hub routes through **one table**
(`tools/routes.mjs` -> `games.mjs remoteOf`), live-reloaded when the staged
`deploy/hub/system.js` changes; serve.sh runs under `node --watch` so server-code
edits apply themselves. A naive static server over `deploy/` 404s every game whose
folder name differs from its hubPath — only Phix loads (its names coincide).
Restart serve.sh after editing server code — a running process keeps its old
routing in memory.

**Contract tests**: `tools/hub-devkit/harness/embedtest.mjs` — every game × three
viewports (1280×800, 900×900, 430×860): ready handshake, maximal root box with zero
HUD clipping, pause suspends loop + all contexts, resume restores, keyboard delivery
after focus, svScore round-trip, byte-identical contract file (games + hub). The
later passes add: GENESIS fill-slot geometry per game, synthetic WASD+arrow dispatch
and release from a deflected joystick, touch tooltips, the PAD show/hide toggle
(touch default-on persisting across reload; desktop default-off revealing the side
columns — hub parity: ENG/FIRE/MATCH/PING), the hosted pure frame + HUD mirror, and
the canvas re-fit regression (boot pad-on → off → on must leave `canvas == root`
every step — the "small game" bug). scenecheck keeps the hub-side probes (overlay
open/close, prompt suppression, focus, ESC chain, boards).
**`standardizetest.mjs`** is the site-wide regression for the standard itself: every
game × {standalone, hosted} × {pad on, pad off} × {desktop, touch-portrait,
touch-landscape} must place the GAME and SYSTEM sets in the same surfaces, keep
canvas == root, and render hosted frames chrome-free.

## 12. Standard touch layout (overlay + hub flight)

Detection: `(pointer: coarse)` means touch; orientation by viewport aspect. The PAD
toggle (bottom-right corner, every device) reveals or hides the controls; the choice
persists in localStorage (`sv.pad: auto|on|off` — default auto = visible on touch
only) and is shared hub ↔ games (same origin). Gamepad input works while hidden.

```text
pad OFF (letterbox)           TOUCH portrait (pad on)      TOUCH / revealed landscape
+------------------------+    +----------------+           +------+ +--------------+
| TITLE RUNNING [FS][PAD]|    | game,          | width-fit | SYSTEM| | game,        |
+------------------------+    | TOP            |           | + joy | | height-fit,  |
| game fills what is     |    +----------------+           +------+ | centered     |
| left between the rows  |    | SYSTEM | GAME   |           | GAME, | +--------------+
| (4:3, height-bound)    |    | (left) | (right)|           | widget| | GAME, widget,|
+------------------------+    | joy    | tip+   |           | + joy | | tip, buttons |
| SCORE 0    HI 0    ▓▓▓ |    |        | btns   |           +------+ +--------------+
+------------------------+      band as a 2x2: [SYSTEM +    left column    right column
  justified: pieces spread     joy] over [GAME | btns]      [SYSTEM+joy] flank the game
  across the full width;                     the right column's
  two text rows, nothing else                group is v-centered
```

- **Two sets, one standard** (`sv-embed.js` v6 — the same file games embed): the
  GAME set (every `data-sv-hud` row) and the FRAME set (game title, the
  LOADING/RUNNING/PAUSED status, a `#sv-frame-extra` slot for the page's own frame
  controls, FULLSCREEN — a contract-provided `#sv-fs` on every page — and the PAD
  toggle), placed the SAME on every page: pad off = the letterbox (SYSTEM top row,
  GAME bottom row — the GAME row is **justified**, pieces spread across the full
  width, each kept together with itself); pad on = SYSTEM left above the joystick,
  GAME right above the widget + tip + buttons, where **every game-info piece gets
  its own row** (a row's children are forced to a stretched column), the whole
  [info + tooltip + buttons] group is **vertically centered** in the column, the
  set never shrinks below its content (nothing slides behind the buttons), and a
  bar track (the page marks it `data-sv-bar`) stretches to exactly the column
  width. Pad-off bars are a fixed 96px piece in every game, **one text row tall**
  (`1.5em`) in both modes — and the FILL is never styled by the contract (its
  inline % width is the game's data; styling the fill was the always-full-bar
  bug). The root is NEVER re-inserted by `arrange()` (moving it discards a
  hosted iframe — Chromium reloads it, which used to fire on orientation, pad
  and fullscreen changes). The game view wears the joystick's dotted line
  (`[data-sv-root]::after`). Standalone and hub-hosted are pixel-equivalent.
- **Toggle buttons** (`id:LABEL:KEY:toggle`, v7): PB's GRIP and Phix's SLOW flip a
  sticky state per tap; the synthetic key pulses down on engage and up on
  disengage (so keyboard-edge code toggles exactly once — reading `held()` for the
  same button TOO used to double-toggle), the button lights `.sv-on`, and games
  push the real state through `svPad.setToggle()` (a physical-keyboard flip or a
  saved preference); a hosted game's state reaches the hub's pad as `sv:toggle`.
  All button labels site-wide are ≤4 characters (MAP / HTML / FULL / EXIT / PAD /
  PAUS / QUIT / BACK / GO / SYNC / GRIP / MINE / ROTL / ROTR).
- **Per-pointer touch** (v7.1): every finger owns its own input state. The
  joystick is single-touch — while a finger drives the stick, further fingers are
  ignored (re-centering would jump the driver's vector). Buttons hold PER FINGER:
  a press captures its pointer and releases only when that finger lifts, so two
  fingers on FIRE and one lifting keeps FIRE held. Games with in-canvas gestures
  key their state by pointer id and route `wasCanceled` pointers to cleanup
  (PeriLune: the first touch to drag claims the drive gesture; a second finger's
  tap fires from its own record and can never clear the driver's gesture).
- **One shared pad module**: the hub includes it too; its flight consumes the analog
  `svPad` state + GENESIS button holds (ENG hold, FIRE/PING/MATCH edges).
  `data-sv-keys="off"` on the hub — no synthetic keys there, so the fast-travel menu
  arrows stay keyboard-only. One muscle-memory set site-wide; the toggle persists
  across hub and games (pad-on it lives in the left SYSTEM block; pad-off in the
  letterbox top row).
- **Genesis buttons**: each page declares `id:LABEL[:KEY]`; the grid fills
  `1 2 5 / 3 4 6 / 7 8 9` and unused slots stay hidden (2 buttons = one row of two,
  4 = a 2×2 block). A declared KEY is dispatched as a real keydown/keyup pair while
  the button is held — keyboard-only prompts (PRESS R…) gain a button path for free.
- **Joystick**: dynamic stick in its zone (portrait: bottom-left quadrant; landscape:
  left column). Quantized 8-way it dispatches synthetic keydown/keyup for WASD and
  arrows together — audited: every game ORs its movement schemes, so no double-count.
  Analog deflection stays available to bridged games via `svPad.state()`.
- **Gamepad**: left stick + d-pad = joystick (mirrored into the zone), A/B/X/Y +
  LB/RB/LT/RT = declared buttons in order, right stick = `aim()` (crosshair for
  PeriLune/Point Defense), Start = show/hide.
- **Touch-play tooltips**: pages declare `data-sv-touch-hint="TOUCH SCREEN TO FIRE"`
  — rendered above the buttons (Point Defense, PeriLune). Games whose only control
  was a canvas tap gained button paths: Point Defense reads START/FIRE holds (fire
  at the crosshair, which the right stick or last tap moves); PeriLune reads FIRE
  (fire at the reticle) and its START now actually works (v2 declared it; nothing
  read it); phix confirms START/GAME OVER/NEXT LEVEL with SPACE/ENTER.
- **Info block (`#sv-info`) + game widget (`#sv-slot`)**: the left/right mirror
  pair of standard regions. The info block holds the SYSTEM set; the hub's
  chrome rows (SOI • speed line, MAP, HTML and — while a
  game is open — the session group: game name, state, with QUIT riding the
  system grid,
  plus the parked-game chip) live in its `#sv-frame-extra` slot.
  The widget owns game visuals (the hub's minimap); pad-off it overlays the
  game area's bottom-right corner, so the minimap never moves.
- **Hosted games (`?svframe=1`)**: while the hub shows a game, the frame renders
  NO chrome of its own — both letterbox rows and the pad are gone, so the game
  canvas fills the whole 4:3 box. The hub **mirrors** the game's HUD rows into
  its own GAME set (clones with the frame's computed look AND layout; a
  MutationObserver per row keeps score/bars live), so the contract places them
  exactly like a standalone page's. The
  hub's pad BECOMES the game's pad: `svPad.declare()` adopts the game's own
  `data-sv-buttons` into the GENESIS grid, `svPad.forward()` mirrors every
  local joystick/button change and `svPad.remote()` applies it in the frame
  (held buttons synthesize their declared keys there, exactly like a local
  pad). END restores the flight pad and drops the mirror. **The host owns the
  mirror**: clones carry `data-mh-row` and live inside `#sv-hudmirror`, which
  dissolves into the letterbox row pad-off (`display: contents`) — the
  contract never re-parents a `data-mh-row` row (doing so orphans clones
  across pad toggles) and `unmirrorHud()` sweeps any stray clone from the
  set, so the HUD can neither get stuck after END nor stack duplicates. The
  lifecycle vectors are regression-tested (embedtest v4): pad toggles
  mid-game, pause → toggle → resume → END, and pause → toggle → END-while-
  paused must all leave the GAME set empty afterwards.
- **Hub chips → info block rows**: `{SOI} • {velocity}` (top of the block),
  MAP (opens the menu — rows and the button are tappable), HTML,
  FULLSCREEN. Hidden while a game is open: the flight rows (the scene is
  parked), the list (would abandon it) and the minimap.
- **Planet banner** (replaces the old full-screen SPACE / TAP overlay): copy ON the
  prompt body, constant screen size, tracks it — `Fire to customize your ship`
  (the url-less customization station only), `FIRE to PLAY {NAME}` (playable AND
  game-link stations like Numero), `{NAME} COMING SOON` (soon, named),
  `????` (concealed). Same in every context.
- **Stick re-center**: release always restores the resting center (the dynamic
  origin's inline left/top is cleared) — the ghost never parks at the last touch.
- Games' existing bespoke touch DOM stays deleted (Slice C); keyboard/mouse behavior
  is untouched on desktop unless the pad is revealed.

## 13. Presence (`hubd`)

- Node container (`server/hubd/`, `ws`), same flat `web` docker network.
- Clients heartbeat `{name, color, x, y, vx, vy, planet?, playing?}` at 1 Hz; server
  keeps a short ring buffer per client, broadcasts a sampled set (nearest 20 ships by
  position + everyone in your SOI) at 2 Hz. No physics, no authority, no persistence
  beyond the transient ring + score board. Non-physical ghosts only.
- Ghost rendering: phosphor wireframe in the owner's color, ~20 s fading trail;
  `playing` ghosts render in orbit around their planet with a `> <game>` tag.
- Daily scores per game (UTC day) + now-playing lists derive from heartbeats.

## 14. Ghost generator (testing, local + live)

`?ghosts=N` on the hub spawns N synthetic ships flying scripted Kepler orbits, random
fast-travel legs, and dock/undock cycles **through the same presence path as real
clients** (locally injected under `serve.sh` when `hubd` is not running; on the live
server via a `hubd` env flag so ghosts come from the real server). Used for the
"populated system" look, load checks, and ping-sweep testing.

## 15. Names and colors

- **Ghost planets** are named "????" until claimed by a game, with seeded random
  colors (golden-angle hue walk per seed — stable across boots, distinct per
  planet).
- **Default names**: MGS-villain pattern — adjective/noun + animal ("Decoy Octopus",
  "Revolver Ocelot"). Curated list in `hub/names.ts` (~120 x ~120, about 14k combos),
  no dupes live at once. Editable at the customization station.
- **Ship palette**: fixed phosphor set, ~12 colors, all >= 4.5:1 on `#050a10`, nothing
  dark or desaturated (cyan, magenta, lime, amber, orange, hot pink, red, electric
  blue, yellow, violet-white, mint, scarlet). Ship + trail + ghost + chat nick share
  it. Picker at the station.

## 16. IRC — self-hosted ergo, from the jump

- `ergochat/ergo` container on the `web` network; one **websocket listener**
  (`wss://irc.dunaway.io` through the tunnel; TLS terminates at Cloudflare); NickServ
  account registration on; ChanServ registration for `#dunaway`; history playback for
  newcomers; operator = the owner's NickServ account. Moderation = ChanServ
  kick/ban/quiet + persistent bans. Nothing hand-rolled.
- Client: self-hosted **Kiwi IRC** static container, pointed at the ergo websocket,
  auto-join `#dunaway`, nick pre-filled from the screenname. Docked, collapsible chat
  column on desktop; behind a CHAT button on touch.
- **Cloudflare (owner action)**: Zero Trust > Tunnels > existing tunnel > Public
  Hostnames: add `irc.dunaway.io` to the ergo ws listener port, and `dunaway.io` to
  `http://hub:80`. Everything else is deploy.sh work.

## 17. Fallback — simple list mode

AS BUILT (2026-12-04): the CSS list site is served at `/list/` (linked as **SIMPLE
LIST** in the hub corner), with `<noscript>` content and an automatic fallback on
JS boot error, runtime error, missing WebGL, `prefers-reduced-motion`, or the 15 s
boot watchdog — every fatal condition shows the reason for 2.5 s, then
`location.replace`s to the list. Nothing removes the list; the hub is additive,
and the old landing page stays up as the instant rollback (website_setup.md §9).

## 18. Repo layout and build

```text
hub/               index.html, page.d.ts, tsconfig.json
                   hub.ts (boot/orchestration), system.ts (Kepler/SOI/fast-travel, pure),
                   ship.ts (flight), render.ts (planets/sun/ghosts/labels), input.ts,
                   sound.ts (ping), names.ts, presence.ts, overlay.ts, pad.ts
server/hubd/       index.mjs (ws presence + scores), Dockerfile, compose fragment
tools/hub-devkit/  harnesses (section 20)
deploy/hub/        staged by tools/build.mjs like a game (served at / by hub-web;
                   locally /hub/ under devserver)
```

`npm run build` stages `deploy/hub/` like any game; `deploy.sh hub` rsyncs + runs its
compose. Game index.html shims are part of each game's sources.

## 19. Phases (each ends hand-playable)

| Phase | Ships | Gate |
|---|---|---|
| **1 — Sky** | flight + torus, auto-sized UTC Kepler system, planet/station generators, SOI gravity, spawn-in-orbit, dock prompt + DOCKED float, ESC list + fast travel, radar ping, simple-list fallback | owner flies it: "feels like cola", capture + fast travel + ping work |
| **2 — Games** | overlay + pause shim x4, shared touch pad (hub + each game), score posting, daily labels, station > Numero new tab, customization panel (names/colors) | play each game from its planet; pause/return; phone layout in both orientations |
| **3 — People** | `hubd` presence, ghost rendering + trails, ghost generator (local + live), ergo + Kiwi + chat panel | two browsers see each other; ghosts; chat; ping highlights ghosts |
| **4 — Ship** | deploy hub + hubd + ergo + kiwi, tunnel hostnames (`dunaway.io`, `irc.dunaway.io`), landing-page link | live at dunaway.io; fail-back works; solo + ghost modes verified live |

Status (2026-12-04): **Phase 1 — shipped** (the sky, gated). **Phase 2 —
shipped** (overlay + pause/visibility/focus/watchdog, shared pad, score posting
+ the YOU board, Numero tab, customization panel; DAILY awaits hubd). **Phase
3 — not started** (hubd/presence/IRC — the hub runs solo + synthetic ghosts
today). **Phase 4 — in progress**: the hub deploys with `./deploy.sh hub` into
a `hub-web` container that also serves `/list/` (the fallback); the live
go/no-go is the Cloudflare hostname flip `dunaway.io → http://hub-web:80`
(rollback = flip back to `http://site`).

## 20. Automated tests (`tools/hub-devkit/`, Node, pure-TS sim)

- Kepler: period of planet N = 24 h; `r_i`/`T_i` pairs satisfy Kepler's third law;
  UTC-lock determinism (same t, same angle on two instances).
- SOI: energy conservation across a boundary handoff; capture stability (10 min sim).
- Fast travel: for every planet + station — ends in a near-circular prograde orbit at
  the target radius (or the dock band, matched), trip < 30 s, no pass-through (F9);
  the cadence holds: symmetric halves (F10), stop at the insertion point (F8), the
  circularize is decisive (F12); the landing orbit is independent of the trip's
  starting state across the consistency matrix incl. perpendicular, receding,
  cancel-drift and deep-rest starts (F7); cancel is clean from every phase (F4/F15);
  results hold at 30-144 Hz and with hitchy frames (F11); the whole autopilot is
  algebra — p99 ≤ 0.05 ms per frame, 30 ghosts ≈ free (F13); a complete trip is
  probed in the real browser (scenecheck S9).
- Torus wrap: continuity of positions across the seam.
- Generators: same seed, identical geometry (golden digest); inner/outer rule.
- Spawn orbit: 10 min sim, radius drift < 1%.
- Names/colors: no dupes from the generator under 200 draws; palette contrast >= 4.5:1.
- Overlay/shim: headless smoke loads each game under the hub's iframe route; pause
  shim responds to `sv:pause` (devkit probe).

## 21. Decision log

| Decision | Ruling |
|---|---|
| prototype | not found anywhere; build from scratch (section 2) |
| map edges | torus wrap beyond the outermost orbit (owner) |
| collisions | none anywhere; gravity + docking only (owner) |
| spawn | stable low solar orbit, walk-away-safe (owner) |
| friction | DELETED — replaced by MATCH SPEED (click a target, press T); hub is pure Newtonian (owner, 2026-11-29 handfly) |
| orbits | circular, Kepler ratios, UTC-locked; outermost = 24 h (owner + design) |
| planets | inner half rocky / outer half gas giants, 2 colors from each game's palette; planets at 2x scale so the cola-size ship reads small (owner) |
| station | Numero (new tab) + customization menu (SHIP / CLOSE — stations are single-purpose); dockable; INNERMOST object, spawn rides its orbit (owner) |
| docking | matched-speed lock + rising `DOCKED — <NAME>` float (owner) |
| fast travel | REWRITTEN 2026-11-30, v3: burn (velocity vector at the lead insertion point) / DARK FLIP (~1.7 s, engine off) / retrograde brake (tight cone, latched, one ignition) / thruster zero / prograde circularize. The flip is the ENERGY FORM of the stopping distance — `h − safeDive ≤ [½(v_rel² − V_MATCH²) + μ(1/arrive − 1/d)]/MAIN_ACC + v_rel·T_LEAD` — one line, geometry-independent, with an aim gate (impact parameter ≤ 2.5× the ring) and a hysteretic coast guard + go-around latch for odd starts. The main engine never runs on a velocity servo (that was the arrival spin) and never fires after the brake. Whole autopilot algebra, p99 ≤ 0.05 ms/frame (owner) |
| fast travel arrival | planets: stop at the insertion radius (dip ≤ SAFE_DIVE), RCS onto a prograde circular orbit (±15 px / ±10 px/s completion); station: massless — releases hotter (≤ 200 px/s), the RCS approach walks it into the dock band matched (owner) |
| fast travel menu | arrows + Enter navigate rows; flight keys stay live while the menu is open (it never locks flight); MATCH SPEED removed from the menu (T key and the pad button still match) (owner) |
| station menu | opening the panel docks you to the station and locks flight input; BACK TO FLIGHT closes it, the dock persists until thrust (owner) |
| minimap | clickable: click a blip selects that body as the fast-travel/bracket target (owner) |
| stars | constant screen size across zooms; motion streaks along the velocity above ~300 px/s (owner) |
| text contrast | every DOM text >= 4.5:1 (WCAG AA) on its resolved background, audited by scenecheck S11; unreadable help/menu blurbs removed (owner) |
| phase 2 (2a+2b started) | game overlay: same-origin iframe per planet (hubPath routes, serve.mjs dev mirror), pause shim x4 (ScenePlugin pause/resume, window.svGame), ESC on both windows -> pause+hide+focus (END button tears down), sv:score -> YOU labels (DAILY awaits hubd), scenecheck S12-S15 (boot/pause/resume/score round-trip); shared pad (2b) next: hub pad module first, then platinumbelt/perilune/phix/pointdefense bridges (owner, 2026-12-01) |
| ping | radar ping in the hub, platinumbelt sound, highlight sweep (owner) |
| touch | standard hub-owned pad; portrait top/under, landscape sides, desktop none (owner) |
| presence | ghosts only, non-physical, nearest-20 sample (owner + design) |
| ghosts for testing | `?ghosts=N` locally and via hubd flag live (owner) |
| default names | MGS-villain pattern, adjective/noun + animal (owner) |
| ship colors | fixed phosphor palette only, dark-bg contrast (owner) |
| IRC | self-hosted ergo + self-hosted Kiwi from the start (owner) |
| fallback | SIMPLE LIST always available + auto-fallback (owner) |
| Numero multiplayer | out of scope (owner) |
| landing page | stays as `/list/` fallback; retirement deferred (owner) |
| match speed frame | planets measured from the sun's SOI; satellites from the SOI they live in — velocity composed via `parent` (owner) |
| fast travel arrival | planets: low-orbit insertion (r + 80); satellites: matched rest in the dock band (owner) |
| fast travel torus | NOT torus-aware: trips always cross the system center (owner) |
| docking | explicit T keypress inside the dock band — the auto-stick was deleted (owner) |
| ping key | R (P retired) |
| tutorial | right-side DOM control list (key in accent, action in body text), lines fade per first use, whole list auto-hides after 10 s; supersedes the per-input world-space glyphs (owner) |
| station hint | `PRESS ESC — FAST TRAVEL MENU` near the station until the menu is opened once (design) |
| spawn framing | REMOVED: spawn ~300 px behind the station, camera starts at rest zoom 0.7 and follows — the station is on screen from frame one (owner) |
| station mass | massless — mu = 0, soi = 0; it orbits the sun, it is not planet-sized (owner, handfly 3) |
| fast travel braking | all braking on the main engine (turn-and-burn); RCS only circularizes; flip measured to the arrival radius (owner, handfly 3) |
| autopilot cancel | movement input cancels instantly; ESC/FIRE/R are intentional and do not (owner, handfly 3) |
| planet size | half size (r 70-100); fast-travel target orbits HELD at the old low orbit (old r + 80 = 220-280) via `b.lowOrbit` — supersedes the 2x-scale ruling (owner, 2026-11-30 tuning) |
| planet wells | `mu = 100·r²` — player orbits at 1/4 speed while planets keep the 24 h UTC clock; soft wells the RCS can capture inside (owner, 2026-11-30 tuning) |
| docking rule | planets prompt+dock on CAPTURE (bound inside the SOI); the station stays kinetic — matched + close (owner, 2026-11-30) |
| embed contract v1 | one stamped `sv-embed.js` per game: layout (largest aspect box minus measured HUD — converges on real overflow, no hand constants), pause (loop + scenes + EVERY registered AudioContext — Phaser's manager is gesture-locked), sv:ready/sv:fatal handshake (fatal requires the game to MARK the element — a loading label is not an error), svScore, svPad bridge; dev servers share tools/routes.mjs (devserver via serve.sh runs it under `node --watch`; restart kills stale routing — the 8.9 h stale process was "only phix loads"); hub: frame focus on open+resume, LOADING/RUNNING/PAUSED/FAILED badge + 15 s watchdog, parked chip with ESC-again-to-END (pause/arm/end/menu = keyboard-only; fixed-sleep asserts batch under load — poll states, never sleep) (owner, 2026-12-01) |
| dev overlay routing + pause clarity | the hub's game routes (/lunp/ /cola/ /pdef/ /phix/) are aliased by EVERY local server through one table (`tools/routes.mjs` -> `games.mjs remoteOf`) — a naive static deploy/ root 404s the three games whose folder name differs from their hubPath, which is why "only phix loads" happened in dev. The pause shim suspends the game's RAW AudioContext (Phaser's manager is gesture-locked; iframe games may never unlock), so pause is audible: engine beds stop, and the hub shows RUNNING / PAUSED plus a persistent parked-game chip with its own END. Phix drops its standalone 800px wrapper cap when embedded (`html.sv-embed`) — FIT keeps 4:3, nothing stretches (owner, 2026-12-01) |
| arcade sizing (Platinum Belt) | the ship stays at its classic 12×7.5 (25×17 raster, density 2.65, ~350 mass); the half-size experiments were reverted — the smaller ship didn't play well. What permanently changed: ONE geometry table (`SHIP_PTS`/`SHIP_PIPS`/`RCS_PORTS` in bodies.ts) feeds both the physics raster and every ship visual (wireframe, pips, RCS ports, plume, whisker), and simtrace gates wireframe-vs-raster agreement (±1 px — suite fails on divergence), so the visual/hitbox split that made two shrinks invisible cannot recur. Asteroids +1.5× (35–46 / 22–31) on the 4:3 field (owner, 2026-12-03) |
| hub restructure nits (phase 2) | the menu is a SUBWAY MAP: planets in orbital order, satellites branching beneath their planet, the belt as a dashed stop between planets 4 and 5; the play field is a DISC — wrap = antipode (radial, velocity untouched; wrapDelta is plain subtraction); the orbit preview renders per-SOI (uniform frame rides the body — a circle reads as a circle; mixed-frame transfers draw the true world line) and phase-locks to apoapsis so captured previews never crawl; the sun is a screen-space roiling gradient-sprite mass (no vector lines) with ghost-chain lens flare, chromatic fringing and star dimming; the belt runs 260 rocks + 500 dust motes; satellites sit at moon-outer/station-inner inside planet 3's SOI; PLANETS AND MOONS NO LONGER DOCK — capture plays the game — and MATCH SPEED is restricted to bodies sharing your SOI, excluding the SOI's origin body; REFIT STATION renamed CUSTOMIZATION STATION (id `customization`) (owner, 2026-12-03) |
| system restructure (phase 2) | eight planets at 1/2/3/4/6/8/12/24 h periods (R_max 22000), inner rocky / outer gaseous; SOIs solved so no two ever intersect (adjacent-only constraint, K7 sweeps 24 h); PERILUNE is a MOON of planet 3 (nested SOI — bodyPos composes parents now); PLATINUM BELT is the asteroid BELT between planets 4 and 5, not a planet — fast travel aims at a per-trip virtual point on the annulus (beltTarget), arrival = matched to the local Kepler drift, and belt play holds the ship at local circular speed; REGOLITH/HIVESTRIKE are COMING SOON; two massless stations (REFIT on P3, NUMERO on P4); spawn = random planet-3 orbit at 690 with the refit station in view and the moon's SOI excluded; ghost planets named ???? with seeded random colors; visual comet (Kepler ellipse, anti-sun tail ∝ 1/d); the sun is a harsh unstable lens flare whose swamp factor dims the stars (owner, 2026-12-03) |
| restructure follow-through | EVERY omega is DERIVED (`ω = √(μ_parent/r³)` — planets from μ_sun, satellites from their planet; identical to the 24 h-anchored period table by construction); satellites reordered moon-outer/station-inner and respaced — perilune 545/SOI 200 (landing coast measured ≤ 128), planet 3's SOI 785, planet 4's 370 sized to hold numero's whole dock band (K13 containment gate); the fast-travel AIM GATE measures lateral velocity against the LEAD insertion point (a fast-orbiting target's lead arc reads as phantom vtan against its current position — it tripped the go-around from full range and turned station trips into 38 s thruster crawls); DOCKING IS STATION-KEEPING — a docked ship's velocity is the local circular orbit at its own radius, not the station's linear speed (the docked prediction used to pump straight out of the parent's SOI); the station approach walk's maxDv stays below velocityServo's 80 px/s main-engine branch (past it the servo outputs a main burn whose RCS is zero — the walk thrusted nothing and drifted thousands of px); F7's matrix now covers both stations from four orbit starts incl. ghost4; K13/K14 encode containment + docked-park coast (owner, 2026-12-04) |
| station art + tidal lock | customization station at HALF size (r 14 — art, dock and prompt bands all follow); its beehive lattice draws ON TOP of the truss with a lit fill (dark 30%-color read as holes behind the structure); numero is four thick-stroke doughnuts packed at 0.34r with the depth ramp FIXED — darken's keep is a multiplier toward black, so the old `i·0.26` ramp painted the front ring pure black on top (now `1 − i·0.26`: brightest/front-left on top, darkest/back-right behind); BOTH STATIONS + THE PLAYER are tidally locked: station art angle = orbital angle (one face to the planet; numero's row points radially), and a captured hands-off ship advances its nose by the orbit's own angular rate (tidalRate = (r×v)/|r|²) so its orientation stays fixed relative to the orbit — any input resumes normal control; K15 + scenecheck S17 encode it (owner, 2026-12-04) |
| stations polish | CUSTOMIZATION + NUMERO (no "STATION" suffix); numero interaction docks + LAUNCHES the game window immediately (no panel — it has no customization features; openStation is customization-only); the old "PRESS ESC" station tooltip deleted (the control list + the menu own that); DOCKING IS RIGID — the ship pins to a recorded pixel in the station's LOCAL frame and rotates with the tidally-locked station (S18 asserts relative pixel + relative angle constant); the hub hull's barrel pips deleted (platinumbelt keeps its own) (owner, 2026-12-04) |
| position saver | THE DESYNC FIX: bodies are UTC ephemerides, the ship is integrated — a backgrounded tab froze the ship while the sky ran on wall clock, stranding orbits in deep space. Any frame gap (> 0.12 s, catching heavy rAF throttling too) and every open game scene now reconcile through a PARK SNAPSHOT: circular ride at the snapshot radius around the current frame (SOI body or the sun), in the ship's own orbit sense, derived O(1) — never integrated, never deep space, nested-SOI wakes are live patched conics; replaces the belt-play velocity hold; docking stays the rigid station lock; K16 (10 min wake exact, 24 h containment, solar-park hold) + scenecheck S19 (60 s wall-clock jump, radius held to ±3 px); spawnPoint gains a 60 px station exclusion (a degenerate on-top spawn tripped the doorstep at t=0) (owner, 2026-12-04) |
| fast travel endgame (v3.1) | the brake releases nearly speed matched (V_MATCH 20) — or, past the insertion radius, hands to the thruster endgame the moment the dive is arrested (closing < 40, v > 80): **the nearest spot on the ring becomes the target** (overshoot re-target, kills the wrap race). The thruster walk (±260 px/s, hysteresis 28/14) is the deep-dive safety bound (260²/2·RCS ≈ 300 px of braking) — do not raise it without the matching D-term. The go-around latch runs arrests to completion (v ≤ 80 → thrusters, no aimed exit — the aimed/arrested toggle was a thrust race) and gates the slow-unaimed handoff so close-planet hops burn main from engagement. T_LEAD budgets BOTH spool integrals (up on brake re-ignition, down through the flip — unbudgeted, the brake bottomed inside planets). F4's manual-input probe is gravity-compensated (paired coast/thrust frames) (owner, 2026-12-01) |
| planet visuals | true circles: gas bands share boundaries and clip rim-exact over a base disc; rocky limb ±1.5%, silhouette-stroked, craters on-disc (owner, 2026-11-30) |
| overshoot fix | the flip is PREDICTED — `simulateBrake` flies the real brake forward (rotation, spool, gravity, SOI) and flips at the last safe moment with a turn-while-burning lead; the closed-form braking budget was incompatible with the rail-follower brake and dove every trip through the target (owner, 2026-11-30 handfly) |
| brake handoff | CLOSE and SLOW (inside `HANDOFF_ALT` at under `HANDOFF_VR`) — the brake brakes to a crawl just short of the body; a hot handoff sheds on the main inside the insert; the station hold pushes a deep dip back out (owner, 2026-11-30 handfly) |
| hub potato pass | the hub ships ONE code truth tuned for light hardware — measured (4x CPU + software GL, per-scene calibration probes): predictor rebuilt on ephemeris tables (one 12-body build ~24 trig per frame/step; parents pre-resolved, no BODIES.find in bodyPos) + ADAPTIVE STEP (deep space 2 s, wells 0.2 s, chord sag < 0.5 px) + a 6000 px ARC HORIZON replacing the 82.5 kpx escape line (30k+ dots at speed); sim p95 19 -> ~1 ms. Rigid art (rocky/gas/stations) baked to textures via generateTexture, placed as Images (rocky rims still face the sun via rotation; gas band-wave drift + storm wander static — the recorded concession); belt rocks/motes are shape sprites with Kepler params precomputed; bodies culled off-view; antialias OFF (measured, no visible aliasing in the dark art); the render loop PARKS while a game overlay covers the scene; DOM refs cached, HUD/prompt write-on-change, minimap + menu at 10 Hz. NO adaptive quality governor, no ?quality flags — constant for every machine. Gate: `tools/hub-devkit/harness/perftest.mjs --gate` — potato 30 fps floor everywhere (frame p95 <= 50 vsync-quantized), overlay must be parked. Potato: 19.5-25.6 -> 32.8-57.7 fps; baseline 43.6-59.6 -> 52.3-59.6 (owner, 2026-12-04) |
| ping shimmer | the hub ping now uses the platinum-belt vocabulary — the ring sweeps and the PASSED OBJECT'S OWN LINES light up (strokes lerp toward the accent, width +1.2, bright at the hit, decaying 1.25 s, fast flutter); highlight circles deleted (bodies + ghosts); hull lines light toward white. Fills never shimmer (lines, not a wash) (owner, 2026-12-04) |
| hub front door + fallback | dunaway.io serves the hub; the plain CSS site moves to /list/ (SIMPLE LIST + noscript + the automatic fallback target). hub-web (nginx:alpine) mounts the hub files, its conf.d server block (hub/nginx.conf — same-origin game-route proxying for the overlay iframes), and the site at /srv/list; deploy.sh hub rsyncs both and smoke-checks /, /list/, /lunp/, /phix/. Cloudflare flip: dunaway.io -> http://hub-web:80; rollback = back to http://site (the old container stays up). Fallback structure: prefers-reduced-motion, missing WebGL, boot try/catch, the 15 s watchdog, and runtime error/unhandledrejection ALL show the reason for 2.5 s then location.replace to the list (owner, 2026-12-04) |
| COMING SOON standardized | the four ?????? ghost planets carry soon: true — same dimmed menu row + COMING SOON toast as regolith/hivestrike (both stay unwired until finished); the dead 'game view arrives in phase 2' branch deleted. Small specs CANCELLED: sun auto-eject assist (alert only), SOI camera targeting (ship-centered follow stands), ping label glow (line shimmer stands), generator golden-digest test (deterministic by construction) (owner, 2026-12-04) |
| web audit fixes | MOTD content unchanged (owner call); ?v= assets ship immutable + HTML edge TTL 60 s with purge-on-deploy; PeriLune music loads on the FIRST START (Opus + MP3 fallback, never fatal); every page gets <main>/<h1>/labels + unlocked zoom (contract v7.1, 'interactive' init); hub touch hints are ONE chip on touch; sitemap/robots/OG/VideoGame JSON-LD generated from the ONE table ("coming soon" titles intentionally unlisted — comment in the sitemap); CSP + security headers mirrored into the dev servers; shared asset origin REJECTED — folders stay self-contained, the hub 301s a hosted game's phaser4.min.js/sv-embed.js to the apex copy instead (build asserts one hash across all seven copies) (owner, 2026-12-12) |

## 22. Later / out of scope

Numero multiplayer + embed; hivestrike + regolith planets; elliptical orbits;
retiring the flat landing page; chat bots; accounts/persistence beyond presence.

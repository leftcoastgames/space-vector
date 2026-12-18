# REGOLITH — Sortie Mode: From Landing Demo to Arcade Core Loop

**Game Design and Engineering Plan · Version 1.0 · November 2026**

| | |
|---|---|
| **Scope** | Full overhaul of the live build at rego.dunaway.io |
| **Basis** | Six-module code audit + locked design decisions |
| **Deliverable** | Five playable milestones, launch tuning constants |

---

## Table of Contents

1. [Executive Summary](#1-executive-summary)
2. [Design North Star: One Verb, Three Liabilities](#2-design-north-star-one-verb-three-liabilities)
3. [Current Build Audit](#3-current-build-audit)
4. [The Sortie Loop: Specification](#4-the-sortie-loop-specification)
   - [4.1 Banking, lives and the refit screen](#41-banking-lives-and-the-refit-screen)
   - [4.2 The search phase: the clock is your trajectory](#42-the-search-phase-the-clock-is-your-trajectory)
   - [4.3 Interception: the ping that answers back](#43-interception-the-ping-that-answers-back)
   - [4.4 The drill phase: two clocks and a bore](#44-the-drill-phase-two-clocks-and-a-bore)
   - [4.5 Death, jettison and the career map](#45-death-jettison-and-the-career-map)
5. [The Fuel-Mass Economy: Making the Optimum Legible](#5-the-fuel-mass-economy-making-the-optimum-legible)
   - [5.1 The mass model](#51-the-mass-model)
   - [5.2 Capacity curve and the ascent margin](#52-capacity-curve-and-the-ascent-margin)
   - [5.3 Boil-off, piracy and the value of a claim](#53-boil-off-piracy-and-the-value-of-a-claim)
   - [5.4 Deposit compositions at launch](#54-deposit-compositions-at-launch)
6. [Systems Design and Code Changes](#6-systems-design-and-code-changes)
   - [6.1 The streaming rock (terrain.js)](#61-the-streaming-rock-terrainjs)
   - [6.2 Cargo, drill and the mass retrofit (lander.js)](#62-cargo-drill-and-the-mass-retrofit-landerjs)
   - [6.3 Deposits as first-class world objects (new deposits.js)](#63-deposits-as-first-class-world-objects-new-depositsjs)
   - [6.4 The swarm (new drones.js)](#64-the-swarm-new-dronesjs)
   - [6.5 Radar, HUD and the refit screen (regolith.js, prediction.js)](#65-radar-hud-and-the-refit-screen-regolithjs-predictionjs)
   - [6.6 Audio identity (sound.js)](#66-audio-identity-soundjs)
7. [Tuning Constants and Difficulty](#7-tuning-constants-and-difficulty)
8. [Implementation Plan: Five Playable Milestones](#8-implementation-plan-five-playable-milestones)
   - [8.1 Milestone table](#81-milestone-table)
   - [8.2 Playtest loop and success metrics](#82-playtest-loop-and-success-metrics)
9. [Risks, Deferred Features and Open Questions](#9-risks-deferred-features-and-open-questions)
   - [9.1 The three live risks](#91-the-three-live-risks)
   - [9.2 Open questions for the next session](#92-open-questions-for-the-next-session)

---

## 1. Executive Summary

Regolith already has the hard part done: a rigid-body lander with spring-damper suspension, a heightmap cellular-automata sand simulation that the engine plume erodes in real time, a ballistic predictor with point-of-no-return markers, and procedural Web Audio. What it lacks is a reason to keep playing after a clean touchdown. This plan specifies the overhaul that turns the existing two-level landing demo into Regolith's arcade core loop: a sorties-and-piracy push-your-luck game on an endless procedurally generated rock.

The design reframes the lander as a mining probe. Each sortie, the player drops onto the same persistent strip of asteroid, translates under power while pinging a radar for volatile deposits, lands on a claim, drills and siphons cargo, then climbs out of the top of the screen to bank the haul aboard an off-screen ship. The run continues with a fresh probe until lives (3, plus score bonuses) run out. Three locked design decisions shape everything in this document: pirate drones rob but never damage the probe; the swarm flies in and out from the top of the screen exactly as the player does, with no carrier and no on-screen ship; and score is purely banked cargo value.

The central tension is that radar pings leak. Every ping that reveals a deposit also hands its coordinates to the pirate swarm, so information itself becomes the decaying resource. Deposits are simultaneously boiling off into vacuum at a rate proportional to exposed surface area (which the existing sand sim already computes) and being strip-mined by drones that arrive on a visible countdown. The plan is sequenced in five milestones, each independently playable, and is anchored throughout to the actual constants in the shipped codebase (thrustAcc 62 px/s², fuelBurn 3.0/s, level-1 gravity 25 px/s²) so every tuning claim in this document can be re-derived from the source.

## 2. Design North Star: One Verb, Three Liabilities

The original Lunar Lander loop makes the engine a single liability: it spends fuel and kills you if you touch down hot. The overhaul keeps the physics identical but multiplies what the engine means. In the new game every gram of fuel is simultaneously mobility (translation and ascent), cargo capacity (a lighter probe lifts more), and a weapon pointed at the player's own objective (the plume that carves regolith can also ignite the volatile the player is trying to bank).

This is why the design protects the single-verb principle so jealously. The probe has no guns, no tractor beams and no scanners beyond the radar it already carries; every interaction with the world routes through the engine plume and the drill. Hover-washing a drone off a claim costs hovering fuel, and hovering near a volatile is exactly what ignites it. Excavating toward a deep pocket with the engine is the fastest path to it and the fastest way to boil it off. Even the failure states compound: a crash excavates a crater that persists for the rest of the run, a detonated deposit strips its own overburden, and a scorched-earth takeoff denies the swarm a claim the player cannot finish.

Every proposed feature in this plan was tested against one question: does it deepen the engine-plume triangle, or does it dilute it with a second verb? Sorting features this way keeps the game's identity intact as content grows. It is also the cheapest possible architecture for a solo developer: new content (deposit types, drone behaviours, terrain features) reuses the same two systems, the sand sim and the lander physics, that the current build already runs at 60 fps.

## 3. Current Build Audit

The live build at rego.dunaway.io is a Phaser 4 title whose game logic fits in six ES modules totalling roughly 63 KB of unminified source (regolith.js, terrain.js, lander.js, prediction.js, sound.js, fx.js), hosted as static files. The audit below inventories what exists, rates its fitness for the new loop, and names the single risk each subsystem carries into the overhaul. The verdict up front: nothing needs to be thrown away, and the two systems the new game leans hardest on (the CA terrain and the rigid-body lander) are the two strongest pieces of the current code.

**Table 1: Subsystem inventory and fitness for the sortie loop**

| Module | What it does today | Fitness for new loop | Primary risk |
|---|---|---|---|
| terrain.js | 800×600 Uint8 CA grid (EMPTY/ROCK/BEDROCK/GLASS), 12 Hz rock ticks, plume carve + dust spawn, glass fusing fringe, explosions, separate dust field with plume deflection | Excellent. Carve/dust/explosion paths are exactly the mining verbs; dust occlusion doubles as sensor fouling | Fixed-size screen-space grid cannot scroll; whole-array clears per level |
| lander.js | Rigid body (pos/vel/angle), thrustAcc 62, fuelBurn 3/s, fuel 100, TWR ≈ 2.48 at level-1 gravity 25; two spring-damper legs with stress, yield, skid grip; hull vertex collision | Excellent. Suspension torque and leg yield give landing skill depth for free; impact-state verdicts already exist | Fixed mass = 1 and fixed thrust; new cargo/mass model must be threaded through carefully |
| prediction.js | Ballistic forward-sim to impact, verdict classification, retro-burn PNR search (crash/damage), 80 ms result cache | Good. PNR concept ports directly to the ascent-margin readout the new economy needs | Zone checks hardcode LEVELS pads/target; must switch to deposit-relative verdicts |
| regolith.js | Scene state machine (READY/PLAYING/LANDED/CRASHED/RESULT), two hand-authored levels with pads and a target zone, HUD graphics (fuel bar, velocity vector, leg stress, sensor fouling) | Partial. Flow, HUD plumbing and float-text pool are reusable; level structure, scoring and restart semantics are replaced wholesale | scene.restart() rebuilds terrain from scratch; persistence requires a new lifecycle |
| sound.js | Procedural Web Audio: brown-noise engine rumble tracking throttle, touchdown/crash/clear/game-over buffers, priority stealing, volume slider | Good. Buffer generation pattern extends naturally to ping chirps, intercept answers, drill and drone whine | Single active-SFX slot; the new game needs overlapping loop layers |
| fx.js | Twinkling starfield, pad beacons, target-zone rings | Fair. Star layer and twinkle math reusable; beacons re-targeted to claim markers | Stars are screen-fixed; parallax rethink needed once the camera scrolls |

Two audit findings deserve emphasis because they shape the whole implementation order. First, the terrain module's grid is the game's coordinate space: level geometry, plume raycasts, leg collision and surfaceYAt() all index directly into an 800×600 array. Any scrolling world must therefore be built as a windowing layer on top of this grid rather than a rewrite of it. Second, the scene's restart flow (continueFromResult() calling scene.restart() with level/score/sorties) already passes persistent run state between probes, which is precisely the seam where the sortie loop's persistent world will slot in.

![Figure 1: The sortie loop](figures/fig1_loop.png)

*Figure 1: The sortie loop. The green circuit is a successful sortie; red dashed paths are the three death classes. The loop closes through the ship refit until lives run out.*

## 4. The Sortie Loop: Specification

A run begins with the player in control during the drop-in, entering from the top of the screen with sideways momentum, exactly as the current build spawns the lander but with the entry point chosen by the player from the ship's overhead view. From that moment a sortie has five phases, shown in Figure 1: search, commit, drill, ascend and bank. The loop closes through a ship refit screen that refuels the probe and offers the next drop-in point, and it breaks permanently when a probe is lost with no lives remaining, at which point the run ends on the career map.

### 4.1 Banking, lives and the refit screen

Orbital rendezvous is abstracted to its cleanest possible form: fly off the top of the screen and the hold is banked. The instant the lander's y position crosses zero while moving upward, the sortie ends in success, cargo converts to score, and the refit screen appears. This one rule does three jobs at once. It makes the ascent a real playable second half rather than a cutscene, it gives the push-your-luck decision a crisp, physical trigger (every second of hesitation is measurable in boil-off), and it keeps the mothership strictly off-screen, honouring the locked design decision.

The player starts a run with 3 probes and earns one more at score thresholds (recommended first bonus at 5,000, then every 10,000; final values belong to playtesting). Losing a probe does not end the run: the refit screen reissues a fresh probe with a full tank, and the world keeps every crater, bore and half-drained claim exactly as the previous probe left it. Only when the last probe is gone does the run end. Because probe loss is always physical (hard touchdown, hull impact, volatile ignition, geyser), never punitive, the game owes the player one thing on death: a legible cause. The death screen names it in one line, e.g. CLATHRATE IGNITION AT 2.1 m. The current build already captures the impact state needed for this in lander.js (impactVy, impactVx, impactAngle at first contact).

### 4.2 The search phase: the clock is your trajectory

The search phase converts the existing ballistic descent into the game's exploration economy. The player enters on an arc that will intersect terrain regardless of input, so the time budget for searching is not a UI countdown; it is the trajectory itself, exactly as the current predictor already draws it. Extending the search means spending fuel to raise or shape the arc, and every burn is simultaneously a wager on finding something better. The predictor's point-of-no-return markers survive this transition unchanged in concept: they simply become the search phase's hard stop, the moment where commit stops being a choice.

Radar is the search phase's only sensor and its only expenditure beyond fuel. A ping (key X or the PING button; see §6.5) emits an expanding wavefront at a fixed speed; each volatile deposit the wavefront crosses is revealed as a claim marker with a composition readout. Pings are rate-limited by a recharge (recommended 2.5 s, holding up to 3 charges) rather than by fuel, so the decision to ping is a decision about information, not about the ascent budget. Ping returns should carry texture per the brainstorm: delay encodes distance, brightness encodes deposit size, and a subtle pitch shift encodes burial depth, so a skilled ear can triage a claim before committing to it.

### 4.3 Interception: the ping that answers back

The moment a ping reveals a deposit, the swarm hears it too. Legibility is the non-negotiable rule here: the punishment for pinging must be shown, never ambient, or players will read it as unfair. Concretely, the reveal plays three signals in sequence. The ping chirp is answered within half a second by a second, wrong-sounding chirp from off-screen (the intercept acknowledgment). The claim marker grows a red contest ring whose sweep is a live countdown to drone arrival. And the first time it happens in a run, a one-line caption appears: PING INTERCEPTED — SWARM INBOUND. From the second reveal onward the player is fluent, and the dread does the rest.

Drone arrival time is computed honestly from swarm positions, not scripted: the swarm loiters above the play field, and a revealed claim spawns a drone wave whose ETA is its travel distance divided by its cruise speed. This makes the contested clock a spatial, readable quantity: claims revealed far from the swarm are races the player can win; claims revealed under it are sprints or write-offs. It also makes escalation tunable with one number, since faster or more numerous drones tighten every future race at once (§7).

### 4.4 The drill phase: two clocks and a bore

Landing within a deposit's siphon radius deploys the drill, and the sortie's quietest phase becomes its most contested. Siphon rate falls off with distance from the deposit's centre (5.0 kg/s at the centre down to 2.8 kg/s at 0.9 of the radius, per §5.4), so landing placement is throughput. While the drill runs, three pressures compound. The claim's two decay clocks tick visibly on the marker. The bore the drill leaves behind is loose regolith, and the CA's angle-of-repose rule slumps the walls in over time, so a long drill session ends with the probe sinking into its own hole, and the takeoff burns extra fuel climbing out of a bore that is actively back-filling. And drill heat is the ignition trigger for the hair-trigger compositions: parking on the fringe of a methane pocket while drilling its neighbour is the advanced player's way to lose a probe.

The intended takeoff interaction is a direct reuse of the existing plume carve. Lifting off from inside a narrow bore with a full hold is the drill phase's final exam: the player can hover-wash the bore walls wider (spending fuel, and risking cook-off if the claim's remnant is volatile), or accept the narrower margin and thread the probe out on attitude control alone. Scorched-earth takeoffs, deliberately igniting a stripped claim's fringe while lifting through it to shred the incoming drone wave, are the counter-intuitive expert play that the same systems produce for free.

### 4.5 Death, jettison and the career map

Mid-ascent overload is the one failure the physics creates that the loop must soften. If the ascent margin reaches zero in flight (§5.2), the HUD flashes JETTISON AVAILABLE, and holding J dumps cargo in stages: each stage sheds 0.25 mass units over 0.4 s and visibly rains ore onto the terrain below. Jettisoned ore persists on the surface for the rest of the run, so a botched gamble becomes a detour, not a dead end: the next probe can drop back in and pick up the spray. The failure state is physical, recoverable and dramatic, which is the trifecta the design is chasing.

When the last probe dies, the run ends on the career map: a side-on rendering of the strip the player worked, drawn from the persistent terrain data, annotated with claim markers colour-coded by outcome (banked, stripped by swarm, ignited, abandoned). A run's history is written in the rock, and the end screen is its epitaph and its screenshot. The career map reuses the terrain canvas renderer with a zoomed-out camera and needs no new simulation, only a read-only pass over the persistent world state.

## 5. The Fuel-Mass Economy: Making the Optimum Legible

The bonus-mechanic from the design brief, that carrying capacity scales with total mass while a heavier probe needs more fuel to reach orbit, is the rocket equation wearing arcade clothes. The current code has no mass model at all (lander.js fixes mass = 1, so thrustAcc 62 is acceleration outright), which means the entire economy is one clean retrofit. This section specifies the model, derives the numbers from the shipped constants, and defines the HUD that makes the optimum visible at the exact moment the player is gambling on it.

### 5.1 The mass model

Total probe mass is the sum of three terms: dry mass 0.40, fuel mass up to 0.60 at a full 100-unit tank (so fuel mass = 0.006 per unit), and cargo mass in the same units. Thrust force stays at its current effective value of 62, so acceleration becomes 62 divided by total mass, and thrust-to-weight degrades as the hold fills. The numbers were chosen so that the probe's current feel is the empty edge of the new curve: at fuel 100 and zero cargo the model reproduces today's TWR of 2.48 exactly, which means the flight model players already know is the light-probe corner of the new economy rather than something retuned out from under them.

**Table 2: Loaded TWR by cargo and fuel (derived from thrustAcc 62, gravity 25)**

| Cargo (mass units) | TWR at fuel 100 | TWR at fuel 50 | TWR at fuel 10 |
|:---|:---:|:---:|:---:|
| 0.00 | 2.48 | 3.54 | 5.39 |
| 0.25 | 1.98 | 2.61 | 3.49 |
| 0.50 | 1.65 | 2.07 | 2.58 |
| 0.75 | 1.42 | 1.71 | 2.05 |
| 1.00 | 1.24 | 1.46 | 1.70 |

The table's message is the design's message: a full hold (cargo 1.0) on a full tank still flies at TWR 1.24, which is controllable but no longer forgiving; the same hold on a nearly empty tank (TWR 1.70) is actually the easier flight, because the probe is lighter. Burning fuel to gain capacity is therefore not a gimmick but a physically honest trade, and players will feel its optimum through the stick.

### 5.2 Capacity curve and the ascent margin

Figure 2 is the whole economy in one picture, computed by numerically simulating full-throttle ascents from a typical touchdown height (y = 500) to the top of the screen (y = 0) under the model above. Maximum bankable cargo rises steeply from 0.58 mass units at 10 fuel, through 1.27 at 25 fuel, to a plateau of about 1.65 from 40 fuel onward. The optimum band is wide and flat: between 40 and 70 fuel, capacity varies by less than 8 percent, but the fuel committed varies by 75 percent. The player-facing lesson the curve encodes is that arriving at the claim with roughly half a tank is the sweet spot, and that hoarding fuel past that is waste.

![Figure 2: The fuel-mass gamble](figures/fig2_economy.png)

*Figure 2: Maximum bankable cargo and loaded TWR versus fuel at liftoff. The shaded band marks the flat optimum (40–70 fuel) where extra fuel buys almost nothing.*

The HUD must render this gamble as it happens, in seconds of burn rather than raw fuel. Three derived readouts replace the current lone fuel bar. Hover time is fuel divided by burn rate (at fuel 30, that is 10 s of hesitation left). Ascent margin is the number the whole economy hangs on: a live re-simulation (the predictor's retro-burn solver already provides the template) that answers *can this exact mass still exit the top*, and by how many seconds of burn. It updates continuously while the drill fills the hold, flashes amber inside a 3-second margin, and flashes red at zero, which is the jettison prompt. Descent margin, the existing damage/crash PNR markers, is unchanged and keeps its current job.

### 5.3 Boil-off, piracy and the value of a claim

Deposits decay along two independent clocks, both visible on every revealed claim marker, and Figure 3 shows how they interact under the recommended launch tuning. The boil-off clock is physical and starts the moment excavation exposes volatile to vacuum: decay rate is proportional to exposed surface area times the composition's volatility constant, a number the heightmap already knows how to produce, which rewards surgical narrow bores over greedy open pits. The piracy clock is spatial: it starts at the ping, and it eats the claim at 1.5 kg per second per drone once the wave lands. Water ice (120 kg, half-life 90 s) survives reconnaissance comfortably but still loses half its mass to a two-drone wave by the 60-second mark; methane clathrate (80 kg, half-life 25 s) is stripped to nothing by roughly 60 seconds once contested, while the same pocket left unrevealed still holds 15 kg at two minutes.

![Figure 3: The two decay clocks](figures/fig3_decay.png)

*Figure 3: The two decay clocks under launch tuning. Contested claims are races; uncontested clathrate is a slow bleed that punishes dawdling, not discovery.*

**Table 3: Claim value over time under the two clocks (kg remaining)**

| Claim | t = 0 s | t = 30 s | t = 60 s | t = 90 s | t = 120 s |
|:---|:---:|:---:|:---:|:---:|:---:|
| Water ice 120 kg, contested | 120 | 107 | 52 | 0 | 0 |
| Clathrate 80 kg, contested | 80 | 53 | 0 | 0 | 0 |
| Clathrate 80 kg, unrevealed | 80 | 53 | 35 | 23 | 15 |

The strategic reading of Table 3 is what the ping economy is for. Revealing a claim is buying a deteriorating asset: ice is a patient asset that tolerates a long approach, clathrate is a sprint that demands landing within seconds of the ping or not at all. A player who pings from altitude, flies past, and comes back a minute later finds the claim they were promised is gone, and the game shows them exactly which clock ate it. That is the emotional core the brainstorm identified: not *I lost 200 credits*, but *they are eating my claim*.

### 5.4 Deposit compositions at launch

Four compositions ship in the launch milestone, tuned so that each teaches a different lesson about the two clocks and the plume. Helium-3 exists in the design as the deep, tiny, high-value pocket that demands the blast-and-drop excavation play, but it is explicitly deferred past launch (§9) so the first four can be balanced against each other before the expert composition joins.

**Table 4: Launch deposit bestiary and tuning anchors**

| Composition | Mass (kg) | Value (cr/kg) | Boil half-life | Ignition | Lesson it teaches |
|:---|:---:|:---:|:---:|:---|:---|
| Water ice | 80–150 | 1 | 90 s | None (stable) | Baseline: ping, land, drill, leave; the tutorial ore |
| Frozen CO2 | 60–100 | 2 | 45 s | Plume within 30 px sublimates it | Engine-off dead drops; last 30 m unpowered |
| Methane clathrate | 40–80 | 4 | 25 s | Any plume contact ignites | Sprint claims; ping only when ready to land |
| Geode (gas pocket) | 0 ore | 5 (pressure) | n/a | Drill puncture erupts | Geyser wildcard: hazard, or free launch if ridden |

Siphon rates make landing placement matter: 5.0 kg/s on the marker's centre, 4.4 at a quarter-radius offset, 3.8 at half, 3.1 at three-quarters, so a sloppy landing inside the radius costs a third of throughput and, on a contested claim, the race. The numbers above are the launch anchors this plan commits to; every one of them is a single constant in a deposits config, and §8.2 defines the playtest loop that moves them.

## 6. Systems Design and Code Changes

This section maps the design onto the six existing modules. The guiding architectural decision is one seam, touched once: the world becomes a persistent, horizontally streaming strip, and everything else (deposits, drones, radar, drill) is written as new modules that talk to the strip through the existing terrain API. No module is rewritten; terrain.js gains a windowing layer, lander.js gains a mass term, prediction.js gains a verdict source, and the scene gains states.

### 6.1 The streaming rock (terrain.js)

The 800×600 grid becomes a sliding window over an unbounded strip. World coordinates are measured in integer columns from the origin; the window holds the 800 columns currently on screen plus a generation margin, and it slides in 64-column pages as the camera crosses page boundaries. Pages are generated deterministically from the run seed and an x-noise function (the existing sine-stack from buildWilds generalises directly), so a column generated, destroyed and later revisited is regenerated identically before its stored edits are re-applied. Each page carries a journal of edits (cells set to non-default values plus deposit interactions), written as compact run-length events; storage is the dirty-rect bounds already tracked by the CA, not the full grid.

Persistence is what makes the loop a loop. Page journals live for the whole run, so craters, bores, glass aprons and jettisoned ore survive probe death and refit. The deep array (BEDROCK spine and caprock ledges) is part of generation, so it regenerates identically; only CA state above it is journalled. The DustField stays screen-space exactly as it is: dust is ephemeral by design, and its decay constants already express that.

### 6.2 Cargo, drill and the mass retrofit (lander.js)

The mass model from §5.1 threads through lander.js as one field and three call sites. The lander gains this.cargo (mass units, 0 at spawn); mass() becomes 0.40 + 0.006 × fuel + cargo; and thrust acceleration divides 62 by mass() at the existing integration points. Fuel burn, gimbal rate and leg spring constants stay untouched: the suspension does not care about mass because compression is positional, and keeping the legs as-is preserves the current landing feel exactly where the design wants it preserved. The verdict thresholds in THRESH (vLand 26, vDamage 52 and friends) are speed-based and survive the retrofit unchanged, though §8.2 schedules a pass to confirm a fully-loaded probe still cannot cheat them.

The drill is a new state on the landed probe, not a new entity: when the leg-suspension settles within a deposit's siphon radius, a drill sprite deploys beneath the hull, the siphon transfers mass at the offset-scaled rate, and three side effects fire through existing systems. Drill heat accumulates in a small radius (the same maths as the plume fringe fuse, at lower intensity) and is the ignition trigger for volatile compositions. Each kilogram siphoned carves the bore (a thin plume-carve at drill position, already implemented). And the ascent-margin readout ticks down in real time as cargo climbs, which is the drill phase's timer without a timer widget.

### 6.3 Deposits as first-class world objects (new deposits.js)

A deposit is generated with its page: a composition, a centre, a radius, a mass, and a burial depth that the page's caprock geometry encodes. Unrevealed deposits are invisible and silent; the frost-glow idea from the brainstorm (passive visual spotting in shadowed terrain) is deferred with helium-3 (§9), so at launch the radar is the only sense. Ping reveal marks the claim: a marker with composition glyph, remaining mass, the boil-off ring and the contest ring. Boil-off evaluates exposed surface area by sampling the claim's heightmap span each second, a cheap loop over at most a few hundred columns. Drone theft is applied on contact by the drone wave itself, so deposits.js never simulates the pirates, it only receives their bill.

### 6.4 The swarm (new drones.js)

Drones are lightweight kinematic agents that spawn at the top of the screen, fly ballistically toward their assigned claim, land, drill with a visibly cruder and faster bore than the probe's, and leave upward when the claim is stripped or a timer expires. They honour the locked decisions: they never damage the probe (collision response is a soft push, weaker than a leg yield), they enter and exit through the top of the screen exactly like the player, and there is no carrier object, just an off-screen loiter zone whose position the contest ring honestly reports. Each drone is a sprite with a tiny dust plume: their drilling fouls sensors exactly like the player's, so a contested claim is also a hazy one, which is an accidental piece of design the existing DustField hands us for free.

The swarm escalates on banked score, the one dial the brainstorm fixed. Drone count per wave goes from 1 at zero banked to 2 at 3,000, 3 at 8,000 and so on; cruise speed climbs on the same curve; loiter drift keeps the swarm's position readable so the player can plan pings against it. The engine-wash counter-play needs no new systems either: drones caught in the plume carve radius get velocity-kicked along the plume axis with a tumble, and a tumbled drone aborts and climbs out. Defending a claim therefore costs the same fuel and runs the same ignition risk as every other plume use, which is the single-verb principle paying rent.

### 6.5 Radar, HUD and the refit screen (regolith.js, prediction.js)

The scene state machine gains three states over the current five: REFIT (between sorties), DRILLING (a sub-state of landed), and GAMEOVER (the career map). The refit screen is the loop's strategic beat: a side-on zoomed-out view of the visited strip (the same canvas, a wider camera) with claim markers, live decay states, drone blips and the swarm loiter zone, from which the player picks the next drop-in x. It is the only new screen in the game, it reuses the terrain renderer read-only, and it is where 3 lives stops being an attempt counter and starts being a resource the player allocates.

The HUD keeps its current furniture (fuel bar, velocity vector, leg stress, sensor-fouling warning all survive) and gains the three economy readouts from §5.2 plus the claim markers' two rings. Input grows by exactly two bindings: X for ping and J for jettison, with the existing touch buttons extended by one PING button and jettison on long-press of DRILL. The predictor's verdict classifier swaps its zone check (currently the hardcoded LEVELS pads/target) for deposit-relative checks, and its retro-burn solver is repurposed verbatim as the ascent-margin engine, evaluated at the current mass each time cargo changes.

### 6.6 Audio identity (sound.js)

The sound module's buffer-synthesis pattern extends to the new cast without new dependencies. The ping is a short downward chirp; the intercept answer is the same chirp pitch-bent wrong and panned off-screen, and it should be genuinely unsettling the first time. The drill is a low grinding loop whose pitch tracks siphon rate, so an experienced player hears throughput. The swarm is a distant wasp whine that Doppler-shifts as a wave approaches its claim. Boil-off is a soft hiss scaled to decay rate. The single-active-SFX slot in the current manager is replaced by three concurrent layers (engine, drill, swarm) with the existing priority system demoting one-shots, which is a contained change to playSFX() rather than a redesign.

## 7. Tuning Constants and Difficulty

**Table 5: Launch tuning constants (single source of truth at runtime)**

| System | Constant | Launch value | Rationale |
|:---|:---|:---:|:---|
| Probe | Dry mass / fuel mass | 0.40 / 0.60 | Reproduces current TWR 2.48 empty; full-hold TWR stays above 1.2 |
| Probe | Cargo at plateau | 1.65 max | Full hold + full tank lands at TWR 1.24: heavy but flyable |
| Radar | Charges / recharge | 3 / 2.5 s | Pings gated by information value, not fuel; burst-scan then commit |
| Radar | Ping wavefront speed | 600 px/s | Crosses the screen in ~1.3 s; distance is legible in delay |
| Decay | Ice / CO2 / clathrate half-life | 90 / 45 / 25 s | Patient, brisk and sprint claims; see Figure 3 |
| Decay | Drone theft rate | 1.5 kg/s per drone | 2 drones strip an 80 kg clathrate in ~60 s; winnable races |
| Swarm | Wave size at banked 0 / 3k / 8k | 1 / 2 / 3 | Escalation keyed to success, not time on clock |
| Swarm | Drone cruise speed | 110 px/s | Crosses half the screen in ~3.6 s; contest rings readable |
| Lives | Start / bonus thresholds | 3 / 5k, then 10k | Expected run 8–14 sorties at launch difficulty |
| Banking | Exit condition | y < 0 upward | The locked abstraction: top of screen is orbit |

Difficulty is a curve on banked score, and every dial in Table 5 exists so the curve can bend without new code. The one asymmetry worth naming is the swarm's honesty: because drone ETAs are computed from real positions and theft is applied by real contact, the game never cheats the race, and losing one is always traceable to a decision (*I pinged too early, I dropped in too far away, I drilled too greedily*). Difficulty that reads as physics rather than as rubber-banding is the difference between *one more run* and *one more run followed by a leaderboard screenshot*.

## 8. Implementation Plan: Five Playable Milestones

The build order is chosen so that every milestone ends with a playable game that is worse than the next one in exactly one dimension. Nothing is scaffolded that cannot be flown the day it lands, and each milestone isolates one riskiest assumption. Estimates assume the existing codebase as the starting point and a solo developer familiar with it; they are effort-dominated (design and tuning) rather than code-dominated, which is the correct bias for this project.

### 8.1 Milestone table

**Table 6: Build order, scope and exit criteria**

| # | Milestone | Scope (cumulative) | Exit criterion (playable) | Est. |
|:---:|:---|:---|:---|:---:|
| M1 | The Strip | Streaming windowed terrain, page journals, persistent edits across restarts, side-scroll camera, infinite generation both directions | Fly left and right forever; a crater you dug 2,000 px back is still there when you return | 1–2 wk |
| M2 | Fuel into Mass | Cargo field, mass() in integrator, fuel gauge swap to hover/ascent-margin readouts, top-of-screen banking with hold tally | Land, load 0.8 mass of test cargo, feel the TWR sag, bank it at the top; jettison in flight | 1 wk |
| M3 | Claims and Clocks | deposits.js, ping radar with charges, reveal markers, boil-off clock, siphon drill with offset-scaled rate, bore carving, the four compositions | Full single-probe sortie loop: search, ping, land, drill, ascend, bank — with real decay pressure | 2–3 wk |
| M4 | The Swarm | drones.js, loiter zone, contest rings, intercept chirps, theft on contact, engine-wash counter-play, refit screen with drop-in choice, lives and reissue | A complete run: 3+ lives, escalating swarm, career map ending, score purely banked cargo | 2–3 wk |
| M5 | Arcade Shell | Title, game over, daily seed, local high score already in localStorage, tutorial captions (first ping, first intercept, first jettison), tuning pass from Table 5 | A stranger can play a full run unaided and want another; shippable arcade loop | 1–2 wk |

Two dependencies are worth calling out because they look reversible but are not. The refit screen (M4) is deliberately built after the swarm exists, not before: the drop-in choice is only a decision because contested claims make where you drop matter, and building it earlier produces a screen with nothing to decide. Similarly the tutorial captions (M5) come last because they are written against the final verb set; every earlier milestone teaches through its incompleteness, which is also how the current build already teaches, by the predictor drawing your fate in real time.

### 8.2 Playtest loop and success metrics

Each milestone gets the same five-session test protocol, run on fresh players at M3 and M4 and on returning players throughout: one run observed silently, then three questions. *What were you trying to do when you died?* (Legibility: every death must be explicable in the player's own words.) *What did the ping cost you?* (Economy: by M4 the answer must be the swarm, unprompted.) *When did you decide to stop drilling?* (Optimum: by M4 the answer should reference the ascent margin, not guesswork.) A session's notes feed the Table 5 constants, never the code, which keeps tuning cheap and reversible.

Quantitative targets for the launch-milestone build: median first-run length 6–12 minutes (3–5 sorties); death attribution at or above 90 percent explicable from the death screen; at least one jettison observed per three runs by M4's final session (the overload gamble is being used, not avoided); and ping discipline visible in telemetry, meaning pings per sortie falls from spam (M3) to bursts before commits (M4). These are thresholds for the tuning pass, not aspirational numbers: if a target misses, the constant it names gets moved and the protocol reruns.

## 9. Risks, Deferred Features and Open Questions

The brainstorm produced more than the launch can carry. The cut line was drawn by the single-verb test from §2 and by one engineering reality: features that need new simulation systems (rather than reusing the sand sim and the lander) are the expensive ones. Everything deferred below is deferred, not rejected; each is listed with the milestone it would naturally follow.

**Table 7: Deferred features and their triggers**

| Feature | Why deferred | Natural slot |
|:---|:---|:---|
| Helium-3 pockets | Deep-burial excavation play needs caprock geometry tuning the four launch compositions should stabilize first | First content update, post-M5 |
| Frost-glow spotting | Passive visual sensing is a second sense to balance against radar; the radar economy must work alone first | Post-M5 polish |
| Gravity anomalies | Trajectory-bending mass concentrations are delightful but need a different gravity model than the constant field the predictor assumes | Post-launch experiment |
| Ship drifts / closing window | The locked design keeps the ship strictly off-screen and static; revisit only if the infinite strip ever feels scarce | Open question, see below |
| Scrap salvage from drones | Adds a second currency and nudges toward shooter-farm play; the locked decision says score is purely banked cargo | Rejected for launch; small-money variant possible later |
| Daily seed leaderboards | Pure shell work, no design risk; valuable but not needed to validate the loop | Post-M5, with telemetry |

### 9.1 The three live risks

**Risk 1: The search phase goes quiet.** An endless strip with sparse deposits invites dead air, and dead air is the arcade killer. Mitigation is already in the spec rather than bolted on: the ballistic clock means there is always a PNR marker approaching, ping charges accumulate so idling wastes them, and the swarm loiter zone drifts, changing the value of every ping by position. The tripwire is behavioral: if playtesters translate without pinging at all, deposit density or ping range is wrong, and both are single constants.

**Risk 2: The optimum stays hidden.** The fuel-mass gamble is the game's deepest system and its least visible one; players who never notice that burning fuel buys capacity will experience the drill phase as a timer rather than a wager. The mitigation is the ascent-margin readout updating live while cargo loads (§5.2) plus one tutorial caption the first time a hold is lost to overload: BURN FUEL, LIFT MORE — THE MARGIN IS THE LESSON. If M4 telemetry still shows jettisons only from players who were told the rule, the readout moves from a corner gauge to a centre-screen flash at the margin's 3-second warning.

**Risk 3: Theft feels like cheating.** The piracy clock only works while losses read as races the player could have won. The mitigations are the honest-ETA rule (§4.3), the partial-drain tuning from Table 3 (contested claims lose half, not all, in the average race window), and the legibility stack of intercept chirp, contest ring and caption. The tripwire is the second playtest question: if players answer *what did the ping cost you* with *it just disappeared*, drone speed or theft rate is too high relative to the player's ability to observe the race, and the constant moves down.

### 9.2 Open questions for the next session

Three questions survived the cut because they are taste calls the developer should make with a prototype in hand rather than on paper. First, should the swarm's loiter zone drift predictably (so ping placement becomes a spatial skill) or wander unpredictably (so every reveal is a gamble)? The plan assumes predictable, because readable dread beats random dread. Second, does backward travel on the strip need a soft discouragement (slightly leaner deposits behind the origin) or is the decay economy already enough of a pull forward? Third, should the career map be shareable as a URL (seed and edit journal encoded), which is nearly free technically and turns every dead probe into marketing? None of these block M1; all three enrich M4's design conversation.

# SPACE_VECTOR — Design Doc

**Deus Ex meets Freelancer in an '80s vector arcade.**

- **Version:** 0.1 — 2026-11-14
- **Status:** pre-production; systems specification, decided items only
- **Stack:** Phaser 4 · TypeScript · zero assets
- **Team:** solo
- **Release frame:** single-player first with opt-in wing co-op; federated servers are the long-horizon end state, designed for from day one but not launch scope

Narrative is deferred by decision. Nothing below depends on it.

---

## 1. Overview

SPACE_VECTOR is a systems-driven 2D space game in which every verb is a standalone arcade game. The player owns a ship, hauls cargo, salvages derelicts, runs contracts, and drinks in the bar; each of those activities is a self-contained arcade cabinet joined to the others by exactly two things: a shared physics manifest and a persistent item economy. The hub is a Tapper-style bar with a landing pad outside. The universe is the menu — no mode screens; you walk and fly to your games.

The project runs on a zero-asset discipline: all audio is synthesized at runtime, all art is vector geometry or pixel cellular automata. A cartridge is code plus a seed — kilobytes. Distribution is browser-first, and the same pure-TypeScript sims run headless in Node for verification.

Two products share this bible: the five free standalone arcade games for the website, and SPACE_VECTOR itself, which consumes their contract-v1 builds. A near-complete blackjack / Spanish 21 card-counting standalone ships separately first; its pure-TS table engine becomes the first shared cabinet.

## 2. Design Pillars

1. **Every verb is a cabinet.** Anything that is gameplay is a standalone arcade game with its own rules. The hub passes context in and reads results out. No hybrid modes.
2. **One physics manifest.** All cabinets read the same character and ship statistics. A stat changed anywhere is felt everywhere — cargo mass *is* lander handling.
3. **Living sprites, manufactured vectors.** Rendering style is a readable ontology, not decoration. Players parse what can be piloted, shot, salvaged, or talked to at a glance.
4. **Async-first.** Only the player's own inputs require zero latency. Everything else — presence, shared state, combat — tolerates delay by design or is explicitly opted into.
5. **Alone but never lonely.** No mandatory co-op. The entire game is completable without entering a realtime session; other players are presence, ghosts, and trade until both parties opt in.
6. **Physics is law; policy is legislation.** Servers legislate economy, death rules, and moderation. Nobody amends the laws of motion.

## 3. Aesthetic & Presentation

- **Zero assets.** Generated audio, vector art, cellular automata (sand-sim, pixel-at-a-time). A cabinet is code plus a seed; a federated server mirrors an entire catalog in milliseconds and hosting costs stay near zero.
- **Ontology rule.** Living things are tiny paper-doll sprites: ~4px legs, ~4px torso, ~2px head; 3 leg poses, 9–18 arm/hand poses, 3 torso variants, 1–3 head variants, one palette color per piece. Serializes to ≈15 bytes: `{legs, arms, torso, head, palette[4]}`. Manufactured things are vectors. Consequence: threat type parses instantly — hulk security robots render as vectors, alien vermin as sprites, and the bartender is chrome serving sprites. The bar is the rule's thesis statement.
- **Crowds.** Render nearest K sprites, drop the rest. Tapper-style visual noise is intentional and doubles as the bandwidth cap — a room reads as roaring at any population size.
- **Palette discipline.** Per-piece palettes come from constrained sets. No cosmetic may grant a camouflage advantage; PVP-flagged servers may enforce team palettes.
- **Boot chrome.** Every cabinet runs the same boot: attract mode → context check-in → seed display. The seed is on screen because determinism is a feature.

## 4. Cabinet Catalog

Working titles are placeholders; rename freely. Status refers to the standalone builds.

| Working title | Verb | Role in the loop | Status |
|---|---|---|---|
| BATTERY (Missile Command-like) | Planetary defense | Station-under-attack events; man the battery while docked | standalone built |
| HACK (Qix-like) | Hacking overlay | Runs **unpaused** while threats converge — the signature immersive-sim moment | standalone built |
| LANDER (Lunar Lander-like) | Launch / descent / docking | Cargo mass from the manifest changes handling | in progress |
| BELT (Asteroids-like) | Free flight, hulk approach | Also the hub free-flight engine: no rocks, a docking port | in progress |
| CONVOY (Moon Patrol-like) | Surface hauling | Contract cargo runs, roadside ambushes | in progress |
| HULK (Berserk-like) | Boarding combat | Derelict interiors, vector security robots, loot source; also the death-recovery dungeon | concept |
| TABLE (Blackjack / Spanish 21) | Card play, betting | Counting sim; pure-TS table engine, no dependencies; first shared (turn-based) cabinet | near complete (standalone) |
| RIG (Dragster-like) | Time-trial betting | Bar betting rig; ghost replays are the opposition | concept |

The five arcade standalones ship free on the website with `?seed=` and replay export as public features — determinism QA'd in the open by speedrunners. Their modded contract-v1 builds are SPACE_VECTOR's launch cabinets.

## 5. The Cartridge Contract

The contract is the product; cabinets are content for it.

**Structure.** Every game splits `sim/` (pure TypeScript, no Phaser imports, no wall clock, injected seeded RNG) from `view/` (Phaser rendering, input capture, audio). The blackjack table engine is the proof this discipline holds.

**Determinism rules.** Fixed 60 Hz sim timestep — exactly N ticks per render frame. Two RNG streams: `simStream` (seeded, drives outcomes) and `fxStream` (free, drives shake and sparkle); cosmetic randomness never touches outcomes. Input logs are recorded every session. A replay is seed + log.

```ts
interface Cartridge {
  meta:   { id: "lander", contract: 1,
            needs: ["ship.mass", "ship.thrust", "pilot.skill"] }
  init(seed: number, manifest: Manifest): State
  step(state: State, inputs: InputFrame[]): State   // fixed 60 Hz
  results(state: State): ResultsManifest
  // deltas: hp, credits, stress, cargo[] — each item with provenance
}
```

**Verification.** Any Node process reruns the sim headlessly from the log and checks the results manifest. Two payoffs: cheating is caught post-hoc (impossible outcomes flagged; tainted items traceable through provenance), and bots are caught by timing entropy — humans drift, bots are metronomic.

**Versioning.** Additive-only from v1. Cabinets declare the manifest fields they need; the hub negotiates. Breaking changes get a new contract number, never a mutation.

## 6. Physics Manifest & Statistics API

One manifest, read by every cabinet at boot; deltas returned in results.

Initial field set: `ship.mass`, `ship.thrust`, `hull.hp`, `armor.*`, `pilot.skill`, `salvage_skill`, `stress`, `stress_tolerance`, `credits`, `cargo[]` (each item: id, mass, provenance chain).

Feel examples: cargo mass changes LANDER handling; armor changes time-to-kill under fire in the HULK; salvage skill gates wreck extraction quality.

**Law vs. data.** Physical constants (G, thrust semantics, damage formulas) are protocol-fixed and identical everywhere — a credit means the same thing on every server, so provenance and cross-server verification stay coherent. Planet masses and atmospheres are world *data* and serve as the difficulty knobs. Servers tune data and policy, never law.

## 7. Hub Architecture

The hub needs three engines; two are the arcade builds already underway (LANDER handles launch and docking; BELT minus rocks handles free flight). The only genuinely new engine is the walkable room.

**The Bar** (Tapper homage). Lane-based movement: four depth lanes, walk left and right, interact in-lane — cheaper than free top-down movement and the direct homage. Contains the bulletin board (the mission system: player-posted contracts, escorts, wreck locations — diegetic, never a menu), the stage for entertainer cabinets, the TABLE, the RIG, and the door to the pad. A vector bartender serves sprite customers. The social hub is an arcade inside a game that is an arcade; downtime is never dead time.

**The Landing Pad.** The second social room. Your ship always sits in the same spot (private anchor); three sampled player ships stand in the background, and takeoffs render from real logs — a ship wobbles because its pilot wobbled. Ships never collide. Private anchor + shared ambience = instancing without instancing: every shared space is your single-player instance decorated by presence events. Parking is diegetic — the ship stays put while you're aboard a hulk.

**Stress and recovery.** Skilled play accumulates stress; degradation is a curve, never a cliff — stressed players are worse, not helpless. Recovery is a room property: slow on the pad, fast in the bar, faster with an entertainer whose cabinet accelerates an engine fueled by audience engagement (chat, tips, emotes, counter-play). Entertainer pay is graded from the performance log; an AFK bot in an empty room earns nothing. Stress tolerance is the veteran's axis: longer arcs, not bigger numbers.

## 8. Networking — Async-First

Simultaneous action is entirely opt-in. The server is a database, a message bus, and a verification service — never a game loop.

| Tier | Contents | Latency | Mechanism |
|---|---|---|---|
| 0 | your inputs | 0 ms | client-authoritative, always |
| 1 | presence: crowds, ship takeoffs, chat | 100 ms–2 s | pub/sub events, cosmetic, sampled |
| 2 | shared state: blackjack hands, bar stools, board contracts, market | turn-scale | transactional rows, atomic claims |
| 3 | adversarial realtime: PVP, twitch co-op | realtime | opt-in only: lockstep relay or server authority |

Rules of the model:

- **Shared things are inventory rows; shared space is decoration.** Contention is a database transaction, not physics.
- **Ghosts.** Input logs are replays, so translucent ghosts render inside your instance — a friend's HULK route, the RIG lane beside you, a takeoff on the pad. Anti-cheat exhaust is the async social content.
- **Co-op sessions are rooms, not worlds.** N players, M minutes, spawned on demand, freed at the end. The cost metric is *max concurrent sessions* (the cheapest server honestly advertises "1 co-op session, 2 players"), and the queue is diegetic — the cabinet has a busy sign. Lockstep input relay means the server never simulates: post-hoc verification *punishes* cheating, live authority on beefy servers *prevents* it. Lockstep's input delay is acceptable in co-op, not in twitch PVP.
- **Wings** in the shipped game are host-authoritative over Steam Networking Sockets: shared chat, shared payouts, convoy-as-cosmetics, ghosts — until both parties enter a session.

## 9. Economy, Provenance & Death

**Faucets and the pit.** Every cabinet is a faucet with a hold percentage. The admin suite is casino management: per-cabinet payout tuning (the hold), bet caps, comps, back-offs of suspected bots. The blackjack sims are the credential — every cabinet's expected value gets modeled before it ships.

**Flows.** Credits in from cabinet results; out to drinks, tips, repairs, clones, debt service.

**Death.** Clones are extra lives — arcade continues as lore, bought in advance. Loss rules are deterministic and known, never random: players tolerate stakes, not theft. Death spawns a derelict instance — your ship and cargo become someone else's HULK run; contents decay and scatter, so loss stings but recovery is play. Wings can fly the recovery mission. Debt is tradeable, and bought debt becomes bounty gameplay. Death policy is per-server charter legislation.

**Provenance.** Every minted item carries chain of custody; item passports cross warp gates; hardcore-origin items trade as luxury goods. Customs flags suspected real-money trades — an established item teleporting to a day-old account for no consideration is a pattern most MMOs cannot see.

## 10. Federation, Charters & Monetization

Federation is long-horizon, but the policy is fixed now: monetization rules cannot be retrofitted after ecosystems form.

**Charter.** Each server publishes a signed block shown at the warp gate before jump: population, capability tiers and concurrency caps, PVP flag, death policy, item bans, reputation, federation status. Caps are auto-detected by a boot benchmark, not self-declared — an overdeclared server is a lag trap.

**Capability is a dial, not a wall.** A free-tier async-only server and a beefy co-op server run the same economy, cabinets, provenance, and society; capability gates only who shares a live simulation. Communities fragment by vibe, never by hosting tier.

**Warp gates are the venue.** You materialize in the destination server's bar — cantina as embassy, loading screen, customs house. Server culture is the content (the Space Station 13 lesson).

**Monetization**, standard set by the flagship instance:

1. Pay-to-enter is honest — subscriptions and cover charges fund operations.
2. Cash buys cosmetics and access, never in-game value. The boundary is one-way and hard. No cash-to-chips, ever: credit betting is gameplay, cash-in is a casino-licensing problem. No loot boxes; no randomized paid cosmetics.
3. Commissioned cosmetics may not grant readability or camouflage advantage.
4. The flagship demonstrates the norm: cheap, honest, subscription- and cosmetics-funded.

## 11. Release Framing & Demo Slice

Ship single-player first. The server is a library before it is a process before it is a node: embedded module (SQLite; the manifest plus provenance ledger *is* the save file) → local process → federated node. Every code path survives each promotion; online play is a persistence swap, not a rewrite.

The demo is one mission chain that touches every verb:

> take a contract at the board → fight off the pad and out to the hulk (BELT) → dock and board (the room) → clear security to the vault (HULK) → hack the door while robots converge (HACK, unpaused) → haul the loot out heavy → feel the mass on the descent (LANDER) → land, cash out at the bar, buy the clone.

The slice is proven when a stranger feels the systems touching — a sluggish lander because the hold is full, armor that mattered in the hulk. Until that chain sings, nothing else scales.

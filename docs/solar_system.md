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

| URL | Content | Planet |
|---|---|---|
| `dunaway.io/` | **the hub** (this project) | — |
| `lunp.dunaway.io` | perilune | planet 1 — innermost = newest game |
| `cola.dunaway.io` | platinumbelt | planet 2 |
| `pdef.dunaway.io` | pointdefense | planet 3 |
| `phix.dunaway.io` | phix | planet 4 — outermost = oldest game |
| station (on the hub map) | → `bj21.dunaway.io` (Numero, new tab) + ship customization | orbit between planets 2 and 3 |
| `irc.dunaway.io` | ergo websocket listener | — |
| `hist.dunaway.io`, `rego.dunaway.io` | hivestrike, regolith — stay up, **not** in the system (unfinished) | — |

New games append as planets (innermost = newest); hivestrike and regolith join when
finished. `tools/games.mjs` is the single source of truth for local dir → remote name →
planet order.

## 4. World model

- **Map**: unbounded-feeling flight on a torus that wraps at `±1.5·R_max` (beyond the
  outermost orbit) — flying off one edge drops you on the opposite side. Wrap-seam
  ghost rendering near the boundary so the wrap reads.
- **Sizing (automatic)**: N planets → `R_max` chosen so fast travel sun→planet N takes
  ~15 s at main-engine speed with the turn-and-burn profile; orbit radii
  `r_i = R_max / k_i^{2/3}`, periods `T_i = 24h / k_i`, `k_i = (N/i)^{3/2}` — planet N
  completes exactly one revolution per 24 h UTC; inner planets run the true Kepler
  ratio faster. Station orbit radius is `sqrt(r_{⌈N/2⌉}·r_{⌈N/2⌉+1})` (Kepler-consistent
  geometric mean). The sun's `μ_sun = ω_N²·R_max³`, so every prescribed UTC orbit is
  exactly a free orbit under real gravity — motion, slingshots and captures all agree.
  Absolute speeds are low (planet N circles at ~1 px/s): the system is slow and
  majestic; the ship is the fast thing on the map.
- **UTC lock**: every body's angle is `θ_i(t) = θ0_i + ω_i·(t − t0)`, evaluated from
  wall clock every frame — all clients see the same sky, reloads never desync, and
  server + client agree by construction.
- **No collisions anywhere.** Nothing is solid. Gravity is the only interaction;
  docking is a velocity lock (§7).
- **Spawn**: riding the station's orbit, ~600 px behind the station, at exact circular
  speed `v = √(μ_sun/r)` — matched to the station, outside its (nonexistent) SOI, and
  the station is guaranteed on screen: **boot framing** centers the camera between ship
  and station and fits the zoom until the first movement input, then normal follow +
  speed-zoom (ceiling 0.7) takes over. Walk away and the ship stays in a stable low
  orbit on the station's own orbit radius — nothing decays it: there is no
  friction in the hub at all (Newtonian, section 5).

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

- Sun: `mu_sun` tuned for the spawn orbit (section 4). Weak enough that a lazy pilot
  drifts sunward slowly; a proximity alert + gentle auto-eject assist near the sun
  (no death — this is a menu).
- Planets: two-body `mu_p` inside a Laplace SOI, `r_soi = 900 + 200*i` (1100-1700).
  **The station is massless** — `mu = 0`, `soi = 0`: it orbits the sun, it is not
  planet-sized; it teaches and docks, it does not pull. Inside an SOI
  the ship integrates the planet's gravity inertially (inherits orbital
  velocity on entry, so real captures and slingshots happen). Leapfrog split
  (half kick, drift, half kick) — symmetric, so bound orbits do not spiral.
- Camera: follows the ship, zooms out mildly with speed; inside an SOI it targets the
  planet and draws fading gravity-well rings.

## 7. Docking

- Prompt when within `1.2*r_p` of a planet/station at relative speed < 60 px/s:
  `SPACE / CLICK / TAP — <NAME>`.
- Docked when the player presses **T** inside the dock band (within 40 px of
  the surface at relative speed < 15): velocity locks to the body's
  (`v := v_body`), and floating text **`DOCKED — <NAME>`** rises from the ship
  and fades (~1.5 s). The dock is explicit — nothing auto-sticks.
- While docked, FIRE opens the game (station: Numero in a new tab). Any thrust undocks,
  leaving at the body's velocity (you leave in orbit).

## 8. Fast travel (ESC menu)

- ESC lists planets + station in orbital order (inner top): name, DAILY high, YOU best,
  now-playing count. Selecting draws a compass arrow to the (moving) target and offers
  **FAST TRAVEL**.
- Turn-and-burn: the planner solves a straight-line intercept of the target's *future*
  position (arrival time from distance / effective cruise), compensates the ship's own
  rotation time (real `rotAccel`/`maxRot` limits), then burns: accelerate toward the
  target, **flip once** when the remaining distance fits the braking budget (measured
  to the ARRIVAL radius — low orbit + 120 / dock band + 20 — not the SOI edge, so the
  main-engine brake carries the ship into the well and the RCS-only insert has just
  the last ~120 px to circularize; no slow last mile), then decelerate on the main
  engine. Transfer burns use zero RCS; **maneuvering thrusters are only for the
  circularization**. Uncapped — trips peak > 1,700 px/s (phix ~30 s from spawn).
- Runs against full gravity (SOI handoffs included); a 10 Hz replan corrects drift.
  Arrival: planets — low circular orbit (`r + 80`, tangential = `v_circ`); station —
  at rest in the dock band, one T press from docking. **Movement input cancels
  instantly** (`AUTOPILOT OFF`); ESC / FIRE / R do not.
- Fast travel is NOT torus-aware: the plain delta always crosses the system center,
  never the seam.

## 9. Radar ping

- Key `R` (pad: PING), same sound effect as platinumbelt (`sound.ts` ping), no gameplay
  purpose — pure cool.
- Visual: an expanding circular sweep from the ship; planets, the station, and ghost
  ships swept by the front get a phosphor highlight pulse + a brief label glow.

## 10. Planet and station visuals (vector generators, deterministic)

Two generators, seeded by `hash(game id)` so every client renders identical planets
with zero assets. Two colors per planet, taken from the game's own palette:

| Body | Generator | Base | Accent |
|---|---|---|---|
| perilune (1, rocky) | rocky | `#9fdcff` pale ice | `#ffffff` |
| platinumbelt (2, rocky) | rocky | `#00ffcc` | `#ff8800` |
| pointdefense (3, gas) | gas giant | `#66ffff` | `#ffff66` |
| phix (4, gas) | gas giant | `#ff00ff` | `#ff5500` |
| station | ring-station (wheel + spokes + bay) | `#34d399` | `#ffffff` |

- **Rocky**: noise-displaced limb (rough silhouette), 8-20 craters with sun-lit rims
  and dark floors, 2-3 maria blotches. Reads as the moon.
- **Gas giant**: 7-12 bands in the two colors with wavy, slowly drifting boundaries
  (~0.1 Hz, same seed everywhere) + 1-2 oval storms per band edge, limb darkening.
  Reads as Jupiter/Uranus.
- Inner half rocky, outer half gas giants (N=4, so 2 + 2). Each game's two colors are
  sampled from its own code (table above is the initial audit; re-audit on reskin).
- Labels (scale-free): name, `DAILY <score>`, `YOU <best>`, NOW PLAYING names (<= 6,
  `+n more`). Name label survives far zoom; details fade with distance.

## 11. Game overlay

- FIRE on a planet opens a full-window **same-origin iframe** (`/lunp/`, `/cola/`,
  `/pdef/`, `/phix/` reverse-proxied by the hub's nginx onto the game containers), over
  the live canvas — IRC and presence keep running underneath.
- **Pause injection**: hub sends `postMessage({type:'sv:pause'})` / `sv:resume`; a
  ~10-line shim in each game's `index.html` calls `game.loop.sleep()/wake()` + scene
  pause. Game logic untouched. ESC inside the overlay pauses + returns to flight (the
  hub captures ESC; the iframe never sees it).
- Scores: game-over paths `postMessage({type:'sv:score', score})` to hub to `hubd`.
  Personal bests also read the existing localStorage keys. Planets show
  `DAILY <server daily high> / YOU <personal best>`.
- **Numero**: the station's FIRE opens `bj21.dunaway.io` in a new tab (cross-origin;
  multiplayer upgrade is out of scope for now). Embedding + pause there is phase-5
  material. Ship customization (section 15) lives on the station too — hub-side panel.

## 12. Standard touch layout (overlay + hub flight)

Detection: `(pointer: coarse)` means touch; orientation by viewport aspect.
Desktop/laptop: game fitted to the full window, **no visible controls**.

```text
TOUCH portrait (h > w)        TOUCH landscape (w > h)       DESKTOP
+----------------+            +------+ +--------------+   +----------------+
| game,          | width-fit  | pad  | | game,        |   | game fitted to |
| top            |            | left | | height-fit,  |   | the full window|
+----------------+            |      | | centered     |   | (no controls)  |
| pad,           |            +------+ +--------------+   +----------------+
| underneath     |            pad on either side
+----------------+
```

- **Shared pad module** (hub-owned CSS/TS; games opt in via the overlay): virtual
  joystick (drag anywhere = RCS), **ENG**, **FIRE/A**, **PING**, **PAUSE**. The hub's
  own flight uses the same pad — one muscle-memory set site-wide.
- Games' existing bespoke touch DOM (platinumbelt GBA layout, phix d-pad, perilune
  volume row) is **replaced by the shared pad in overlay mode only**; keyboard/mouse
  behavior is untouched. Ported game-by-game with harnesses green, like the TS port.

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

- **Default names**: MGS-villain pattern — adjective/noun + animal ("Decoy Octopus",
  "Revolver Ocelot"). Curated list in `hub/names.ts` (~120 x ~120, about 14k combos),
  no dupes live at once. Editable at the station.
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

The existing landing page stays served at `/list/` (linked as **SIMPLE LIST** in the
hub corner and as `noscript` content). The hub falls back to it automatically on JS
error, missing WebGL, `prefers-reduced-motion`, or a 15 s boot timeout. Nothing
removes the list; the hub is additive.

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

## 20. Automated tests (`tools/hub-devkit/`, Node, pure-TS sim)

- Kepler: period of planet N = 24 h; `r_i`/`T_i` pairs satisfy Kepler's third law;
  UTC-lock determinism (same t, same angle on two instances).
- SOI: energy conservation across a boundary handoff; capture stability (10 min sim).
- Fast travel: for every planet pair + station — ends inside the target SOI, relative
  speed < 5 px/s, total time within budget, no target overshoot.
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
| station | Numero (new tab) + customization menu (SHIP / PLAY NUMERO / CLOSE); dockable; INNERMOST object, spawn rides its orbit (owner) |
| docking | matched-speed lock + rising `DOCKED — <NAME>` float (owner) |
| fast travel | turn-and-burn with gravity, target-motion + rotation compensation, NO speed limit; planets end in a low orbit, satellites end docked (owner) |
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
| tutorial | platinumbelt per-input glyphs, 2x text, 20 s cap (owner) |
| station hint | `PRESS ESC — FAST TRAVEL MENU` near the station until the menu is opened once (design) |
| spawn framing | boot framing (camera between ship + station, zoom fits) until first movement; station guaranteed on screen (owner, 2026-11-29 handfly 3) |
| station mass | massless — mu = 0, soi = 0; it orbits the sun, it is not planet-sized (owner, handfly 3) |
| fast travel braking | all braking on the main engine (turn-and-burn); RCS only circularizes; flip measured to the arrival radius (owner, handfly 3) |
| autopilot cancel | movement input cancels instantly; ESC/FIRE/R are intentional and do not (owner, handfly 3) |

## 22. Later / out of scope

Numero multiplayer + embed; hivestrike + regolith planets; elliptical orbits;
retiring the flat landing page; chat bots; accounts/persistence beyond presence.

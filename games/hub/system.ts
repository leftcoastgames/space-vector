/**
 * system — the hub's pure world model: UTC-locked Kepler orbits.
 * Produces: TUNE, the ephemeral table + queries (positions/velocities/SOI), the belt/comet/spawn, wrap helpers, gravity, stepShip, the match/autopilot guidance stack and predictPath.
 * Consumes: nothing environmental: no DOM, no Phaser, no wall clock; time t is always a parameter (the Node harnesses run this exact code).
 */
// Design doc: docs/solar_system.md (sections 4-9). Friction does not exist
// here: the hub is pure Newtonian flight, plus an explicit MATCH SPEED
// command against a selected target.

export const TUNE = {
    RCS_ACC: 115,          // maneuvering thrusters: platinumbelt constants
    ROT_ACC: 5.0,
    MAX_ROT: 3.4,
    MAIN_ACC: 253,         // main engine at spool 1
    SPOOL_UP: 2.2,
    SPOOL_DOWN: 5.0,
    ROT_DAMP: 2.0,         // mild angular damping when not rotating
    DT_MAX: 0.05,
    ST_PROMPT_ALT: 60,     // station prompt band, px off the hull (encloses
                           // the dock band: 60 > ST_DOCK_DIST)
    ST_PROMPT_SPEED: 60,   // max relative speed for the station prompt, px/s
    ST_DOCK_DIST: 40,      // station dock band, px off the hull
    ST_DOCK_SPEED: 15,     // relative speed while docking
    SUN_ALERT_R: 400,      // proximity alert radius around the sun
    MATCH_TOL: 6,          // relative speed at which MATCH SPEED completes
                           // (== the servo's hold band: it stops thrusting
                           // below this, so the two must agree)
    ORBIT_BAND: 10,        // insertion tolerance on the orbit radius, px
    ORBIT_V_TOL: 5,        // insertion tolerance on the orbit speed, px/s
    V_MATCH: 20,           // brake release: the retrograde burn hands the ship
                           // over at <= V_MATCH px/s relative — the thrusters
                           // null that in ~0.2 s (RCS_ACC dwarfs the well's
                           // pull), so the brake never chases zero
    V_LATCH: 250,          // below this relative speed the brake freezes its
                           // retrograde heading: a wrapping or shrinking
                           // vector rotates faster than the nose can usefully
                           // track, and chasing it was both the spin and the
                           // engine flicker
    BRAKE_CONE: 0.55,      // rad: the main engine lights only with the nose
                           // inside this cone of retrograde (the old velocity
                           // servo fired through 87 deg of error, spinning).
                           // 0.55 keeps a wrapping recovery lit through the
                           // turn instead of flickering on the cone edge
    COAST_BAND: 300,       // px of stop-point slack the brake tolerates before
                           // cutting the engine to coast: an early flip on an
                           // odd start would stop well short of the ring, so
                           // the brake glides until the algebra closes the
                           // gap (wide band: at most one cut, no chatter;
                           // a calibrated trip rides one continuous burn)
    ZERO_SEC: 2.5,         // budget for the RCS null of the residual: never
                           // chase zero inside a well past this; the
                           // circularize finishes anything left over
    SAFE_DIVE_PAD: 100,    // dip allowance under the orbit, px: the safe
                           // floor the flip algebra must clear, holding the
                           // closest approach >= r + 15 on every leg
    CTL_SEC: 10,           // seconds the control-hint list stays on screen
    NULL_T: 2,             // s: the burn's cross-track nuller time constant:
                           // the off-axis thrust that cancels the aim error's
                           // lateral velocity; damped by construction, speed-
                           // independent (an angular lead of any gain crawls
                           // at tau = v/(A*k) once the ship is at speed)
    T_TURN: 1.7,           // measured 180 deg PD turn time, s: the flip
                           // coasts through it with the engine dark
    A_EFF: 253 * 0.82,     // planner's effective accel (spool ramp average)
};

// the flip's coast lead, s: the turn itself, plus the spool-up deficit the
// brake pays on re-ignition (the SPOOL_UP ramp's integral — the engine was
// dark for the whole turn, so spool is zero when it relights), plus the
// spool-DOWN prograde thrust the ship still gets for ~0.2 s after the flip
// frame (the spool decays through 0.02 while pointed at the planet — real
// Δv the stop algebra must budget or the brake bottoms deep)
const T_LEAD = TUNE.T_TURN + 1 / TUNE.SPOOL_UP + 1 / TUNE.SPOOL_DOWN;

export const N_PLANETS = 8;
export const DAY = 86400;              // the outermost planet's period, s
export const R_MAX = 22000;            // outermost orbit radius, px
export const TORUS = 1.5 * R_MAX;      // the map wraps at +/−TORUS
// mu_sun chosen so planet N's prescribed UTC orbit is exactly a free orbit:
export const MU_SUN = Math.pow(2 * Math.PI / DAY, 2) * Math.pow(R_MAX, 3);

export type BodyKind = 'rocky' | 'gas' | 'station' | 'belt';

// The asteroid belt's annulus (declared early: the belt's BODIES entry and
// its helpers both read these). Sits in the 4h–6h Kepler gap (6668–8732)
// with clearance from planet 4's SOI edge (6993) and planet 5's (8132).
export const BELT_R0 = 7060;           // inner radius of the belt annulus, px
export const BELT_R1 = 7800;           // outer radius
export const BELT_MID = (BELT_R0 + BELT_R1) / 2;

/** One gravitational body: a planet, the moon, a station, or the belt. */
export interface BodyDef {
    id: string;            // game dir name; stations + the belt excepted
    name: string;          // display name
    dir: string;           // local dev path segment (devserver serves repo root)
    hubPath: string | null; // live iframe path on the hub origin (null: none)
    bestKey: string | null; // localStorage key this game stores its high score under
    url: string | null;    // external link for non-embedded games (Numero)
    kind: BodyKind;
    parent: string;        // frame this body's motion is composed in ('sun',
                           // or a planet for satellites: the moon, stations)
    r: number;             // visual radius, px
    lowOrbit: number;      // fast-travel target orbit RADIUS (from center), px
    soi: number;           // sphere of influence radius, px
    mu: number;            // standard gravitational parameter, px^3/s^2
    orbitR: number;        // orbit radius in the parent frame, px
    omega: number;         // orbital angular speed, rad/s (UTC-locked)
    theta0: number;        // phase at t = 0 (Unix epoch)
    colors: [string, string];
    seed: number;
    soon?: boolean;        // navigable, but not wired for play yet
}

// Orbital periods in hours, inner to outer: the design's eight slots.
const PERIODS_H = [1, 2, 3, 4, 6, 8, 12, 24];
// SOI radii, solved so no planet's SOI ever intersects another's. The
// constraint is adjacent-only (nested circular orbits make it transitive:
// if SOI1+SOI2 < r2-r1 and SOI2+SOI3 < r3-r2 then SOI1+SOI3 < r3-r1). The
// tightest gap is the 3h/4h pair (1163 px at conjunction): planet 3's SOI
// holds the moon system (545+200+40) + the customization station, planet 4's
// (370) holds numero's whole dock band (240+88=328) with margin.
const SOIS = [1000, 430, 785, 370, 600, 700, 1400, 3000];
const THETA0 = [0.3, 1.1, 2.0, 2.9, 3.8, 4.7, 5.6, 0.7];

type PlanetSpec = Pick<BodyDef, 'id' | 'name' | 'dir' | 'hubPath' | 'bestKey' | 'url' | 'kind' | 'r' | 'colors' | 'seed' | 'soon'>;

/** Seeded two-tone palette for the unclaimed ghost planets: hue walks the
 * golden angle so the ghosts differ; hex because Phaser parses hex strings. */
/** The two phosphor colors of a synthetic ghost, hashed from its seed. */
function ghostColors(seed: number): [string, string] {
    const h = (seed * 137.508) % 360;
    const hex = (hh: number, s: number, l: number): string => {
        const c = (1 - Math.abs(2 * l - 1)) * s;
        const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
        const m = l - c / 2;
        let r = 0, g = 0, b = 0;
        if (hh < 60) { r = c; g = x; } else if (hh < 120) { r = x; g = c; }
        else if (hh < 180) { g = c; b = x; } else if (hh < 240) { g = x; b = c; }
        else if (hh < 300) { r = x; b = c; } else { r = c; b = x; }
        const to = (v: number): string => Math.round((v + m) * 255).toString(16).padStart(2, '0');
        return `#${to(r)}${to(g)}${to(b)}`;
    };
    return [hex(h, 0.85, 0.6), hex((h + 40) % 360, 0.8, 0.82)];
}

const PLANETS: PlanetSpec[] = [
    { id: 'ghost1', name: '????', dir: '', hubPath: null, bestKey: null, url: null, kind: 'rocky', r: 60, colors: ghostColors(101), seed: 101, soon: true },
    { id: 'ghost2', name: '????', dir: '', hubPath: null, bestKey: null, url: null, kind: 'rocky', r: 65, colors: ghostColors(102), seed: 102, soon: true },
    { id: 'pointdefense', name: 'POINT DEFENSE', dir: 'pointdefense', hubPath: '/pointdefense/', bestKey: 'pdHighScore', url: null, kind: 'rocky', r: 70,
      colors: ['#66ffff', '#ffff66'], seed: 33 },
    { id: 'regolith', name: 'REGOLITH', dir: 'regolith', hubPath: '/regolith/', bestKey: null, url: null, kind: 'rocky', r: 60,
      colors: ['#c9a86a', '#f2e3c1'], seed: 55, soon: true },
    { id: 'phix', name: 'PHIX', dir: 'phix', hubPath: '/phix/', bestKey: 'phixHighScore', url: null, kind: 'gas', r: 95,
      colors: ['#ff00ff', '#ff5500'], seed: 44 },
    { id: 'hivestrike', name: 'HIVESTRIKE', dir: 'hivestrike', hubPath: '/hivestrike/', bestKey: null, url: null, kind: 'gas', r: 90,
      colors: ['#d7ff5e', '#7fe0ff'], seed: 66, soon: true },
    { id: 'ghost3', name: '????', dir: '', hubPath: null, bestKey: null, url: null, kind: 'gas', r: 105, colors: ghostColors(103), seed: 103, soon: true },
    { id: 'ghost4', name: '????', dir: '', hubPath: null, bestKey: null, url: null, kind: 'gas', r: 115, colors: ghostColors(104), seed: 104, soon: true },
];

/** All bodies: the eight planets inner to outer, then the satellites (the
 * moon, both stations) and the belt entry (a place with game wiring, not a
 * gravitational body). */
export const BODIES: BodyDef[] = (() => {
    const out: BodyDef[] = [];
    PLANETS.forEach((p, idx) => {
        const hours = PERIODS_H[idx];
        const orbitR = R_MAX * Math.pow(hours / 24, 2 / 3);
        out.push({
            ...p,
            parent: 'sun',
            orbitR,
            // KEPLER-DERIVED: omega = sqrt(mu_sun / r^3). MU_SUN is anchored
            // to the 24 h slot (line above), so this is numerically identical
            // to 2*pi/(hours*3600) for every slot: but derived, so the
            // kinematics can never drift from the gravity model.
            omega: Math.sqrt(MU_SUN / (orbitR * orbitR * orbitR)),
            theta0: THETA0[idx],
            soi: SOIS[idx],
            // mu = 100 r^2: the soft-well convention: gravity at the target
            // orbit is an order below the RCS, so thrusters-only capture holds
            mu: 100 * p.r * p.r,
            lowOrbit: p.r * 2 + 80,
        });
    });
    const muOf = (id: string): number => out.find((q) => q.id === id)!.mu;
    const satOmega = (mu: number, orbitR: number): number => Math.sqrt(mu / (orbitR * orbitR * orbitR));
    // PERILUNE: a MOON of planet 3, riding the OUTER part of the planet's
    // SOI (stations sit inside). Small and dense (200 r^2 — the well has to
    // dominate planet 3's tides). Orbit 545 / SOI 200: the band (345-745)
    // stays above planet 3's landing-ellipse pump (~306) and inside planet
    // 3's SOI with margin; the moon's own landing orbits coast at <= 128
    // (measured), well inside 200. Leads to the Perilune game.
    out.push({
        id: 'perilune', name: 'PERILUNE', dir: 'perilune', hubPath: '/perilune/', bestKey: 'lpHighScore', url: null,
        kind: 'rocky', r: 30, colors: ['#9fdcff', '#ffffff'], seed: 11,
        parent: 'pointdefense', orbitR: 545, omega: satOmega(muOf('pointdefense'), 545), theta0: 2.4,
        soi: 200, mu: 200 * 30 * 30, lowOrbit: 30 * 2 + 80,
    });
    // THE CUSTOMIZATION STATION: orbits planet 3 on the INNER part of the
    // planet's SOI: below the moon's SOI band (345), so the spawn orbit
    // (which rides this station) is never moon-captured. Massless.
    out.push({
        id: 'customization', name: 'CUSTOMIZATION', dir: '', hubPath: null, bestKey: null, url: null,
        kind: 'station', r: 14, colors: ['#34d399', '#ffffff'], seed: 7,
        parent: 'pointdefense', orbitR: 240, omega: satOmega(muOf('pointdefense'), 240), theta0: 1.2,
        soi: 0, mu: 0, lowOrbit: 14 + TUNE.ST_DOCK_DIST + 20,
    });
    // THE NUMERO STATION: orbits planet 4 on the inner part of its SOI.
    // Massless; hosts the Numero link.
    out.push({
        id: 'numero', name: 'NUMERO', dir: '', hubPath: null, bestKey: null,
        url: 'https://bj21.dunaway.io', kind: 'station', r: 28, colors: ['#ffd76e', '#ffffff'], seed: 8,
        parent: 'regolith', orbitR: 240, omega: satOmega(muOf('regolith'), 240), theta0: 4.0,
        soi: 0, mu: 0, lowOrbit: 28 + TUNE.ST_DOCK_DIST + 20,
    });
    // THE ENCABULATOR STATION: in SOLAR orbit — the clear gap between
    // hivestrike (8h, SOI edge 11260) and the outermost ghost (12h, SOI from
    // 12459): orbitR 11800 never touches either. Massless (soi 0), so it
    // never captures; it toasts COMING SOON on interact (#71). Coming soon:
    // the station's panels bake like the customization wings (its colors).
    out.push({
        id: 'encabulator', name: 'ENCABULATOR', dir: '', hubPath: null, bestKey: null, url: null,
        kind: 'station', r: 24, colors: ['#3d5a80', '#8fc1e3'], seed: 9, soon: true,
        parent: 'sun', orbitR: 11800, omega: Math.sqrt(MU_SUN / (11800 * 11800 * 11800)), theta0: 2.2,
        soi: 0, mu: 0, lowOrbit: 24 + TUNE.ST_DOCK_DIST + 20,
    });
    // THE SCHUSS AND RIG MOONS: a pair around PHIX (the 6h gas giant — an
    // empty SOI of 600). Coming soon: both toast on interact (#71). Small
    // and dense (100 r^2), orbits clear of phix's landing pump (its
    // lowOrbit is 270): schuss rides 340 (SOI 60, inner edge 280) and rig
    // rides 480 (SOI 70, inner edge 410), so a phix landing orbit never
    // enters either well, and the pair never touches (400 vs 410).
    out.push({
        id: 'schuss', name: 'SCHUSS', dir: '', hubPath: null, bestKey: null, url: null,
        kind: 'rocky', r: 16, colors: ['#bcd8ee', '#ffffff'], seed: 12, soon: true,
        parent: 'phix', orbitR: 340, omega: satOmega(muOf('phix'), 340), theta0: 1.6,
        soi: 60, mu: 100 * 16 * 16, lowOrbit: 16 * 2 + 80,
    });
    out.push({
        id: 'rig', name: 'RIG', dir: '', hubPath: null, bestKey: null, url: null,
        kind: 'rocky', r: 18, colors: ['#ff9ec7', '#e6d9ff'], seed: 13, soon: true,
        parent: 'phix', orbitR: 480, omega: satOmega(muOf('phix'), 480), theta0: 3.4,
        soi: 70, mu: 100 * 18 * 18, lowOrbit: 18 * 2 + 80,
    });
    // THE ASTEROID BELT: between planets 4 and 5 — a PLACE, not a body. The
    // entry carries the game wiring plus a guide radius for menu/minimap;
    // fast travel aims at a per-trip virtual point on the annulus (beltTarget).
    out.push({
        id: 'platinumbelt', name: 'PLATINUM BELT', dir: 'platinumbelt', hubPath: '/platinumbelt/', bestKey: 'collisteroidsHighScore', url: null,
        kind: 'belt', r: 0, colors: ['#00ffcc', '#ff8800'], seed: 22,
        parent: 'sun', orbitR: BELT_MID, omega: Math.sqrt(MU_SUN / (BELT_MID * BELT_MID * BELT_MID)), theta0: 0,
        soi: 0, mu: 0, lowOrbit: 0,
    });
    return out;
})();

// ------------------------------------------------------------ lookups ---
// The ephemeris used to re-derive trig per bodyPos call and re-find parents
// with a linear BODIES scan — the predictor alone made ~70k bodyPos calls
// per replan (~19 ms p95 on potato, docs/hub_performance_plan.md §4.1).
// Everything is resolved once here; the tables below turn the whole
// per-frame ephemeris into ~24 trig evaluations.

const BY_ID = new Map<string, BodyDef>(BODIES.map((b) => [b.id, b]));
const PARENT_IDX: number[] = BODIES.map((b) => (b.parent === 'sun' ? -1 : BODIES.findIndex((q) => q.id === b.parent)));
const INDEX_OF = new Map<BodyDef, number>(BODIES.map((b, i) => [b, i]));

/** All bodies' solar-frame positions/velocities at one time stamp: built
 * ONCE per frame (or per predictor step) instead of per bodyPos call.
 * Parents compose in a single forward pass (every parent sits at a lower
 * index than its satellites by construction). */
export interface EphemTable {
    t: number;
    body: BodyDef[];
    x: Float64Array;
    y: Float64Array;
    vx: Float64Array;
    vy: Float64Array;
}

/** Build a fresh table stamped at t. */
export function buildEphem(t: number): EphemTable {
    return buildEphemInto({ t, body: BODIES, x: new Float64Array(BODIES.length), y: new Float64Array(BODIES.length), vx: new Float64Array(BODIES.length), vy: new Float64Array(BODIES.length) }, t);
}

/** Refill an existing table at t (the predictor re-stamps one table per
 * step instead of allocating). */
/** Fills an ephemeral table: every body's position/velocity at time t. */
export function buildEphemInto(e: EphemTable, t: number): EphemTable {
    for (let i = 0; i < e.body.length; i++) {
        const b = e.body[i];
        const a = b.theta0 + b.omega * t;
        const px = Math.cos(a) * b.orbitR;
        const py = Math.sin(a) * b.orbitR;
        const s = b.omega * b.orbitR;
        const pvx = -Math.sin(a) * s;
        const pvy = Math.cos(a) * s;
        const pi = PARENT_IDX[i];
        if (pi < 0) {
            e.x[i] = px;
            e.y[i] = py;
            e.vx[i] = pvx;
            e.vy[i] = pvy;
        } else {
            e.x[i] = e.x[pi] + px;
            e.y[i] = e.y[pi] + py;
            e.vx[i] = e.vx[pi] + pvx;
            e.vy[i] = e.vy[pi] + pvy;
        }
    }
    e.t = t;
    return e;
}

/** The body whose SOI contains the point — table form of soiAt (squared
 * distances, no trig). `ahead` shifts the rows by that many seconds, so
 * the predictor reads mid-step containment without a rebuild. */
/** The body whose SOI contains a point (optionally sampled `ahead` seconds into the future). */
export function soiAtTable(tbl: EphemTable, gx: number, gy: number, ahead = 0): BodyDef | null {
    let best: BodyDef | null = null;
    let bestD = Infinity;
    for (let i = 0; i < tbl.body.length; i++) {
        const b = tbl.body[i];
        if (b.soi <= 0) continue;
        const dx = gx - (tbl.x[i] + tbl.vx[i] * ahead);
        const dy = gy - (tbl.y[i] + tbl.vy[i] * ahead);
        const d2 = dx * dx + dy * dy;
        if (d2 < b.soi * b.soi && d2 < bestD) { best = b; bestD = d2; }
    }
    return best;
}

/** isCaptured against a table — same bound-orbit test, no trig. */
export function isCapturedTable(tbl: EphemTable, b: BodyDef, x: number, y: number, vx: number, vy: number): boolean {
    if (b.mu <= 0) return false;
    const i = INDEX_OF.get(b)!;
    const d = Math.hypot(x - tbl.x[i], y - tbl.y[i]);
    if (d >= b.soi || d < 1) return false;
    const rvx = vx - tbl.vx[i], rvy = vy - tbl.vy[i];
    return (rvx * rvx + rvy * rvy) / 2 - b.mu / d < 0;
}

/** Table row reads by body (small allocations; ~2 dozen per frame in the
 * update loop, each replacing a trig pair). */
/** A body's position from the ephem table (already seam-resolved). */
export function ephPos(tbl: EphemTable, b: BodyDef): { x: number; y: number } {
    const i = INDEX_OF.get(b)!;
    return { x: tbl.x[i], y: tbl.y[i] };
}

/** A body's velocity from the ephem table. */
export function ephVel(tbl: EphemTable, b: BodyDef): { x: number; y: number } {
    const i = INDEX_OF.get(b)!;
    return { x: tbl.vx[i], y: tbl.vy[i] };
}

/** Position of a body at time t (s since the Unix epoch). Satellites
 * compose their parent's frame: the moon rides its planet, the stations
 * ride theirs (chains are at most satellite <- planet <- sun). */
/** A body's position at time t (closed-form Kepler; wraps on its own torus). */
export function bodyPos(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    const x = Math.cos(a) * b.orbitR, y = Math.sin(a) * b.orbitR;
    // virtual belt targets are duck-typed {orbitR, theta0} — not BODIES
    // members, always sun-frame
    const i = INDEX_OF.get(b);
    const pi = i === undefined ? -1 : PARENT_IDX[i];
    if (pi < 0) return { x, y };
    const pp = bodyPos(BODIES[pi], t);
    return { x: pp.x + x, y: pp.y + y };
}

/**
 * Absolute velocity of a body at time t: its local orbital motion composed
 * with its parent frame's motion. Planets compose from the sun; a future
 * satellite orbiting a planet composes from that planet: callers always
 * get the inertial (solar-frame) velocity to match against.
 */
/** A body's velocity at time t (the orbit's time derivative). */
export function bodyVel(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    const s = b.omega * b.orbitR;
    const vx = -Math.sin(a) * s, vy = Math.cos(a) * s;
    const i = INDEX_OF.get(b);
    const pi = i === undefined ? -1 : PARENT_IDX[i];
    if (pi < 0) return { x: vx, y: vy };
    const pv = bodyVel(BODIES[pi], t);
    return { x: pv.x + vx, y: pv.y + vy };
}

/** The body whose SOI contains the point, or null (solar space). */
export function soiAt(x: number, y: number, t: number): BodyDef | null {
    let best: BodyDef | null = null;
    let bestD = Infinity;
    for (const b of BODIES) {
        const p = bodyPos(b, t);
        const d = Math.hypot(x - p.x, y - p.y);
        if (d < b.soi && d < bestD) {
            best = b;
            bestD = d;
        }
    }
    return best;
}

/**
 * True when the ship is CAPTURED by the body: inside its SOI on a bound
 * (negative specific-energy) orbit relative to it: a fast flyby through
 * the SOI does not count. Planets use this as their prompt/dock state
 * (docs/solar_system.md section 7); the station is massless and never
 * captures: docking there is speed + distance (hub.ts).
 */
/** Whether a ship is gravitationally captured by the body whose SOI holds it. */
export function isCaptured(
    b: BodyDef, x: number, y: number, vx: number, vy: number, t: number,
): boolean {
    if (b.mu <= 0) return false;
    const p = bodyPos(b, t);
    const d = Math.hypot(x - p.x, y - p.y);
    if (d >= b.soi || d < 1) return false;
    const bv = bodyVel(b, t);
    const rvx = vx - bv.x, rvy = vy - bv.y;
    return (rvx * rvx + rvy * rvy) / 2 - b.mu / d < 0;
}

/** Exact circular-orbit speed at radius r around the sun. */
export function circularSpeed(r: number): number {
    return Math.sqrt(MU_SUN / r);
}

// ------------------------------------------------------ asteroid belt ---

/** Inside the playable annulus? */
export function inBelt(x: number, y: number): boolean {
    const r = Math.hypot(x, y);
    return r >= BELT_R0 && r <= BELT_R1;
}

/** Local circular (Kepler) speed at a solar radius: the belt rocks' speed. */
export function beltSpeed(r: number): number {
    return Math.sqrt(MU_SUN / r);
}

/** The nearest point of the belt "donut" to a ship position: same solar
 * angle, radius clamped inside the annulus. Fast travel aims here (the
 * point rides its own Kepler orbit once fixed at engagement). `t` anchors
 * theta0 at the ENGAGEMENT time — bodyPos later evaluates at Unix time, so
 * without the -omega*t term the point sat omega*t mod 2pi away from the
 * ship's angle: a random spot on the annulus, occasionally dead opposite. */
/** The belt rock's orbital parameters at a world position (the belt's own physics). */
export function beltTarget(x: number, y: number, t: number): { orbitR: number; theta0: number; omega: number } {
    const r = Math.hypot(x, y) || 1;
    const rr = Math.max(BELT_R0 + 30, Math.min(BELT_R1 - 30, r));
    const omega = Math.sqrt(MU_SUN / (rr * rr * rr));
    return { orbitR: rr, theta0: Math.atan2(y, x) - omega * t, omega };
}

// -------------------------------------------------------------- comet ---

// A wandering comet, purely visual: a Kepler ellipse swept honestly (mean
// -> eccentric anomaly by Newton), drawn as a white ball with an anti-sun
// tail that grows as it nears the sun. No SOI, no mu, no menu row.
const COMET_A = 9000;
const COMET_E = 0.82;
const COMET_T = 2 * Math.PI * Math.sqrt((COMET_A * COMET_A * COMET_A) / MU_SUN);
const COMET_M0 = 2.1;                  // mean anomaly at the epoch
const COMET_W = 0.9;                   // periapsis bearing

/** The comet's position, distance and tail length at time t. */
export function cometPos(t: number): { x: number; y: number; r: number; tail: number } {
    let M = (COMET_M0 + (2 * Math.PI * t) / COMET_T) % (2 * Math.PI);
    let E = M;
    for (let i = 0; i < 4; i++) E -= (E - COMET_E * Math.sin(E) - M) / (1 - COMET_E * Math.cos(E));
    const rr = COMET_A * (1 - COMET_E * Math.cos(E));
    const th = 2 * Math.atan2(Math.sqrt(1 + COMET_E) * Math.sin(E / 2), Math.sqrt(1 - COMET_E) * Math.cos(E / 2)) + COMET_W;
    return { x: Math.cos(th) * rr, y: Math.sin(th) * rr, r: rr, tail: Math.max(40, Math.min(700, 900000 / rr)) };
}

/**
 * The spawn point: a random spot on the REFIT STATION's own orbit around
 * planet 3 (radius 320, inside the moon's SOI band which starts at 340), so
 * the orbit is permanently stable — the moon can never reach it — and the
 * station itself is within ~450 px: on screen at rest zoom from frame one.
 * The phase is randomized per boot within the in-view arc; the velocity is
 * exact circular speed around the planet, so hands-off it holds forever.
 */
/** The spawn state for a fresh ship (or ghost), in a quiet pocket of the system. */
export function spawnPoint(t: number): { x: number; y: number; vx: number; vy: number; angle: number } {
    const p3 = BODIES.find((q) => q.id === 'pointdefense')!;
    const st = BODIES.find((q) => q.id === 'customization')!;
    const c = bodyPos(p3, t);
    const cv = bodyVel(p3, t);
    const sp = bodyPos(st, t);
    const aSt = Math.atan2(sp.y - c.y, sp.x - c.x);
    const ORBIT_R = st.orbitR;             // ride the station's orbit
    const spread = (80 * Math.PI) / 180;   // the in-view arc around the station
    let off = (Math.random() * 2 - 1) * spread;
    // never spawn inside the station's dock-approach bubble (60 px): a
    // degenerate on-top-of-the-station spawn trips the doorstep skip at
    // t = 0 and reads as a dock, not a spawn
    const min = 60 / ORBIT_R;
    if (Math.abs(off) < min) off = (off < 0 ? -1 : 1) * min;
    const a = aSt + off;
    const w = Math.sqrt(p3.mu / (ORBIT_R * ORBIT_R * ORBIT_R));
    const v = w * ORBIT_R;
    return {
        x: c.x + Math.cos(a) * ORBIT_R,
        y: c.y + Math.sin(a) * ORBIT_R,
        vx: cv.x - Math.sin(a) * v,
        vy: cv.y + Math.cos(a) * v,
        angle: a + Math.PI / 2,
    };
}

/** Wrap a coordinate pair onto the play disc: past the boundary radius the
 * ship re-enters at the EXACT ANTIPODE — same radius, opposite side. The
 * velocity is untouched, so an outward crossing becomes an inward entry on
 * the far side: a smooth radial wrap (the disc is the map, its rim is the
 * seam, and the minimap's border is exactly this circle). */
/** Wraps a position onto the shared torus. */
export function wrapPos(x: number, y: number): { x: number; y: number } {
    if (x * x + y * y > TORUS * TORUS) return { x: -x, y: -y };
    return { x, y };
}

/** Signed angular rate (rad/s) of the ship's motion around `body` — the
 * tidal-lock rate. A hands-off captured ship advances its nose by this each
 * second, keeping its orientation fixed RELATIVE TO THE ORBIT (prograde stays
 * prograde all the way around) — the same lock the stations render with. */
/** The tidal-stress rate a body applies to a docked ship (the docking decay). */
export function tidalRate(s: ShipState, body: BodyDef, t: number): number {
    const p = bodyPos(body, t), v = bodyVel(body, t);
    const rx = s.x - p.x, ry = s.y - p.y;
    const rvx = s.vx - v.x, rvy = s.vy - v.y;
    const d2 = rx * rx + ry * ry;
    return d2 > 1 ? (rx * rvy - ry * rvx) / d2 : 0;
}

/** THE POSITION SAVER — a parked ship's frame + circular ride. `frameId` is
 * the containing SOI body (null: deep space, framed on the sun), `d` the
 * snapshot radius in that frame, `sgn` the ship's own orbit sense. While
 * parked the ship's state is DERIVED (below), never integrated: the frame's
 * motion carries it, so a backgrounded tab or an open game scene can never
 * strand it in deep space — and it can only ever wake inside the frame it
 * parked in (a nested SOI may sweep over it; patched conics takes over). */
export interface Park {
    frameId: string | null;
    d: number;
    ang0: number;
    sgn: number;
    t0: number;
}

/** Freeze the ship into a park snapshot at time t. */
export function parkSnapshot(s: ShipState, t: number): Park {
    const frame = soiAt(s.x, s.y, t);
    const p = frame ? bodyPos(frame, t) : { x: 0, y: 0 };
    const v = frame ? bodyVel(frame, t) : { x: 0, y: 0 };
    const rx = s.x - p.x, ry = s.y - p.y;
    const rvx = s.vx - v.x, rvy = s.vy - v.y;
    const d = Math.hypot(rx, ry) || 1;
    const cross = rx * rvy - ry * rvx;
    return { frameId: frame ? frame.id : null, d, ang0: Math.atan2(ry, rx), sgn: cross >= 0 ? 1 : -1, t0: t };
}

/** Derive the parked state at time t: the frame's position plus a circular
 * ride at the snapshot radius and Kepler rate, in the ship's own orbit
 * sense. `dAng` is the per-second nose advance (the tidal lock while
 * parked). Exact for circular orbits; eccentric ones wake circularized at
 * the snapshot radius. */
/** A parked ship's pinned pose, settling only with the tidal drift. */
export function parkState(park: Park, t: number): { x: number; y: number; vx: number; vy: number; dAng: number } {
    const frame = park.frameId ? BY_ID.get(park.frameId) ?? null : null;
    const mu = frame ? frame.mu : MU_SUN;
    const p = frame ? bodyPos(frame, t) : { x: 0, y: 0 };
    const v = frame ? bodyVel(frame, t) : { x: 0, y: 0 };
    const vc = Math.sqrt(mu / park.d);
    const w = (park.sgn * vc) / park.d;
    const a = park.ang0 + w * (t - park.t0);
    const tx = -Math.sin(a) * park.sgn, ty = Math.cos(a) * park.sgn;
    return {
        x: p.x + Math.cos(a) * park.d,
        y: p.y + Math.sin(a) * park.d,
        vx: v.x + tx * vc,
        vy: v.y + ty * vc,
        dAng: w,
    };
}

/** Solar-frame delta between two points on the disc: plain subtraction —
 * distances and bearings are true on the disc (fast travel flies the
 * straight line through the middle; there is no per-axis seam to fold). */
/** The shortest torus delta from a to b (minimum image per axis). */
export function wrapDelta(ax: number, ay: number, bx: number, by: number): { x: number; y: number } {
    return { x: bx - ax, y: by - ay };
}

// ---------------------------------------------------------------- ship ---

/** The player's flight state (platinumbelt's ship feel, unbounded map). */
export interface ShipState {
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    av: number;
    spool: number;
}

/** One frame of control input (from the keyboard or the touch pad). */
export interface InputFrame {
    rcs: { x: number; y: number };   // unit-ish vector, screen-relative
    rotIn: number;                   // -1..1
    main: boolean;
}

/** The body definition for an id (throws on an unknown id). */
export function bodyById(id: string): BodyDef {
    const b = BY_ID.get(id);
    if (!b) throw new Error(`system: unknown body ${id}`);
    return b;
}

/** The shortest signed angle from cur to target. */
export function angDiff(target: number, cur: number): number {
    // O(1) wrap: spawn angles carry omega x Unix-epoch magnitude (~1.5e6
    // rad): the old while-loop walk cost ~200 us PER CALL there, which was
    // the hub's real "slow autopilot" all along
    let d = (target - cur) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    else if (d < -Math.PI) d += 2 * Math.PI;
    return d;
}

// scratch for the gravity evaluators — single-threaded, so the predictor's
// hundreds of steps per replan don't churn an object per evaluation
let GAX = 0;
let GAY = 0;
const SUN_R = 88;

/** Gravity at a point, written into (GAX, GAY): the sun always; the SOI
 * body adds its own pull (never switches frames, so captures and
 * slingshots are just ... orbits). Uniform-sphere interiors: gravity falls
 * off linearly to zero at each body's center (real mass does this): there
 * are no collisions, so a ship that flies through a planet must not hit a
 * 1/d^2 singularity. `tbl` (an ephemeris table) makes the SOI scan and the
 * body positions table reads; without it the ephemeris is computed live. */
/** Accumulates the gravitational pull of every body at a point into (gx, gy). */
function gravInto(gx: number, gy: number, t: number, tbl: EphemTable | null): void {
    let ax = 0, ay = 0;
    const r = Math.hypot(gx, gy);
    if (r > 1) {
        const ag = r < SUN_R ? (MU_SUN * r) / (SUN_R * SUN_R * SUN_R) : MU_SUN / (r * r);
        ax -= (gx / r) * ag;
        ay -= (gy / r) * ag;
    }
    const soi = tbl ? soiAtTable(tbl, gx, gy) : soiAt(gx, gy, t);
    if (soi) {
        const si = INDEX_OF.get(soi)!;
        let bx: number, by: number;
        if (tbl) {
            bx = tbl.x[si];
            by = tbl.y[si];
        } else {
            const p = bodyPos(soi, t);
            bx = p.x;
            by = p.y;
        }
        const dx = gx - bx, dy = gy - by;
        const d = Math.hypot(dx, dy);
        if (d > 1) {
            const ab = d < soi.r ? (soi.mu * d) / (soi.r * soi.r * soi.r) : soi.mu / (d * d);
            ax -= (dx / d) * ab;
            ay -= (dy / d) * ab;
        }
        // SATELLITES: the parent's pull evaluated AT the satellite is the
        // frame acceleration the patched frame is missing — the solar-frame
        // integration drops it, and a landing orbit around a moon slings
        // out within a single pass without it. Toward the parent: the moon
        // falls that way, and the ship in the moon's frame falls with it.
        const pi = PARENT_IDX[si];
        if (pi >= 0) {
            let fx: number, fy: number;
            if (tbl) {
                fx = tbl.x[pi] - bx;
                fy = tbl.y[pi] - by;
            } else {
                const pp = bodyPos(BODIES[pi], t);
                fx = pp.x - bx;
                fy = pp.y - by;
            }
            const fd = Math.hypot(fx, fy) || 1;
            const af = BODIES[pi].mu / (fd * fd);
            ax += (fx / fd) * af;
            ay += (fy / fd) * af;
        }
    }
    GAX = ax;
    GAY = ay;
}

/**
 * Advance the ship one frame: rotation, spool, thrust, gravity (sun + any
 * SOI, integrated inertially: the frame never switches, so SOI crossings
 * need no handoff and captures/slingshots are just orbits). Every body is a
 * uniform sphere: inside its surface gravity falls off linearly to zero at
 * the center (real mass does this): there are no collisions, so a ship that
 * flies through a planet must not hit a 1/d^2 singularity. Gravity uses a
 * leapfrog split (half kick, full drift, half kick): symmetric, so bound
 * orbits do not spiral. Torus wrap at the end.
 */
/** One ship integration step: gravity, thrust/fuel, rotation, wrap and the dock/park handoffs. */
export function stepShip(s: ShipState, input: InputFrame, dtRaw: number, t: number, maxDt: number = TUNE.DT_MAX, tbl: EphemTable | null = null): void {
    const dt = Math.min(dtRaw, maxDt);

    // rotation: accel toward the stick, mild damping when hands-off
    if (input.rotIn !== 0) {
        s.av += input.rotIn * TUNE.ROT_ACC * dt;
    } else {
        s.av *= Math.max(0, 1 - TUNE.ROT_DAMP * dt);
    }
    if (s.av > TUNE.MAX_ROT) s.av = TUNE.MAX_ROT;
    else if (s.av < -TUNE.MAX_ROT) s.av = -TUNE.MAX_ROT;
    s.angle += s.av * dt;

    // main engine spool jerk
    const target = input.main ? 1 : 0;
    const rate = target > s.spool ? TUNE.SPOOL_UP : TUNE.SPOOL_DOWN;
    s.spool += (target - s.spool) * Math.min(1, rate * dt);

    // thrust
    const rl = Math.hypot(input.rcs.x, input.rcs.y);
    if (rl > 0.01) {
        s.vx += (input.rcs.x / rl) * TUNE.RCS_ACC * dt;
        s.vy += (input.rcs.y / rl) * TUNE.RCS_ACC * dt;
    }
    if (s.spool > 0.02) {
        s.vx += Math.cos(s.angle) * TUNE.MAIN_ACC * s.spool * dt;
        s.vy += Math.sin(s.angle) * TUNE.MAIN_ACC * s.spool * dt;
    }

    // gravity: the sun always; the SOI body adds its own pull (never switches
    // frames, so captures and slingshots are just ... orbits). Uniform-sphere
    // interiors: gravity falls off linearly to zero at each body's center.
    // Leapfrog split (half kick, drift, half kick) — symmetric, so bound
    // orbits do not spiral under the integrator. With an ephemeris table the
    // SOI scan and body positions are table reads (the predictor's hot
    // path); without one the ephemeris is computed live.
    gravInto(s.x, s.y, t, tbl);
    s.vx += GAX * dt * 0.5;
    s.vy += GAY * dt * 0.5;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    gravInto(s.x, s.y, t, tbl);
    s.vx += GAX * dt * 0.5;
    s.vy += GAY * dt * 0.5;

    // wrap
    const w = wrapPos(s.x, s.y);
    s.x = w.x;
    s.y = w.y;
}

// ------------------------------------------------- velocity controls ---

/**
 * The velocity servo: fly the ship onto a desired velocity vector. Far from
 * it, rotate the hull at the real rotAccel/maxRot limits (PD on the heading
 * error: the D term stops the nose from oscillating) and burn the main
 * engine when the nose is roughly on the correction; close to it, trim with
 * the thrusters; on it, hold. This is the whole control law: fast travel,
 * match speed and orbital insertion all feed it a different desired vector.
 */
/** The velocity-matching servo: converge the relative velocity to zero. */
export function velocityServo(
    s: ShipState, wvx: number, wvy: number,
    opts: { maxDv?: number; mainOnly?: boolean; mainCos?: boolean; minDv?: number } = {},
): InputFrame {
    let dvx = wvx - s.vx, dvy = wvy - s.vy;
    let dv = Math.hypot(dvx, dvy);
    const maxDv = opts.maxDv ?? Infinity;
    if (dv > maxDv && dv > 0) {
        // clamp the correction so a big gap can never leave the RCS band
        // (orbital insertion must be finished on maneuvering thrusters only)
        const k = maxDv / dv;
        dvx *= k;
        dvy *= k;
        dv = maxDv;
    }
    if (dv < (opts.minDv ?? TUNE.MATCH_TOL)) {
        // on the rail: hold (hands-off; nothing decays the velocity now)
        return { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };
    }
    if (dv < 80 && !opts.mainOnly) {
        // fine trim with the thrusters
        return { rcs: { x: dvx / dv, y: dvy / dv }, rotIn: 0, main: false };
    }
    const want = Math.atan2(dvy, dvx);
    const err = angDiff(want, s.angle);
    return {
        rcs: { x: 0, y: 0 },
        rotIn: Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av)),
        // mainCos = fire only while the thrust helps the correction: the
        // engine stays dark through the inward half of a nose swing, so a
        // swing injects no speed against the correction it is making
        main: opts.mainCos ? Math.cos(err) > 0.05 : Math.abs(err) < 0.3,
    };
}

/**
 * MATCH SPEED: null the ship's velocity against `tv` (the target's composed
 * velocity: planets from the sun's frame, satellites from their SOI frame).
 * Pure convenience command: it is a velocity servo, nothing more.
 */
/** One match-speed step: the input it would take and whether matching is done. */
export function matchStep(s: ShipState, tv: { x: number; y: number }, dt: number): { input: InputFrame; done: boolean } {
    void dt;
    const input = velocityServo(s, tv.x, tv.y);
    const rel = Math.hypot(s.vx - tv.x, s.vy - tv.y);
    return { input, done: rel < TUNE.MATCH_TOL };
}

// -------------------------------------------------------- fast travel ---

/** Fast-travel autopilot state (mutated by autopilotStep). */
export interface Autopilot {
    targetId: string;
    active: boolean;
    phase: 'burn' | 'flip' | 'brake' | 'zero' | 'circularize';
    eta: number;      // live seconds-to-arrival estimate (HUD/debug)
    hdg: number | null;  // BRAKE: the latched retrograde heading (v < V_LATCH)
    tPhase: number;      // seconds spent in the current phase (budgets)
    hold: boolean;       // CIRC: RCS engage latch — hysteresis so the
                         // thrusters never bang-bang on the hands-off edge
    goAround: boolean;   // BURN: dive-arrest latch — once the go-around servo
                         // engages it runs to completion (v <= 80 or aimed);
                         // atFloor alone would exit it mid-deceleration and
                         // the ship would cycle without ever finishing
    virtual: { orbitR: number; theta0: number; omega: number } | null;
                         // BELT: the per-trip insertion point on the annulus
                         // (the ship's angle at engagement, radius clamped
                         // inside), riding its own Kepler orbit. The step
                         // resolves it into a massless stand-in body.
}

const NO_INPUT: InputFrame = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };

/** Nose PD for the transfer steering: rotate onto `want`, main engine lit
 * once the nose is on the correction (±0.3 rad). The RCS is never touched —
 * the transfer is main-engine-only by spec. */
/** The attitude input that slews the nose toward `want` (bang-bang with a brake band). */
function steer(s: ShipState, want: number): InputFrame {
    const err = angDiff(want, s.angle);
    return {
        rcs: { x: 0, y: 0 },
        rotIn: Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av)),
        main: Math.abs(err) < 0.3,
    };
}

/** Lateral (cross-track) speed relative to the LEAD insertion point: the
 * same point burnSteer aims at. The aim gate must measure against this, not
 * the body's current position: a fast-orbiting target's lead arc itself reads
 * as lateral velocity otherwise (a 38 s station orbit sweeps ~95 deg in a
 * 10 s lead: ~70 px/s of phantom vtan at transfer speed), tripping the
 * go-around from full range and turning the trip into a thruster crawl. */
/** The tangent lead angle for an approach burn (where to point during the transit). */
function leadVtan(s: ShipState, b: BodyDef, tvx: number, tvy: number, t: number, eta: number): number {
    const lead = Math.min(eta * 0.5, 12);
    const pf = bodyPos(b, t + lead);
    const sx = s.x - pf.x, sy = s.y - pf.y;
    const sd = Math.hypot(sx, sy) || 1;
    const ix = pf.x + (sx / sd) * b.lowOrbit;
    const iy = pf.y + (sy / sd) * b.lowOrbit;
    const wx = ix - s.x, wy = iy - s.y;
    const wd = Math.hypot(wx, wy) || 1;
    const tx = wx / wd, ty = wy / wd;
    const rvx = s.vx - tvx, rvy = s.vy - tvy;
    return Math.abs(rvx * (-ty) + rvy * tx);
}

/** Nose angle for the burn: at the insertion point's near-future position —
 * the point on the target-orbit circle (b.lowOrbit) riding the body's near
 * side, so the transfer ends on the orbit ring and the straight-line path
 * can never cross the planet. The velocity vector is steered onto that point
 * by a VECTOR-FORM cross-track nuller: the off-axis thrust is exactly what
 * cancels the lateral (cross-track) velocity with time constant NULL_T —
 * d(v_lat)/dt = −v_lat/NULL_T regardless of speed, so a crossing start
 * converges the aim in a few seconds even at 2000 px/s (an angular lead of
 * any gain either crawls at tau = v/(A*k) or overshoots the equilibrium). */
/** The burn attitude for an approach: lead the tangent, flip to retro inside the braking arc. */
function burnSteer(s: ShipState, b: BodyDef, tvx: number, tvy: number, t: number, eta: number): InputFrame {
    const lead = Math.min(eta * 0.5, 12);
    const pf = bodyPos(b, t + lead);
    const sx = s.x - pf.x, sy = s.y - pf.y;
    const sd = Math.hypot(sx, sy) || 1;
    const ix = pf.x + (sx / sd) * b.lowOrbit;
    const iy = pf.y + (sy / sd) * b.lowOrbit;
    const wx = ix - s.x, wy = iy - s.y;              // toward the insertion point
    const wd = Math.hypot(wx, wy) || 1;
    const tx = wx / wd, ty = wy / wd;                // unit toward the point
    const rvx = s.vx - tvx, rvy = s.vy - tvy;        // relative velocity
    const vr2 = rvx * rvx + rvy * rvy;
    const vw = rvx * tx + rvy * ty;                  // along-track component
    const latX = rvx - vw * tx, latY = rvy - vw * ty;// cross-track component
    const latMag = Math.hypot(latX, latY);
    if (vr2 > 25 && latMag > 1) {                    // v_rel > 5 px/s, real drift
        // off-axis angle that cancels v_lat with time constant NULL_T —
        // capped at ~44 deg so the along-track burn never collapses
        const sinTheta = Math.min(0.7, latMag / (TUNE.MAIN_ACC * TUNE.NULL_T));
        const cosTheta = Math.sqrt(1 - sinTheta * sinTheta);
        const nx = -latX / latMag, ny = -latY / latMag;   // toward −v_lat
        return steer(s, Math.atan2(cosTheta * ty + sinTheta * ny, cosTheta * tx + sinTheta * nx));
    }
    return steer(s, Math.atan2(wy, wx));
}

/**
 * One fast-travel frame. THE CADENCE (docs/solar_system.md section 8):
 *
 *   burn         main engine at the insertion point, nose steered so the
 *                VELOCITY VECTOR rides at its lead position: ~half the trip
 *   flip         ENGINE DARK: rotate to retrograde: a real turn-around
 *   brake        main engine, retrograde only, inside a tight cone, latched
 *                once the vector is small: until nearly speed matched to
 *                the body: ~half the trip
 *   zero         thrusters only: null the residual relative speed (after a
 *                retrograde brake it is the dive drift: nearly radial)
 *   circularize  thrusters only: prograde onto a circular orbit at lowOrbit
 *                (the massless station walks into its dock band instead)
 *
 * The main engine never runs on a velocity servo: that was the spin: the
 * brake is a pure attitude burn inside BRAKE_CONE, and once it releases
 * nothing on this trip touches the main engine again.
 *
 * THE FLIP IS ALGEBRA, NOT SIMULATION: the energy form of the stopping
 * distance, exact for a radial constant-thrust dive, one line for any
 * geometry:
 *
 *   h - safeDive <= [ (v_rel^2 - V_MATCH^2)/2 + mu*(1/arrive - 1/d) ]
 *                   / MAIN_ACC + v_rel * T_LEAD
 *
 *: the speed relative to the target body (its own orbital velocity
 * subtracted), the ship's thrust-to-weight (MAIN_ACC, constant mass), the
 * well's gravity (b.mu: the kinetic energy gained by falling in), and the
 * coast through the dark turn plus the spool-up deficit on re-ignition
 * (T_LEAD = T_TURN + 1/SPOOL_UP). The brake re-runs the same line as a
 * coast guard: if an early flip would stop > COAST_BAND short of the ring,
 * it cuts the engine and glides until the algebra closes the gap.
 * Discipline: the transfer never touches the RCS; nothing after the brake
 * touches the main engine; trips are plain solar-frame deltas that cross
 * the system center (never torus-aware). The autopilot holds no closures
 * and no simulators: any player input cancels it and every phase leaves a
 * flyable ship.
 */
/** One autopilot step (burn/flip/brake/zero/circularize phases) producing the frame's input. */
export function autopilotStep(s: ShipState, ap: Autopilot, t: number, dt: number): InputFrame {
    if (!ap.active) return NO_INPUT;
    const base = bodyById(ap.targetId);
    // BELT: fly to the per-trip virtual point — the same wiring aimed at a
    // massless stand-in sitting at the engagement-time nearest annulus point
    const b: BodyDef = ap.virtual
        ? { ...base, orbitR: ap.virtual.orbitR, theta0: ap.virtual.theta0, omega: ap.virtual.omega, r: 0, soi: 0, mu: 0, lowOrbit: 0, kind: 'belt' }
        : base;
    const arrive = b.lowOrbit;
    const tv = bodyVel(b, t);
    const p = bodyPos(b, t);
    const rx = s.x - p.x, ry = s.y - p.y;
    const d = Math.hypot(rx, ry) || 1;
    const ux = rx / d, uy = ry / d;                  // outward from the body
    const rvx = s.vx - tv.x, rvy = s.vy - tv.y;      // relative velocity
    const v2 = Math.max(rvx * rvx + rvy * rvy, 1e-6);
    const v = Math.sqrt(v2);                         // relative speed
    const closing = -(rvx * ux + rvy * uy);          // inward speed (+ closing)
    const h = d - arrive;                            // height above insertion
    const safeDive = b.kind === 'station' || b.kind === 'belt'
        ? 30                                             // no well to dive into
        : Math.max(30, arrive - b.r - TUNE.SAFE_DIVE_PAD);
    const tx = -uy, ty = ux;                         // prograde (CCW) tangent
    ap.tPhase += dt;

    // live trip estimate (HUD/debug): brachistochrone over the remaining
    // height + the dark turn + a circularize allowance
    ap.eta = 2 * Math.sqrt(Math.max(h, 1) / TUNE.A_EFF) + TUNE.T_TURN + 2;

    // THE STOP PATH (energy form): the path length a full-retro brake needs
    // to shed v_rel down to V_MATCH, including the kinetic energy gained
    // falling into the well — shared by the flip test and the coast guard.
    // arrive can be 0 (the belt's virtual point): no well, no mu term.
    const stopPath = (v2 - TUNE.V_MATCH * TUNE.V_MATCH) / (2 * TUNE.MAIN_ACC)
        + (arrive > 0 ? b.mu * (1 / arrive - 1 / d) : 0) / TUNE.MAIN_ACC;

    // engaged at the doorstep and slow (fast travel to the body you are
    // orbiting, or a short hop): skip the ceremony, let the thrusters work
    const doorstep = b.kind === 'station'
        ? h < 2.5 * arrive && v < 60
        : h < 100 && v < 80;
    if (ap.phase === 'burn' && doorstep) {
        ap.phase = 'circularize';
        ap.hold = true;      // pre-engage the radial walk: the doorstep can be
                             // only ~20 px off the ring (the spawn rides the
                             // station's orbit), below the latch's 28 px/s
                             // engage threshold: without this the walk never
                             // opens and the ship coasts its doorstep forever
        return NO_INPUT;
    }


    if (ap.phase === 'burn') {
        // THE FLIP ALGEBRA: the energy-form stop path plus the dark-turn
        // coast lead, against the safe floor. Trip while there is still
        // room: the engine goes DARK here and the ship coasts the turn.
        // The AIM GATE guards the geometry: the retro line only reaches the
        // ring if the velocity's impact parameter (d*|v_t|/v) is near it —
        // point-aiming converges to exactly `arrive`, so the gate sits loose
        // (2.5x: it blocks only a catastrophic miss, like a crossing start
        // mid-null; a modest lateral miss just rotates WHERE on the ring the
        // ship inserts, which costs nothing). Gravity is central, so a retro
        // brake can never tighten a miss. At the safe floor the flip fires
        // regardless — late beats never. A slow wrapped ship (tiny absolute
        // lateral, <= 40 px/s) counts as aimed too: the thrusters null that
        // during the arrival regardless of geometry — a ratio test alone is
        // scale-invariant and would never open for it.
        // The gate measures against the LEAD insertion point (leadVtan) —
        // see that helper. The burn steers the velocity onto that same point,
        // so the gate and the steering share one frame.
        const vtanLead = b.kind === 'belt' ? 0 : leadVtan(s, b, tv.x, tv.y, t, ap.eta);
        const aimed = b.kind === 'belt' ? true
            : vtanLead * d <= 2.5 * arrive * v || vtanLead <= 40;
        // GO-AROUND: out of room but not aimed — a retro brake from here
        // would wrap in low and slow (braking bleeds exactly the angular
        // momentum holding the ship out, and the path digs inside the body).
        // Arrest the dive instead: main-engine servo to zero relative
        // velocity, LATCHED — atFloor alone would flip false mid-deceleration
        // (v*T_LEAD shrinks as v drops) and the ship would cycle without ever
        // finishing. The latch runs the arrest to completion (v drops to
        // <= 80) and the THRUSTERS finish — zero, then the radial walk. There
        // is deliberately no aimed exit: an aimed/arrested toggle mid-arrest
        // alternated killing and adding velocity — a thrust race. (The slow
        // unaimed handoff below is latch-gated for the same reason: without
        // it, engaging fast travel from another planet's orbit: relative
        // speed 40-60, crossing: skipped the burn entirely and crawled on
        // thrusters.)
        if (!aimed && v > 80 && h - safeDive <= stopPath + v * T_LEAD) ap.goAround = true;
        if (ap.goAround) {
            if (v <= 80) {
                ap.goAround = false;
                ap.phase = 'zero';
                ap.tPhase = 0;
                return NO_INPUT;
            }
            // minDv 80: near the arrest the correction direction is pure
            // noise: thrusting on it at main power just pumps speed back in.
            return velocityServo(s, tv.x, tv.y, { mainOnly: true, mainCos: true, minDv: 80 });
        }
        if (v > 15 && aimed && h - safeDive <= stopPath + v * T_LEAD) {
            ap.phase = 'flip';                           // commit: never flips back
            ap.hdg = null;
            ap.tPhase = 0;
            return NO_INPUT;
        }
        return burnSteer(s, b, tv.x, tv.y, t, ap.eta);
    }

    if (ap.phase === 'flip') {
        // THE TURN-AROUND: engine dark, thrusters dark, nose onto retrograde
        // of the live relative velocity. Done when settled on it (or the
        // 2.5 s cap: the brake's cone keeps the engine dark until aligned,
        // so an unfinished turn costs coast, not thrust).
        const want = Math.atan2(-rvy, -rvx);
        const err = angDiff(want, s.angle);
        if (v <= 1 || ap.tPhase > 2.5 || (Math.abs(err) < 0.2 && Math.abs(s.av) < 1.2)) {
            ap.phase = 'brake';
            ap.tPhase = 0;
        } else {
            return { rcs: { x: 0, y: 0 }, rotIn: Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av)), main: false };
        }
    }

    if (ap.phase === 'brake') {
        // THE BRAKE: pure retrograde — nose on (minus) the velocity vector,
        // engine lit only inside BRAKE_CONE, never a velocity servo. The
        // heading LATCHES once the vector is small (its direction is noise
        // down there; chasing it was the arrival spin). Release at V_MATCH:
        // nearly speed matched, and done with the main engine for this trip.
        if (v <= TUNE.V_MATCH) {
            ap.goAround = false;
            ap.phase = 'zero';
            ap.tPhase = 0;
            return NO_INPUT;
        }
        // OVERSHOOT: below the insertion radius with the dive already
        // arrested (closing < 40) but still skimming fast (v > 80 — mostly
        // tangential), or receding past the body: the original stop point is
        // behind the ship. Re-target the nearest spot on the ring — the
        // thruster endgame (zero + radial walk) settles there. Chasing it
        // with the main engine meant wrapping the body with the nose chasing
        // a rotating retro vector — the oscillation race. Hard closing dives
        // (closing >= 40) and hot states (v > 300) stay on the main: the RCS
        // cannot absorb those safely.
        if (h < 0 && closing < 40 && v > 80) {
            ap.goAround = false;
            ap.phase = 'zero';
            ap.tPhase = 0;
            return NO_INPUT;
        }
        const want = v > TUNE.V_LATCH || ap.hdg === null
            ? Math.atan2(-rvy, -rvx)
            : ap.hdg;
        ap.hdg = want;
        const err = angDiff(want, s.angle);
        const rotIn = Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av));
        // coast guard, closing only: the flip fired early (odd start) and the
        // stop would land well short of the ring — cut the engine and glide
        // until the algebra closes the gap (wide band: one cut at most, no
        // chatter). The threshold carries the spool deficit the brake owes
        // (v/SPOOL_UP) — T_LEAD budgets it, so a nominal trip never cuts —
        // COAST GUARD, hysteretic: an early flip (odd start) would stop well
        // short of the ring — cut the engine and glide until the algebra
        // closes the gap. Cut at COAST_BAND, re-ignite at zero slack: a
        // wrapping brake hovers at the band edge (closing is small there)
        // and a plain band check flickers the engine dozens of times per
        // brake. The latch rides through the spool-decay overshoot too —
        // after the main flag drops the spool keeps decelerating ~0.2 s and
        // the closing sign flips, which used to re-light the engine mid-glide
        // — releasing only on spent slack, a real recede (pull back in), or
        // the thruster walk (v <= 80). The threshold carries the spool
        // deficit the brake owes (v/SPOOL_UP — T_LEAD budgets it, so a
        // nominal trip never cuts at all), and the entry is closing-only:
        // while receding it is exactly backwards (h only grows), so the
        // engine stays lit and pulls the ship back.
        const slack = h - safeDive - stopPath - v / TUNE.SPOOL_UP;
        if (ap.goAround) {
            if (v <= 80) {
                ap.goAround = false;
                ap.phase = 'zero';
                ap.tPhase = 0;
                return NO_INPUT;
            }
            if (slack > 0 && closing > -150) {
                return { rcs: { x: 0, y: 0 }, rotIn, main: false };
            }
            ap.goAround = false;
        } else if (closing > 0 && slack > TUNE.COAST_BAND) {
            ap.goAround = true;
            return { rcs: { x: 0, y: 0 }, rotIn, main: false };
        }
        if (Math.abs(err) > TUNE.BRAKE_CONE) {
            return { rcs: { x: 0, y: 0 }, rotIn, main: false };
        }
        return { rcs: { x: 0, y: 0 }, rotIn, main: true };
    }

    // THE ZERO: thrusters only, main engine dark for the rest of the trip.
    // Null the residual relative speed — after a retrograde brake it is the
    // dive drift, nearly radial, so this reads as a radial thrust. Budgeted
    // (never chase zero inside a well); the circularize finishes leftovers.
    // The nose meanwhile slews to prograde — rotation is free.
    const slewPro = (): number => {
        const err = angDiff(Math.atan2(ty, tx), s.angle);
        return Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av));
    };
    if (ap.phase === 'zero') {
        if (v < 5 || ap.tPhase > TUNE.ZERO_SEC) {
            ap.phase = 'circularize';
            ap.tPhase = 0;
        } else {
            // maxDv keeps the servo in its thruster band for good
            const inp = velocityServo(s, tv.x, tv.y, { maxDv: 20 });
            return { rcs: inp.rcs, rotIn: slewPro(), main: false };
        }
    }

    // circularize: planets — RCS-only onto a prograde circular orbit at
    // b.lowOrbit (tangential v_circ + a PD radial walk; prograde always, so
    // the landing orbit is start-independent). The station is massless: the
    // same servo walks the ship, matched, into its dock band. maxDv keeps
    // the servo in its thruster band — the main engine never fires here.
    // The done window scales with the target's circular speed: a small well
    // (the moon, vt ~37) must land TIGHTLY or the arrival ellipse pumps out
    // of the SOI; a giant's well can afford the flat 10 px/s.
    if (b.kind === 'station') {
        // done: inside the walk's natural settle envelope (it aims at the
        // dock ring, hands off below minDv, and coasts the last few px/s)
        if (d <= b.r + TUNE.ST_DOCK_DIST + 45 && v < 12) {
            ap.active = false;                       // parked, matched, dockable
            return NO_INPUT;
        }
        // walk to the DOCK band edge (not r+15): settles the ship just
        // outside the dock radius at ~zero speed, where the done check fires.
        // The approach speed scales down with distance so the ship decelerates
        // INTO the ring instead of overshooting through the station's visual —
        // and scales UP when far: a legitimate go-around arrest can park the
        // ship thousands of px out, and the flat 40 px/s crawl turned those
        // trips into multi-minute ordeals (far field closes at up to 130).
        const walkCap = Math.min(130, 40 + Math.max(0, d - b.r - TUNE.ST_DOCK_DIST - 400) * 0.06);
        const inward = Math.max(-60, Math.min(walkCap, d - b.r - TUNE.ST_DOCK_DIST));
        // maxDv MUST stay below velocityServo's 80 px/s main-engine branch:
        // the walk force-disables the main (no main after the brake), and the
        // servo's above-80 output is a nose rotation + main burn — whose rcs
        // is zero. A maxDv past 80 made the far walk thrust NOTHING while the
        // ship drifted thousands of px behind its orbiting target.
        const maxDv = Math.max(12, Math.min(79, (d - b.r) * 1.2));
        const inp = velocityServo(s, tv.x - ux * inward, tv.y - uy * inward, { maxDv, minDv: 12 });
        return { rcs: inp.rcs, rotIn: slewPro(), main: false };
    }
    if (b.kind === 'belt') {
        // THE BELT: arrived when at the point and nearly matched to its
        // (Kepler) drift — there is no orbit to circularize
        if (d <= 80 && v < 15) {
            ap.active = false;
            return NO_INPUT;
        }
        const inward = Math.max(-40, Math.min(40, d - 20));
        const inp = velocityServo(s, tv.x - ux * inward, tv.y - uy * inward, { maxDv: 40, minDv: 8 });
        return { rcs: inp.rcs, rotIn: slewPro(), main: false };
    }
    const vt = Math.sqrt(b.mu / Math.max(d, b.r));
    const vtTol = Math.max(3, Math.min(9, vt * 0.08));   // small wells land tightly
    const vrNow = rvx * ux + rvy * uy;
    const vtNow = rvx * tx + rvy * ty;
    if (Math.abs(d - arrive) < 15
        && Math.abs(vtNow - vt) < vtTol
        && Math.abs(vrNow) < vtTol
        && Math.hypot(vtNow - vt, vrNow) < vtTol * 1.5) {
        ap.active = false;                           // near-circular orbit —
        return NO_INPUT;                             // good enough, coast it
    }
    // PD radial walk onto the orbit radius (the D term nulls the approach
    // speed before the orbit is crossed instead of sailing through it).
    // minDv widens the servo's hands-off band so the thrusters pulse a few
    // decisive times instead of buzzing at the tolerance edge. The walk
    // clamp is +-260 px/s: enough position authority to walk a moderately
    // short release onto the ring (the brake should deliver much closer).
    // Hysteresis on the hands-off edge (engage past 28, release under 14)
    // keeps the thrusters from bang-banging while the state drifts through
    // the band: the done window sits inside the dead zone.
    const radialErr = Math.max(-260, Math.min(260, 1.2 * (arrive - d) - 0.7 * vrNow));
    const wvx = tv.x + tx * vt + ux * radialErr, wvy = tv.y + ty * vt + uy * radialErr;
    const dvNow = Math.hypot(wvx - s.vx, wvy - s.vy);
    if (!ap.hold && dvNow > 28) ap.hold = true;
    else if (ap.hold && dvNow < 14) ap.hold = false;
    if (!ap.hold) {
        return { rcs: { x: 0, y: 0 }, rotIn: slewPro(), main: false };
    }
    const inp = velocityServo(s, wvx, wvy, { maxDv: 70, minDv: 14 });
    return { rcs: inp.rcs, rotIn: slewPro(), main: false };
}

/**
 * Trajectory prediction (the aim-assist look): integrate the ship forward
 * with no input and sample the path at fixed arc spacing. `closed` = the
 * path came back around (a capture orbit); `escape` = it left the system.
 * Hub draws it as platinumbelt solver dots: orange, spaced, twinkling.
 */
export interface PredDot {
    x: number;
    y: number;                     // world position (solar space)
    soi: string | null;            // SOI frame this dot was generated in
    rx: number;                    // position in that SOI's frame,
    ry: number;                    // relative to the body (0 outside SOIs)
}

export interface PredPath {
    pts: PredDot[];
    closed: boolean;
    escape: boolean;
}

/** The fast-travel path prediction: sampled dots from the ship's current state. */
export function predictPath(s: ShipState, t: number, maxSec = 240): PredPath {
    const sim: ShipState = { ...s, av: 0, spool: 0 };
    const pts: PredDot[] = [];
    const DOT_PX = 14;        // arc spacing between emitted dots (the aim line)
    const HORIZON_PX = 6000;  // arc budget: covers the widest view (zoom 0.3
                              // diagonal is ~5000 px); dots past the view edge
                              // were never visible, and the closures that
                              // matter (SOI captures) close well inside this
    const MAX_DT = 2;         // s: deep-space step: gravity there is so weak the
                              // chord sags well under a pixel over the whole step
    const MIN_DT = 0.2;       // s: the fine step inside a deep well
    let acc = 0;              // arc since the last emitted dot
    let acc2 = 0;             // total arc: the horizon accumulator
    let closed = false, escape = false;
    let ti = t;
    let dt = MIN_DT;
    // the closure reference is the first dot's frame and position — a
    // capture closes in whatever frame the path is drawn in
    let refSoi: string | null = null;
    let refRx = 0, refRy = 0;
    let refX = sim.x, refY = sim.y;
    let haveRef = false;
    const steps = Math.round(maxSec / MIN_DT);
    const tbl = buildEphem(t);
    for (let i = 0; i < steps && ti - t < maxSec; i++) {
        buildEphemInto(tbl, ti);               // one 12-body table per step — the old
        // code re-derived the whole ephemeris (trig + linear scans) ~60x per step
        const x0 = sim.x, y0 = sim.y;
        stepShip(sim, NO_INPUT, dt, ti, dt, tbl);   // the predictor's clamp matches its
        // step so dynamics and ephemeris share ONE clock: at the live DT_MAX
        // the bodies raced 4x ahead of the ship and every preview breathed
        ti += dt;
        const segX = sim.x - x0, segY = sim.y - y0;
        const segLen = Math.hypot(segX, segY);
        acc += segLen;
        acc2 += segLen;
        // emit dots along the flown chord at DOT_PX arc spacing: the dt
        // rule below holds the step's gravity sag under ~0.5 px, so linear
        // pieces read as the true arc. SOI rows shift by `ahead` seconds,
        // matching each dot's own time.
        if (segLen > 0) {
            const carry = acc - segLen;        // arc carried into this segment
            let m = 1;
            for (;;) {
                const f = (m * DOT_PX - carry) / segLen;
                if (f > 1) break;
                const px = x0 + segX * f;
                const py = y0 + segY * f;
                const ahead = f * dt;
                const soi = soiAtTable(tbl, px, py, ahead);
                const d: PredDot = { x: px, y: py, soi: soi ? soi.id : null, rx: 0, ry: 0 };
                if (soi) {
                    const si = INDEX_OF.get(soi)!;
                    d.rx = px - (tbl.x[si] + tbl.vx[si] * ahead);
                    d.ry = py - (tbl.y[si] + tbl.vy[si] * ahead);
                }
                pts.push(d);
                if (!haveRef) {
                    haveRef = true;
                    refSoi = d.soi;
                    refRx = d.rx;
                    refRy = d.ry;
                    refX = d.x;
                    refY = d.y;
                } else if (d.soi !== null && d.soi === refSoi) {
                    // same SOI frame: compare relative positions
                    if (pts.length > 8 && Math.hypot(d.rx - refRx, d.ry - refRy) < 14) {
                        closed = true;
                        break;
                    }
                } else if (d.soi === null && refSoi === null) {
                    // solar frame: compare world positions
                    if (pts.length > 8 && Math.hypot(d.x - refX, d.y - refY) < 14) {
                        closed = true;
                        break;
                    }
                }
                m++;
            }
            acc = carry + segLen - (m - 1) * DOT_PX;
        }
        if (closed) break;
        // ARC HORIZON: stop once the chain walks past the widest possible
        // view. (The old 2.5-torus escape line integrated 82,500 px of arc —
        // 30k+ dots at high speed: for a path no player could ever see the
        // end of; `escape` stays in the interface, always false now.)
        if (acc2 > HORIZON_PX) {
            break;
        }
        // ADAPTIVE STEP: hold the chord's gravity sag under ~0.5 px —
        // dt = sqrt(2*tol/a), clamped to [MIN_DT, MAX_DT]. The old fixed
        // 0.2 s made the predictor integrate 1200 steps — ~19 ms p95 on
        // potato — to draw one line; deep space now runs at MAX_DT.
        gravInto(sim.x, sim.y, ti, tbl);
        const amag = Math.hypot(GAX, GAY);
        dt = Math.max(MIN_DT, Math.min(MAX_DT, Math.sqrt(1 / Math.max(amag, 1e-9))));
    }
    // PHASE-LOCK: a closed (captured) prediction re-anchors its dot chain to
    // the orbit's apoapsis — the farthest dot from its body — so the chain is
    // fixed to the ORBIT instead of the ship. Without this, every 0.15 s
    // replan re-phases the pattern at the ship and the dots visibly crawl
    // around a perfectly stable circular orbit.
    if (closed && pts.length > 4 && pts[0].soi !== null) {
        let best = 0, bestR = -1;
        for (let i = 0; i < pts.length; i++) {
            const r = Math.hypot(pts[i].rx, pts[i].ry);
            if (r > bestR) { bestR = r; best = i; }
        }
        if (best > 0) pts.unshift(...pts.splice(best));
    }
    return { pts, closed, escape };
}

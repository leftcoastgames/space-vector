// Solar System hub — the pure world model: UTC-locked Kepler orbits, the
// patched-conic gravity field, the torus wrap, the spawn orbit and the
// fast-travel planner. No DOM, no Phaser, no wall clock: time `t` (seconds
// since the Unix epoch) is always a parameter, so the browser, the UTC lock
// and the Node harnesses (tools/hub-devkit/) run this exact code.
//
// Design doc: docs/solar_system.md (sections 4-8).

export const TUNE = {
    RCS_ACC: 115,          // maneuvering thrusters — platinumbelt constants
    ROT_ACC: 5.0,
    MAX_ROT: 3.4,
    MAIN_ACC: 253,         // main engine at spool 1
    SPOOL_UP: 2.2,
    SPOOL_DOWN: 5.0,
    ROT_DAMP: 2.0,         // hub-only: mild angular damping when not rotating
    DT_MAX: 0.05,
    PROMPT_DIST: 1.2,      // interact prompt band, × planet radius
    PROMPT_SPEED: 60,      // max relative speed for the prompt, px/s
    DOCK_DIST: 40,         // hold distance for the dock lock
    DOCK_SPEED: 15,        // relative speed while docking
    DOCK_TIME: 1.0,        // seconds held to dock
    SUN_ALERT_R: 400,      // proximity alert radius around the sun
    IDLE_ORBIT_S: 5,       // friction carve-out after this idle outside SOIs
    A_EFF: 253 * 0.82,     // planner's effective accel (spool ramp average)
};

export const N_PLANETS = 4;
export const DAY = 86400;              // the outermost planet's period, s
export const R_MAX = 14000;            // outermost orbit radius, px
export const TORUS = 1.5 * R_MAX;      // the map wraps at ±TORUS
// μ_sun chosen so planet N's prescribed UTC orbit is exactly a free orbit:
export const MU_SUN = Math.pow(2 * Math.PI / DAY, 2) * Math.pow(R_MAX, 3);
export const SPAWN_R = 0.6 * R_MAX;    // spawn orbit radius (period ≈ 11 h)

export type BodyKind = 'rocky' | 'gas' | 'station';

/** One gravitational body: a game planet or the Numero station. */
export interface BodyDef {
    id: string;            // game dir name; 'station' for the station
    name: string;          // display name
    dir: string;           // local dev path segment (devserver serves repo root)
    hubPath: string | null; // live iframe path on the hub origin (null: station)
    url: string | null;    // external link for non-embedded games (Numero)
    kind: BodyKind;
    r: number;             // visual radius, px
    soi: number;           // sphere of influence radius, px
    mu: number;            // standard gravitational parameter, px^3/s^2
    orbitR: number;        // orbit radius, px
    omega: number;         // orbital angular speed, rad/s (UTC-locked)
    theta0: number;        // phase at t = 0 (Unix epoch)
    colors: [string, string];
    seed: number;
}

// Kepler ratios: k_i = (N/i)^1.5, T_i = DAY/k_i, r_i = R_MAX/k_i^(2/3).
function kOf(i: number): number {
    return Math.pow(N_PLANETS / i, 1.5);
}

type PlanetSpec = Pick<BodyDef, 'id' | 'name' | 'dir' | 'hubPath' | 'url' | 'kind' | 'r' | 'colors' | 'seed'>;

const PLANETS: PlanetSpec[] = [
    { id: 'perilune',     name: 'PERILUNE',      dir: 'perilune',     hubPath: '/lunp/', url: null, kind: 'rocky', r: 70,
      colors: ['#9fdcff', '#ffffff'], seed: 11 },
    { id: 'platinumbelt', name: 'PLATINUM BELT', dir: 'platinumbelt', hubPath: '/cola/', url: null, kind: 'rocky', r: 80,
      colors: ['#00ffcc', '#ff8800'], seed: 22 },
    { id: 'pointdefense', name: 'POINT DEFENSE', dir: 'pointdefense', hubPath: '/pdef/', url: null, kind: 'gas', r: 90,
      colors: ['#66ffff', '#ffff66'], seed: 33 },
    { id: 'phix',         name: 'PHIX',          dir: 'phix',         hubPath: '/phix/', url: null, kind: 'gas', r: 100,
      colors: ['#ff00ff', '#ff5500'], seed: 44 },
];

const THETA0 = [0.3, 2.2, 4.1, 5.5];

/** All bodies in orbital order (planets inner to outer, then the station). */
export const BODIES: BodyDef[] = (() => {
    const out: BodyDef[] = [];
    PLANETS.forEach((p, idx) => {
        const i = idx + 1;                       // 1 = innermost = newest
        const k = kOf(i);
        out.push({
            ...p,
            orbitR: R_MAX / Math.pow(k, 2 / 3),
            omega: 2 * Math.PI * k / DAY,
            theta0: THETA0[idx],
            soi: 600 + 150 * i,
            mu: 400 * p.r * p.r,
        });
    });
    // the station rides a Kepler-consistent orbit between planets 2 and 3
    const mid = Math.sqrt(out[1].orbitR * out[2].orbitR);
    out.push({
        id: 'station', name: 'STATION', dir: '', hubPath: null,
        url: 'https://bj21.dunaway.io', kind: 'station', r: 40,
        colors: ['#34d399', '#ffffff'], seed: 7,
        orbitR: mid,
        omega: Math.sqrt(MU_SUN / (mid * mid * mid)),
        theta0: 1.2,
        soi: 500,
        mu: 200 * 40 * 40,
    });
    return out;
})();

/** Position of a body at time t (s since the Unix epoch). */
export function bodyPos(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    return { x: Math.cos(a) * b.orbitR, y: Math.sin(a) * b.orbitR };
}

/** Orbital velocity of a body at time t (px/s). */
export function bodyVel(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    const s = b.omega * b.orbitR;
    return { x: -Math.sin(a) * s, y: Math.cos(a) * s };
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

/** Exact circular-orbit speed at radius r around the sun. */
export function circularSpeed(r: number): number {
    return Math.sqrt(MU_SUN / r);
}

/** The spawn point: a stable prograde solar orbit at 0.6 R_MAX. */
export function spawnPoint(): { x: number; y: number; vx: number; vy: number; angle: number } {
    const a = -Math.PI / 2;
    const v = circularSpeed(SPAWN_R);
    return {
        x: Math.cos(a) * SPAWN_R,
        y: Math.sin(a) * SPAWN_R,
        vx: -Math.sin(a) * v,
        vy: Math.cos(a) * v,
        angle: a + Math.PI / 2,
    };
}

/** Wrap a coordinate pair onto the torus. */
export function wrapPos(x: number, y: number): { x: number; y: number } {
    let nx = x, ny = y;
    if (nx < -TORUS) nx += 2 * TORUS; else if (nx > TORUS) nx -= 2 * TORUS;
    if (ny < -TORUS) ny += 2 * TORUS; else if (ny > TORUS) ny -= 2 * TORUS;
    return { x: nx, y: ny };
}

/** Shortest wrapped delta from a to b (for the compass and the planner). */
export function wrapDelta(ax: number, ay: number, bx: number, by: number): { x: number; y: number } {
    let dx = bx - ax, dy = by - ay;
    if (dx > TORUS) dx -= 2 * TORUS; else if (dx < -TORUS) dx += 2 * TORUS;
    if (dy > TORUS) dy -= 2 * TORUS; else if (dy < -TORUS) dy += 2 * TORUS;
    return { x: dx, y: dy };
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
    idleT: number;         // seconds since the last input (friction carve-out)
}

/** One frame of control input (from the keyboard or the touch pad). */
export interface InputFrame {
    rcs: { x: number; y: number };   // unit-ish vector, screen-relative
    rotIn: number;                   // -1..1
    main: boolean;
    friction: boolean;               // simulated-friction toggle (T key)
}

export function bodyById(id: string): BodyDef {
    const b = BODIES.find((x) => x.id === id);
    if (!b) throw new Error(`system: unknown body ${id}`);
    return b;
}

function angDiff(target: number, cur: number): number {
    let d = target - cur;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
}

/**
 * Advance the ship one frame: rotation, spool, thrust, friction (with the
 * walk-away-orbit carve-out), gravity (sun + any SOI, integrated inertially
 * — the frame never switches, so SOI crossings need no handoff), torus wrap.
 * Semi-implicit Euler at the clamped platinumbelt step.
 */
export function stepShip(s: ShipState, input: InputFrame, dtRaw: number, t: number): void {
    const dt = Math.min(dtRaw, TUNE.DT_MAX);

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

    // simulated friction — unless toggled off, or the pilot has walked away
    // in a stable solar orbit (the carve-out that keeps idle orbits orbiting)
    const idle = rl < 0.01 && !input.main && input.rotIn === 0;
    s.idleT = idle ? s.idleT + dt : 0;
    const soi = soiAt(s.x, s.y, t);
    if (idle && input.friction && !(s.idleT > TUNE.IDLE_ORBIT_S && !soi)) {
        const sp = Math.hypot(s.vx, s.vy);
        if (sp > 0.5) {
            const brake = Math.min(TUNE.RCS_ACC * dt, sp);
            s.vx -= (s.vx / sp) * brake;
            s.vy -= (s.vy / sp) * brake;
        }
    }

    // gravity: the sun always; the SOI body adds its own pull (never switches
    // frames, so captures and slingshots are just ... orbits). Each body is a
    // uniform sphere: inside its surface gravity falls off linearly to zero
    // at the center (real mass does this) — there are no collisions, so a
    // ship that flies through a planet must not hit a 1/d² singularity.
    const r = Math.hypot(s.x, s.y);
    const SUN_R = 88;
    if (r > 1) {
        const ag = r < SUN_R ? (MU_SUN * r) / (SUN_R * SUN_R * SUN_R) : MU_SUN / (r * r);
        s.vx -= (s.x / r) * ag * dt;
        s.vy -= (s.y / r) * ag * dt;
    }
    if (soi) {
        const p = bodyPos(soi, t);
        const dx = s.x - p.x, dy = s.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d > 1) {
            const ab = d < soi.r ? (soi.mu * d) / (soi.r * soi.r * soi.r) : soi.mu / (d * d);
            s.vx -= (dx / d) * ab * dt;
            s.vy -= (dy / d) * ab * dt;
        }
    }

    // integrate + wrap
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const w = wrapPos(s.x, s.y);
    s.x = w.x;
    s.y = w.y;
}

// -------------------------------------------------------- fast travel ---

/** Fast-travel autopilot state (mutated by autopilotStep). */
export interface Autopilot {
    targetId: string;
    active: boolean;
    replanT: number;       // countdown to the next 10 Hz replan
    dist: number;          // last planned distance
    eta: number;           // last planned arrival time (s)
}

const NO_INPUT: InputFrame = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false, friction: true };

/**
 * One autopilot frame: turn-and-burn toward the (moving) target — full main
 * accel while stopping distance allows, flip and full brake inside it, RCS
 * trim on arrival. Replanned at 10 Hz, so target motion, gravity drift and
 * the torus all self-correct. Ends inside the target's SOI at < 5 px/s.
 */
export function autopilotStep(s: ShipState, ap: Autopilot, t: number, dt: number): InputFrame {
    if (!ap.active) return NO_INPUT;
    const b = bodyById(ap.targetId);

    ap.replanT -= dt;
    if (ap.replanT <= 0) {
        ap.replanT = 0.1;
        const p = bodyPos(b, t + ap.eta);
        const d = wrapDelta(s.x, s.y, p.x, p.y);
        ap.dist = Math.hypot(d.x, d.y);
        ap.eta = 2 * Math.sqrt(Math.max(ap.dist, 1) / TUNE.A_EFF);
    }

    const p = bodyPos(b, t);
    const d = wrapDelta(s.x, s.y, p.x, p.y);
    const dist = Math.hypot(d.x, d.y);
    const tv = bodyVel(b, t);
    const rv = Math.hypot(s.vx - tv.x, s.vy - tv.y);

    // arrived: inside the SOI and slow relative to the target
    if (dist < b.soi && rv < 5) {
        ap.active = false;
        return NO_INPUT;
    }

    // desired acceleration direction: burn while far, brake inside stopDist
    // velocity servo: fly the rail — the rail speed is the classic
    // suicide-burn profile sqrt(2·a·dist) far out, a slow approach inside
    // the SOI, then RCS trim onto the body's velocity for a soft capture.
    // Continuous, so it cannot chatter between burn and brake.
    const ux = d.x / (dist || 1), uy = d.y / (dist || 1);
    const close = dist < b.soi * 0.5;
    // rail speed: suicide-burn profile with a 42% braking margin (the flip
    // takes time and the RCS trim phase brakes at only RCS_ACC), so the
    // commanded speed is always one the ship can actually shed
    // rail speed: suicide-burn profile with generous braking margin (the
    // 180° flip costs ~1 s of travel and the RCS trim phase brakes at only
    // RCS_ACC), so the commanded speed is always one the ship can shed
    const vAlong = close
        ? Math.max(8, Math.min(60, dist / 2))
        : Math.min(900, Math.max(60, Math.sqrt(2 * (TUNE.A_EFF * 0.35) * Math.max(dist - b.r * 2, 0))));
    const dvx = ux * vAlong + tv.x - s.vx;
    const dvy = uy * vAlong + tv.y - s.vy;
    const dv = Math.hypot(dvx, dvy);

    if (dv < 20) {
        // on the rail and matched: hold (never friction — it would brake the
        // matched velocity the capture needs)
        return { rcs: { x: 0, y: 0 }, rotIn: 0, main: false, friction: false };
    }
    if (dv < 80) {
        // fine trim with the thrusters
        return { rcs: { x: dvx / dv, y: dvy / dv }, rotIn: 0, main: false, friction: false };
    }
    // burn: rotate the hull at the real rotAccel/maxRot limits (PD on the
    // heading error — the D term stops the nose from overshooting and
    // oscillating), main when the nose is roughly on the burn vector
    const want = Math.atan2(dvy, dvx);
    const err = angDiff(want, s.angle);
    return {
        rcs: { x: 0, y: 0 },
        rotIn: Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av)),
        main: Math.abs(err) < 0.3,
        friction: false,             // the autopilot flies its own profile
    };
}

/**
 * Magnetic docking clamps: inside the dock band the surface point pulls the
 * ship in (a spring) while the relative velocity damps toward the body's —
 * otherwise deep-well docking is impossible (local gravity at the band can
 * exceed the RCS accel; platinumbelt's platinum magnetism is the precedent).
 * Called by the hub while inside the band and not yet docked.
 */
export function dockAssist(s: ShipState, b: BodyDef, t: number, dt: number): void {
    const p = bodyPos(b, t);
    const dx = s.x - p.x, dy = s.y - p.y;
    const d = Math.hypot(dx, dy) || 1;
    const v = bodyVel(b, t);
    const ax = p.x + (dx / d) * b.r - s.x;   // ship -> nearest surface point
    const ay = p.y + (dy / d) * b.r - s.y;
    s.vx += ax * 14 * dt;
    s.vy += ay * 14 * dt;
    const k = Math.min(1, 5 * dt);
    s.vx += (v.x - s.vx) * k;
    s.vy += (v.y - s.vy) * k;
}

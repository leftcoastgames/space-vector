// Solar System hub — the pure world model: UTC-locked Kepler orbits, the
// patched-conic gravity field, the torus wrap, the spawn point and the
// fast-travel / match-speed / orbital-insertion controllers. No DOM, no
// Phaser, no wall clock: time `t` (seconds since the Unix epoch) is always a
// parameter, so the browser, the UTC lock and the Node harnesses
// (tools/hub-devkit/) run this exact code.
//
// Design doc: docs/solar_system.md (sections 4-9). Friction does not exist
// here: the hub is pure Newtonian flight, plus an explicit MATCH SPEED
// command against a selected target.

export const TUNE = {
    RCS_ACC: 115,          // maneuvering thrusters — platinumbelt constants
    ROT_ACC: 5.0,
    MAX_ROT: 3.4,
    MAIN_ACC: 253,         // main engine at spool 1
    SPOOL_UP: 2.2,
    SPOOL_DOWN: 5.0,
    ROT_DAMP: 2.0,         // mild angular damping when not rotating
    DT_MAX: 0.05,
    PROMPT_DIST: 1.2,      // interact prompt band, x planet radius
    PROMPT_SPEED: 60,      // max relative speed for the prompt, px/s
    DOCK_DIST: 40,         // dock band, px off the surface
    DOCK_SPEED: 15,        // relative speed while docking
    DOCK_TIME: 1.0,        // seconds held to dock
    SUN_ALERT_R: 400,      // proximity alert radius around the sun
    MATCH_TOL: 6,          // relative speed at which MATCH SPEED completes
                           // (== the servo's hold band: it stops thrusting
                           // below this, so the two must agree)
    ORBIT_BAND: 10,        // insertion tolerance on the orbit radius, px
    ORBIT_V_TOL: 5,        // insertion tolerance on the orbit speed, px/s
    ORBIT_ALT: 80,         // low-orbit insertion altitude, px off the surface
    A_EFF: 253 * 0.82,     // planner's effective accel (spool ramp average)
};

export const N_PLANETS = 4;
export const DAY = 86400;              // the outermost planet's period, s
export const R_MAX = 14000;            // outermost orbit radius, px
export const TORUS = 1.5 * R_MAX;      // the map wraps at +/−TORUS
// mu_sun chosen so planet N's prescribed UTC orbit is exactly a free orbit:
export const MU_SUN = Math.pow(2 * Math.PI / DAY, 2) * Math.pow(R_MAX, 3);
// the spawn rides the station's orbit (innermost), ~1000 px behind the
// station — a stable circular solar orbit, visible at boot, one short hop away
export const SPAWN_R = 2671;

export type BodyKind = 'rocky' | 'gas' | 'station';

/** One gravitational body: a game planet or the Numero station. */
export interface BodyDef {
    id: string;            // game dir name; 'station' for the station
    name: string;          // display name
    dir: string;           // local dev path segment (devserver serves repo root)
    hubPath: string | null; // live iframe path on the hub origin (null: station)
    url: string | null;    // external link for non-embedded games (Numero)
    kind: BodyKind;
    parent: string;        // SOI frame this body's motion is composed in ('sun' today)
    r: number;             // visual radius, px
    soi: number;           // sphere of influence radius, px
    mu: number;            // standard gravitational parameter, px^3/s^2
    orbitR: number;        // orbit radius in the parent frame, px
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
    { id: 'perilune',     name: 'PERILUNE',      dir: 'perilune',     hubPath: '/lunp/', url: null, kind: 'rocky', r: 140,
      colors: ['#9fdcff', '#ffffff'], seed: 11 },
    { id: 'platinumbelt', name: 'PLATINUM BELT', dir: 'platinumbelt', hubPath: '/cola/', url: null, kind: 'rocky', r: 160,
      colors: ['#00ffcc', '#ff8800'], seed: 22 },
    { id: 'pointdefense', name: 'POINT DEFENSE', dir: 'pointdefense', hubPath: '/pdef/', url: null, kind: 'gas', r: 180,
      colors: ['#66ffff', '#ffff66'], seed: 33 },
    { id: 'phix',         name: 'PHIX',          dir: 'phix',         hubPath: '/phix/', url: null, kind: 'gas', r: 200,
      colors: ['#ff00ff', '#ff5500'], seed: 44 },
];

const THETA0 = [0.3, 2.2, 4.1, 5.5];

/** All bodies in orbital order (planets inner to outer, then the station). */
export const BODIES: BodyDef[] = (() => {
    const out: BodyDef[] = [];
    PLANETS.forEach((p, idx) => {
        const i = idx + 1;                       // 1 = innermost planet = newest
        const k = kOf(i);
        out.push({
            ...p,
            parent: 'sun',
            orbitR: R_MAX / Math.pow(k, 2 / 3),
            omega: 2 * Math.PI * k / DAY,
            theta0: THETA0[idx],
            soi: 900 + 200 * i,
            mu: 400 * p.r * p.r,
        });
    });
    // the station: INNERMOST object — between the sun and perilune — and the
    // spawn rides its orbit (see SPAWN_R / spawnPoint)
    const stR = 2671;
    out.push({
        id: 'station', name: 'STATION', dir: '', hubPath: null,
        url: 'https://bj21.dunaway.io', kind: 'station', r: 80,
        parent: 'sun',
        colors: ['#34d399', '#ffffff'], seed: 7,
        orbitR: stR,
        omega: Math.sqrt(MU_SUN / (stR * stR * stR)),
        theta0: 1.2,
        soi: 700,
        mu: 200 * 80 * 80,
    });
    return out;
})();

/** Position of a body at time t (s since the Unix epoch). */
export function bodyPos(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    return { x: Math.cos(a) * b.orbitR, y: Math.sin(a) * b.orbitR };
}

/**
 * Absolute velocity of a body at time t: its local orbital motion composed
 * with its parent frame's motion. Planets compose from the sun; a future
 * satellite orbiting a planet composes from that planet — callers always
 * get the inertial (solar-frame) velocity to match against.
 */
export function bodyVel(b: BodyDef, t: number): { x: number; y: number } {
    const a = b.theta0 + b.omega * t;
    const s = b.omega * b.orbitR;
    const vx = -Math.sin(a) * s, vy = Math.cos(a) * s;
    if (b.parent === 'sun') return { x: vx, y: vy };
    const parent = BODIES.find((x) => x.id === b.parent);
    if (!parent) return { x: vx, y: vy };
    const pv = bodyVel(parent, t);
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

/** Exact circular-orbit speed at radius r around the sun. */
export function circularSpeed(r: number): number {
    return Math.sqrt(MU_SUN / r);
}

/**
 * The spawn point: the station's orbit, ~1000 px behind the station in true
 * anomaly — a stable circular solar orbit (same radius, same omega), so the
 * separation holds forever and the station is on screen at boot.
 */
export function spawnPoint(): { x: number; y: number; vx: number; vy: number; angle: number } {
    const st = BODIES.find((x) => x.id === 'station')!;
    const a = st.theta0 - 1000 / st.orbitR;   // behind the station (both CCW)
    const v = circularSpeed(st.orbitR);
    return {
        x: Math.cos(a) * st.orbitR,
        y: Math.sin(a) * st.orbitR,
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
}

/** One frame of control input (from the keyboard or the touch pad). */
export interface InputFrame {
    rcs: { x: number; y: number };   // unit-ish vector, screen-relative
    rotIn: number;                   // -1..1
    main: boolean;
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
 * Advance the ship one frame: rotation, spool, thrust, gravity (sun + any
 * SOI, integrated inertially — the frame never switches, so SOI crossings
 * need no handoff and captures/slingshots are just orbits). Every body is a
 * uniform sphere: inside its surface gravity falls off linearly to zero at
 * the center (real mass does this) — there are no collisions, so a ship that
 * flies through a planet must not hit a 1/d^2 singularity. Gravity uses a
 * leapfrog split (half kick, full drift, half kick): symmetric, so bound
 * orbits do not spiral. Torus wrap at the end.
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

    // gravity: the sun always; the SOI body adds its own pull (never switches
    // frames, so captures and slingshots are just ... orbits). Uniform-sphere
    // interiors: gravity falls off linearly to zero at each body's center.
    // Leapfrog split (half kick, drift, half kick) — symmetric, so bound
    // orbits do not spiral under the integrator.
    const SUN_R = 88;
    const gravAt = (gx: number, gy: number): { x: number; y: number } => {
        let ax = 0, ay = 0;
        const r = Math.hypot(gx, gy);
        if (r > 1) {
            const ag = r < SUN_R ? (MU_SUN * r) / (SUN_R * SUN_R * SUN_R) : MU_SUN / (r * r);
            ax -= (gx / r) * ag;
            ay -= (gy / r) * ag;
        }
        const soi = soiAt(gx, gy, t);
        if (soi) {
            const p = bodyPos(soi, t);
            const dx = gx - p.x, dy = gy - p.y;
            const d = Math.hypot(dx, dy);
            if (d > 1) {
                const ab = d < soi.r ? (soi.mu * d) / (soi.r * soi.r * soi.r) : soi.mu / (d * d);
                ax -= (dx / d) * ab;
                ay -= (dy / d) * ab;
            }
        }
        return { x: ax, y: ay };
    };
    const half = gravAt(s.x, s.y);
    s.vx += half.x * dt * 0.5;
    s.vy += half.y * dt * 0.5;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    const full = gravAt(s.x, s.y);
    s.vx += full.x * dt * 0.5;
    s.vy += full.y * dt * 0.5;

    // wrap
    const w = wrapPos(s.x, s.y);
    s.x = w.x;
    s.y = w.y;
}

// ------------------------------------------------- velocity controls ---

/**
 * The velocity servo: fly the ship onto a desired velocity vector. Far from
 * it, rotate the hull at the real rotAccel/maxRot limits (PD on the heading
 * error — the D term stops the nose from oscillating) and burn the main
 * engine when the nose is roughly on the correction; close to it, trim with
 * the thrusters; on it, hold. This is the whole control law: fast travel,
 * match speed and orbital insertion all feed it a different desired vector.
 */
export function velocityServo(s: ShipState, wvx: number, wvy: number): InputFrame {
    const dvx = wvx - s.vx, dvy = wvy - s.vy;
    const dv = Math.hypot(dvx, dvy);
    if (dv < TUNE.MATCH_TOL) {
        // on the rail: hold (hands-off; nothing decays the velocity now)
        return { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };
    }
    if (dv < 80) {
        // fine trim with the thrusters
        return { rcs: { x: dvx / dv, y: dvy / dv }, rotIn: 0, main: false };
    }
    const want = Math.atan2(dvy, dvx);
    const err = angDiff(want, s.angle);
    return {
        rcs: { x: 0, y: 0 },
        rotIn: Math.max(-1, Math.min(1, 4 * err - 2.2 * s.av)),
        main: Math.abs(err) < 0.3,
    };
}

/**
 * MATCH SPEED: null the ship's velocity against `tv` (the target's composed
 * velocity — planets from the sun's frame, satellites from their SOI frame).
 * Pure convenience command: it is a velocity servo, nothing more.
 */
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
    phase: 'transfer' | 'insert';   // arrival: low orbit (planets) / rest (station)
    replanT: number;                // countdown to the next 10 Hz replan
    dist: number;                   // last planned distance
    eta: number;                    // last planned arrival time (s)
    orbitSense: 1 | -1;             // insertion direction (prograde by default)
}

const NO_INPUT: InputFrame = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };

/**
 * One fast-travel frame. TRANSFER: turn-and-burn on the suicide-burn rail —
 * rail speed sqrt(2 a (d - arrival)) with a braking margin (the flip costs
 * ~1 s of travel), uncapped, so there is no speed limit. INSERT: planets
 * get an orbital insertion onto a low circular orbit; satellites (and the
 * station) get a close speed match so the dock clamps trigger. Replanned at
 * 10 Hz; any player input cancels (hub's job).
 */
export function autopilotStep(s: ShipState, ap: Autopilot, t: number, dt: number): InputFrame {
    if (!ap.active) return NO_INPUT;
    const b = bodyById(ap.targetId);
    const tv = bodyVel(b, t);

    if (ap.phase === 'insert') {
        const p = bodyPos(b, t);
        const rx = s.x - p.x, ry = s.y - p.y;
        const rad = Math.hypot(rx, ry);

        // the station is a satellite, not a planet: approach the dock band
        // and let the magnetic clamps (hub-side) finish the job
        if (b.kind === 'station') {
            const inward = Math.max(0, rad - b.r - 15);
            const sp = Math.min(40, inward);
            return velocityServo(s, tv.x - (rx / (rad || 1)) * sp, tv.y - (ry / (rad || 1)) * sp);
        }

        const rTarget = b.r + TUNE.ORBIT_ALT;
        // tangential speed for a circular orbit at the current radius, plus a
        // radial correction term that walks the radius onto the target
        const vt = Math.sqrt(b.mu / Math.max(rad, b.r));
        const tx = (-ry / (rad || 1)) * ap.orbitSense, ty = (rx / (rad || 1)) * ap.orbitSense;
        const radialErr = Math.max(-80, Math.min(80, 1.2 * (rTarget - rad)));
        const wvx = tv.x + tx * vt + (rx / (rad || 1)) * radialErr;
        const wvy = tv.y + ty * vt + (ry / (rad || 1)) * radialErr;
        const vtNow = (s.vx - tv.x) * tx + (s.vy - tv.y) * ty;
        const vrNow = (s.vx - tv.x) * (rx / (rad || 1)) + (s.vy - tv.y) * (ry / (rad || 1));
        if (Math.abs(rad - rTarget) < TUNE.ORBIT_BAND
            && Math.abs(Math.abs(vtNow) - vt) < TUNE.ORBIT_V_TOL
            && Math.abs(vrNow) < TUNE.ORBIT_V_TOL) {
            ap.active = false;                 // low orbit established
            return NO_INPUT;
        }
        return velocityServo(s, wvx, wvy);
    }

    // ---- transfer: coast to the target's neighborhood, then insert
    ap.replanT -= dt;
    if (ap.replanT <= 0) {
        ap.replanT = 0.1;
        const pf = bodyPos(b, t + ap.eta);
        const df = wrapDelta(s.x, s.y, pf.x, pf.y);
        ap.dist = Math.hypot(df.x, df.y);
        ap.eta = 2 * Math.sqrt(Math.max(ap.dist, 1) / TUNE.A_EFF);
    }

    const p = bodyPos(b, t);
    const d = wrapDelta(s.x, s.y, p.x, p.y);
    const dist = Math.hypot(d.x, d.y);
    const rel = Math.hypot(s.vx - tv.x, s.vy - tv.y);

    if (dist < b.soi && rel < 80) {
        // close enough and slow enough to hand off to the arrival phase
        ap.phase = 'insert';
        const rx = s.x - p.x, ry = s.y - p.y;
        const tvx = s.vx - tv.x, tvy = s.vy - tv.y;
        // keep the sense the ship already has (fewer 180 flips on insertion);
        // cross product z = rx*tvy - ry*tvx > 0 means the ship is going CCW
        const cross = rx * tvy - ry * tvx;
        ap.orbitSense = cross >= 0 ? 1 : -1;
        return NO_INPUT;
    }

    // suicide-burn rail: sqrt(2 a (d - arrival)) with a braking margin (the
    // flip costs ~1 s of travel and the RCS trim phase brakes at only
    // RCS_ACC). Uncapped: there is no speed limit on fast travel.
    const ux = d.x / (dist || 1), uy = d.y / (dist || 1);
    const arrival = b.kind === 'station' ? b.r + TUNE.DOCK_DIST : b.r * 2 + TUNE.ORBIT_ALT;
    const vAlong = Math.max(40, Math.sqrt(2 * (TUNE.A_EFF * 0.35) * Math.max(dist - arrival, 0)));
    const dvx = ux * vAlong + tv.x - s.vx;
    const dvy = uy * vAlong + tv.y - s.vy;
    return velocityServo(s, dvx, dvy);
}

/**
 * Magnetic docking clamps: inside the dock band the surface point pulls the
 * ship in (a spring) while the relative velocity damps toward the body's —
 * otherwise deep-well docking is impossible (local gravity at the band can
 * exceed the RCS accel; platinumbelt's platinum magnetism is the precedent).
 * The hub only calls this while the player is hands-off (docking intent).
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

/**
 * Trajectory prediction (the aim-assist look): integrate the ship forward
 * with no input and sample the path at fixed arc spacing. `closed` = the
 * path came back around (a capture orbit); `escape` = it left the system.
 * Hub draws it as platinumbelt solver dots — orange, spaced, twinkling.
 */
export interface PredPath {
    pts: Array<{ x: number; y: number }>;
    closed: boolean;
    escape: boolean;
}

export function predictPath(s: ShipState, t: number, maxSec = 240): PredPath {
    const sim: ShipState = { ...s, av: 0, spool: 0 };
    const NOIN: InputFrame = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };
    const pts: Array<{ x: number; y: number }> = [];
    let acc = 0;
    let acc2 = 0;
    const start = { x: sim.x, y: sim.y };
    let prevX = sim.x, prevY = sim.y;
    let closed = false, escape = false;
    const steps = Math.round(maxSec / 0.2);
    for (let i = 0; i < steps; i++) {
        stepShip(sim, NOIN, 0.2, t + i * 0.2);
        acc += Math.hypot(sim.x - prevX, sim.y - prevY);
        prevX = sim.x;
        prevY = sim.y;
        if (acc >= 14) {
            acc = 0;
            pts.push({ x: sim.x, y: sim.y });
        }
        if (pts.length > 8 && Math.hypot(sim.x - start.x, sim.y - start.y) < 14) {
            closed = true;
            pts.push({ x: start.x, y: start.y });
            break;
        }
        // escape: cumulative arc length walked past 2.5 torus-widths (the
        // position wraps, so displacement alone would hide a ship leaving;
        // any bound orbit accumulates far less arc than this)
        acc2 += Math.hypot(sim.vx, sim.vy) * 0.2;
        if (acc2 > 2.5 * TORUS) {
            escape = true;
            break;
        }
    }
    return { pts, closed, escape };
}

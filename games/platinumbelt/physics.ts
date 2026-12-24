/**
 * physics — the collision and destruction engine.
 * Produces: stepping/wrapping, broad-phase + cell-level contacts with plastic crushing, obliteration, fault stress/rupture, radial explosions, thin erosion, fragmentation and the cosmetic gravel.
 * Consumes: RigidBody cells/faults/pgms (splitBody/makePgmMote/buildComponentBody), the perf instruments, the scene's audio/fx hooks and TUNE.
 */
// Broad-phase circles, cell-level contact zones, impulse resolution with
// local plastic crushing (density goes up, brightness goes up), obliteration
// of tiny bodies, radial explosions, fault-line stress and gravel.

// (ROCK_RGB was imported here but never used; noUnusedLocals forces its removal)
import { PGM_VAL, WORLD_Y, splitBody, makePgmMote, buildComponentBody } from './bodies.js';
import { PERF_ON, perfTime } from './perf.js';
import type { RigidBody, Fault, FaultLine, PgmPiece, CellRec, Vec } from './bodies.js';
import type { CollisteroidsScene } from './collisteroids.js';

export const TUNE = {
    RESTITUTION: 0.08,
    RESTING_VEL: 40,           // approach speed below this = resting contact (no bounce)
    BAUMGARTE: 0.20,           // penetration-resolution bias factor
    PEN_SLOP: 0.5,             // tolerated overlap (px) before the bias kicks in
    BIAS_VEL_CAP: 90,          // cap on the bias correction velocity
    CRUSH_MIN_RV: 40,          // contacts slower than this never crush rock
    CRUSH_J_PER_CELL: 55,      // impulse converted into crushed cells
    MAX_CRUSH_CELLS: 36,
    OBLITERATE_MASS_RATIO: 6,  // big/small mass ratio
    OBLITERATE_SPEED: 250,
    MIN_BODY_CELLS: 15,
    THIN_RUN: 12,               // cells thinner than this (min h/v run) erode to dust
    DUST_R: 18,                 // created bodies smaller than this erode to dust
    FRACTURE: 0.6,              // fault failure thresholds × this (lower = splits easier)
    COLLIDE_STRESS: 0.25,       // collision impulses stress faults × this (shots unaffected)
    WARN_SPEED: 180,            // rocks at least this fast draw the red trajectory warning
    MAG_RANGE: 130,             // ship magnetism reaches this far for loose platinum
    MAG_ACC: 320,               // magnetism acceleration at point-blank (fades with range)
    MAG_DAMP: 2.5,              // relative-velocity damping per second at point-blank (kills orbit slingshots)
    GRAVEL_CAP: 2600,
    SHIP_BOUNCE_TH: 4200,
    SHIP_SCRAPE_TH: 16000,
    SHIP_DENT_TH: 22000,
    EXPLOSION: { rv: 9, rc: 19, rs: 58, shove: 3000, faultJ: 3200 }
};

/** One grain of the cosmetic gravel. */
export interface Gravel {
    x: number;
    y: number;
    vx: number;
    vy: number;
    val: number;
    ph: number;
    fs: number;
}

/** Seam translation that places the smaller-grid body next to the other one. */
interface FrameOff {
    ox: number;
    oy: number;
}

/** The smaller-grid body of a contact and its seam translation. */
interface Ghost {
    body: RigidBody;
    ox: number;
    oy: number;
}

/** A fault rupture waiting to be split after the contact loop. */
interface SplitReq {
    body: RigidBody;
    fault: Fault;
    shot: boolean;
}

/**
 * A rock cell that fragmentation scatters as dust.
 */
interface DustCell {
    x: number;
    y: number;
    vx: number;
    vy: number;
}

/** One 4-connected rock component of a body. */
interface CompEntry {
    cells: CellRec[];
}

/** Components of a body plus the per-cell component id (-1 = none). */
interface Components {
    comps: CompEntry[];
    comp: Int16Array;
}

/** Where a component's child body lives in the parent's grid. */
interface ChildInfo {
    child: RigidBody;
    minx: number;
    miny: number;
}

/** World-space spawn data for a platinum piece set free by a blast cut. */
interface MoteSpawn {
    x: number;
    y: number;
    cells: Vec[];
    vx: number;
    vy: number;
    av: number;
}

/** Result of the post-blast fragmentation of one body. */
interface FragResult {
    fragmented: boolean;
    children: RigidBody[];
    motes: MoteSpawn[];
    dust: DustCell[];
}

// gentle ship magnetism: free-floating platinum motes within range drift
// toward the ship (fading with distance) — embedded pieces are unaffected
/** Gentle ship magnetism: free-floating motes in range drift toward the ship, relative-damped so they converge instead of slingshotting. */
export function applyMagnetism(scene: CollisteroidsScene, dt: number): void {
    const ship = scene.ship;
    if (!ship || ship.destroyed) return;
    const W = scene.W;
    for (const b of scene.bodies) {
        if (b.destroyed || b.isShip || b.rockCount !== 0 || !b.hasPgm()) continue;
        let dx = ship.x - b.x, dy = ship.y - b.y;
        if (dx > W / 2) dx -= W; else if (dx < -W / 2) dx += W;
        // the torus is 4:3: y wraps at WORLD_Y, not at the 800 of x
        if (dy > WORLD_Y / 2) dy -= WORLD_Y; else if (dy < -WORLD_Y / 2) dy += WORLD_Y;
        const d = Math.hypot(dx, dy);
        if (d < 1 || d >= TUNE.MAG_RANGE) continue;
        const near = 1 - d / TUNE.MAG_RANGE;
        // damp the mote's velocity RELATIVE to the ship: a pure central pull
        // would slingshot/orbit fly-bys; this bleeds that energy off so motes
        // converge onto the ship's motion and drift into scoop range
        const dmp = Math.min(1, TUNE.MAG_DAMP * near * dt);
        b.vx -= (b.vx - ship.vx) * dmp;
        b.vy -= (b.vy - ship.vy) * dmp;
        const a = TUNE.MAG_ACC * near;
        b.vx += dx / d * a * dt;
        b.vy += dy / d * a * dt;
    }
}

/** Spawns one gravel grain (capped; per-grain flicker phase + speed). */
export function spawnGravel(scene: CollisteroidsScene, x: number, y: number, vx: number, vy: number, val: number): void {
    if (scene.gravel.length >= TUNE.GRAVEL_CAP) scene.gravel.shift();
    // ph/fs: per-grain phosphor flicker phase + speed (vector-monitor shimmer)
    scene.gravel.push({ x, y, vx, vy, val: val || 1,
        ph: Math.random() * Math.PI * 2, fs: 2.2 + Math.random() * 2.6 });
}

/** Advances and wraps every body, aging the flash/reveal timers (perf-instrumented). */
export function stepBodies(scene: CollisteroidsScene, dt: number): void {
    if (!PERF_ON) return _stepBodies(scene, dt);
    return perfTime('stepBodies', () => _stepBodies(scene, dt));
}
/** The step body: integrate, wrap on each body's own torus, compact the list in place. */
function _stepBodies(scene: CollisteroidsScene, dt: number): void {
    let w = 0;
    for (let i = 0; i < scene.bodies.length; i++) {
        const b = scene.bodies[i];
        if (b.destroyed) continue;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.angle += b.av * dt;
        // wrap on each body's own torus: rocks/bullets/gravel use the extended
        // field (80px off-screen belt per side, so a wrap is never visible);
        // the ship's torus is the visible screen itself
        if (b.x < b.wrapMin) b.x += b.period;
        else if (b.x > b.wrapMax) b.x -= b.period;
        if (b.y < b.wrapMinY) b.y += b.periodY;
        else if (b.y > b.wrapMaxY) b.y -= b.periodY;
        if (b.flash > 0) b.flash -= dt;
        if (b.revealT > 0) b.revealT -= dt;
        if (b.massDirty) b.recompute();
        if (b.destroyed) continue;
        if (b.exposureDirty) b.computeExposure();
        scene.bodies[w++] = b;   // compact in place: no per-frame allocation
    }
    scene.bodies.length = w;
}

// Place the smaller-grid body near the other one using per-axis minimum-image
// on its own torus, returning the seam-translation offset. Contacts are then
// resolved in the other body's true frame — wrap seams stop mattering.
/** Per-axis minimum-image seam translation placing the smaller-grid body next to the other one. */
function frameOffset(S: RigidBody, L: RigidBody): FrameOff {
    let ox = 0, oy = 0;
    const dx = L.x - S.x, dy = L.y - S.y;
    if (dx > S.period / 2) ox = S.period;
    else if (dx < -S.period / 2) ox = -S.period;
    if (dy > S.periodY / 2) oy = S.periodY;
    else if (dy < -S.periodY / 2) oy = -S.periodY;
    return { ox, oy };
}

// velocity of a body at a world point, evaluated against an effective
// (possibly seam-translated) center position
/** Velocity of a body at a world point, against an effective (seam-translated) center. */
function velAtPos(body: RigidBody, ex: number, ey: number, wx: number, wy: number): Vec {
    const rx = wx - ex, ry = wy - ey;
    return { x: body.vx - body.av * ry, y: body.vy + body.av * rx };
}

/** The contact pass over every body pair (perf-instrumented). */
export function collideBodies(scene: CollisteroidsScene, dt: number): void {
    if (!PERF_ON) return _collideBodies(scene, dt);
    return perfTime('collideBodies', () => _collideBodies(scene, dt));
}
/** The collision body: broad-phase pairs in the seam-corrected frame, then the deferred fault splits. */
function _collideBodies(scene: CollisteroidsScene, dt: number): void {
    const bodies = scene.bodies;
    const splitQueue: SplitReq[] = [];

    for (let i = 0; i < bodies.length; i++) {
        let A = bodies[i];
        if (A.destroyed) continue;
        for (let j = i + 1; j < bodies.length; j++) {
            let B = bodies[j];
            if (B.destroyed) continue;
            // work in the larger-grid body's true frame, with the smaller-grid
            // body seam-translated onto it
            let S = (A.gw * A.gh <= B.gw * B.gh) ? A : B;
            let L = S === A ? B : A;
            let off = frameOffset(S, L);
            let sx = S.x + off.ox, sy = S.y + off.oy;
            let dx = L.x - sx, dy = L.y - sy;
            let d = Math.hypot(dx, dy);
            if (d === 0) { dx = 1; d = 1; }
            let R = A.boundR + B.boundR;
            if (d >= R) continue;
            // n must point from A to B (impulse convention below); the delta
            // here points S→L, so flip it when the smaller body is B
            let nx = dx / d, ny = dy / d;
            if (B === S) { nx = -nx; ny = -ny; }
            resolvePair(scene, A, B, nx, ny, d, R, splitQueue, dt,
                { body: S, ox: off.ox, oy: off.oy }, sx, sy, L.x, L.y);
        }
    }

    // deferred splits
    for (let s of splitQueue) {
        if (s.body.destroyed) continue;
        doSplit(scene, s.body, s.fault);
    }
    if (splitQueue.length) scene.bodies = scene.bodies.filter(b => !b.destroyed);
}

/** Runs a fault split and handles its children (erosion, dusting, freed motes). */
function doSplit(scene: CollisteroidsScene, body: RigidBody, fault: Fault, shot = false): void {
    if (PERF_ON) return perfTime('doSplit', () => _doSplit(scene, body, fault, shot));
    return _doSplit(scene, body, fault, shot);
}
/** The un-instrumented split body. */
function _doSplit(scene: CollisteroidsScene, body: RigidBody, fault: Fault, shot = false): void {
    let res = splitBody(scene, body, fault);
    if (!res) return;
    if (shot) scene.shotSplits = (scene.shotSplits || 0) + 1;
    for (let c of res.children) {
        erodeThin(scene, c);
        // children smaller than the ship erode to dust (pgm pieces inside pop as motes)
        if (c.boundR < TUNE.DUST_R) { dustBody(scene, c); continue; }
        scene.bodies.push(c);
    }
    // seam-split platinum pops free as scoopable motes
    for (let f of res.freedData) {
        let mote = makePgmMote(scene, f.x, f.y, f.vx, f.vy, f.cells);
        mote.av = f.av;
        scene.bodies.push(mote);
        if (scene.fxSpark) scene.fxSpark(f.x, f.y, 0xff8800, 10);
    }
    if (res.freedData.length > 0 && scene.snd) scene.snd.chime();
    if (scene.snd) scene.snd.split();
    if (scene.fxSpark) scene.fxSpark(body.x, body.y, 0x00ffcc, 18);
}

// (sx, sy, lx, ly were never read inside resolvePair; noUnusedParameters forces the underscores)
/** One contact pair: cell-level contact zones, resting-contact impulse with Baumgarte bias, crushing, fault stress, ship dent/scrape judgment and de-penetration. */
function resolvePair(scene: CollisteroidsScene, A: RigidBody, B: RigidBody, nx: number, ny: number, d: number, R: number, splitQueue: SplitReq[], dt: number, ghost: Ghost, _sx: number, _sy: number, _lx: number, _ly: number): void {
    // contact cells: sample cells of the smaller body that overlap the other
    // body's cells (no lens box — a tight box around the center-line midpoint
    // rejects the actual overlap when a small body is deep inside a big one,
    // which is exactly how bodies used to phase through each other)
    let [S, Lb] = (A.gw * A.gh <= B.gw * B.gh) ? [A, B] : [B, A];
    let stride = Math.max(1, Math.floor(Math.sqrt((S.gw * S.gh) / 500)));
    let contacts: Vec[] = [];
    let touchedShipCell = false;
    void touchedShipCell;   // written below but never read in the original either; kept for its property-reading write
    for (let gy = 0; gy < S.gh && contacts.length < 90; gy += stride) {
        for (let gx = 0; gx < S.gw && contacts.length < 90; gx += stride) {
            if (!S.cells[gy * S.gw + gx]) continue;
            let w = S.l2w(gx, gy);
            let wx = w.x + (ghost.body === S ? ghost.ox : 0);
            let wy = w.y + (ghost.body === S ? ghost.oy : 0);
            let otherCell = Lb.cellAtWorld(wx, wy);
            if (otherCell) {
                contacts.push({ x: wx, y: wy });
                if (S.isShip || Lb.isShip) touchedShipCell = true;
            }
        }
    }
    if (!contacts.length) return;

    let ccx = 0, ccy = 0;
    for (let c of contacts) { ccx += c.x; ccy += c.y; }
    ccx /= contacts.length; ccy /= contacts.length;

    // centers in the contact frame (ghost translation applied), and contact
    // points translated back into each body's real frame for its impulses
    let aex = A.x + (ghost.body === A ? ghost.ox : 0);
    let aey = A.y + (ghost.body === A ? ghost.oy : 0);
    let bex = B.x + (ghost.body === B ? ghost.ox : 0);
    let bey = B.y + (ghost.body === B ? ghost.oy : 0);
    let cAx = ccx - (ghost.body === A ? ghost.ox : 0);
    let cAy = ccy - (ghost.body === A ? ghost.oy : 0);
    let cBx = ccx - (ghost.body === B ? ghost.ox : 0);
    let cBy = ccy - (ghost.body === B ? ghost.oy : 0);

    let vA = velAtPos(A, aex, aey, ccx, ccy), vB = velAtPos(B, bex, bey, ccx, ccy);
    let rvx = vB.x - vA.x, rvy = vB.y - vA.y;
    let rvn = rvx * nx + rvy * ny;

    // obliteration: small body, big impactor
    let small = A.mass <= B.mass ? A : B;
    let big = A.mass <= B.mass ? B : A;
    if (!small.isShip && !big.isShip && !small.hasPgm() && small.rockCellCount() > 0 &&
        big.mass > small.mass * TUNE.OBLITERATE_MASS_RATIO && -rvn > TUNE.OBLITERATE_SPEED) {
        obliterate(scene, small, big, nx, ny, -rvn, splitQueue);
        return;
    }

    let rAx = ccx - aex, rAy = ccy - aey, rBx = ccx - bex, rBy = ccy - bey;
    let rnA = rAx * ny - rAy * nx, rnB = rBx * ny - rBy * nx;
    let k = 1 / A.mass + 1 / B.mass + rnA * rnA / A.inertia + rnB * rnB / B.inertia;
    let approaching = rvn < 0;
    let J = 0;
    {
        // Box2D-style resting contacts: slow approaches don't bounce, and a
        // Baumgarte bias gives overlapping pairs (even huge masses) a real,
        // mass-weighted separation impulse, so contacts settle instead of
        // grinding against each other forever.
        let e = -rvn > TUNE.RESTING_VEL ? TUNE.RESTITUTION : 0;
        let overlap = R - d;
        let bias = 0;
        if (dt > 0 && overlap > TUNE.PEN_SLOP) {
            bias = Math.min(TUNE.BAUMGARTE / dt * (overlap - TUNE.PEN_SLOP), TUNE.BIAS_VEL_CAP);
        }
        if (approaching || bias > 0) {
            J = (-(1 + e) * rvn + bias) / k;
            if (J < 0) J = 0;
        }
    }

    let ship = A.isShip ? A : (B.isShip ? B : null);
    let shipScrape = false;

    if (J > 0) {
        // only real impacts crush rock and stress faults; resting-contact bias
        // must never chew rock or rip faults open (that fed endless grind loops)
        let isImpact = approaching && -rvn > TUNE.CRUSH_MIN_RV;
        let nCrush = isImpact ? Math.min(TUNE.MAX_CRUSH_CELLS, Math.floor(J / TUNE.CRUSH_J_PER_CELL)) : 0;
        if (nCrush > 0) {
            crushContacts(scene, A, B, contacts, nCrush, ghost);
            J *= 0.82; // absorbed
        }
        A.applyImpulse(-J * nx, -J * ny, cAx, cAy);
        B.applyImpulse(J * nx, J * ny, cBx, cBy);
        if (isImpact) {
            queueFaultStress(splitQueue, A, J * nx * TUNE.COLLIDE_STRESS, J * ny * TUNE.COLLIDE_STRESS, cAx, cAy);
            queueFaultStress(splitQueue, B, J * nx * TUNE.COLLIDE_STRESS, J * ny * TUNE.COLLIDE_STRESS, cBx, cBy);
            if (scene.snd && J > 120) scene.snd.impact(J);
        }
    }

    // positional de-penetration
    let overlap = R - d;
    if (overlap > 0.5) {
        let push = Math.min(overlap * 0.35, 3);
        let wB = B.mass / (A.mass + B.mass), wA = 1 - wB;
        if (!A.isShip) { A.x -= nx * push * wA; A.y -= ny * push * wA; }
        if (!B.isShip) { B.x += nx * push * wB; B.y += ny * push * wB; }
    }

    if (ship && !ship.destroyed) {
        if (scene.shipInvuln <= 0) {
            if (J > TUNE.SHIP_DENT_TH) { scene.onShipDeath(); return; }
            if (J > TUNE.SHIP_SCRAPE_TH) shipScrape = true;
        }
        if (shipScrape) {
            if (scene.snd) scene.snd.scrape();
            if (scene.fxSpark) scene.fxSpark(ccx, ccy, 0xffeeaa, 8);
        } else if (J > TUNE.SHIP_BOUNCE_TH) {
            if (scene.snd) scene.snd.tick();
        }
    }
}

// crush n cells at the contact zone, alternating sides. The ship is armored:
// crush never chips it (only dent-class impacts kill). Contacts are in the
// true frame of the larger-grid body; `ghost` carries the smaller body's seam
// translation so its grid lookups use its real frame.
/** Crushes n cells at the contact zone, alternating sides (the armored ship never chips). */
function crushContacts(scene: CollisteroidsScene, A: RigidBody, B: RigidBody, contacts: Vec[], n: number, ghost: Ghost): void {
    let done = 0;
    for (let i = 0; i < contacts.length && done < n; i++) {
        let w = contacts[i];
        for (let body of [A, B]) {
            if (done >= n) break;
            let wx = w.x, wy = w.y;
            if (ghost.body === body) { wx -= ghost.ox; wy -= ghost.oy; }
            let l = body.w2l(wx, wy);
            let gx = Math.round(l.x), gy = Math.round(l.y);
            let v = body.cell(gx, gy);
            if (!v) continue;
            if (body.isShip) continue;   // armored hull: crush never chips the ship
            if (v === PGM_VAL) continue; // platinum does not crush
            if (v < 4) {
                body.setCell(gx, gy, v + 1);
            } else {
                body.setCell(gx, gy, 0);
                spawnGravel(scene, wx, wy,
                    body.vx + (Math.random() - 0.5) * 40,
                    body.vy + (Math.random() - 0.5) * 40, 4);
            }
            done++;
        }
    }
}

/** Obliteration: a tiny body under a big impactor becomes gravel; its platinum pops free as motes. */
function obliterate(scene: CollisteroidsScene, small: RigidBody, big: RigidBody, nx: number, ny: number, speed: number, splitQueue: SplitReq[]): void {
    // rock becomes gravel spray, PGM pieces pop out as free motes
    let emitted = 0;
    small.forEachCell((gx: number, gy: number, v: number): void => {
        if (v === PGM_VAL) return;
        if (emitted < 28 && Math.random() < 0.3) {
            let w = small.l2w(gx, gy);
            spawnGravel(scene, w.x, w.y,
                small.vx + nx * speed * 0.3 + (Math.random() - 0.5) * 60,
                small.vy + ny * speed * 0.3 + (Math.random() - 0.5) * 60, v);
            emitted++;
        }
    });
    let motes: RigidBody[] = [];
    for (let piece of small.pgms) {
        let c0 = piece.cells[0];
        let w = small.l2w(c0.x, c0.y);
        let mote = makePgmMote(scene, w.x, w.y,
            small.vx + (Math.random() - 0.5) * 30,
            small.vy + (Math.random() - 0.5) * 30);
        motes.push(mote);
    }
    // momentum handoff to the impactor
    big.applyImpulse(small.mass * nx * speed * 0.25, small.mass * ny * speed * 0.25, small.x, small.y);
    queueFaultStress(splitQueue, big, small.mass * nx * speed * 0.5 * TUNE.COLLIDE_STRESS, small.mass * ny * speed * 0.5 * TUNE.COLLIDE_STRESS, small.x, small.y);
    small.destroy();
    if (scene.snd) scene.snd.crunch(speed);
    if (scene.fxSpark) scene.fxSpark(small.x, small.y, 0xccccdd, 10);
    // defer motes so iteration is safe
    scene.time.delayedCall(0, (): void => {
        for (let m of motes) if (!m.destroyed) scene.bodies.push(m);
    });
}

// Project an impulse against every fault; queue the strongest failure.
// Wedge model: only the impulse component perpendicular to the fault opens
// it, scaled by how close the impact lands to the fault line. Parallel
// shots shear along the fault and never split it.
/** Distance from a point to a fault segment. */
function distPointToFault(px: number, py: number, f: FaultLine): number {
    let dx = f.bx - f.ax, dy = f.by - f.ay;
    let len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - f.ax, py - f.ay);
    let t = ((px - f.ax) * dx + (py - f.ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (f.ax + t * dx), py - (f.ay + t * dy));
}

// How far an impulse at a world point exceeds a fault's failure threshold.
// Positive = the fault tears. Pure function so the shot solver can reuse it.
/** How far an impulse at a world point exceeds a fault's failure threshold (positive = it tears); pure, for the shot solver. */
export function faultExcess(body: RigidBody, fault: Fault, jx: number, jy: number, atX: number, atY: number): number {
    if (fault.failed) return -1;
    const c = Math.cos(-body.angle), s = Math.sin(-body.angle);
    let jlx = jx * c - jy * s, jly = jx * s + jy * c;
    let fdx = fault.bx - fault.ax, fdy = fault.by - fault.ay;
    let flen = Math.hypot(fdx, fdy) || 1;
    let fnx = -fdy / flen, fny = fdx / flen;
    let perp = Math.abs(jlx * fnx + jly * fny);              // wedge component
    let at = body.w2l(atX, atY);
    let d = distPointToFault(at.x, at.y, fault);
    let prox = Math.max(0, 1 - d / 32);
    if (prox <= 0) return -1;
    let opening = perp * prox;
    let threshold = fault.strength * (40 + body.mass * 0.35) * TUNE.FRACTURE;
    return opening - threshold;
}

// Best-fault selection shared by the live sim and the shot solver: the fault
// with the highest positive excess, or null. Gameplay ruptures exactly this
// fault; the solver predicts exactly this fault.
/** Best-fault selection shared by the sim and the solver: the fault with the highest positive excess, or null. */
export function selectRupture(body: RigidBody, jx: number, jy: number, atX: number, atY: number): Fault | null {
    let best: Fault | null = null, bestExcess = 0;
    for (let f of body.faults) {
        if (f.failed) continue;
        let ex = faultExcess(body, f, jx, jy, atX, atY);
        if (ex > bestExcess) { best = f; bestExcess = ex; }
    }
    return best;
}

/** Queues the strongest failing fault of an impulse, when it exceeds the minimum magnitude. */
function queueFaultStress(queue: SplitReq[], body: RigidBody, jx: number, jy: number, atX: number, atY: number, shot = false): void {
    if (!body.faults.length || body.isShip) return;
    let Jmag = Math.hypot(jx, jy);
    if (Jmag < 200) return;
    let best = selectRupture(body, jx, jy, atX, atY);
    if (best) queue.push({ body, fault: best, shot });
}

// Immediate fault-stress test for an external impulse (bullet embed = shot).
/** Immediate fault-stress test for an external impulse (a bullet embed = a shot). */
export function impactFaultStress(scene: CollisteroidsScene, body: RigidBody, jx: number, jy: number, atX: number, atY: number): void {
    let q: SplitReq[] = [];
    queueFaultStress(q, body, jx, jy, atX, atY, true);
    for (let s of q) {
        if (!s.body.destroyed) doSplit(scene, s.body, s.fault, s.shot);
    }
    if (q.length) scene.bodies = scene.bodies.filter(b => !b.destroyed);
}

// pop PGM pieces that no longer touch any rock: an explosion can vaporize
// every rock cell around an embedded piece while the body stays intact, and
// the piece must go free rather than ride a body it isn't attached to
/** Pops platinum pieces that no longer touch any rock (a blast can strand them mid-body). */
export function freeStrandedPgms(scene: CollisteroidsScene, body: RigidBody): void {
    if (body.rockCount === 0 || !body.pgms.length) return;   // motes are already free
    for (let i = body.pgms.length - 1; i >= 0; i--) {
        const piece = body.pgms[i];
        let attached = false;
        for (const c of piece.cells) {
            for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const nv = body.cell(c.x + ox, c.y + oy);
                if (nv && nv !== PGM_VAL) { attached = true; break; }
            }
            if (attached) break;
        }
        if (attached) continue;
        const c0 = piece.cells[0];
        const w = body.l2w(c0.x, c0.y);
        body.removePgm(piece);
        const mote = makePgmMote(scene, w.x, w.y,
            body.vx + (Math.random() - 0.5) * 30, body.vy + (Math.random() - 0.5) * 30, piece.cells);
        mote.av = body.av * 0.5;
        scene.bodies.push(mote);
        if (scene.fxSpark) scene.fxSpark(w.x, w.y, 0xff8800, 8);
    }
}

// Radial explosion: vaporize -> crush -> shove rings, plus fault stress.
/** The radial explosion: vaporize -> crush -> shove rings, fault stress, then the fragmentation follow-ups (perf-instrumented). */
export function applyExplosion(scene: CollisteroidsScene, wx: number, wy: number, power: number): void {
    if (!PERF_ON) return _applyExplosion(scene, wx, wy, power);
    return perfTime('applyExplosion', () => _applyExplosion(scene, wx, wy, power));
}
/** The explosion body: per-body cell rings, shoves, splits, erosion/fragmentation, tiny-leftover cleanup and the ship/flash/audio verdicts. */
function _applyExplosion(scene: CollisteroidsScene, wx: number, wy: number, power: number): void {
    const E = TUNE.EXPLOSION;
    const Rv = E.rv * power, Rc = E.rc * power, Rs = E.rs * power;
    let shipHitFatal = false, shipScrape = false;
    let vaporizedPgm = 0;
    let splitQueue: SplitReq[] = [];

    for (let body of scene.bodies) {
        if (body.destroyed) continue;
        let dx = body.x - wx, dy = body.y - wy;
        let d = Math.hypot(dx, dy);
        if (d - body.boundR > Rs) continue;

        // pure-platinum motes are blast-immune: shoved, never vaporized
        if (body.rockCount === 0 && body.hasPgm()) {
            if (d > 0.5 && d <= Rs) {
                const imp = E.shove * power * Math.max(0, 1 - d / Rs);
                body.applyImpulse(dx / d * imp, dy / d * imp, body.x, body.y);
            }
            continue;
        }

        let l = body.w2l(wx, wy);
        let gx0 = Math.floor(l.x - Rc), gx1 = Math.ceil(l.x + Rc);
        let gy0 = Math.floor(l.y - Rc), gy1 = Math.ceil(l.y + Rc);
        let lostPieces: PgmPiece[] = [];
        for (let gy = Math.max(0, gy0); gy <= Math.min(body.gh - 1, gy1); gy++) {
            for (let gx = Math.max(0, gx0); gx <= Math.min(body.gw - 1, gx1); gx++) {
                let v = body.cells[gy * body.gw + gx];
                if (!v) continue;
                let w = body.l2w(gx, gy);
                let dd = Math.hypot(w.x - wx, w.y - wy);
                if (dd > Rc) continue;
                if (dd <= Rv) {
                    if (v === PGM_VAL) {
                        let piece = body.pgms.find(p => p.cells.some(c => c.x === gx && c.y === gy));
                        if (piece && !lostPieces.includes(piece)) lostPieces.push(piece);
                    } else if (body.isShip) {
                        // blast armor: needs a close-in hit to kill the hull
                        if (dd <= Rv * 0.75) shipHitFatal = true;
                    } else {
                        body.setCell(gx, gy, 0);
                        body.blastHit = true;
                        if (Math.random() < 0.22) spawnGravel(scene, w.x, w.y,
                            body.vx + (w.x - wx) * 8 + (Math.random() - 0.5) * 50,
                            body.vy + (w.y - wy) * 8 + (Math.random() - 0.5) * 50, 2);
                    }
                } else if (body.isShip) {
                    shipScrape = true;
                } else if (v !== PGM_VAL && v < 4) {
                    body.setCell(gx, gy, v + 1);
                }
            }
        }
        for (let piece of lostPieces) {
            let c0 = piece.cells[0];
            let w = body.l2w(c0.x, c0.y);
            body.removePgm(piece);
            vaporizedPgm++;
            if (scene.fxSpark) scene.fxSpark(w.x, w.y, 0xff8800, 14);
        }

        // shove
        if (d > 0.5) {
            let imp = E.shove * power * Math.max(0, 1 - d / Rs);
            body.applyImpulse(dx / d * imp, dy / d * imp, wx, wy);
        }
        // blast stress on faults (bullet fuse = shot-caused)
        if (d > 0.5) {
            queueFaultStress(splitQueue, body, dx / d * E.faultJ * power, dy / d * E.faultJ * power, wx, wy, true);
        }
    }

    for (let s of splitQueue) {
        if (!s.body.destroyed) doSplit(scene, s.body, s.fault, s.shot);
    }

    // destruction follow-ups on blasted bodies: thin erosion, then
    // fragmentation into real bodies / dust (explosion cuts without faults)
    const spawned: RigidBody[] = [];
    for (let body of scene.bodies) {
        if (body.destroyed || body.isShip || !body.blastHit) continue;
        erodeThin(scene, body);
        freeStrandedPgms(scene, body);
        const frag = checkFragmentation(scene, body, wx, wy);
        for (const ch of frag.children) { erodeThin(scene, ch); spawned.push(ch); }
        // dust grains are gravelized at the point of production — the old
        // `{ grain }` wrapper carried no x/y/vx/vy, so spawnGravel read
        // undefined and seeded invisible NaN grains that jammed GRAVEL_CAP
        for (const d of frag.dust) spawnGravel(scene, d.x, d.y, d.vx, d.vy, 2);
        for (const m of frag.motes) {
            const mote = makePgmMote(scene, m.x, m.y, m.vx, m.vy, m.cells);
            mote.av = m.av;
            spawned.push(mote);
        }
        // only a body that actually split is replaced by its children; a
        // blasted-but-intact rock keeps its crater and survives
        if (frag.fragmented) body.destroy();
    }
    for (const s of spawned) scene.bodies.push(s);

    // tiny leftovers gravelize (unless they carry platinum)
    for (let body of scene.bodies) {
        if (!body.destroyed && !body.isShip && !body.hasPgm() &&
            body.rockCellCount() < TUNE.MIN_BODY_CELLS) {
            let emitted = 0;
            body.forEachCell((gx: number, gy: number, v: number): void => {
                if (emitted < 14 && Math.random() < 0.5) {
                    let w = body.l2w(gx, gy);
                    spawnGravel(scene, w.x, w.y, body.vx + (Math.random() - 0.5) * 50,
                        body.vy + (Math.random() - 0.5) * 50, v);
                    emitted++;
                }
            });
            body.destroy();
        }
    }
    scene.bodies = scene.bodies.filter(b => !b.destroyed);

    if (shipHitFatal && scene.shipInvuln <= 0) scene.onShipDeath();
    else if (shipScrape && scene.shipInvuln <= 0) {
        if (scene.snd) scene.snd.scrape();
    }
    if (vaporizedPgm > 0 && scene.onPgmLost) scene.onPgmLost(vaporizedPgm, wx, wy);
    if (scene.snd) scene.snd.boom(power);
    if (scene.flashAt) scene.flashAt(wx, wy, E.rc * 2.6 * power);
    if (scene.shake) scene.shake(0.004 * power);
}

// ---- destruction follow-ups: thin erosion + explosion-cut fragmentation ----

// 4-connected components of a body's occupied cells.
// Returns { comps: [{ cells: [{gx,gy,v}] }], comp: id-per-cell lookup }.
/** What isRock() yields: a boolean, or the `0` of an empty cell (only tested for truthiness). */
type RockFlag = boolean | number;

/** The 4-connected rock components of a body (platinum is an inclusion, not structure). */
function components(body: RigidBody): Components {
    // rock-only connectivity: platinum is an inclusion, not structure —
    // chunks joined only by platinum are separate objects
    const isRock = (gx: number, gy: number): RockFlag => {
        if (gx < 0 || gy < 0 || gx >= body.gw || gy >= body.gh) return false;
        const v = body.cells[gy * body.gw + gx];
        return v && v !== PGM_VAL;
    };
    const comp = new Int16Array(body.gw * body.gh).fill(-1);
    const comps: CompEntry[] = [];
    for (let start = 0; start < body.cells.length; start++) {
        if (!isRock(start % body.gw, Math.floor(start / body.gw)) || comp[start] >= 0) continue;
        const id = comps.length;
        const cells: CellRec[] = [];
        const stack = [start];
        comp[start] = id;
        while (stack.length) {
            // guarded by the loop condition: the stack is never empty here
            const k = stack.pop()!;
            const x = k % body.gw, y = (k - x) / body.gw;
            cells.push({ gx: x, gy: y, v: body.cells[k] });
            for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const nx = x + ox, ny = y + oy;
                if (!isRock(nx, ny)) continue;
                const nk = ny * body.gw + nx;
                if (comp[nk] < 0) { comp[nk] = id; stack.push(nk); }
            }
        }
        comps.push({ cells });
    }
    return { comps, comp };
}

// player-death-style scatter: the whole body becomes flying white-hot dust.
// Embedded PGM pieces pop free as motes (platinum is never destroyed).
/** Player-death-style scatter: the whole body becomes flying white-hot dust; embedded platinum pops free as motes. */
function dustBody(scene: CollisteroidsScene, body: RigidBody): void {
    let emitted = 0;
    body.forEachCell((gx: number, gy: number, _v: number): void => {
        if (emitted < 40 && Math.random() < 0.5) {
            let w = body.l2w(gx, gy);
            spawnGravel(scene, w.x, w.y,
                body.vx + (Math.random() - 0.5) * 120,
                body.vy + (Math.random() - 0.5) * 120, 4);
            emitted++;
        }
    });
    for (let piece of body.pgms) {
        let c0 = piece.cells[0];
        let w = body.l2w(c0.x, c0.y);
        let mote = makePgmMote(scene, w.x, w.y,
            body.vx + (Math.random() - 0.5) * 40, body.vy + (Math.random() - 0.5) * 40, piece.cells);
        scene.bodies.push(mote);
    }
    body.destroy();
    if (scene.snd) scene.snd.crunch(200);
    if (scene.fxSpark) scene.fxSpark(body.x, body.y, 0xffffff, 8);
}

// dust cells whose local thickness — the smallest of four opposite-ray-pair
// extents (N/S, E/W, NE/SW, NW/SE) through the cell — is at or below
// TUNE.THIN_RUN. Orientation-independent: catches diagonal shards and curved
// slivers that axis-aligned runs miss. Severs thin necks, eats spikes and
// wafers. Platinum cells are immune. Returns removal count.
// (RAY_AXES was declared here but never used; noUnusedLocals forces its removal)
/** Erodes cells thinner than THIN_RUN along any of the four axis-pairs (perf-instrumented). */
export function erodeThin(scene: CollisteroidsScene, body: RigidBody): number {
    if (!PERF_ON) return _erodeThin(scene, body);
    return perfTime('erodeThin', () => _erodeThin(scene, body));
}
/** The erosion body: linear-sweep thickness per cell along four axis-pairs, then the removal pass. */
function _erodeThin(scene: CollisteroidsScene, body: RigidBody): number {
    const TH = TUNE.THIN_RUN;
    const gw = body.gw, gh = body.gh, N = gw * gh;
    // Thickness per cell along the four axis-pairs (N/S, E/W, NE/SW, NW/SE),
    // computed with linear sweeps instead of the old per-cell ray marches —
    // same values for every cell that can measure <= TH (the old 64-step cap
    // only ever engaged on runs far larger than the threshold), so the removal
    // set is identical, at O(cells) instead of O(cells * ray length).
    // Thickness along an axis = southRun + northRun - 1 (run length through
    // the cell, both directions inclusive).
    const tNS = new Int32Array(N), tEW = new Int32Array(N);
    const tD1 = new Int32Array(N), tD2 = new Int32Array(N);
    const filled = (gx: number, gy: number) => gx >= 0 && gy >= 0 && gx < gw && gy < gh && body.cells[gy * gw + gx] !== 0;

    for (let gx = 0; gx < gw; gx++) {                       // N/S: constant column
        let run = 0;
        for (let gy = 0; gy < gh; gy++) { run = filled(gx, gy) ? run + 1 : 0; tNS[gy * gw + gx] = run; }
        run = 0;
        for (let gy = gh - 1; gy >= 0; gy--) { run = filled(gx, gy) ? run + 1 : 0; tNS[gy * gw + gx] += run - 1; }
    }
    for (let gy = 0; gy < gh; gy++) {                       // E/W: constant row
        let run = 0;
        for (let gx = 0; gx < gw; gx++) { run = filled(gx, gy) ? run + 1 : 0; tEW[gy * gw + gx] = run; }
        run = 0;
        for (let gx = gw - 1; gx >= 0; gx--) { run = filled(gx, gy) ? run + 1 : 0; tEW[gy * gw + gx] += run - 1; }
    }
    for (let c = 0; c <= gw + gh - 2; c++) {                // NE/SW: constant gx+gy
        const kMin = Math.max(0, c - gh + 1), kMax = Math.min(gw - 1, c);
        let run = 0;
        for (let k = kMin; k <= kMax; k++) { const i = (c - k) * gw + k; run = body.cells[i] ? run + 1 : 0; tD1[i] = run; }
        run = 0;
        for (let k = kMax; k >= kMin; k--) { const i = (c - k) * gw + k; run = body.cells[i] ? run + 1 : 0; tD1[i] += run - 1; }
    }
    for (let d = -(gh - 1); d <= gw - 1; d++) {             // NW/SE: constant gx-gy
        const kMin = Math.max(0, d), kMax = Math.min(gw - 1, gh - 1 + d);
        let run = 0;
        for (let k = kMin; k <= kMax; k++) { const i = (k - d) * gw + k; run = body.cells[i] ? run + 1 : 0; tD2[i] = run; }
        run = 0;
        for (let k = kMax; k >= kMin; k--) { const i = (k - d) * gw + k; run = body.cells[i] ? run + 1 : 0; tD2[i] += run - 1; }
    }

    const thin: CellRec[] = [];
    body.forEachCell((gx: number, gy: number, v: number): void => {
        if (v === PGM_VAL) return;
        const i = gy * gw + gx;
        const thickness = Math.min(tNS[i], tEW[i], tD1[i], tD2[i]);
        if (thickness <= TH) thin.push({ gx, gy, v });
    });
    let removed = 0;
    for (let t of thin) {
        body.setCell(t.gx, t.gy, 0);
        removed++;
        if (Math.random() < 0.3) {
            let w = body.l2w(t.gx, t.gy);
            spawnGravel(scene, w.x, w.y, body.vx + (Math.random() - 0.5) * 60,
                body.vy + (Math.random() - 0.5) * 60, t.v);
        }
    }
    return removed;
}

// After cells have been destroyed (blast/erosion), split the body along the
// cuts: each 4-connected component >= MIN_BODY_CELLS becomes a real body
// (separated away from the blast), smaller ones are dusted, and embedded PGM
// pieces in dusted/cut regions pop free as motes.
/** After cell destruction, splits the body along the cuts into real children, dust and freed motes. */
function checkFragmentation(scene: CollisteroidsScene, body: RigidBody, wx: number, wy: number): FragResult {
    if (PERF_ON) return perfTime('fragmentation', () => _checkFragmentation(scene, body, wx, wy));
    return _checkFragmentation(scene, body, wx, wy);
}
/** The fragmentation body: components to children/dust, platinum homed by adjacency (one home embeds, else it pops free). */
function _checkFragmentation(scene: CollisteroidsScene, body: RigidBody, wx: number, wy: number): FragResult {
    const out: FragResult = { fragmented: false, children: [], motes: [], dust: [] };
    const { comps, comp } = components(body);
    if (comps.length <= 1) return out;

    out.fragmented = true;
    const childOf = new Map<number, ChildInfo>();   // compId -> { child, minx, miny }
    comps.forEach((entry, ci): void => {
        const cells = entry.cells;
        let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
        for (let c of cells) {
            if (c.gx < minx) minx = c.gx; if (c.gx > maxx) maxx = c.gx;
            if (c.gy < miny) miny = c.gy; if (c.gy > maxy) maxy = c.gy;
        }
        // smaller than the ship: scatter as dust (pgm pieces below pop as motes)
        const boundR = 0.5 * Math.hypot(maxx - minx, maxy - miny) + 1;
        if (boundR < TUNE.DUST_R) {
            for (let c of cells) {
                const w = body.l2w(c.gx, c.gy);
                if (Math.random() < 0.4) out.dust.push({ x: w.x, y: w.y,
                    vx: body.vx + (Math.random() - 0.5) * 90, vy: body.vy + (Math.random() - 0.5) * 90 });
            }
            return;
        }
        const child = buildComponentBody(scene, body, cells, body.vx, body.vy, body.av);
        // separation kick away from the blast center
        const ccx = cells.reduce((a, c) => a + c.gx, 0) / cells.length + 0.5;
        const ccy = cells.reduce((a, c) => a + c.gy, 0) / cells.length + 0.5;
        const wl = body.l2w(ccx, ccy);
        const dx = wl.x - wx, dy = wl.y - wy, d = Math.hypot(dx, dy) || 1;
        child.vx += dx / d * 14; child.vy += dy / d * 14;
        childOf.set(ci, { child, minx, miny });
        out.children.push(child);
    });

    // home each piece by ADJACENCY to rock components (platinum is not
    // structural): exactly one home → embeds in that child; zero (stranded
    // by the blast) or multiple (bridging the cut) → pops free
    for (let piece of body.pgms) {
        const homes = new Set<number>();
        for (const c of piece.cells) {
            for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const id = comp[(c.y + oy) * body.gw + (c.x + ox)];
                if (id >= 0) homes.add(id);
            }
        }
        if (homes.size === 1 && childOf.get([...homes][0])) {
            // present: the condition of this branch just found it for the same key
            const info = childOf.get([...homes][0])!;
            const remapped = piece.cells.map(c => ({ x: c.x - info.minx, y: c.y - info.miny }));
            // the child grid must actually carry the piece's platinum cells:
            // an entry without grid backing bakes with a hole and counts zero
            // grams under live-cell pgm accounting
            for (const c of remapped) info.child.setCell(c.x, c.y, PGM_VAL);
            info.child.recompute();
            info.child.pgms.push({
                id: piece.id,
                cells: remapped,
                exposed: piece.exposed
            });
        } else {
            // stranded by the blast, or bridging the cut, or home was dusted
            let c0 = piece.cells[0];
            let w = body.l2w(c0.x, c0.y);
            out.motes.push({ x: w.x, y: w.y, cells: piece.cells.map(c => ({ x: c.x, y: c.y })),
                vx: body.vx + (Math.random() - 0.5) * 30, vy: body.vy + (Math.random() - 0.5) * 30, av: body.av * 0.5 });
        }
    }
    return out;
}

/** Advances the gravel: flight, edge death, cosmetic bounces off bodies. */
export function updateGravel(scene: CollisteroidsScene, dt: number): void {
    if (!PERF_ON) return _updateGravel(scene, dt);
    return perfTime('updateGravel', () => _updateGravel(scene, dt));
}
/** The gravel body: integrate, cull at the field edge, bounce off bodies, compact in place. */
function _updateGravel(scene: CollisteroidsScene, dt: number): void {
    const W = scene.W;
    let w = 0;
    for (let g of scene.gravel) {
        g.x += g.vx * dt; g.y += g.vy * dt;
        // dust does not wrap: it dies at the edge of the visible field
        if (g.x < -2 || g.x > W + 2 || g.y < -2 || g.y > W + 2) continue;
        // bounce off bodies (harmless, cosmetic)
        for (let b of scene.bodies) {
            if (b.destroyed) continue;
            let dx = g.x - b.x, dy = g.y - b.y;
            if (dx * dx + dy * dy > b.boundR * b.boundR) continue;
            if (!b.cellAtWorld(g.x, g.y)) continue;
            let d = Math.hypot(dx, dy) || 1;
            let nx2 = dx / d, ny2 = dy / d;
            let bv = b.velAt(g.x, g.y);
            let rvx = g.vx - bv.x, rvy = g.vy - bv.y;
            let vn = rvx * nx2 + rvy * ny2;
            if (vn < 0) {
                let e = 0.55;
                g.vx = bv.x + rvx - (1 + e) * vn * nx2;
                g.vy = bv.y + rvy - (1 + e) * vn * ny2;
                g.x += nx2 * 2; g.y += ny2 * 2;
                if (b.isShip && Math.abs(vn) > 70 && scene.snd) scene.snd.tick();
            }
        }
        scene.gravel[w++] = g;   // compact in place: no per-frame allocation
    }
    scene.gravel.length = w;
}

// Dust: multiple grey shades with per-grain phosphor shimmer — brightness
// snaps between discrete levels (quantized steps, never smooth fades), the
// way a vector monitor persists. Drawn ADD so grains glow on the field.
// Grains are bucketed by (shade, shimmer level) — one fillStyle per bucket
// instead of per grain; ADD blending makes submission order irrelevant, so
// the pixels are identical to per-grain submission.
const GRAVEL_GREY: Record<number, number> = { 1: 0x59636e, 2: 0x8a949e, 3: 0xbcc4cc, 4: 0xeef1f4 };
const GRAVEL_ALPHAS = [1, 0.62, 0.3];
const GRAVEL_BUCKETS: Gravel[][] = Array.from({ length: 12 }, () => []);
/** Draws the dust: grey shades bucketed by (shade, shimmer level) with quantized phosphor steps, ADD-blended. */
export function drawGravel(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics, t: number): void {
    gfx.clear();
    for (let i = 0; i < GRAVEL_BUCKETS.length; i++) GRAVEL_BUCKETS[i].length = 0;
    for (let g of scene.gravel) {
        const c = Math.min(4, g.val) || 1;
        const s = Math.sin(t * (g.fs || 3) + (g.ph || 0));
        const lvl = s > 0.45 ? 0 : (s > -0.3 ? 1 : 2);
        GRAVEL_BUCKETS[(c - 1) * 3 + lvl].push(g);
    }
    for (let i = 0; i < GRAVEL_BUCKETS.length; i++) {
        const arr = GRAVEL_BUCKETS[i];
        if (!arr.length) continue;
        gfx.fillStyle(GRAVEL_GREY[(i / 3 | 0) + 1], GRAVEL_ALPHAS[i % 3]);
        for (const g of arr) gfx.fillRect(g.x - 1, g.y - 1, 2, 2);
    }
}

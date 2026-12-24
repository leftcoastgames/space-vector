/**
 * solver — the shot solver: the Point Defense-style forward simulation.
 * Produces: computePrediction (the marched candidate round over the stepped-forward field, tunneling simulated faithfully) and ShotSolver/drawPrediction (the cached aim preview).
 * Consumes: BULLET/TUNE constants, selectRupture (the live sim's own rupture test), the body cells/poses, PERF_ON.
 */
// Point Defense-style forward simulation: the candidate round is marched
// through TIME against the whole field stepped forward, and — critically —
// the tunnel is simulated faithfully: each crossed cell is destroyed and its
// neighbors crushed on a virtual copy of the target, the host is shoved
// along the shot line exactly like the real applyImpulse calls, so embed
// depth, host motion, and post-destruction mass all match the live pipeline.
// Rupture prediction calls the exact selectRupture() the live sim uses, at
// the embed pose for the embed impulse and at the fuse-later pose (rotation
// and drift included) for the blast impulse.

import { BULLET } from './bullets.js';
import { TUNE, selectRupture } from './physics.js';
import { PGM_VAL, WORLD, WORLD_Y } from './bodies.js';
import { PING, FAULT_REVEAL } from './ping.js';
import { PERF_ON, perfTime } from './perf.js';
import type { RigidBody, Vec, Fault } from './bodies.js';
import type { CollisteroidsScene } from './collisteroids.js';

const DOT_SPACING = 14;
const DOT_COLOR = 0xff8800;
const MARCH_CAP = WORLD;  // one x-wrap: only what's ahead of the nose. Nothing
                          // within a screen of travel → null → solver hidden.
const CACHE_SEC = 0.1;    // PD-style prediction cache window

// ---- forward-simulated pose helpers (single shared torus) ----

/** A body pose on the torus: grid-origin position plus heading. */
interface Pose {
    px: number;
    py: number;
    pang: number;
}

/** The virtual target the tunnel mutates (a pose-armed subset of RigidBody). */
interface VBody {
    cells: Uint8Array;
    gw: number;
    gh: number;
    comLocal: Vec;
    materialDensity: number;
    vx: number;
    vy: number;
    av: number;
    mass: number;
    inertia: number;
}

/** The round's current host while it is inside a body. */
interface March {
    b: RigidBody;
    vb: VBody;
    pose: Pose;
}

/** A fault the shot would tear, drawn at the body's current pose. */
interface SplitSeg {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

interface OverpenEvent {
    body: RigidBody;
    kind: 'overpen';
    x: number;
    y: number;
    pose: Pose;
    cells: number;
}

interface EmbedEvent {
    body: RigidBody;
    kind: 'embed';
    x: number;
    y: number;
    pose: Pose;
    cells: number;
    splits: SplitSeg[];
}

type PredEvent = OverpenEvent | EmbedEvent;

interface Prediction {
    dots: Vec[];
    events: PredEvent[];
    airburst: boolean;
    /** Set exactly when airburst is true. */
    burstPt: Vec | null;
}

/** A body's pose t seconds ahead, wrapped onto the torus. */
function futurePose(b: RigidBody, t: number): Pose {
    let px = b.x + b.vx * t, py = b.y + b.vy * t;
    px -= Math.floor(px / WORLD) * WORLD;
    py -= Math.floor(py / WORLD_Y) * WORLD_Y;
    return { px, py, pang: b.angle + b.av * t };
}

// scratch pose for the entry scan — the hot per-step loop runs this against
// every body every march step, so it writes into a shared object instead of
// allocating. Single-step lifetime; never stored.
const _pose: Pose = { px: 0, py: 0, pang: 0 };
/** futurePose into a shared scratch object (allocation-free hot loop). */
function futurePoseInto(b: RigidBody, t: number, out: Pose): Pose {
    let px = b.x + b.vx * t, py = b.y + b.vy * t;
    px -= Math.floor(px / WORLD) * WORLD;
    py -= Math.floor(py / WORLD_Y) * WORLD_Y;
    out.px = px; out.py = py; out.pang = b.angle + b.av * t;
    return out;
}

/** Per-axis minimum image of a delta on the torus. */
function minImage(dx: number, dy: number): [number, number] {
    dx -= Math.round(dx / WORLD) * WORLD;
    dy -= Math.round(dy / WORLD_Y) * WORLD_Y;
    return [dx, dy];
}

// cell content at a world point when the body sits at pose p
/** Cell content at a world point when the body sits at pose p. */
function cellAtPose(b: RigidBody, wx: number, wy: number, p: Pose): number {
    const [dx, dy] = minImage(wx - p.px, wy - p.py);
    const c = Math.cos(p.pang), s = Math.sin(p.pang);
    const lx = b.comLocal.x + dx * c + dy * s;
    const ly = b.comLocal.y - dx * s + dy * c;
    return b.cell(Math.round(lx), Math.round(ly));
}

// ---- virtual target: a clone the tunnel mutates, mirroring updateBullets ----

/** A virtual clone of a body the tunnel mutates (mirroring updateBullets). */
function makeVBody(b: RigidBody): VBody {
    return {
        cells: b.cells.slice(),          // destroyed/crushed here, not for real
        gw: b.gw, gh: b.gh,
        comLocal: { x: b.comLocal.x, y: b.comLocal.y },
        materialDensity: b.materialDensity,
        vx: b.vx, vy: b.vy, av: b.av,    // tunnel shoves accelerate these
        mass: b.mass,                    // destruction lowers it (fault threshold)
        inertia: b.inertia
    };
}

// cell content on the virtual grid when the body sits at pose p
/** Cell content on the virtual grid at pose p. */
function vCellAt(vb: VBody, wx: number, wy: number, p: Pose): number {
    const [dx, dy] = minImage(wx - p.px, wy - p.py);
    const c = Math.cos(p.pang), s = Math.sin(p.pang);
    const lx = vb.comLocal.x + dx * c + dy * s;
    const ly = vb.comLocal.y - dx * s + dy * c;
    return vb.cells[Math.round(ly) * vb.gw + Math.round(lx)] || 0;
}

// host velocity at a world point (virtual dynamics, pose p) — matches RigidBody.velAt
/** Host velocity at a world point (virtual dynamics, pose p) — matches RigidBody.velAt. */
function vVelAt(vb: VBody, wx: number, wy: number, p: Pose): Vec {
    const [dx, dy] = minImage(wx - p.px, wy - p.py);
    return { x: vb.vx - vb.av * dy, y: vb.vy + vb.av * dx };
}

// RigidBody.applyImpulse on the virtual body (same math, pose-armed)
/** RigidBody.applyImpulse on the virtual body (same math, pose-armed). */
function vImpulse(vb: VBody, ix: number, iy: number, wx: number, wy: number, p: Pose): void {
    vb.vx += ix / vb.mass;
    vb.vy += iy / vb.mass;
    const [rx, ry] = minImage(wx - p.px, wy - p.py);
    vb.av += (rx * iy - ry * ix) / vb.inertia;
}

// pose advanced by the virtual body's own post-embed motion over t seconds
/** Pose advanced by the virtual body's own post-embed motion over t seconds. */
function advancePose(p: Pose, vb: VBody, t: number): Pose {
    let px = p.px + vb.vx * t, py = p.py + vb.vy * t, pang = p.pang + vb.av * t;
    px -= Math.floor(px / WORLD) * WORLD;
    py -= Math.floor(py / WORLD_Y) * WORLD_Y;
    return { px, py, pang };
}

// body-local point → world at pose p
/** Body-local point -> world at pose p. */
function l2wPose(vb: VBody, lx: number, ly: number, p: Pose): Vec {
    const c = Math.cos(p.pang), s = Math.sin(p.pang);
    const dx = lx - vb.comLocal.x, dy = ly - vb.comLocal.y;
    return { x: p.px + dx * c - dy * s, y: p.py + dx * s + dy * c };
}

// seam-ghost helpers: draw points/segments on both sides of the torus seam
/** Seam-ghost offsets for drawing near the torus seam. */
function wrapOff(x: number, y: number): [number, number][] {
    const o: [number, number][] = [[0, 0]];
    if (x < 24) o.push([WORLD, 0]); else if (x > WORLD - 24) o.push([-WORLD, 0]);
    if (y < 24) o.push([0, WORLD_Y]); else if (y > WORLD_Y - 24) o.push([0, -WORLD_Y]);
    return o;
}
/** Draws a segment on both sides of the seam. */
function segWrapped(gfx: Phaser.GameObjects.Graphics, x1: number, y1: number, x2: number, y2: number): void {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    for (const [ox, oy] of wrapOff(mx, my)) gfx.lineBetween(x1 + ox, y1 + oy, x2 + ox, y2 + oy);
}

// Which fault would this shot tear, judged at the body's future pose? Uses
// the same selectRupture the live sim uses — the body's pose is temporarily
// swapped to the future pose so proximity geometry is exact, then restored.
// Embed impulse and fuse blast are one combined event; gameplay ruptures a
// single best fault, and so does the prediction.
// Which fault would this shot tear? Mirrors the real sequence exactly:
// 1) embed impulse (virtual post-tunnel speed × BULLET.mass) judged by
//    selectRupture at the embed pose with the virtual post-destruction mass —
//    what impactFaultStress does;
// 2) if that doesn't rupture, the fuse fires 0.42s later at the ridden point
//    — the host has rotated/drifted on its post-embed motion by then — with
//    the blast impulse exactly as applyExplosion applies it.
// Selection runs at the future poses (proximity geometry exact); the returned
// fault is drawn at the body's CURRENT pose, on the rock as the player sees it.
/** Which fault this shot would tear (embed impulse, else the fuse blast), judged at the future poses and drawn at the current one. */
function predictSplits(body: RigidBody, vb: VBody, dirx: number, diry: number, speed: number, ex: number, ey: number, poseNow: Pose): SplitSeg[] {
    const ox = body.x, oy = body.y, oa = body.angle, om = body.mass;
    let best: Fault | null = null;
    try {
        body.mass = vb.mass;
        body.x = poseNow.px; body.y = poseNow.py; body.angle = poseNow.pang;
        const [ddx, ddy] = minImage(ex - poseNow.px, ey - poseNow.py);
        const ax = poseNow.px + ddx, ay = poseNow.py + ddy;   // embed point, seam-continuous
        // 1) embed impulse
        best = selectRupture(body, dirx * speed * BULLET.mass, diry * speed * BULLET.mass, ax, ay);
        // 2) fuse blast at the ridden point, pose advanced by the fuse
        if (!best) {
            const poseLater = advancePose(poseNow, vb, BULLET.fuse);
            const cN = Math.cos(poseNow.pang), sN = Math.sin(poseNow.pang);
            const [edx, edy] = minImage(ex - poseNow.px, ey - poseNow.py);
            const elx = vb.comLocal.x + edx * cN + edy * sN;
            const ely = vb.comLocal.y - edx * sN + edy * cN;
            const ride = l2wPose(vb, elx, ely, poseLater);
            const bx = poseLater.px - ride.x, by = poseLater.py - ride.y;
            const bd = Math.hypot(bx, by) || 1;
            if (bd * TUNE.EXPLOSION.faultJ >= 200) {           // queueFaultStress' floor
                best = selectRupture(body, bx / bd * TUNE.EXPLOSION.faultJ,
                    by / bd * TUNE.EXPLOSION.faultJ, ride.x, ride.y);
            }
        }
    } finally {
        body.x = ox; body.y = oy; body.angle = oa; body.mass = om;
    }
    if (!best) return [];
    const [p1, p2] = body.faultEdgePoints(best);
    return [{ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y }];
}

// march the candidate round through time against the stepped-forward field.
// Returns null when the ray never touches a rock (solver stays hidden).
/** Marches the candidate round through time against the stepped-forward field (perf-instrumented). */
export function computePrediction(scene: CollisteroidsScene, fx: number, fy: number): Prediction | null {
    if (!PERF_ON) return _computePrediction(scene, fx, fy);
    return perfTime('solver', () => _computePrediction(scene, fx, fy));
}
/** The march body: entry scan, faithful tunneling on virtual copies, embed/overpen events, or null when the ray hits nothing. */
function _computePrediction(scene: CollisteroidsScene, fx: number, fy: number): Prediction | null {
    // the scene only runs the solver with a ship in play (see updateSolver)
    const ship = scene.ship!;
    // real muzzle velocity: the ship's velocity rides along (matches fireBullet)
    let speed = Math.max(120, BULLET.speed + ship.vx * fx + ship.vy * fy);
    let bvx = fx * speed, bvy = fy * speed;
    let x = ship.x + fx * 14, y = ship.y + fy * 14;
    let t = 0, dist = 0, nextDot = DOT_SPACING;
    const dots: Vec[] = [];
    const events: PredEvent[] = [];   // {body, kind:'embed'|'overpen', x, y, pose, splits, cells}
    let hitCells = 0, airburst = false, burstPt: Vec | null = null;
    let inside = false, cur: March | null = null, lastKey = -1;

    for (let step = 0; step < MARCH_CAP; step++) {
        x += fx; y += fy; dist++;
        if (x < 0) x += WORLD; else if (x >= WORLD) x -= WORLD;
        if (y < 0) y += WORLD_Y; else if (y >= WORLD_Y) y -= WORLD_Y;
        t += 1 / speed;

        if (!inside && t >= BULLET.airburst) { airburst = true; burstPt = { x, y }; break; }

        if (dist >= nextDot) { dots.push({ x, y }); nextDot += DOT_SPACING; }

        if (!inside) {
            // entry scan: every live rock at its pose in t seconds (scratch
            // pose + inlined min-image: no per-step allocations)
            for (const b of scene.bodies) {
                if (b.destroyed || b.isShip) continue;
                if (b.rockCount === 0 && b.hasPgm()) continue;   // motes pass through
                futurePoseInto(b, t, _pose);
                let ddx = _pose.px - x, ddy = _pose.py - y;
                ddx -= Math.round(ddx / WORLD) * WORLD;
                ddy -= Math.round(ddy / WORLD_Y) * WORLD_Y;
                const rr = b.boundR + 8;
                if (ddx * ddx + ddy * ddy > rr * rr) continue;
                if (cellAtPose(b, x, y, _pose)) {
                    // tiny body: obliterated outright, round loses pace, keeps going
                    if (!b.hasPgm() && b.rockCount > 0 && b.mass < BULLET.mass * 0.9) {
                        const slow = Math.max(0.55, 1 - b.mass / (BULLET.mass * 2));
                        speed *= slow; bvx = fx * speed; bvy = fy * speed;
                        events.push({ body: b, kind: 'overpen', x, y, pose: futurePose(b, t), cells: 0 });
                        break;   // scan done; still not inside — keep marching
                    }
                    inside = true;
                    cur = { b, vb: makeVBody(b), pose: futurePose(b, t) };
                    break;
                }
            }
        }
        // (guard extended for the type checker: inside and cur are only ever set
        //  together — `inside = true; cur = {...}` on entry, `inside = false;
        //  cur = null` at both exits — so inside implies a non-null cur and the
        //  extra test never fires)
        if (!inside || !cur) continue;

        cur.pose = futurePose(cur.b, t);
        const v = vCellAt(cur.vb, x, y, cur.pose);
        if (v) {
            const [ldx, ldy] = minImage(x - cur.pose.px, y - cur.pose.py);
            const c = Math.cos(cur.pose.pang), s = Math.sin(cur.pose.pang);
            const lx = cur.vb.comLocal.x + ldx * c + ldy * s;
            const ly = cur.vb.comLocal.y - ldx * s + ldy * c;
            const key = Math.round(ly) * cur.vb.gw + Math.round(lx);
            if (key !== lastKey) {
                lastKey = key;
                const cm = v === PGM_VAL ? 4 : v;
                // tunnel: destroy the struck cell and crush its neighbors on
                // the virtual grid, shove the host along the shot line, bleed
                // speed — each exactly as updateBullets does per substep.
                // Platinum is drill-proof: the virtual cell survives, speed
                // still bleeds (same as the real bullet path), so embeds
                // predict on/behind veins instead of through them
                if (v !== PGM_VAL) {
                    cur.vb.cells[key] = 0;
                    cur.vb.mass -= cm * cur.vb.materialDensity;
                    hitCells++;
                    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        const nk = (Math.round(ly) + oy) * cur.vb.gw + (Math.round(lx) + ox);
                        const nv = cur.vb.cells[nk];
                        if (nv && nv !== PGM_VAL && nv < 4) {
                            cur.vb.cells[nk] = nv + 1;
                            cur.vb.mass += cur.vb.materialDensity;
                        }
                    }
                }
                vImpulse(cur.vb, bvx * 30, bvy * 30, x, y, cur.pose);
                const drag = 1 - BULLET.dragPerMass * cm;
                speed *= drag; bvx *= drag; bvy *= drag;
                const hv = vVelAt(cur.vb, x, y, cur.pose);
                const rvx = bvx - hv.x, rvy = bvy - hv.y;
                if (Math.hypot(rvx, rvy) < BULLET.embedRel) {
                    // momentum dumps into the host before fault stress (as in-game)
                    vImpulse(cur.vb, bvx * BULLET.mass, bvy * BULLET.mass, x, y, cur.pose);
                    const splits = predictSplits(cur.b, cur.vb, fx, fy, speed, x, y, cur.pose);
                    events.push({ body: cur.b, kind: 'embed', x, y, pose: cur.pose, cells: hitCells, splits });
                    hitCells = 0; inside = false; cur = null; lastKey = -1;
                    break;   // the round parks here — final event
                }
            }
        } else {
            // hollowed cell inside the host: keep flying until truly clear
            const [ddx, ddy] = minImage(x - cur.pose.px, y - cur.pose.py);
            if (ddx * ddx + ddy * ddy > (cur.b.boundR + 2) * (cur.b.boundR + 2)) {
                // through the far side without stopping: overpenetration, keep going
                events.push({ body: cur.b, kind: 'overpen', x, y, pose: cur.pose, cells: hitCells });
                hitCells = 0; inside = false; cur = null; lastKey = -1;
            }
        }
    }

    if (!events.length) return null;
    return { dots, events, airburst, burstPt };
}

// PD-style prediction cache: rebuild at most every CACHE_SEC or when the aim
// or ship velocity materially changes; twinkles redraw from cached geometry.
/** PD-style prediction cache: rebuilt at most every CACHE_SEC or when the aim materially changes. */
export class ShotSolver {
    declare scene: CollisteroidsScene;
    declare cache: Prediction | null;
    declare cacheSig: string;
    declare cacheAt: number;

    constructor(scene: CollisteroidsScene) {
        this.scene = scene;
        this.cache = null;
        this.cacheSig = '';
        this.cacheAt = -1;
    }

    /** Refreshes (or reuses) the cached prediction and redraws it. */
    update(fx: number, fy: number, timeSec: number, gfx: Phaser.GameObjects.Graphics, label: Phaser.GameObjects.Text): void {
        const s = this.scene;
        // the solver only updates with a ship in play (see updateSolver)
        const sig = fx.toFixed(2) + fy.toFixed(2) + '|' +
            Math.round(s.ship!.vx / 25) + ',' + Math.round(s.ship!.vy / 25) + '|' + s.bodies.length;   // same ship invariant as the comment above
        if (!this.cache || sig !== this.cacheSig || timeSec - this.cacheAt > CACHE_SEC) {
            this.cache = computePrediction(s, fx, fy);
            this.cacheSig = sig;
            this.cacheAt = timeSec;
        }
        if (!this.cache) return;   // ray hits nothing: solver stays hidden
        drawPrediction(s, gfx, label, this.cache, timeSec);
    }
}

/** Draws the prediction: twinkling path dots, embed blast rings, predicted fault tears with separation arrows, airburst ring and the readout. */
function drawPrediction(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics, label: Phaser.GameObjects.Text, pred: Prediction, t: number): void {
    // orange twinkling dots along the predicted path (PD visual language)
    for (let i = 0; i < pred.dots.length; i++) {
        const d = pred.dots[i];
        const a = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(t * 3 + i * 0.9));
        gfx.fillStyle(DOT_COLOR, a);
        for (const [ox, oy] of wrapOff(d.x, d.y)) {
            gfx.fillRect(Math.round(d.x + ox) - 1, Math.round(d.y + oy) - 1, 2, 2);
        }
    }

    let splitCount = 0;
    for (const ev of pred.events) {
        if (ev.kind === 'embed') {
            // blast ring + white-hot core at the embed point
            gfx.lineStyle(1, DOT_COLOR, 0.85);
            for (const [ox, oy] of wrapOff(ev.x, ev.y)) {
                gfx.strokeCircle(ev.x + ox, ev.y + oy, TUNE.EXPLOSION.rc);
                gfx.fillStyle(0xffffff, 1);
                gfx.fillRect(Math.round(ev.x + ox) - 1, Math.round(ev.y + oy) - 1, 2, 2);
            }
            // faults the shot would tear — exact ping-reveal visibility rules,
            // plus paired separation arrows showing the halves tearing apart
            if (ev.splits.length && ev.body.revealT > 0) {
                splitCount += ev.splits.length;
                const flash = ev.body.flash > 0;
                const alpha = flash ? Math.min(1, ev.body.flash * 1.6)
                    : 0.9 * Math.min(1, ev.body.revealT / (FAULT_REVEAL - PING.flashTime));
                gfx.lineStyle(flash ? 2 : 1, 0x00ffff, alpha);
                for (const f of ev.splits) {
                    segWrapped(gfx, f.x1, f.y1, f.x2, f.y2);
                    const mx = (f.x1 + f.x2) / 2, my = (f.y1 + f.y2) / 2;
                    void mx; void my;   // never read in the original either; kept because the initializer reads properties
                    let nx = -(f.y2 - f.y1), ny = f.x2 - f.x1;
                    const nl = Math.hypot(nx, ny) || 1;
                    nx /= nl; ny /= nl;
                    for (const tt of [0.33, 0.67]) {
                        const bx = f.x1 + (f.x2 - f.x1) * tt, by = f.y1 + (f.y2 - f.y1) * tt;
                        for (const sgn of [1, -1]) {
                            for (const [ox, oy] of wrapOff(bx, by)) {
                                const s0x = bx + ox + sgn * nx * 2, s0y = by + oy + sgn * ny * 2;
                                const tipx = bx + ox + sgn * nx * 9, tipy = by + oy + sgn * ny * 9;
                                gfx.lineBetween(s0x, s0y, tipx, tipy);
                                const px2 = -sgn * ny * 2.5, py2 = sgn * nx * 2.5;
                                gfx.lineBetween(tipx + px2, tipy + py2, tipx, tipy);
                                gfx.lineBetween(tipx - px2, tipy - py2, tipx, tipy);
                            }
                        }
                    }
                }
            }
        } else {
            // overpenetration: small exit tick where the round emerged
            gfx.lineStyle(1, DOT_COLOR, 0.7);
            for (const [ox, oy] of wrapOff(ev.x, ev.y)) {
                gfx.lineBetween(ev.x + ox - 3, ev.y + oy, ev.x + ox + 3, ev.y + oy);
            }
        }
    }

    // predicted airburst (after overpen chains): hollow ring, round wasted
    if (pred.airburst) {
        // burstPt is assigned in the same statement that sets airburst
        gfx.lineStyle(1, DOT_COLOR, 0.5);
        for (const [ox, oy] of wrapOff(pred.burstPt!.x, pred.burstPt!.y)) {   // same airburst invariant as the comment above
            gfx.strokeCircle(pred.burstPt!.x + ox, pred.burstPt!.y + oy, 5);   // same airburst invariant
        }
    }

    // compact readout beside the crosshair
    const total = pred.events.reduce((n, e) => n + e.cells, 0);
    const lastEv = pred.events[pred.events.length - 1];
    let txt = 'PEN ' + total + ' · ' + (lastEv.kind === 'embed' ? 'EMBED' : 'AIRBURST');
    if (splitCount > 0) txt += ' · +' + splitCount + ' FAULT';
    label.setText(txt).setPosition(scene.crossX + 16, scene.crossY - 14).setVisible(true);
}

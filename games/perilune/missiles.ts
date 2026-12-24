/**
 * missiles — the guided missiles, the cannon shells and the explosions (world space).
 * Produces: Missile/Shell/Explosion bodies, the ProNav guidance step, the shot solver (simulateMissilePath) and the target resolver.
 * Consumes: the scene's road, rocks, flock and enemies, the shared physics constants, the tap/lock input target.
 */
import { ROCK_SCORE } from './rocks.js';
import type { PeriluneScene } from './perilune.js';
import type { Bird, Captor, Drone } from './enemies.js';
import type { Rock } from './rocks.js';
// Tap an enemy to lock on, or tap empty space: the spot rides with the view.
// Missiles curve to their target and detonate. Core blast vitrifies the road;
// the shockwave (2x radius) only scatters sand. Kills inside the shockwave ring
// are far more likely to shed burning debris.

export const MISSILE_SPEED = 800;        // max speed (thrust clamps here)
export const MISSILE_ACCEL = 1500;       // thrust along the nose, px/s²
export const MISSILE_GRAV = 260;         // gravity, px/s² — no drag
export const LAUNCH_SPEED = 800;         // launch already at max: no spool-up crawl
export const LOCK_RADIUS = 64;           // fuzzy cursor lock / mid-flight acquire
export const BLAST_R = 52;               // core blast; shockwave is twice this

/** One point of a missile flight (world space). */
interface Pt {
    x: number;
    y: number;
}

/** Target: a bird. Followed while it lives; afterwards the last known position is used. */
interface BirdTarget {
    type: 'bird';
    bird: Bird;
}

/** Target: the tractor-beam saucer. */
interface CaptorTarget {
    type: 'captor';
    captor: Captor;
}

/** Target: a loitering munition; the solver projects it along its crossing speed. */
interface DroneTarget {
    type: 'drone';
    drone: Drone;
}

/** Target: a rock. */
interface RockTarget {
    type: 'rock';
    rock: Rock;
}

/** Target: a tapped empty spot in screen coordinates, riding with the camera. */
interface SpotTarget {
    type: 'spot';
    sx: number;
    sy: number;
}

/** What a missile or the shot solver homes on, told apart by `type`. */
export type MissileTarget = BirdTarget | CaptorTarget | DroneTarget | RockTarget | SpotTarget;

/** Whoever resolveTarget() records the target's last seen position on. */
interface TargetHolder {
    lastKnown: Pt | null;
}

/** Missile state integrated by stepMissile(): the live Missile itself, or the shot solver's object. */
export interface MissileState {
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    traveled: number;
    /** Line-of-sight angle and range of the previous step; both null until the first step has ended. */
    prevLos: number | null;
    prevDist: number | null;
    /** Set by stepMissile() once its guidance has run; absent until then. */
    braking?: boolean;
}

/** Result of the shot solver: aim-dot samples along the predicted flight, and the detonation point. */
export interface MissilePath {
    pts: Pt[];
    end: Pt;
}

/** The target's live position (or its last known spot); advances the clock for the solver's preview. */
function resolveTarget(scene: PeriluneScene, t: MissileTarget, holder: TargetHolder, elapsed: number = 0): Pt | null {
    if (t.type === 'bird') {
        if (t.bird.dead || t.bird.gone) {
            if (!holder.lastKnown) return null;
            return holder.lastKnown;
        }
        let p = { x: scene.camX + t.bird.x, y: t.bird.y };
        holder.lastKnown = p;
        return p;
    }
    if (t.type === 'captor') {
        if (!t.captor || t.captor.dead) {
            return holder.lastKnown;   // never seen it: vanish quietly
        }
        let p = { x: scene.camX + t.captor.x, y: t.captor.y };
        holder.lastKnown = p;
        return p;
    }
    if (t.type === 'drone') {
        if (t.drone.dead || t.drone.state === 'offscreen') return holder.lastKnown;
        let p = { x: t.drone.wx + (t.drone.wvx || 0) * elapsed, y: t.drone.wy };
        holder.lastKnown = p;
        return p;
    }
    if (t.type === 'rock') {
        if (t.rock.dead) return holder.lastKnown;
        let p = { x: t.rock.wx, y: t.rock.cy };
        holder.lastKnown = p;
        return p;
    }
    // Spot: screen-space point that rides with the camera (which advances
    // at baseScroll, so the solver advances the spot with it)
    return { x: scene.camX + t.sx + (scene.baseScroll || 0) * elapsed, y: t.sy };
}

const TURN_RATE = 7.0;
const PRONAV_N = 4;                      // proportional-navigation gain
const ALIGN_RATE = 8.0;                  // fin authority: velocity rotates toward nose (rad/s)
const TURNAROUND_SPEED = 500;            // brake-to-turn cap while not on a collision course
const VC_MIN = 60;                       // below this closing rate, guidance re-seeks
const ALIGNED_ERR = 0.5;                 // nose error (rad) within which ProNav flies terminal
const MISSILE_LIFE = 4.5;
const EXPL_LIFE = 0.85;

/** Wraps an angle into [-PI, PI]. */
function wrapPi(a: number): number {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
}

/** Shortest distance from a point to a segment (swept collision so fast missiles can't skip thin targets). */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** One integration step — THE missile physics + ProNav guidance, shared by the live missile and the shot solver. */
export function stepMissile(s: MissileState, dt: number, tp: Pt): MissileState {
    // Guidance: proportional navigation
    const los = Math.atan2(tp.y - s.y, tp.x - s.x);
    const dist = Math.hypot(tp.x - s.x, tp.y - s.y);
    if (s.prevDist != null) {
        // prevLos is set whenever prevDist is: the two are only ever written together
        // (both null at launch, both numbers once any step has ended)
        const losRate = wrapPi(los - s.prevLos!) / dt;
        const Vc = -(dist - s.prevDist) / dt;               // closing velocity
        const sp0 = Math.max(1, Math.hypot(s.vx, s.vy));
        // ProNav nulls the LOS rate — but a receding target has losRate 0,
        // so it would fly straight away forever. Turnaround mode: while NOT
        // closing, drive the nose onto the LOS (pure pursuit) until the
        // range starts shrinking, then let ProNav fly the collision course.
        let turnCmd: number, braking: boolean;
        const err = wrapPi(los - s.angle);
        if (Vc > VC_MIN && Math.abs(err) < ALIGNED_ERR) {
            // Terminal: ProNav flies the collision triangle (no spirals)
            turnCmd = Phaser.Math.Clamp(PRONAV_N * Vc * losRate / sp0, -TURN_RATE, TURN_RATE);
            braking = false;
        } else {
            // Midcourse / turnaround: pursuit the LOS with brake-to-turn.
            // Covers receding targets AND low-closing orbits (where ProNav's
            // Vc-scaled command collapses to zero and orbits self-perpetuate).
            turnCmd = Phaser.Math.Clamp(err / dt, -TURN_RATE, TURN_RATE);
            braking = true;
        }
        s.angle += turnCmd * dt;
        // Bleed speed in max-G turns: pivots tighter when crisis-turning.
        // (No drag in normal flight — this is energy going into the turn.)
        if (Math.abs(turnCmd) > 0.85 * TURN_RATE) {
            const bleed = Math.max(0.4, 1 - 1.8 * dt);
            s.vx *= bleed; s.vy *= bleed;
        }
        s.braking = braking;
    }
    s.prevLos = los;
    s.prevDist = dist;

    // Airframe: thrust, fin alignment, gravity, clamp, integrate
    s.vx += Math.cos(s.angle) * MISSILE_ACCEL * dt;
    s.vy += Math.sin(s.angle) * MISSILE_ACCEL * dt;
    let vAng = Math.atan2(s.vy, s.vx);
    vAng += Phaser.Math.Clamp(wrapPi(s.angle - vAng), -ALIGN_RATE * dt, ALIGN_RATE * dt);
    let sp = Math.hypot(s.vx, s.vy);
    s.vx = Math.cos(vAng) * sp;
    s.vy = Math.sin(vAng) * sp;
    s.vy += MISSILE_GRAV * dt;
    sp = Math.hypot(s.vx, s.vy);
    const spCap = s.braking ? TURNAROUND_SPEED : MISSILE_SPEED;
    if (sp > spCap) { s.vx *= spCap / sp; s.vy *= spCap / sp; }
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.traveled += Math.hypot(s.vx, s.vy) * dt;
    return s;
}

/** The shot solver: integrates the identical physics to the predicted detonation and samples the aim-dot curve. */
export function simulateMissilePath(scene: PeriluneScene, ox: number, oy: number, target: MissileTarget): MissilePath {
    const s: MissileState = { x: ox, y: oy, vx: 0, vy: -LAUNCH_SPEED, angle: -Math.PI / 2, traveled: 0, prevLos: null, prevDist: null };
    const holder: TargetHolder = { lastKnown: null };
    const pts: Pt[] = [];
    let end: Pt | null = null;
    const dt = 1 / 120;                    // finer than a live 60 Hz frame, so the
    for (let steps = 0; steps < 480; steps++) {   // proximity fuses can't be skipped
        const tp = resolveTarget(scene, target, holder, steps * dt);
        if (!tp) break;
        const prevX = s.x, prevY = s.y;
        stepMissile(s, dt, tp);
        if (steps % 4 === 0) pts.push({ x: s.x, y: s.y });
        // Mirror update()'s detonation rules
        if (s.traveled > 90 && scene.road.valid(s.x) &&
            s.y >= scene.road.surfaceY(s.x) - 3) { end = { x: s.x, y: s.y }; break; }
        const d = Math.hypot(tp.x - s.x, tp.y - s.y);
        if (target.type === 'spot' && s.traveled > 90 && d < 8) { end = { x: s.x, y: s.y }; break; }
        if (target.type === 'bird' && !target.bird.dead && d < 16) { end = { x: s.x, y: s.y }; break; }
        if (target.type === 'captor' && target.captor && !target.captor.dead && d < 16) { end = { x: s.x, y: s.y }; break; }
        if (target.type === 'drone' && !target.drone.dead && d < 16) { end = { x: s.x, y: s.y }; break; }
        if (target.type === 'rock' && !target.rock.dead && d < (target.rock.hitR || target.rock.r + 6)) { end = { x: s.x, y: s.y }; break; }
        // Incidental contacts: the live missile detonates on the first thing
        // it touches, target or not — the preview must end the same way or it
        // draws orbits past reality
        for (let rock of scene.rocks || []) {
            if (!rock.dead && rock.hitTest(s.x, s.y, 4)) { end = { x: s.x, y: s.y }; break; }
        }
        if (!end && scene.flock) {
            for (let b of scene.flock.birds) {
                if (b.dead) continue;
                if (segDist(scene.camX + b.x, b.y, prevX, prevY, s.x, s.y) < 9) { end = { x: s.x, y: s.y }; break; }
            }
        }
        if (end) break;
        if (s.y < -140 || s.x < scene.camX - 120 || s.x > scene.camX + scene.W + 400) { end = { x: s.x, y: s.y }; break; }
    }
    if (!end) end = { x: s.x, y: s.y };
    return { pts, end };
}

/** A guided missile: pops up, ProNav-curves to its target and detonates. */
export class Missile {
    declare scene: PeriluneScene;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare angle: number;
    declare vdir: number;
    declare target: MissileTarget;
    declare dead: boolean;
    declare life: number;
    declare trail: Pt[];
    /** Last position the target was seen at; null until resolveTarget() writes it. */
    declare lastKnown: Pt | null;
    declare traveled: number;
    declare prevLos: number | null;                // ProNav LOS-rate memory
    declare prevDist: number | null;
    // Added by stepMissile() on the first step that has a previous range; absent until then.
    declare braking?: boolean;
    declare acquireT: number;                      // spot-target seekers rescan on this timer

    constructor(scene: PeriluneScene, sx: number, sy: number, target: MissileTarget) {
        this.scene = scene;
        this.x = sx;
        this.y = sy;
        this.vx = 0;
        this.vy = -LAUNCH_SPEED;            // pops up, thrust + gravity take over
        this.angle = -Math.PI / 2;          // nose starts vertical
        this.vdir = -Math.PI / 2;           // velocity direction (render follows this)
        this.target = target;               // {type:'bird'|'captor'|'rock'|'spot', ...}
        this.dead = false;
        this.life = MISSILE_LIFE;
        this.trail = [{ x: sx, y: sy }];
        this.lastKnown = null;
        this.traveled = 0;
        this.prevLos = null;                // ProNav LOS-rate memory
        this.prevDist = null;
        this.acquireT = 0;                  // spot-target seekers rescan on this timer
    }

    /** The target's live position (null when never seen). */
    targetPos(): Pt | null { return resolveTarget(this.scene, this.target, this); }

    /** Spot-target seekers rescan for the nearest enemy inside lock radius and steal the lock. */
    tryAcquire(): void {
        let scene = this.scene;
        let best: Bird | Captor | null = null, bd: number = LOCK_RADIUS, bt: 'bird' | 'captor' | null = null;
        if (scene.flock) {
            for (let b of scene.flock.birds) {
                if (b.dead || b.y > scene.shotFloorY(b.x)) continue;
                let d = Math.hypot(scene.camX + b.x - this.x, b.y - this.y);
                if (d < bd) { bd = d; best = b; bt = 'bird'; }
            }
        }
        if (scene.captor && !scene.captor.dead && scene.captor.y <= scene.shotFloorY(scene.captor.x)) {
            let d = Math.hypot(scene.camX + scene.captor.x - this.x, scene.captor.y - this.y);
            if (d < bd) { bd = d; best = scene.captor; bt = 'captor'; }
        }
        // best and bt are always assigned together, so bt === 'bird' means best is a Bird (else a Captor)
        if (best) this.target = bt === 'bird' ? { type: 'bird', bird: best as Bird } : { type: 'captor', captor: best as Captor };
    }

    /** One frame of flight: guidance, trail, contacts (rocks, terrain, targets, incidental birds), fizzle. */
    update(dt: number): void {
        let scene = this.scene;
        this.life -= dt;
        if (this.life <= 0) { this.detonate(false); return; }

        if (this.target.type === 'spot') {
            this.acquireT -= dt;
            if (this.acquireT <= 0) { this.acquireT = 0.1; this.tryAcquire(); }
        }

        let tp = this.targetPos();
        if (!tp) { this.dead = true; return; }   // target gone before seen: quiet fizzle
        const prevX = this.x, prevY = this.y;
        stepMissile(this, dt, tp);
        this.vdir = Math.atan2(this.vy, this.vx);

        this.trail.push({ x: this.x, y: this.y });
        if (this.trail.length > 14) this.trail.shift();
        if (Math.random() < 0.5) scene.sparkAt(this.x, this.y, 0xff8800);

        // Direct rock hit: shatter it and detonate on the spot
        for (let rock of scene.rocks || []) {
            if (!rock.dead && rock.hitTest(this.x, this.y, 4)) {
                rock.shatter();
                scene.addScore(ROCK_SCORE);
                this.detonate(false);
                return;
            }
        }

        // Terrain contact (armed only: no detonating on the hill right
        // in front of the launcher -- the warhead needs a running start)
        if (this.traveled > 90 && scene.road.valid(this.x) &&
            this.y >= scene.road.surfaceY(this.x) - 3) {
            this.detonate(false);
            return;
        }

        // Direct contact: target first, then any bird clipped in passing
        let d = Math.hypot(tp.x - this.x, tp.y - this.y);
        // Spot air-burst: proximity fuse at the aimed point (armed only)
        if (this.target.type === 'spot' && this.traveled > 90 && d < 8) {
            this.detonate(false);
            return;
        }
        if (this.target.type === 'bird' && !this.target.bird.dead && d < 16) {
            scene.killBird(this.target.bird, { direct: true });
            this.detonate(true);
            return;
        }
        if (this.target.type === 'captor' && this.target.captor && !this.target.captor.dead && d < 16) {
            this.target.captor.hit();
            this.detonate(false);
            return;
        }
        if (this.target.type === 'drone' && !this.target.drone.dead && d < 16) {
            scene.killDrone(this.target.drone, { direct: true });
            this.detonate(true);
            return;
        }
        if (scene.flock) {
            for (let b of scene.flock.birds) {
                if (b.dead) continue;
                let bx = scene.camX + b.x;
                // Swept check: the missile's per-frame step is longer than the
                // old 9px box at max speed — test the traversed segment instead
                if (segDist(bx, b.y, prevX, prevY, this.x, this.y) < 9) {
                    scene.killBird(b, { direct: true });
                    this.detonate(true);
                    return;
                }
            }
        }

        // Off-screen fizzle
        if (this.y < -140 || this.x < scene.camX - 120 || this.x > scene.camX + scene.W + 400) {
            this.detonate(false);
        }
    }

    /** Detonates the warhead: spawns the blast (direct hits credit the kill). */
    detonate(direct: boolean): void {
        if (this.dead) return;
        this.dead = true;
        this.scene.spawnExplosion(this.x, this.y, { blastR: BLAST_R, direct: direct, noLanderDamage: true });
    }

    /** Draws the fading curve trail and the missile body. */
    render(g: Phaser.GameObjects.Graphics): void {
        // Fading curve trail
        for (let i = 1; i < this.trail.length; i++) {
            let a = (i / this.trail.length) * 0.85;
            g.lineStyle(2, 0xff8800, a);
            g.lineBetween(this.trail[i - 1].x - this.scene.camX, this.trail[i - 1].y,
                          this.trail[i].x - this.scene.camX, this.trail[i].y);
        }
        let sx = this.x - this.scene.camX;
        g.fillStyle(0xffffff, 1);
        g.fillRect(sx - 2, this.y - 2, 4, 4);
        g.fillStyle(0xff8800, 0.5);
        g.fillCircle(sx, this.y, 4);
    }
}

/** The autocannon shell: flat, straight, honest — rocks, birds, the captor, terrain. */
export class Shell {
    declare scene: PeriluneScene;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare dead: boolean;
    declare trail: Pt[];

    constructor(scene: PeriluneScene, x: number, y: number, angle: number, speed: number) {
        this.scene = scene;
        this.x = x;
        this.y = y;
        this.vx = Math.cos(angle) * speed;
        this.vy = Math.sin(angle) * speed;
        this.dead = false;
        this.trail = [{ x, y }];
    }

    /** One frame of flight: terrain contact, rock embedding, direct kills, horizon fizzle. */
    update(dt: number): void {
        const scene = this.scene;
        const nx = this.x + this.vx * dt, ny = this.y + this.vy * dt;
        // past the simulated horizon: the shell just ceases to exist
        if (nx > scene.road.genX - 20) { this.dead = true; return; }
        this.x = nx;
        this.y = ny;
        this.trail.push({ x: this.x, y: this.y });
        if (this.trail.length > 10) this.trail.shift();

        // terrain contact: small sand scatter, no fuse
        if (this.y >= scene.road.surfaceY(this.x)) {
            scene.road.carve(this.x, this.y, 6, false);
            scene.dustAt(this.x, scene.road.surfaceY(this.x), 5);
            this.dead = true;
            return;
        }
        // rocks: embed, fuse briefly, then blow the rock apart
        for (let rock of scene.rocks || []) {
            if (!rock.dead && rock.hitTest(this.x, this.y, 4)) {
                scene.embedShellBlast(rock, this.x, this.y);
                this.dead = true;
                return;
            }
        }
        // birds (direct kill)
        if (scene.flock) {
            for (let b of scene.flock.birds) {
                if (b.dead) continue;
                if (Math.abs(scene.camX + b.x - this.x) < 9 && Math.abs(b.y - this.y) < 9) {
                    scene.killBird(b, { direct: true });
                    this.dead = true;
                    return;
                }
            }
        }
        // drones (direct kill)
        for (let dr of scene.drones || []) {
            if (dr.dead || dr.state === 'offscreen') continue;
            if (Math.abs(dr.wx - this.x) < 18 && Math.abs(dr.wy - this.y) < 12) {
                scene.killDrone(dr, { direct: true });
                this.dead = true;
                return;
            }
        }
        // captor
        let c = scene.captor;
        if (c && !c.dead && Math.hypot(scene.camX + c.x - this.x, c.y - this.y) < 16) {
            c.hit();
            this.dead = true;
            return;
        }
        // out of the picture entirely (the ground sits low in the 4:3 view —
        // the cull must follow the view height, not the old 540-era screen)
        if (this.y < -80 || this.y > scene.H + 20 || this.x < scene.camX - 80) this.dead = true;
    }

    /** Draws the shell tracer and the bright head. */
    render(g: Phaser.GameObjects.Graphics): void {
        const tx = this.x - this.scene.camX;
        const t0 = this.trail[0];
        g.lineStyle(2, 0xffaa33, 0.9);
        g.lineBetween(t0.x - this.scene.camX, t0.y, tx, this.y);
        g.fillStyle(0xffd580, 1);
        g.fillRect(tx - 1.5, this.y - 1.5, 3, 3);
    }
}

/** Anything an explosion can claim (tracked in hitSet so nothing is hit twice). */
type BlastVictim = Bird | Captor | Drone | Rock;

/** An expanding blast: core blast radius + a shockwave ring that scatters kills. */
export class Explosion {
    declare scene: PeriluneScene;
    declare x: number;
    declare y: number;
    declare blastR: number;
    declare direct: boolean;
    declare t: number;
    declare life: number;
    declare kills: number;
    declare hitSet: Set<BlastVictim>;
    declare dead: boolean;

    constructor(scene: PeriluneScene, wx: number, wy: number, blastR: number, direct: boolean) {
        this.scene = scene;
        this.x = wx;
        this.y = wy;
        this.blastR = blastR;
        this.direct = direct;
        this.t = 0;
        this.life = EXPL_LIFE;
        this.kills = 0;
        this.hitSet = new Set();
        this.dead = false;
    }

    /** The lethal radius at age t: the sine core, the early shockwave, +4 grace. */
    lethalRadius(): number {
        let tt = Math.min(1, this.t / this.life);
        let core = Math.sin(Math.PI * tt) * this.blastR;
        let sw = Math.min(1, this.t / 0.22) * this.blastR * 2;
        let r = Math.max(core, this.t < 0.3 ? sw : 0);
        return r + 4;
    }

    /** Ages the blast and claims every victim entering the lethal radius (each once). */
    update(dt: number): void {
        this.t += dt;
        let scene = this.scene;
        let r = this.lethalRadius();

        if (scene.flock) {
            for (let b of scene.flock.birds) {
                if (b.dead || this.hitSet.has(b)) continue;
                let d = Math.hypot(scene.camX + b.x - this.x, b.y - this.y);
                if (d <= r) {
                    this.hitSet.add(b);
                    this.kills++;
                    scene.killBird(b, { direct: false, blastDist: d, explosion: this });
                }
            }
        }
        let captor = scene.captor;
        if (captor && !captor.dead && !this.hitSet.has(captor)) {
            let d = Math.hypot(scene.camX + captor.x - this.x, captor.y - this.y);
            if (d <= r) {
                this.hitSet.add(captor);
                let edgeHit = d > this.blastR * 0.7;   // a clip, not a clean hit
                captor.hit();
                if (edgeHit && captor.captive) captor.damageCaptive();
            }
        }
        // Blast kills loitering munitions too (combo fuel)
        for (let dr of scene.drones || []) {
            if (dr.dead || dr.state === 'offscreen' || this.hitSet.has(dr)) continue;
            let d = Math.hypot(dr.wx - this.x, dr.wy - this.y);
            if (d <= r) {
                this.hitSet.add(dr);
                this.kills++;
                scene.killDrone(dr, { explosion: this, blastDist: d });
            }
        }

        // Shatter rocks caught in the lethal radius
        for (let rock of scene.rocks || []) {
            if (rock.dead || this.hitSet.has(rock)) continue;
            if (Math.hypot(rock.wx - this.x, rock.cy - this.y) <= rock.hitR * 0.7 + r) {
                this.hitSet.add(rock);
                rock.shatter();
                scene.addScore(ROCK_SCORE);
                scene.floatText('+10', rock.wx - scene.camX, rock.cy - 34, '#9fdcff', 12);
            }
        }

        if (this.t >= this.life) {
            this.dead = true;
            this.finalizeCombo();
        }
    }

    /** Pays the blast chain bonus (double/triple/chain) for this explosion's kills. */
    finalizeCombo(): void {
        let scene = this.scene;
        let n = this.kills + (this.direct ? 1 : 0);
        if (n >= 2) {
            let extra = 25 * n * (n - 1);
            if (this.direct) extra *= 2;
            scene.addScore(extra);
            let label = n === 2 ? 'DOUBLE x2' : n === 3 ? 'TRIPLE x3' : 'CHAIN x' + n;
            scene.floatText(label, this.x - scene.camX, this.y - 20, '#ffff66');
            scene.soundManager.playChain();
        }
    }

    /** Draws the blast circle and the expanding shockwave ring. */
    render(g: Phaser.GameObjects.Graphics, time: number): void {
        let sx = this.x - this.scene.camX;
        let tt = Math.min(1, this.t / this.life);
        let r = Math.sin(Math.PI * tt) * this.blastR;
        let flicker = Math.floor(time / 40) % 2 === 0;
        if (r >= 1) {
            g.fillStyle(flicker ? 0xff8800 : 0xffffff, 0.85);
            g.fillCircle(sx, this.y, r);
        }
        // Shockwave ring
        if (this.t < 0.28) {
            let a = 1 - this.t / 0.28;
            let rr = Math.min(1, this.t / 0.22) * this.blastR * 2;
            g.lineStyle(2, 0xffffff, a);
            g.strokeCircle(sx, this.y, rr);
        }
    }
}

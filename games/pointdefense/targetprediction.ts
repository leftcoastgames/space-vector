/**
 * targetprediction — the shot-safety simulation behind the aiming cursor.
 * Produces: TargetPrediction — impact-event simulation, path-safety checks, battery selection and the dotted aim line.
 * Consumes: the scene's explosions/sand/enemies state, the BLAST configs, the sv-core twinkle.
 */
import { twinkle } from './sv-core.js';
import type { Battery, PointDefenseScene } from './pointdefense.js';
const W = 800;

/** Kind of explosion; also its key into BLAST. */
type BlastType = 'player' | 'ground' | 'enemy';

/** Size, timing and colour of one kind of explosion. */
interface BlastConfig {
    maxR: number;
    ri: number;
    life: number;
    color: number;
    hasShockwave: boolean;
}

/** Phase, speed and alpha range of one blinking preview dot. */
interface Twinkle {
    phase: number;
    speed: number;
    min: number;
    max: number;
}

/** A position in scene pixels. */
interface Vec {
    x: number;
    y: number;
}

/** Something in flight whose straight-line path is simulated: a player missile or an enemy. */
interface FlightBody {
    ox: number;
    oy: number;
    tx: number;
    ty: number;
    total: number;
    traveled: number;
    speed: number;
}

/** One thing in flight and the kind of blast it makes on impact. */
interface InFlight {
    m: FlightBody;
    cfg: BlastConfig;
}

/** Where a flying thing is expected to detonate, how long from now, and with what blast. */
interface PredictEvent {
    x: number;
    y: number;
    tDet: number;
    cfg: BlastConfig;
}

/** Result of simulating a missile path: the first blocked point, or safe all the way. */
interface PathResult {
    safe: boolean;
    x: number;
    y: number;
    t: number;
}

/** The battery a shot would be fired from, and the simulation that chose it. */
interface BatteryChoice {
    battery: Battery;
    result: PathResult;
}

export const MISSILE_SPEED = 420;
export const BLAST: Record<BlastType, BlastConfig> = {
    player: { maxR: 27, ri: 12, life: 1.1, color: 0x55ddff, hasShockwave: true },
    ground: { maxR: 42, ri: 8, life: 1.0, color: 0xff8800, hasShockwave: false }, // ri halved from 17
    enemy:  { maxR: 32, ri: 6, life: 0.9, color: 0xff4422, hasShockwave: false }  // ri halved from 13
};

export const SW_MULT = 2;
export const SW_TIME = 0.2;
export const SW_LIFE_DIV = 2;
export const SW_ALPHA = 1.0;
export const SW_FADE_AT = 0.99;

const SIM_STEP = 0.03;
const BLAST_MARGIN = 3;
const TERMINAL_PX = 8;
const DOT_SPACING = 14;
const PREVIEW_COLOR = 0xff8800;
const CACHE_MS = 100;

/** The blast's radius at age t (sine envelope over its life). */
function blastRadiusAt(obj: BlastConfig, t: number): number {
    return Math.sin(Math.PI * Math.min(1, Math.max(0, t / obj.life))) * obj.maxR;
}

/** The shockwave's radius at age t (linear over SW_TIME). */
function swRadiusAt(obj: BlastConfig, t: number): number {
    return Math.min(1, Math.max(0, t / SW_TIME)) * obj.maxR * SW_MULT;
}

/** The radius that kills flight paths: blast (plus shockwave when present) + margin. */
function lethalRadiusAt(obj: BlastConfig, t: number): number {
    let r = blastRadiusAt(obj, t) + BLAST_MARGIN;
    if (obj.hasShockwave && t < obj.life / SW_LIFE_DIV) {
        r = Math.max(r, swRadiusAt(obj, t) + BLAST_MARGIN);
    }
    return r;
}

/** Random twinkle params for one preview dot. */
function mkTwinkle(): Twinkle {
    return { phase: Math.random() * Math.PI * 2, speed: 1.5 + Math.random() * 3.5, min: 0.3, max: 1.0 };
}

/** Simulates detonations in flight and draws the safe-path preview for the crosshair. */
export class TargetPrediction {
    declare scene: PointDefenseScene;
    declare g: Phaser.GameObjects.Graphics;
    declare dotTwinkles: Twinkle[];
    declare events: PredictEvent[];
    declare eventsAt: number;
    declare lastTime: number;

    constructor(scene: PointDefenseScene) {
        this.scene = scene;
        this.g = scene.add.graphics().setDepth(5);
        this.dotTwinkles = [];
        this.events = [];
        this.eventsAt = -1e9;
        this.lastTime = 0;
    }

    /** Where a flight body is at tSim seconds along its straight path. */
    futurePos(m: FlightBody, tSim: number): Vec {
        let d = Math.min(m.total, m.traveled + m.speed * tSim);
        let f = d / m.total;
        return { x: m.ox + (m.tx - m.ox) * f, y: m.oy + (m.ty - m.oy) * f };
    }

    /** Simulates every live missile/enemy to its detonation (or mid-flight kill) and returns the predicted events. */
    buildEvents(): PredictEvent[] {
        let events: PredictEvent[] = [];
        let live = this.scene.explosions;
        let inFlight: InFlight[] = [];
        for (let m of this.scene.playerMissiles) if (!m.dead) inFlight.push({ m: m, cfg: BLAST.player });
        for (let e of this.scene.enemies) if (!e.dead && !e.noPredict) inFlight.push({ m: e, cfg: BLAST.ground });

        for (let f of inFlight) {
            let m = f.m;
            let tDet = (m.total - m.traveled) / m.speed;
            let ev: PredictEvent = { x: m.tx, y: m.ty, tDet: tDet, cfg: f.cfg };
            let steps = Math.ceil(tDet / SIM_STEP);

            for (let i = 1; i <= steps; i++) {
                let tSim = Math.min(tDet, i * SIM_STEP);
                let p = this.futurePos(m, tSim);
                let hit: PredictEvent | null = null;

                if (this.scene.sand.isSolid(p.x, p.y)) {
                    hit = { x: p.x, y: p.y, tDet: tSim, cfg: f.cfg };
                } else {
                    for (let ex of live) {
                        let age = ex.t + tSim;
                        if (age > ex.life) continue;
                        if (Math.hypot(p.x - ex.x, p.y - ex.y) <= lethalRadiusAt(ex, age)) {
                            let cfg = (f.cfg === BLAST.ground) ? BLAST.enemy : f.cfg;
                            hit = { x: p.x, y: p.y, tDet: tSim, cfg: cfg };
                            break;
                        }
                    }
                }
                if (hit) { ev = hit; break; }
            }
            events.push(ev);
        }
        return events;
    }

    /** The cached predicted events, rebuilt at most every CACHE_MS. */
    getEvents(timeMs: number): PredictEvent[] {
        if (timeMs - this.eventsAt > CACHE_MS) {
            this.events = this.buildEvents();
            this.eventsAt = timeMs;
        }
        return this.events;
    }

    /** Simulates one missile path; returns where it would die, or safe. */
    pathSafe(mx: number, my: number, tx: number, ty: number, events: PredictEvent[]): PathResult {
        let dx = tx - mx, dy = ty - my;
        let dist = Math.hypot(dx, dy) || 1;
        let tFly = dist / MISSILE_SPEED;
        let vx = dx / dist * MISSILE_SPEED, vy = dy / dist * MISSILE_SPEED;
        let live = this.scene.explosions;
        let steps = Math.ceil(tFly / SIM_STEP);

        for (let i = 0; i <= steps; i++) {
            let tSim = Math.min(tFly, i * SIM_STEP);
            let px = mx + vx * tSim, py = my + vy * tSim;

            if (Math.hypot(tx - px, ty - py) < TERMINAL_PX) break;

            if (this.scene.sand.isSolid(px, py)) {
                return { safe: false, x: px, y: py, t: tSim };
            }

            for (let ex of live) {
                let age = ex.t + tSim;
                if (age > ex.life) continue;
                if (Math.hypot(px - ex.x, py - ex.y) <= lethalRadiusAt(ex, age)) {
                    return { safe: false, x: px, y: py, t: tSim };
                }
            }
            for (let ev of events) {
                let age = tSim - ev.tDet;
                if (age < 0 || age > ev.cfg.life) continue;
                if (Math.hypot(px - ev.x, py - ev.y) <= lethalRadiusAt(ev.cfg, age)) {
                    return { safe: false, x: px, y: py, t: tSim };
                }
            }
        }
        return { safe: true, x: 0, y: 0, t: -1 };
    }

    /** Nearest-first battery choice whose intercept path stays safe; falls back to the best unsafe path. */
    selectBattery(tx: number, ty: number, force: boolean): BatteryChoice | null {
        let ranked: Battery[] = [];
        for (let b of this.scene.batteries) {
            if (b.alive && b.missiles > 0) ranked.push(b);
        }
        if (ranked.length === 0) return null;
        ranked.sort((a, b) => Math.abs(a.x - tx) - Math.abs(b.x - tx));

        let events = force ? this.buildEvents() : this.getEvents(this.lastTime);

        let fallback: BatteryChoice | null = null;
        for (let b of ranked) {
            let res = this.pathSafe(b.x, b.muzzleY, tx, ty, events);
            if (res.safe) return { battery: b, result: res };
            if (!fallback) fallback = { battery: b, result: res };
        }
        return fallback;
    }

    /** Draws the twinkling dotted aim line from the chosen battery to the crosshair. */
    update(time: number, _dt: number): void {
        this.lastTime = time;
        this.g.clear();
        if (this.scene.gameState !== 'PLAYING' || !this.scene.hasMouse) return;

        let tx = Phaser.Math.Clamp(this.scene.crossX, 10, W - 10);
        let ty = Phaser.Math.Clamp(this.scene.crossY, 20, this.scene.shotFloorY);

        let sel = this.selectBattery(tx, ty, false);
        if (!sel) return;

        let b = sel.battery;
        let mx = b.x, my = b.muzzleY;
        let dx = tx - mx, dy = ty - my;
        let dist = Math.hypot(dx, dy);
        if (dist < DOT_SPACING) return;

        let n = Math.floor(dist / DOT_SPACING);
        while (this.dotTwinkles.length < n) this.dotTwinkles.push(mkTwinkle());

        let t = time / 1000;
        for (let i = 1; i <= n; i++) {
            let f = (i * DOT_SPACING) / dist;
            let tp = this.dotTwinkles[i - 1];
            let a = twinkle(t, tp.phase, tp.speed, tp.min, tp.max);
            this.g.fillStyle(PREVIEW_COLOR, a);
            this.g.fillRect(Math.round(mx + dx * f) - 1, Math.round(my + dy * f) - 1, 2, 2);
        }
    }
}

export type { BlastType, BlastConfig };

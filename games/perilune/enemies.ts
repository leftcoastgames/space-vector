/**
 * enemies — the PeriLune enemy cast.
 * Produces: Bird (the formation diver), Captor (the tractor-beam saucer), Debris (wreck chunks) and Bomb/Drone (the loitering munition and its shell).
 * Consumes: the Flock formation, the road surface, the lander's live position and speed, the scene's kill/damage hooks.
 */
// Bird: entry swoop (45 deg descending bezier) -> boids station keeping
// (emergent breathing) -> climb -> dive with laser sight telegraph -> pull out.
// Captor: tractor-beam ship that steals the lead lander; kill it to rescue.
// Debris: wreck chunks that fall and detonate, chewing road and wheels.

import { drawBuggy } from './lander.js';
import type { PeriluneScene } from './perilune.js';
import type { Flock } from './boids.js';

/** One point of a bird's flight path (screen space). */
interface Pt {
    x: number;
    y: number;
}

/** The lander stolen by the captor and hanging under it. */
interface Captive {
    hp: number;
}

/** Bird flight phases: entry swoop, formation keeping, dive telegraph, the dive itself, pull-out. */
type BirdState = 'entry' | 'station' | 'climb' | 'hold' | 'dive' | 'pullout';

/** Captor attack phases: arrive, shadow, beam pass, rise back, leave or depart with the captive. */
type CaptorState = 'enter' | 'stalk' | 'swoop' | 'beamhold' | 'rise' | 'leave' | 'depart';

/** Loitering munition phases: crossing the screen, or waiting off it for the next pass. */
type DroneState = 'fly' | 'offscreen';

const CLIMB_TIME = 0.55;
const HOLD_TIME = 0.55;
const DIVE_SPEED = 350;
const ENTRY_SPEED = 300;

/** A dive-bombing delta wing that flies in a flock and aims at the rover. */
export class Bird {
    declare scene: PeriluneScene;
    declare flock: Flock;
    declare slotIndex: number;
    declare side: number;
    declare state: BirdState;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare dead: boolean;
    declare gone: boolean;
    declare struck: boolean;
    declare timer: number;
    declare face: number;
    /** Cubic bezier control points of the entry swoop (p3 is the live slot). */
    declare p0: Pt;
    declare p1: Pt;
    declare p2: Pt;
    declare pathLen: number;
    declare t01: number;
    // Fixed by commitDive() when the telegraph begins, before 'hold'/'dive' (the only readers) are reachable.
    declare diveWX: number;
    declare diveWY: number;

    constructor(scene: PeriluneScene, flock: Flock, slotIndex: number, side: number) {
        this.scene = scene;
        this.flock = flock;
        this.slotIndex = slotIndex;
        this.side = side;                       // -1 from behind, +1 from ahead
        this.state = 'entry';
        this.x = side < 0 ? -30 : scene.W + 30;
        this.y = scene.H * 0.06 + Math.random() * scene.H * 0.18;   // high sky: the 4:3 band bombers own
        this.vx = 0;
        this.vy = 0;
        this.dead = false;
        this.gone = false;
        this.struck = false;
        this.timer = 0;
        this.face = -side;                      // bombers face their direction of travel

        // Cubic bezier: 45 deg descending sweep, then swoop up into the slot
        let slot = flock.slotFor(slotIndex, scene.t);
        this.p0 = { x: this.x, y: this.y };
        this.p1 = { x: this.x + side * 130, y: this.y + 130 };
        this.p2 = { x: slot.x - side * 30, y: slot.y + 110 };
        // Path length estimate for constant-ish speed
        this.pathLen = 0;
        let prev = this.p0;
        for (let i = 1; i <= 8; i++) {
            let p = this.bezierPoint(i / 8, slot);
            this.pathLen += Math.hypot(p.x - prev.x, p.y - prev.y);
            prev = p;
        }
        this.t01 = 0;
    }

    /** Point at parameter u (0..1) of the cubic bezier p0, p1, p2 -> slot. */
    bezierPoint(u: number, slot: Pt): Pt {
        let p0 = this.p0, p1 = this.p1, p2 = this.p2, p3 = { x: slot.x, y: slot.y };
        let iu = 1 - u;
        let a = iu * iu * iu, b = 3 * iu * iu * u, c = 3 * iu * u * u, d = u * u * u;
        return {
            x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
            y: a * p0.y + b * p1.y + c * p2.y + d * p3.y
        };
    }

    /** Freezes the dive target ahead of the rover for the whole attack run. */
    commitDive(): void {
        // Fix a ground target AHEAD of the rover (world frame), frozen forever.
        // Lead covers the WHOLE attack run — climb + hold + dive travel — so a
        // rover that keeps its speed gets hit; only changing speed spoils the
        // aim. At full speed the X sits far off-screen ahead: the risk of
        // going fast is that you can't see what's coming.
        const scene = this.scene;
        const l = scene.lander;
        if (l && !l.dead) {
            const gy = scene.road.valid(l.wx) ? scene.road.surfaceY(l.wx) : 460;
            const dist = Math.max(60, gy - Math.min(this.y, 100));
            const tRun = CLIMB_TIME + HOLD_TIME + dist / DIVE_SPEED;
            this.diveWX = l.wx + l.wvx * tRun + 40;
        } else {
            this.diveWX = scene.camX + scene.W * 0.5;
        }
        this.diveWY = scene.road.valid(this.diveWX)
            ? scene.road.surfaceY(this.diveWX) : 460;
    }

    /** The telegraph begins: climb + red flash, then the divebomb. */
    beginDive(): void {
        // Telegraph begins: climb + red flash, then a divebomb at the rover
        this.state = 'climb';
        this.timer = 0;
        this.struck = false;
        this.scene.soundManager.playWarn();
    }

    /** The bird's state machine: entry bezier, station keeping, climb/hold telegraph, dive, pull-out, contact kills. */
    update(dt: number, t: number): void {
        let scene = this.scene;
        switch (this.state) {
            case 'entry': {
                this.t01 += ENTRY_SPEED * dt / this.pathLen;
                let slot = this.flock.slotFor(this.slotIndex, t);
                let p = this.bezierPoint(Math.min(1, this.t01), slot);
                let nx = p.x, ny = p.y;
                if (this.t01 >= 1) {
                    this.x = slot.x; this.y = slot.y;
                    this.vx = 0; this.vy = -40;
                    this.state = 'station';
                } else {
                    this.vx = (nx - this.x) / Math.max(dt, 0.001);
                    this.vy = (ny - this.y) / Math.max(dt, 0.001);
                    this.x = nx; this.y = ny;
                }
                break;
            }
            case 'station': {
                let slot = this.flock.slotFor(this.slotIndex, t);
                let ax = (slot.x - this.x) * 6.0 - this.vx * 1.0;
                let ay = (slot.y - this.y) * 6.0 - this.vy * 1.0;
                for (let o of this.flock.birds) {
                    if (o === this || o.dead) continue;
                    let dx = this.x - o.x, dy = this.y - o.y;
                    let d2 = dx * dx + dy * dy;
                    if (d2 < 26 * 26 && d2 > 0.01) {
                        let d = Math.sqrt(d2);
                        ax += (dx / d) * 90;
                        ay += (dy / d) * 90;
                    }
                }
                let a = Math.hypot(ax, ay);
                if (a > 560) { ax *= 560 / a; ay *= 560 / a; }
                this.vx += ax * dt;
                this.vy += ay * dt;
                this.x += this.vx * dt;
                this.y += this.vy * dt;
                break;
            }
            case 'climb': {
                this.timer += dt;
                this.vy -= 340 * dt;
                this.vx *= Math.pow(0.2, dt);
                this.x += this.vx * dt;
                this.y += this.vy * dt;
                if (this.timer >= CLIMB_TIME) {
                    this.state = 'hold';
                    this.timer = 0;
                    this.commitDive();   // fix the ground target now: X shows all through the telegraph
                }
                break;
            }
            case 'hold': {
                // Telegraph phase: hover above the rover, flashing red
                this.timer += dt;
                let lander = scene.lander;
                let sx = lander ? lander.screenX() : this.x;
                this.vx += (sx - this.x) * 2.0 * dt;
                this.vy *= Math.pow(0.1, dt);
                this.x += this.vx * dt;
                this.y += this.vy * dt;
                if (this.timer >= HOLD_TIME) { this.state = 'dive'; }
                break;
            }
            case 'dive': {
                // Divebomb: committed to a fixed ground point ahead of where the
                // rover was when the telegraph began — dodge by changing speed
                const tx = this.diveWX - scene.camX;
                const ty = this.diveWY;
                let dx = tx - this.x, dy = ty - this.y;
                let d = Math.hypot(dx, dy) || 1;
                let desVx = dx / d * DIVE_SPEED;
                let desVy = dy / d * DIVE_SPEED;
                let k = Math.min(1, 4 * dt);
                this.vx += (desVx - this.vx) * k;
                this.vy += (desVy - this.vy) * k;
                this.x += this.vx * dt;
                this.y += this.vy * dt;
                const roadY = scene.road.surfaceY(scene.camX + this.x);
                if (d < 26 || this.y >= roadY - 8) {
                    scene.killBird(this, { explosive: true, direct: false });
                    return;
                }
                if (this.y > scene.H + 30) this.gone = true;
                break;
            }
            case 'pullout': {
                this.timer += dt;
                this.vy -= 520 * dt;
                this.x += this.vx * dt;
                this.y += this.vy * dt;
                if (this.timer > 0.55) { this.state = 'station'; this.vx = 0; this.vy = 0; }
                break;
            }
        }

        // Body contact with the lander: the rover is a battering ram — contact
        // ALWAYS kills the enemy, in every state (jumping into a formation
        // slaughters it). Armed attack runs (red flashing: climb/hold/dive)
        // detonate on contact, damaging the rover; all other states die clean.
        let lander = scene.lander;
        if (lander && !lander.dead) {
            let wx = scene.camX + this.x;
            if (Math.abs(wx - lander.wx) < 40 && Math.abs(this.y - lander.wy) < 40) {
                const armed = this.state === 'climb' || this.state === 'hold' || this.state === 'dive';
                scene.killBird(this, { direct: true, explosive: armed });
            }
        }
    }

    /** Draws the dive-target X, the delta wing, its red danger flash and the engine flare. */
    render(g: Phaser.GameObjects.Graphics, t: number): void {
        const scene = this.scene;
        // Committed dive target: pulsing red X on the ground, telegraph + dive
        if ((this.state === 'hold' || this.state === 'dive') && this.diveWX !== undefined) {
            const mx = this.diveWX - scene.camX, my = this.diveWY;
            const pa = 0.5 + 0.35 * Math.sin(t * 8);
            g.lineStyle(1.5, 0xff4444, pa);
            g.lineBetween(mx - 5, my - 5, mx + 5, my + 5);
            g.lineBetween(mx - 5, my + 5, mx + 5, my - 5);
            if (this.state === 'dive') {
                g.lineStyle(1, 0xff4444, 0.3);
                g.lineBetween(this.x, this.y, mx, my);
            }
        }
        // Curved-edge delta wing with a flickering engine flare
        const SHAPE = [
            { x: 14, y: 0 },
            { x: 5, y: -3.4 }, { x: -1, y: -6 }, { x: -6, y: -8.5 }, { x: -10, y: -9.5 },
            { x: -6.5, y: -3.5 }, { x: -6.5, y: 3.5 },
            { x: -10, y: 9.5 },
            { x: -6, y: 8.5 }, { x: -1, y: 6 }, { x: 5, y: 3.4 },
        ];
        const danger = this.state === 'climb' || this.state === 'hold' || this.state === 'dive';
        const flash = danger && Math.floor(t * 10) % 2 === 0;
        const speed = Math.hypot(this.vx, this.vy);
        let rot = this.state === 'dive' && speed > 40
            ? Math.atan2(this.vy, Math.abs(this.vx) + 60)
            : Math.sin(t * 1.7) * 0.06;
        const flip = this.face;
        const X = this.x, Y = this.y;
        const xf = (p: Pt): Pt => ({ x: X + (p.x * flip) * Math.cos(rot) - p.y * Math.sin(rot),
                           y: Y + (p.x * flip) * Math.sin(rot) + p.y * Math.cos(rot) });
        // Engine flare: ADD-blend flame out of the back notch
        const fl = 7 + 4 * Math.sin(t * 30 + this.slotIndex * 1.7) + (danger ? 3 : 0);
        const flare = [{ x: -6.5 * flip, y: -2.6 }, { x: -6.5 * flip, y: 2.6 }, { x: (-6.5 - fl) * flip, y: 0 }]
            .map(p => ({ x: X + p.x * Math.cos(rot) - p.y * Math.sin(rot),
                         y: Y + p.x * Math.sin(rot) + p.y * Math.cos(rot) }));
        g.fillStyle(danger ? 0xff5522 : 0xff8800, 0.85);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(flare as Phaser.Math.Vector2[], true);
        // Outline pass (enemy red, slightly larger) + ink body
        const OUT = SHAPE.map(p => ({ x: -1.5 + (p.x + 1.5) * 1.16, y: p.y * 1.16 })).map(xf);
        g.fillStyle(0xff4444, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(OUT as Phaser.Math.Vector2[], true);
        g.fillStyle(flash ? 0xff2222 : 0x000000, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(SHAPE.map(xf) as Phaser.Math.Vector2[], true);
        // Cockpit glint
        g.fillStyle(0xffdddd, 0.9);
        const cp = xf({ x: 7, y: -1 });
        g.fillRect(cp.x - 1, cp.y - 1, 2, 2);
    }
}

/** The tractor-beam saucer: swoops over the rover and carries the lead lander off. */
export class Captor {
    declare scene: PeriluneScene;
    declare x: number;
    declare y: number;
    declare state: CaptorState;
    declare timer: number;
    declare hp: number;
    declare flash: number;
    declare dead: boolean;
    /** The stolen lander hanging beneath (its remaining hit points); null when carrying none. */
    declare captive: Captive | null;
    declare passes: number;
    declare beamOn: boolean;
    declare damagedThisPass: boolean;

    constructor(scene: PeriluneScene) {
        this.scene = scene;
        this.x = Math.random() < 0.5 ? -50 : scene.W + 50;
        this.y = -40;
        this.state = 'enter';
        this.timer = 0;
        this.hp = 3;
        this.flash = 0;
        this.dead = false;
        this.captive = null;        // { hp, ox, oy } hanging beneath
        this.passes = 0;
        this.beamOn = false;
        this.damagedThisPass = false;
    }

    /** One autocannon/missile hit; three destroy the saucer and free the captive. */
    hit(): void {
        if (this.dead) return;
        this.hp--;
        this.flash = 0.15;
        this.scene.soundManager.playClank();
        if (this.hp <= 0) {
            this.dead = true;
            this.scene.spawnExplosion(this.scene.camX + this.x, this.y, { blastR: 30, fromCaptor: true });
            this.scene.addScore(400);
            if (this.captive) {
                this.scene.beginRescue(this.x, this.y);
                this.captive = null;
            }
        }
    }

    /** A stray hit that lands on the hanging lander instead of the saucer. */
    damageCaptive(): void {
        if (!this.captive || this.captive.hp <= 0) return;
        this.captive.hp--;
        this.scene.soundManager.playClank();
        if (this.captive.hp <= 0) {
            this.captive = null;
            this.scene.floatText('CAPTIVE LOST', this.x, this.y + 30, '#ff4444');
        }
    }

    /** The captor's state machine: enter, stalk, swoop, beam pass, rise, leave/depart — plus the beam's capture. */
    update(dt: number, t: number): void {
        let scene = this.scene;
        this.timer += dt;
        if (this.flash > 0) this.flash -= dt;
        let lander = scene.lander;
        let targetX = lander ? lander.screenX() : scene.W / 2;

        switch (this.state) {
            case 'enter': {
                let dx = scene.W / 2 - this.x, dy = 120 - this.y;
                let d = Math.hypot(dx, dy) || 1;
                this.x += dx / d * 220 * dt;
                this.y += dy / d * 220 * dt;
                if (d < 14) { this.state = 'stalk'; this.timer = 0; }
                break;
            }
            case 'stalk': {
                this.x += (targetX - this.x) * Math.min(1, 1.4 * dt);
                this.y = scene.H * 0.14 + Math.sin(t * 2.2) * 8;   // hold high above the lowered ground
                if (this.timer > 1.0) { this.state = 'swoop'; this.timer = 0; this.beamOn = true; this.damagedThisPass = false; }
                break;
            }
            case 'swoop': {
                let dx = targetX - this.x;
                this.x += Phaser.Math.Clamp(dx, -290 * dt, 290 * dt);
                this.y += 260 * dt;
                if (this.y >= 300) { this.state = 'beamhold'; this.timer = 0; }
                break;
            }
            case 'beamhold': {
                this.beamOn = true;
                if (this.timer > 0.7) { this.state = 'rise'; this.timer = 0; this.beamOn = false; }
                break;
            }
            case 'rise': {
                this.y -= 240 * dt;
                if (this.y <= 120) {
                    this.y = scene.H * 0.14;
                    this.passes++;
                    if (this.passes >= 2 || this.captive) { this.state = this.captive ? 'depart' : 'leave'; this.timer = 0; }
                    else { this.state = 'stalk'; this.timer = 0; }
                }
                break;
            }
            case 'leave': {
                this.y -= 200 * dt;
                if (this.y < -60) this.dead = true;
                break;
            }
            case 'depart': {   // carrying the captive away: slow, shootable
                this.y -= 46 * dt;
                this.x += Math.sin(t * 1.1) * 22 * dt;
                if (this.y < -70) { this.dead = true; this.captive = null; }
                break;
            }
        }

        // Tractor beam: capture (or punish a doubled convoy)
        if (this.beamOn && lander && !lander.dead && scene.gameState === 'PLAYING') {
            let grounded = lander.wy > scene.road.surfaceY(lander.wx) - 150;
            if (Math.abs(lander.screenX() - this.x) < 100 && this.y + 650 > lander.wy && grounded) {
                if (scene.escort) {
                    if (!this.damagedThisPass) {
                        this.damagedThisPass = true;
                        scene.damageLander('tractor beam');
                    }
                } else {
                    scene.beginCapture(this);
                }
            }
        }
    }

    /** Draws the beam cone, the saucer, its prongs and the stolen lander. */
    render(g: Phaser.GameObjects.Graphics, t: number): void {
        let color = this.flash > 0 ? 0xffffff : 0x00ffff;

        // Tractor beam cone
        if (this.beamOn) {
            let a = 0.14 + 0.08 * Math.sin(t * 18);
            g.fillStyle(0x00ffff, a);
            // fillTriangle() takes exactly one triangle; the original also passed a fourth
            // corner (this.x - 42, this.y + 250) that Phaser ignored — dropped, same shape.
            g.fillTriangle(this.x - 12, this.y + 10, this.x + 12, this.y + 10,
                           this.x + 42, this.y + 250);
            g.lineStyle(1, 0x00ffff, 0.5);
            for (let i = 0; i < 5; i++) {
                let k = ((t * 160 + i * 52) % 260);
                let w = 12 + (30 * k / 250);
                g.lineBetween(this.x - w, this.y + 10 + k, this.x + w, this.y + 10 + k);
            }
        }
        // Saucer
        g.fillStyle(color, 1);
        g.fillEllipse(this.x, this.y, 44, 14);
        g.fillTriangle(this.x - 10, this.y - 2, this.x + 10, this.y - 2, this.x, this.y - 16);
        g.fillStyle(0x111111, 1);
        g.fillEllipse(this.x, this.y + 2, 30, 6);
        g.fillStyle(0xffffff, 1);
        g.fillRect(this.x - 2, this.y - 13, 4, 4);
        // Prongs
        g.lineStyle(2, color, 1);
        g.lineBetween(this.x - 20, this.y + 2, this.x - 28, this.y + 12);
        g.lineBetween(this.x + 20, this.y + 2, this.x + 28, this.y + 12);

        // The stolen lander hanging below
        if (this.captive) {
            let cx = this.x + Math.sin(t * 3) * 14;
            drawBuggy(g, cx, this.y + 64, Math.sin(t * 2) * 0.2, 0.35, [true, true, true, true], true);
        }
    }
}

/** A chunk of a wrecked enemy that falls and detonates on the road or the rover. */
export class Debris {
    declare scene: PeriluneScene;
    declare wx: number;
    declare wy: number;
    declare wvx: number;
    declare wvy: number;
    declare spin: number;
    declare rot: number;
    declare age: number;
    declare dead: boolean;

    constructor(scene: PeriluneScene, wx: number, wy: number) {
        this.scene = scene;
        this.wx = wx;
        this.wy = wy;
        this.wvx = -60 + Math.random() * 170;
        this.wvy = -120 + Math.random() * 100;
        this.spin = (Math.random() - 0.5) * 14;
        this.rot = Math.random() * Math.PI;
        this.age = 0;
        this.dead = false;
    }

    /** Tumbles with gravity; detonates on the rover or the road, ages out. */
    update(dt: number): void {
        let scene = this.scene;
        this.age += dt;
        this.wvy += 260 * dt;
        this.wx += this.wvx * dt;
        this.wy += this.wvy * dt;
        this.rot += this.spin * dt;

        let lander = scene.lander;
        if (lander && !lander.dead) {
            if (Math.hypot(lander.wx - this.wx, lander.wy - this.wy) < 22) {
                this.detonate();
                return;
            }
        }
        if (scene.road.valid(this.wx) && this.wy >= scene.road.surfaceY(this.wx) - 3) {
            this.detonate();
            return;
        }
        if (this.age > 7 || this.wx < scene.camX - 60 || this.wy > scene.H + 60) this.dead = true;
    }

    /** Pops into a small fromDebris blast. */
    detonate(): void {
        this.dead = true;
        this.scene.spawnExplosion(this.wx, this.wy, { blastR: 17, fromDebris: true });
    }

    /** Draws the spinning cyan shard, sparking as it falls. */
    render(g: Phaser.GameObjects.Graphics, _t: number): void {
        let sx = this.wx - this.scene.camX;
        g.save();
        g.translateCanvas(sx, this.wy);
        g.rotateCanvas(this.rot);
        g.fillStyle(0x00ffff, 1);
        g.fillRect(-3, -3, 6, 6);
        g.fillStyle(0xffffff, 0.8);
        g.fillRect(-1, -4, 2, 8);
        g.restore();
        if (Math.random() < 0.3) this.scene.sparkAt(this.wx, this.wy, 0x00ffff);
    }
}

// ---- Loitering munition: cruises overhead, locks a ground target, shows
// the full attack plan as a red shot solver (drone -> drop point -> impact),
// releases one parabolic bomb, egresses off-screen, then re-enters from the
// edge it exited — attacking from the opposite direction.
/** Points for a drone kill. */
export const DRONE_SCORE = 150;
const DRONE_SPEED = 230;                 // on-screen crossing speed
const BOMB_GRAV = 300;
const DRONE_BLAST = 22;

/** The drone's bomb: a parabolic shell that detonates where it meets the road. */
export class Bomb {
    declare scene: PeriluneScene;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare dead: boolean;

    constructor(scene: PeriluneScene, wx: number, wy: number, vx: number) {
        this.scene = scene;
        this.x = wx;
        this.y = wy;
        this.vx = vx;
        this.vy = 0;
        this.dead = false;
    }
    /** Falls ballistically, detonating where it meets the road. */
    update(dt: number): void {
        this.vy += BOMB_GRAV * dt;
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        if (Math.random() < 0.35) this.scene.sparkAt(this.x - this.scene.camX, this.y, 0xff5533);
        if (this.scene.road.valid(this.x) && this.y >= this.scene.road.surfaceY(this.x) - 2) {
            this.scene.spawnExplosion(this.x, this.y, { blastR: DRONE_BLAST });
            this.dead = true;
            return;
        }
        if (this.x < this.scene.camX - 220 || this.x > this.scene.camX + this.scene.W + 320) this.dead = true;
    }
    /** Draws the bomb body with its strobing outline and nose beacon. */
    render(g: Phaser.GameObjects.Graphics): void {
        const sx = this.x - this.scene.camX;
        const c = Math.cos(Math.atan2(this.vy, this.vx));
        const s = Math.sin(Math.atan2(this.vy, this.vx));
        const pts = [{ x: -9, y: -3.75 }, { x: 3, y: -3.75 }, { x: 9, y: 0 }, { x: 3, y: 3.75 }, { x: -9, y: 3.75 }]
            .map(p => ({ x: sx + p.x * c - p.y * s, y: this.y + p.x * s + p.y * c }));
        // body: solid dark, always drawn (a bomb you can lose mid-blink is worse)
        g.fillStyle(0x14141c, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(pts as Phaser.Math.Vector2[], true);
        // strobing outline + nose beacon (~9 Hz hard blink — read it early, dodge it)
        const on = Math.floor(this.scene.t * 9) % 2 === 0;
        g.lineStyle(on ? 1.5 : 0.5, 0xff4444, on ? 0.95 : 0.35);
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            g.lineBetween(a.x, a.y, b.x, b.y);
        }
        g.fillStyle(0xff4444, on ? 1 : 0.4);
        g.fillRect(sx + c * 9 - 2, this.y + s * 9 - 2, 4, 4);
        if (Math.random() < 0.5) {
            g.fillStyle(0xff5533, 0.5);
            g.fillRect(sx - c * 12 - 1.5, this.y - s * 12 - 1.5, 3, 3);
        }
    }
}

/** The loitering munition: crosses the screen, drops one solved bomb, then returns from the far side. */
export class Drone {
    declare scene: PeriluneScene;
    declare dir: number;
    declare wx: number;
    declare wy: number;
    declare dead: boolean;
    declare state: DroneState;
    declare offscreenT: number;
    declare bombDropped: boolean;
    // All four are set by pickTarget(), which the constructor calls last, before anything reads them.
    declare jitter: number;
    declare wvx: number;
    declare targetWX: number;
    declare dropWX: number;

    constructor(scene: PeriluneScene, dir: number, alt: number) {
        this.scene = scene;
        this.dir = dir;                          // +1 crossing right, -1 crossing left
        this.wx = dir > 0 ? scene.camX - 40 : scene.camX + scene.W + 40;
        this.wy = alt;
        this.dead = false;
        this.state = 'fly';
        this.offscreenT = 0;
        this.bombDropped = false;
        this.pickTarget();
    }

    // Pick a fresh attack run: world-frame speed for this crossing direction,
    // a fixed aim jitter for the pass, then solve the live release point
    /** Picks a fresh attack run: crossing speed, aim jitter, then the live release solve. */
    pickTarget(): void {
        const scene = this.scene;
        this.jitter = Math.random() * 60 - 30;
        this.wvx = scene.baseScroll + this.dir * DRONE_SPEED;   // world-frame speed
        this.bombDropped = false;
        this.retarget();
    }

    // Live release solve, run every frame until the bomb is away: aim where
    // the rover WILL be when the bomb lands, then back out the release point
    /** Solves where the rover WILL be at bomb impact, then backs out the release point (reachability-clamped). */
    retarget(): void {
        const scene = this.scene;
        const l = scene.lander;
        const has = l && !l.dead;
        const baseWX = has ? l.wx : scene.camX + scene.W * 0.5;
        const v = has ? l.wvx : 0;
        const groundY = has ? scene.road.surfaceY(baseWX) : 470;
        const t = Math.sqrt(Math.max(0, 2 * (groundY - this.wy) / BOMB_GRAV));
        this.targetWX = baseWX + this.jitter + v * t;
        // Reachability clamp: a bomb released right now lands at wx + wvx*t.
        // If the ideal impact is beyond that (rover too fast for this pass),
        // aim at the closest deliverable point so the red arc and X always
        // show where the bomb WILL land, never a promise it can't keep.
        const reach = this.wx + this.wvx * t;
        if (this.wvx > 0 && this.targetWX > reach) this.targetWX = reach;
        if (this.wvx < 0 && this.targetWX < reach) this.targetWX = reach;
        this.dropWX = this.targetWX - this.wvx * t;
    }

    /** The crossing: drop the solved bomb, dodge ram kills, go offscreen and re-enter from the far side. */
    update(dt: number): void {
        const scene = this.scene;
        if (this.state === 'offscreen') {
            this.offscreenT -= dt;
            if (this.offscreenT <= 0) {
                // re-enter from the edge it exited, attacking the other way
                this.dir = -this.dir;
                this.wx = this.dir > 0 ? scene.camX - 40 : scene.camX + scene.W + 40;
                this.pickTarget();
                this.state = 'fly';
            }
            return;
        }
        this.wx += this.wvx * dt;
        // Ram contact: the rover always kills the drone, clean (no blast)
        const l = scene.lander;
        if (l && !l.dead && Math.abs(this.wx - l.wx) < 40 && Math.abs(this.wy - l.wy) < 40) {
            scene.killDrone(this, { quiet: true, direct: true });
            return;
        }
        if (!this.bombDropped) {
            this.retarget();
            const passed = this.dir > 0 ? this.wx >= this.dropWX : this.wx <= this.dropWX;
            if (passed) {
                scene.bombs.push(new Bomb(scene, this.wx, this.wy, this.wvx));
                scene.soundManager.playWarn();
                this.bombDropped = true;
            }
        }
        if (this.wx < scene.camX - 60 || this.wx > scene.camX + scene.W + 60) {
            this.state = 'offscreen';
            this.offscreenT = 2.5 + Math.random() * 1.5;
        }
    }

    /** Draws the red shot solver (parabola, drop point, target X) and the drone airframe. */
    render(g: Phaser.GameObjects.Graphics, t: number): void {
        if (this.state === 'offscreen') return;
        const scene = this.scene;
        const sx = this.wx - scene.camX;
        const y = this.wy;
        // Red shot solver: dotted bomb parabola from the live position,
        // plus drop-point and target-spot markers (only before release)
        if (!this.bombDropped && sx > -40 && sx < scene.W + 40) {
            let x = this.wx, yy = this.wy, vy = 0, acc = 0, px = x, py = yy, dot = 0;
            for (let i = 0; i < 110; i++) {
                const sdt = 0.05;
                vy += BOMB_GRAV * sdt;
                x += this.wvx * sdt;
                yy += vy * sdt;
                acc += Math.hypot(x - px, yy - py);
                px = x; py = yy;
                if (acc >= 13) {
                    acc = 0;
                    if (scene.road.valid(x) && yy >= scene.road.surfaceY(x) - 2) break;
                    if (x - scene.camX < -20 || x - scene.camX > scene.W + 20) break;
                    const a = 0.3 + 0.45 * (0.5 + 0.5 * Math.sin(t * 6 + dot * 0.9));
                    g.fillStyle(0xff4444, a);
                    g.fillRect(Math.round(x - scene.camX) - 1, Math.round(yy) - 1, 2, 2);
                    dot++;
                    if (dot > 42) break;
                }
            }
            // drop-point diamond
            const dx = this.dropWX - scene.camX;
            g.fillStyle(0xff4444, 0.9);
            // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
            g.fillPoints([{ x: dx, y: y - 5 }, { x: dx + 4, y: y }, { x: dx, y: y + 5 }, { x: dx - 4, y: y }] as Phaser.Math.Vector2[], true);
            // target X on the surface
            const tx = this.targetWX - scene.camX;
            const ty = scene.road.surfaceY(this.targetWX);
            g.lineStyle(1.5, 0xff4444, 0.8 + 0.2 * Math.sin(t * 7));
            g.lineBetween(tx - 5, ty - 5, tx + 5, ty + 5);
            g.lineBetween(tx - 5, ty + 5, tx + 5, ty - 5);
        }
        // Airframe: cylinder fuselage center, two rectangular wings, facing travel
        const f = this.dir >= 0 ? 1 : -1;
        const FUSE = [
            { x: 13, y: -2.5 }, { x: 15.5, y: 0 }, { x: 13, y: 2.5 },
            { x: -11, y: 2.5 }, { x: -13.5, y: 0 }, { x: -11, y: -2.5 },
        ];
        const WING_F = [{ x: -2, y: -9.5 }, { x: 12, y: -9.5 }, { x: 12, y: -6.5 }, { x: -2, y: -6.5 }];
        const WING_A = [{ x: -14, y: 5 }, { x: -2, y: 5 }, { x: -2, y: 7.5 }, { x: -14, y: 7.5 }];
        const FIN = [{ x: -8, y: -2 }, { x: -12, y: -2 }, { x: -12, y: -8.5 }, { x: -10, y: -8.5 }];
        const shapes = [FUSE, WING_F, WING_A, FIN];
        // Outline pass: each shape scaled about its own centroid (enemy red)
        const big = (s: Pt[]): Pt[] => {
            let cx = 0, cy = 0;
            for (const p of s) { cx += p.x; cy += p.y; }
            cx /= s.length; cy /= s.length;
            return s.map(p => ({ x: cx + (p.x - cx) * 1.28, y: cy + (p.y - cy) * 1.28 }));
        };
        g.fillStyle(0xff4444, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        for (const s of shapes) g.fillPoints(big(s).map(p => ({ x: sx + p.x * f, y: y + p.y })) as Phaser.Math.Vector2[], true);
        g.fillStyle(0x101018, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        for (const s of shapes) g.fillPoints(s.map(p => ({ x: sx + p.x * f, y: y + p.y })) as Phaser.Math.Vector2[], true);
        // details: panel rings, bomb pylon, nose sensor, tail exhaust
        g.lineStyle(1, 0xff4444, 0.5);
        g.lineBetween(sx + 4 * f, y - 2.5, sx + 4 * f, y + 2.5);
        g.lineBetween(sx - 6 * f, y - 2.5, sx - 6 * f, y + 2.5);
        g.fillStyle(0xff4444, 1);
        g.fillRect(sx - 1.5, y + 2.5, 4, 3);            // bomb pylon under the belly
        g.fillStyle(0xffffff, 0.9);
        g.fillRect(sx + 14 * f - 1, y - 1, 2, 2);       // nose sensor
        g.fillStyle(0xff5533, 0.45 + 0.3 * Math.sin(t * 11));
        g.fillRect(sx - 15.5 * f - 1, y - 1, 2, 2);     // engine glow at the tail
    }
}

/**
 * enemies — the three enemy kinds of the wave assault.
 * Produces: EnemyMissile, MIRV and LoiteringMunition bodies plus the weighted spawnRandomEnemy picker.
 * Consumes: the scene's structures (buildings/batteries), sand collision, the enemy list.
 */
import type { Battery, Building, PointDefenseScene } from './pointdefense.js';
const W = 800;
const GROUND_Y = 560;

/** A building or a battery: what an enemy can be aimed at. */
type Structure = Building | Battery;

/** One recorded position of a loitering munition's flight. */
interface TrailPoint {
    x: number;
    y: number;
}

/** One enemy kind: from which wave it appears, how often, and how it is built. */
interface EnemyType {
    name: string;
    minWave: number;
    weight: number;
    create(scene: PointDefenseScene, wave: number): Enemy;
}

/** Picks a living structure to attack, or null 20% of the time (blind fire). */
function pickStructure(scene: PointDefenseScene): Structure | null {
    let structs: Structure[] = [];
    for (let b of scene.buildings) if (b.alive) structs.push(b);
    for (let b of scene.batteries) if (b.alive) structs.push(b);
    if (structs.length > 0 && Math.random() < 0.8) {
        return structs[Math.floor(Math.random() * structs.length)];
    }
    return null;
}

/** A random enemy speed in the wave's band (both ends climb per wave). */
function speedForWave(wave: number): number {
    let maxSpeed = Math.min(140, 60 + (wave - 1) * 12);
    let minSpeed = Math.min(maxSpeed - 20, 40 + (wave - 1) * 8);
    return minSpeed + Math.random() * (maxSpeed - minSpeed);
}

/** A straight-flying warhead aimed at a structure or a blind ground point. */
export class EnemyMissile {
    declare scene: PointDefenseScene;
    declare ox: number;
    declare oy: number;
    declare x: number;
    declare y: number;
    declare tx: number;
    declare ty: number;
    declare target: Structure | null;
    declare speed: number;
    declare total: number;
    declare traveled: number;
    declare vx: number;
    declare vy: number;
    declare dead: boolean;
    declare headSize: number;
    declare blink: boolean;
    declare dotted: boolean;
    declare trail: TrailPoint[] | null;
    declare noPredict: boolean;

    constructor(scene: PointDefenseScene, sx: number, sy: number, tx: number, ty: number, speed: number, target: Structure | null) {
        this.scene = scene;
        this.ox = sx; this.oy = sy;
        this.x = sx;  this.y = sy;
        this.tx = tx; this.ty = ty;
        this.target = target || null;
        this.speed = speed;
        let dx = tx - sx, dy = ty - sy;
        let d = Math.hypot(dx, dy) || 1;
        this.total = d;
        this.traveled = 0;
        this.vx = dx / d * speed;
        this.vy = dy / d * speed;
        this.dead = false;
        this.headSize = 3;
        this.blink = false;
        this.dotted = false;
        this.trail = null;
        this.noPredict = false;
    }

    /** Flies one frame; detonates on arrival or on hitting solid sand. */
    update(dt: number): void {
        if (this.dead) return;
        this.traveled += this.speed * dt;
        if (this.traveled >= this.total) {
            this.x = this.tx; this.y = this.ty;
            this.dead = true;
            this.scene.enemyImpact(this);
            return;
        }
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        if (this.scene.sand.isSolid(this.x, this.y)) {
            this.dead = true;
            this.scene.enemyImpact(this);
        }
    }
}

class MIRV {
    declare scene: PointDefenseScene;
    declare ox: number;
    declare oy: number;
    declare x: number;
    declare y: number;
    declare tx: number;
    declare ty: number;
    declare speed: number;
    declare vx: number;
    declare vy: number;
    declare total: number;
    declare traveled: number;
    declare target: Structure | null;
    declare dead: boolean;
    declare headSize: number;
    declare blink: boolean;
    declare dotted: boolean;
    declare trail: TrailPoint[] | null;
    declare noPredict: boolean;
    declare splitY: number;
    declare splitDone: boolean;

    constructor(scene: PointDefenseScene, sx: number, speed: number) {
        this.scene = scene;
        this.ox = sx; this.oy = 0;
        this.x = sx;  this.y = 0;
        this.tx = sx; this.ty = GROUND_Y - 8;
        this.speed = speed;
        this.vx = 0;
        this.vy = speed;
        this.total = GROUND_Y;
        this.traveled = 0;
        this.target = null;
        this.dead = false;
        this.headSize = 6;
        this.blink = true;
        this.dotted = false;
        this.trail = null;
        this.noPredict = true;
        this.splitY = 200 + Math.random() * 200;
        this.splitDone = false;
    }

    /** Descends until the split altitude, then scatters; sand impact detonates it. */
    update(dt: number): void {
        if (this.dead) return;
        this.y += this.vy * dt;
        this.traveled += this.speed * dt;
        this.x = this.ox;

        if (!this.splitDone && this.y >= this.splitY) {
            this.split();
            return;
        }
        if (this.scene.sand.isSolid(this.x, this.y)) {
            this.dead = true;
            this.scene.enemyImpact(this);
        }
    }

    /** Splits into 2-4 diverging child warheads. */
    split(): void {
        this.splitDone = true;
        this.dead = true;
        this.scene.sand.convertTrailToSand(this);

        let count = 2 + Math.floor(Math.random() * 3);
        let spread = Math.PI / 2;
        for (let i = 0; i < count; i++) {
            let angle = (count === 1) ? 0 : -spread / 2 + (i / (count - 1)) * spread;
            angle += (Math.random() - 0.5) * 0.2;
            let dx = Math.sin(angle);
            let dy = Math.cos(angle);
            let speed = 20 + Math.random() * 50;
            let tx = this.x + dx * 1000;
            let ty = this.y + dy * 1000;
            let child = new EnemyMissile(this.scene, this.x, this.y, tx, ty, speed, null);
            this.scene.enemies.push(child);
        }
    }
}

class LoiteringMunition {
    declare scene: PointDefenseScene;
    declare target: Structure | null;
    declare lmTx: number;
    declare lmTy: number;
    declare ox: number;
    declare oy: number;
    declare x: number;
    declare y: number;
    declare speed: number;
    declare dir: number;
    declare vx: number;
    declare vy: number;
    /** 'loiter' flies in horizontally; 'pitbull' turns towards the target. */
    declare phase: 'loiter' | 'pitbull';
    declare dotted: boolean;
    declare trail: TrailPoint[];
    declare dead: boolean;
    declare headSize: number;
    declare blink: boolean;
    declare noPredict: boolean;
    declare tx: number;
    declare ty: number;
    declare total: number;
    declare traveled: number;

    constructor(scene: PointDefenseScene, _wave: number, speed: number) {
        this.scene = scene;
        let target = pickStructure(scene);
        this.target = target;
        // unreachable else-branch: Building has a `rect` getter too, so `target.rect` is always truthy
        let tx = target ? (target.rect ? target.x : target.x + (target as Building).w / 2) : 40 + Math.random() * (W - 80);
        // unreachable else-branch (see above)
        let ty = target ? (target.rect ? target.rect.y + target.rect.h / 2 : (target as Building).y + (target as Building).h / 2) : GROUND_Y - 8;
        this.lmTx = tx;
        this.lmTy = ty;

        let fromLeft = (tx >= W / 2);
        let y = 300 + Math.random() * 150;
        this.ox = fromLeft ? -10 : W + 10;
        this.oy = y;
        this.x = this.ox;
        this.y = y;

        this.speed = speed;
        this.dir = fromLeft ? 1 : -1;
        this.vx = this.dir * speed;
        this.vy = 0;

        this.phase = 'loiter';
        this.dotted = true;
        this.trail = [];
        this.dead = false;
        this.headSize = 3;
        this.blink = false;
        this.noPredict = true;

        this.tx = this.ox + this.dir * W;
        this.ty = y;
        this.total = W;
        this.traveled = 0;
    }

    /** Flies the loiter leg horizontally, then homes on the target in the pitbull phase. */
    update(dt: number): void {
        if (this.dead) return;

        if (this.phase === 'loiter') {
            this.x += this.vx * dt;
            this.traveled += this.speed * dt;

            let hDist = Math.abs(this.lmTx - this.x);
            let vDist = Math.abs(this.lmTy - this.y);
            if (vDist >= hDist) {
                this.goPitbull();
                return;
            }

            if (this.x < -20 || this.x > W + 20) {
                this.dead = true;
                return;
            }

            if (this.x >= 0 && this.x < W && this.scene.sand.isSolid(this.x, this.y)) {
                this.dead = true;
                this.scene.enemyImpact(this);
            }
            return;
        }

        let dx = this.tx - this.x, dy = this.ty - this.y;
        let d = Math.hypot(dx, dy) || 1;
        let desVx = dx / d * this.speed;
        let desVy = dy / d * this.speed;
        let turn = Math.min(1, 3.0 * dt);
        this.vx += (desVx - this.vx) * turn;
        this.vy += (desVy - this.vy) * turn;
        let sp = Math.hypot(this.vx, this.vy) || 1;
        this.vx = this.vx / sp * this.speed;
        this.vy = this.vy / sp * this.speed;

        this.x += this.vx * dt;
        this.y += this.vy * dt;
        this.traveled += this.speed * dt;

        this.trail.push({ x: this.x, y: this.y });
        if (this.trail.length > 500) this.trail.shift();

        let hitTarget = Math.hypot(this.lmTx - this.x, this.lmTy - this.y) <= Math.max(4, this.speed * dt);
        if (hitTarget || (this.x >= 0 && this.x < W && this.scene.sand.isSolid(this.x, this.y))) {
            if (hitTarget) { this.x = this.lmTx; this.y = this.lmTy; }
            this.dead = true;
            this.scene.enemyImpact(this);
        }
    }

    /** Switches from the loiter leg to homing: freezes the dotted trail and retargets. */
    goPitbull(): void {
        this.scene.sand.spawnDottedSand(this.ox, this.oy, this.x, this.y, 8);
        this.phase = 'pitbull';
        this.dotted = false;
        this.trail.length = 0;
        this.noPredict = true; // Kept true to avoid prediction bug
        this.ox = this.x;
        this.oy = this.y;
        this.tx = this.lmTx;
        this.ty = this.lmTy;
        this.total = Math.hypot(this.lmTx - this.ox, this.lmTy - this.oy);
        this.traveled = 0;
    }
}

const ENEMY_TYPES: EnemyType[] = [
    {
        name: 'missile',
        minWave: 1,
        weight: 1.0,
        /** Builds one aimed EnemyMissile. */
        create(scene: PointDefenseScene, wave: number): Enemy {
            let speed = speedForWave(wave);
            let target = pickStructure(scene);
            let tx: number, ty: number;
            if (target) {
                if (target.rect) {
                    tx = target.x;
                    ty = target.rect.y + target.rect.h / 2;
                } else {
                    // unreachable else-branch: Building has a `rect` getter too, so `target.rect` is always truthy
                    tx = target.x + (target as Building).w / 2;
                    // unreachable else-branch (see above)
                    ty = (target as Building).y + (target as Building).h / 2;
                }
            } else {
                tx = 40 + Math.random() * (W - 80);
                ty = GROUND_Y - 8;
            }
            let sx = 30 + Math.random() * (W - 60);
            return new EnemyMissile(scene, sx, 0, tx, ty, speed, target);
        }
    },
    {
        name: 'mirv',
        minWave: 5,
        weight: 0.3,
        /** Builds one MIRV at a random x. */
        create(scene: PointDefenseScene, wave: number): Enemy {
            let speed = speedForWave(wave);
            let sx = 30 + Math.random() * (W - 60);
            return new MIRV(scene, sx, speed);
        }
    },
    {
        name: 'loiter',
        minWave: 1,
        weight: 0.25,
        /** Builds one LoiteringMunition. */
        create(scene: PointDefenseScene, wave: number): Enemy {
            let speed = speedForWave(wave);
            return new LoiteringMunition(scene, wave, speed);
        }
    }
];

/** Weighted pick among the enemy types unlocked at this wave. */
export function spawnRandomEnemy(scene: PointDefenseScene, wave: number): Enemy | null {
    let valid = ENEMY_TYPES.filter(t => wave >= t.minWave);
    if (valid.length === 0) return null;
    let totalWeight = valid.reduce((s, t) => s + t.weight, 0);
    let r = Math.random() * totalWeight;
    for (let t of valid) {
        r -= t.weight;
        if (r <= 0) return t.create(scene, wave);
    }
    return valid[0].create(scene, wave);
}

/** Anything the scene's `enemies` list can hold. */
type Enemy = EnemyMissile | MIRV | LoiteringMunition;

export type { Enemy };

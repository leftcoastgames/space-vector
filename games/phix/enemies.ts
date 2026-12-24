/**
 * enemies — the hazards that hunt the trail.
 * Produces: Spark, Phix and Fuse — the three enemy bodies with their movement and kill logic.
 * Consumes: the scene's grid and trail state, the particle emitters, PhixSwarm.
 */
import { PhixSwarm } from './effects.js';
import type { PhixScene } from './phix.js';

/** Unit direction on the grid; each component is -1, 0 or 1. */
interface Dir {
    x: number;
    y: number;
}

/** A grid-walking spark that kills on contact and prefers going straight. */
export class Spark {
    declare scene: PhixScene;
    declare grid: Uint8Array;
    declare x: number;
    declare y: number;
    declare dir: Dir;
    declare speed: number;
    declare subPixels: number;
    declare rect: Phaser.GameObjects.Rectangle;
    declare emitter: Phaser.GameObjects.Particles.ParticleEmitter;

    constructor(scene: PhixScene, grid: Uint8Array, x: number, y: number, color: number, startDir?: Dir) {
        this.scene = scene;
        this.grid = grid;
        this.x = x;
        this.y = y;
        this.dir = startDir || { x: 1, y: 0 };
        this.speed = 150; // 75% of 200
        this.subPixels = 0;
        this.rect = scene.add.rectangle(x, y, 8, 8, color);

        this.emitter = scene.add.particles(0, 0, 'particle', {
            angle: { min: 0, max: 360 },
            speed: { min: 80, max: 160 },
            lifespan: 500,
            scale: { start: 0.5, end: 0 },
            tint: [0xff0000, 0xff5500, 0xff8800, 0xffaa00],
            blendMode: 'ADD',
            frequency: 10
        });
    }

    /** `player` is the scene: the spark kills the player when it steps on (px, py). */
    update(dt: number, player: PhixScene): void {
        if (this.scene.gameState !== 'PLAYING') return;

        this.subPixels += this.speed * dt;

        while (this.subPixels >= 1) {
            this.subPixels -= 1;
            this.x += this.dir.x;
            this.y += this.dir.y;

            if (this.x === player.px && this.y === player.py) {
                this.scene.triggerGameOver();
            }

            this.evaluateNextMove();
        }
        this.rect.x = this.x;
        this.rect.y = this.y;
        this.emitter.setPosition(this.x, this.y);
    }

    /** Picks the next cell: three chances to go straight, one to turn each way. */
    evaluateNextMove(): void {
        let gx = Math.floor(this.x);
        let gy = Math.floor(this.y);

        let options: Dir[] = [];
        let forward: Dir = { x: gx + this.dir.x, y: gy + this.dir.y };
        let left: Dir = { x: gx - this.dir.y, y: gy + this.dir.x };
        let right: Dir = { x: gx + this.dir.y, y: gy - this.dir.x };

        if (this.isValid(forward)) { options.push(forward); options.push(forward); options.push(forward); }
        if (this.isValid(left)) options.push(left);
        if (this.isValid(right)) options.push(right);

        if (options.length === 0) {
            let dirs: Dir[] = [{x:1,y:0}, {x:-1,y:0}, {x:0,y:1}, {x:0,y:-1}];
            this.dir = dirs[Math.floor(Math.random() * 4)];
        } else {
            let choice = options[Math.floor(Math.random() * options.length)];
            this.dir = { x: choice.x - gx, y: choice.y - gy };
        }
    }

    /** Sparks may only travel over walls and the trail being drawn. */
    isValid(cell: Dir): boolean {
        if (cell.x < 0 || cell.x >= 801 || cell.y < 0 || cell.y >= 601) return false;
        let v = this.grid[cell.y * 801 + cell.x];
        return v === 1 || v === 2;
    }
}

/** The pulsing ball with a particle swarm that bounces off walls and kills on overlap. */
export class Phix {
    declare scene: PhixScene;
    declare grid: Uint8Array;
    declare x: number;
    declare y: number;
    declare r: number;
    declare currentScale: number;
    declare speedMultiplier: number;
    declare vx: number;
    declare vy: number;
    declare rect: Phaser.GameObjects.Rectangle;
    declare swarm: PhixSwarm;

    constructor(scene: PhixScene, grid: Uint8Array, x: number, y: number, color: number) {
        this.scene = scene;
        this.grid = grid;
        this.x = x;
        this.y = y;
        this.r = 16;
        this.currentScale = 1.0;
        this.speedMultiplier = 1.0;
        this.vx = 90 * (Math.random() > 0.5 ? 1 : -1);
        this.vy = 90 * (Math.random() > 0.5 ? 1 : -1);

        this.rect = scene.add.rectangle(x, y, this.r * 2, this.r * 2, color, 0);
        this.swarm = new PhixSwarm(scene, 2500);
    }

    /** `player` is the scene: the Phix kills the player when their bodies overlap. */
    update(time: number, dt: number, player: PhixScene): void {
        if (this.scene.gameState !== 'PLAYING') return;

        this.currentScale = 4.0 + Math.sin(time * 0.0012) * 3.0;
        this.rect.scaleX = this.currentScale;
        this.rect.scaleY = this.currentScale;

        let moveX = this.vx * this.speedMultiplier * dt;
        let moveY = this.vy * this.speedMultiplier * dt;

        this.x += moveX;
        if (this.checkWallCollision()) {
            this.x -= moveX;
            this.vx *= -1;
        }

        this.y += moveY;
        if (this.checkWallCollision()) {
            this.y -= moveY;
            this.vy *= -1;
        }

        this.rect.x = this.x;
        this.rect.y = this.y;

        let scaledR = this.r * this.currentScale;
        this.swarm.update(this.x, this.y, scaledR, this.vx * this.speedMultiplier, this.vy * this.speedMultiplier, dt);

        let hitboxR = scaledR * 0.5;
        if (Math.abs(this.x - player.px) < hitboxR + 4 && Math.abs(this.y - player.py) < hitboxR + 4) {
            this.scene.triggerGameOver();
        }
    }

    /** True when any of the eight sample points around the Phix touches a wall, trail or capture. */
    checkWallCollision(): boolean {
        let r = this.r * this.currentScale;
        let pts: Dir[] = [
            { x: this.x - r, y: this.y - r }, { x: this.x, y: this.y - r }, { x: this.x + r, y: this.y - r },
            { x: this.x - r, y: this.y }, { x: this.x + r, y: this.y },
            { x: this.x - r, y: this.y + r }, { x: this.x, y: this.y + r }, { x: this.x + r, y: this.y + r }
        ];

        for (let p of pts) {
            let gx = Math.floor(p.x);
            let gy = Math.floor(p.y);
            if (gx < 0 || gx >= 801 || gy < 0 || gy >= 601) return true;
            let v = this.grid[gy * 801 + gx];
            if (v === 1 || v === 2 || v === 3) return true;
        }
        return false;
    }

    /** Tears down the swarm graphics and the body rectangle. */
    destroy(): void {
        this.swarm.graphics.destroy();
        this.rect.destroy();
    }
}

/** A fuse head that chases the player along the freshly drawn trail. */
export class Fuse {
    declare scene: PhixScene;
    declare color: number;
    declare speed: number;
    declare pixelIndex: number;
    declare subPixels: number;
    declare x: number;
    declare y: number;
    declare rect: Phaser.GameObjects.Rectangle;
    declare emitter: Phaser.GameObjects.Particles.ParticleEmitter;

    constructor(scene: PhixScene, color: number) {
        this.scene = scene;
        this.color = color;
        this.speed = 200; // FIXED: Matches player's max speed
        this.pixelIndex = 0;
        this.subPixels = 0;
        this.x = 0;
        this.y = 0;
        this.rect = scene.add.rectangle(0, 0, 8, 8, color);

        this.emitter = scene.add.particles(0, 0, 'particle', {
            angle: { min: 0, max: 360 },
            speed: { min: 100, max: 200 },
            lifespan: 400,
            scale: { start: 0.8, end: 0 },
            tint: [0xff00ff, 0xaa00aa, 0xffffff],
            blendMode: 'ADD',
            frequency: 5
        });
    }

    /** Chases the player along the trail; `player` is the scene. */
    update(dt: number, player: PhixScene): void {
        if (this.scene.gameState !== 'PLAYING') return;
        let trail = this.scene.activeTrailPixels;
        if (trail.length === 0) return;

        this.subPixels += this.speed * dt;

        while (this.subPixels >= 1 && this.pixelIndex < trail.length - 1) {
            this.subPixels -= 1;
            this.pixelIndex += 1;
            this.x = trail[this.pixelIndex].x;
            this.y = trail[this.pixelIndex].y;

            if (this.x === player.px && this.y === player.py) {
                this.scene.triggerGameOver();
            }
        }
        this.rect.x = this.x;
        this.rect.y = this.y;
        this.emitter.setPosition(this.x, this.y);
    }

    /** Tears down the emitter and the fuse rectangle. */
    destroy(): void {
        this.emitter.destroy();
        this.rect.destroy();
    }
}

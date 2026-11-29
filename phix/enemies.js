// Enemies Module
import { PhixSwarm } from './effects.js';
export class Spark {
    constructor(scene, grid, x, y, color, startDir) {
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
    update(dt, player) {
        if (this.scene.gameState !== 'PLAYING')
            return;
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
    evaluateNextMove() {
        let gx = Math.floor(this.x);
        let gy = Math.floor(this.y);
        let options = [];
        let forward = { x: gx + this.dir.x, y: gy + this.dir.y };
        let left = { x: gx - this.dir.y, y: gy + this.dir.x };
        let right = { x: gx + this.dir.y, y: gy - this.dir.x };
        if (this.isValid(forward)) {
            options.push(forward);
            options.push(forward);
            options.push(forward);
        }
        if (this.isValid(left))
            options.push(left);
        if (this.isValid(right))
            options.push(right);
        if (options.length === 0) {
            let dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
            this.dir = dirs[Math.floor(Math.random() * 4)];
        }
        else {
            let choice = options[Math.floor(Math.random() * options.length)];
            this.dir = { x: choice.x - gx, y: choice.y - gy };
        }
    }
    /** Sparks may only travel over walls and the trail being drawn. */
    isValid(cell) {
        if (cell.x < 0 || cell.x >= 801 || cell.y < 0 || cell.y >= 601)
            return false;
        let v = this.grid[cell.y * 801 + cell.x];
        return v === 1 || v === 2;
    }
}
export class Phix {
    constructor(scene, grid, x, y, color) {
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
    update(time, dt, player) {
        if (this.scene.gameState !== 'PLAYING')
            return;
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
    checkWallCollision() {
        let r = this.r * this.currentScale;
        let pts = [
            { x: this.x - r, y: this.y - r }, { x: this.x, y: this.y - r }, { x: this.x + r, y: this.y - r },
            { x: this.x - r, y: this.y }, { x: this.x + r, y: this.y },
            { x: this.x - r, y: this.y + r }, { x: this.x, y: this.y + r }, { x: this.x + r, y: this.y + r }
        ];
        for (let p of pts) {
            let gx = Math.floor(p.x);
            let gy = Math.floor(p.y);
            if (gx < 0 || gx >= 801 || gy < 0 || gy >= 601)
                return true;
            let v = this.grid[gy * 801 + gx];
            if (v === 1 || v === 2 || v === 3)
                return true;
        }
        return false;
    }
    destroy() {
        this.swarm.graphics.destroy();
        this.rect.destroy();
    }
}
export class Fuse {
    constructor(scene, color) {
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
    update(dt, player) {
        if (this.scene.gameState !== 'PLAYING')
            return;
        let trail = this.scene.activeTrailPixels;
        if (trail.length === 0)
            return;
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
    destroy() {
        this.emitter.destroy();
        this.rect.destroy();
    }
}

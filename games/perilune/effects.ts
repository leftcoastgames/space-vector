/**
 * effects — the scenery and feedback layer.
 * Produces: Starfield (drifting twinkles), Ridges (parallax ridge lines), FloatText (rising text) and WheelProp (the runaway wheel).
 * Consumes: the sv-core twinkle envelope, the scene's camera scroll and road surface.
 */
import { twinkle } from './sv-core.js';
import type { PeriluneScene } from './perilune.js';

/** One vertex of a ridge-line polygon (screen space). */
interface Pt {
    x: number;
    y: number;
}

/** One star of the scrolling sky. */
interface Star {
    x: number;
    y: number;
    size: number;
    color: number;
    phase: number;
    speed: number;
}

/** Twinkling stars that drift with a small fraction of the camera scroll. */
export class Starfield {
    declare scene: PeriluneScene;
    declare stars: Star[];
    declare g: Phaser.GameObjects.Graphics;

    constructor(scene: PeriluneScene, count: number = 150) {
        this.scene = scene;
        this.stars = [];
        let colors = [0xffffff, 0xffffff, 0xffffff, 0xaaccff, 0xffeecc];
        for (let i = 0; i < count; i++) {
            this.stars.push({
                x: Math.random() * scene.W,
                y: Math.random() * 300,
                size: Math.random() < 0.15 ? 2 : 1,
                color: colors[Math.floor(Math.random() * colors.length)],
                phase: Math.random() * Math.PI * 2,
                speed: 1.5 + Math.random() * 3.5
            });
        }
        this.g = scene.add.graphics().setDepth(-10);
    }

    /** Redraws the stars at their parallax offset with the twinkle alpha. */
    render(t: number): void {
        let g = this.g;
        g.clear();
        let cam = this.scene.camX * 0.04;
        for (let s of this.stars) {
            let x = ((s.x - cam) % this.scene.W + this.scene.W) % this.scene.W;
            let a = twinkle(t, s.phase, s.speed, 0.4, 1.0);
            g.fillStyle(s.color, a);
            g.fillRect(x, s.y, s.size, s.size);
        }
    }
}

/** Two parallax ridge lines behind the road, each a stack of three sine waves. */
export class Ridges {
    declare scene: PeriluneScene;
    declare rearG: Phaser.GameObjects.Graphics;
    declare frontG: Phaser.GameObjects.Graphics;
    declare seed: number;

    constructor(scene: PeriluneScene) {
        this.scene = scene;
        this.rearG = scene.add.graphics().setDepth(-9);
        this.frontG = scene.add.graphics().setDepth(-8);
        this.seed = Math.random() * 1000;
    }

    /** The ridge height at world u: three stacked sines, seeded per layer. */
    layerY(u: number, s: number, a1: number, a2: number, a3: number): number {
        return Math.sin(u * 0.006 + s) * a1
             + Math.sin(u * 0.017 + s * 2.3) * a2
             + Math.sin(u * 0.043 + s * 1.7) * a3;
    }

    /** Draws one parallax ridge polygon (filled + stroked crest). */
    drawLayer(g: Phaser.GameObjects.Graphics, factor: number, baseY: number, amps: number[], fill: number, edge: number): void {
        let scene = this.scene;
        g.clear();
        // fillPoints + explicit segments — beginPath/fillPath/strokePath
        // silently no-op in the Phaser 4 Graphics API
        const pts: Pt[] = [{ x: 0, y: scene.H }];
        for (let x = 0; x <= scene.W; x += 4) {
            let u = scene.camX * factor + x;
            pts.push({ x, y: baseY + this.layerY(u, this.seed + factor * 100, amps[0], amps[1], amps[2]) });
        }
        pts.push({ x: scene.W, y: scene.H });
        g.fillStyle(fill, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(pts as Phaser.Math.Vector2[], true);
        g.lineStyle(1, edge, 1);
        for (let i = 1; i < pts.length - 1; i++) {
            g.lineBetween(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y);
        }
    }

    /** Draws both ridge layers (rear far + front near). */
    render(): void {
        this.drawLayer(this.rearG, 0.12, 432, [46, 18, 7], 0x1a2338, 0x33405e);
        this.drawLayer(this.frontG, 0.30, 466, [34, 14, 6], 0x26324f, 0x3e4f78);
    }
}

/** Short-lived text that rises and fades; the returned Text is destroyed by the tween. */
export class FloatText {
    /** Spawns a rising, fading text at (x, y). */
    static show(scene: PeriluneScene, str: string, x: number, y: number, color: string, size: number = 18): Phaser.GameObjects.Text {
        let t = scene.add.text(x, y, str, {
            fontFamily: 'Courier New', fontSize: size + 'px', color: color
        }).setOrigin(0.5).setDepth(70);
        scene.tweens.add({
            targets: t,
            y: y - 36,
            alpha: 0,
            duration: 1000,
            ease: 'Quad.out',
            onComplete: () => t.destroy()
        });
        return t;
    }
}

/** A sheared-off wheel, bouncing away down the road. */
export class WheelProp {
    declare scene: PeriluneScene;
    declare wx: number;
    declare wy: number;
    declare wvx: number;
    declare wvy: number;
    declare rot: number;
    declare spin: number;
    declare age: number;
    declare dead: boolean;

    constructor(scene: PeriluneScene, wx: number, wy: number, vx: number) {
        this.scene = scene;
        this.wx = wx;
        this.wy = wy;
        this.wvx = vx * 0.3 + (Math.random() - 0.3) * 140;
        this.wvy = -300 - Math.random() * 130;
        this.rot = 0;
        this.spin = 6 + Math.random() * 8;
        this.age = 0;
        this.dead = false;
    }

    /** Tumbles with gravity, bounces off the road surface, ages out. */
    update(dt: number): void {
        this.age += dt;
        this.wvy += 430 * dt;
        this.wx += this.wvx * dt;
        this.wy += this.wvy * dt;
        this.rot += this.spin * dt;
        let road = this.scene.road;
        if (road.valid(this.wx)) {
            let gy = road.surfaceY(this.wx);
            if (this.wy > gy - 12) {
                this.wy = gy - 12;
                this.wvy *= -0.42;
                this.spin *= 0.7;
                if (Math.abs(this.wvy) < 30) this.wvy = 0;
            }
        }
        if (this.age > 2.6 || this.wx < this.scene.camX - 40) this.dead = true;
    }

    /** Draws the spinning wheel, fading over its last 0.6s. */
    render(g: Phaser.GameObjects.Graphics): void {
        let sx = this.wx - this.scene.camX;
        let a = this.age > 2 ? 1 - (this.age - 2) / 0.6 : 1;
        g.save();
        g.translateCanvas(sx, this.wy);
        g.rotateCanvas(this.rot);
        g.fillStyle(0x1a1a1a, a);
        g.fillCircle(0, 0, 12);
        g.lineStyle(1.5, 0xff8800, a);
        g.strokeCircle(0, 0, 12);
        g.fillStyle(0xcccccc, a);
        g.fillCircle(0, 0, 4);
        g.restore();
    }
}

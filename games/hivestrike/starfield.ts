/**
 * starfield — the parallax sky with the house twinkle vocabulary.
 * Produces: Starfield — seeded stars with depth parallax and the dive's warp streaks.
 * Consumes: the sv-core seeded RNG and twinkle envelope, one Graphics layer below the world.
 */
import { mulberry32, twinkle } from './sv-core.js';
import type { Rng } from './sv-core.js';

/** Twinkle envelope of one star: alpha oscillates between min and max. */
interface Twinkle {
    phase: number;
    speed: number;
    min: number;
    max: number;
}

/** One star: a point of the 800x600 virtual sky with its parallax depth and twinkle. */
interface Star {
    x: number;
    y: number;
    size: number;
    depth: number;
    color: number;
    tp: Twinkle;
}

/** The 2D star sky: parallax by depth bucket, warp streaks on the dive. */
export class Starfield {
    declare scene: Phaser.Scene;
    declare g: Phaser.GameObjects.Graphics;
    declare stars: Star[];
    declare seed: number;
    // Created by the first build() call (the constructor makes it) and never reset.
    declare _rng: Rng | undefined;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.g = scene.add.graphics().setDepth(0);
        this.stars = [];
        this.seed = 4242;
        this.build(160);
    }

    /** Seeds count stars from the fixed run-to-run RNG. */
    build(count: number): void {
        // the fixed seed keeps the sky identical run to run (same layout the
        // private mulberry() variant used to produce)
        let rng = this._rng || (this._rng = mulberry32(0x9E3779B9));
        this.stars.length = 0;
        for (let i = 0; i < count; i++) {
            const depth = rng();                       // 0 = far, 1 = near
            this.stars.push({
                x: rng() * 800,
                y: rng() * 600,
                size: rng() < 0.15 ? 2 : 1,
                depth: depth,
                color: pickStarColor(rng),
                tp: {
                    phase: rng() * Math.PI * 2,
                    speed: 1.5 + rng() * 3.5,
                    min: 0.15,
                    max: 1.0
                }
            });
        }
    }

    /** Redraws the sky: twinkle, steer parallax, and warp streaks from screen center. */
    update(t: number, dx: number, dy: number, warp = 0): void {
        const g = this.g;
        g.clear();
        const cx = 400, cy = 300;
        for (const s of this.stars) {
            const tw = twinkle(t, s.tp.phase, s.tp.speed, s.tp.min, s.tp.max);
            // parallax: far stars barely shift; near stars shift opposite steer
            const px = s.x - dx * s.depth * 26;
            const py = s.y + dy * s.depth * 26;
            // wrap around the canvas
            let x = ((px % 800) + 800) % 800;
            let y = ((py % 600) + 600) % 600;
            if (warp > 0.02 && s.depth > 0.25) {
                // warp streak: draw from the star toward screen center,
                // length scales with depth and warp (near stars streak long)
                const k = (s.depth - 0.25) / 0.75 * warp;
                const vx = x - cx, vy = y - cy;
                const len = 4 + k * 42;
                const d = Math.hypot(vx, vy) || 1;
                const x2 = x - vx / d * len, y2 = y - vy / d * len;
                g.lineStyle(1, s.color, Math.min(1, tw * (0.4 + k)));
                g.lineBetween(x, y, x2, y2);
            } else {
                g.fillStyle(s.color, tw);
                g.fillRect(x, y, s.size, s.size);
            }
        }
    }
}

/** The star palette roll (white-heavy with cyan and gold accents). */
function pickStarColor(rng: Rng): number {
    const roll = rng();
    if (roll < 0.6) return 0xffffff;
    if (roll < 0.8) return 0xaaffff;
    if (roll < 0.95) return 0xffffcc;
    return 0x00ffcc;
}

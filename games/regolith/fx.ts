/**
 * fx — the background dressing (twinkling stars, pad beacons, target ring).
 * Produces: TwinkleFX — the star layer and the pad/target beacon overlays with the sv-core twinkle vocabulary.
 * Consumes: the sv-core twinkle envelope, the scene's level conf (pads/target), terrain's canvas bounds.
 */
import { twinkle } from './sv-core.js';
import { W, H } from './terrain.js';
import type { RegolithScene } from './regolith.js';

/** A twinkle curve: alpha = min + (max - min) * (0.5 + 0.5 * sin(t * speed + phase)). */
interface Twinkle {
    phase: number;
    speed: number;
    min: number;
    max: number;
}

/** One background star. */
interface Star {
    x: number;
    y: number;
    size: number;
    color: number;
    tp: Twinkle;
}

/** Random twinkle params in the given alpha range. */
function mkTwinkle(min: number, max: number): Twinkle {
    return {
        phase: Math.random() * Math.PI * 2,
        speed: 1.5 + Math.random() * 3.5,
        min: min,
        max: max
    };
}

/** The background layer: twinkling stars plus the pad beacons and the target-zone ring. */
export class TwinkleFX {
    declare scene: RegolithScene;
    declare stars: Star[];
    declare starG: Phaser.GameObjects.Graphics;
    declare beaconG: Phaser.GameObjects.Graphics;

    constructor(scene: RegolithScene) {
        this.scene = scene;
        this.stars = [];

        this.starG = scene.add.graphics().setDepth(-10);
        this.beaconG = scene.add.graphics().setDepth(4);
    }

    /** The sv-core twinkle read for one element's params. */
    twinkle(t: number, p: Twinkle): number {
        return twinkle(t, p.phase, p.speed, p.min, p.max);
    }

    /** Seeds count twinkling stars in the sky band. */
    createStars(count: number): void {
        this.stars = [];
        let colors = [0xffffff, 0xffffff, 0xffffff, 0xaaccff, 0xffffff];
        for (let i = 0; i < count; i++) {
            this.stars.push({
                x: Math.floor(4 + Math.random() * (W - 8)),
                y: Math.floor(4 + Math.random() * (H * 0.7166 - 8)),
                size: Math.random() < 0.15 ? 2 : 1,
                color: colors[Math.floor(Math.random() * colors.length)],
                tp: mkTwinkle(0.15, 1.0)
            });
        }
    }

    /** Redraws the stars and the pad beacons / target ring. */
    update(time: number, _dt: number): void {
        let t = time / 1000;

        this.starG.clear();
        for (let s of this.stars) {
            this.starG.fillStyle(s.color, this.twinkle(t, s.tp));
            this.starG.fillRect(s.x, s.y, s.size, s.size);
        }

        // pad beacons + target zone ring, twinkling exactly like PD's markers
        this.beaconG.clear();
        let scene = this.scene;
        if (scene.gameState === 'PLAYING' || scene.gameState === 'READY' || scene.gameState === 'LANDED') {
            let level = scene.levelConf;
            if (level && level.pads) {
                for (let p of level.pads) {
                    let a = 0.45 + 0.55 * Math.sin(t * 2.2 + p.x0 * 0.05);
                    this.beaconG.lineStyle(2, 0x00ffcc, Math.max(0.15, a));
                    let topY = p.top;
                    this.beaconG.lineBetween(p.x0, topY, p.x0, topY + 3);
                    this.beaconG.lineBetween(p.x1, topY, p.x1, topY + 3);
                    this.beaconG.lineBetween(p.x0, topY, p.x0 + 6, topY);
                    this.beaconG.lineBetween(p.x1, topY, p.x1 - 6, topY);
                }
            }
            if (level && level.target) {
                let tg = level.target;
                let pulse = 0.55 + 0.45 * Math.sin(t * 2.4);
                this.beaconG.lineStyle(2, 0x66ff66, 0.25 + 0.5 * pulse);
                this.beaconG.strokeCircle(tg.cx, tg.cy, tg.r);
                // quadrant ticks
                for (let k = 0; k < 4; k++) {
                    let a = k * Math.PI / 2 + Math.PI / 4;
                    let x0 = tg.cx + Math.cos(a) * (tg.r - 5), y0 = tg.cy + Math.sin(a) * (tg.r - 5);
                    let x1 = tg.cx + Math.cos(a) * (tg.r + 5), y1 = tg.cy + Math.sin(a) * (tg.r + 5);
                    this.beaconG.lineBetween(x0, y0, x1, y1);
                }
            }
        }
    }
}

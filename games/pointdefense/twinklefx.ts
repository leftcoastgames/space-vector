/**
 * twinklefx — the living backdrop.
 * Produces: TwinkleFX — twinkling stars, lit windows, ground traffic and the blinking target markers.
 * Consumes: the sv-core twinkle envelope, the scene's buildings and explosions.
 */
import { twinkle } from './sv-core.js';
import type { Building, PlayerMissile, PointDefenseScene } from './pointdefense.js';
const W = 800;
const GROUND_Y = 560;
const SKY_H = 200;
const LANE = GROUND_Y - 4;

/** Phase, speed and alpha range of one blinking element. */
interface Twinkle {
    phase: number;
    speed: number;
    min: number;
    max: number;
}

/** One star of the sky. */
interface Star {
    x: number;
    y: number;
    size: number;
    color: number;
    tp: Twinkle;
}

/** One vehicle driving along the ground between the buildings. */
interface Vehicle {
    x: number;
    y: number;
    dir: number;
    speed: number;
    destX: number;
    color: number;
    tp: Twinkle;
}

/** Cross drawn at a missile's target while that missile is in flight. */
interface Marker {
    x: number;
    y: number;
    missile: PlayerMissile;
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

/** The animated scenery layer: sky, windows, traffic, markers. */
export class TwinkleFX {
    declare scene: PointDefenseScene;
    declare stars: Star[];
    declare buildings: Building[];
    declare vehicles: Vehicle[];
    declare markers: Marker[];

    declare starG: Phaser.GameObjects.Graphics;
    declare trafficG: Phaser.GameObjects.Graphics;
    declare windowG: Phaser.GameObjects.Graphics;
    declare markerG: Phaser.GameObjects.Graphics;

    declare trafficTimer: number;

    constructor(scene: PointDefenseScene) {
        this.scene = scene;
        this.stars = [];
        this.buildings = [];
        this.vehicles = [];
        this.markers = [];

        this.starG = scene.add.graphics().setDepth(-10);
        this.trafficG = scene.add.graphics().setDepth(1);
        this.windowG = scene.add.graphics().setDepth(3);
        this.markerG = scene.add.graphics().setDepth(50);

        this.trafficTimer = 0.4 + Math.random();
    }

    /** The sv-core twinkle read for one element's params. */
    twinkle(t: number, p: Twinkle): number {
        return twinkle(t, p.phase, p.speed, p.min, p.max);
    }

    /** Seeds the sky with count twinkling stars. */
    createStars(count: number): void {
        this.stars = [];
        let colors = [0xffffff, 0xffffff, 0xffffff, 0xaaffff, 0xffffcc];
        for (let i = 0; i < count; i++) {
            this.stars.push({
                x: Math.floor(4 + Math.random() * (W - 8)),
                y: Math.floor(4 + Math.random() * (SKY_H - 8)),
                size: Math.random() < 0.15 ? 2 : 1,
                color: colors[Math.floor(Math.random() * colors.length)],
                tp: mkTwinkle(0.15, 1.0)
            });
        }
    }

    /** Adopts the buildings whose windows it will light. */
    createWindows(buildings: Building[]): void {
        this.buildings = buildings;
    }

    /** Spawns one vehicle driving between two random building gaps. */
    spawnTraffic(): void {
        let spots = this.scene.buildings.filter(b => b.alive).map(b => b.x);
        spots.push(0, 1);
        let resolve = (i: number): number => spots[i] === 0 ? -12 : (spots[i] === 1 ? W + 12 : spots[i]);

        let oi = Math.floor(Math.random() * spots.length);
        let di = Math.floor(Math.random() * spots.length);
        if (di === oi) di = (di + 1) % spots.length;

        let ox = resolve(oi);
        let dx = resolve(di);
        let dir = dx > ox ? 1 : -1;

        this.vehicles.push({
            x: ox, y: LANE, dir: dir,
            speed: 35 + Math.random() * 45,
            destX: dx,
            color: Math.random() < 0.6 ? 0xffffff : 0x66ffff,
            tp: mkTwinkle(0.5, 1.0)
        });
    }

    /** Marks a missile's target with a blinking cross until it lands. */
    spawnTargetMarker(x: number, y: number, missile: PlayerMissile): void {
        this.markers.push({ x: x, y: y, missile: missile, tp: mkTwinkle(0.5, 1.0) });
    }

    /** Redraws stars, windows, traffic and markers; ages traffic and prunes markers. */
    update(time: number, dt: number): void {
        let t = time / 1000;

        this.starG.clear();
        for (let s of this.stars) {
            this.starG.fillStyle(s.color, this.twinkle(t, s.tp));
            this.starG.fillRect(s.x, s.y, s.size, s.size);
        }

        this.windowG.clear();
        for (let b of this.scene.buildings) {
            if (!b.alive) continue;
            for (let w of b.windows) {
                if (!w.lit) continue;
                this.windowG.fillStyle(0xffee88, this.twinkle(t, w.tp));
                this.windowG.fillRect(w.x, w.y, 2, 2);
            }
        }

        if (this.scene.gameState === 'PLAYING') {
            this.trafficTimer -= dt;
            if (this.trafficTimer <= 0) {
                this.spawnTraffic();
                this.trafficTimer = 0.75 + Math.random() * 1.25;
            }
        }
        
        // Clean up traffic caught in explosions
        for (let ex of this.scene.explosions) {
            let r = ex.radius();
            if (r < 1) continue;
            this.vehicles = this.vehicles.filter(v => Math.hypot(v.x - ex.x, v.y - ex.y) > r);
        }
        
        for (let v of this.vehicles) v.x += v.dir * v.speed * dt;
        this.vehicles = this.vehicles.filter(v => v.dir > 0 ? v.x < v.destX : v.x > v.destX);

        this.trafficG.clear();
        for (let v of this.vehicles) {
            this.trafficG.fillStyle(v.color, this.twinkle(t, v.tp));
            this.trafficG.fillRect(Math.floor(v.x) - 2, v.y, 4, 3);
        }

        this.markers = this.markers.filter(m => !m.missile.dead);
        this.markerG.clear();
        for (let m of this.markers) {
            let a = this.twinkle(t, m.tp);
            this.markerG.fillStyle(0x00ffff, a);
            this.markerG.fillRect(m.x - 9, m.y - 1, 5, 2);
            this.markerG.fillRect(m.x + 4, m.y - 1, 5, 2);
            this.markerG.fillRect(m.x - 1, m.y - 9, 2, 5);
            this.markerG.fillRect(m.x - 1, m.y + 4, 2, 5);
            this.markerG.fillRect(m.x - 1, m.y - 1, 2, 2);
        }
    }
}

export type { Twinkle };

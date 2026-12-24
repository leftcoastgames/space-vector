/**
 * rocks — the static boulders seated in the regolith (world space).
 * Produces: Rock — jagged slope-seated obstacles with hit tests, shatter/explode outcomes and the renderer.
 * Consumes: the road surface (seating, embedding, carving), the scene's emitters, scoring and audio.
 */
// Static asteroid-style obstacles seeded onto the regolith. They are NOT part
// of the sand CA — they sit on top of it as solid props: ramming one costs a
// wheel, and missiles shatter them for points. Jagged by construction: 7-10
// verts at randomized radii, ~30% embedded so they read as seated in the
// regolith rather than resting on it.
import type { PeriluneScene } from './perilune.js';

/** One vertex of a rock's jagged outline (rock-local, before rotation). */
interface Pt {
    x: number;
    y: number;
}

/** A bright crack drawn from the rock's center: direction and length. */
interface Facet {
    a: number;
    len: number;
}

/** Points for popping a rock with a missile or an embedded shell. */
export const ROCK_SCORE = 10;

/** A static jagged boulder seated in the regolith. */
export class Rock {
    declare scene: PeriluneScene;
    declare wx: number;
    declare dead: boolean;
    declare r: number;
    declare pts: Pt[];
    declare yOff: number;
    declare cy: number;
    declare rot: number;
    declare hitR: number;
    declare facets: Facet[];

    constructor(scene: PeriluneScene, wx: number) {
        this.scene = scene;
        this.wx = wx;
        this.dead = false;
        this.r = 33 + Math.random() * 23;             // 33..56 px
        const n = 7 + Math.floor(Math.random() * 4);  // 7..10 jagged verts
        this.pts = [];
        for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.5;
            const rad = this.r * (0.7 + Math.random() * 0.55);
            this.pts.push({ x: Math.cos(a) * rad, y: Math.sin(a) * rad });
        }
        this.yOff = this.r * 0.45;                    // ~30% embedded
        // Seat on the local surface, tilted to the slope — any slope is fair
        // ground. The sand the rock occludes is replaced by rock on spawn
        // (embedRock digs the footprint down to the rock's buried contour).
        const gy = scene.road.valid(wx) ? scene.road.surfaceY(wx) : 470;
        this.cy = gy - this.yOff;
        this.rot = Math.atan(scene.road.slopeAt(wx));
        scene.road.embedRock(wx, this.cy, this.r);
        this.hitR = this.r * 0.8;
        this.facets = [];
        for (let i = 0; i < 2; i++) {
            this.facets.push({ a: Math.random() * Math.PI * 2, len: this.r * (0.3 + Math.random() * 0.4) });
        }
    }

    /** True when (wx, wy) within rad of the rock's body. */
    hitTest(wx: number, wy: number, rad: number): boolean {
        return !this.dead && Math.hypot(wx - this.wx, wy - this.cy) < this.hitR + rad;
    }

    /** Missile hit: the rock disappears in sparks and its seat is disturbed (no points). */
    shatter(): void {
        if (this.dead) return;
        this.dead = true;
        const sx = this.wx - this.scene.camX, sy = this.cy;
        this.scene.orangeSpark.explode(16, sx, sy);
        this.scene.cyanSpark.explode(8, sx, sy);
        this.scene.road.carve(this.wx, sy, this.r * 0.3, false);  // disturbed seat
    }

    /** Full detonation (embedded shell popped): chunks the terrain, bursts dust and pays ROCK_SCORE. */
    explode(): void {
        if (this.dead) return;
        this.dead = true;
        const sx = this.wx - this.scene.camX, sy = this.cy;
        this.scene.road.carve(this.wx, sy + this.r * 0.25, this.r * 0.9, false);
        this.scene.rockBurst.explode(18 + Math.floor(this.r), sx, sy);
        this.scene.regolithEmit.explode(10, sx, sy);
        this.scene.orangeSpark.explode(10, sx, sy);
        this.scene.addScore(ROCK_SCORE);
        this.scene.floatText('+10', sx, sy - this.r - 8, '#9fdcff', 12);
        this.scene.soundManager.playBoom(this.r > 26);
        this.scene.cameras.main.shake(120, 0.003);
    }

    /** Draws the jagged outline (slope-rotated) and its facet cracks. */
    render(g: Phaser.GameObjects.Graphics): void {
        if (this.dead) return;
        const sx = this.wx - this.scene.camX, sy = this.cy;
        const c = Math.cos(this.rot), s = Math.sin(this.rot);
        const pts = this.pts.map(p => ({ x: sx + p.x * c - p.y * s, y: sy + p.x * s + p.y * c }));
        g.fillStyle(0x000000, 1);
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(pts as Phaser.Math.Vector2[], true);
        g.lineStyle(1.5, 0xff8800, 0.95);
        for (let i = 0; i < pts.length; i++) {
            const a = pts[i], b = pts[(i + 1) % pts.length];
            g.lineBetween(a.x, a.y, b.x, b.y);
        }
        g.lineStyle(1, 0xff8800, 0.5);
        for (const f of this.facets) {
            const fa = f.a + this.rot;
            g.lineBetween(sx, sy, sx + Math.cos(fa) * f.len, sy + Math.sin(fa) * f.len);
        }
    }
}

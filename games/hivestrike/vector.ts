/**
 * vector — the vector "beam" renderer (the "vector generator").
 * Produces: VectorRenderer — depth-bucketed Graphics layers, near-plane-clipped world edges, silhouette loops and the line counter.
 * Consumes: math3d's clipProjectEdge/NEAR/Camera3, the page ink color, Phaser Graphics.
 */
import { clipProjectEdge, NEAR } from './math3d.js';
import type { Camera3, Vec2, Vec3 } from './math3d.js';

const BG = 0x050a10;

// depth-cue buckets: [maxDepth, lineWidth, alphaFloor]
// Near = bright & thick; far = dim & thin. Four buckets is the whole
// lighting model, like the original.
const BUCKETS = [
    [420, 2.0, 1.00],
    [900, 1.5, 0.75],
    [1600, 1.0, 0.55],
    [Infinity, 1.0, 0.30]
];

/** The phosphor renderer: four depth buckets + the silhouette + dynamic layers. */
export class VectorRenderer {
    declare scene: Phaser.Scene;
    declare layers: Phaser.GameObjects.Graphics[];
    declare sil: Phaser.GameObjects.Graphics;
    declare dyn: Phaser.GameObjects.Graphics;
    declare lineCount: number;
    declare _va: Vec3;
    declare _vb: Vec3;
    declare _pa: Vec2;
    declare _pb: Vec2;
    // Created by the first worldLoop() call and reused from then on; a null
    // entry marks a vertex that was behind the near plane.
    declare _loopScratch: (Vec2 | null)[] | undefined;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        // one Graphics per bucket; world bucket order draws far first,
        // so dark fills of nearer rocks paint over farther strokes.
        this.layers = BUCKETS.map(() => scene.add.graphics());
        this.layers.forEach((g, i) => g.setDepth(i + 1));
        // silhouettes (dark fill + stroke) sit above the plain strokes
        this.sil = scene.add.graphics().setDepth(5);
        // dynamic stuff (bolts, reticle) records last
        this.dyn = scene.add.graphics().setDepth(6);
        this.lineCount = 0;
        // scratch, allocated once
        this._va = { x: 0, y: 0, z: 0 };
        this._vb = { x: 0, y: 0, z: 0 };
        this._pa = { x: 0, y: 0 };
        this._pb = { x: 0, y: 0 };
    }

    /** Clears every layer and resets the line counter. */
    beginFrame(): void {
        for (const g of this.layers) g.clear();
        this.sil.clear();
        this.dyn.clear();
        this.lineCount = 0;
    }

    /** The Graphics layer for a depth (the bucket lookup). */
    pickLayer(avgZ: number): Phaser.GameObjects.Graphics {
        for (let i = 0; i < BUCKETS.length; i++) {
            if (avgZ < BUCKETS[i][0]) return this.layers[i];
        }
        return this.layers[BUCKETS.length - 1];
    }

    /** Raw 2D screen-space segment on the dynamic layer. */
    line(x1: number, y1: number, x2: number, y2: number, color = 0xffffff, alpha = 1, width = 2): void {
        const g = this.dyn;
        g.lineStyle(width, color, alpha);
        g.lineBetween(x1, y1, x2, y2);
        this.lineCount++;
    }

    /** World-space edge: project, near-plane clip, depth-bucketed draw. */
    worldEdge(cam: Camera3, a: Vec3, b: Vec3, color = 0xffffff, _alpha?: number): boolean {
        const f = clipProjectEdge(cam, a, b, this._va, this._vb, this._pa, this._pb);
        if (f < 0) return false;
        const z = (this._va.z + this._vb.z) * 0.5;
        let bi = BUCKETS.length - 1;
        for (let i = 0; i < BUCKETS.length; i++) {
            if (z < BUCKETS[i][0]) { bi = i; break; }
        }
        const bkt = BUCKETS[bi];
        const alpha = bkt[2] * Math.max(0.35, f);
        this.layers[bi].lineStyle(bkt[1], color, alpha);
        this.layers[bi].lineBetween(this._pa.x, this._pa.y, this._pb.x, this._pb.y);
        this.lineCount++;
        return true;
    }

    /** Silhouette: dark fill + stroke of a closed world loop, near-plane patched. */
    worldLoop(cam: Camera3, pts: Vec3[], strokeColor = 0xffffff, strokeFade = 1): boolean {
        const n = pts.length;
        if (n < 3) return false;
        // project all pts; abort if every endpoint is behind the camera
        let anyIn = false;
        const screen = this._loopScratch || (this._loopScratch = []);
        screen.length = 0;
        for (let i = 0; i < n; i++) {
            const v = cam.toView(pts[i], this._va);
            if (v.z > NEAR) {
                anyIn = true;
                cam.project(v, this._pa);
                screen.push({ x: this._pa.x, y: this._pa.y });
            } else {
                screen.push(null); // filled in below if edge crosses near plane
            }
        }
        if (!anyIn) return false;
        // patch holes: if a pt is behind the camera but its neighbour is in
        // front, clip the edge at the near plane and use that point.
        for (let i = 0; i < n; i++) {
            if (screen[i]) continue;
            const prev = screen[(i - 1 + n) % n], next = screen[(i + 1) % n];
            if (prev && next) continue;             // both neighbours visible: skip (rare)
            cam.toView(pts[i], this._va);
            if (this._va.z > NEAR) {
                cam.project(this._va, this._pa);
                screen[i] = { x: this._pa.x, y: this._pa.y };
            }
        }
        // worst-case guard: drop points still null (fully-behind edges)
        const clean: Vec2[] = [];
        // the `if` on this line skips the null holes, so the push never sees one
        for (let i = 0; i < n; i++) if (screen[i]) clean.push(screen[i]!);
        if (clean.length < 3) return false;
        // depth cue from the frontmost point
        let zmin = Infinity;
        for (let i = 0; i < n; i++) {
            cam.toView(pts[i], this._va);
            if (this._va.z > NEAR && this._va.z < zmin) zmin = this._va.z;
        }
        const alpha = Math.max(0.25, cam.fade(zmin)) * strokeFade;
        this.sil.fillStyle(BG, 1);
        // fillPoints() is declared with Phaser.Math.Vector2[] but only reads x/y;
        // the scratch holds plain { x, y } points
        this.sil.fillPoints(clean as Phaser.Math.Vector2[], true);
        this.sil.lineStyle(2, strokeColor, alpha);
        for (let i = 0; i < clean.length; i++) {
            const p = clean[i], q = clean[(i + 1) % clean.length];
            this.sil.lineBetween(p.x, p.y, q.x, q.y);
            this.lineCount++;
        }
        return true;
    }

    /** A filled square dot on the dynamic layer. */
    dot(x: number, y: number, size = 2, color = 0x00ffcc, alpha = 1): void {
        const g = this.dyn;
        g.fillStyle(color, alpha);
        g.fillRect(x - size / 2, y - size / 2, size, size);
    }
}

export { BUCKETS, BG };

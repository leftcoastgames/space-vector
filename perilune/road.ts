// PeriLune - Road / Terrain Module (world space)
// Column heightmap ring buffer. Sand slumps to its repose angle; glass holds
// steep faces. Blasts vitrify what they touch, shockwaves only scatter sand.
import type { PeriluneScene } from './perilune.js';

/** One vertex of the rendered road polygon (screen space). */
interface Pt {
    x: number;
    y: number;
}

/** Zone hash: `fz` is the per-zone random value in [0, 1), `zx` the offset inside the zone. */
interface ZoneInfo {
    fz: number;
    zx: number;
}

/** The ramp zone that covers a column: its zone index and the offset inside it. */
interface RampCovering {
    R: number;
    zx: number;
}

/** Shape of one ramp: crest height above the base and its three spans in columns. */
interface RampGeom {
    H: number;
    rise: number;
    face: number;
    span: number;
}

export const ROAD_BASE = 470;      // nominal surface y (screen coords)
export const ROAD_BOTTOM = 540;    // solid down to bottom of screen
export const CAP = 2048;           // ring capacity in world px
export const SAND_REPOSE = 1.55;   // max px drop per column (~57 deg) before sand flows
export const NOISE_K = 1.0;        // terrain chatter dial: scales the small octaves

/** The ground: one height column per world pixel in a ring buffer, sand or glass. */
export class Road {
    declare scene: PeriluneScene;
    declare originCol: number;
    declare genX: number;
    declare h: Float32Array;
    declare mat: Uint8Array;
    declare seed: number;
    declare flowClock: number;
    declare lastRampZone: number;
    declare zoneRamp: Map<number, boolean>;
    declare gfx: Phaser.GameObjects.Graphics;
    declare glassGfx: Phaser.GameObjects.Graphics;

    private baseY: number;    // nominal surface y — LOW on screen except ramps
    private viewH: number;    // solid fill down to here

    constructor(scene: PeriluneScene) {
        this.viewH = scene.H;
        this.baseY = Math.round(this.viewH * 0.87);
        // 87% down the view (470 at the old 540; 626 at 720) — the 4:3 band
        // above it is open sky the enemies own
        this.scene = scene;
        this.originCol = -256;             // world x of ring index 0 (never changes)
        this.genX = this.originCol;        // columns generated up to here
        this.h = new Float32Array(CAP);    // surface y per column
        this.mat = new Uint8Array(CAP);    // 0 = sand, 1 = glass
        this.seed = Math.random() * 1000;
        this.flowClock = Math.random();    // stochastic slump pacing
        this.lastRampZone = -99;           // ramp spacing enforcement (see isRampZone)
        this.zoneRamp = new Map();         // cached per-zone ramp verdict
        this.ensure(this.originCol + 1700);
        this.gfx = scene.add.graphics().setDepth(1);
        this.glassGfx = scene.add.graphics().setDepth(2);
    }

    /** Ring index of the column holding world x. */
    idx(wx: number): number {
        let i = (Math.floor(wx) - this.originCol) % CAP;
        if (i < 0) i += CAP;
        return i;
    }

    // Valid = generated and not yet overwritten by the ring
    valid(wx: number): boolean {
        return wx < this.genX && wx > this.genX - CAP;
    }

    /** Generates every column up to `upToX`. */
    ensure(upToX: number): void {
        while (this.genX < upToX) {
            let x = this.genX;
            let i = this.idx(x);
            this.h[i] = this.genHeight(x);
            this.mat[i] = this.genMat(x);
            this.genX++;
        }
    }

    zoneInfo(x: number): ZoneInfo {
        let zone = Math.floor(x / 700);
        let h1 = Math.sin(zone * 127.1 + this.seed) * 43758.5453;
        return { fz: h1 - Math.floor(h1), zx: x - zone * 700 };
    }

    // Ramp decision is stateful: zones generate strictly left-to-right in
    // ensure(), so lastRampZone enforces a minimum spacing between ramps —
    // 5 zones (3500 px) apart, and never before zone 4 (2800 px): ramps are
    // rare bonus jumps, and the game start is always ramp-free.
    isRampZone(zone: number): boolean {
        // present: has(zone) was just checked, and every miss below stores a verdict before returning
        if (this.zoneRamp.has(zone)) return this.zoneRamp.get(zone)!;
        let fz = this.zoneInfo(zone * 700).fz;
        let ok = zone >= 4 && fz < 0.35 && zone - this.lastRampZone >= 5;
        this.zoneRamp.set(zone, ok);
        if (ok) this.lastRampZone = zone;
        return ok;
    }

    // Resolves which ramp (if any) covers world column x: a ramp's span may
    // reach into the following zone; >=5-zone spacing keeps candidates unique.
    rampCovering(x: number): RampCovering | null {
        let zone = Math.floor(x / 700);
        for (let R = zone; R >= zone - 1; R--) {
            if (!this.isRampZone(R)) continue;
            let zx = x - R * 700;
            if (zx >= 0 && zx < 1050) return { R, zx };
        }
        return null;
    }

    // Ramp geometry: two power curves, one zone of concave rise + half a
    // zone of convex trailing edge. No kicker, no blend, no smoothstep —
    // just clean math the player can read at speed.
    rampGeom(z: ZoneInfo): RampGeom {
        let H = 150 + z.fz * 40;           // crest: 150..164 px above base
        return { H, rise: 700, face: 350, span: 1050 };
    }

    // Ramp height at local column zx (0..1050). Leading edge: H·t^1.8 over
    // 700 cols (concave, launches). Trailing edge: H·(1−t)^1.8 over 350 cols
    // (convex, eases down).
    rampHeight(zx: number, H: number): number {
        if (zx < 700) {
            let t = zx / 700;
            return H * Math.pow(t, 2.5);
        }
        if (zx < 1050) {
            let t = (zx - 700) / 350;
            return H * (1 - Math.pow(t, 1.8));
        }
        return 0;
    }

    /** Procedural height of a column before any gameplay changed it. */
    genHeight(x: number): number {
        let s = this.seed;
        let covering = this.rampCovering(x);
        // ramp columns carry reduced chatter so the ramp shape dominates
        const nk = covering ? NOISE_K * 0.35 : NOISE_K;
        let h1 = Math.sin(x * 91.7 + s * 6.1) * 43758.5453;
        let noise =
            Math.sin(x * 0.004 + s) * 14
            + Math.sin(x * 0.011 + s * 2.7) * 8
            + Math.sin(x * 0.027 + s * 1.3) * 4
            + (Math.sin(x * 0.055 + s * 3.1) * 2.4
             + Math.sin(x * 0.093 + s * 4.4) * 1.3
             + Math.sin(x * 0.157 + s * 5.2) * 0.7)
            + ((h1 - Math.floor(h1)) * 2 - 1) * 0.7;
        let base = this.baseY + noise * nk;
        let z = this.zoneInfo(x);
        let ramp = 0;
        if (covering) {
            let g = this.rampGeom(this.zoneInfo(covering.R * 700));
            ramp = this.rampHeight(covering.zx, g.H);
            base -= ramp;
        }
        // Landing zone / on-ramp: suppress craters and hills immediately
        // after a ramp zone — the ground stays low for clean landings
        if (covering || this.zoneRamp.get(Math.floor(x / 700) - 1) === true) {
            return Phaser.Math.Clamp(base, this.viewH * 0.55, this.viewH - 10);
        }
        if (z.fz < 0.55) {
            // Ancient crater, long since slumped smooth
            let d = Math.abs(z.zx - 350);
            if (d < 70) base += (22 + z.fz * 20) * (1 - (d / 70) * (d / 70));
        } else if (z.fz < 0.7) {
            base -= Math.sin((z.zx / 700) * Math.PI) * 30;
        }
        return Phaser.Math.Clamp(base, this.viewH * 0.55, this.viewH - 10);
    }

    surfaceY(wx: number): number {
        let x0 = Math.floor(wx);
        let f = wx - x0;
        let a = this.h[this.idx(x0)];
        let b = this.h[this.idx(x0 + 1)];
        return a + (b - a) * f;
    }

    // Seat a rock: dig the heightmap down to the rock's buried bottom contour
    // across its footprint — the sand it occludes on spawn is replaced by
    // rock. Sand columns only; glass refuses. The slump CA then relaxes the
    // notch shoulders naturally over the following seconds.
    embedRock(wx: number, cy: number, r: number): void {
        const k0 = Math.floor(wx - r) - this.originCol;
        const k1 = Math.floor(wx + r) - this.originCol;
        for (let k = k0; k <= k1; k++) {
            const i = ((k % CAP) + CAP) % CAP;
            if (this.mat[i] !== 0) continue;
            const dx = (this.originCol + k + 0.5) - wx;
            if (Math.abs(dx) >= r) continue;
            const bottom = cy + Math.sqrt(r * r - dx * dx);
            if (this.h[i] < bottom) this.h[i] = bottom;
        }
    }

    slopeAt(wx: number): number {
        let d = 6;
        let y0 = this.surfaceY(wx - d);
        let y1 = this.surfaceY(wx + d);
        return Math.atan2(y1 - y0, 2 * d);
    }

    // Find a suitably flat window ahead of fromX to drop the lander over:
    // low variance, gentle slope, no glass. Falls back to fromX.
    findFlatSpot(fromX: number, w: number = 150): number {
        let x0 = Math.max(fromX, this.genX - 2048 + w + 10);
        for (let x = x0; x < fromX + 2200; x += 10) {
            if (!this.valid(x) || !this.valid(x + w)) continue;
            // Pads stay clear of ramp zones (and their approaches)
            let nearRamp = false;
            for (let z = Math.floor((x - 900) / 700); z <= Math.floor((x + w + 900) / 700); z++) {
                if (this.zoneRamp.get(z) === true) { nearRamp = true; break; }
            }
            if (nearRamp) continue;
            let min = 1e9, max = -1e9, ok = true;
            for (let i = 0; i <= w; i += 5) {
                let xi = x + i;
                if (this.mat[this.idx(xi)] === 1) { ok = false; break; }
                let y = this.h[this.idx(xi)];
                if (y < min) min = y;
                if (y > max) max = y;
            }
            if (ok && max - min < 7) return x;
        }
        return x0;
    }

    // One blast = one bowl. Every column inside the radius is pushed to the
    // blast circle's bottom regardless of material — glass protects against
    // slump, never against a fresh blast. Material is set by blast type on
    // every carved column, so the fused-glass span always matches the carve.
    // vitrify=false (rock-shatter seats) exposes fresh sand instead.
    carve(cx: number, cy: number, r: number, vitrify: boolean): void {
        let x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
        for (let x = x0; x <= x1; x++) {
            if (!this.valid(x)) continue;
            let dx = x - cx;
            let dy2 = r * r - dx * dx;
            if (dy2 <= 0) continue;
            let dy = Math.sqrt(dy2);
            if (cy - dy >= this.viewH) continue;   // blast entirely below the floor
            let blastBot = cy + dy;
            let i = this.idx(x);
            if (this.h[i] < blastBot && this.h[i] < this.viewH - 5) {
                let nh = Math.min(Math.max(this.h[i], blastBot), ROAD_BOTTOM - 5);
                if (nh > this.h[i] + 0.5) {
                    this.h[i] = nh;
                    this.mat[i] = vitrify ? 1 : 0;
                }
            }
        }
    }

    // Tires grind regolith: lower the surface under a wheel by px. Sand only
    // — glass shrugs off tires. Center column takes the full bite, neighbors
    // half of it, so furrows stay smooth enough for surfaceY. Returns the px
    // actually destroyed (drives the mote/hiss accounting).
    mill(wx: number, px: number): number {
        let cx = Math.floor(wx);
        if (!this.valid(cx) || this.mat[this.idx(cx)] === 1) return 0;
        let milled = 0;
        for (let off = -1; off <= 1; off++) {
            let x = cx + off;
            if (!this.valid(x)) continue;
            let i = this.idx(x);
            if (this.mat[i] === 1) continue;
            let take = (off === 0 ? px : px * 0.5);
            let nh = Math.min(this.h[i] + take, ROAD_BOTTOM - 5);
            let m = nh - this.h[i];
            if (m > 0) { this.h[i] = nh; milled += m; }
        }
        return milled;
    }

    // Trailing edge is pre-vitrified: the 350-col convex drop exceeds repose
    genMat(x: number): number {
        let covering = this.rampCovering(x);
        if (covering) {
            if (covering.zx >= 700) return 1;
        }
        return 0;
    }

    // Slump: sand flows downhill at the repose angle — but only between two
    // SAND columns. Glass is immovable CA state: it never flows, and it can
    // never accrete, so ramp faces and blast rims hold their exact shape
    // forever (a glass wall beside lower ground does NOT grow a pillar).
    slump(camX: number, W: number): void {
        this.flowClock += 0.35;
        if (this.flowClock < 1) return;
        this.flowClock -= 1;
        let x0 = Math.floor(camX) + 2, x1 = Math.floor(camX + W) - 2;
        for (let x = x0; x < x1; x++) {
            let i = this.idx(x), j = this.idx(x + 1);
            let dh = this.h[j] - this.h[i]; // positive: j sits lower
            if (dh > SAND_REPOSE) {
                if (this.mat[i] === 0 && this.mat[j] === 0) { this.h[i] += 1; this.h[j] -= 1; }
            } else if (dh < -SAND_REPOSE) {
                if (this.mat[i] === 0 && this.mat[j] === 0) { this.h[j] += 1; this.h[i] -= 1; }
            }
        }
    }

    update(camX: number, W: number): void {
        this.ensure(camX + W + 420);
        this.slump(camX, W);
    }

    render(camX: number, W: number, H: number): void {
        let g = this.gfx;
        g.clear();
        this.glassGfx.clear();

        // Solid regolith body. fillPoints is the confirmed fill API in this
        // Phaser build — beginPath/fillPath silently no-ops in its Graphics
        g.fillStyle(0xe8edf5, 1);
        const pts: Pt[] = [{ x: 0, y: H }];
        for (let x = 0; x <= W; x += 4) pts.push({ x, y: this.surfaceY(camX + x) });
        pts.push({ x: W, y: H });
        // plain { x, y } vertices: fillPoints() is declared for Vector2[] but reads only x/y
        g.fillPoints(pts as Phaser.Math.Vector2[], true);

        // Crisp surface line as explicit segments (lineBetween confirmed)
        g.lineStyle(2, 0xffffff, 1);
        let px = 0, py = this.surfaceY(camX);
        for (let x = 4; x <= W; x += 4) {
            const y = this.surfaceY(camX + x);
            g.lineBetween(px, py, x, y);
            px = x; py = y;
        }

        // Glass: one band per vitrified column at that column's own height,
        // plus a connector to the previous glass column so steep faces render
        // as continuous vitrified walls instead of dot-staircases.
        let gg = this.glassGfx;
        let prevGlassX = -2, prevGlassY = 0;
        for (let x = 0; x <= W; x++) {
            let wx = Math.floor(camX) + x;
            let isGlass = false, y = 0;
            if (wx >= 0 && this.valid(wx)) {
                isGlass = this.mat[this.idx(wx)] === 1;
                y = this.h[this.idx(wx)];
            }
            if (isGlass) {
                gg.fillStyle(0x9fdcff, 0.95);
                gg.fillRect(x, y - 1, 1, 3);
                gg.fillStyle(0x9fdcff, 0.35);
                gg.fillRect(x, y + 2, 1, 4);
                if (prevGlassX === x - 1) {
                    const gap = Math.abs(y - prevGlassY);
                    if (gap > 2) {
                        gg.fillStyle(0x9fdcff, 0.8);
                        gg.fillRect(x - 1, Math.min(y, prevGlassY) - 1, 1, gap + 3);
                    }
                }
                prevGlassX = x;
                prevGlassY = y;
            } else {
                prevGlassX = -2;
            }
        }
    }
}

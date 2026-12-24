/**
 * bodies — the rigid bodies: body-local occupancy grids (0 empty, 1-4 rock density, 8 platinum).
 * Produces: RigidBody (cells, faults, platinum pieces, contours, torus wrap), the split/fragment builders and the asteroid/mote/ship factories.
 * Consumes: the perf instruments, the scene's body list, the WORLD/WORLD_Y torus periods.
 */
// Every physical object is a body-local occupancy grid: each cell holds a
// density value. 0 empty, 1..4 rock (brightness = density), 8 = platinum.
// Bodies move/rotate as rigid aggregates about their center of mass;
// crushing raises cell density, explosions destroy cells.

import { PERF_ON, perfAdd } from './perf.js';
import type { CollisteroidsScene } from './collisteroids.js';

export const PGM_VAL = 8;
export const PGM_GRAMS = 4;

export const ROCK_RGB = { 1: [110, 110, 119], 2: [156, 156, 165], 3: [196, 196, 204], 4: [233, 233, 239] };
export const PGM_RGB = [255, 136, 0];

export const TETROMINOES = [
    [[0, 0], [1, 0], [2, 0], [3, 0]],
    [[0, 0], [1, 0], [0, 1], [1, 1]],
    [[0, 0], [1, 0], [2, 0], [1, 1]],
    [[1, 0], [2, 0], [0, 1], [1, 1]],
    [[0, 0], [1, 0], [1, 1], [2, 1]],
    [[0, 0], [0, 1], [1, 1], [2, 1]],
    [[2, 0], [0, 1], [1, 1], [2, 1]]
];

/** A point or offset, in grid or world units. */
interface Vec {
    x: number;
    y: number;
}

/** Endpoints of a weakness line, in body-local grid coordinates. */
interface FaultLine {
    ax: number;
    ay: number;
    bx: number;
    by: number;
}

/** Local endpoints of a fault, as memoized by RigidBody.faultEdgePoints(). */
type FaultEdgePair = [Vec, Vec];

/** A weakness line through a body, with its strength and whether it has given way. */
interface Fault extends FaultLine {
    strength: number;
    failed: boolean;
    // Memo of faultEdgePoints(): absent until that method's first call for the fault
    _epVer?: number;
    _epLocal?: FaultEdgePair;
}

/** A platinum tetromino embedded in a body (body-local grid coordinates). */
interface PgmPiece {
    id: number;
    cells: Vec[];
    exposed: boolean;
}

/** An occupied grid cell with its density value, as collected for a split or fragment. */
interface CellRec {
    gx: number;
    gy: number;
    v: number;
}

/** A grid cell address, as picked by a split's fresh-face search. */
interface GridPt {
    gx: number;
    gy: number;
}

/** Grid-space bounds of the occupied cells, as written by _recompute(). */
interface Bbox {
    minx: number;
    miny: number;
    maxx: number;
    maxy: number;
}

/** Closed outline loops in body-local coordinates: outer boundaries and holes. */
interface Contours {
    outers: Vec[][];
    holes: Vec[][];
}

/** World-space spawn data for a platinum piece that a split set free. */
interface FreedPgm {
    x: number;
    y: number;
    cells: Vec[];
    vx: number;
    vy: number;
    av: number;
}

/** What splitBody() returns: the two children and the platinum pieces it freed. */
interface SplitResult {
    children: [RigidBody, RigidBody];
    freedData: FreedPgm[];
}

let BODY_ID = 1;
export const WORLD = 800;        // torus x-period (4:3 field: 800 wide)
export const WORLD_Y = 600;      // torus y-period (600 tall)

// Douglas-Peucker for an open polyline (endpoints always kept).
// eps is in grid units; comparisons use squared distances.
/** Douglas-Peucker for an open polyline (endpoints always kept); eps in grid units. */
function dpChain(pts: Vec[], eps: number): Vec[] {
    const n = pts.length;
    if (n <= 2) return pts;
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
        // guarded by the loop condition: the stack is never empty here
        const seg = stack.pop()!;
        const i0 = seg[0], i1 = seg[1];
        if (i1 - i0 < 2) continue;
        const ax = pts[i0].x, ay = pts[i0].y;
        const dx = pts[i1].x - ax, dy = pts[i1].y - ay;
        const len2 = dx * dx + dy * dy;
        let mi = -1, md = -1;
        for (let i = i0 + 1; i < i1; i++) {
            const px = pts[i].x - ax, py = pts[i].y - ay;
            const d = len2 === 0
                ? px * px + py * py
                : (px * dy - py * dx) * (px * dy - py * dx) / len2;   // perp dist²
            if (d > md) { md = d; mi = i; }
        }
        if (md > eps * eps) {
            keep[mi] = 1;
            stack.push([i0, mi], [mi, i1]);
        }
    }
    const out: Vec[] = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
    return out;
}

// closed-loop variant: anchor at vertex 0 and its farthest vertex, simplify
// both halves. Collapses 1px damage staircases into clean diagonals —
// a 1.5px stroke on a 1px staircase painted solid white bands otherwise.
/** The closed-loop variant: anchors at vertex 0 + its farthest vertex and simplifies both halves (damage staircases become diagonals). */
function dpLoop(pts: Vec[], eps: number): Vec[] {
    const n = pts.length;
    if (n <= 4) return pts;
    let far = 1, fd = -1;
    for (let i = 1; i < n; i++) {
        const dx = pts[i].x - pts[0].x, dy = pts[i].y - pts[0].y;
        const d = dx * dx + dy * dy;
        if (d > fd) { fd = d; far = i; }
    }
    const s1 = dpChain(pts.slice(0, far + 1), eps);
    const s2 = dpChain(pts.slice(far).concat([pts[0]]), eps);
    s2.shift();          // duplicate far anchor
    s2.pop();            // trailing start point: the loop closes implicitly
    const out = s1.concat(s2);
    return out.length > 2 ? out : pts;
}

/** Distance from a point to a segment. */
function distToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    let dx = bx - ax, dy = by - ay;
    let len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - ax, py - ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** One physical object: a density grid moving rigidly about its center of mass on the field torus. */
export class RigidBody {
    declare scene: CollisteroidsScene;
    declare id: number;
    declare gw: number;
    declare gh: number;
    declare cells: Uint8Array;
    declare rockCount: number;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare angle: number;
    declare av: number;
    declare isShip: boolean;
    declare materialDensity: number;      // mass multiplier per occupied cell
    declare destroyed: boolean;
    declare massDirty: boolean;
    declare exposureDirty: boolean;
    declare faults: Fault[];              // {ax,ay,bx,by,strength,failed}
    declare pgms: PgmPiece[];             // {id, cells:[{x,y}], exposed}
    declare revealed: boolean;            // ping ghost memory
    declare flash: number;                // ping flash timer
    declare comLocal: Vec;
    declare mass: number;
    declare inertia: number;
    declare boundR: number;
    declare pgmId: number;
    // single torus: everything wraps at the visible screen edge; ghost
    // rendering makes the wrap unobservable
    declare period: number;       // x-period
    declare periodY: number;      // y-period
    declare wrapMin: number;
    declare wrapMax: number;
    declare wrapMinY: number;
    declare wrapMaxY: number;
    declare revealT: number;              // fault-reveal fade timer (seconds)
    declare shapeVersion: number;         // bumped on any cell mutation (solver silhouette cache)
    // Fields that other modules add to a body at runtime (so never initialized here):
    /** Barrel pips of the player's hull, set by makeShip(); never read. */
    declare barrelCells: Vec[];
    /** Set to false on every body by PingSystem.tryPing() before it is read. */
    declare pingPassed: boolean;
    /** Set by ping.js while a body's ping flash is up; never read. */
    declare _pgmShown: boolean;
    /** Set by physics.js on a body whose cells an explosion vaporized; absent otherwise. */
    declare blastHit: boolean | undefined;
    /** Cached by _buildContours(); absent until that method's first call. */
    declare _contours: Contours | undefined;
    /** Stamped right before _contours, and only read while _contours exists. */
    declare _contourVersion: number;
    /** Written by _recompute(); never read. */
    declare bbox: Bbox;

    constructor(scene: CollisteroidsScene, gw: number, gh: number, x: number, y: number) {
        this.scene = scene;
        this.id = BODY_ID++;
        this.gw = gw; this.gh = gh;
        this.cells = new Uint8Array(gw * gh);
        this.rockCount = 0;
        this.x = x; this.y = y;
        this.vx = 0; this.vy = 0;
        this.angle = 0; this.av = 0;
        this.isShip = false;
        this.materialDensity = 1;      // mass multiplier per occupied cell
        this.destroyed = false;
        this.massDirty = true;
        this.exposureDirty = true;
        this.faults = [];              // {ax,ay,bx,by,strength,failed}
        this.pgms = [];                // {id, cells:[{x,y}], exposed}
        this.revealed = false;         // ping ghost memory
        this.flash = 0;                // ping flash timer
        this.comLocal = { x: gw / 2, y: gh / 2 };
        this.mass = 1; this.inertia = 1; this.boundR = Math.hypot(gw, gh) / 2;
        this.pgmId = 1;
        // single torus: everything wraps at the visible screen edge; ghost
        // rendering makes the wrap unobservable
        this.period = WORLD;
        this.periodY = WORLD_Y;
        this.wrapMin = 0;
        this.wrapMax = WORLD;
        this.wrapMinY = 0;
        this.wrapMaxY = WORLD_Y;
        this.revealT = 0;              // fault-reveal fade timer (seconds)
        this.shapeVersion = 1;         // bumped on any cell mutation (solver silhouette cache)
    }

    idx(gx: number, gy: number): number { return gy * this.gw + gx; }
    /** The density at (gx, gy); 0 outside the grid. */
    cell(gx: number, gy: number): number {
        if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) return 0;
        return this.cells[gy * this.gw + gx];
    }
    /** Writes a cell, maintaining rockCount and bumping the shape version. */
    setCell(gx: number, gy: number, v: number): void {
        if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) return;
        let old = this.cells[gy * this.gw + gx];
        if (old === v) return;
        this.cells[gy * this.gw + gx] = v;
        if (old && old !== PGM_VAL) this.rockCount--;
        if (v && v !== PGM_VAL) this.rockCount++;
        this.massDirty = true; this.exposureDirty = true;
        this.shapeVersion++;
    }
    cellMass(v: number): number { return v === PGM_VAL ? 4 : v; }

    forEachCell(fn: (gx: number, gy: number, v: number) => void): void {
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                let v = this.cells[gy * this.gw + gx];
                if (v) fn(gx, gy, v);
            }
        }
    }

    /** Ghost offsets for a body straddling the torus seam ([0,0] first) — one table for every seam-ghost renderer. */
    seamGhosts(): [number, number][] {
        const ox = this.x < this.wrapMin + this.boundR ? this.period : (this.x > this.wrapMax - this.boundR ? -this.period : 0);
        const oy = this.y < this.wrapMinY + this.boundR ? this.periodY : (this.y > this.wrapMaxY - this.boundR ? -this.periodY : 0);
        const offs: [number, number][] = [[0, 0]];
        if (ox) offs.push([ox, 0]);
        if (oy) offs.push([0, oy]);
        if (ox && oy) offs.push([ox, oy]);
        return offs;
    }


    /** Recomputes mass/COM/inertia/bounds (perf-instrumented). */
    recompute(): void {
        if (!PERF_ON) return this._recompute();
        const t0 = performance.now();
        this._recompute();
        perfAdd('recompute', performance.now() - t0);
    }
    /** The recompute body: mass, rockCount, center of mass, inertia, bbox and bound radius. */
    _recompute(): void {
        this.massDirty = false;
        let m = 0, sx = 0, sy = 0;
        let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                let v = this.cells[gy * this.gw + gx];
                if (!v) continue;
                let cm = this.cellMass(v) * this.materialDensity;
                m += cm; sx += gx * cm; sy += gy * cm;
                if (gx < minx) minx = gx; if (gx > maxx) maxx = gx;
                if (gy < miny) miny = gy; if (gy > maxy) maxy = gy;
            }
        }
        // fully drained: destroy properly so outline.js's sweep reclaims the
        // vector Graphics. Flagging destroyed alone once orphaned a
        // motionless baked "ghost rock" in the display list.
        if (m <= 0) { this.destroy(); return; }
        this.mass = m;
        this.rockCount = 0;
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                let v = this.cells[gy * this.gw + gx];
                if (v && v !== PGM_VAL) this.rockCount++;
            }
        }
        this.comLocal = { x: sx / m, y: sy / m };
        let I = 0;
        const cx = this.comLocal.x, cy = this.comLocal.y;
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                let v = this.cells[gy * this.gw + gx];
                if (!v) continue;
                let cm = this.cellMass(v) * this.materialDensity;
                let dx = gx - cx, dy = gy - cy;
                I += cm * (dx * dx + dy * dy + 1 / 12);
            }
        }
        this.inertia = Math.max(I, m * 2);
        this.bbox = { minx, miny, maxx, maxy };
        this.boundR = 0.5 * Math.hypot(maxx - minx, maxy - miny) + 1;
    }

    // world<->local transforms (local coords are cell centers at integer positions)
    /** Local (cell centers) -> world, about the COM. */
    l2w(lx: number, ly: number): Vec {
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        const dx = lx - this.comLocal.x, dy = ly - this.comLocal.y;
        return { x: this.x + dx * c - dy * s, y: this.y + dx * s + dy * c };
    }
    /** World -> local. */
    w2l(wx: number, wy: number): Vec {
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        const dx = wx - this.x, dy = wy - this.y;
        return { x: this.comLocal.x + dx * c + dy * s, y: this.comLocal.y - dx * s + dy * c };
    }
    /** The density under a world point, testing ghost offsets near the seams. */
    cellAtWorld(wx: number, wy: number): number {
        let v = this._cat(wx, wy);
        if (v) return v;
        // bodies wrap the field: also test ghost offsets when near a seam
        // (margin is boundR — any cell can reach across the seam, not just
        // the center point)
        if (this.x < this.wrapMin + this.boundR || this.x > this.wrapMax - this.boundR ||
            this.y < this.wrapMinY + this.boundR || this.y > this.wrapMaxY - this.boundR) {
            v = this._cat(wx + this.period, wy) || this._cat(wx - this.period, wy) ||
                this._cat(wx, wy + this.periodY) || this._cat(wx, wy - this.periodY);
        }
        return v;
    }
    /** The cell lookup at one offset (no ghosts). */
    _cat(wx: number, wy: number): number {
        let l = this.w2l(wx, wy);
        return this.cell(Math.round(l.x), Math.round(l.y));
    }

    /** The velocity of the body material at a world point (linear + rotational). */
    velAt(wx: number, wy: number): Vec {
        let rx = wx - this.x, ry = wy - this.y;
        return { x: this.vx - this.av * ry, y: this.vy + this.av * rx };
    }
    /** Applies a linear + angular impulse at a world point. */
    applyImpulse(ix: number, iy: number, atX: number, atY: number): void {
        this.vx += ix / this.mass; this.vy += iy / this.mass;
        let rx = atX - this.x, ry = atY - this.y;
        this.av += (rx * iy - ry * ix) / this.inertia;
    }

    // ---- faults ----
    /** The cross-product side of a local point against a fault line. */
    faultSide(f: Fault, lx: number, ly: number): number {
        return (f.bx - f.ax) * (ly - f.ay) - (f.by - f.ay) * (lx - f.ax);
    }
    /** A fault's unit normal, rotated to world. */
    faultNormalWorld(f: Fault): Vec {
        let dx = f.bx - f.ax, dy = f.by - f.ay;
        let len = Math.hypot(dx, dy) || 1;
        let nx = -dy / len, ny = dx / len;                     // local normal
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        return { x: nx * c - ny * s, y: nx * s + ny * c };     // world normal
    }

    /** A fault extended edge-to-edge (world endpoints), memoized per shapeVersion. */
    faultEdgePoints(f: Fault): FaultEdgePair {
        if (f._epVer !== this.shapeVersion) {
            let dx = f.bx - f.ax, dy = f.by - f.ay;
            let len = Math.hypot(dx, dy) || 1;
            let ux = dx / len, uy = dy / len;
            let mx = (f.ax + f.bx) / 2, my = (f.ay + f.by) / 2;
            let march = (sxn: number, syn: number): Vec => {
                let x = mx, y = my;
                for (let i = 0; i < 200; i++) {
                    let nx = x + sxn, ny = y + syn;
                    if (!this.cell(Math.round(nx), Math.round(ny))) break;
                    x = nx; y = ny;
                }
                return { x, y };
            };
            let a = march(-ux, -uy), b = march(ux, uy);
            f._epLocal = [a, b];   // local endpoints: re-transformed per call
            f._epVer = this.shapeVersion;
        }
        // memo invariant: _epLocal is stamped together with _epVer, so it is set
        // here whenever the version test above held (or was just refreshed)
        const [a, b] = f._epLocal!;
        return [this.l2w(a.x, a.y), this.l2w(b.x, b.y)];
    }

    /** Re-tags which platinum pieces are exposed (perf-instrumented). */
    computeExposure(): void {
        if (!PERF_ON) return this._computeExposure();
        const t0 = performance.now();
        this._computeExposure();
        perfAdd('exposure', performance.now() - t0);
    }
    /** The exposure body: a piece is exposed when any neighbor cell is empty. */
    _computeExposure(): void {
        this.exposureDirty = false;
        for (let p of this.pgms) {
            let exposed = false;
            for (let c of p.cells) {
                if (!this.cell(c.x + 1, c.y) || !this.cell(c.x - 1, c.y) ||
                    !this.cell(c.x, c.y + 1) || !this.cell(c.x, c.y - 1)) { exposed = true; break; }
            }
            p.exposed = exposed;
        }
    }

    /** Clears a piece's cells and removes it from the list. */
    removePgm(piece: PgmPiece): void {
        for (let c of piece.cells) this.setCell(c.x, c.y, 0);
        let i = this.pgms.indexOf(piece);
        if (i >= 0) this.pgms.splice(i, 1);
    }

    rockCellCount(): number { return this.rockCount; }
    hasPgm(): boolean { return this.pgms.length > 0; }
    /** The grams of platinum with at least one live cell (husks never count). */
    pgmGrams(): number {
        let grams = 0;
        for (let p of this.pgms) {
            for (let c of p.cells) {
                if (this.cell(c.x, c.y) === PGM_VAL) { grams += PGM_GRAMS; break; }
            }
        }
        return grams;
    }

    /** The cached boundary loops (outers + holes), rebuilt only when shapeVersion changes. */
    computeContours(): Contours {
        if (this._contours && this._contourVersion === this.shapeVersion) return this._contours;
        if (!PERF_ON) return this._buildContours();
        const t0 = performance.now();
        const c = this._buildContours();
        perfAdd('contours', performance.now() - t0);
        return c;
    }
    /** The contour builder: directed boundary edges chained into winding-classified loops, staircase-simplified. */
    _buildContours(): Contours {
        // Straightforward per-rebuild trace: collect directed boundary edges
        // into a Map keyed by packed start corner (two edges CAN share a
        // start corner where two filled regions touch diagonally), then
        // chain them into loops. Runs only on shape changes (budgeted
        // upstream by outline.js), so plain objects are fine — no scratch
        // tables to go stale between builds.
        // Corner keys use doubled coordinates +2: key = j2 * S + i2 with
        // S = 2*gw + 8, so every key is unique and decode is exact.
        const S = this.gw * 2 + 8;
        const filled = (gx: number, gy: number) => gx >= 0 && gy >= 0 && gx < this.gw && gy < this.gh && this.cells[gy * this.gw + gx] !== 0;
        const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
        const outEdges = new Map<number, number[]>();   // packed corner -> [packed edge]
        const emit = (i2: number, j2: number, dir: number): void => {
            const k = j2 * S + i2;
            let list = outEdges.get(k);
            if (!list) outEdges.set(k, list = []);
            // packed edge = startCorner * 4 + dir; adjacent corners sit TWO
            // key units apart (odd lattice)
            list.push(k * 4 + dir);
        };
        // Filled region kept on the right of travel (screen coords, +y down):
        // outer loops trace clockwise (positive shoelace area), holes
        // counterclockwise (negative). Cell (gx,gy) spans [gx-0.5, gx+0.5]
        // per axis — corners at half-integers, key coords doubled and +2.
        // dirs: 0 = +x (TL->TR), 1 = +y (TR->BR), 2 = -x (BR->BL), 3 = -y (BL->TL)
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                if (!filled(gx, gy)) continue;
                const i2 = 2 * gx + 1, j2 = 2 * gy + 1;   // TL corner key
                if (!filled(gx, gy - 1)) emit(i2, j2, 0);         // top:    TL->TR
                if (!filled(gx + 1, gy)) emit(i2 + 2, j2, 1);     // right:  TR->BR
                if (!filled(gx, gy + 1)) emit(i2 + 2, j2 + 2, 2); // bottom: BR->BL
                if (!filled(gx - 1, gy)) emit(i2, j2 + 2, 3);     // left:   BL->TL
            }
        }
        const loops: Vec[][] = [];
        for (const starts of outEdges.values()) {
            while (starts.length) {
                // guarded by the loop condition: the list is never empty here
                const first = starts.pop()!;
                const pts: Vec[] = [];
                let cur = first, prevDx = 0, prevDy = 0;
                const guard = outEdges.size * 4 + 16;
                for (let n = 0; n <= guard; n++) {
                    const dir = cur & 3;
                    const sk = (cur - dir) / 4;
                    const i2 = sk % S, j2 = (sk - i2) / S;
                    const px = (i2 - 2) / 2, py = (j2 - 2) / 2;
                    const dx = DX[dir], dy = DY[dir];
                    if (!prevDx && !prevDy) pts.push({ x: px, y: py });
                    else if (dx !== prevDx || dy !== prevDy) pts.push({ x: px, y: py });
                    prevDx = dx; prevDy = dy;
                    // next edge out of the end corner: prefer the right turn
                    // (keeps the filled region on the right through pinch
                    // corners where two filled regions touch diagonally),
                    // then straight, then the left turn
                    const ek = sk + 2 * dx + 2 * dy * S;
                    const cand = outEdges.get(ek);
                    let nxt = -1;
                    if (cand && cand.length) {
                        const pref = [(dir + 1) & 3, dir, (dir + 3) & 3];
                        for (let pi = 0; pi < 3 && nxt < 0; pi++) {
                            for (let ci = 0; ci < cand.length; ci++) {
                                if ((cand[ci] & 3) === pref[pi]) {
                                    nxt = cand[ci];
                                    cand.splice(ci, 1);
                                    break;
                                }
                            }
                        }
                    }
                    if (nxt === first || nxt < 0) break;   // cycle closed
                    cur = nxt;
                }
                if (pts.length > 2) {
                    // the walk can start mid-run (any boundary edge): drop the
                    // start point when the same direction continues through it
                    const a = pts[pts.length - 1], b0 = pts[0], c0 = pts[1];
                    if (Math.sign(b0.x - a.x) === Math.sign(c0.x - b0.x) &&
                        Math.sign(b0.y - a.y) === Math.sign(c0.y - b0.y)) pts.shift();
                }
                if (pts.length >= 3) loops.push(pts);
            }
        }
        const outers: Vec[][] = [], holes: Vec[][] = [];
        // render-only simplification: collapse damage staircases (deviation
        // <= eps per vertex) so strokes stay thin lines, not solid bands
        const eps = 0.75;
        for (const pts of loops) {
            let a = 0;
            for (let i = 0; i < pts.length; i++) {
                const p = pts[i], q = pts[(i + 1) % pts.length];
                a += p.x * q.y - q.x * p.y;
            }
            (a > 0 ? outers : holes).push(dpLoop(pts, eps));
        }
        this._contourVersion = this.shapeVersion;
        this._contours = { outers, holes };
        return this._contours;
    }

    /** Marks the body destroyed (outline.js's sweep reclaims its Graphics). */
    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        // vector outlines are owned by outline.js, keyed on body id; its
        // per-frame sweep reclaims the Graphics once the body leaves the list
    }
}
/** Splits a body along a failed fault into two children; seam/hug platinum pops free as motes. */
export function splitBody(scene: CollisteroidsScene, body: RigidBody, fault: Fault): SplitResult | null {
    if (body.rockCellCount() < 40) return null;
    fault.failed = true;
    let sideA: CellRec[] = [], sideB: CellRec[] = [];
    body.forEachCell((gx: number, gy: number, v: number): void => {
        let s = body.faultSide(fault, gx, gy);
        (s >= 0 ? sideA : sideB).push({ gx, gy, v });
    });
    if (sideA.length < 4 || sideB.length < 4) return null;

    // Universal rule: platinum sitting on the split seam pops free as a
    // scoopable mote. That covers pieces straddling the cut AND pieces hugging
    // the failed fault (they're seeded 0.8-1.5 cells off the line). Pieces
    // fully inside one child stay embedded (fresh-face guarantee below).
    let freedPgms: PgmPiece[] = [];
    for (let piece of body.pgms) {
        let first: boolean | null = null, mixed = false, hugs = 0;
        for (let c of piece.cells) {
            let s = body.faultSide(fault, c.x, c.y) >= 0;
            if (first === null) first = s;
            else if (s !== first) { mixed = true; break; }
            if (distToSeg(c.x, c.y, fault.ax, fault.ay, fault.bx, fault.by) < 2.2) hugs++;
        }
        if (mixed || hugs >= 2) freedPgms.push(piece);
    }

    let nWorld = body.faultNormalWorld(fault);

    // world-space pop data for seam-split pieces (doSplit spawns the motes)
    let freedData: FreedPgm[] = freedPgms.map((piece): FreedPgm => {
        let sx = 0, sy = 0;
        for (let c of piece.cells) {
            let w = body.l2w(c.x, c.y);
            sx += w.x; sy += w.y;
        }
        sx /= piece.cells.length; sy /= piece.cells.length;
        let side = body.faultSide(fault, piece.cells[0].x, piece.cells[0].y) >= 0 ? 1 : -1;
        return {
            x: sx, y: sy,
            cells: piece.cells.map(c => ({ x: c.x, y: c.y })),
            vx: body.vx + nWorld.x * side * 26 + (Math.random() - 0.5) * 18,
            vy: body.vy + nWorld.y * side * 26 + (Math.random() - 0.5) * 18,
            av: body.av * 0.8 + (Math.random() - 0.5) * 1.4
        };
    });

    function build(side: CellRec[], pushSign: number): RigidBody {
        let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
        for (let c of side) {
            if (c.gx < minx) minx = c.gx; if (c.gx > maxx) maxx = c.gx;
            if (c.gy < miny) miny = c.gy; if (c.gy > maxy) maxy = c.gy;
        }
        let gw = maxx - minx + 1, gh = maxy - miny + 1;
        let child = new RigidBody(scene, gw, gh, body.x, body.y);
        child.materialDensity = body.materialDensity;
        for (let c of side) child.cells[(c.gy - miny) * gw + (c.gx - minx)] = c.v;
        // inherit faults whose geometry lands in this child
        for (let f of body.faults) {
            if (f === fault || f.failed) continue;
            let mx = (f.ax + f.bx) / 2 - minx, my = (f.ay + f.by) / 2 - miny;
            if (mx >= -3 && my >= -3 && mx <= gw + 3 && my <= gh + 3) {
                child.faults.push({ ax: f.ax - minx, ay: f.ay - miny, bx: f.bx - minx, by: f.by - miny, strength: f.strength, failed: false });
            }
        }
        child.recompute();
        // place child COM at world position of its local COM in parent frame
        let w = body.l2w(child.comLocal.x + minx, child.comLocal.y + miny);
        child.x = w.x; child.y = w.y;
        child.angle = body.angle;
        child.vx = body.vx + nWorld.x * pushSign * 16;
        child.vy = body.vy + nWorld.y * pushSign * 16;
        child.av = body.av * 0.7 + (Math.random() - 0.5) * 0.3;
        child.revealed = body.revealed;
        child.flash = 0.35;
        // a split keeps its faults readable for at least a couple of seconds
        child.revealT = body.revealT > 0 ? Math.max(body.revealT, 2) : 0;
        // inherit PGM pieces on this side (sideA has faultSide >= 0, pushSign +1)
        child.pgmId = body.pgmId;
        for (let piece of body.pgms) {
            if (freedPgms.includes(piece)) continue;
            let c0 = piece.cells[0];
            let onSideA = body.faultSide(fault, c0.x, c0.y) >= 0;
            if (onSideA === (pushSign > 0)) {
                let cells = piece.cells.map(c => ({ x: c.x - minx, y: c.y - miny }));
                child.pgms.push({ id: piece.id, cells, exposed: piece.exposed });
            }
        }
        // fresh-face guarantee: pieces that hugged the failed fault get their
        // cover cell cleared so the vein reads exposed on the new surface
        let fl: FaultLine = { ax: fault.ax - minx, ay: fault.ay - miny, bx: fault.bx - minx, by: fault.by - miny };
        for (let piece of child.pgms) {
            let already = piece.cells.some(c =>
                !child.cell(c.x + 1, c.y) || !child.cell(c.x - 1, c.y) ||
                !child.cell(c.x, c.y + 1) || !child.cell(c.x, c.y - 1));
            if (already) continue;
            let cx = 0, cy = 0;
            for (let c of piece.cells) { cx += c.x; cy += c.y; }
            cx /= piece.cells.length; cy /= piece.cells.length;
            let best: GridPt | null = null, bestD = 1e9;
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    if (!dx && !dy) continue;
                    let gx = Math.round(cx) + dx, gy = Math.round(cy) + dy;
                    let v = child.cell(gx, gy);
                    if (!v || v === PGM_VAL) continue;
                    let d = distToSeg(gx, gy, fl.ax, fl.ay, fl.bx, fl.by);
                    if (d < bestD) { bestD = d; best = { gx, gy }; }
                }
            }
            if (best && bestD < 3.5) child.setCell(best.gx, best.gy, 0);
        }
        return child;
    }

    let a = build(sideA, +1), b = build(sideB, -1);
    // re-tag pgm side assignment cleanly (build's pushSign matches faultSide >= 0 for A)
    for (let piece of freedPgms) body.removePgm(piece);
    body.destroy();
    return { children: [a, b], freedData };
}

/** Builds a real body from an explicit cell list at the parent's transform, inheriting faults (splits + explosions share it). */
export function buildComponentBody(scene: CollisteroidsScene, parent: RigidBody, cells: CellRec[], vx: number, vy: number, av: number): RigidBody {
    let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
    for (let c of cells) {
        if (c.gx < minx) minx = c.gx; if (c.gx > maxx) maxx = c.gx;
        if (c.gy < miny) miny = c.gy; if (c.gy > maxy) maxy = c.gy;
    }
    let gw = maxx - minx + 1, gh = maxy - miny + 1;
    let child = new RigidBody(scene, gw, gh, parent.x, parent.y);
    child.materialDensity = parent.materialDensity;
    for (let c of cells) child.cells[(c.gy - miny) * gw + (c.gx - minx)] = c.v;
    // inherit interior faults whose geometry lands in this child
    for (let f of parent.faults) {
        if (f.failed) continue;
        let mx = (f.ax + f.bx) / 2 - minx, my = (f.ay + f.by) / 2 - miny;
        if (mx >= -3 && my >= -3 && mx <= gw + 3 && my <= gh + 3) {
            child.faults.push({ ax: f.ax - minx, ay: f.ay - miny, bx: f.bx - minx, by: f.by - miny, strength: f.strength, failed: false });
        }
    }
    child.recompute();
    let w = parent.l2w(child.comLocal.x + minx, child.comLocal.y + miny);
    child.x = w.x; child.y = w.y;
    child.angle = parent.angle;
    child.revealed = parent.revealed;
    child.flash = 0.35;
    child.revealT = parent.revealT > 0 ? Math.max(parent.revealT, 2) : 0;
    child.pgmId = parent.pgmId;
    child.vx = vx; child.vy = vy; child.av = av;
    return child;
}

// ---- factories ----

/** An asteroid: a jagged faceted polygon filled at density 1, with fault lines kept inside the blob. */
export function makeAsteroid(scene: CollisteroidsScene, x: number, y: number, R: number, vx: number, vy: number, av: number): RigidBody {
    let gw = Math.ceil(R * 2 + 4), gh = gw;
    let body = new RigidBody(scene, gw, gh, x, y);
    body.vx = vx; body.vy = vy; body.av = av;
    let cx = gw / 2, cy = gh / 2;
    // jagged polygon silhouettes (Asteroids-style): outer rock and inner
    // dense core are both hand-faceted polygons — jittered angles, jittered
    // per-vertex radii, even-odd scanline fill
    const jaggedPoly = (pcx: number, pcy: number, baseR: number, nMin: number, nMax: number): number[][] => {
        const n = nMin + Math.floor(Math.random() * (nMax - nMin + 1));
        const v: number[][] = [];
        for (let i = 0; i < n; i++) {
            const ang = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI * 2 / n) * 0.7;
            const rr = baseR * (0.72 + Math.random() * 0.42);
            v.push([pcx + Math.cos(ang) * rr, pcy + Math.sin(ang) * rr]);
        }
        return v;
    };
    const fillPoly = (verts: number[][], val: number, onlyRock: boolean): void => {
        for (let gy = 0; gy < gh; gy++) {
            const y = gy + 0.5;
            const xs: number[] = [];
            for (let i = 0; i < verts.length; i++) {
                const [x1, y1] = verts[i], [x2, y2] = verts[(i + 1) % verts.length];
                if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
                    xs.push(x1 + (y - y1) * (x2 - x1) / (y2 - y1));
                }
            }
            xs.sort((a, b) => a - b);
            for (let k = 0; k + 1 < xs.length; k += 2) {
                const gx0 = Math.max(0, Math.ceil(xs[k] - 0.5)), gx1 = Math.min(gw - 1, Math.floor(xs[k + 1] - 0.5));
                for (let gx = gx0; gx <= gx1; gx++) {
                    if (onlyRock && body.cells[gy * gw + gx] !== 1) continue;
                    body.cells[gy * gw + gx] = val;
                }
            }
        }
    };
    // single density grade: every generated rock is uniform density 1 —
    // higher densities only ever arise from crush during play (invisible
    // physics; asteroids render as a vector outline, not as density shades)
    fillPoly(jaggedPoly(cx, cy, R, 8, 12), 1, false);
    // fault lines (kept slightly inside the blob)
    let nFaults = Math.max(1, Math.round(R / 17));
    for (let i = 0; i < nFaults; i++) {
        for (let tries = 0; tries < 20; tries++) {
            let ang = Math.random() * Math.PI * 2;
            let dist = Math.random() * R * 0.5;
            let ax = cx + Math.cos(ang) * dist, ay = cy + Math.sin(ang) * dist;
            let dir = Math.random() * Math.PI * 2;
            let len = R * (0.55 + Math.random() * 0.35);
            let bx = ax + Math.cos(dir) * len, by = ay + Math.sin(dir) * len;
            let okA = body.cell(Math.round(ax), Math.round(ay)) >= 1;
            let okMid = body.cell(Math.round((ax + bx) / 2), Math.round((ay + by) / 2)) >= 1;
            if (okA && okMid) {
                body.faults.push({ ax, ay, bx, by, strength: 0.75 + Math.random() * 0.55, failed: false });
                break;
            }
        }
    }
    body.recompute();
    return body;
}

// Seed platinum tetrominoes adjacent to faults, with standoff from every fault.
/** Seeds platinum tetrominoes adjacent to faults, with standoff from every fault. */
export function seedPgm(body: RigidBody, count: number): number {
    let placed = 0;
    for (let n = 0; n < count; n++) {
        let done = false;
        for (let tries = 0; tries < 60 && !done; tries++) {
            let f = body.faults.length ? body.faults[Math.floor(Math.random() * body.faults.length)] : null;
            let px: number, py: number;
            if (f) {
                let t = 0.25 + Math.random() * 0.5;
                px = f.ax + (f.bx - f.ax) * t;
                py = f.ay + (f.by - f.ay) * t;
                // hug the fault (0.8-1.5px) so a clean split leaves the piece
                // sitting exposed on the fresh face
                let fn = Math.hypot(f.bx - f.ax, f.by - f.ay) || 1;
                let side = Math.random() < 0.5 ? 1 : -1;
                let ox = (-(f.by - f.ay) / fn) * (0.8 + Math.random() * 0.7) * side;
                let oy = ((f.bx - f.ax) / fn) * (0.8 + Math.random() * 0.7) * side;
                px += ox; py += oy;
            } else {
                px = body.gw / 2 + (Math.random() - 0.5) * body.gw * 0.4;
                py = body.gh / 2 + (Math.random() - 0.5) * body.gh * 0.4;
            }
            px = Math.round(px); py = Math.round(py);
            let shape = TETROMINOES[Math.floor(Math.random() * TETROMINOES.length)];
            let rot = Math.floor(Math.random() * 4);
            let cells = shape.map(([sx, sy]): Vec => {
                for (let r = 0; r < rot; r++) { let t = sx; sx = -sy; sy = t; }
                return { x: px + sx, y: py + sy };
            });
            let ok = true;
            for (let c of cells) {
                if (body.cell(c.x, c.y) !== 1) { ok = false; break; }
                if (c.x < 2 || c.y < 2 || c.x >= body.gw - 2 || c.y >= body.gh - 2) { ok = false; break; }
                if (f) {
                    // all cells on the same side of the host fault, hugging it
                    let d = distToSeg(c.x, c.y, f.ax, f.ay, f.bx, f.by);
                    if (d > 2.6 || Math.sign(body.faultSide(f, c.x, c.y)) !== Math.sign(body.faultSide(f, px, py))) { ok = false; break; }
                }
                for (let f2 of body.faults) {
                    if (f2 === f) continue;
                    if (distToSeg(c.x, c.y, f2.ax, f2.ay, f2.bx, f2.by) < 1.5) { ok = false; break; }
                }
                if (!ok) break;
                for (let p of body.pgms) {
                    for (let c2 of p.cells) {
                        if (Math.abs(c2.x - c.x) < 3 && Math.abs(c2.y - c.y) < 3) { ok = false; break; }
                    }
                    if (!ok) break;
                }
                if (!ok) break;
            }
            if (ok) {
                for (let c of cells) body.cells[c.y * body.gw + c.x] = PGM_VAL;
                body.pgms.push({ id: body.pgmId++, cells, exposed: false });
                done = true; placed++;
            }
        }
    }
    body.massDirty = true; body.exposureDirty = true;
    body.recompute();
    return placed;
}

/** A freed platinum piece as its own tiny body; `pieceCells` keeps the original shape, omitted = random. */
export function makePgmMote(scene: CollisteroidsScene, worldX: number, worldY: number, vx: number, vy: number, pieceCells?: Vec[]): RigidBody {
    let cells: Vec[];
    if (pieceCells) {
        let minx = Math.min(...pieceCells.map(c => c.x)), miny = Math.min(...pieceCells.map(c => c.y));
        cells = pieceCells.map(c => ({ x: c.x - minx, y: c.y - miny }));
    } else {
        let shape = TETROMINOES[Math.floor(Math.random() * TETROMINOES.length)];
        let minx = Math.min(...shape.map(c => c[0])), miny = Math.min(...shape.map(c => c[1]));
        cells = shape.map(([sx, sy]) => ({ x: sx - minx, y: sy - miny }));
    }
    let gw = Math.max(...cells.map(c => c.x)) + 1;
    let gh = Math.max(...cells.map(c => c.y)) + 1;
    let body = new RigidBody(scene, gw, gh, worldX, worldY);
    for (let c of cells) body.cells[c.y * gw + c.x] = PGM_VAL;
    body.pgms.push({ id: 1, cells, exposed: true });
    body.vx = vx; body.vy = vy;
    body.recompute();
    return body;
}

/** The chunky platinum overlay: exposed pieces render their tetromino shape at 4px per cell with a slow shimmer (seam-ghost aware). */
export function drawPgms(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics, t: number): void {
    gfx.clear();
    for (let body of scene.bodies) {
        if (body.destroyed || !body.pgms.length) continue;
        for (let p of body.pgms) {
            if (!p.exposed) continue;
            let phase = p.id * 1.7;
            let a = 0.62 + 0.33 * Math.sin(t * 7 + phase);
            let warm = Math.sin(t * 3.1 + phase) > 0;
            gfx.fillStyle(warm ? 0xffd24a : 0xfff3b0, a);
            for (let c of p.cells) {
                let w = body.l2w(c.x, c.y);
                for (const [gx, gy] of body.seamGhosts()) {
                    gfx.fillRect(w.x + gx - 2, w.y + gy - 2, 4, 4);
                }
            }
        }
    }
}

// The ship's single geometry table: the physics raster (makeShip, below) and
// every ship visual (wireframe, pips, RCS ports, engine plume) read these —
// they cannot silently diverge. The classic chevron: vertex outline (base)
// (8,0), (-6,-5), (-4.5,-2.5), (-4.5,2.5), (-6,5), scaled 1.5x.
// materialDensity compensates so the hull keeps a constant ~350 mass (and
// therefore the same damage tuning).
export const SHIP_PTS = [[12, 0], [-9, -7.5], [-6.75, -3.75], [-6.75, 3.75], [-9, 7.5]];
export const SHIP_PIPS = [[9, 1], [9, -1]];
export const RCS_PORTS: number[][] = [
    [7, -2.25, 0.707, -0.707],    // nose-starboard, exhaust up-right
    [-7.5, -6.5, -0.707, -0.707], // upper wingtip, exhaust up-left
    [-7.5, 6.5, -0.707, 0.707],   // lower wingtip, exhaust down-left
    [7, 2.25, 0.707, 0.707]       // nose-port, exhaust down-right
];

/** The ship: the classic chevron rastered from SHIP_PTS, mass-compensated to ~350. */
export function makeShip(scene: CollisteroidsScene, x: number, y: number): RigidBody {
    const PTS = SHIP_PTS;   // raster and wireframe share one table
    const inside = (pts: number[][], x: number, y: number): boolean => {
        let hit = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
        }
        return hit;
    };
    let gw = 25, gh = 17;                    // cell centers span x -12..12, y -8..8 (classic 1.5x scale)
    let body = new RigidBody(scene, gw, gh, x, y);
    body.isShip = true;
    body.materialDensity = 2.65;             // size-compensated: mass stays ~350
    const cx = 12.5, cy = 8.5;
    for (let gy = 0; gy < gh; gy++) {
        for (let gx = 0; gx < gw; gx++) {
            let px = gx + 0.5 - cx, py = gy + 0.5 - cy;
            if (inside(PTS, px, py)) body.cells[gy * gw + gx] = 1;
        }
    }
    // two bright barrel pips on the nose flanks
    body.barrelCells = [{ x: 21, y: 7 }, { x: 21, y: 9 }];
    body.recompute();
    return body;
}

export type { Vec, FaultLine, FaultEdgePair, Fault, PgmPiece, CellRec, GridPt, Bbox, Contours, FreedPgm, SplitResult };

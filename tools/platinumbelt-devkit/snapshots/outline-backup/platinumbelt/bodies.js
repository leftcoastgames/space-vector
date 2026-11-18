// Collisteroids - Rigid Bodies Module
// Every physical object is a body-local occupancy grid: each cell holds a
// density value. 0 empty, 1..4 rock (brightness = density), 8 = platinum.
// Bodies move/rotate as rigid aggregates about their center of mass;
// crushing raises cell density, explosions destroy cells.

import { PERF_ON, perfAdd } from './perf.js';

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

let BODY_ID = 1;
export const WORLD = 800;   // single torus: everything wraps at the screen edge

// scratch structures for computeContours — reused across rebuilds so a
// damaged rock's >10k boundary edges cost zero per-edge allocations and no
// Map hashing. Edges are per-direction (4 tables indexed by packed start
// corner) because two boundary edges can start at the same corner where two
// filled regions touch diagonally — last-write-wins would lose one.
let _EDGE_STRIDE = 512;                     // packed-corner table stride
const _edgeEnd = [
    new Int32Array(_EDGE_STRIDE * _EDGE_STRIDE),
    new Int32Array(_EDGE_STRIDE * _EDGE_STRIDE),
    new Int32Array(_EDGE_STRIDE * _EDGE_STRIDE),
    new Int32Array(_EDGE_STRIDE * _EDGE_STRIDE),
];                                          // [dir][packed corner] -> end corner
let _usedDirs = new Uint8Array(_EDGE_STRIDE * _EDGE_STRIDE);
let _usedCorners = new Int32Array(_EDGE_STRIDE * _EDGE_STRIDE);
let _edgeList = new Int32Array(65536);      // walk order: corner*4 + dir
const CW_NEXT = [1, 2, 3, 0];

// Douglas-Peucker for an open polyline (endpoints always kept).
// eps is in grid units; comparisons use squared distances.
function dpChain(pts, eps) {
    const n = pts.length;
    if (n <= 2) return pts;
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
        const seg = stack.pop();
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
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
    return out;
}

// closed-loop variant: anchor at vertex 0 and its farthest vertex, simplify
// both halves. Collapses 1px damage staircases into clean diagonals —
// a 1.5px stroke on a 1px staircase painted solid white bands otherwise.
function dpLoop(pts, eps) {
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

function distToSeg(px, py, ax, ay, bx, by) {
    let dx = bx - ax, dy = by - ay;
    let len2 = dx * dx + dy * dy;
    if (len2 < 1e-6) return Math.hypot(px - ax, py - ay);
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export class RigidBody {
    constructor(scene, gw, gh, x, y) {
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
        this.bakeDirty = true;
        this.exposureDirty = true;
        this.faults = [];              // {ax,ay,bx,by,strength,failed}
        this.pgms = [];                // {id, cells:[{x,y}], exposed}
        this.revealed = false;         // ping ghost memory
        this.flash = 0;                // ping flash timer
        this.texKey = 'body-' + this.id;
        this.sprite = null;
        this.ghosts = [];              // wrap-seam duplicate sprites
        this.comLocal = { x: gw / 2, y: gh / 2 };
        this.mass = 1; this.inertia = 1; this.boundR = Math.hypot(gw, gh) / 2;
        this.pgmId = 1;
        // single torus: everything wraps at the visible screen edge; ghost
        // rendering makes the wrap unobservable
        this.period = WORLD;
        this.wrapMin = 0;
        this.wrapMax = WORLD;
        this.revealT = 0;              // fault-reveal fade timer (seconds)
        this.shapeVersion = 1;         // bumped on any cell mutation (solver silhouette cache)
    }

    idx(gx, gy) { return gy * this.gw + gx; }
    cell(gx, gy) {
        if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) return 0;
        return this.cells[gy * this.gw + gx];
    }
    setCell(gx, gy, v) {
        if (gx < 0 || gy < 0 || gx >= this.gw || gy >= this.gh) return;
        let old = this.cells[gy * this.gw + gx];
        if (old === v) return;
        this.cells[gy * this.gw + gx] = v;
        if (old && old !== PGM_VAL) this.rockCount--;
        if (v && v !== PGM_VAL) this.rockCount++;
        this.massDirty = true; this.bakeDirty = true; this.exposureDirty = true;
        this.shapeVersion++;
    }
    cellMass(v) { return v === PGM_VAL ? 4 : v; }

    forEachCell(fn) {
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                let v = this.cells[gy * this.gw + gx];
                if (v) fn(gx, gy, v);
            }
        }
    }

    recompute() {
        if (!PERF_ON) return this._recompute();
        const t0 = performance.now();
        this._recompute();
        perfAdd('recompute', performance.now() - t0);
    }
    _recompute() {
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
        // fully drained: destroy properly so the sprite, wrap ghosts and
        // texture are cleaned up. Flagging destroyed alone orphaned the last
        // baked sprite in the display list — a motionless "ghost rock".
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
    l2w(lx, ly) {
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        const dx = lx - this.comLocal.x, dy = ly - this.comLocal.y;
        return { x: this.x + dx * c - dy * s, y: this.y + dx * s + dy * c };
    }
    w2l(wx, wy) {
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        const dx = wx - this.x, dy = wy - this.y;
        return { x: this.comLocal.x + dx * c + dy * s, y: this.comLocal.y - dx * s + dy * c };
    }
    cellAtWorld(wx, wy) {
        let v = this._cat(wx, wy);
        if (v) return v;
        // bodies wrap the field: also test ghost offsets when near a seam
        // (margin is boundR — any cell can reach across the seam, not just
        // the center point)
        if (this.x < this.wrapMin + this.boundR || this.x > this.wrapMax - this.boundR ||
            this.y < this.wrapMin + this.boundR || this.y > this.wrapMax - this.boundR) {
            v = this._cat(wx + this.period, wy) || this._cat(wx - this.period, wy) ||
                this._cat(wx, wy + this.period) || this._cat(wx, wy - this.period);
        }
        return v;
    }
    _cat(wx, wy) {
        let l = this.w2l(wx, wy);
        return this.cell(Math.round(l.x), Math.round(l.y));
    }

    velAt(wx, wy) {
        let rx = wx - this.x, ry = wy - this.y;
        return { x: this.vx - this.av * ry, y: this.vy + this.av * rx };
    }
    applyImpulse(ix, iy, atX, atY) {
        this.vx += ix / this.mass; this.vy += iy / this.mass;
        let rx = atX - this.x, ry = atY - this.y;
        this.av += (rx * iy - ry * ix) / this.inertia;
    }

    // ---- faults ----
    faultSide(f, lx, ly) {
        return (f.bx - f.ax) * (ly - f.ay) - (f.by - f.ay) * (lx - f.ax);
    }
    faultNormalWorld(f) {
        let dx = f.bx - f.ax, dy = f.by - f.ay;
        let len = Math.hypot(dx, dy) || 1;
        let nx = -dy / len, ny = dx / len;                     // local normal
        const c = Math.cos(this.angle), s = Math.sin(this.angle);
        return { x: nx * c - ny * s, y: nx * s + ny * c };     // world normal
    }

    // Extend a fault in both directions until it leaves the rock: returns
    // [{x,y},{x,y}] world endpoints for edge-to-edge rendering.
    // Memoized per fault until shapeVersion changes — drawReveals re-draws
    // every revealed fault every frame for FAULT_REVEAL seconds, and the
    // march is pure geometry that only changes when cells change.
    faultEdgePoints(f) {
        if (f._epVer !== this.shapeVersion) {
            let dx = f.bx - f.ax, dy = f.by - f.ay;
            let len = Math.hypot(dx, dy) || 1;
            let ux = dx / len, uy = dy / len;
            let mx = (f.ax + f.bx) / 2, my = (f.ay + f.by) / 2;
            let march = (sxn, syn) => {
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
        const [a, b] = f._epLocal;
        return [this.l2w(a.x, a.y), this.l2w(b.x, b.y)];
    }

    computeExposure() {
        if (!PERF_ON) return this._computeExposure();
        const t0 = performance.now();
        this._computeExposure();
        perfAdd('exposure', performance.now() - t0);
    }
    _computeExposure() {
        this.exposureDirty = false;
        for (let p of this.pgms) {
            let exposed = false;
            for (let c of p.cells) {
                if (!this.cell(c.x + 1, c.y) || !this.cell(c.x - 1, c.y) ||
                    !this.cell(c.x, c.y + 1) || !this.cell(c.x, c.y - 1)) { exposed = true; break; }
            }
            if (p.exposed !== exposed) this.bakeDirty = true;  // reveal/hide the glow
            p.exposed = exposed;
        }
    }

    removePgm(piece) {
        for (let c of piece.cells) this.setCell(c.x, c.y, 0);
        let i = this.pgms.indexOf(piece);
        if (i >= 0) this.pgms.splice(i, 1);
    }

    rockCellCount() { return this.rockCount; }
    hasPgm() { return this.pgms.length > 0; }
    // count only pieces with at least one live grid cell: an entry whose cells
    // were all destroyed (a husk) must never count toward the ore total, or
    // availablePgm() sticks above zero and the wave can never clear
    pgmGrams() {
        let grams = 0;
        for (let p of this.pgms) {
            for (let c of p.cells) {
                if (this.cell(c.x, c.y) === PGM_VAL) { grams += PGM_GRAMS; break; }
            }
        }
        return grams;
    }

    // ---- vector outline (the scene's asteroid rendering) ----
    // Boundary cell-edges chained into closed loops in body-local coordinates
    // (cell centers are integers, so lattice corners sit at half-integers).
    // Collinear runs merge to corner-only vertices. Loops classify by winding:
    // outer boundaries come out clockwise-on-screen (positive signed area),
    // hole boundaries (tunnels/craters) counterclockwise (negative). Cached
    // per shapeVersion — rebuilt only when cells actually change.
    computeContours() {
        if (this._contours && this._contourVersion === this.shapeVersion) return this._contours;
        if (!PERF_ON) return this._buildContours();
        const t0 = performance.now();
        const c = this._buildContours();
        perfAdd('contours', performance.now() - t0);
        return c;
    }
    _buildContours() {
        // per-direction flat edge tables: [dir][packed start corner] ->
        // packed end corner. Two boundary edges can start at the same packed
        // corner (where two filled regions touch diagonally), so a single
        // table would lose one to last-write-wins. Reused across rebuilds;
        // only touched corners are cleared.
        const S = _EDGE_STRIDE;
        const needS = (this.gw + 3) * 2 + 4;
        if (needS > S) {
            _EDGE_STRIDE = S = needS * 2;
            for (let d = 0; d < 4; d++) _edgeEnd[d] = new Int32Array(S * S);
            _usedDirs = new Uint8Array(S * S);
            _usedCorners = new Int32Array(S * S);
        }
        const filled = (gx, gy) => gx >= 0 && gy >= 0 && gx < this.gw && gy < this.gh && this.cells[gy * this.gw + gx] !== 0;
        let uc = 0;
        let ec = 0;
        const list = _edgeList;
        const cap = this.gw * this.gh * 4 + 16;
        if (list.length < cap) list = _edgeList = new Int32Array(cap * 4);
        for (let gy = 0; gy < this.gh; gy++) {
            for (let gx = 0; gx < this.gw; gx++) {
                if (!filled(gx, gy)) continue;
                // TL corner of this cell, packed; every edge start/end is an
                // offset from it (filled region kept on the right of travel).
                // dirs: 0 = TL->TR (+x), 1 = TR->BR (+y), 2 = BR->BL (-x),
                // 3 = BL->TL (-y)
                const tl = (2 * gy + 1) * S + (2 * gx + 1);
                if (!filled(gx, gy - 1)) {
                    if (_usedDirs[tl] === 0) _usedCorners[uc++] = tl;
                    _usedDirs[tl] |= 1;
                    _edgeEnd[0][tl] = tl + 2;
                    list[ec++] = tl * 4;
                }
                if (!filled(gx + 1, gy)) {
                    const s = tl + 2;
                    if (_usedDirs[s] === 0) _usedCorners[uc++] = s;
                    _usedDirs[s] |= 2;
                    _edgeEnd[1][s] = s + 2 * S;
                    list[ec++] = s * 4 + 1;
                }
                if (!filled(gx, gy + 1)) {
                    const s = tl + 2 * S + 2;
                    if (_usedDirs[s] === 0) _usedCorners[uc++] = s;
                    _usedDirs[s] |= 4;
                    _edgeEnd[2][s] = s - 2;
                    list[ec++] = s * 4 + 2;
                }
                if (!filled(gx - 1, gy)) {
                    const s = tl + 2 * S;
                    if (_usedDirs[s] === 0) _usedCorners[uc++] = s;
                    _usedDirs[s] |= 8;
                    _edgeEnd[3][s] = s - 2 * S;
                    list[ec++] = s * 4 + 3;
                }
            }
        }
        const loops = [];
        for (let li = 0; li < ec; li++) {
            const k0 = list[li];
            const d0 = k0 & 3, c0 = (k0 - d0) >> 2;
            if (_edgeEnd[d0][c0] === -1) continue;   // already traced
            const pts = [];
            let k = k0;
            let prevDx = 0, prevDy = 0;
            const guard = ec + 8;
            for (let n = 0; n <= guard; n++) {
                const dir = k & 3;
                const corner = (k - dir) >> 2;
                const kx = corner % S - 2, ky = Math.floor(corner / S) - 2;
                const px = kx / 2, py = ky / 2;
                const end = _edgeEnd[dir][corner];
                const endKx = end % S - 2, endKy = Math.floor(end / S) - 2;
                _edgeEnd[dir][corner] = -1;   // consume
                const dx = endKx - kx, dy = endKy - ky;
                if (!prevDx && !prevDy) pts.push({ x: px, y: py });
                else if (dx !== prevDx || dy !== prevDy) pts.push({ x: px, y: py });
                prevDx = dx; prevDy = dy;
                // next edge out of the end corner: prefer the CW turn (keeps
                // the filled region on the right through pinch corners where
                // two filled regions touch diagonally), then straight, then
                // the CCW turn
                const inDir = prevDx > 0 ? 0 : (prevDy > 0 ? 1 : (prevDx < 0 ? 2 : 3));
                let nd = (inDir + 1) & 3;
                if (_edgeEnd[nd][end] === -1) {
                    nd = inDir;
                    if (_edgeEnd[nd][end] === -1) nd = (inDir + 3) & 3;
                }
                k = end * 4 + nd;
                if (k === k0) break;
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
        const outers = [], holes = [];
        // render-only simplification: collapse damage staircases (deviation
        // <= eps per vertex) so strokes stay thin lines instead of solid
        // bands, and bake paths stay small enough to rasterize hitch-free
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

    // ---- rendering: bake the vector look (bg fill + white outline) into a
    // canvas texture at 2x grid resolution; the sprite just rotates it ----
    // Per-frame cost is one quad per body; the bake reruns only on damage
    // (shapeVersion / bakeDirty). 2x bake drawn 1:1 with LINEAR filtering =
    // an anti-aliased 1.5px stroke that survives rotation — the phosphor
    // monitor's softness, drawn once per shape change instead of every frame.
    bake() {
        if (this.noRaster) { this.bakeDirty = false; return; }
        if (!PERF_ON) return this._bake();
        const t0 = performance.now();
        this._bake();
        perfAdd('bake', performance.now() - t0);
    }
    _bake() {
        this.bakeDirty = false;
        const t0 = PERF_ON ? performance.now() : 0;
        const SCALE = 2;                      // texels per grid unit
        const border = 2;                     // grid units of padding (stroke headroom)
        const w = (this.gw + border * 2) * SCALE, h = (this.gh + border * 2) * SCALE;
        let created = false;
        if (!this.tex) {
            if (this.scene.textures.exists(this.texKey)) this.scene.textures.remove(this.texKey);
            this.tex = this.scene.textures.createCanvas(this.texKey, w, h);
            this.ctx = this.tex.getContext();
            this.sprite = this.scene.add.image(this.x, this.y, this.texKey)
                .setDepth(this.isShip ? 5 : 4)
                .setScale(1 / SCALE);
            this.tex.setFilter(Phaser.Textures.FilterMode.LINEAR);
            created = true;
        }
        if (PERF_ON) perfAdd(created ? 'bakeCreate' : 'bakePre', performance.now() - t0);
        const tDraw = PERF_ON ? performance.now() : 0;
        // origin tracks the current center of mass: crushing/vaporizing shifts
        // it, and the render must follow the physics exactly
        this.sprite.setOrigin(
            (this.comLocal.x + border) / (this.gw + border * 2),
            (this.comLocal.y + border) / (this.gh + border * 2));
        const ctx = this.ctx;
        ctx.setTransform(SCALE, 0, 0, SCALE, border * SCALE, border * SCALE);
        ctx.clearRect(-border, -border, this.gw + border * 2, this.gh + border * 2);
        const cont = this.computeContours();
        const loops = cont.outers.concat(cont.holes);
        // ONE path, ONE fill: all loops (outers + holes) as subpaths — holes
        // are wound opposite the outer boundary, so the nonzero rule punches
        // them out of the fill in the same single rasterization pass.
        // (Per-loop fills cost one rasterization per hole; a shredded rock
        // has dozens, which software-canvas machines hitches on.) Drilled
        // tunnels are transparent: the starfield shows through the rock.
        ctx.fillStyle = '#050a10';
        ctx.beginPath();
        for (const loop of loops) {
            ctx.moveTo(loop[0].x, loop[0].y);
            for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
            ctx.closePath();
        }
        ctx.fill('nonzero');
        ctx.lineJoin = 'round';
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = 'rgba(255,255,255,0.95)';
        ctx.beginPath();
        for (const loop of loops) {
            ctx.moveTo(loop[0].x, loop[0].y);
            for (let i = 1; i < loop.length; i++) ctx.lineTo(loop[i].x, loop[i].y);
            ctx.closePath();
        }
        ctx.stroke();
        if (PERF_ON) perfAdd('bakeDraw', performance.now() - tDraw);
        const tUp = PERF_ON ? performance.now() : 0;
        this.tex.refresh();
        if (PERF_ON) {
            perfAdd('bakeUpload', performance.now() - tUp);
            perfAdd('bakeCount', 1);
        }
    }

    syncSprite() {
        if (!this.sprite) return;
        this.sprite.x = this.x; this.sprite.y = this.y;
        this.sprite.rotation = this.angle;
        // the playfield wraps: a body straddling a seam also renders ghost
        // copies translated across the edge (up to 3 at a corner)
        let ox = this.x < this.wrapMin + this.boundR ? this.period : (this.x > this.wrapMax - this.boundR ? -this.period : 0);
        let oy = this.y < this.wrapMin + this.boundR ? this.period : (this.y > this.wrapMax - this.boundR ? -this.period : 0);
        let need = [];
        if (ox) need.push({ x: this.x + ox, y: this.y });
        if (oy) need.push({ x: this.x, y: this.y + oy });
        if (ox && oy) need.push({ x: this.x + ox, y: this.y + oy });
        while (this.ghosts.length < need.length) {
            this.ghosts.push(this.scene.add.image(0, 0, this.texKey)
                .setOrigin(this.sprite.originX, this.sprite.originY)
                .setScale(this.sprite.scaleX, this.sprite.scaleY)
                .setDepth(this.sprite.depth));
        }
        for (let i = 0; i < this.ghosts.length; i++) {
            let g = this.ghosts[i];
            if (i < need.length) {
                g.setVisible(true);
                g.x = need[i].x; g.y = need[i].y;
                g.rotation = this.angle;
                g.alpha = this.sprite.alpha;
                // keep scale in lockstep: the vector bake texture is 2x and
                // drawn at 0.5 — an un-scaled ghost renders a giant seam copy
                g.setScale(this.sprite.scaleX, this.sprite.scaleY);
            } else g.setVisible(false);
        }
    }

    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        if (this.sprite) this.sprite.destroy();
        for (let g of this.ghosts) g.destroy();
        this.ghosts.length = 0;
        if (this.tex && this.scene.textures.exists(this.texKey)) {
            this.scene.textures.remove(this.texKey);
            this.tex = null;
        }
    }
}

// Split a body along a failed fault. Returns { children:[a,b], freedData:[mote spawn] } or null.
export function splitBody(scene, body, fault) {
    if (body.rockCellCount() < 40) return null;
    fault.failed = true;
    let sideA = [], sideB = [];
    body.forEachCell((gx, gy, v) => {
        let s = body.faultSide(fault, gx, gy);
        (s >= 0 ? sideA : sideB).push({ gx, gy, v });
    });
    if (sideA.length < 4 || sideB.length < 4) return null;

    // Universal rule: platinum sitting on the split seam pops free as a
    // scoopable mote. That covers pieces straddling the cut AND pieces hugging
    // the failed fault (they're seeded 0.8-1.5 cells off the line). Pieces
    // fully inside one child stay embedded (fresh-face guarantee below).
    let freedPgms = [];
    for (let piece of body.pgms) {
        let first = null, mixed = false, hugs = 0;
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
    let freedData = freedPgms.map(piece => {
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

    function build(side, pushSign) {
        let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
        for (let c of side) {
            if (c.gx < minx) minx = c.gx; if (c.gx > maxx) maxx = c.gx;
            if (c.gy < miny) miny = c.gy; if (c.gy > maxy) maxy = c.gy;
        }
        let gw = maxx - minx + 1, gh = maxy - miny + 1;
        let child = new RigidBody(scene, gw, gh, body.x, body.y);
        child.materialDensity = body.materialDensity;
        child.noRaster = body.noRaster;   // vector-rendered parents beget vector children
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
        let fl = { ax: fault.ax - minx, ay: fault.ay - miny, bx: fault.bx - minx, by: fault.by - miny };
        for (let piece of child.pgms) {
            let already = piece.cells.some(c =>
                !child.cell(c.x + 1, c.y) || !child.cell(c.x - 1, c.y) ||
                !child.cell(c.x, c.y + 1) || !child.cell(c.x, c.y - 1));
            if (already) continue;
            let cx = 0, cy = 0;
            for (let c of piece.cells) { cx += c.x; cy += c.y; }
            cx /= piece.cells.length; cy /= piece.cells.length;
            let best = null, bestD = 1e9;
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

// Build a real body from an explicit cell list ({gx,gy,v} grid coords) at the
// parent's transform. Shared by fault splits and explosion fragmentation so
// both paths get identical positioning/fault inheritance.
export function buildComponentBody(scene, parent, cells, vx, vy, av) {
    let minx = 1e9, miny = 1e9, maxx = -1e9, maxy = -1e9;
    for (let c of cells) {
        if (c.gx < minx) minx = c.gx; if (c.gx > maxx) maxx = c.gx;
        if (c.gy < miny) miny = c.gy; if (c.gy > maxy) maxy = c.gy;
    }
    let gw = maxx - minx + 1, gh = maxy - miny + 1;
    let child = new RigidBody(scene, gw, gh, parent.x, parent.y);
    child.materialDensity = parent.materialDensity;
    child.noRaster = parent.noRaster;   // vector-rendered parents beget vector children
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

export function makeAsteroid(scene, x, y, R, vx, vy, av) {
    let gw = Math.ceil(R * 2 + 4), gh = gw;
    let body = new RigidBody(scene, gw, gh, x, y);
    body.vx = vx; body.vy = vy; body.av = av;
    body.noRaster = true;   // asteroids render as live vector outlines
    let cx = gw / 2, cy = gh / 2;
    // jagged polygon silhouettes (Asteroids-style): outer rock and inner
    // dense core are both hand-faceted polygons — jittered angles, jittered
    // per-vertex radii, even-odd scanline fill
    const jaggedPoly = (pcx, pcy, baseR, nMin, nMax) => {
        const n = nMin + Math.floor(Math.random() * (nMax - nMin + 1));
        const v = [];
        for (let i = 0; i < n; i++) {
            const ang = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI * 2 / n) * 0.7;
            const rr = baseR * (0.72 + Math.random() * 0.42);
            v.push([pcx + Math.cos(ang) * rr, pcy + Math.sin(ang) * rr]);
        }
        return v;
    };
    const fillPoly = (verts, val, onlyRock) => {
        for (let gy = 0; gy < gh; gy++) {
            const y = gy + 0.5;
            const xs = [];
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
export function seedPgm(body, count) {
    let placed = 0;
    for (let n = 0; n < count; n++) {
        let done = false;
        for (let tries = 0; tries < 60 && !done; tries++) {
            let f = body.faults.length ? body.faults[Math.floor(Math.random() * body.faults.length)] : null;
            let px, py;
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
            let cells = shape.map(([sx, sy]) => {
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
    body.massDirty = true; body.bakeDirty = true; body.exposureDirty = true;
    body.recompute();
    return placed;
}

// Freed platinum piece becomes its own tiny body (seam splits, obliteration).
// `pieceCells` keeps the original tetromino shape; omit it for a random one.
export function makePgmMote(scene, worldX, worldY, vx, vy, pieceCells) {
    let cells;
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
    body.noRaster = true;   // pure platinum: the pgm overlay draws it
    body.recompute();
    return body;
}

// Chunky platinum overlay: every exposed piece (rock faces and free motes)
// renders its real tetromino shape at 4px per cell with a slow shimmer,
// regardless of the 1px sim grid. Wrap-ghost aware like body sprites.
export function drawPgms(scene, gfx, t) {
    gfx.clear();
    for (let body of scene.bodies) {
        if (body.destroyed || !body.pgms.length) continue;
        let ox = body.x < body.boundR ? WORLD : (body.x > WORLD - body.boundR ? -WORLD : 0);
        let oy = body.y < body.boundR ? WORLD : (body.y > WORLD - body.boundR ? -WORLD : 0);
        for (let p of body.pgms) {
            if (!p.exposed) continue;
            let phase = p.id * 1.7;
            let a = 0.62 + 0.33 * Math.sin(t * 7 + phase);
            let warm = Math.sin(t * 3.1 + phase) > 0;
            gfx.fillStyle(warm ? 0xffd24a : 0xfff3b0, a);
            for (let c of p.cells) {
                let w = body.l2w(c.x, c.y);
                gfx.fillRect(w.x - 2, w.y - 2, 4, 4);
                if (ox) gfx.fillRect(w.x + ox - 2, w.y - 2, 4, 4);
                if (oy) gfx.fillRect(w.x - 2, w.y + oy - 2, 4, 4);
                if (ox && oy) gfx.fillRect(w.x + ox - 2, w.y + oy - 2, 4, 4);
            }
        }
    }
}

// The player ship: phosphor-green chevron at 1.5x scale, nose along +x at
// angle 0. Vertex outline (base): (8,0), (-6,-5), (-4.5,-2.5), (-4.5,2.5),
// (-6,5), scaled 1.5x. materialDensity compensates so the hull keeps a
// constant ~350 mass (and therefore the same damage tuning).
export function makeShip(scene, x, y) {
    const PTS = [[12, 0], [-9, -7.5], [-6.75, -3.75], [-6.75, 3.75], [-9, 7.5]];
    const inside = (pts, x, y) => {
        let hit = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
        }
        return hit;
    };
    let gw = 25, gh = 17;                    // cell centers span x -12..12, y -8..8
    let body = new RigidBody(scene, gw, gh, x, y);
    body.isShip = true;
    body.materialDensity = 2.65;             // size-compensated: mass stays ~350
    body.noRaster = true;                    // rendered as a vector wireframe by the scene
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

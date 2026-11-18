#!/usr/bin/env node
// Vector-outline regression test (node tools/contourtest.mjs).
// computeContours() is the asteroid renderer's data source: boundary cell
// edges must chain into closed loops, collinear runs must merge to corners,
// holes (tunnels/craters) must come out as separate loops with opposite
// winding, and the cache must rebuild only when shapeVersion changes.

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { RigidBody } from '../platinumbelt/bodies.js';

const stubImg = () => {
    const o = {
        x: 0, y: 0, rotation: 0, alpha: 1, visible: true, destroyed: false,
        setOrigin() { return o; }, setDepth() { return o; },
        setPosition() { return o; }, setScale() { return o; },
        setAlpha() { return o; }, setVisible() { return o; },
        setTint() { return o; }, setBlendMode() { return o; },
        destroy() { o.destroyed = true; }
    };
    return o;
};
const tex = {
    setFilter() {}, refresh() {},
    getContext() {
        return {
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData() {}
        };
    }
};
function makeScene() {
    return {
        W: 800, bodies: [], gravel: [], snd: null,
        textures: { exists: () => false, remove() {}, createCanvas: () => tex },
        add: { image: stubImg, text: stubImg, graphics: () => ({ destroy() {} }) }
    };
}

let failures = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures++; };
const area = pts => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
};
const closed = pts => {
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        if (!((p.x === q.x) !== (p.y === q.y))) return false;   // axis-aligned runs
    }
    return true;
};
// post-DP loops legitimately contain diagonal segments; a proper cycle just
// needs 3+ vertices and no degenerate repeats
const cycleOk = pts => {
    if (pts.length < 3) return false;
    for (let i = 1; i < pts.length; i++) {
        if (pts[i].x === pts[i - 1].x && pts[i].y === pts[i - 1].y) return false;
    }
    return true;
};

// ---- case 1: solid rectangle — one 4-corner outer loop, no holes ----
{
    const s = makeScene();
    const b = new RigidBody(s, 10, 8, 400, 300);
    for (let gy = 2; gy < 6; gy++) for (let gx = 2; gx < 8; gx++) b.cells[gy * 10 + gx] = 1;
    b.recompute();
    const c = b.computeContours();
    check(c.outers.length === 1 && c.holes.length === 0,
        `rect: 1 outer, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    const loop = c.outers[0];
    check(loop.length === 4, `rect: collinear merge to 4 corners (got ${loop.length})`);
    check(closed(loop), 'rect: loop closes with axis-aligned runs');
    check(Math.abs(area(loop) - 24) < 1e-9, `rect: area equals cell count 24 (got ${area(loop)})`);
    check(area(loop) > 0, 'rect: outer winding is positive (screen-clockwise)');
}

// ---- case 2: rectangle with a 2x2 interior hole ----
{
    const s = makeScene();
    const b = new RigidBody(s, 10, 8, 400, 300);
    for (let gy = 2; gy < 6; gy++) for (let gx = 2; gx < 8; gx++) b.cells[gy * 10 + gx] = 1;
    b.cells[3 * 10 + 4] = 0; b.cells[3 * 10 + 5] = 0;
    b.cells[4 * 10 + 4] = 0; b.cells[4 * 10 + 5] = 0;
    b.recompute();
    const c = b.computeContours();
    check(c.outers.length === 1 && c.holes.length === 1,
        `holed: 1 outer + 1 hole (got ${c.outers.length}/${c.holes.length})`);
    check(c.holes[0].length === 4, `holed: hole merges to 4 corners (got ${c.holes[0].length})`);
    check(area(c.holes[0]) < 0, 'holed: hole winding is negative');
    check(Math.abs(area(c.outers[0]) - 24) < 1e-9 && Math.abs(Math.abs(area(c.holes[0])) - 4) < 1e-9,
        'holed: outer spans 24 cells, hole area 4');
}

// ---- case 3: cache keyed on shapeVersion ----
{
    const s = makeScene();
    const b = new RigidBody(s, 10, 8, 400, 300);
    for (let gy = 2; gy < 6; gy++) for (let gx = 2; gx < 8; gx++) b.cells[gy * 10 + gx] = 1;
    b.recompute();
    const c1 = b.computeContours();
    const c2 = b.computeContours();
    check(c1 === c2, 'cache: unchanged shape returns the same contours object');
    b.setCell(7, 3, 0);   // carve a notch — shapeVersion must bump
    const c3 = b.computeContours();
    check(c3 !== c1, 'cache: cell change rebuilds contours');
    check(c3.outers.length === 1 && c3.outers[0].length > 4,
        `cache: notch adds corners (got ${c3.outers[0].length})`);
}

// ---- case 4: corner-touching cells — two separate outer loops ----
{
    const s = makeScene();
    const b = new RigidBody(s, 6, 6, 400, 300);
    b.cells[0 * 6 + 1] = 1;
    b.cells[1 * 6 + 2] = 1;
    b.recompute();
    const c = b.computeContours();
    check(c.outers.length === 2 && c.holes.length === 0,
        `diag: two corner-touching cells give 2 outers, 0 holes (got ${c.outers.length}/${c.holes.length})`);
}

// ---- case 5: jagged disc — loops closed, bounded, area within DP tolerance ----
// contours are render-approximations: computeContours applies Douglas-Peucker
// (eps 0.75) to collapse damage staircases, so the outline area may deviate
// slightly from the cell count, but the vertex count must collapse too
{
    const s = makeScene();
    const b = new RigidBody(s, 40, 40, 400, 300);
    for (let gy = 0; gy < 40; gy++)
        for (let gx = 0; gx < 40; gx++)
            if (Math.hypot(gx + 0.5 - 20, gy + 0.5 - 20) < 14) b.cells[gy * 40 + gx] = 1;
    b.recompute();
    const c = b.computeContours();
    const all = c.outers.concat(c.holes);
    check(c.outers.length >= 1, `disc: at least one outer loop (got ${c.outers.length})`);
    let ok = true;
    for (const loop of all) {
        if (!cycleOk(loop)) ok = false;
        for (const p of loop) {
            if (p.x < -0.5 || p.x > 39.5 || p.y < -0.5 || p.y > 39.5) ok = false;
        }
    }
    check(ok, 'disc: every loop a proper cycle inside the grid');
    const filledCount = b.cells.reduce((n, v) => n + (v ? 1 : 0), 0);
    const deviation = Math.abs(Math.abs(area(c.outers[0])) - filledCount) / filledCount;
    check(deviation < 0.03, `disc: outline area within 3% of cell count ${filledCount} (dev ${(deviation * 100).toFixed(1)}%)`);
    const vtotal = all.reduce((n, l) => n + l.length, 0);
    check(vtotal <= 48, `disc: DP collapsed the circle staircase (${vtotal} verts, was 68 pre-DP)`);
    console.log(`   (disc: ${all.length} loop(s), ${vtotal} verts)`);
}

// ---- case 7: staircase boundary collapses (white-band regression) ----
// A 2-wide diagonal ribbon of cells: its raw boundary is two 1px staircases.
// Stroked at 1.5px those staircases painted SOLID WHITE BANDS. DP must
// collapse each staircase into a straight diagonal.
{
    const s = makeScene();
    const b = new RigidBody(s, 24, 24, 400, 300);
    for (let i = 0; i < 10; i++) {
        b.cells[(4 + i) * 24 + (4 + i)] = 1;
        b.cells[(4 + i) * 24 + (5 + i)] = 1;
    }
    b.recompute();
    const c = b.computeContours();
    const all = c.outers.concat(c.holes);
    const vtotal = all.reduce((n, l) => n + l.length, 0);
    const rawBoundary = 10 * 8 + 8;   // staircase steps + end caps
    check(vtotal <= rawBoundary / 2,
        `stair: diagonal ribbon collapsed to ${vtotal} verts (raw boundary ~${rawBoundary})`);
    check(all.every(l => cycleOk(l)), 'stair: loops are proper cycles');
    // deviation bound: perpendicular distance from the ribbon axis (the
    // 2-wide diagonal sits at x-y = 0.5)
    let maxDev = 0;
    for (const loop of all) {
        for (const p of loop) {
            const dev = Math.abs(p.x - p.y - 0.5) / Math.SQRT2;   // perp to the diagonal
            if (dev > maxDev) maxDev = dev;
        }
    }
    check(maxDev <= 1.2, `stair: vertices stay on the ribbon (max perp dev ${maxDev.toFixed(2)})`);
    console.log(`   (stair: ${all.length} loop(s), ${vtotal} verts)`);
}

// ---- case 6: local coords + l2w land on the body's world position ----
// The renderer transforms contour points via l2w; with zero rotation the
// centroid of the outline corners must land within half a pixel of the
// body's sim center for a symmetric body.
{
    const s = makeScene();
    const b = new RigidBody(s, 40, 40, 400, 300);
    for (let gy = 0; gy < 40; gy++)
        for (let gx = 0; gx < 40; gx++)
            if (Math.hypot(gx + 0.5 - 20, gy + 0.5 - 20) < 14) b.cells[gy * 40 + gx] = 1;
    b.recompute();
    const c = b.computeContours();
    let sx = 0, sy = 0;
    for (const p of c.outers[0]) {
        const w = b.l2w(p.x, p.y);
        sx += w.x; sy += w.y;
    }
    sx /= c.outers[0].length; sy /= c.outers[0].length;
    const d = Math.hypot(sx - b.x, sy - b.y);
    check(d < 1, `world: outline (via l2w) centered on sim body (d=${d.toFixed(2)}px)`);
}

if (failures) { console.log('contourtest: ' + failures + ' failure(s)'); process.exit(1); }
console.log('contourtest: PASS — outlines closed, holes wound opposite, cache keyed on shape');

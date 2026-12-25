/**
 * outlinetest — the outline regression test.
 * Produces: pinned verdicts for computeContours() (boundary chains close into proper cycles, nesting invariants) and for every drawn outline.
 * Consumes: the real platinumbelt outline modules, headless.
 */
// Outline regression test (node tools/outlinetest.mjs).
// Two layers are pinned:
//
//   computeContours() — the tracer every outline is drawn from:
//     - boundary chains close into proper cycles
//     - outers clockwise-positive, holes counterclockwise-negative
//     - collinear runs merge (a solid rect -> 4 corners)
//     - diagonal pinch corners keep each region's boundary connected
//     - disjoint regions trace as separate outers
//     - loop areas match cell counts; DP keeps vertex counts sane
//     - the trace is com-centered: l2w maps it onto the sim body exactly
//     - the cache rebuilds only when shapeVersion changes
//
//   outline.js — the cached per-body vector renderer:
//     - first paint immediate; damage rebuilds staggered by budget
//     - steady state is transform-only (no re-record)
//     - ping flash restyles, then re-records white once
//     - pure-platinum motes and the ship are skipped
//     - seam ghosts share the main outline's geometry, shifted one period
//     - vanished bodies get their Graphics swept

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { RigidBody, PGM_VAL } from '../deploy/platinumbelt/bodies.js';
import { syncOutlines } from '../deploy/platinumbelt/outline.js';

let failures = 0;
const check = (ok, msg) => {
    if (!ok) { failures++; console.log('FAIL ' + msg); } else console.log('ok   ' + msg);
};

// ---------------- tracer layer (computeContours) ----------------
const simScene = { W: 800, bodies: [], gravel: [] };

const area = pts => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
};
const isCycle = pts => {
    if (pts.length < 3) return false;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        if (p.x === q.x && p.y === q.y) return false;
    }
    return true;
};
const loopsCentroid = loops => {
    let A = 0, cx = 0, cy = 0;
    for (const pts of loops) {
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            const cr = p.x * q.y - q.x * p.y;
            A += cr; cx += (p.x + q.x) * cr; cy += (p.y + q.y) * cr;
        }
    }
    A /= 2;
    return { x: cx / (6 * A), y: cy / (6 * A) };
};
const bodyFromCells = (gw, gh, fn, x = 400, y = 300) => {
    const b = new RigidBody(simScene, gw, gh, x, y);
    for (let gy = 0; gy < gh; gy++)
        for (let gx = 0; gx < gw; gx++)
            if (fn(gx, gy)) b.cells[gy * gw + gx] = 1;
    b.recompute();
    return b;
};

// single cell: 1 outer, 4 corners, unit area
{
    const b = bodyFromCells(8, 8, (x, y) => x === 4 && y === 4);
    const c = b.computeContours();
    check(c.outers.length === 1 && c.holes.length === 0,
        `cell: 1 outer, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    check(c.outers[0].length === 4, `cell: 4 corners (got ${c.outers[0].length})`);
    check(Math.abs(area(c.outers[0]) - 1) < 1e-9, `cell: area 1 (got ${area(c.outers[0])})`);
    check(isCycle(c.outers[0]), 'cell: proper cycle');
}

// solid rect: one loop, four corners, exact area, positive winding
{
    const b = bodyFromCells(10, 8, (x, y) => x >= 2 && x < 8 && y >= 2 && y < 6);
    const c = b.computeContours();
    check(c.outers.length === 1 && c.holes.length === 0,
        `rect: 1 outer, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    check(c.outers[0].length === 4, `rect: collinear merge to 4 corners (got ${c.outers[0].length})`);
    check(isCycle(c.outers[0]), 'rect: proper cycle');
    check(Math.abs(area(c.outers[0]) - 24) < 1e-9, `rect: area 24 (got ${area(c.outers[0])})`);
    check(area(c.outers[0]) > 0, 'rect: outer winding positive (screen-clockwise)');
}

// holed rect: hole wound opposite, exact areas
{
    const b = bodyFromCells(10, 8, (x, y) => x >= 2 && x < 8 && y >= 2 && y < 6 &&
        !(x >= 4 && x < 6 && y >= 3 && y < 5));
    const c = b.computeContours();
    check(c.outers.length === 1 && c.holes.length === 1,
        `holed: 1 outer + 1 hole (got ${c.outers.length}/${c.holes.length})`);
    check(Math.abs(area(c.outers[0]) - 24) < 1e-9, `holed: outer spans 24 cells (got ${area(c.outers[0])})`);
    check(Math.abs(area(c.holes[0]) + 4) < 1e-9, `holed: hole area 4 (got ${area(c.holes[0])})`);
    check(area(c.holes[0]) < 0, 'holed: hole winding negative');
}

// diagonal pinch: two corner-touching cells stay two separate proper loops
{
    const b = bodyFromCells(10, 10, (x, y) => (x === 5 && y === 5) || (x === 6 && y === 6));
    const c = b.computeContours();
    check(c.outers.length === 2 && c.holes.length === 0,
        `pinch: 2 outers, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    check(c.outers.every(l => isCycle(l) && l.length === 4), 'pinch: both loops proper 4-corner cycles');
    check(Math.abs(area(c.outers[0])) + Math.abs(area(c.outers[1])) === 2,
        'pinch: combined area 2');
}

// disjoint regions: separate outers, no hole misclassification
{
    const b = bodyFromCells(16, 16, (x, y) =>
        (x >= 2 && x < 5 && y >= 2 && y < 5) || (x >= 9 && x < 12 && y >= 9 && y < 12));
    const c = b.computeContours();
    check(c.outers.length === 2 && c.holes.length === 0,
        `disjoint: 2 outers, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    check(Math.abs(area(c.outers[0]) - 9) < 1e-9 && Math.abs(area(c.outers[1]) - 9) < 1e-9,
        'disjoint: each blob area 9');
}

// drilled channel: a through-tunnel splits the outline into two outers
{
    const b = bodyFromCells(12, 5, (x, y) => x >= 2 && x < 10 && y >= 1 && y < 4 && x !== 5);
    const c = b.computeContours();
    check(c.outers.length === 2 && c.holes.length === 0,
        `channel: 2 outers, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    const a = area(c.outers[0]) + area(c.outers[1]);
    check(Math.abs(a - 21) < 1e-9, `channel: total area 21 (got ${a})`);
}

// disc: single loop, area matches cells, DP keeps the vertex count sane,
// and the trace is com-centered so l2w lays it on the sim body exactly
{
    const b = bodyFromCells(60, 60, (x, y) => Math.hypot(x + 0.5 - 30, y + 0.5 - 30) < 12);
    let n = 0;
    for (let i = 0; i < b.cells.length; i++) if (b.cells[i]) n++;
    const c = b.computeContours();
    const all = c.outers.concat(c.holes);
    check(c.outers.length === 1 && c.holes.length === 0,
        `disc: 1 outer, 0 holes (got ${c.outers.length}/${c.holes.length})`);
    check(all.every(isCycle), 'disc: every loop a proper cycle');
    const dev = Math.abs(area(c.outers[0]) - n) / n;
    check(dev < 0.03, `disc: outline area within 3% of cell count ${n} (dev ${(dev * 100).toFixed(1)}%)`);
    check(c.outers[0].length <= 60, `disc: DP collapsed the staircase (${c.outers[0].length} verts)`);
    const cen = loopsCentroid(all);
    const d = Math.hypot(cen.x - b.comLocal.x, cen.y - b.comLocal.y);
    check(d < 0.6, `disc: outline centroid on sim com (d=${d.toFixed(2)}px)`);
    let worst = 0;
    for (const p of [c.outers[0][0], c.outers[0][1], c.outers[0][Math.floor(c.outers[0].length / 2)]]) {
        const w = b.l2w(p.x, p.y);
        worst = Math.max(worst,
            Math.hypot(w.x - (b.x + p.x - b.comLocal.x), w.y - (b.y + p.y - b.comLocal.y)));
    }
    check(worst < 1e-9, 'disc: l2w maps loop verts rigidly (angle 0)');
}

// cache keyed on shapeVersion; erosion re-traces. A shallow corner bite is
// fair game for the eps=0.75 DP smoothing (render approximation by design),
// so the contract asserted here is: rebuild happens, one outer remains, and
// area tracks the cells within DP tolerance.
{
    const b = bodyFromCells(10, 8, (x, y) => x >= 2 && x < 8 && y >= 2 && y < 6);
    const c1 = b.computeContours();
    check(b.computeContours() === c1, 'cache: unchanged shape returns the same contours object');
    b.setCell(7, 5, 0);                      // chew a corner bite
    b.setCell(7, 4, 0);
    const c2 = b.computeContours();
    check(c2 !== c1, 'cache: cell change rebuilds contours');
    check(c2.outers.length === 1, `erosion: still one outer (got ${c2.outers.length})`);
    check(Math.abs(area(c2.outers[0]) - 22) < 1.5, `erosion: area tracks cells within DP tolerance (got ${area(c2.outers[0])})`);
}

// ---------------- renderer layer (outline.js) ----------------
const makeGfx = () => {
    const o = {
        x: 0, y: 0, rotation: 0, visible: true, destroyed: false, depth: 0,
        fills: 0, lines: 0, clears: 0, lastStyle: null, lastFill: null,
        clear() { o.clears++; o.fills = 0; o.lines = 0; return o; },
        fillStyle() { return o; },
        lineStyle(w, rgb, a) { o.lastStyle = [w, rgb, a]; return o; },
        fillPoints(pts, close) { o.fills++; o.lastFill = { n: pts.length, close }; return o; },
        lineBetween() { o.lines++; return o; },
        setDepth(d) { o.depth = d; return o; },
        setVisible(v) { o.visible = v !== false; return o; },
        destroy() { o.destroyed = true; return o; }
    };
    return o;
};
const renderScene = bodies => {
    const s = { W: 800, bodies, gfx: [] };
    s.add = { graphics() { const g = makeGfx(); s.gfx.push(g); return g; } };
    return s;
};
const rockAt = (x, y) => {
    const b = new RigidBody(simScene, 10, 8, x, y);
    for (let gy = 2; gy < 6; gy++)
        for (let gx = 2; gx < 8; gx++)
            b.cells[gy * b.gw + gx] = 1;
    b.recompute();
    return b;
};

// first paint: immediate, full record, rides the body transform
{
    const b = rockAt(400, 300);
    const s = renderScene([b]);
    syncOutlines(s);
    check(s.gfx.length === 1, `first paint: one Graphics (got ${s.gfx.length})`);
    const g = s.gfx[0];
    check(g.fills === 1 && g.lines === 4, `first paint: rect recorded as 1 fill + 4 segments (got ${g.fills}/${g.lines})`);
    check(g.depth === 4, 'first paint: outline at depth 4');
    check(g.x === 400 && g.y === 300 && g.rotation === 0, 'first paint: rides the body transform');
    check(g.lastStyle[0] === 1.5 && g.lastStyle[1] === 0xffffff, 'first paint: white 1.5px stroke');
    // steady state: moving the body must NOT re-record
    const clears = g.clears;
    b.x += 12; b.y -= 3; b.angle = 0.7;
    syncOutlines(s);
    check(g.clears === clears, 'steady state: transform-only update (no re-record)');
    check(g.x === 412 && g.y === 297 && g.rotation === 0.7, 'steady state: transform tracks the body');
}

// rebuild budget: damage stagger, deferred body caught next frame
{
    const bs = [rockAt(100, 100), rockAt(300, 100), rockAt(500, 100)];
    const s = renderScene(bs);
    syncOutlines(s);
    const clears0 = s.gfx.map(g => g.clears);
    for (const b of bs) b.setCell(4, 3, 4);          // crush a cell: shapeVersion bumps
    syncOutlines(s);                                  // budget 2
    const c1 = s.gfx.map(g => g.clears);
    check(c1[0] === clears0[0] + 1 && c1[1] === clears0[1] + 1 && c1[2] === clears0[2],
        `budget: two rebuilds, one deferred (clears ${c1})`);
    syncOutlines(s);                                  // deferred body catches up
    const c2 = s.gfx.map(g => g.clears);
    check(c2[2] === clears0[2] + 1, `budget: deferred rebuild lands next frame (clears ${c2})`);
}

// ping flash restyles, then falls back to white exactly once
{
    const b = rockAt(200, 400);
    const s = renderScene([b]);
    syncOutlines(s);
    const g = s.gfx[0];
    b.flash = 0.5;
    syncOutlines(s);
    const cyan = g.lastStyle;
    check(g.clears === 2 && cyan[0] === 2 && cyan[1] === 0x9ffcf0,
        `flash: restyled cyan while ping-lit (style ${JSON.stringify(cyan)})`);
    check(Math.abs(cyan[2] - (0.45 + 0.55 * Math.min(1, 0.5 * 1.6))) < 1e-9,
        `flash: alpha ramps with b.flash (a=${cyan[2]})`);
    b.flash = 0;
    syncOutlines(s);
    check(g.clears === 3 && g.lastStyle[1] === 0xffffff, 'flash: one white re-record when it ends');
    syncOutlines(s);
    check(g.clears === 3, 'flash: stable after fallback (no thrash)');
}

// pure-platinum motes and the ship are skipped
{
    const mote = new RigidBody(simScene, 4, 4, 100, 100);
    mote.cells[5] = PGM_VAL; mote.cells[6] = PGM_VAL;
    mote.cells[9] = PGM_VAL; mote.cells[10] = PGM_VAL;
    mote.pgms.push({ id: 1, cells: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }], exposed: true });
    mote.recompute();
    const ship = new RigidBody(simScene, 25, 17, 400, 600);
    ship.isShip = true;
    ship.cells.fill(1);
    ship.recompute();
    const s = renderScene([mote, ship]);
    syncOutlines(s);
    check(s.gfx.length === 0, `skip: no outline for motes/ship (got ${s.gfx.length} Graphics)`);
}

// seam ghosts: same recorded geometry, shifted one period
{
    const b = rockAt(3, 400);                        // hard against the left seam
    const s = renderScene([b]);
    syncOutlines(s);
    const live = s.gfx.filter(g => !g.destroyed);
    check(live.length === 2, `ghost: main + seam ghost (got ${live.length} Graphics)`);
    const main = live[0], ghost = live[1];
    check(Math.abs(main.x - b.x) < 1e-9 && Math.abs(main.y - b.y) < 1e-9, 'ghost: main rides the body');
    check(Math.abs(ghost.x - (b.x + 800)) < 1e-9 && Math.abs(ghost.y - b.y) < 1e-9,
        `ghost: translated one period across the seam (x=${ghost.x})`);
    check(ghost.fills === main.fills && ghost.lines === main.lines,
        'ghost: same recorded geometry as main (no giant seam copies)');
    // drift clear of the seam: ghost hides
    b.x = 500;
    syncOutlines(s);
    check(ghost.visible === false, 'ghost: hides once clear of the seam');
}

// sweep: vanished bodies lose their Graphics
{
    const b = rockAt(400, 300);
    const s = renderScene([b]);
    syncOutlines(s);
    check(s.gfx.length === 1 && !s.gfx[0].destroyed, 'sweep: outline alive while body listed');
    b.destroyed = true;                              // sim destroyed it this frame
    syncOutlines(s);
    check(s.gfx[0].destroyed, 'sweep: destroyed body outline reclaimed (no ghost rock)');
}

if (failures) { console.log('outlinetest: ' + failures + ' failure(s)'); process.exit(1); }
console.log('outlinetest: PASS — traces closed/wound/merged, renderer cached and budgeted');

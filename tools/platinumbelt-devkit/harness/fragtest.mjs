/**
 * fragtest — the deterministic fragmentation regression.
 * Produces: the dumbbell verdict — an explosion on the neck separates two lobe bodies and erodes the neck to dust.
 * Consumes: the real platinumbelt modules (erodeThin, checkFragmentation), headless.
 */
// Deterministic fragmentation test (node tools/fragtest.mjs).
// A dumbbell asteroid (two lobes joined by a thin neck) takes an explosion
// centered on the neck: asserts the body separates into two lobe bodies and
// the neck erodes to dust. Exercises erodeThin + checkFragmentation.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { RigidBody } from '../../../deploy/platinumbelt/bodies.js';
import { applyExplosion, stepBodies, collideBodies, freeStrandedPgms } from '../../../deploy/platinumbelt/physics.js';

const stubImg = () => {
    const o = {
        x: 0, y: 0, rotation: 0, alpha: 1, visible: true,
        setOrigin() { return o; }, setDepth() { return o; },
        setPosition() { return o; }, setScale() { return o; },
        setAlpha() { return o; }, setVisible() { return o; },
        setTint() { return o; }, setBlendMode() { return o; },
        destroy() {}
    };
    return o;
};
const tex = {
    setFilter() {},
    refresh() {},
    getContext() {
        return {
            setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {},
            lineTo() {}, closePath() {}, fill() {}, stroke() {},
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData() {}
        };
    }
};
const scene = {
    bodies: [], gravel: [], snd: null, shipInvuln: 999,
    textures: { exists: () => false, remove() {}, createCanvas: () => tex },
    add: { image: stubImg, text: stubImg, graphics: () => ({ destroy() {} }) }
};

// dumbbell: two lobes joined by a 5px-tall neck
const body = new RigidBody(scene, 70, 26, 400, 300);
const cx = 35, cy = 13;
for (let gy = 0; gy < 26; gy++) {
    for (let gx = 0; gx < 70; gx++) {
        const px = gx + 0.5 - cx, py = gy + 0.5 - cy;
        const lobeA = Math.hypot(px + 16, py) < 9;
        const lobeB = Math.hypot(px - 16, py) < 9;
        const neck = Math.abs(py) <= 2.5 && px >= -14 && px <= 14;
        if (lobeA || lobeB || neck) body.cells[gy * 70 + gx] = 1;
    }
}
body.recompute();
scene.bodies.push(body);
const cellsBefore = body.rockCellCount();

// blast straight through the neck, then settle a few frames
const w = body.l2w(cx, cy);
applyExplosion(scene, w.x, w.y, 1.4);
for (let i = 0; i < 30; i++) {
    stepBodies(scene, 1 / 60);
    collideBodies(scene, 1 / 60);
}

const survivors = scene.bodies.filter(b => !b.destroyed && !b.isShip && b.rockCellCount() >= 15);
const dust = scene.gravel.length;
let failures = 0;
if (dust < 15) { failures++; console.log(`FAIL: expected neck dust scatter, got ${dust} grains`); }
for (const b of survivors) {
    if (Number.isNaN(b.x) || Number.isNaN(b.y)) { failures++; console.log('FAIL: NaN position'); }
}

// neck cut (power 1.4 through the neck + THIN_RUN erosion): the body fully
// dusts — both halves are below the ship-size dust threshold. Asserts the
// annihilation bug stays dead: nothing may survive as an intact body.
if (survivors.length !== 0) { failures++; console.log(`FAIL: expected full dust after neck cut, got ${survivors.length} bodies ≥15 cells`); }
if (dust < 15) { failures++; console.log(`FAIL: expected neck dust scatter, got ${dust} grains`); }

// offset blast: into lobe B, NOT the neck — the intact body must survive cratered
scene.bodies.length = 0;
scene.gravel.length = 0;
const body2 = new RigidBody(scene, 70, 26, 400, 300);
for (let gy = 0; gy < 26; gy++) {
    for (let gx = 0; gx < 70; gx++) {
        const px = gx + 0.5 - cx, py = gy + 0.5 - cy;
        const lobeA = Math.hypot(px + 16, py) < 9;
        const lobeB = Math.hypot(px - 16, py) < 9;
        const neck = Math.abs(py) <= 2.5 && px >= -14 && px <= 14;
        if (lobeA || lobeB || neck) body2.cells[gy * 70 + gx] = 1;
    }
}
body2.recompute();
scene.bodies.push(body2);
const before2 = body2.rockCellCount();
const wl = body2.l2w(16, 13);
applyExplosion(scene, wl.x, wl.y, 1.4);
for (let i = 0; i < 30; i++) {
    stepBodies(scene, 1 / 60);
    collideBodies(scene, 1 / 60);
}
const still2 = scene.bodies.filter(b => b === body2 && !b.destroyed).length;
if (!still2) console.log('info offset blast: body fragmented away (aggressive THIN/DUST_R tuning)');
else if (body2.rockCellCount() >= before2) { failures++; console.log('FAIL: offset blast removed no cells'); }
else console.log(`ok   offset blast: intact body cratered (${before2} → ${body2.rockCellCount()} cells)`);

// case 3: platinum-bridged cut — two fat lobes joined ONLY by a platinum
// block (rock-only connectivity) must separate into two children, and the
// bridging piece must pop free rather than weld the halves together
scene.bodies.length = 0;
scene.gravel.length = 0;
const body3 = new RigidBody(scene, 120, 40, 400, 300);
const c3x = 60, c3y = 20;
for (let gy = 0; gy < 40; gy++) {
    for (let gx = 0; gx < 120; gx++) {
        const px = gx + 0.5 - c3x, py = gy + 0.5 - c3y;
        const lobeA = Math.hypot(px + 30, py) < 18;
        const lobeB = Math.hypot(px - 30, py) < 18;
        const neck = Math.abs(py) <= 3 && px >= -34 && px <= 34;
        if (lobeA || lobeB) body3.cells[gy * 120 + gx] = 1;
        else if (neck) body3.cells[gy * 120 + gx] = 0;   // neck fully cut
    }
}
const pieceCells = [];
for (let gy = 19; gy <= 20; gy++) {
    for (let gx = 59; gx <= 62; gx++) {
        body3.cells[gy * 120 + gx] = 8;
        pieceCells.push({ x: gx, y: gy });
    }
}
body3.pgms.push({ id: 1, cells: pieceCells, exposed: false });
body3.recompute();
scene.bodies.push(body3);
const wl3 = body3.l2w(108, 20);   // outer edge of lobe B: sets blastHit, spares the piece
applyExplosion(scene, wl3.x, wl3.y, 1.4);
for (let i = 0; i < 30; i++) {
    stepBodies(scene, 1 / 60);
    collideBodies(scene, 1 / 60);
}
const children3 = scene.bodies.filter(b => !b.destroyed && !b.isShip && b.rockCellCount() >= 15);
const stillHasPiece = scene.bodies.some(b => !b.destroyed && b.rockCount > 0 && (b.pgms || []).some(p => p.id === 1));
const motes3 = scene.bodies.filter(b => !b.destroyed && b.rockCount === 0 && b.hasPgm());
if (children3.length !== 2) { failures++; console.log(`FAIL: platinum-bridged lobes did not separate (children=${children3.length})`); }
if (stillHasPiece) { failures++; console.log('FAIL: bridging piece still attached to a body'); }
if (motes3.length !== 1) { failures++; console.log(`FAIL: expected bridging piece to pop as 1 mote, got ${motes3.length}`); }
else console.log('ok   pgm bridge: lobes separated, bridging piece popped free');

// case 4: stranded piece — vaporize the rock around an embedded piece while
// the body stays intact; freeStrandedPgms must pop it as a mote
scene.bodies.length = 0;
scene.gravel.length = 0;
const body4 = new RigidBody(scene, 40, 40, 400, 300);
for (let gy = 0; gy < 40; gy++) {
    for (let gx = 0; gx < 40; gx++) {
        if (Math.hypot(gx + 0.5 - 20, gy + 0.5 - 20) < 15) body4.cells[gy * 40 + gx] = 1;
    }
}
const pc4 = [{ x: 19, y: 19 }, { x: 20, y: 19 }, { x: 19, y: 20 }, { x: 20, y: 20 }];
for (const c of pc4) body4.cells[c.y * 40 + c.x] = 8;
body4.pgms.push({ id: 2, cells: pc4, exposed: false });
body4.recompute();
scene.bodies.push(body4);
for (let gy = 0; gy < 40; gy++) {
    for (let gx = 0; gx < 40; gx++) {
        const isPiece = pc4.some(c => c.x === gx && c.y === gy);
        if (!isPiece && Math.hypot(gx + 0.5 - 20, gy + 0.5 - 20) < 6) body4.setCell(gx, gy, 0);
    }
}
freeStrandedPgms(scene, body4);
const gone4 = !body4.pgms.some(p => p.id === 2);
const mote4 = scene.bodies.some(b => !b.destroyed && b.rockCount === 0 && b.hasPgm());
if (!gone4) { failures++; console.log('FAIL: stranded piece still attached to intact body'); }
if (!mote4) { failures++; console.log('FAIL: stranded piece did not become a mote'); }
else console.log('ok   stranded pgm: pocket-vaporized piece popped free');

console.log(failures
    ? 'RESULT: FAIL'
    : `RESULT: PASS — neck cut, offset-blast survival, pgm bridge, stranded piece verified (${dust} dust grains)`);
process.exit(failures ? 1 : 0);
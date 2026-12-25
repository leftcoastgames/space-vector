/**
 * seamtest — the screen-seam collision regression.
 * Produces: the verdict that a PGM mote (and a ship) crossing the screen seam collides with an asteroid parked on the opposite edge, plus NaN safety.
 * Consumes: the real platinumbelt sim modules, headless.
 */
// Deterministic seam-collision regression test (node tools/seamtest.mjs).
// A PGM mote launched across the screen seam must collide with an asteroid
// parked on the opposite edge — the exact arrangement that used to phase
// straight through. Also checks a ship across the seam, and NaN safety.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAsteroid, makeShip, makePgmMote } from '../deploy/platinumbelt/bodies.js';
import { collideBodies } from '../deploy/platinumbelt/physics.js';

// minimal Phaser global + scene stubs: outline.js lazily creates Graphics via
// add.graphics on syncOutlines, but the physics itself never renders
globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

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
    bodies: [], gravel: [], snd: null,
    textures: { exists: () => false, remove() {}, createCanvas: () => tex },
    add: { image: stubImg, text: stubImg, graphics: () => ({ destroy() {} }) }
};

// asteroid parked at the left screen edge; bodies launched from the right
// screen edge at various speeds — adjacent across the seam, no true overlap
const rock = makeAsteroid(scene, 5, 400, 26, 0, 0, 0);
scene.bodies.push(rock);

let failures = 0, checks = 0;
const cases = [];
for (const speed of [20, 60, 120, 240]) {
    for (const yoff of [-12, 0, 12]) cases.push({ kind: 'mote', speed, yoff });
}
cases.push({ kind: 'ship', speed: 60, yoff: 0 }, { kind: 'ship', speed: 150, yoff: 0 });

for (const c of cases) {
    // fresh field per case: rock + mover, split children truncated afterwards
    scene.bodies.length = 0;
    const rock = makeAsteroid(scene, 5, 400, 26, 0, 0, 0);
    scene.bodies.push(rock);
    const mover = c.kind === 'ship'
        ? makeShip(scene, 795, 400 + c.yoff)
        : makePgmMote(scene, 795, 400 + c.yoff, c.speed, 0);
    if (c.kind === 'ship') mover.vx = c.speed;
    scene.bodies.push(mover);
    const vx0 = mover.vx;
    let collided = false, wrapped = false, nan = false;

    for (let i = 0; i < 600 && !collided; i++) {
        collideBodies(scene, 1 / 60);
        // a contact event = the collision response changed the mover's velocity
        if (!mover.destroyed && Math.abs(mover.vx - vx0) > 5) collided = true;
        for (const b of scene.bodies) {
            if (b.destroyed) continue;
            b.x += b.vx / 60; b.y += b.vy / 60;
            b.angle += b.av / 60;
            if (Number.isNaN(b.x) || Number.isNaN(b.y)) nan = true;
            // wrap on each body's own torus, like stepBodies
            if (b.x < b.wrapMin) { b.x += b.period; if (b === mover) wrapped = true; }
            else if (b.x > b.wrapMax) { b.x -= b.period; if (b === mover) wrapped = true; }
            if (b.y < b.wrapMin) b.y += b.period;
            else if (b.y > b.wrapMax) b.y -= b.period;
        }
        if (mover.destroyed) break;
    }

    checks++;
    const tag = `${c.kind} speed=${c.speed} yoff=${c.yoff}`;
    if (nan) { failures++; console.log(`FAIL ${tag}: NaN position`); }
    else if (mover.destroyed) { failures++; console.log(`FAIL ${tag}: mover destroyed`); }
    else if (collided) console.log(`ok   ${tag}: contact at seam, vx ${vx0} → ${mover.vx.toFixed(1)} at x=${mover.x.toFixed(1)}`);
    else { failures++; console.log(`FAIL ${tag}: no contact in 600 frames (x=${mover.x.toFixed(1)}, vx=${mover.vx.toFixed(2)})`); }
    scene.bodies.length = 0;
}
scene.bodies = [];
console.log(failures ? `RESULT: FAIL (${failures}/${checks})` : `RESULT: PASS (${checks}/${checks})`);
process.exit(failures ? 1 : 0);
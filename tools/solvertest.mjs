/**
 * solvertest — the solver-vs-gameplay regression.
 * Produces: the verdict that the solver's prediction (embed point + split verdict) matches what the real bullet pipeline does to a known-strength fault rock.
 * Consumes: the real platinumbelt bodies and bullet pipeline, headless.
 */
// Solver-vs-gameplay regression test (node tools/solvertest.mjs).
// A handmade rock with a known-strength fault drifts on the aim line: the
// solver's prediction (embed point + split verdict) must match what actually
// happens when the same shot is fired through the real bullet pipeline.

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { RigidBody } from '../deploy/platinumbelt/bodies.js';
import { computePrediction } from '../deploy/platinumbelt/solver.js';
import { fireBullet, updateBullets } from '../deploy/platinumbelt/bullets.js';
import { stepBodies } from '../deploy/platinumbelt/physics.js';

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
/** A minimal scene stub that the real sim modules accept. */
function makeScene() {
    return {
        W: 800,
        bodies: [], gravel: [], bullets: [], snd: null,
        barrelSide: 0, bulletCooldown: 0, shotsFired: 0,
        textures: { exists: () => false, remove() {}, createCanvas: () => tex },
        add: { image: stubImg, text: stubImg, graphics: () => ({ destroy() {} }) },
        ship: { x: 400, y: 720, angle: -Math.PI / 2, vx: 0, vy: 0, av: 0 }
    };
}

// round rock (R28) with one known fault through the middle
/** A 60x60 rock with the requested fault strength, parked on the aim line. */
function makeRock(scene, strength) {
    const body = new RigidBody(scene, 60, 60, 400, 320);
    for (let gy = 0; gy < 60; gy++)
        for (let gx = 0; gx < 60; gx++)
            if (Math.hypot(gx + 0.5 - 30, gy + 0.5 - 30) < 28) body.cells[gy * 60 + gx] = 1;
    body.faults.push({ ax: 14, ay: 30, bx: 46, by: 30, strength, failed: false });
    body.vx = 0; body.vy = -11; body.av = 0;      // steady-state drift, up-field
    body.recompute();
    scene.bodies.push(body);
    return body;
}

let failures = 0;
const check = (ok, msg) => { if (!ok) { failures++; console.log('FAIL: ' + msg); } };
const aim = sc => [Math.cos(sc.ship.angle), Math.sin(sc.ship.angle)];

// ---- case 1: weak fault — solver predicts a split, gameplay must split ----
{
    const scene = makeScene();
    const rock = makeRock(scene, 0.2);
    const [fx, fy] = aim(scene);
    const pred = computePrediction(scene, fx, fy);
    check(pred && pred.events.some(e => e.kind === 'embed'), 'case1: solver predicts an embed');
    const ev = pred && pred.events.find(e => e.kind === 'embed');
    check(ev && ev.splits.length === 1,
        'case1: solver predicts the weak fault split (got ' + (ev ? ev.splits.length : 'no embed') + ')');

    fireBullet(scene);
    let embed = null, exploded = false;
    for (let f = 0; f < 600 && !exploded; f++) {
        stepBodies(scene, 1 / 60);
        updateBullets(scene, 1 / 60);
        const b = scene.bullets[0];
        if (b && b.embedded && !embed) {
            embed = { x: b.x, y: b.y, body: b.embedded.body, rockDead: rock.destroyed };
        }
        if (!scene.bullets.length && embed) exploded = true;
    }
    check(embed, 'case1: round actually embeds');
    check(embed && embed.body === rock, 'case1: embeds in the intended rock');
    if (ev && embed) {
        const d = Math.hypot(ev.x - embed.x, ev.y - embed.y);
        check(d < 12, 'case1: predicted embed point within 12px of real (d=' + d.toFixed(1) + ')');
        check(embed.rockDead === (ev.splits.length > 0), 'case1: split verdict matches reality');
    }
    check(exploded, 'case1: fuse detonates');
}

// ---- case 2: strong fault — solver predicts NO split, gameplay must not split ----
{
    const scene = makeScene();
    const rock = makeRock(scene, 200);
    const [fx, fy] = aim(scene);
    const pred = computePrediction(scene, fx, fy);
    const ev = pred && pred.events.find(e => e.kind === 'embed');
    check(ev && ev.splits.length === 0, 'case2: solver predicts no split (got ' + (ev ? ev.splits.length : 'no embed') + ')');

    fireBullet(scene);
    let embed = null;
    for (let f = 0; f < 600; f++) {
        stepBodies(scene, 1 / 60);
        updateBullets(scene, 1 / 60);
        const b = scene.bullets[0];
        if (b && b.embedded && !embed) embed = { rockDead: rock.destroyed };
    }
    check(embed, 'case2: round embeds');
    check(embed && embed.rockDead === false, 'case2: intact rock survives the embed (no rupture)');
}

// ---- case 3: empty ray — solver stays hidden ----
{
    const scene = makeScene();
    const rock = makeRock(scene, 0.2);
    rock.x = 100; rock.y = 100; rock.vx = 0; rock.vy = 0;   // far off the aim line
    const [fx, fy] = aim(scene);
    const pred = computePrediction(scene, fx, fy);
    check(pred === null, 'case3: solver hidden on empty ray (got ' + (pred ? 'prediction' : 'null') + ')');
}

if (failures) { console.log('solvertest: ' + failures + ' failure(s)'); process.exit(1); }
console.log('solvertest: PASS');
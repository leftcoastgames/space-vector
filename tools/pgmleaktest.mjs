/**
 * pgmleaktest — the PGM-leak regression test.
 * Produces: the invariants that keep the stuck-ORE counter and ghost-rock bug dead, driven through the real modules.
 * Consumes: the real platinumbelt sim modules (bodies/bullets/physics) with Phaser and rendering stubbed; headless.
 */
// PGM-leak regression test (node tools/pgmleaktest.mjs).
// Reproduces the bug chain behind the stuck ORE counter and the ghost rocks,
// then asserts the invariants that keep it dead. Drives the real modules
// headlessly (Phaser + rendering stubbed; sim code untouched):
//
//   A0  a round fired at a buried vein actually embeds (setup sanity)
//   A1  AT EMBED, PRE-FUSE: every vein grid cell still holds PGM_VAL. The old
//       tunnel path ate piece cells with no PGM guard -> invisible husks that
//       availablePgm() counts forever. (This is the discriminator: the fuse
//       blast is allowed to remove a piece, but only via the properly
//       accounted path — removePgm + onPgmLost.)
//   A2  no onPgmLost has fired up to the embed: platinum is never destroyed
//       silently OR loudly by tunneling
//   A3  end-state conservation: live pgm cells + properly-removed pieces
//       account for the whole vein
//   A4  end-state reachability: the vein ends exposed on its host, popped as
//       a free/collectible mote, or properly removed (sector clearable)
//   B   a body drained to mass 0 has its sprite destroyed by recompute()
//       (the old code only flagged destroyed -> motionless ghost rock)
//   C   a husk piece entry (zero live grid cells) counts 0 grams, so
//       availablePgm() can never stick above 0 (permanent wave soft-lock)

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { RigidBody, PGM_VAL, PGM_GRAMS } from '../deploy/platinumbelt/bodies.js';
import { fireBullet, updateBullets } from '../deploy/platinumbelt/bullets.js';
import { stepBodies, collideBodies } from '../deploy/platinumbelt/physics.js';
import { syncOutlines } from '../deploy/platinumbelt/outline.js';

const stubImg = () => {
    const o = {
        x: 0, y: 0, rotation: 0, alpha: 1, visible: true, destroyed: false,
        scaleX: 1, scaleY: 1,
        setOrigin() { return o; }, setDepth() { return o; },
        setPosition() { return o; }, setScale(sx, sy) { o.scaleX = sx; o.scaleY = sy !== undefined ? sy : sx; return o; },
        setAlpha() { return o; }, setVisible(v) { o.visible = v !== false; return o; },
        setTint() { return o; }, setBlendMode() { return o; },
        destroy() { o.destroyed = true; }
    };
    return o;
};
const stubGfx = () => {
    const o = {
        x: 0, y: 0, rotation: 0, visible: true, destroyed: false, depth: 0,
        fills: 0, lines: 0, clears: 0,
        clear() { o.clears++; o.fills = 0; o.lines = 0; return o; },
        fillStyle() { return o; },
        lineStyle() { return o; },
        fillPoints() { o.fills++; return o; },
        lineBetween() { o.lines++; return o; },
        setDepth(d) { o.depth = d; return o; },
        setVisible(v) { o.visible = v !== false; return o; },
        destroy() { o.destroyed = true; return o; }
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
/** A minimal scene stub (800px world, empty bodies/gravel/bullets) that the real sim modules accept. */
function makeScene() {
    const scene = {
        W: 800,
        bodies: [], gravel: [], bullets: [], snd: null,
        barrelSide: 0, bulletCooldown: 0, shotsFired: 0,
        pgmPiecesLost: 0,
        gfx: [],
        textures: { exists: () => false, remove() {}, createCanvas: () => tex },
        fxSpark: () => {},
        onPgmLost(count) { this.pgmPiecesLost += count; },
        ship: { x: 400, y: 706, angle: -Math.PI / 2, vx: 0, vy: 0, av: 0 }
    };
    scene.add = {
        image: stubImg, text: stubImg,
        graphics() { const g = stubGfx(); scene.gfx.push(g); return g; }
    };
    return scene;
}

// static round rock (R28 disc) with a buried 3x2 platinum vein on the ship's
// aim line, ~8 cells behind the near face
/** A 60x60 vein rock at (x, y) — the ore body the leak scenario erodes. */
function makeVeinRock(scene, x, y) {
    const body = new RigidBody(scene, 60, 60, x, y);
    for (let gy = 0; gy < 60; gy++)
        for (let gx = 0; gx < 60; gx++)
            if (Math.hypot(gx + 0.5 - 30, gy + 0.5 - 30) < 28) body.cells[gy * 60 + gx] = 1;
    const vein = [];
    // ~12px behind the entry face on the round's barrel column (fireBullet
    // spawns at ship.x + 4 = 404 -> local gx ~34): the round is still far
    // above embed speed there, so the tunnel must drill straight through it
    for (let gy = 44; gy <= 45; gy++)
        for (let gx = 32; gx <= 34; gx++) {
            body.cells[gy * 60 + gx] = PGM_VAL;
            vein.push({ x: gx, y: gy });
        }
    body.pgms.push({ id: 1, cells: vein, exposed: false });
    body.vx = 0; body.vy = 0; body.av = 0;
    body.recompute();
    scene.bodies.push(body);
    return { body, vein };
}

/** Counts undestroyed PGM motes — the leak verdict asserts the count lands back at zero. */
function countLivePgms(scene) {
    let live = 0;
    for (const b of scene.bodies) {
        if (b.destroyed) continue;
        for (const p of b.pgms)
            for (const c of p.cells)
                if (b.cell(c.x, c.y) === PGM_VAL) live++;
    }
    return live;
}

let failures = 0;
const check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) failures++; };

// ---- A: single vein-piercing shot, asserted at embed time (pre-fuse) ----
{
    const scene = makeScene();
    const { vein } = makeVeinRock(scene, 400, 350);
    fireBullet(scene);
    let embedded = null;
    for (let f = 0; f < 300 && scene.bullets.length && !embedded; f++) {
        stepBodies(scene, 1 / 60);
        updateBullets(scene, 1 / 60);
        const b = scene.bullets[0];
        if (b && b.embedded) {
            // fuse has NOT run yet: the only mutation so far is the tunnel
            embedded = { x: b.x, y: b.y };
        }
    }
    check(embedded, 'A0 round embeds in the vein rock');
    const liveAtEmbed = countLivePgms(scene);
    check(liveAtEmbed === vein.length,
        `A1 all ${vein.length} vein cells intact at embed, pre-fuse (found ${liveAtEmbed} live)`);
    check(scene.pgmPiecesLost === 0,
        `A2 no onPgmLost up to the embed (${scene.pgmPiecesLost} fired)`);

    // let the fuse detonate and the field settle
    for (let f = 0; f < 120 && scene.bullets.length; f++) {
        stepBodies(scene, 1 / 60);
        updateBullets(scene, 1 / 60);
    }
    for (let f = 0; f < 60; f++) { stepBodies(scene, 1 / 60); collideBodies(scene, 1 / 60); }

    const liveEnd = countLivePgms(scene);
    check(liveEnd + scene.pgmPiecesLost * vein.length === vein.length,
        `A3 conservation: ${liveEnd} live + ${scene.pgmPiecesLost} removed piece(s) accounts for ${vein.length} cells`);

    let reachable = scene.pgmPiecesLost > 0;   // properly removed = sector clearable
    if (!reachable) {
        for (const b of scene.bodies) {
            if (b.destroyed || !b.pgms.length) continue;
            if (b.rockCount === 0) { reachable = true; break; }   // free mote
            b.computeExposure();
            if (b.pgms.some(p => p.exposed)) { reachable = true; break; }
        }
    }
    check(reachable, 'A4 vein exposed, popped free, or properly removed (reachable/clearable)');
}

// ---- B: a fully drained body must not leave a ghost outline ----
{
    const scene = makeScene();
    const rock = new RigidBody(scene, 60, 60, 400, 300);
    for (let gy = 0; gy < 60; gy++)
        for (let gx = 0; gx < 60; gx++)
            if (Math.hypot(gx + 0.5 - 30, gy + 0.5 - 30) < 28) rock.cells[gy * 60 + gx] = 1;
    rock.recompute();
    scene.bodies.push(rock);
    syncOutlines(scene);
    check(scene.gfx.some(g => !g.destroyed), 'B setup: outline Graphics exist before drain');
    // drain every cell the way crush/explosion paths do, then recompute
    for (let gy = 0; gy < rock.gh; gy++)
        for (let gx = 0; gx < rock.gw; gx++)
            if (rock.cell(gx, gy)) rock.setCell(gx, gy, 0);
    rock.recompute();
    check(rock.destroyed, 'B drained body flagged destroyed');
    syncOutlines(scene);   // sweep must reclaim the drained body's outline
    check(scene.gfx.every(g => g.destroyed), 'B drained body outline reclaimed (no ghost rock)');
}

// ---- C: a husk piece entry must count zero grams ----
{
    const scene = makeScene();
    const body = new RigidBody(scene, 10, 10, 400, 300);
    for (let gy = 3; gy <= 4; gy++)
        for (let gx = 3; gx <= 4; gx++) body.cells[gy * 10 + gx] = 1;
    const piece = [{ x: 6, y: 5 }, { x: 7, y: 5 }, { x: 6, y: 6 }, { x: 7, y: 6 }];
    for (const c of piece) body.cells[c.y * 10 + c.x] = PGM_VAL;
    body.pgms.push({ id: 1, cells: piece, exposed: false });
    body.recompute();
    check(body.pgmGrams() === PGM_GRAMS,
        'C setup: intact piece counts ' + PGM_GRAMS + 'g (got ' + body.pgmGrams() + 'g)');
    // husk: destroy every grid cell of the piece, leave the entry behind
    for (const c of piece) body.setCell(c.x, c.y, 0);
    check(body.pgmGrams() === 0, 'C husk piece entry counts 0g (got ' + body.pgmGrams() + 'g)');
}

// ---- D: wrap-seam ghost Graphics track the main outline (no giant seam copies) ----
{
    const scene = makeScene();
    // park a rock hard against the left seam so syncOutlines must spawn a ghost
    const rock = makeVeinRock(scene, 10, 400).body;
    for (let f = 0; f < 6; f++) stepBodies(scene, 1 / 60);
    syncOutlines(scene);
    const live = scene.gfx.filter(g => !g.destroyed);
    check(live.length >= 2, `D setup: seam ghost spawned (got ${live.length} Graphics)`);
    const main = live[0];
    check(Math.abs(main.x - rock.x) < 0.01 && Math.abs(main.y - rock.y) < 0.01,
        'D main outline rides the body transform');
    const ghost = live.slice(1).find(g => g.visible);
    check(ghost && Math.abs(ghost.x - (rock.x + 800)) < 0.01 && Math.abs(ghost.y - rock.y) < 0.01,
        'D ghost outline translated one period across the seam');
    check(ghost.fills === main.fills && ghost.lines === main.lines,
        'D ghost carries the same recorded geometry as the main outline (no giant seam copies)');
}

if (failures) { console.log('pgmleaktest: ' + failures + ' failure(s)'); process.exit(1); }
console.log('pgmleaktest: PASS — platinum conserved, no ghosts, husks count zero');


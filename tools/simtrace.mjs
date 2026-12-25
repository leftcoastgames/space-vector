/**
 * simtrace — the behavior-identity + sim-cost harness.
 * Produces: a per-60-frame world-state hash list any optimization pass must reproduce exactly (--expect baseline) plus per-system ms/frame.
 * Consumes: the real platinumbelt sim modules, a seeded PRNG and a scripted input program; headless.
 */
// Behavior-identity + sim-cost harness (node tools/simtrace.mjs).
// Runs the real sim modules headlessly with a seeded PRNG and a scripted
// input program, hashing world state every 60 frames. Any optimization pass
// must reproduce the exact hash list (--expect baseline) — that is the
// "behavior identical" proof. Per-system ms/frame is always measured and
// printed: that is the Node side of the perf baseline (browser-side frame
// stats live in tools/perf.mjs).
//
//   node tools/simtrace.mjs --save
//   node tools/simtrace.mjs --expect tools/platinumbelt-devkit/results/simtrace-baseline.txt
//
// Skipped by design: collectPgm/checkWaveClear (scene-glue, no sim effect).
// Draw calls go to an absorb-anywhere stub; the trace hashes state, not pixels.

// deterministic PRNG — the game reads Math.random at runtime, so seeding it
// before the frame loop makes the whole sim reproducible run-to-run
let _s = 0x5eed1234;
Math.random = () => ((_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296);

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { makeAsteroid, makeShip, seedPgm, SHIP_PTS } from '../deploy/platinumbelt/bodies.js';
import { initBullets, fireBullet, updateBullets } from '../deploy/platinumbelt/bullets.js';
import { stepBodies, collideBodies, applyMagnetism, updateGravel } from '../deploy/platinumbelt/physics.js';
import { ShotSolver } from '../deploy/platinumbelt/solver.js';
import { PingSystem } from '../deploy/platinumbelt/ping.js';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));

// absorb-anything stub for Graphics/Text objects
const anyStub = new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : anyStub),
    set: () => true,
    apply: () => anyStub,
});

const scene = {
    W: 800, H: 600,          // 4:3 field (arcade standard)
    bodies: [], gravel: [], snd: null, shipInvuln: 999,
    barrelSide: 0, bulletCooldown: 0, shotsFired: 0, pgmLostCount: 0,
    textures: { exists: () => false, remove() {}, createCanvas: () => anyStub },
    add: anyStub,
    time: { delayedCall(_ms, cb) { if (cb) cb(); } },   // 0-delay calls run now
    fxSpark() {}, flashAt() {}, shake() {},
    onPgmLost(count) { this.pgmLostCount += count; },
};
initBullets(scene);

// ---- world: ship + 5 drifting rocks (seeded placement, like spawnField) ----
scene.ship = makeShip(scene, 400, 620);
scene.bodies.push(scene.ship);
{
    const placed = [];
    let guard = 0;
    while (placed.length < 5 && guard++ < 400) {
        const x = 60 + Math.random() * 680, y = 60 + Math.random() * 680;
        if (Math.hypot(x - 400, y - 560) < 170) continue;
        let ok = true;
        for (const p of placed) if (Math.hypot(x - p.x, y - p.y) < 135) { ok = false; break; }
        if (!ok) continue;
        placed.push({ x, y });
        const R = 32 + Math.random() * 26;
        const drift = 11 + Math.random() * 3;
        const rock = makeAsteroid(scene, x, y, R, (Math.random() - 0.5) * drift * 2,
            (Math.random() - 0.5) * drift * 2, (Math.random() < 0.5 ? 1 : -1) * (0.05 + Math.random() * 0.22));
        scene.bodies.push(rock);
        seedPgm(rock, 2);
    }
}

const ping = new PingSystem(scene);
const solver = new ShotSolver(scene);

// ---- scripted 60s session, same system order as the scene's update() ----
const DT = 1 / 60, FRAMES = 3600;
const args = process.argv.slice(2);
const save = args.includes('--save');
const ei = args.indexOf('--expect');
const expectPath = ei >= 0 ? args[ei + 1] : null;

const sysTime = new Map();
const timed = (name, fn) => {
    const t0 = performance.now();
    fn();
    sysTime.set(name, (sysTime.get(name) || 0) + (performance.now() - t0));
};

// FNV-1a over a little-endian f64 byte stream (bit-exact: no toFixed rounding)
let h = 0x811c9dc5 >>> 0;
const hashByte = b => { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; };
const hashF64 = v => {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, v);
    for (let i = 0; i < 8; i++) hashByte(dv.getUint8(i));
};
const hashI = v => hashF64(v);

const hashes = [];
const byId = (a, b) => a.id - b.id;

for (let f = 0; f < FRAMES; f++) {
    const t = f / 60;
    scene.ship.angle = -Math.PI / 2 + 0.35 * Math.sin(f * 0.011);
    scene.ship.vx = 28 * Math.sin(f * 0.0009);
    scene.ship.vy = -24 + 40 * Math.sin(f * 0.0027);
    if (f % 90 === 10) timed('fireBullet', () => fireBullet(scene));
    if (f === 600 || f === 1800 || f === 3000) ping.tryPing();

    timed('updateBullets', () => updateBullets(scene, DT));
    timed('applyMagnetism', () => applyMagnetism(scene, DT));
    timed('stepBodies', () => stepBodies(scene, DT));
    timed('collideBodies', () => collideBodies(scene, DT));
    timed('updateGravel', () => updateGravel(scene, DT));
    timed('ping.update', () => ping.update(DT));
    timed('solver.update', () => solver.update(Math.cos(scene.ship.angle), Math.sin(scene.ship.angle), t, anyStub, anyStub));

    if (f % 60 === 59) {
        h = 0x811c9dc5 >>> 0;
        const bodies = scene.bodies.filter(b => !b.destroyed).sort(byId);
        hashI(bodies.length);
        for (const b of bodies) {
            hashI(b.id); hashF64(b.x); hashF64(b.y); hashF64(b.angle);
            hashF64(b.vx); hashF64(b.vy); hashF64(b.av);
            hashF64(b.mass); hashF64(b.inertia); hashI(b.rockCount);
            hashI(b.cells.length);
            for (let i = 0; i < b.cells.length; i++) hashByte(b.cells[i]);
            hashI(b.pgms.length);
            for (const p of b.pgms) {
                hashI(p.id); hashI(p.exposed ? 1 : 0); hashI(p.cells.length);
                for (const c of p.cells) { hashI(c.x); hashI(c.y); }
            }
            hashI(b.faults.length);
            for (const fl of b.faults) {
                hashF64(fl.ax); hashF64(fl.ay); hashF64(fl.bx); hashF64(fl.by);
                hashF64(fl.strength); hashI(fl.failed ? 1 : 0);
            }
        }
        hashI(scene.gravel.length);
        for (const g of scene.gravel) { hashF64(g.x); hashF64(g.y); hashF64(g.vx); hashF64(g.vy); hashI(g.val); }
        hashI(scene.bullets.length);
        for (const bl of scene.bullets) {
            hashF64(bl.x); hashF64(bl.y); hashF64(bl.vx); hashF64(bl.vy);
            hashF64(bl.age); hashI(bl.embedded ? 1 : 0); hashF64(bl.fuseT);
        }
        hashI(scene.pgmLostCount);
        const pred = solver.cache;
        hashI(pred ? 1 : 0);
        if (pred) {
            hashI(pred.dots.length); hashI(pred.events.length);
            const ev = pred.events.find(e => e.kind === 'embed');
            if (ev) { hashF64(ev.x); hashF64(ev.y); }
        }
        hashes.push(h.toString(16).padStart(8, '0'));
    }
}

const perFrame = name => (sysTime.get(name) || 0) / FRAMES;
let total = 0;
for (const v of sysTime.values()) total += v;
const ship = scene.ship && !scene.ship.destroyed ? scene.ship : null;
const shipCells = ship ? ship.cells.reduce((s, v) => s + (v ? 1 : 0), 0) : 0;
// geometry/visual agreement gate: every wireframe vertex (SHIP_PTS — what
// the renderer draws) must sit inside the rasterized hull's box (+1 px), or
// the ship's look has silently diverged from its hitbox again.
let wireOk = true;
if (ship) {
    let rminx = 1e9, rmaxx = -1e9, rminy = 1e9, rmaxy = -1e9;
    for (let gy = 0; gy < ship.gh; gy++)
        for (let gx = 0; gx < ship.gw; gx++)
            if (ship.cells[gy * ship.gw + gx]) {
                const px = gx + 0.5 - ship.gw / 2, py = gy + 0.5 - ship.gh / 2;
                rminx = Math.min(rminx, px); rmaxx = Math.max(rmaxx, px);
                rminy = Math.min(rminy, py); rmaxy = Math.max(rmaxy, py);
            }
    for (const [vx, vy] of SHIP_PTS)
        if (vx < rminx - 1 || vx > rmaxx + 1 || vy < rminy - 1 || vy > rmaxy + 1) wireOk = false;
}
console.log(`ship hull: ${ship ? ship.gw + 'x' + ship.gh : 'gone'} grid, ${shipCells} live cells, mass ${ship ? ship.mass.toFixed(1) : '—'}, wireframe-in-raster: ${ship ? (wireOk ? 'ok' : 'DIVERGED') : 'n/a'}`);
if (ship && !wireOk) process.exitCode = 1;
console.log(`sim: ${FRAMES} frames, ${scene.bodies.filter(b => !b.destroyed).length} bodies, ${scene.gravel.length} grains — per-system ms/frame:`);
for (const [k, v] of [...sysTime].sort((a, b) => b[1] - a[1]))
    console.log(`  ${k.padEnd(15)} ${(v / FRAMES).toFixed(4)}`);
console.log(`  ${'TOTAL'.padEnd(15)} ${(total / FRAMES).toFixed(4)}`);

const sha = createHash('sha256').update(hashes.join('\n')).digest('hex').slice(0, 16);
const list = hashes.join('\n') + '\n';
const outPath = join(TOOLDIR, 'simtrace-baseline.txt');
if (save) {
    writeFileSync(outPath, list);
    console.log(`baseline written: ${outPath} (${hashes.length} samples)`);
}
if (expectPath) {
    const want = readFileSync(expectPath, 'utf8').split('\n').filter(Boolean);
    let bad = -1;
    for (let i = 0; i < Math.max(want.length, hashes.length); i++)
        if (want[i] !== hashes[i]) { bad = i; break; }
    if (bad >= 0) {
        console.log(`SIMTRACE: MISMATCH at sample ${bad}: want ${want[bad]}, got ${hashes[bad] ?? '(missing)'}`);
        process.exit(1);
    }
    console.log(`SIMTRACE: IDENTICAL (${hashes.length} samples match baseline)`);
}
console.log(`SIMTRACE SHA: ${sha}`);

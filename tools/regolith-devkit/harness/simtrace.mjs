/**
 * simtrace — the behavior-identity + sim-cost trace for Regolith (the Sortie upgrade's T1 net).
 * Produces: the per-60-frame world-state hash list any change must reproduce, plus per-system ms/frame.
 * Consumes: the real regolith sim modules (lander.js rigid body + terrain.js heightmap), headless.
 */
// Behavior-identity + sim-cost trace for Regolith — the Sortie upgrade's T1 net.
// Runs the REAL sim modules headlessly (lander.js rigid body + terrain.js heightmap
// CA incl. DustField) with a seeded Math.random and a scripted input program,
// digesting world state every 60 frames. Any change that touches flight feel or
// terrain evolution must reproduce the exact digest list (`--expect`); that is the
// "behavior identical" proof. Per-system ms/frame is always measured and printed.
//
//   node tools/regolith-devkit/harness/simtrace.mjs --save          # take baseline
//   node tools/regolith-devkit/harness/simtrace.mjs --expect        # verify identity
//   node tools/regolith-devkit/harness/simtrace.mjs --seed 31337 --frames 600
//
// Scene glue is stubbed to mirror the live game's exact call contract:
//   lander.update(time, dt, grav)  reads scene.controls.sample() / .stab,
//                                  reports scene.hullImpact / scene.onLegYield
//   terrain.update(time, dt)       slump + plume carve (12 Hz pace) + dust
// Rendering goes to an absorb-anywhere stub: the trace hashes state, not pixels.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');   // tools/regolith-devkit/harness -> repo root
const RESULTS = join(TOOLDIR, '..', 'results');
const BASELINE = join(RESULTS, 'simtrace-baseline.txt');

// ----- args -----
let mode = 'run';           // run | save | expect
let seed = 0x5EED1234;
let frames = 900;
let expectPath = null;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--save') mode = 'save';
    else if (a === '--expect') {
        mode = 'expect';
        if (process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) expectPath = process.argv[++i];
    }
    else if (a === '--seed') seed = Number(process.argv[++i]) >>> 0;
    else if (a === '--frames') frames = Number(process.argv[++i]);
    else { console.error(`simtrace: unknown arg ${a}`); process.exit(2); }
}

// deterministic PRNG — the sim reads Math.random at runtime (slump pacing,
// dust spawn/deflect/settle, RCS-puff gating, scrape sparks), so replacing it
// before the module import makes the whole session reproducible run-to-run
let _s = seed >>> 0;
Math.random = () => ((_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296);

// absorb-anywhere stub for Graphics/Image: every property readable, every
// method chainable, every write swallowed
const anyStub = new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : anyStub),
    set: () => true,
    apply: () => anyStub,
});

// DustField wants a canvas texture: getContext().createImageData/putImageData + refresh()
const tex = {
    setFilter() {}, refresh() {},
    getContext() {
        return {
            setTransform() {}, clearRect() {},
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData() {},
        };
    },
};

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

const { Regolith, LEVELS, W } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'terrain.js')));
const { Lander } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'lander.js')));
const { SHIPS, WORLDS: CONFIG_WORLDS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));

// ----- scripted input program: [frameFrom, frameTo, {rot, thrust, rcsX, rcsY}] -----
const DT = 1 / 60;
const PROGRAM = [
    [0, 180, { rot: 0, thrust: 0, rcsX: 0, rcsY: 0 }],    // free fall from spawn
    [180, 300, { rot: 0, thrust: 1, rcsX: 0, rcsY: 0 }],  // first burn (spool up + brake)
    [300, 360, { rot: 1, thrust: 1, rcsX: 0, rcsY: 0 }],  // rotate right under power
    [360, 420, { rot: 0, thrust: 0, rcsX: 0, rcsY: 0 }],  // coast
    [420, 480, { rot: 0, thrust: 0, rcsX: -1, rcsY: 0 }], // RCS drift left
    [480, 660, { rot: 0, thrust: 1, rcsX: 0, rcsY: 0 }],  // approach burn (plume carves ground)
    [660, 720, { rot: 0, thrust: 0, rcsX: 1, rcsY: 0 }],  // RCS drift right
    [720, 840, { rot: 0, thrust: 0, rcsX: 0, rcsY: 0 }],  // settle / touch down
    [840, 901, { rot: -1, thrust: 0, rcsX: 0, rcsY: 0 }], // twist on the skids
];
let frame = 0;
/** The scripted input program's input for frame f (the latest program entry wins). */
function inputAt(f) {
    for (let i = PROGRAM.length - 1; i >= 0; i--) {
        const [a, b, inp] = PROGRAM[i];
        if (f >= a && f < b) return inp;
    }
    return { rot: 0, thrust: 0, rcsX: 0, rcsY: 0 };
}

// scene stub mirroring the live scene's contract with its modules
const events = { hullImpacts: 0, legYields: 0 };
const sceneStub = {
    level: 1,
    terrain: null,
    lander: null,
    ship: SHIPS.RL1,                       // config-driven lander (M2c)
    world: CONFIG_WORLDS.TRAINING_GROUNDS, // gravPx for the sim (M2c)
    controls: {
        stab: true,
        sample() { return inputAt(frame); },
    },
    add: anyStub,
    textures: { exists: () => false, remove() {}, createCanvas: () => tex },
    hullImpact() { events.hullImpacts++; if (sceneStub.lander) sceneStub.lander.dead = true; sceneStub.terrain.clearPlume(); },
    onLegYield() { events.legYields++; },
};

// build the world exactly like RegolithScene.create() does
const terrain = new Regolith(sceneStub);
sceneStub.terrain = terrain;
terrain.buildStrip(CONFIG_WORLDS.TRAINING_GROUNDS, LEVELS[1].spawn.x);
const spawn = LEVELS[1].spawn;
const lander = new Lander(sceneStub, spawn.x, spawn.y, spawn.vx, spawn.vy);
lander.noBurn = true;   // identity-baseline flag: fuel frozen at the reference load
sceneStub.lander = lander;

// ----- digest: quantized live state -> FNV-1a over a byte stream -----
/** FNV-1a over the byte array — the world-state hash. */
function fnv1a(bytes) {
    let h = 0x811c9dc5;
    for (const b of bytes) { h ^= b & 255; h = Math.imul(h, 16777619) >>> 0; }
    return (h >>> 0).toString(16).padStart(8, '0');
}
/** Appends a little-endian u32 to the byte array. */
function putU32(bytes, v) {
    v = v | 0;
    bytes.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
}
/** The trace digest over every recorded frame hash. */
function digest() {
    const b = [];
    const q = (v) => Math.round(v * 1000);   // 1e-3 quantization: kills float format noise
    const L = lander;
    b.push(1);                                   // digest version tag
    putU32(b, q(L.x)); putU32(b, q(L.y)); putU32(b, q(L.vx)); putU32(b, q(L.vy));
    putU32(b, q(L.angle)); putU32(b, q(L.angularVel)); putU32(b, q(L.spool));
    putU32(b, (L.onGround ? 1 : 0) | (L.hadContact ? 2 : 0) | (L.dead ? 4 : 0));
    for (const leg of L.legs) {
        putU32(b, q(leg.comp)); putU32(b, q(leg.stress));
        putU32(b, (leg.yield ? 1 : 0) | (leg.contact ? 2 : 0));
    }
    b.push(2);
    for (let x = 0; x < W; x++) { putU32(b, Math.round(terrain.hcol[x] * 4)); b.push(terrain.mat[x]); }
    b.push(3);
    putU32(b, terrain.dust.count); putU32(b, terrain.dust.bandTop); putU32(b, terrain.dust.bandBot);
    b.push(4);
    putU32(b, events.hullImpacts); putU32(b, events.legYields);
    return fnv1a(b);
}

// ----- session -----
const msLander = [], msTerrain = [];
const lines = [];
for (frame = 0; frame < frames; frame++) {
    const time = frame * (1000 / 60);
    let t0 = process.hrtime.bigint();
    lander.update(time, DT, LEVELS[1].grav);
    let t1 = process.hrtime.bigint();
    terrain.update(time, DT);
    let t2 = process.hrtime.bigint();
    msLander.push(Number(t1 - t0) / 1e6);
    msTerrain.push(Number(t2 - t1) / 1e6);
    if (frame % 60 === 0) lines.push(`frame=${String(frame).padStart(4, ' ')} digest=${digest()}`);
}
const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const mx = (a) => Math.max(...a);

console.log(`== regolith simtrace :: seed=${seed} frames=${frames} (${(frames * DT).toFixed(1)}s session) ==`);
for (const l of lines) console.log(l);
console.log(`lander:  avg ${avg(msLander).toFixed(3)} ms/frame  max ${mx(msLander).toFixed(3)}`);
console.log(`terrain: avg ${avg(msTerrain).toFixed(3)} ms/frame  max ${mx(msTerrain).toFixed(3)}`);
console.log(`events: hullImpacts=${events.hullImpacts} legYields=${events.legYields} dead=${lander.dead}`);

// ----- verdict -----
if (mode === 'save') {
    const header = `# regolith simtrace baseline :: seed=${seed} frames=${frames}\n`;
    writeFileSync(BASELINE, header + lines.join('\n') + '\n');
    console.log(`baseline written: ${BASELINE}`);
    process.exit(0);
}
if (mode === 'expect') {
    const path = expectPath || BASELINE;
    let prev;
    try { prev = readFileSync(path, 'utf8'); }
    catch { console.error(`simtrace: baseline not found: ${path} (take one with --save)`); process.exit(2); }
    const baseLines = prev.split('\n').filter((l) => l && !l.startsWith('#'));
    for (let i = 0; i < Math.max(baseLines.length, lines.length); i++) {
        if (baseLines[i] !== lines[i]) {
            console.error(`DIGEST MISMATCH at checkpoint ${i}:`);
            console.error(`  baseline: ${baseLines[i] || '<end>'}`);
            console.error(`  current:  ${lines[i] || '<end>'}`);
            console.error('RESULT: FAIL (sim behavior drifted from baseline)');
            process.exit(1);
        }
    }
    console.log('RESULT: PASS (digest list identical to baseline)');
    process.exit(0);
}
console.log('RESULT: PASS (trace recorded; use --save to write a baseline)');


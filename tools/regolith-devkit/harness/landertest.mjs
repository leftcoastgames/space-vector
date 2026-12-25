/**
 * landertest — T1 acceptance for the probe retrofit's fuel-mass physics (Sortie M2d/M2e).
 * Produces: the fuel-mass physics verdicts driving the REAL lander headlessly (Phaser stubbed, seeded RNG).
 * Consumes: the real regolith lander module and a scripted input program.
 */
// landertest — T1 acceptance for the probe retrofit's fuel-mass physics
// (Sortie M2d/M2e). Drives the REAL lander headlessly (Phaser stubbed, seeded
// Math.random, flat-floor terrain stub) through scripted burn sessions and
// asserts the fuel model against config-derived expectations:
//
//   1  main burn linear in spool   fuel delta matches the mirrored spool
//                                  recurrence x mdot exactly
//   2  rcs burn at rcs rate        translation input burns at the RCS Isp
//                                  rate, NOT the main rate
//   3  tank-out cuts the engine    thrust ceases and the spool decays when
//                                  the tank empties mid-burn
//   4  mass sag                    net vertical accel at half tank is ~1.75x
//                                  the accel at full -- burning fuel genuinely
//                                  lifts more (the economy's core lesson)
//   5  ascent margin contract      margin matches a mirrored climb sim, is
//                                  reduced by burned fuel, and the
//                                  massecon-predicted full-hold margin lands
//                                  in band
//
//   node tools/regolith-devkit/harness/landertest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');   // tools/regolith-devkit/harness -> repo root
const G0 = 9.80665;

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

// seeded PRNG (the lander's RCS puff gating reads Math.random mid-flight)
let _s = 0x1a4d0001;
Math.random = () => ((_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296);

const anyStub = new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : anyStub),
    set: () => true,
    apply: () => anyStub,
});

const { Lander } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'lander.js')));
const { SHIPS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));

// flat-floor terrain stub: solidAt true below y=5000 (far below the probe,
// so free-flight tests never touch ground) with an adjustable floor for the
// landing-related checks
const FLOOR = 5000;
const terrainStub = {
    surfaceYAt: (x) => FLOOR,
    surfaceY: (x) => FLOOR,
    solidAt: (x, y) => y >= FLOOR,
    slopeAt: () => 0,
    setPlume() {}, clearPlume() {}, jetOriginY: null,
};

/** Builds the real lander over a stub scene with the scripted input fn. */
function makeLander(inputs, terrain = terrainStub) {
    const sceneStub = {
        level: 1, terrain, lander: null,
        ship: SHIPS.RL1, world: { gravPx: 10 },
        controls: { stab: true, sample: () => inputs() },
        add: anyStub,
        onLegYield() {}, hullImpact() {},
    };
    const lander = new Lander(sceneStub, 714, 1000, 0, 0);
    sceneStub.lander = lander;
    return lander;
}

const DT = 1 / 60;
const mdotMain = SHIPS.RL1.mainThrustN / (SHIPS.RL1.mainIspS * G0);
const mdotRcs = SHIPS.RL1.rcsThrustN / (SHIPS.RL1.rcsIspS * G0);

// mirror the lander's spool recurrence (exponential lerp toward target)
/** Spools the throttle toward the target over the given frames (engine lag). */
function spoolSeries(frames, throttle) {
    let spool = 0;
    const out = [];
    for (let f = 0; f < frames; f++) {
        const target = throttle(f) ? 1 : 0;
        const rate = target > spool ? SHIPS.RL1.spoolUp : SHIPS.RL1.spoolDown;
        spool += (target - spool) * Math.min(1, rate * DT);
        if (!Number.isFinite(spool)) spool = 0;
        out.push(spool);
    }
    return out;
}

let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!ok) failed++;
}

// [1] main burn linear in spool
{
    let seq = spoolSeries(180, () => true);          // hold thrust 3s
    const expected = seq.reduce((a, s) => a + s * mdotMain * DT, 0);
    const L = makeLander(() => ({ rot: 0, thrust: 1, rcsX: 0, rcsY: 0, jet: false }));
    const f0 = L.fuelKg;
    for (let f = 0; f < 180; f++) L.update(f * (1000 / 60), DT, 10);
    const dErr = Math.abs((f0 - L.fuelKg) - expected);
    check('1  main burn: fuel delta == spool x mdot (exact)', dErr < 0.01,
        `burned ${(f0 - L.fuelKg).toFixed(2)} kg, expected ${expected.toFixed(2)} (err ${dErr.toExponential(2)})`);
}

// [2] RCS burn at the RCS rate, not the main rate
{
    const L = makeLander(() => ({ rot: 0, thrust: 0, rcsX: 1, rcsY: 0, jet: false }));
    const f0 = L.fuelKg;
    for (let f = 0; f < 120; f++) L.update(f * (1000 / 60), DT, 10);
    const burned = f0 - L.fuelKg;
    const rcsExpected = mdotRcs * 2;                 // 2s of use=1
    check('2  RCS burn: rate from the RCS Isp', Math.abs(burned - rcsExpected) < 0.05,
        `burned ${burned.toFixed(2)} kg in 2s (rcs rate ${(burned / 2).toFixed(2)} kg/s vs ${(mdotRcs).toFixed(2)})`);
}

// [3] tank-out cuts the engine (thrust ceases, spool decays)
{
    const L = makeLander(() => ({ rot: 0, thrust: 1, rcsX: 0, rcsY: 0, jet: false }));
    L.fuelKg = 1.5;                                   // ~20 frames of burn left
    let sawSpoolDecay = false;
    let prevSpool = -1;
    for (let f = 0; f < 300; f++) {
        L.update(f * (1000 / 60), DT, 10);
        if (L.fuelKg <= 0 && prevSpool > 0.3 && L.spool < prevSpool) sawSpoolDecay = true;
        prevSpool = L.spool;
    }
    check('3  fuel-out: engine cuts and spool decays', L.fuelKg <= 0 && !L.thrusting && sawSpoolDecay,
        `fuel ${L.fuelKg.toFixed(2)}, spool ${L.spool.toFixed(3)}`);
}

// [4] mass sag: net vertical accel at half tank vs full
{
    const accelAt = (fuel) => {
        const L = makeLander(() => ({ rot: 0, thrust: 1, rcsX: 0, rcsY: 0, jet: false }));
        L.fuelKg = fuel;
        L.y = 1000;                                    // high above the stub floor
        let vy0 = L.vy, vy1;
        for (let f = 0; f < 120; f++) L.update(f * (1000 / 60), DT, 10);
        vy1 = L.vy;
        return (vy1 - vy0) / 2;                        // px/s^2 net upward
    };
    const aFull = accelAt(SHIPS.RL1.fuelCapacityKg);
    const aHalf = accelAt(SHIPS.RL1.fuelCapacityKg / 2);
    const ratio = aHalf / aFull;
    check('4  mass sag: lighter probe accelerates harder', ratio > 1.5 && ratio < 2.2,
        `full ${aFull.toFixed(1)} vs half ${aHalf.toFixed(1)} px/s^2 (ratio ${ratio.toFixed(2)})`);
}

// [5] ascent margin contract (via the predictor's live method)
{
    const errors = [];
    const scene = {
        level: 1, terrain: terrainStub,
        ship: SHIPS.RL1, world: { gravPx: 10 },
        add: anyStub,
    };
    const { Predictor } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'prediction.js')));
    const pred = new Predictor(scene);
    // mirror ascentMargin's climb to compute the expected margin independently
    const marginMirror = (fuelKg, cargoKg) => {
        const dt = 1 / 60, PX = 6, g = 10 / PX;
        const burn = SHIPS.RL1.mainThrustN / (SHIPS.RL1.mainIspS * G0);
        let fuel = fuelKg, y = 940, vy = 0, t = 0;
        while (fuel > 0 && t < 600) {
            const a = SHIPS.RL1.mainThrustN / (SHIPS.RL1.dryMassKg + fuel + cargoKg) - g;
            vy += a * dt;
            y -= vy * PX * dt;
            if (y <= 0) return fuel / SHIPS.RL1.fuelCapacityKg;
            if (vy < 0) break;
            fuel -= burn * dt;
            t += dt;
        }
        return 0;
    };
    scene.lander = { y: 940 };
    const full = pred.ascentMargin(SHIPS.RL1.fuelCapacityKg, 0);
    const mid = pred.ascentMargin(SHIPS.RL1.fuelCapacityKg * 0.75, 0);
    const half = pred.ascentMargin(SHIPS.RL1.fuelCapacityKg * 0.5, 0);
    const mirror = marginMirror(SHIPS.RL1.fuelCapacityKg, 0);
    check('5  ascent margin: full tank climbs to the ceiling', full.reached && full.frac > 0.05,
        `margin ${(full.frac * 100).toFixed(1)}% of tank`);
    check('5  ascent margin: margin shrinks as fuel burns (monotone)',
        full.frac > mid.frac && mid.frac > half.frac && half.frac > 0,
        `600kg ${(full.frac * 100).toFixed(0)}% > 450kg ${(mid.frac * 100).toFixed(0)}% > 300kg ${(half.frac * 100).toFixed(0)}%`);
    const starving = pred.ascentMargin(15, 0);           // a sliver of fuel: cannot bank
    check('5  ascent margin: a fuel sliver cannot bank', !starving.reached && starving.frac === 0,
        `15kg margin ${(starving.frac * 100).toFixed(0)}%`);
    check('5  ascent margin: matches the mirrored climb', Math.abs(full.frac - mirror) < 0.01,
        `sim ${(full.frac * 100).toFixed(1)}% vs mirror ${(mirror * 100).toFixed(1)}%`);
    // the massecon-predicted full-hold margin lands in band (cross-validation
    // with the economy spec: the M2g torchship economy banks at ~72% with a
    // full hold -- comfortable sortie loops with the cargo lesson intact)
    const withHold = pred.ascentMargin(SHIPS.RL1.fuelCapacityKg, SHIPS.RL1.holdCapacityKg);
    check('5  ascent margin: massecon full-hold cross-check', withHold.reached && withHold.frac > 0.6 && withHold.frac < 0.85,
        `full hold margin ${(withHold.frac * 100).toFixed(1)}% (massecon band [60, 85])`);
}

// ------------------------------------------- M3g rest & slope suite --
// The non-terminal landing flow (M3e) means the probe simulates forever
// after touchdown, so the contact model must HOLD static equilibrium: live
// per-mass springs, terrain-normal contact forces, Coulomb friction with a
// static hold. These are the playtest regressions for that rework (the old
// model slid forever on slopes and sank through the pads).
const REST_FLOOR = 1080;
/** Flat terrain at the rest floor with an optional slope. */
function restTerrain(tanTheta = 0) {
    const T = { base: REST_FLOOR, tan: tanTheta };
    T.surfaceYAt = (x) => T.base + T.tan * (x - 714);
    T.surfaceY = (x) => T.surfaceYAt(x);
    T.solidAt = (x, y) => y >= T.surfaceYAt(x);
    T.slopeAt = (x, span) => T.tan * 2 * span;
    T.setPlume = () => {}; T.clearPlume = () => {}; T.jetOriginY = null;
    return T;
}
// run frames until the probe rests (|vy| < 1 for 0.5 s) or timeout
/** Runs the lander until calm (or maxS seconds) and returns the last state. */
function settleRun(L, maxS = 8) {
    let calm = 0, t = 0;
    for (; t < maxS; t += DT) {
        L.update(t, DT, 10);
        if (L.onGround && Math.abs(L.vy) < 1) { calm += DT; if (calm >= 0.5) break; }
        else calm = 0;
    }
    return t;
}
/** Drops a probe of the given mass onto the terrain at x — the minimal settle experiment. */
function dropProbe(massKind, T = restTerrain(0), x = 714) {
    const L = makeLander(() => ({ rot: 0, thrust: 0, rcsX: 0, rcsY: 0, jet: false }), T);
    if (massKind === 'empty') { L.fuelKg = 0; L.cargoKg = 0; }
    if (massKind === 'fullhold') { L.cargoKg = SHIPS.RL1.holdCapacityKg; }
    L.massKg = SHIPS.RL1.dryMassKg + L.fuelKg + L.cargoKg;
    L.x = x; L.y = T.surfaceYAt(x) - 60; L.vx = 0; L.vy = 0; L.angle = 0;
    return { L, terrain: T };
}

// [6] rest equilibrium at three loads: settles fast, never sinks, hull stays
// above ground (the pad sink-through regression)
{
    let ok = true, note = '';
    for (const kind of ['empty', 'reference', 'fullhold']) {
        const { L } = dropProbe(kind);
        const t0 = settleRun(L);
        let minHull = 1e9, maxDrift = 0;
        const y0 = L.y;
        let grounded = true;
        for (let t = t0; t < t0 + 5; t += DT) {
            L.update(t, DT, 10);
            if (!L.onGround) grounded = false;
            minHull = Math.min(minHull, REST_FLOOR - L.y);   // hull height above floor
            maxDrift = Math.max(maxDrift, Math.abs(L.y - y0));
        }
        if (!ok) break;
        if (!(grounded && minHull > 25 && maxDrift <= 1)) {
            ok = false;
            note = `${kind}: grounded=${grounded} minHullAboveGround=${minHull.toFixed(1)} drift=${maxDrift.toFixed(2)}`;
        }
    }
    check('6  rest equilibrium: parks on its skids at 600/1200/1550 kg, never sinks',
        ok, note || 'settles ≤1 px drift over 5 s, hull ≥25 px clear at every load');
}

// [7] slide stop: a 30 px/s touchdown on flat ground stops and STAYS stopped
{
    const { L, terrain } = dropProbe('reference');
    L.vx = 30;
    let t = 0, stoppedAt = -1;
    for (; t < 6; t += DT) {
        L.update(t, DT, 10);
        if (stoppedAt < 0 && L.onGround && Math.abs(L.vx) < 0.5) stoppedAt = t;
    }
    const drift = Math.abs(L.x - 714);
    const still = Math.abs(L.vx) < 0.5;
    check('7  slide stop: a 30 px/s touchdown stops and stays stopped',
        stoppedAt >= 0 && stoppedAt < 4 && still && drift < 150,
        `stopped at ${stoppedAt.toFixed(2)} s, drift ${drift.toFixed(1)} px, final |vx| ${Math.abs(L.vx).toFixed(2)}`);
}

// [8] slope hold: parks on a 20-degree slope without sliding or tipping
{
    const { L } = dropProbe('reference', restTerrain(Math.tan(20 * Math.PI / 180)));
    settleRun(L);
    const x0 = L.x;
    let grounded = true;
    for (let t = 10; t < 16; t += DT) {
        L.update(t, DT, 10);
        if (!L.onGround) grounded = false;
    }
    const drift = Math.abs(L.x - x0);
    check('8  slope hold: parks on a 20 deg slope (no slide, no tip)',
        grounded && drift < 8 && Math.abs(L.angle) < 24 * Math.PI / 180,
        `drift ${drift.toFixed(1)} px over 6 s, angle ${(L.angle * 180 / Math.PI).toFixed(1)} deg (conformed)`);
}

// [9] steep slope: 45 degrees exceeds the mu breakaway (atan 0.9 = 42 deg)
// -- residual downhill accel g(sin45 - mu*cos45) ~ 0.71 px/s^2: it keeps
// creeping downhill and never parks
{
    const { L } = dropProbe('reference', restTerrain(Math.tan(45 * Math.PI / 180)));
    settleRun(L, 4);
    const x0 = L.x;
    for (let t = 10; t < 18; t += DT) L.update(t, DT, 10);
    const drift = Math.abs(L.x - x0);
    check('9  steep slope: 45 deg breaks away and keeps sliding (never parks)',
        drift > 12 && Math.abs(L.vx) > 2,
        `drift ${drift.toFixed(1)} px over 8 s, vx ${L.vx.toFixed(2)} (residual accel ~0.71 px/s^2)`);
}

// -------------------------------------- M3h-followup snap guards --
// Anchoring NEVER moves the probe: the gate requires both struts placed AND
// the hull at its rest geometry; the hold freezes the pose (only a slow
// settle DOWN when the ground under both skids drops away).
const pitFloor = REST_FLOOR + 60;
const pitTerrain = () => {
    const T = restTerrain(0);
    T.surfaceYAt = (x) => (x >= 738 && x <= 798) ? pitFloor : REST_FLOOR;
    T.surfaceY = (x) => T.surfaceYAt(x);
    T.solidAt = (x, y) => y >= T.surfaceYAt(x);
    T.slopeAt = () => 0;
    return T;
};

// [10] anchor guard: a foot over a deep pit never pulls the probe into it --
// the probe may perch on its far skid at the lip, but the hull stays well
// above the pit floor (no snap, no slide into the void)
{
    const T = pitTerrain();
    const { L } = dropProbe('reference', T, 719);   // right foot over the pit
    let t = 0, minHullToFloor = 1e9;
    for (; t < 6; t += DT) {
        L.update(t, DT, 10);
        if (L.onGround) minHullToFloor = Math.min(minHullToFloor, pitFloor - L.y);
    }
    check('10 anchor guard: perched at the pit lip, the hull never reaches the void',
        minHullToFloor > 30,
        `hull kept ${minHullToFloor.toFixed(0)} px above the pit floor`);
}

// [11] frozen pose: once anchored, lateral drift is zero and the pose holds;
// ground dropping under BOTH skids settles the probe down (slow, capped)
{
    const T = restTerrain(0);
    const { L } = dropProbe('reference', T);
    settleRun(L);
    const y0 = L.y, x0 = L.x, a0 = L.angle;
    T.base += 40;                                    // the ground under both skids drops 40
    let maxY = y0, maxRate = 0, prevY = y0;
    let t = 10;
    for (; t < 14; t += DT) {
        L.update(t, DT, 10);
        maxY = Math.max(maxY, L.y);
        maxRate = Math.max(maxRate, Math.abs(L.y - prevY) / DT);
        prevY = L.y;
    }
    check('11 frozen pose: ground drops under both skids -> slow settle down, no lateral move',
        L.anchored && L.x === x0 && Math.abs(L.angle - a0) < 0.01
            && maxY - y0 > 30 && maxY - y0 <= 42 && maxRate <= 21,
        `settled down ${(maxY - y0).toFixed(1)} px (cap 20 px/s), x drift ${Math.abs(L.x - x0).toFixed(2)}, angle held`);
}

// [12] frozen pose II: ground RISING under the skids is burial, not motion --
// the probe stays put and the burial meter counts
{
    const T = restTerrain(0);
    const { L } = dropProbe('reference', T);
    settleRun(L);
    const y0 = L.y;
    T.base -= 3;                                     // 3 px of sand rises over the skids
    let t = 20;
    for (; t < 23; t += DT) L.update(t, DT, 10);
    check('12 burial accounting: ground rising over the skids counts, the probe stays put',
        Math.abs(L.y - y0) < 0.5 && L.burialPx >= 2.5 && L.anchored,
        `probe held at ${L.y.toFixed(1)}, burialPx ${L.burialPx.toFixed(1)}`);
}

console.log(`\n${failed === 0 ? 'RESULT: PASS (landertest green)' : `RESULT: FAIL (${failed} failed)`}`);
process.exit(failed ? 1 : 0);


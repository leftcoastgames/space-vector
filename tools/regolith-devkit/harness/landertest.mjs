#!/usr/bin/env node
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

const { Lander } = await import(pathToFileURL(join(ROOT, 'regolith', 'lander.js')));
const { SHIPS } = await import(pathToFileURL(join(ROOT, 'regolith', 'config.js')));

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

function makeLander(inputs) {
    const sceneStub = {
        level: 1, terrain: terrainStub, lander: null,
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
    const { Predictor } = await import(pathToFileURL(join(ROOT, 'regolith', 'prediction.js')));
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

console.log(`\n${failed === 0 ? 'RESULT: PASS (landertest green)' : `RESULT: FAIL (${failed} failed)`}`);
process.exit(failed ? 1 : 0);


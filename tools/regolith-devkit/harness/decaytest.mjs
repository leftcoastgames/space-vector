/**
 * decaytest — T1 acceptance for the boil-off clock (Sortie M3d).
 * Produces: the material boil-off verdicts under the user ruling 3d model (supersedes Table 3's unrevealed row).
 * Consumes: the real regolith decay module, headless.
 */
// decaytest — T1 acceptance for the boil-off clock (Sortie M3d).
// The model (user ruling 3d, supersedes Table 3's "unrevealed" row): materials
// are TOTALLY INERT while buried -- the ping reveals, nothing more; the clock
// starts when the seal breaks (a span column surfacing the volatile) and mass
// drains at Table 4's half-life as a CLOSED FORM of (exposedAtS, now). So:
//
//   1  inert while buried   discovered+unexposed claims are constant forever
//   2  exact exponential    liveMassKg == base * 0.5^(dt/halfLife), all 3 comps
//   3  errata row           exposed 80 kg clathrate -> 35/15/7/3 kg at
//                           30/60/90/120 s (the shipped spec, +-0.6 rounding)
//   4  dead floor           below HUSK_KG the claim reads EMPTY, mass >= 0
//   5  geodes exempt        erupts claims have no clock, never read dead
//   6  drain seam           drainMass re-baselines + restarts the clock
//                           exactly (3e's drill will drain through this)
//   7  integration          REAL terrain: carve into a generated claim's band
//                           -> the exposure stamp fires; slide 3000 px away
//                           (eviction) -> the stamp holds via the journal
//                           fallback and the mass read is unchanged (off-window
//                           == in-window; sticky -- nothing heals the seal)
//   8  persistence          stamps live in the run (they survive a probe
//                           reissue); resetRun regenerates pristine claims
//
//   node tools/regolith-devkit/harness/decaytest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };
let _s = 0x51ea0003;
Math.random = () => ((_s = (_s * 1664525 + 1013904223) >>> 0) / 4294967296);

const anyStub = new Proxy(function () {}, {
    get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : anyStub),
    set: () => true,
    apply: () => anyStub,
});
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

const { liveMassKg, claimDead, drainMass, tickExposure, resolveDeposits, getDeposit } =
    await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'deposits.js')));
const { getRun, resetRun } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'run.js')));
const { DEPOSITS, WORLDS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));
const { surfaceHeightAt, regolithDepthAt } =
    await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));
const { Regolith, LEVELS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'terrain.js')));

const world = WORLDS.TRAINING_GROUNDS, seed = world.seed;
const sceneStub = {
    level: 1, terrain: null, add: anyStub,
    textures: { exists: () => false, remove() {}, createCanvas: () => tex },
};

let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, cond, detail = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!cond) failed++;
}
const claim = (type, massKg, exposedAtS = null) => ({
    id: 'syn', erupts: false, massKg, exposedAtS,
    halfLifeS: DEPOSITS.TYPES[type].halfLifeS,
});
const close = (a, b, eps) => Math.abs(a - b) <= eps;

// [1] inert while buried: the ping reveals, nothing more
const buried = claim('CLATHRATE', 80);
const inertOk = [0, 30, 600, 3600].every((t) => liveMassKg(buried, t) === 80);
check('1  inert while buried: discovered+unexposed is constant forever', inertOk,
    `80 kg at t=0/30/600/3600 s, all reads ${liveMassKg(buried, 3600)} kg`);

// [2] exact exponential for all three compositions
const formulaOk = ['ICE', 'CO2', 'CLATHRATE'].every((ty) => {
    const hl = DEPOSITS.TYPES[ty].halfLifeS;
    const d = claim(ty, 100, 0);
    return [7, 30, 91.5].every((t) =>
        close(liveMassKg(d, t), 100 * Math.pow(0.5, t / hl), 1e-9));
});
check('2  exact exponential: liveMass == base*0.5^(dt/halfLife), 3 compositions', formulaOk,
    `t-half ${DEPOSITS.TYPES.ICE.halfLifeS}/${DEPOSITS.TYPES.CO2.halfLifeS}/${DEPOSITS.TYPES.CLATHRATE.halfLifeS} s`);

// [3] the errata row as shipped spec (Table 3's stale row corrected)
const cl80 = claim('CLATHRATE', 80, 0);
const row = [30, 60, 90, 120].map((t) => liveMassKg(cl80, t));
const rowOk = close(row[0], 35, 0.6) && close(row[1], 15, 0.6)
    && close(row[2], 7, 0.6) && close(row[3], 3, 0.6);
check('3  errata row: exposed 80kg clathrate -> 35/15/7/3 kg at 30/60/90/120 s', rowOk,
    row.map((m) => m.toFixed(1)).join(' / ') + ' kg');

// [4] dead floor: below the husk the claim reads EMPTY, mass never negative
const withering = claim('CLATHRATE', 40, 0);
const deadAt = 140;   // 40*0.5^(140/25) = 0.82 kg < HUSK_KG
const floorOk = !claimDead(withering, 130) && claimDead(withering, deadAt)
    && liveMassKg(withering, 5000) >= 0;
check('4  dead floor: < 1 kg reads EMPTY, mass never negative', floorOk,
    `alive at 130 s (${liveMassKg(withering, 130).toFixed(2)} kg), dead at 140 s (${liveMassKg(withering, deadAt).toFixed(2)} kg)`);

// [5] geodes exempt: no clock, never dead
const geode = { id: 'g', erupts: true, massKg: 0, halfLifeS: null, exposedAtS: 100 };
check('5  geodes exempt: erupts claims have no clock', liveMassKg(geode, 999) === 0 && !claimDead(geode, 999),
    'live == massKg, claimDead false');

// [6] drain seam: re-baseline + restart, the closed form stays exact
const d6 = claim('CLATHRATE', 80, 0);
const live30 = liveMassKg(d6, 30);
drainMass(d6, 30, 20);
const drainOk = d6.exposedAtS === 30 && close(d6.massKg, live30 - 20, 1e-9)
    && close(liveMassKg(d6, 60), (live30 - 20) * Math.pow(0.5, 30 / 25), 1e-9);
check('6  drain seam: drainMass re-baselines and restarts the clock exactly', drainOk,
    `${live30.toFixed(2)} - 20 = ${d6.massKg.toFixed(2)} kg at re-baseline; ${liveMassKg(d6, 60).toFixed(2)} kg 30 s later`);

// [7] integration: real terrain -- carve exposes, eviction keeps the clock
resetRun();
const run = getRun();
const claims = resolveDeposits(run, seed, 2000, 20000, world)
    .filter((d) => !d.erupts && d.mat != null);   // integration needs a BANDED claim
const c = claims.find((d) => d.type === 'ICE') || claims[0];
if (!c) {
    check('7  integration: generated claim located', false, 'no banded claim in 2k..20k');
} else {
    const terrain = new Regolith(sceneStub);
    sceneStub.terrain = terrain;
    terrain.buildStrip(world, LEVELS[1].spawn.x);
    terrain.slideTo(c.cx);
    // expose the band at the claim centre (seamtest 17's per-column arithmetic:
    // the band's absolute top follows the dunes -- never scan-column targets)
    const digX = Math.round(c.cx);
    const topAt = (x) => surfaceHeightAt(seed, x) + regolithDepthAt(seed, x) + c.depth;
    terrain.carve(digX, topAt(digX) + 8 - 6, 6, false);   // bowl bottom = top + 8
    const stored = getDeposit(run, seed, c.id, world, c.cx - 500, c.cx + 500);
    stored.discovered = true;
    run.elapsedS = 100;
    tickExposure(run, terrain, seed, world, 1);
    const stamped = stored.exposedAtS === 100;
    // eviction: 3000 px away, the journal fallback still answers the volatile,
    // the stamp is sticky, and the closed form is unchanged by the travel
    run.elapsedS = 130;
    terrain.slideTo(c.cx + 3000);
    const matFar = terrain.surfaceMatAt(digX);
    tickExposure(run, terrain, seed, world, 1);
    const expected = c.massKg * Math.pow(0.5, 30 / c.halfLifeS);
    const integOk = stamped && stored.exposedAtS === 100 && matFar === c.mat
        && close(liveMassKg(stored, 130), expected, 1e-9);
    check('7  integration: carve stamps, eviction keeps the clock (off-window == in-window)',
        integOk,
        `${c.type} @${Math.round(c.cx)}: stamp@100, far-mat ${matFar}==${c.mat}, mass@130s ${liveMassKg(stored, 130).toFixed(2)} == ${expected.toFixed(2)} kg`);
    // [8] persistence: the stamps live in the run; reset regenerates pristine
    const viewed = resolveDeposits(run, seed, 2000, 20000, world).find((d) => d.id === c.id);
    resetRun();
    const run2 = getRun();
    const fresh = resolveDeposits(run2, seed, 2000, 20000, world).find((d) => d.id === c.id);
    const persistOk = viewed && viewed.exposedAtS === 100
        && fresh && fresh.exposedAtS == null && fresh.massKg === c.massKg
        && run2.depositState.size === 0;
    check('8  persistence: stamps survive reissue in the run; newRun is pristine', persistOk,
        `kept exposedAtS=${viewed && viewed.exposedAtS}; fresh exposedAtS=${fresh && fresh.exposedAtS}, ${fresh && fresh.massKg} kg`);
}

console.log(`\n${failed === 0 ? 'RESULT: PASS (decaytest green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed ? 1 : 0);

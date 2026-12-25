/**
 * drilltest — T1 acceptance for the drill & siphon (Sortie M3e).
 * Produces: the extraction-phase verdicts, as maths over state driven headless through the REAL drill.
 * Consumes: the real regolith drill module with Phaser stubbed.
 */
// drilltest — T1 acceptance for the drill & siphon (Sortie M3e).
// The extraction phase as maths on a state, driven headless over the REAL
// terrain class: offset-scaled throughput, mass conservation claim <-> hold,
// the bore a session carves (and the CA slumping it back in), drill heat as
// the clathrate hair-trigger (target or neighbour), the deploy delay, and
// the sprint economy as a derived number.
//
//   1  siphon rate       exact at the §5.4 anchors + midpoint + 0.9 tail + 0
//   2  deploy delay      no siphon before DRILL.deployS elapses
//   3  mass conservation claim lost == cargo gained while under the cap
//   4  hold plateau      siphon stops at the cap, claim untouched after
//   5  bore + sink       the surface under the probe drops ~ px/kg drained
//                        (real terrain, real carve); a long session sinks it
//   6  heat cook-off     sustained clathrate drilling ignites once (~25 kg in)
//   7  neighbour fuse    drilling ICE beside a clathrate cooks the NEIGHBOUR
//   8  stable types      ice and CO2 never cook (ruling: CO2's drill
//                        interaction is its exposed boil)
//   9  dead claim        events.dead, no further drain
//   10 the sprint         clathrate recoverable-before-cookoff ~= 25 kg at
//                        centre drilling -- the sprint lesson as a number
//   11 detection          claimUnderProbe: nearest centre wins, discovery-blind
//
//   node tools/regolith-devkit/harness/drilltest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };
let _s = 0x51ea0005;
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

const { siphonRateAt, claimUnderProbe, newDrillState, stepDrill, coolDrill } =
    await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'drill.js')));
globalThis.__dep = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'deposits.js')));
const { DEPOSITS, DRILL, SHIPS, WORLDS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));
const { getRun, resetRun } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'run.js')));
const { Regolith, LEVELS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'terrain.js')));
const { surfaceHeightAt, regolithDepthAt } =
    await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));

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
const close = (a, b, eps) => Math.abs(a - b) <= eps;
// a plain probe object: stepDrill only needs the kinematic/mass fields
const probe = (x) => ({
    x, cargoKg: 0, fuelKg: 400, massKg: SHIPS.RL1.dryMassKg + 400,
    shipCfg: SHIPS.RL1, onGround: true,
});
// a synthetic claim: stepDrill touches massKg/exposedAtS via drainMass and
// reads geometry -- exactly the stored-claim shape in run.depositState
const claimOf = (type, massKg, cx, radius = 60) => ({
    id: 'syn', ci: -1, type, mat: null, cx, x0: cx - radius, x1: cx + radius,
    radius, depth: 0, thick: 0, massKg, valueCr: DEPOSITS.TYPES[type].valueCr,
    halfLifeS: DEPOSITS.TYPES[type].halfLifeS, erupts: false,
    discovered: true, exposedAtS: null,
});
// one dt of drilling at elapsed t
const tick = (drill, lander, terrain, claim, run, dt = 0.1) => {
    run.elapsedS += dt;
    return stepDrill(drill, lander, terrain, claim, run, seed, world, dt);
};

// [1] siphon rate: anchors, midpoint, tail, outside
const r60 = claimOf('ICE', 100, 0);
const rateOk = siphonRateAt(r60, 0) === 5.0
    && close(siphonRateAt(r60, 15), 4.4, 1e-9)     // 0.25 radius
    && close(siphonRateAt(r60, 30), 3.8, 1e-9)     // 0.5
    && close(siphonRateAt(r60, 45), 3.1, 1e-9)     // 0.75
    && close(siphonRateAt(r60, 22.5), 4.1, 1e-9)   // midpoint
    && close(siphonRateAt(r60, 54), 2.68, 1e-9)    // 0.9: the §4.4 tail slope
    && siphonRateAt(r60, 61) === 0;                // outside the radius
check('1  siphon rate: exact at anchors, midpoint, 0.9 tail, outside', rateOk,
    `5.0 / 4.4 / 3.8 / 3.1 anchors, mid 4.1, 0.9 -> ${siphonRateAt(r60, 54).toFixed(2)}, outside 0`);

// [2] deploy delay: no siphon before the sprite is out
{
    resetRun();
    const run = getRun();
    const drill = newDrillState();
    const lander = probe(0), cl = claimOf('ICE', 100, 0);
    const e = tick(drill, lander, terrain0(), cl, run);
    check('2  deploy delay: no siphon while the sprite extends',
        e.drained === undefined && drill.deployT > 0,
        `deployT ${drill.deployT.toFixed(2)}s, drained ${e.drained === undefined ? 'nothing' : e.drained}`);
}
/** Builds (once) and caches the baseline terrain the drill tests mine. */
function terrain0() {
    if (!globalThis.__dT) {
        const t = new Regolith(sceneStub);
        sceneStub.terrain = t;
        t.buildStrip(world, LEVELS[1].spawn.x);
        globalThis.__dT = t;
    }
    return globalThis.__dT;
}

// [3] mass conservation WITH boil (M3g): the drilled claim is exposed, so its
// own half-life decay adds to the siphon drain -- claim lost == cargo gained
// + boil, and the boil is bounded by the half-life over the elapsed time
{
    resetRun();
    const run = getRun();
    const drill = newDrillState();
    const lander = probe(0), cl = claimOf('ICE', 120, 0);
    tick(drill, lander, terrain0(), cl, run);   // deploy
    for (let i = 0; i < 20; i++) tick(drill, lander, terrain0(), cl, run);
    const drained = 120 - cl.massKg;
    const boilBound = 120 * (1 - Math.pow(0.5, 2 / 90));   // 2 s of ICE decay
    check('3  mass conservation: claim lost == cargo gained + bounded boil',
        drained >= lander.cargoKg && drained - lander.cargoKg <= boilBound,
        `claim -${drained.toFixed(3)} kg, hold +${lander.cargoKg.toFixed(3)} kg, boil ${(drained - lander.cargoKg).toFixed(3)} <= ${boilBound.toFixed(3)} kg`);
}

// [4] hold plateau: siphon stops at the cap, claim untouched after
{
    resetRun();
    const run = getRun();
    const drill = newDrillState();
    const lander = probe(0), cl = claimOf('ICE', 500, 0);
    lander.cargoKg = SHIPS.RL1.holdCapacityKg - 0.5;
    tick(drill, lander, terrain0(), cl, run);   // deploy
    let fullSeen = false;
    for (let i = 0; i < 30 && !fullSeen; i++) fullSeen = !!tick(drill, lander, terrain0(), cl, run).full;
    const before = cl.massKg;
    const after = tick(drill, lander, terrain0(), cl, run);
    check('4  hold plateau: full hold stops the siphon (events.full, claim untouched)',
        fullSeen && lander.cargoKg === SHIPS.RL1.holdCapacityKg && after.drained === undefined && cl.massKg === before,
        `hold ${lander.cargoKg} kg at cap, claim stayed ${before} kg`);
}

// [5] extraction subsidence: the probe's footing is PRESERVED and the claim's
// span subsides instead (real terrain; the M3h footing-preservation contract)
{
    resetRun();
    const run = getRun();
    const drill = newDrillState();
    const t = terrain0();
    const cx = 1500;
    t.slideTo(cx);
    const lander = probe(cx), cl = claimOf('ICE', 120, cx);
    const surfAt = (x) => t.surfaceYAt(x);
    const probe0 = surfAt(cx), far0 = surfAt(cx - 45);   // the cursor's reached side
    tick(drill, lander, t, cl, run);            // deploy
    for (let i = 0; i < 30; i++) tick(drill, lander, t, cl, run);
    const probeDrop = surfAt(cx) - probe0;      // footing: must be intact
    const farDrop = surfAt(cx - 45) - far0;     // span: must subside
    check('5  extraction: footing preserved, the span subsides elsewhere',
        probeDrop <= 0.5 && farDrop >= 0.15 && lander.cargoKg > 10,
        `probe col ${probeDrop.toFixed(2)} px (protected), span col @-45 ${farDrop.toFixed(2)} px subsided (proportional spread), ${lander.cargoKg.toFixed(1)} kg pulled`);
}

// [6] heat cook-off: sustained clathrate drilling ignites once, ~25 kg in.
// Over a REAL generated claim -- the neighbour scan queries real claims, so
// the cooked pocket must be one (in-game the target always is).
{
    resetRun();
    const run = getRun();
    const { resolveDeposits, getDeposit } = globalThis.__dep;
    const clat = resolveDeposits(run, seed, -20000, 20000, world).find((d) => d.type === 'CLATHRATE');
    const stored = getDeposit(run, seed, clat.id, world, clat.cx - 500, clat.cx + 500);
    const drill = newDrillState();
    const lander = probe(stored.cx), t = terrain0();
    t.slideTo(stored.cx);
    tick(drill, lander, t, stored, run);        // deploy
    let ignited = null, guard = 0;
    while (!ignited && guard++ < 200) {
        const e = tick(drill, lander, t, stored, run);
        if (e.ignited) ignited = e.ignited;
    }
    check('6  heat cook-off: sustained clathrate drilling ignites once, ~25 kg in',
        ignited && ignited.id === stored.id && drill.fired && lander.cargoKg > 24 && lander.cargoKg < 27,
        `cooked after ${lander.cargoKg.toFixed(1)} kg (heat ${drill.heat.toFixed(2)} >= ${DRILL.heatIgnite})`);
}

// [7] neighbour fuse: drilling ICE beside a clathrate cooks the NEIGHBOUR
{
    resetRun();
    const run = getRun();
    const { resolveDeposits } = globalThis.__dep;
    const clat = resolveDeposits(run, seed, -20000, 20000, world).find((d) => d.type === 'CLATHRATE');
    if (!clat) check('7  neighbour fuse: clathrate located', false, 'none in +-20k');
    else {
        const drill = newDrillState();
        const ice = claimOf('ICE', 200, clat.cx - 35);
        const lander = probe(ice.cx), t = terrain0();
        t.slideTo(ice.cx);
        tick(drill, lander, t, ice, run);       // deploy
        let ignited = null, guard = 0;
        while (!ignited && guard++ < 400) {
            const e = tick(drill, lander, t, ice, run);
            if (e.ignited) ignited = e.ignited;
        }
        check('7  neighbour fuse: drilling ICE beside clathrate cooks the NEIGHBOUR',
            ignited != null && ignited.type === 'CLATHRATE',
            `ICE @${ice.cx} cooked clathrate @${ignited && ignited.cx} at heat ${drill.heat.toFixed(2)}`);
    }
}

// [8] stable types: ice and CO2 never cook under drill heat -- non-vacuous:
// heat is driven WELL past the threshold, and the type gate still refuses
{
    resetRun();
    const run = getRun();
    const { resolveDeposits, getDeposit } = globalThis.__dep;
    let ok = true, note = '';
    // isolated pockets: no clathrate EDGE within the fuse radius, or the
    // neighbour rule (correctly) fires and the type gate goes untested.
    // Same nearest-edge metric the game's fuse uses.
    const nearClat = (d) => resolveDeposits(run, seed, d.cx - 500, d.cx + 500, world)
        .some((o) => o.type === 'CLATHRATE'
            && Math.max(0, Math.abs(d.cx - o.cx) - o.radius) <= DRILL.heatRadius + 5);
    for (const ty of ['ICE', 'CO2']) {
        const gen = resolveDeposits(run, seed, -20000, 20000, world)
            .find((d) => d.type === ty && !nearClat(d));
        if (!gen) { ok = false; note = 'isolated ' + ty + ' not found'; break; }
        const stored = getDeposit(run, seed, gen.id, world, gen.cx - 500, gen.cx + 500);
        const drill = newDrillState();
        const lander = probe(stored.cx), t = terrain0();
        t.slideTo(stored.cx);
        tick(drill, lander, t, stored, run);
        for (let i = 0; i < 60; i++) {
            if (tick(drill, lander, t, stored, run).ignited) { ok = false; note = ty + ' cooked'; break; }
        }
        if (drill.heat <= DRILL.heatIgnite) { ok = false; note = ty + ' heat never crossed the threshold (vacuous)'; }
        else note = `${ty}: heat ${drill.heat.toFixed(1)} > ${DRILL.heatIgnite}, no fire`;
    }
    check('8  stable types: ice and CO2 never cook (heat past threshold, no fire)', ok, note);
}

// [9] dead claim: events.dead, no further drain
{
    resetRun();
    const run = getRun();
    const drill = newDrillState();
    const lander = probe(0), cl = claimOf('CLATHRATE', 2, 0);   // nearly boiled already
    cl.exposedAtS = 0; run.elapsedS = 100;
    tick(drill, lander, terrain0(), cl, run);   // deploy
    let deadSeen = false;
    for (let i = 0; i < 30 && !deadSeen; i++) deadSeen = !!tick(drill, lander, terrain0(), cl, run).dead;
    check('9  dead claim: events.dead once below the husk', deadSeen,
        '2 kg clathrate at t=100 is long dead; the siphon refuses it');
}

// [10] the sprint economy: clathrate recoverable-before-cookoff as a number
{
    const safeKg = DRILL.heatIgnite / DRILL.heatPerKg;
    check('10 the sprint: ~25 kg of clathrate before the cook-off at centre drilling',
        close(safeKg, 25.45, 0.1),
        `heat ${DRILL.heatIgnite} / ${DRILL.heatPerKg}/kg -> ${safeKg.toFixed(2)} kg at 5.0 kg/s (~5 s), then it burns`);
}

// [11] detection: claimUnderProbe works discovery-blind (the ov0 beacon cell)
{
    resetRun();
    const run = getRun();
    const { resolveDeposits } = globalThis.__dep;
    const ov0 = resolveDeposits(run, seed, 50, 2150, world).find((d) => d.id === 'ov0');
    const found = claimUnderProbe(run, seed, world, ov0.cx);
    check('11 detection: claimUnderProbe finds the claim (discovery-blind)',
        found && found.id === 'ov0' && Math.abs(ov0.cx - found.cx) <= found.radius,
        found ? `${found.id} @${found.cx} (undiscovered: ${!found.discovered})` : 'none');
}

console.log(`\n${failed === 0 ? 'RESULT: PASS (drilltest green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed ? 1 : 0);



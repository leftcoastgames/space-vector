/**
 * depositest — T1 acceptance for the claims system (Sortie M3b).
 * Produces: verdicts over regolith/deposits.js — the pure claim generation across the 3a band.
 * Consumes: the real regolith deposits module, headless.
 */
// depositest — T1 acceptance for the claims system (Sortie M3b).
// Exercises regolith/deposits.js — the pure generation over the 3a band
// lattice, the world-spec overrides, and the run-state merge:
//
//   1  determinism      two generation passes over +-20k px are identical
//   2  mass ranges      every claim's mass sits in its Table 4 band
//   3  pad exclusion    no claim overlaps a pad span or ramp (BEDROCK-locked)
//   4  band 1:1         every banded claim's type/span matches its band
//   5  geodes           present, zero mass, erupts flag, in distribution
//   6  run merge        materialize -> mutate -> resolve reflects; reset purges
//   7  tutorial claims  the 3 training overrides are ICE, near the pads
//   8  strip factory    stripWorld() yields distinct per-run seeds
//
//   node tools/regolith-devkit/harness/depositest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, cond, detail = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!cond) failed++;
}
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

const depositsMod = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'deposits.js')));
const strata = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));
const config = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));
const { depositAtCell, depositsInRange, resolveDeposits } = depositsMod;
const { bandAtX } = strata;
const { WORLDS, DEPOSITS, stripWorld } = config;

const SEED = WORLDS.TRAINING_GROUNDS.seed;
const XA = -10000, XB = 20000;

// [1] determinism
const pass1 = [];
for (let x = XA; x <= XB; x += 61) pass1.push(JSON.stringify(depositsInRange(SEED, x, x, null)));
let detOk = true;
let j = 0;
for (let x = XA; x <= XB && detOk; x += 61, j++) {
    if (JSON.stringify(depositsInRange(SEED, x, x, null)) !== pass1[j]) detOk = false;
}
check('1  determinism: two passes identical', detOk, `${pass1.length} probes over ${XB - XA} px`);

// collect the full field once (non-null cells)
const field = [];
for (let ci = Math.floor(XA / 384); ci <= Math.floor(XB / 384); ci++) {
    const d = depositAtCell(SEED, ci, null);
    if (d) field.push(d);
}
const byType = {};
for (const d of field) (byType[d.type] = byType[d.type] || []).push(d);

// [2] mass ranges per Table 4
let rangeOk = true, rangeNote = '';
for (const [type, list] of Object.entries(byType)) {
    const spec = DEPOSITS.TYPES[type];
    for (const d of list) {
        if (d.massKg < spec.massKg[0] || d.massKg > spec.massKg[1]) {
            rangeOk = false; rangeNote = `${type} claim ${d.id} mass ${d.massKg} outside [${spec.massKg}]`;
        }
    }
}
check('2  mass ranges: every claim within its Table 4 band', rangeOk, rangeNote
    || Object.entries(byType).map(([t, l]) => `${t}:${l.length}(mean ${Math.round(mean(l.map((d) => d.massKg)))}kg)`).join(', '));

// [3] pad exclusion (with structures)
const TW = WORLDS.TRAINING_GROUNDS;
let padOk = true;
for (let ci = Math.floor(XA / 384); ci <= Math.floor(XB / 384); ci++) {
    const d = depositAtCell(SEED, ci, TW.structures);
    if (!d) continue;
    for (const st of TW.structures) {
        if (d.x1 >= st.x0 - 170 && d.x0 <= st.x1 + 170) { padOk = false; }
    }
}
check('3  pad exclusion: no claim under a pad or its ramps', padOk, `${TW.structures.length} pads checked`);

// [4] band 1:1: every banded claim's type/span agrees with its band
let bandOk = true, bandNote = '';
for (const d of field) {
    if (d.type === 'GEODE') continue;
    const b = bandAtX(SEED, d.cx);
    if (!b || b.material !== d.mat || Math.abs(b.cx - d.cx) > 0.01
        || Math.abs(b.x0 - d.x0) > 0.01 || Math.abs(b.x1 - d.x1) > 0.01) {
        bandOk = false; bandNote = `claim ${d.id} disagrees with its band`;
    }
}
check('4  band 1:1: claims and bands are two views of one cell', bandOk, bandNote || `${field.filter((d) => d.type !== 'GEODE').length} banded claims verified`);

// [5] geodes: present in distribution, zero mass, erupts
const geodes = byType.GEODE || [];
check('5  geodes: present, zero-mass, eruptive', geodes.length >= 1
    && geodes.every((g) => g.massKg === 0 && g.erupts && g.halfLifeS === null),
    `${geodes.length} geodes over the sweep (expect ~8% of bandless cells)`);

// [6] run merge: materialize -> mutate -> resolve reflects; reset purges
const runMod = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'run.js')));
const run1 = runMod.getRun();
const world = WORLDS.TRAINING_GROUNDS;
const near = depositsMod.resolveDeposits(run1, SEED, 50, 2150, world)[0];
run1.depositState.set(near.id, { ...near, massKg: near.massKg - 40, discovered: true, exposedAtS: 42 });
const after = depositsMod.resolveDeposits(run1, SEED, 50, 2150, world).find((d) => d.id === near.id);
const mergeOk = after && after.massKg === near.massKg - 40 && after.discovered === true && after.exposedAtS === 42;
runMod.resetRun();
const run2 = runMod.getRun();
const fresh = depositsMod.resolveDeposits(run2, SEED, 50, 2150, world).find((d) => d.id === near.id);
check('6  run merge: touched claims mutate, reset regenerates pure',
    mergeOk && fresh.massKg === near.massKg && !fresh.discovered && run2.depositState.size === 0,
    `drained ${near.massKg} -> ${after.massKg} kg, discovered=${after.discovered}; reset -> ${fresh.massKg} kg pristine`);

// [7] tutorial claims: the training overrides are ICE near the pads
const tutorial = depositsMod.resolveDeposits(run2, SEED, 50, 2150, world)
    .filter((d) => d.id.startsWith('ov'));
const tutOk = tutorial.length === 3 && tutorial.every((d) => d.type === 'ICE'
    && d.massKg >= 80 && d.massKg <= 150
    && TW.structures.every((st) => d.x1 < st.x0 - 170 || d.x0 > st.x1 + 170));
check('7  tutorial claims: 3 ICE pockets, clear of the pads', tutOk,
    tutorial.map((d) => `${d.cx}:${d.type} ${d.massKg}kg`).join(', '));

// [8] strip factory: distinct per-run seeds, correct spec shape
const s1 = stripWorld(0x1111), s2 = stripWorld(0x2222);
check('8  strip factory: per-run seeds, radar-only spec',
    s1.seed === 0x1111 && s2.seed === 0x2222 && s1.seed !== s2.seed
    && s1.structures.length === 0 && s1.preRevealDeposits === false
    && s1.gravPx === 10,
    `seeds ${s1.seed}/${s2.seed}, no structures, beacons off`);

console.log(`\n${failed === 0 ? 'RESULT: PASS (depositest green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed ? 1 : 0);

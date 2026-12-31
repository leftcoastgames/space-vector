#!/usr/bin/env node
// encabtest.mjs — conformance test for the Encabulator Emulator's lattice.
//
// The puzzle engine is the one piece of the game that must be provably the
// same everywhere: the web page, a future hardware firmware, and any reseeded
// fold all run buildLattice() + evaluate() from deploy/encabulator/lattice.js.
// This test is the contract:
//
//   1. determinism   — the same seed key always builds the same lattice
//   2. dominance     — every hidden unit and every channel is diagonal-dominant,
//                      which is the proof that needles are monotone in their own
//                      dial (coordinate descent always converges)
//   3. monotonicity  — the same property checked numerically, dial sweeps
//   4. solvability   — the target search returns a target with >= MIN_PREIMAGES
//                      preimages and a basin-centered best preimage, on every
//                      seed tested (the day must never be unsolvable)
//   5. golden vectors — fixed seeds pin target, preimage count and sample
//                      probe outputs; a change here is a change to the puzzle
//                      itself and must be deliberate
//
// Usage: npm run encab:test   (or: node tools/encabtest.mjs)
// Exit code 0 only if every check passes.

import { buildLattice, evaluate, DIALS, DETENTS, DIAL_COUNT, CHANNEL_COUNT, HIDDEN_COUNT, BINS, MIN_PREIMAGES, MIN_MARGIN } from '../deploy/encabulator/lattice.js';

let failed = 0;
let checks = 0;

function check(ok, label) {
    checks++;
    if (!ok) { failed++; console.log('  FAIL  ' + label); }
}

// ---------------------------------------------------------------- 1. determinism
const seeds = [];
for (let i = 1; i <= 40; i++) seeds.push('daily:2026' + String(100 + i));

for (const key of ['daily:20261218', 'seed:GOLDEN1', 'seed:TEST4', ...seeds.slice(0, 5)]) {
    const a = JSON.stringify(buildLattice(key));
    const b = JSON.stringify(buildLattice(key));
    check(a === b, `determinism: ${key}`);
}

// ---------------------------------------------------------------- 2. dominance
for (const key of seeds) {
    const lat = buildLattice(key);
    for (let j = 0; j < HIDDEN_COUNT; j++) {
        let cross = 0;
        for (let i = 0; i < DIAL_COUNT; i++) if (i !== j) cross += Math.abs(lat.weights.w1[j][i]);
        check(lat.weights.w1[j][j] > cross, `dominance w1 hidden ${j} (${key})`);
    }
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        let cross = 0;
        for (let j = 0; j < HIDDEN_COUNT; j++) if (j !== k) cross += Math.abs(lat.weights.w2[k][j]);
        check(lat.weights.w2[k][k] > cross, `dominance w2 channel ${k} (${key})`);
    }
}

// ---------------------------------------------------------------- 3. monotonicity
for (const key of seeds.slice(0, 10)) {
    const lat = buildLattice(key);
    for (let d = 0; d < DIAL_COUNT; d++) {
        for (const base of [0, 7, 15]) {
            let prev = -1;
            for (let v = 0; v < DETENTS; v++) {
                const dials = [base, base, base, base];
                dials[d] = v;
                const a = evaluate(lat, dials).activations[d];
                check(a >= prev - 1e-9, `monotonicity dial ${DIALS[d]} base ${base} v ${v} (${key})`);
                prev = a;
            }
        }
    }
}

// ---------------------------------------------------------------- 4. solvability
for (const key of seeds) {
    const lat = buildLattice(key);
    check(lat.preimages >= MIN_PREIMAGES, `preimages ${lat.preimages} >= ${MIN_PREIMAGES} (${key})`);
    check(lat.margin >= MIN_MARGIN, `margin ${lat.margin.toFixed(3)} >= ${MIN_MARGIN} (${key})`);
}

// spot-check the preimage count by brute force on three seeds
for (const key of seeds.slice(0, 3)) {
    const lat = buildLattice(key);
    let count = 0;
    for (let n = 0; n < Math.pow(DETENTS, DIAL_COUNT); n++) {
        const dials = [n % 16, Math.floor(n / 16) % 16, Math.floor(n / 256) % 16, Math.floor(n / 4096) % 16];
        if (evaluate(lat, dials).output === lat.target) count++;
    }
    check(count === lat.preimages, `preimage count by enumeration ${count} == ${lat.preimages} (${key})`);
}

// ---------------------------------------------------------------- 5. golden vectors
const GOLDEN = [
    {
        key: 'seed:GOLDEN1', target: '9776', preimages: 200,
        probes: [
            { dials: [0, 0, 0, 0], output: '6656', sideFumble: 61, folded: false },
            { dials: [15, 8, 3, 12], output: '9869', sideFumble: 73, folded: false },
            { dials: [2, 12, 4, 3], output: '6866', sideFumble: 66, folded: false },
            { dials: [7, 1, 9, 14], output: '7689', sideFumble: 57, folded: false },
        ],
    },
    {
        key: 'daily:20261218', target: '6977', preimages: 195,
        probes: [
            { dials: [0, 0, 0, 0], output: '6666', sideFumble: 65, folded: false },
            { dials: [15, 8, 3, 12], output: 'a869', sideFumble: 52, folded: false },
            { dials: [2, 12, 4, 3], output: '6977', sideFumble: 92, folded: true },
            { dials: [7, 1, 9, 14], output: '8689', sideFumble: 48, folded: false },
        ],
    },
];

for (const g of GOLDEN) {
    const lat = buildLattice(g.key);
    check(lat.target === g.target, `golden target ${g.key}: ${lat.target} == ${g.target}`);
    check(lat.preimages === g.preimages, `golden preimages ${g.key}: ${lat.preimages} == ${g.preimages}`);
    for (const p of g.probes) {
        const r = evaluate(lat, p.dials);
        check(r.output === p.output && r.sideFumble === p.sideFumble && r.folded === p.folded,
            `golden probe ${g.key} ${p.dials.join(',')}: ${r.output}/${r.sideFumble}/${r.folded}`);
    }
}

// the fold condition is exact match, nothing else
{
    const lat = buildLattice('daily:20261218');
    const preimage = evaluate(lat, [2, 12, 4, 3]);
    const other = evaluate(lat, [2, 12, 4, 2]);
    check(preimage.folded && preimage.output === lat.target, 'fold condition accepts the exact target');
    check(!other.folded, 'fold condition rejects a one-detent miss');
    check(BINS === 16, 'Apprentice tier bins == 16');
}

console.log(`${checks} checks, ${failed} failed`);
console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS — lattice conforms (deterministic, dominant, monotone, solvable, golden)');
process.exit(failed ? 1 : 0);

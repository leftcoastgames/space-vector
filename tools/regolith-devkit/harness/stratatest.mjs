/**
 * stratatest — T1 acceptance for the deterministic rock (Sortie M1a).
 * Produces: ten verdicts over regolith/strata.js per docs/Regolith_Sortie_Test_Plan.md §6 — determinism and distribution checks.
 * Consumes: the real regolith strata module, headless.
 */
// stratatest — T1 acceptance for the deterministic rock (Sortie M1a).
// Ten checks over regolith/strata.js, per docs/Regolith_Sortie_Test_Plan.md §6:
//   1 purity canary        Math.random replaced by a thrower during ALL strata
//                          calls -- the no-Math.random invariant, enforced
//   2 determinism          same (seed, page) -> byte-identical arrays, negative pages incl.
//   3 hash avalanche       single-bit seed flips toggle >= 12 of 32 output bits on avg
//   4 seed divergence      different seeds -> different page digests
//   5 seam continuity      neighbor-page handoff steps <= 2.0 px
//   6 distribution         heights in world band, slope stats bounded, no NaN over ±10k px
//   7 feel parity          strip height/slope statistics vs the LIVE buildWilds reference
//   8 boundary safety      feature supports stay inside their cell (the page±1
//                          consultation guarantee) + feature density bands
//   9 feature sanity       monolith apexes match the dome formula and are GLASS;
//                          shelves are flat BEDROCK runs; tectonic field is continuous
//  10 fresh-page quiescence SAND->SAND steps <= sand repose for >= 99.5% of columns
//                          (a freshly spliced page owes the CA nothing)
//
//   node tools/regolith-devkit/harness/stratatest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

// strata is pure: import directly, then arm the purity canary for good.
const strata = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));
const canary = () => { throw new Error('STRATA PURITY VIOLATION: Math.random called during generation'); };
Math.random = canary;

// feel reference: the live buildWilds sine stack as of d32ea54, frozen here.
// (The fixed-map builders were deleted in M1b -- strip-only, one code path --
// so the reference is the formula itself, which is what the generator was
// tuned to generalize: λ 1142/546/251 px @ 110/50/24 px around 940.)
const wildH = [];
for (let x = 0; x < 1600; x++) {
    wildH.push(940 + 110 * Math.sin(x * 0.0055)
        + 50 * Math.sin(x * 0.0115 + 1.7)
        + 24 * Math.sin(x * 0.025 + 0.5));
}

const { h32, valueNoise1D, sampleColumn, surfaceHeightAt, generatePage, geologyAt,
    tectonicAt, regolithDepthAt, bedrockTopAt, featureAtCell,
    bandAtX, volatileAtCell, VOLATILE_PROPS, isVolatile,
    PAGE_COLS, FEATURE_CELL, MAT, STRATA_TUNE, WORLDS } = strata;

// ---- stats helpers ----
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((v) => (v - m) * (v - m)))); };
/** The absolute height deltas between consecutive strata rows. */
function steps(hs) { const d = []; for (let i = 1; i < hs.length; i++) d.push(Math.abs(hs[i] - hs[i - 1])); return d; }
/** The p-percentile of a sorted list. */
function percentile(sorted, p) { return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]; }
/** An FNV-1a digest over the page's rock layout. */
function pageDigest(p) {
    let h = 0x811c9dc5;
    const byte = (b) => { h ^= b & 255; h = Math.imul(h, 16777619) >>> 0; };
    for (let i = 0; i < p.hcol.length; i++) {
        const v = Math.round(p.hcol[i] * 4) | 0;
        byte(v & 255); byte((v >>> 8) & 255); byte(p.mat[i]);
    }
    return (h >>> 0).toString(16);
}

let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, cond, detail = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!cond) failed++;
}

// ---- the strip sample used by several checks ----
const SEED = 0x5EED1234;
const X0 = -10000, X1 = 10000;
Math.random = canary;   // purity gate ON for everything below
try {
    // [1] purity: every strata entry point under the canary
    for (let i = 0; i < 12; i++) {
        generatePage(SEED + i * 7919, i - 6);
        sampleColumn(SEED, i * 977 - 5000);
        geologyAt(SEED, i * 331 - 2000, 940 + i);
        regolithDepthAt(SEED, i); bedrockTopAt(SEED, i); tectonicAt(SEED, i);
    }
    check('1  purity: no Math.random anywhere in strata', true, 'canary armed through all calls');

    // [2] determinism, negative pages included
    let det = true;
    for (const seed of [SEED, 7, -3]) {
        for (const p of [-2, -1, 0, 1, 2, 17]) {
            const a = generatePage(seed, p), b = generatePage(seed, p);
            for (let i = 0; i < PAGE_COLS; i++) {
                if (a.hcol[i] !== b.hcol[i] || a.mat[i] !== b.mat[i] || a.x0 !== b.x0) det = false;
            }
        }
    }
    check('2  determinism: regenerate -> byte-identical pages', det, 'seeds {SEED, 7, -3} x pages {-2..2, 17}');

    // [3] hash avalanche: single-bit seed flips vs fixed input
    let flips = 0, n = 0;
    for (let i = 0; i < 200; i++) {
        const s = h32(SEED, i, 4242);
        const base = h32(s, 12345, 0);
        for (let b = 0; b < 32; b++) {
            const flipped = h32(s ^ (1 << b), 12345, 0);
            let d = (base ^ flipped) >>> 0;
            while (d) { flips += d & 1; d >>>= 1; }
            n++;
        }
    }
    const avgFlips = flips / n;
    check('3  avalanche: bit-flip diffusion', avgFlips >= 12, `avg ${avgFlips.toFixed(2)} of 32 bits over ${n} samples`);

    // [4] seed divergence
    let diverged = 0;
    for (let p = 0; p < 6; p++) {
        if (pageDigest(generatePage(SEED, p)) !== pageDigest(generatePage(SEED + 1, p))) diverged++;
    }
    check('4  seed divergence: different rocks from different seeds', diverged >= 5, `${diverged}/6 pages differ`);

    // [5] seam continuity: neighbor-page handoff
    let worstSeam = 0;
    for (let k = -3; k < 3; k++) {
        const a = generatePage(SEED, k), b = generatePage(SEED, k + 1);
        worstSeam = Math.max(worstSeam, Math.abs(a.hcol[PAGE_COLS - 1] - b.hcol[0]));
    }
    check('5  seam continuity: page handoff steps', worstSeam <= 2.0, `worst seam step ${worstSeam.toFixed(3)} px`);

    // [6] distribution sanity over ±10k px
    const hs = [], sd = [];
    let nan = false, oob = 0;
    for (let x = X0; x <= X1; x++) {
        const h = surfaceHeightAt(SEED, x);
        if (!Number.isFinite(h)) nan = true;
        if (h < STRATA_TUNE.HARD_MIN - 1e-6 || h > STRATA_TUNE.HARD_MAX + 1e-6) oob++;
        hs.push(h);
        if (x > X0) sd.push(Math.abs(h - hs[hs.length - 2]));
    }
    const sdSorted = [...sd].sort((a, b) => a - b);
    const meanStep = mean(sd), p999 = percentile(sdSorted, 0.999), maxStep = sdSorted[sdSorted.length - 1];
    check('6  distribution: heights in world band, no NaN', !nan && oob === 0, `${oob} out-of-band columns over ±10k px`);
    // tail bands are set by FEATURE FACES (glass rims on slopes reach ~2.3 px/col,
    // bedrock ramps similar) -- they hold terrain, not sand. Sand-only CA work is
    // check 10's job; here we assert nothing in the strip is discontinuous.
    check('6  distribution: slope stats bounded', meanStep >= 0.05 && meanStep <= 0.8 && p999 <= 2.0 && maxStep <= 2.5,
        `mean|Δ| ${meanStep.toFixed(3)}, p99.9 ${p999.toFixed(2)}, max ${maxStep.toFixed(2)}`);

    // [7] feel parity vs the live buildWilds reference
    const stripMean = mean(hs), stripStd = std(hs);
    const wildMean = mean(wildH), wildStd = std(wildH);
    const wildSteps = steps(wildH), stripStepMean = meanStep;
    check('7  feel parity: height mean vs live wilds', Math.abs(stripMean - wildMean) <= 40,
        `strip mean ${stripMean.toFixed(1)} vs wilds ${wildMean.toFixed(1)}`);
    check('7  feel parity: height sigma in band', stripStd >= 55 && stripStd <= 125,
        `strip σ ${stripStd.toFixed(1)} (wilds σ ${wildStd.toFixed(1)}), band [55, 125] -- the full` +
        ' feature set intentionally carries more variance than bare dunes');
    check('7  feel parity: slope character comparable', stripStepMean >= 0.3 * mean(wildSteps) && stripStepMean <= 2.5 * mean(wildSteps),
        `strip mean|Δ| ${stripStepMean.toFixed(3)} vs wilds ${mean(wildSteps).toFixed(3)}`);

    // [8] boundary safety: feature supports inside their cell + density bands
    const cells = 400, ciBase = -200;
    let mono = 0, shelf = 0, supportLeak = 0;
    for (let ci = ciBase; ci < ciBase + cells; ci++) {
        const f = featureAtCell(SEED, ci);
        if (!f) continue;
        const cs = ci * FEATURE_CELL, ce = cs + FEATURE_CELL;
        const support = f.kind === 'shelf' ? f.halfW + f.blend : f.r;
        if (f.cx - cs < support - 0.5 || ce - f.cx < support - 0.5) supportLeak++;
        if (f.kind === 'monolith') mono++; else shelf++;
    }
    check('8  boundary safety: feature supports inside cells', supportLeak === 0, `${supportLeak} leaks over ${cells} cells`);
    // binomial bands: monolith p=.15 mean 60 std 7.1 ; shelf p=.08 mean 32 std 5.4 (n=400)
    check('8  feature density: monoliths', mono >= 44 && mono <= 76, `${mono} monoliths / ${cells} cells (band [44, 76])`);
    check('8  feature density: shelves', shelf >= 20 && shelf <= 44, `${shelf} shelves / ${cells} cells (band [20, 44])`);

    // [9] feature sanity: dome formula, flat shelves, tectonic continuity
    let domesOk = 0, domesSeen = 0, shelvesOk = 0, shelvesSeen = 0;
    for (let ci = ciBase; ci < ciBase + cells; ci++) {
        const f = featureAtCell(SEED, ci);
        if (!f) continue;
        if (f.kind === 'monolith') {
            domesSeen++;
            const s = sampleColumn(SEED, Math.round(f.cx));
            const apex = Math.max(STRATA_TUNE.HARD_MIN, Math.min(STRATA_TUNE.HARD_MAX, f.base - f.r * 0.85));
            if (s.mat === MAT.GLASS && Math.abs(s.h - apex) <= 0.6) domesOk++;
        } else {
            shelvesSeen++;
            let flat = true;
            for (let x = Math.round(f.cx - f.halfW); x <= Math.round(f.cx + f.halfW); x++) {
                const s = sampleColumn(SEED, x);
                if (s.mat !== MAT.BEDROCK || Math.abs(s.h - f.top) > 0.5) { flat = false; break; }
            }
            if (flat) shelvesOk++;
        }
    }
    check('9  monolith domes: apex formula + GLASS', domesOk === domesSeen, `${domesOk}/${domesSeen} domes exact`);
    check('9  shelves: flat BEDROCK spans at the anchor height', shelvesOk === shelvesSeen, `${shelvesOk}/${shelvesSeen} shelves flat`);
    let tectoMaxStep = 0, canyonCore = 0;
    for (let x = X0; x <= X1; x++) {
        const a = tectonicAt(SEED, x), b = tectonicAt(SEED, x + 1);
        if (Math.abs(b - a) > tectoMaxStep) tectoMaxStep = Math.abs(b - a);
        if (a <= -STRATA_TUNE.CANYON_DEPTH + 1e-6) canyonCore++;
    }
    check('9  tectonic field: continuous', tectoMaxStep <= 2.5, `max field step ${tectoMaxStep.toFixed(3)} px/col`);
    check('9  tectonic field: saturated canyon cores exist', canyonCore > 20, `${canyonCore} saturated columns over ±10k px`);

    // [10] fresh-page quiescence: the CA owes freshly spliced sand nothing
    let sandPairs = 0, sandQuiet = 0, sandMax = 0;
    for (let x = X0; x < X1; x++) {
        const a = sampleColumn(SEED, x), b = sampleColumn(SEED, x + 1);
        if (a.mat === MAT.SAND && b.mat === MAT.SAND) {
            sandPairs++;
            const st = Math.abs(b.h - a.h);
            if (st <= 1.56) sandQuiet++;
            if (st > sandMax) sandMax = st;
        }
    }
    const quietPct = (100 * sandQuiet) / sandPairs;
    check('10 quiescence: fresh sand needs no CA settling', quietPct >= 99.5 && sandMax <= 2.2,
        `${quietPct.toFixed(2)}% steps <= 1.55 repose, max SAND step ${sandMax.toFixed(2)} px`);

    // [11] world structures: pads are flat BEDROCK at their spec tops, with
    // ramps that never cliff (the landing approaches must be flyable)
    const TW = WORLDS.TRAINING_GROUNDS;
    let padsOk = true, padNote = '';
    for (const st of TW.structures) {
        for (let x = st.x0; x <= st.x1 && padsOk; x++) {
            const s = sampleColumn(TW.seed, x, TW.structures);
            if (s.mat !== MAT.BEDROCK || Math.abs(s.h - st.top) > 0.01) { padsOk = false; padNote = `pad span broken at x=${x}`; }
        }
        let prev = sampleColumn(TW.seed, st.x0 - 160, TW.structures).h;
        for (let x = st.x0 - 159; x <= st.x1 + 160 && padsOk; x++) {
            const cur = sampleColumn(TW.seed, x, TW.structures).h;
            if (Math.abs(cur - prev) > 3.0) { padsOk = false; padNote = `pad ramp cliff at x=${x}`; }
            prev = cur;
        }
    }
    check('11 structures: pads flat BEDROCK at spec tops, ramps cliff-free', padsOk, padNote || `${TW.structures.length} pads verified (fixed seed ${TW.seed})`);

    // [12] volatile bands (M3a): determinism, containment, stratigraphy and
    // the pristine-burial invariant (a generated page must NEVER expose one --
    // fresh pages still owe the CA nothing)
    {
        // determinism: two passes over a sweep agree exactly
        let detOk = true;
        const XA = -8000, XB = 12000;
        let bands = 0, cells = 0;
        const firstPass = [];
        for (let x = XA; x <= XB; x += 7) {
            firstPass.push(bandAtX(SEED, x));
        }
        let j = 0;
        for (let x = XA; x <= XB && detOk; x += 7, j++) {
            const b2 = bandAtX(SEED, x);
            const b1 = firstPass[j];
            if ((b1 === null) !== (b2 === null)) detOk = false;
            else if (b1 && (b1.material !== b2.material || b1.top !== b2.top || b1.bottom !== b2.bottom)) detOk = false;
        }
        // containment + density: bands sit inside their 384px cells; density
        // in [0.35, 0.75] of cells
        for (let ci = Math.floor(XA / 384); ci <= Math.floor(XB / 384); ci++) {
            const b = volatileAtCell(SEED, ci);
            cells++;
            if (!b) continue;
            bands++;
            const cx0 = ci * 384, cx1 = cx0 + 384;
            if (b.cx - b.halfW < cx0 + 8 || b.cx + b.halfW > cx1 - 8) detOk = false;
        }
        const density = bands / cells;
        check('12a volatile bands: deterministic, contained, density banded',
            detOk && density > 0.35 && density < 0.75,
            `${bands}/${cells} cells banded (${(density * 100).toFixed(1)}%), all inside cells`);

        // stratigraphy: geologyAt answers the band material within
        // [top, bottom) and the caprock below; pristine sampleColumn never
        // exposes one
        let geoOk = true, pristineOk = true, geoNote = '';
        let seenVolatile = 0;
        for (let x = XA; x <= XB; x += 13) {
            const s = sampleColumn(SEED, x);
            if (isVolatile(s.mat)) pristineOk = false;
            const b = bandAtX(SEED, x);
            if (!b) continue;
            seenVolatile++;
            if (geologyAt(SEED, x, b.top + 1) !== b.material) { geoOk = false; geoNote = `band material wrong at x=${x}`; }
            if (geologyAt(SEED, x, b.bottom + 2) === b.material) { geoOk = false; geoNote = `band leaks below bottom at x=${x}`; }
            if (b.top <= s.h) { geoOk = false; geoNote = `band exposed at pristine surface x=${x}`; }
        }
        check('12b volatile bands: buried, geologyAt answers them, pristine never shows one',
            geoOk && pristineOk && seenVolatile > 50, geoNote || `${seenVolatile} band columns probed, all buried`);
    }


    const prof = [];
    for (let x = X0; x <= X1; x += 1000) {
        const s = sampleColumn(SEED, x);
        prof.push(`${x}:${Math.round(s.h)}${['S', 'G', 'B', 'R'][s.mat]}`);
    }
    console.log('\nstrip profile (x:height+mat, S=sand G=glass B=bedrock):\n  ' + prof.join('  '));
    console.log(`\nreference: live wilds mean ${wildMean.toFixed(1)}, σ ${wildStd.toFixed(1)}, mean|Δ| ${mean(wildSteps).toFixed(3)}`);

} catch (e) {
    console.log(`FAIL  purity/execution: ${e.message}`);
    failed++;
}

// summary
console.log(`\n${failed === 0 ? 'RESULT: PASS (all stratatest checks green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed === 0 ? 0 : 1);


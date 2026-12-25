/**
 * seamtest — T1 acceptance for the windowed terrain (Sortie M1b).
 * Produces: the seam verdicts driving the REAL windowed Regolith class headlessly (Phaser stubbed, seeded RNG).
 * Consumes: the real regolith terrain module.
 */
// seamtest — T1 acceptance for the windowed terrain (Sortie M1b).
// Drives the REAL windowed Regolith class headlessly (Phaser stubbed, seeded
// Math.random) through build + long travel + edits, asserting the invariants
// docs/Regolith_Sortie_Test_Plan.md §6 step 1b calls for:
//
//   1  init integrity      fresh window == strata sampleColumn, byte-exact
//   2  travel integrity    30k px of scripted travel (right/left/mixed): no NaN,
//                          window == strata everywhere unedited, seam steps
//                          bounded at every splice, array identity preserved
//                          (allocated once, never reallocated)
//   3  in-window edits     a carved crater survives slides that stay in-window
//   4  eviction truth      slide past the window and back -> edits journaled and
//                          byte-identically RESTORED (the M1c contract; flips
//                          M1b's pristine-regeneration behavior)
//   5  dust follows        dust is glued to world coords across slides, and
//                          evicted dust is gone (dust is ephemeral by design)
//   6  plume across seams  carving paced across page boundaries works clean
//   7  round-trip          full edit session (explosion + glass bore + CA settle),
//                          20k px eviction, return -> byte-identical everywhere
//   8  journal bounded     carried journal state == edited columns, unchanged by
//                          extra travel (bounded by edits, not distance)
//   9  out-of-window hon.  surfaceY answers from the journal 20k px away --
//                          the predictor stays honest over edited terrain
//   10-12 stepped travel   right/left/mirrored/oscillated evict-return with
//                          journals present, in 64-px steps (no teleports) --
//                          the playtest-crater regression suite
//   13 carried journals    a fresh terrain built from run journals restores
//                          the edited world byte-identically (rebuild path)
//   14 periodic capture    edits fold into journals while stationary (no slides)
//   15 run holder          module singleton, reset, world spec sanity
//   +  perf                ms per slide, ms per update frame
//
//   node tools/regolith-devkit/harness/seamtest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };

// deterministic PRNG BEFORE module import: terrain ctor (flowClock) + dust
let _s = 0x51ea0001;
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

const { Regolith, LEVELS, WIN_COLS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'terrain.js')));
const { sampleColumn, surfaceHeightAt, regolithDepthAt, WORLDS, PAGE_COLS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));
const runMod = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'run.js')));

const world = WORLDS.TRAINING_GROUNDS;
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

// CONT-BUILD
const terrain = new Regolith(sceneStub);
sceneStub.terrain = terrain;
terrain.buildStrip(world, LEVELS[1].spawn.x);
const seed = world.seed, structures = world.structures;
const cols = terrain.winCols;

// helpers
const f32 = (v) => Math.fround(v);   // window arrays are Float32; strata returns float64
const windowMatchesStrata = (exceptSet = null) => {
    for (let i = 0; i < cols; i++) {
        const x = terrain.winX0 + i;
        if (exceptSet && exceptSet.has(x)) continue;
        const s = sampleColumn(seed, x, structures);
        if (terrain.hcol[i] !== f32(s.h) || terrain.mat[i] !== s.mat) return { ok: false, x };
    }
    return { ok: true };
};
const windowSane = () => {
    let maxStep = 0;
    for (let i = 1; i < cols; i++) {
        if (!Number.isFinite(terrain.hcol[i])) return { ok: false, why: 'NaN/Inf at ' + i };
        maxStep = Math.max(maxStep, Math.abs(terrain.hcol[i] - terrain.hcol[i - 1]));
    }
    // bound note: feature faces are the tail — measured world max over ±30k px
    // is 4.17 px/col (bedrock banks / glass rims on canyon walls; they hold
    // terrain and never slump). Splicing bugs produce steps orders of magnitude
    // larger, so 5.0 is the tripwire. Sand-only CA work is stratatest's job.
    // (Only valid on UNEDITED windows — carve walls are unbounded by design.)
    return { ok: maxStep <= 5.0, why: `max step ${maxStep.toFixed(2)}`, maxStep };
};
// NaN-freedom only: for windows that contain player edits (carve walls are
// unbounded — a 70 px wall against a pad ramp is legitimate digging state)
const windowFinite = () => {
    for (let i = 0; i < cols; i++) if (!Number.isFinite(terrain.hcol[i])) return { ok: false, why: 'NaN/Inf at ' + i };
    return { ok: true };
};

// [1] init integrity
let initOk = true, initBadX = -1;
for (let i = 0; i < cols; i++) {
    const s = sampleColumn(seed, terrain.winX0 + i, structures);
    if (terrain.hcol[i] !== f32(s.h) || terrain.mat[i] !== s.mat) { initOk = false; initBadX = terrain.winX0 + i; break; }
}
check('1  init integrity: fresh window == strata', initOk, initOk ? `cols=${cols} winX0=${terrain.winX0}` : `first mismatch at x=${initBadX}`);

// [2] travel integrity: +20k right, back past origin to -10k, forward to +3k
const hcolRef = terrain.hcol, matRef = terrain.mat;
let travelOk = true, travelWhy = '', slides = 0, slideMs = 0, worstSeam = 0;
const leg = (from, to) => {
    const dir = from < to ? 64 : -64;
    for (let x = from; dir > 0 ? x <= to : x >= to; x += dir) {
        const t0 = process.hrtime.bigint();
        terrain.slideTo(x);
        slideMs += Number(process.hrtime.bigint() - t0) / 1e6;
        slides++;
        if (terrain.hcol !== hcolRef || terrain.mat !== matRef) { travelOk = false; travelWhy = `arrays reallocated at center ${x}`; return; }
        const sane = windowSane();
        if (!sane.ok) { travelOk = false; travelWhy = `center ${x}: ${sane.why}`; return; }
        const m = windowMatchesStrata();
        if (!m.ok) { travelOk = false; travelWhy = `center ${x}: window != strata at x=${m.x}`; return; }
        worstSeam = Math.max(worstSeam, sane.maxStep);
    }
};
leg(714, 20000);
if (travelOk) leg(20000, -10000);
if (travelOk) leg(-10000, 3000);
if (travelOk) leg(3000, 714);
check('2  travel integrity: 30k px scripted travel', travelOk, travelWhy || `${slides} slides, worst seam step ${worstSeam.toFixed(2)}, avg slide ${slides ? (slideMs / slides).toFixed(2) : 0} ms`);

// [3] in-window edits: a crater survives slides that keep it in the window.
// Carve point is open sand well clear of the pads (pad B + ramps end ~1264).
// craterCols = columns the carve ACTUALLY changed (the bowl's rim may sit
// below existing terrain and legitimately leave shallow edges untouched).
const craterCX = 1400, craterCY = terrain.surfaceY(1400) + 10;
const before = new Map();
for (let x = craterCX - 60; x <= craterCX + 60; x++) before.set(x, terrain.hcol[terrain.widx(x)]);
terrain.carve(craterCX, craterCY, 60, true, 1e9);
let craterCols = new Set();
for (const [x, h0] of before) if (terrain.hcol[terrain.widx(x)] !== h0) craterCols.add(x);
let inWindowOk = true;
for (const dx of [-800, 800]) {
    terrain.slideTo(craterCX + dx);
    terrain.slideTo(craterCX);
}
for (const x of craterCols) {
    const i = terrain.widx(x);
    const s = sampleColumn(seed, x, structures);
    if (terrain.hcol[i] === f32(s.h) && terrain.mat[i] === s.mat) { inWindowOk = false; break; }  // crater vanished early
}
// and the columns OUTSIDE the crater still match strata
const m3 = windowMatchesStrata(craterCols);
check('3  in-window edits: crater survives slides while in-window', inWindowOk && m3.ok, m3.ok ? '' : `strata mismatch at x=${m3.x}`);

// [4] eviction FLIPPED (the M1c contract): the crater is journaled at eviction
// and byte-identically RESTORED on return -- pristine regeneration is gone.
// Snapshot the post-carve window state, fully evict, return, compare.
const snapshot = new Map();
for (let i = 0; i < cols; i++) snapshot.set(terrain.winX0 + i, [Math.fround(terrain.hcol[i]), terrain.mat[i]]);
terrain.slideTo(craterCX + 3000);
terrain.slideTo(craterCX);
let restored = true, restoreBadX = -1;
for (const [x, [h, m]] of snapshot) {
    const i = terrain.widx(x);
    if (terrain.hcol[i] !== h || terrain.mat[i] !== m) { restored = false; restoreBadX = x; break; }
}
check('4  eviction truth: edits journaled and byte-identically restored', restored, restored ? 'the M1b pristine contract is superseded' : `restore mismatch at x=${restoreBadX}`);

// [5] dust follows the window, glued to world coords
const dustBefore = terrain.dust.count;
terrain.dust.spawn(600, 900, 60);
const dustSpawned = terrain.dust.count > dustBefore;
let foundAt = false;
for (let x = 598; x <= 602 && !foundAt; x++)
    for (let y = 896; y <= 901; y++) if (terrain.dust.get(x, y)) { foundAt = true; break; }
terrain.slideTo(714 + 64);
let dustTraveled = false;
for (let x = 598; x <= 602 && !dustTraveled; x++)
    for (let y = 896; y <= 901; y++) if (terrain.dust.get(x, y)) { dustTraveled = true; break; }
terrain.slideTo(714 + 3000);
terrain.slideTo(714);
const dustGone = !terrain.dust.get(600, 899);
check('5  dust follows: world-glued across slides, evicted dust gone',
    dustSpawned && foundAt && dustTraveled && dustGone,
    `spawned=${dustSpawned} found=${foundAt} traveled=${dustTraveled} evicted-gone=${dustGone}`);

// [6] plume carving paced across a page boundary: x=1280 is a page seam in
// open sand (pad B + its ramps end ~1264); jet aimed at the surface
terrain.slideTo(1296);
const seamY = terrain.surfaceY(1280);
terrain.setPlume(1280, seamY, 1);
let updMs = 0, frames = 0;
for (let f = 0; f < 120; f++) {
    const t0 = process.hrtime.bigint();
    terrain.update(f * (1000 / 60), 1 / 60);
    updMs += Number(process.hrtime.bigint() - t0) / 1e6;
    frames++;
}
terrain.clearPlume();
const fin6 = windowFinite();
check('6  plume across seams: carve + dust clean, window finite',
    fin6.ok && terrain.dust.count > 0, `dust count ${terrain.dust.count}, ${fin6.why || 'window finite'}`);

// [7] round-trip: a full edit session (explosion crater, glass bore, CA
// settle), far travel evicting every edited page, return -> the entire window
// restores byte-identical from the journals.
terrain.explosion(1400, terrain.surfaceY(1400) + 10, 90);
terrain.carve(1550, terrain.surfaceY(1550) + 10, 45, true, 1e9);
for (let f = 0; f < 180; f++) terrain.update(f * (1000 / 60), 1 / 60);   // let the CA settle
const snap7 = new Map();
for (let i = 0; i < cols; i++) snap7.set(terrain.winX0 + i, [Math.fround(terrain.hcol[i]), terrain.mat[i]]);
let edits7 = 0;
for (const [x, [h, m]] of snap7) {
    const s = sampleColumn(seed, x, structures);
    if (h !== f32(s.h) || m !== s.mat) edits7++;
}
terrain.slideTo(craterCX + 20000);
// [9] honesty at distance: the out-of-window fallback answers from the
// JOURNAL while the edited terrain is 20k px behind the probe. Pick the
// deepest actually-dug column (pad-ramp columns are BEDROCK and correctly
// never journaled; the fallback's float64 pristine read needs f32 compare).
let honestX = null, honestD = 0;
for (const x of craterCols) {
    const d = Math.abs(snap7.get(x)[0] - f32(sampleColumn(seed, x, structures).h));
    if (d > honestD) { honestD = d; honestX = x; }
}
const honest9 = terrain.surfaceY(honestX) === snap7.get(honestX)[0];
const differsFromPristine = terrain.surfaceY(honestX) !== f32(sampleColumn(seed, honestX, structures).h);
terrain.slideTo(craterCX);
let rt = true, rtBadX = -1, rtChecked = 0;
for (const [x, [h, m]] of snap7) {
    const i = terrain.widx(x);
    if (i < 0) continue;                        // outside the returned window
    rtChecked++;
    if (terrain.hcol[i] !== h || terrain.mat[i] !== m) { rt = false; rtBadX = x; break; }
}
const stats1 = terrain.journalStats();
terrain.slideTo(craterCX + 3000);   // more travel: pages re-captured on evict
const stats2 = terrain.journalStats();
terrain.slideTo(craterCX);
check('7  round-trip: full edit session restores byte-identical after 20k px eviction', rt && rtChecked >= 100,
    rt ? `${rtChecked} in-window columns checked (${edits7} edited)` : `mismatch at x=${rtBadX}`);
check('8  journal bounded: state carried == edits, travel-independent',
    stats1.columns === edits7 && stats2.columns === edits7 && stats1.pages === stats2.pages,
    `columns ${stats2.columns}/${edits7} edits, pages ${stats2.pages}, unchanged across extra travel: ${stats1.columns === stats2.columns}`);
check('9  out-of-window honesty: fallback answers from the journal', honest9 && differsFromPristine,
    `column ${honestX} journaled=${honest9}, dug ${honestD.toFixed(1)} px deep`);

// [10-12] small-step travel WITH journals: the regression the playtest found
// (left-travel captured the revealed side and deleted journals one step before
// their reveal — every earlier evict/return crossed >1 window in a teleport,
// which captured correctly; these checks use 64-px steps, never a teleport).
const dig2X = 2400;   // open sand, clear of pad ramps and earlier craters
terrain.slideTo(dig2X);
const dig2Y = terrain.surfaceY(dig2X) + 10;
const before2 = new Map();
for (let x = dig2X - 60; x <= dig2X + 60; x++) before2.set(x, terrain.hcol[terrain.widx(x)]);
terrain.carve(dig2X, dig2Y, 60, true, 1e9);
const crater2 = new Set();
for (const [x, h0] of before2) if (terrain.hcol[terrain.widx(x)] !== h0) crater2.add(x);
const snap2 = new Map();
for (let i = 0; i < cols; i++) snap2.set(terrain.winX0 + i, [Math.fround(terrain.hcol[i]), terrain.mat[i]]);

// [10] right away, left back -- both in 64-px steps
for (let x = dig2X; x <= dig2X + 3200; x += 64) terrain.slideTo(x);
for (let x = dig2X + 3200; x >= dig2X; x -= 64) terrain.slideTo(x);
let ok10 = true, bad10 = -1, checked10 = 0;
for (const [x, [h, m]] of snap2) {
    const i = terrain.widx(x);
    if (i < 0) continue;
    checked10++;
    if (terrain.hcol[i] !== h || terrain.mat[i] !== m) { ok10 = false; bad10 = x; break; }
}
check('10 stepped evict/return: right away, left back, crater restored',
    ok10 && crater2.size > 0 && checked10 >= 100,
    ok10 ? `${checked10} columns, crater ${crater2.size} cols` : `mismatch at x=${bad10}`);

// [11] left away, right back -- the mirrored direction
terrain.slideTo(dig2X + 500);
const dig3X = dig2X + 500, dig3Y = terrain.surfaceY(dig3X) + 10;
const before3 = new Map();
for (let x = dig3X - 50; x <= dig3X + 50; x++) before3.set(x, terrain.hcol[terrain.widx(x)]);
terrain.carve(dig3X, dig3Y, 50, true, 1e9);
const crater3 = new Set();
for (const [x, h0] of before3) if (terrain.hcol[terrain.widx(x)] !== h0) crater3.add(x);
const snap3 = new Map();
for (let i = 0; i < cols; i++) snap3.set(terrain.winX0 + i, [Math.fround(terrain.hcol[i]), terrain.mat[i]]);
for (let x = dig3X; x >= dig3X - 3200; x -= 64) terrain.slideTo(x);
for (let x = dig3X - 3200; x <= dig3X; x += 64) terrain.slideTo(x);
let ok11 = true, bad11 = -1, checked11 = 0;
for (const [x, [h, m]] of snap3) {
    const i = terrain.widx(x);
    if (i < 0) continue;
    checked11++;
    if (terrain.hcol[i] !== h || terrain.mat[i] !== m) { ok11 = false; bad11 = x; break; }
}
check('11 stepped evict/return mirrored: left away, right back, crater restored',
    ok11 && crater3.size > 0 && checked11 >= 100,
    ok11 ? `${checked11} columns, crater ${crater3.size} cols` : `mismatch at x=${bad11}`);

// [12] boundary oscillation: straddle the CRATER PAGE's eviction edge back and
// forth — every cycle journals (evict) then replays (reveal) the edited page —
// then return; crater and journal must both survive intact
const pi2 = Math.floor(dig2X / PAGE_COLS);
const cLow = pi2 * PAGE_COLS + 1120, cHigh = (pi2 + 1) * PAGE_COLS + 1120;
const snap12 = new Map();
for (let i = 0; i < cols; i++) snap12.set(terrain.winX0 + i, [Math.fround(terrain.hcol[i]), terrain.mat[i]]);
for (let k = 0; k < 12; k++) terrain.slideTo(k % 2 ? cLow : cHigh);
terrain.slideTo(dig2X);
let ok12 = true, bad12 = -1, checked12 = 0;
for (const [x, [h, m]] of snap12) {
    const i = terrain.widx(x);
    if (i < 0) continue;
    checked12++;
    if (terrain.hcol[i] !== h || terrain.mat[i] !== m) { ok12 = false; bad12 = x; break; }
}
const st12 = terrain.journalStats();
check('12 boundary oscillation: journal survives repeated evict/reveal cycles',
    ok12 && checked12 >= 100 && st12.columns >= crater2.size,
    ok12 ? `${checked12} columns restored, crater ${crater2.size} cols, journal ${st12.columns} cols/${st12.pages} pages` : `mismatch at x=${bad12}`);

// [13-15] run holder, carried journals, periodic capture (M1d)
// [13] a fresh terrain built from carried run journals restores the edited
// world byte-identically -- the defensive rebuild path (worst case: something
// still rebuilds the terrain; the run's journals make it lossless)
const journalsA = terrain.journals;
const terrainB = new Regolith(sceneStub);
sceneStub.terrain = terrainB;
terrainB.buildStrip(world, 2400, journalsA);
let carryOk = true, carryBad = -1;
for (let i = 0; i < cols; i++) {
    if (terrainB.hcol[i] !== terrain.hcol[i] || terrainB.mat[i] !== terrain.mat[i]) { carryOk = false; carryBad = terrain.winX0 + i; break; }
}
check('13 carried journals: rebuild from run journals restores edits', carryOk, carryOk ? `${cols} columns identical` : `mismatch at x=${carryBad}`);

// [14] periodic capture: edits journal themselves while stationary
const terrainC = new Regolith(sceneStub);
sceneStub.terrain = terrainC;
terrainC.buildStrip(world, 1400, null);
const stats14Before = JSON.stringify(terrainC.journalStats());
terrainC.carve(1400, terrainC.surfaceY(1400) + 10, 50, true, 1e9);
for (let f = 0; f < 200; f++) terrainC.update(f * (1000 / 60), 1 / 60);   // > one capture period (3s), no slides
const stats14After = terrainC.journalStats();
check('14 periodic capture: stationary edits journal themselves', stats14After.columns > 0,
    `before ${stats14Before} -> after ${stats14After.columns} cols / ${stats14After.pages} pages (no slides ran)`);

// [15] run holder: module singleton + reset + world spec. The run's world is
// CONFIG's merged spec (geology + gravPx — the M2 fix): assert the physics
// field is present, not object identity with strata's geology-only world.
const runA = runMod.getRun();
const runB = runMod.getRun();
const runC = runMod.resetRun();
const runD = runMod.getRun();
check('15 run holder: singleton survives calls, reset starts fresh',
    runA === runB && runC !== runA && runD === runC
    && runD.world.gravPx === 10 && Array.isArray(runD.world.structures)
    && runD.sorties === 0 && runD.journals === null,
    `world ${runD.world.name} gravPx ${runD.world.gravPx}, fresh counters`);

// [16] perf guard: slide cost bounded — the dust slide-repaint optimization
// (M1e: shift pixel buffer + one native blit) must not regress; a slow slide
// hitches the frame cadence during fast travel.
const avgSlide = slides ? slideMs / slides : 99;
check('16 perf guard: slide cost bounded', avgSlide <= 5, `avg slide ${avgSlide.toFixed(2)} ms over ${slides} slides`);

// [17-19] volatile band reactions (M3a): exposure, ablation, plume rules.
// The window slides to each composition so every rule is testable wherever
// the seed put its bands.
const { bandAtX, isVolatile, MAT: MATS, VOLATILE_PROPS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'strata.js')));

// find the nearest band of each material to the origin (scan +-20k px),
// skipping bands that sit under a pad span or its ramps -- pads are BEDROCK
// landmarks (carve-proof), so those pockets are unreachable by design (M3b's
// deposit generation applies the same filter).
const nearestBand = (mat) => {
    const underPad = (b) => world.structures.some(
        (st) => b.x1 >= st.x0 - 170 && b.x0 <= st.x1 + 170);
    for (let d = 0; d <= 20000; d += 24) {
        for (const s of [d, -d]) {
            const b = bandAtX(seed, s);
            if (b && b.material === mat && !underPad(b)) return b;
        }
    }
    return null;
};
const volBands = [MATS.CO2, MATS.CLATHRATE, MATS.ICE].map((m) => ({ mat: m, band: nearestBand(m) }));
if (volBands.some((v) => !v.band)) {
    check('17-19 volatile bands located', false, 'a composition is missing from +-20k px');
} else {
    // [17] dig into each band -> the surface material is DERIVED from the
    // depth: carved columns read the volatile, and the journal replays it.
    // The band's absolute top follows the dunes per-column -- targets are
    // computed per-column (top at the dig x), never from the scan column.
    const regolithAt = (x) => regolithDepthAt(seed, x);
    const colTop = (x, b) => surfaceHeightAt(seed, x) + regolithAt(x) + b.depth;
    let expOk = true, expNote = '';
    for (const { mat, band } of volBands) {
        terrain.slideTo(band.cx);
        const digX = Math.round(band.cx);
        const surf = terrain.surfaceYAt(digX);
        const target = colTop(digX, band) + 8;          // 8px into the band
        terrain.carve(digX, target - 6, 6, false);      // bowl bottom == target
        const wi = digX - terrain.winX0;
        if (terrain.mat[wi] !== mat) { expOk = false; expNote = `x=${digX}: mat ${terrain.mat[wi]} != ${mat}`; }
    }
    // journal round-trip: teleport away (captures) and back (replays)
    for (const { band } of volBands) {
        terrain.slideTo(band.cx + 2600);
        terrain.slideTo(band.cx);
        const wi = Math.round(band.cx) - terrain.winX0;
        if (!isVolatile(terrain.mat[wi])) { expOk = false; expNote = `replay lost the volatile at x=${band.cx}`; }
    }
    check('17 exposure: digging into a band surfaces the volatile, replay keeps it',
        expOk, expNote || `3 compositions exposed + replayed`);

    // [18] ablation: exposed volatile columns sink at their rate; the mat
    // re-derives as the surface moves through (and out of) the band
    let ablOk = true, ablNote = '';
    for (const { mat, band } of volBands) {
        terrain.slideTo(band.cx);
        const wi = Math.round(band.cx) - terrain.winX0;
        if (!isVolatile(terrain.mat[wi])) continue;   // already ablated past in [17]
        const h0 = terrain.hcol[wi];
        const rate = VOLATILE_PROPS[mat].ablate;
        for (let t = 0; t < 6; t++) terrain.update(1000 * t, 1.05);   // 6 ablation ticks
        const advanced = terrain.hcol[wi] - h0;
        if (Math.abs(advanced - rate * 6) > 1.5) { ablOk = false; ablNote = `mat ${mat}: advanced ${advanced.toFixed(2)}, expected ~${(rate * 6).toFixed(2)}`; }
        const colBottom = colTop(band.cx, band) + band.thick;
        if (terrain.hcol[wi] < colBottom && terrain.mat[wi] !== mat) { ablOk = false; ablNote = `mat ${mat}: surface left the band early`; }
    }
    check('18 ablation: exposed volatiles sink at their rate, mat re-derives', ablOk, ablNote || '3 compositions advanced at rate over 6 ticks');

    // [19] plume rules: CO2 sublimates (extra carve), clathrate ignites
    // (scene hook + blast), ice ignores the exhaust
    let igniteCount = 0;
    sceneStub.onVolatileIgnite = () => { igniteCount++; };
    const plumeAt = async (mat) => {
        const { band } = volBands.find((v) => v.mat === mat);
        terrain.slideTo(band.cx);
        // re-expose the band (previous tests ablated it): carve to mid-band
        const surf = terrain.surfaceYAt(band.cx);
        const mid = Math.min(colTop(band.cx, band) + 10, colTop(band.cx, band) + band.thick - 2);
        terrain.carve(band.cx, mid - 8, 8, false);
        const wi = Math.round(band.cx) - terrain.winX0;
        const h0 = terrain.hcol[wi];
        terrain.setPlume(band.cx, terrain.hcol[wi] + 2, 1.0);
        terrain.applyPlumeCarve();
        terrain.applyPlumeCarve();
        return { h0, h1: terrain.hcol[wi], m: terrain.mat[wi], wi };
    };
    const co2 = await plumeAt(MATS.CO2);
    const cl = await plumeAt(MATS.CLATHRATE);
    const ice = await plumeAt(MATS.ICE);
    const sublimateOk = (co2.h1 - co2.h0) >= 8;
    const igniteOk = igniteCount >= 1 && (cl.h1 - cl.h0) >= 15;
    const iceOk = (ice.h1 - ice.h0) < 8 && igniteCount === 1;   // ice plume must NOT ignite
    check('19 plume rules: CO2 sublimates, clathrate ignites, ice ignores',
        sublimateOk && igniteOk && iceOk,
        `CO2 +${(co2.h1 - co2.h0).toFixed(1)}px, clathrate +${(cl.h1 - cl.h0).toFixed(1)}px, ice +${(ice.h1 - ice.h0).toFixed(1)}px, ignitions ${igniteCount}`);
    delete sceneStub.onVolatileIgnite;
}

// perf summary
console.log(`\nperf: slide avg ${slides ? (slideMs / slides).toFixed(2) : '-'} ms (${slides} slides) | update avg ${(updMs / frames).toFixed(2)} ms/frame over ${frames} frames (${cols} cols)`);

console.log(`\n${failed === 0 ? 'RESULT: PASS (seamtest green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed === 0 ? 0 : 1);



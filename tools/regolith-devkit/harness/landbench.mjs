/**
 * landbench — the landing-reliability benchmark (M3h-1).
 * Produces: crash/slide/tip rates over 100 scripted descents onto the real strip, per class × mass.
 * Consumes: the real regolith lander and terrain modules, headless.
 */
// landbench — the landing-reliability benchmark (M3h-1).
// 100 scripted descents onto the REAL strip (open-sand sites across +-10k px,
// analytic slope faces 10/20/25 deg) at three mass loads, two approach
// profiles (soft drop, sliding drop). Measures, per landing:
//   settle time   first contact -> rested (|vy|<1 held 0.5 s)
//   hops          onGround toggles inside the settle window
//   outcome       clean / tip / crash / sink / unsettled / jittery
//   rest jitter   max |vy| and y-oscillation amplitude over 5 s at rest
// Acceptance bar (M3h): >=95% clean settle < 2 s on slopes <= 25 deg, zero
// sink-throughs, anchored jitter = 0. This run records the BEFORE numbers.
//
//   node tools/regolith-devkit/harness/landbench.mjs
// Exit 0 always (a benchmark records, it does not gate).

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileSync } from 'node:fs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

globalThis.Phaser = { Textures: { FilterMode: { NEAREST: 0 } } };
let _s = 0x51ea0007;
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

const { Regolith, LEVELS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'terrain.js')));
const { WORLDS, SHIPS } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));
const { Lander } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'lander.js')));

const world = WORLDS.TRAINING_GROUNDS;
const sceneStub = {
    level: 1, terrain: null, add: anyStub,
    textures: { exists: () => false, remove() {}, createCanvas: () => tex },
    onLegYield() {}, hullImpact() { bench.crashes++; },
};
const bench = { crashes: 0 };

const terrain = new Regolith(sceneStub);
sceneStub.terrain = terrain;
terrain.buildStrip(world, LEVELS[1].spawn.x);

// ---------------- terrain classes ----------------
// analytic faces (controllable slope) + real-strata open sand
/** A ramp terrain at tan(theta) rising from the strip's far end. */
function rampTerrain(tanTheta) {
    const h = (x) => 1080 + tanTheta * (x - 714);
    return {
        surfaceYAt: (x) => h(x), surfaceY: (x) => h(x),
        solidAt: (x, y) => y >= h(x),
        slopeAt: (x, span) => tanTheta * 2 * span,
        setPlume() {}, clearPlume() {}, jetOriginY: null,
    };
}
// 25 real-sand sites, clear of the pads (pad A/B + 170 ramps end ~1264)
const sandSites = [];
for (let x = 1400; x <= 19000 && sandSites.length < 25; x += 40) {
    const st = world.structures || [];
    if (!st.some((s) => x >= s.x0 - 170 && x <= s.x1 + 170)) sandSites.push(x);
}

// ---------------- landing run ----------------
/** Lands one descent: runs the real lander and returns the outcome record. */
function landing({ terrain: T, x, vy0 = 0, vx0 = 0, massKg }) {
    const crashCount = bench.crashes;
    const scene = {
        level: 1, terrain: T, lander: null, add: anyStub,
        textures: { exists: () => false, remove() {}, createCanvas: () => tex },
        ship: SHIPS.RL1, world: { gravPx: 10 },
        controls: { stab: true, sample: () => ({ rot: 0, thrust: 0, rcsX: 0, rcsY: 0, jet: false }) },
        onLegYield() {}, hullImpact() { bench.crashes++; },
    };
    const L = new Lander(scene, x, T.surfaceYAt(x) - 60, vx0, vy0);
    scene.lander = L;
    L.massKg = massKg;
    let t = 0, firstContact = -1, hops = 0, prevGround = false, settledAt = -1, calm = 0;
    let crash = false, tip = false, sink = false;
    let restVyMax = 0, restYMin = 1e9, restYMax = -1e9, restFrames = 0;
    for (; t < 10; t += DT) {
        L.update(t, DT, 10);
        if (bench.crashes > crashCount) { crash = true; break; }
        if (L.onGround && firstContact < 0) firstContact = t;
        if (firstContact >= 0) {
            if (prevGround && !L.onGround && !L.anchored) hops++;
            prevGround = L.onGround || L.anchored;
            if (!L.anchored && Math.abs(L.angle) > 30 * DEG) tip = true;
            if (!L.anchored && L.y > T.surfaceYAt(L.x | 0) - 12) sink = true;
            if (L.anchored || (L.onGround && Math.abs(L.vy) < 1)) {
                calm += DT;
                if (calm >= 0.5 && settledAt < 0) settledAt = t - calm + DT;
            } else calm = 0;
            if (settledAt >= 0) {
                restFrames++;
                restVyMax = Math.max(restVyMax, Math.abs(L.vy));
                restYMin = Math.min(restYMin, L.y); restYMax = Math.max(restYMax, L.y);
                if (restFrames >= 5 / DT) break;
            }
        }
    }
    const settled = settledAt >= 0 && !crash && !tip && !sink;
    const outcome = crash ? 'crash' : tip ? 'tip' : sink ? 'sink'
        : settledAt < 0 ? 'unsettled'
        : (restVyMax > 2 || (restYMax - restYMin) > 2) ? 'jittery' : 'clean';
    return {
        outcome, settled,
        settleTime: settledAt >= 0 ? +(settledAt - firstContact).toFixed(2) : null,
        hops, restVyMax: +restVyMax.toFixed(2), restAmp: +(restYMax - restYMin).toFixed(2),
        drift: +Math.abs(L.x - x).toFixed(1), crash, tip, sink,
    };
}
const DT = 1 / 60;
const DEG = Math.PI / 180;

// ---------------- the 100 ----------------
const runs = [];
const masses = [SHIPS.RL1.dryMassKg, SHIPS.RL1.dryMassKg + SHIPS.RL1.fuelCapacityKg,
    SHIPS.RL1.dryMassKg + SHIPS.RL1.fuelCapacityKg + SHIPS.RL1.holdCapacityKg];
const massName = ['600', '1200', '1550'];
/** Runs one class × profile × mass combination and tags the outcome record. */
function runOne(cls, T, x, profile, mi) {
    const r = landing({ terrain: T, x, vx0: profile === 'slide' ? 25 : 0, massKg: masses[mi] });
    r.cls = cls; r.profile = profile; r.mass = massName[mi]; r.x = Math.round(x);
    runs.push(r);
}
// 25 real-sand sites x {soft, slide} x {1200, 1550} = 100
for (const x of sandSites) {
    for (const profile of ['soft', 'slide']) {
        for (const mi of [1, 2]) runOne('sand', terrain, x, profile, mi);
    }
}
// analytic slopes: 10/20/25 deg, both aspects x {soft, slide} x ref mass = 30
for (const deg of [10, 20, 25]) {
    for (const sgn of [1, -1]) {
        for (const profile of ['soft', 'slide']) {
            runOne(`slope${deg * sgn}`, rampTerrain(Math.tan(deg * DEG) * sgn), 714, profile, 1);
        }
    }
}

// ---------------- aggregate ----------------
const agg = {};
for (const r of runs) {
    (agg[r.cls] = agg[r.cls] || { n: 0, clean: 0, settleSum: 0, settleN: 0, hopsMax: 0,
        tip: 0, crash: 0, sink: 0, unsettled: 0, jittery: 0, restVyP: [], ampP: [] });
    const a = agg[r.cls];
    a.n++;
    if (r.outcome === 'clean') a.clean++;
    if (r.settleTime != null) { a.settleSum += r.settleTime; a.settleN++; }
    a.hopsMax = Math.max(a.hopsMax, r.hops);
    if (r.tip) a.tip++; if (r.crash) a.crash++; if (r.sink) a.sink++;
    if (r.outcome === 'unsettled') a.unsettled++;
    if (r.outcome === 'jittery') a.jittery++;
    a.restVyP.push(r.restVyMax); a.ampP.push(r.restAmp);
}
const p95 = (arr) => arr.slice().sort((x, y) => x - y)[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))] || 0;
console.log('class          n   clean  meanSettle  hopsMax  tip crash sink unset jittery restVy p95amp');
for (const [cls, a] of Object.entries(agg)) {
    console.log(`${cls.padEnd(12)} ${String(a.n).padStart(3)}  ${String(a.clean).padStart(5)}   ${(a.settleSum / Math.max(1, a.settleN)).toFixed(2).padStart(5)}s    ${String(a.hopsMax).padStart(4)}  ${String(a.tip).padStart(3)} ${String(a.crash).padStart(4)} ${String(a.sink).padStart(3)}    ${String(a.unsettled).padStart(3)}     ${String(a.jittery).padStart(3)}   ${p95(a.restVyP).toFixed(2).padStart(4)}  ${p95(a.ampP).toFixed(2).padStart(5)}`);
}
// per-profile split: which approaches actually fail?
const byProfile = {};
for (const r of runs) {
    const k = r.cls.split(/[0-9-]+/)[0] + '/' + r.profile;
    (byProfile[k] = byProfile[k] || { n: 0, clean: 0, tip: 0, unsettled: 0 });
    byProfile[k].n++;
    if (r.outcome === 'clean') byProfile[k].clean++;
    if (r.outcome === 'tip') byProfile[k].tip++;
    if (r.outcome === 'unsettled') byProfile[k].unsettled++;
}
console.log('by profile:');
for (const [k, a] of Object.entries(byProfile))
    console.log(`  ${k.padEnd(14)} n=${String(a.n).padStart(3)} clean=${String(a.clean).padStart(3)} tip=${String(a.tip).padStart(3)} unsettled=${String(a.unsettled).padStart(3)}`);

const totalClean = runs.filter((r) => r.outcome === 'clean').length;
console.log(`\nTOTAL: ${totalClean}/${runs.length} clean (${(100 * totalClean / runs.length).toFixed(0)}%)`);

const out = join(TOOLDIR, '..', 'results', 'landbench.json');
writeFileSync(out, JSON.stringify({ phase: 'before', totalClean, agg, runs }, null, 1));
console.log(`written: ${out}`);


// Regolith - Deposits (M3b): claims as world objects over the 3a band lattice.
// GENERATION IS PURE: depositAtCell(seed, ci) wraps the strata volatile band
// of that cell into a claim (type, span, Table-4 mass) -- band and deposit are
// two views of one cell, so they can never disagree. STATE LIVES IN THE RUN:
// run.depositState (Map by cell id) holds only touched claims -- discovered,
// drained -- the same bounded-memory pattern as the terrain journals, and the
// same entity-clock invariant: deposits tick whether or not their page is in
// the window. Unrevealed deposits are invisible and silent (§6.3): on THE
// STRIP the radar (M3c) is the only sense; on TRAINING_GROUNDS the tutorial
// claims render as beacons so the teaching world can be learned by eye.
// No Phaser here except the thin DepositLayer view at the bottom.
import { volatileAtCell, MAT, h32 } from './strata.js';
import { DEPOSITS } from './config.js';

const u01 = (h) => (h >>> 0) / 4294967296;

// strata MAT id -> DEPOSITS.TYPES key
const TYPE_BY_MAT = { [MAT.ICE]: 'ICE', [MAT.CO2]: 'CO2', [MAT.CLATHRATE]: 'CLATHRATE' };

// pockets under a pad span or its ramps are unreachable by design: pads are
// BEDROCK landmarks (the M3a seamtest found this the hard way) -- generate no
// claim there.
const underPad = (x0, x1, structures) =>
    structures ? structures.some((st) => x1 >= st.x0 - 170 && x0 <= st.x1 + 170) : false;

// one deposit per cell max: the band's claim, or (on bandless cells) the
// geode wildcard. `structures` filters unreachable pockets.
export function depositAtCell(seed, ci, structures = null) {
    const band = volatileAtCell(seed, ci);
    if (band) {
        const x0 = band.cx - band.halfW, x1 = band.cx + band.halfW;
        if (underPad(x0, x1, structures)) return null;
        const type = TYPE_BY_MAT[band.material];
        const spec = DEPOSITS.TYPES[type];
        const massKg = Math.round(spec.massKg[0]
            + u01(h32(seed, ci, 411)) * (spec.massKg[1] - spec.massKg[0]));
        return {
            id: 'c' + ci, ci, type, mat: band.material,
            cx: band.cx, x0, x1, radius: band.halfW,
            depth: band.depth, thick: band.thick,
            massKg, valueCr: spec.valueCr, halfLifeS: spec.halfLifeS,
            erupts: false,
            // claim lifecycle (mutated only via run.depositState)
            discovered: false,
        };
    }
    // geode wildcard: a bandless cell, hashed span, zero ore, drill puncture
    // erupts it (M3e). Hazard, or a free launch if ridden.
    if (u01(h32(seed, ci, 412)) < DEPOSITS.GEODE_CHANCE) {
        const cx = ci * 384 + 20 + u01(h32(seed, ci, 413)) * (384 - 40);
        const x0 = cx - 20, x1 = cx + 20;
        if (underPad(x0, x1, structures)) return null;
        return {
            id: 'c' + ci, ci, type: 'GEODE', mat: null,
            cx, x0, x1, radius: 20,
            depth: 0, thick: 0,
            massKg: 0, valueCr: 0, halfLifeS: null, erupts: true,
            discovered: false,
        };
    }
    return null;
}

// every deposit whose cell touches [x0, x1] (±1 cell margin, the house
// query discipline), sorted by centre
export function depositsInRange(seed, x0, x1, structures = null) {
    const ci0 = Math.floor(x0 / 384) - 1, ci1 = Math.floor(x1 / 384) + 1;
    const out = [];
    for (let ci = ci0; ci <= ci1; ci++) {
        const d = depositAtCell(seed, ci, structures);
        if (d) out.push(d);
    }
    return out.sort((a, b) => a.cx - b.cx);
}
// tutorial overrides from the world spec: replace/insert claims at the named
// positions (id keyed by override index so they are stable), dropping any
// generated claim in the overridden cell
function applyOverrides(list, world) {
    const ovs = world.depositOverrides || [];
    if (!ovs.length) return list;
    const out = list.filter((d) => !ovs.some((o) => 'c' + Math.floor(o.x / 384) === d.id));
    ovs.forEach((o, i) => {
        const spec = DEPOSITS.TYPES[o.type];
        out.push({
            id: 'ov' + i, ci: Math.floor(o.x / 384), type: o.type, mat: null,
            cx: o.x, x0: o.x - 60, x1: o.x + 60, radius: 60,
            depth: 0, thick: 0,
            massKg: o.massKg != null ? o.massKg
                : Math.round(spec.massKg[0] + (spec.massKg[1] - spec.massKg[0]) / 2),
            valueCr: spec.valueCr, halfLifeS: spec.halfLifeS, erupts: spec.erupts,
            discovered: false,
        });
    });
    return out.sort((a, b) => a.cx - b.cx);
}

// the resolved view for a span: generation + overrides, overlaid with the
// run's touched-claim state
export function resolveDeposits(run, seed, x0, x1, world) {
    const structures = world.structures || null;
    const list = applyOverrides(depositsInRange(seed, x0, x1, structures), world);
    return list.map((d) => {
        const st = run.depositState && run.depositState.get(d.id);
        return st ? { ...d, ...st } : d;
    });
}

// materialize a claim into the run: the returned object is THE stored one --
// mutate it in place (drill drain, discovery) and the run remembers
export function getDeposit(run, seed, id, world, x0, x1) {
    if (!run.depositState.has(id)) {
        const found = resolveDeposits(run, seed, x0, x1, world).find((d) => d.id === id);
        if (!found) return null;
        run.depositState.set(id, found);
    }
    return run.depositState.get(id);
}

// ---------------------------------------------------------------- the view --
// Thin scene layer: keeps the visible claim markers in sync with the window.
// Beacons render ONLY where the world shows them (the teaching world); on
// THE STRIP nothing renders until the radar (M3c) discovers the claim.
export class DepositLayer {
    constructor(scene, run) {
        this.scene = scene;
        this.run = run;
        this.gfx = scene.add.graphics().setDepth(8);
        this.labels = new Map();   // id -> text object
    }

    update(time) {
        const scene = this.scene;
        const g = this.gfx;
        g.clear();
        for (const [, t] of this.labels) t.setVisible(false);
        if (!scene.world.showDepositBeacons) return;
        const x0 = scene.terrain.winX0, x1 = x0 + scene.terrain.winCols;
        const deposits = resolveDeposits(this.run, scene.world.seed, x0, x1, scene.world);
        for (const d of deposits) {
            if (d.erupts) continue;   // geodes are silent hazards
            // two visibility rules: beacons where the world shows them (the
            // teaching world), discovered claims everywhere (the radar's work,
            // M3c). Undiscovered claims on THE STRIP render nothing (§6.3).
            if (!d.discovered && !scene.world.showDepositBeacons) continue;
            const sy = scene.terrain.surfaceYAt(Math.round(d.cx));
            const y = sy - 34 - 6 * Math.sin(time / 300 + d.cx);
            const col = [0xffffff, 0x9fdcff, 0x2faab8, 0x9a9a9a, 0xd8d0ff, 0xaaffee, 0x9fc8ff][d.mat] || 0x9fc8ff;
            g.lineStyle(2, col, 0.9);
            g.strokeCircle(d.cx, y, 9);
            g.lineBetween(d.cx, y + 9, d.cx, sy - 8);
            let t = this.labels.get(d.id);
            const text = DEPOSITS.TYPES[d.type].label + ' ' + Math.round(d.massKg) + 'kg';
            if (t) { t.setPosition(d.cx + 14, y - 7).setVisible(true); }
            else {
                t = scene.add.text(d.cx + 14, y - 7, text, { fontFamily: 'Courier New', fontSize: '10px', color: '#9fe8ff' }).setOrigin(0).setDepth(9);
                this.labels.set(d.id, t);
            }
        }
    }
}

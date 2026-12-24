/**
 * deposits — the claims as world objects over the strata band lattice (M3b).
 * Produces: pure generation (depositAtCell/depositsInRange), the run-state overlay (resolveDeposits/getDeposit), the boil-off clock (liveMassKg/claimDead/drainMass/tickExposure) and the DepositLayer view.
 * Consumes: strata's volatile bands, config's DEPOSITS table, the run's touched-claim state, the terrain's surface material.
 */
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
import { volatileAtCell, MAT, h32, surfaceHeightAt } from './strata.js';
import { DEPOSITS } from './config.js';
import type { Structure } from './strata.js';
import type { DepositType, WorldSpec } from './config.js';
import type { RunState } from './run.js';
import type { RegolithScene } from './regolith.js';

/**
 * A claim as generated (depositAtCell, or a tutorial override): untouched by
 * the run. The lifecycle fields are mutated only through run.depositState.
 */
export interface Deposit {
    id: string;
    ci: number;
    type: DepositType;
    /** Strata material id of the wrapped band; null for bandless claims (geodes, overrides). */
    mat: number | null;
    cx: number;
    x0: number;
    x1: number;
    radius: number;
    depth: number;
    thick: number;
    massKg: number;
    valueCr: number;
    halfLifeS: number | null;
    erupts: boolean;
    discovered: boolean;
    /** Run clock (s) when the seal broke; stamped once, never cleared (sticky). */
    exposedAtS?: number;
    /** Run clock (s) at geode puncture (scene.punctureGeode). */
    puncturedAt?: number;
}

/** A claim overlaid with the run's touched-claim state (resolveDeposits / getDeposit). */
export interface ResolvedDeposit extends Deposit {
    /** The PRISTINE generated mass (resolveDeposits); records stored by other paths may lack it. */
    baseKg?: number;
}

/** What tickExposure asks of the terrain: the surface material at a world column. */
interface ExposureTerrain {
    surfaceMatAt(x: number): number;
}

const u01 = (h: number): number => (h >>> 0) / 4294967296;

// strata MAT id -> DEPOSITS.TYPES key
const TYPE_BY_MAT: Record<number, DepositType> = { [MAT.ICE]: 'ICE', [MAT.CO2]: 'CO2', [MAT.CLATHRATE]: 'CLATHRATE' };

// pockets under a pad span or its ramps are unreachable by design: pads are
// BEDROCK landmarks (the M3a seamtest found this the hard way) -- generate no
// claim there.
const underPad = (x0: number, x1: number, structures: Structure[] | null): boolean =>
    structures ? structures.some((st) => x1 >= st.x0 - 170 && x0 <= st.x1 + 170) : false;

// one deposit per cell max: the band's claim, or (on bandless cells) the
// geode wildcard. `structures` filters unreachable pockets. Claims must be
// LANDABLE (M3h): a span whose relief exceeds 10 px is a steep face the
// anchored probe correctly refuses to settle on -- generate no claim there
// (the same contract the tutorial overrides' flattest-site logic applies).
const spanRelief = (seed: number, x0: number, x1: number): number =>
    Math.abs(surfaceHeightAt(seed, x1) - surfaceHeightAt(seed, x0));
const LANDABLE_RELIEF = 10;

/** The claim of one lattice cell: the band's claim, or (bandless) the geode wildcard; pad-unreachable or unlandable cells generate nothing. */
export function depositAtCell(seed: number, ci: number, structures: Structure[] | null = null): Deposit | null {
    const band = volatileAtCell(seed, ci);
    if (band) {
        const x0 = band.cx - band.halfW, x1 = band.cx + band.halfW;
        if (underPad(x0, x1, structures)) return null;
        if (spanRelief(seed, x0, x1) > LANDABLE_RELIEF) return null;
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
    // erupts it (M3e). Hazard, or a free launch if ridden. Landable too.
    if (u01(h32(seed, ci, 412)) < DEPOSITS.GEODE_CHANCE) {
        const cx = ci * 384 + 20 + u01(h32(seed, ci, 413)) * (384 - 40);
        const x0 = cx - 20, x1 = cx + 20;
        if (underPad(x0, x1, structures)) return null;
        if (spanRelief(seed, x0, x1) > LANDABLE_RELIEF) return null;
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
/** Every deposit whose cell touches [x0, x1] (±1 cell margin), sorted by centre. */
export function depositsInRange(seed: number, x0: number, x1: number, structures: Structure[] | null = null): Deposit[] {
    const ci0 = Math.floor(x0 / 384) - 1, ci1 = Math.floor(x1 / 384) + 1;
    const out: Deposit[] = [];
    for (let ci = ci0; ci <= ci1; ci++) {
        const d = depositAtCell(seed, ci, structures);
        if (d) out.push(d);
    }
    return out.sort((a, b) => a.cx - b.cx);
}
// tutorial overrides from the world spec: replace/insert claims at the named
// positions (id keyed by override index so they are stable), dropping any
// generated claim in the overridden cell. Overrides RESPECT THE SPAN (M3d
// bugfix): a far query must not list -- or let a radar front cross -- beacons
// that live outside it.
/** Splices the world spec's tutorial overrides into a span query (span-respecting, stable ids). */
function applyOverrides(list: Deposit[], world: WorldSpec, x0: number, x1: number): Deposit[] {
    const ovs = (world.depositOverrides || []).filter((o) => o.x >= x0 && o.x <= x1);
    if (!ovs.length) return list;
    const out = list.filter((d) => !ovs.some((o) => 'c' + Math.floor(o.x / 384) === d.id));
    ovs.forEach((o, i): void => {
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
/** The resolved view for a span: generation + overrides, overlaid with the run's touched-claim state. */
export function resolveDeposits(run: RunState, seed: number, x0: number, x1: number, world: WorldSpec): ResolvedDeposit[] {
    const structures = world.structures || null;
    const list = applyOverrides(depositsInRange(seed, x0, x1, structures), world, x0, x1);
    return list.map((d): ResolvedDeposit => {
        const st = run.depositState && run.depositState.get(d.id);
        // baseKg = the PRISTINE generated mass, carried through the merge:
        // touched claims drain d.massKg (via drainMass), and the boil ring /
        // HUD fractions measure against what was there, not what is left
        return st ? { ...d, ...st, baseKg: d.massKg } : { ...d, baseKg: d.massKg };
    });
}

// materialize a claim into the run: the returned object is THE stored one --
// mutate it in place (drill drain, discovery) and the run remembers
/** Materializes a claim into the run: the returned object is THE stored one — mutate it in place and the run remembers. */
export function getDeposit(run: RunState, seed: number, id: string, world: WorldSpec, x0: number, x1: number): ResolvedDeposit | null {
    if (!run.depositState.has(id)) {
        const found = resolveDeposits(run, seed, x0, x1, world).find((d) => d.id === id);
        if (!found) return null;
        run.depositState.set(id, found);
    }
    // non-null: the has() guard above, or the set() inside it, proves the key exists
    return run.depositState.get(id)!;
}

// ------------------------------------------------------ the boil-off clock --
// Materials are TOTALLY INERT while buried: the regolith blanket is a perfect
// insulator (user ruling 3d). The ping reveals, nothing more -- the clock
// starts when the seal breaks, the first moment a span column's SURFACE
// material is the volatile (dug, drilled, or ablated open), and then mass
// drains at Table 4's half-life. Mass is a CLOSED FORM of (exposedAtS, now):
// a pure read with no accumulator, so off-window claims drain identically
// whether watched or not, reissue keeps them, and there is nothing to drift.
// Sticky: a cracked pocket stays vented even if sand slumps back over it.
/** The boil-off clock: a closed form of (exposedAtS, now) — inert while buried, draining at the half-life once the seal breaks. */
export function liveMassKg(d: Deposit, nowS: number): number {
    if (d.erupts || d.halfLifeS == null) return d.massKg;   // geodes: no clock
    if (d.exposedAtS == null) return d.massKg;              // inert until uncovered
    const dt = Math.max(0, nowS - d.exposedAtS);
    const m = d.massKg * Math.pow(0.5, dt / d.halfLifeS);
    return m > 0 ? m : 0;
}

// derived, never stored: below the husk floor a claim reads EMPTY
/** Derived, never stored: below the husk floor a claim reads EMPTY. */
export function claimDead(d: Deposit, nowS: number): boolean {
    return !d.erupts && liveMassKg(d, nowS) < DEPOSITS.HUSK_KG;
}

// the extraction seam (3e's drill drains through this): re-baseline the
// stored mass at `now` (freezing accrued boil), apply the delta, restart the
// clock -- the closed form stays exact at every read.
/** The extraction seam (the drill drains through this): re-baseline at now, apply the delta, restart the clock. */
export function drainMass(d: Deposit, nowS: number, kg: number): number {
    const live = liveMassKg(d, nowS);
    if (d.exposedAtS != null) d.exposedAtS = nowS;
    d.massKg = Math.max(0, live - kg);
    return d.massKg;
}

// per-frame exposure stamping -- the ONLY decay work in the loop. For touched,
// discovered, not-yet-vented claims, ask the terrain whether any span column
// now shows the volatile as its surface material (terrain.surfaceMatAt reads
// the window in-range and the journal/pure path at any distance). Throttled
// to 2 Hz; `run.elapsedS` is advanced by the scene every frame.
/** Per-frame exposure stamping (2 Hz) — the ONLY decay work in the loop. */
export function tickExposure(run: RunState, terrain: ExposureTerrain, _seed: number, _world: WorldSpec, dt: number): void {
    if (!run.depositState || run.depositState.size === 0) return;
    run.exposeT = (run.exposeT || 0) + dt;
    if (run.exposeT < 0.5) return;
    run.exposeT = 0;
    const now = run.elapsedS;
    for (const [, d] of run.depositState) {
        if (d.erupts || !d.discovered || d.exposedAtS != null) continue;
        let exposed = false;
        for (let k = 0; k < 5 && !exposed; k++) {
            const x = Math.round(d.x0 + ((d.x1 - d.x0) * k) / 4);
            if (terrain.surfaceMatAt(x) === d.mat) exposed = true;
        }
        if (exposed) d.exposedAtS = now;
    }
}

// ---------------------------------------------------------------- the view --
// Thin scene layer: keeps the visible claim markers in sync with the window.
// Beacons render ONLY where the world shows them (the teaching world); on
// THE STRIP nothing renders until the radar (M3c) discovers the claim.
/** The thin view: keeps the visible claim markers in sync with the window (beacons only where the world shows them). */
export class DepositLayer {
    declare scene: RegolithScene;
    declare run: RunState;
    declare gfx: Phaser.GameObjects.Graphics;
    declare labels: Map<string, Phaser.GameObjects.Text>;

    constructor(scene: RegolithScene, run: RunState) {
        this.scene = scene;
        this.run = run;
        this.gfx = scene.add.graphics().setDepth(8);
        this.labels = new Map();   // id -> text object
    }

    /** Redraws the in-window claim markers and labels. */
    update(_time: number): void {
        const scene = this.scene;
        const g = this.gfx;
        g.clear();
        for (const [, t] of this.labels) t.setVisible(false);
        const x0 = scene.terrain.winX0, x1 = x0 + scene.terrain.winCols;
        const now = this.run.elapsedS;
        const deposits = resolveDeposits(this.run, scene.world.seed, x0, x1, scene.world);
        for (const d of deposits) {
            if (d.erupts) continue;   // geodes are silent hazards
            // disclosure (M3g): outlines where the radar has revealed them;
            // the teaching world pre-reveals its tutorial claims. THE STRIP
            // stays radar-only (§6.3).
            if (!d.discovered && !scene.world.preRevealDeposits) continue;
            const live = liveMassKg(d, now);
            const dead = claimDead(d, now);
            // THE OUTLINE (M3g, replaces the floating markers): the pocket's
            // actual buried geometry drawn into the ground -- top follows the
            // dunes at the band's burial depth, bottom at band thickness, so
            // the player reads size AND depth straight off the sand. Bandless
            // tutorial claims draw a nominal shallow pocket.
            const base = d.baseKg != null ? d.baseKg : d.massKg;
            // mat is null on bandless claims: null indexes nothing (undefined),
            // which the `|| 0x9fc8ff` fallback turns into the tutorial tint
            const col = dead ? 0x5a5a5a
                // as number: mat is number | null (bandless claims); arr[null] reads undefined, so the fallback applies
                : [0xffffff, 0x9fdcff, 0x2faab8, 0x9a9a9a, 0xd8d0ff, 0xaaffee, 0x9fc8ff][d.mat as number] || 0x9fc8ff;
            const x0c = Math.max(x0, Math.round(d.x0)), x1c = Math.min(x1, Math.round(d.x1));
            if (x1c > x0c) {
                const step = 8;
                const top = [], bot = [];
                for (let x = x0c; x <= x1c; x += step) {
                    const ty = scene.terrain.surfaceYAt(x) + 10 + d.depth;
                    top.push({ x, y: ty });
                    bot.push({ x, y: ty + (d.thick > 0 ? d.thick : 24) });
                }
                const frac = dead ? 0
                    : Math.max(0.08, Math.min(1, live / Math.max(0.001, base)));
                g.fillStyle(col, dead ? 0.08 : 0.06 + 0.14 * frac);
                // plain { x, y } points: fillPoints reads only x/y of its Vector2[]
                g.fillPoints(top.concat(bot.slice().reverse()) as Phaser.Math.Vector2[], true);
                g.lineStyle(1.5, col, dead ? 0.3 : 0.5);
                // plain { x, y } points: strokePoints reads only x/y of its Vector2[]
                g.strokePoints(top as Phaser.Math.Vector2[], false);
                // drain glow: an exposed claim brightens as it empties (the
                // ember moved inside the rock)
                if (d.exposedAtS != null && !dead) {
                    g.fillStyle(0xff9a4a, 0.10 + 0.10 * (1 - frac));
                    // plain { x, y } points: fillPoints reads only x/y of its Vector2[]
                    g.fillPoints(top.concat(bot.slice().reverse()) as Phaser.Math.Vector2[], true);
                }
                // surface bracket: the span on the ground IS the siphon radius
                g.lineStyle(2, col, dead ? 0.35 : 0.85);
                g.beginPath();
                g.moveTo(d.x0, scene.terrain.surfaceYAt(Math.round(d.x0)) - 3);
                for (let x = Math.round(d.x0); x <= Math.round(d.x1); x += 8)
                    g.lineTo(x, scene.terrain.surfaceYAt(x) - 3);
                g.lineTo(d.x1, scene.terrain.surfaceYAt(Math.round(d.x1)) - 3);
                g.strokePath();
                g.lineBetween(d.x0, scene.terrain.surfaceYAt(Math.round(d.x0)) - 9, d.x0, scene.terrain.surfaceYAt(Math.round(d.x0)) + 2);
                g.lineBetween(d.x1, scene.terrain.surfaceYAt(Math.round(d.x1)) - 9, d.x1, scene.terrain.surfaceYAt(Math.round(d.x1)) + 2);
                // inline label at the region's centre: composition + live kg
                let t = this.labels.get(d.id);
                const text = dead ? 'EMPTY' : d.type + ' ' + Math.round(live) + 'kg';
                const tint = dead ? '#8a8a8a' : '#d8f6ff';
                const tyMid = scene.terrain.surfaceYAt(Math.round(d.cx)) + 10 + d.depth + (d.thick > 0 ? d.thick : 24) / 2;
                if (t) { t.setText(text).setColor(tint).setPosition(d.cx, tyMid).setVisible(true); }
                else {
                    t = scene.add.text(d.cx, tyMid, text, { fontFamily: 'Courier New', fontSize: '10px', color: tint }).setOrigin(0.5).setDepth(9);
                    this.labels.set(d.id, t);
                }
            }
        }
    }
}

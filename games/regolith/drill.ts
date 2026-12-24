/**
 * drill — the extraction maths (M3e): a state on the landed probe, not an entity.
 * Produces: siphonRateAt/claimUnderProbe/newDrillState/stepDrill/coolDrill — offset-scaled throughput, mass transfer, bore carving, heat and the geode puncture report.
 * Consumes: config's DEPOSITS/DRILL/SHIPS tables, deposits' drain/claim seams, the terrain's one bore op — Phaser-free (the harness drives it headless).
 */
import { DEPOSITS, DRILL, SHIPS } from './config.js';
import { drainMass, liveMassKg, claimDead, resolveDeposits } from './deposits.js';
import type { ShipSpec, WorldSpec } from './config.js';
import type { ResolvedDeposit } from './deposits.js';
import type { RunState } from './run.js';

/** What siphonRateAt reads of a claim. */
interface SiphonClaim {
    cx: number;
    radius: number;
}

/** The probe's kinematic fields as stepDrill reads and writes them (Lander satisfies this). */
interface DrillLander {
    shipCfg?: ShipSpec | null;
    x: number;
    cargoKg: number;
    fuelKg: number;
    massKg: number;
}

/** The terrain's one bore-carving operation. */
interface DrillTerrain {
    lowerColumn(x: number, px: number): boolean;
}

/** Mutable drill state, owned by the scene (one per probe; see newDrillState). */
export interface DrillState {
    engaged: ResolvedDeposit | null;
    deployT: number;
    rate: number;
    heat: number;
    extractAcc: number;
    fired: boolean;
}

/** One drilling tick's events (only the keys that happened are set). */
export interface DrillEvents {
    /** kg moved claim -> hold this tick */
    drained?: number;
    /** hold reached its cap (siphon stops) */
    full?: boolean;
    /** claim boiled out (siphon stops) */
    dead?: boolean;
    /** a clathrate cooked off (the scene runs the blast + crash path) */
    ignited?: ResolvedDeposit;
}

// siphon throughput at a landing offset: linear interpolation on the
// §5.4 anchor table (5.0 at the centre -> 3.1 at three-quarters; the tail
// to the radius edge continues the last segment's slope -- §4.4's "2.8 at
// 0.9" is that slope, the anchor table is authoritative)
/** Siphon throughput at a landing offset: linear interpolation on the §5.4 anchor table, the slope continuing to the radius edge. */
export function siphonRateAt(claim: SiphonClaim, x: number): number {
    const frac = Math.abs(x - claim.cx) / claim.radius;
    if (frac >= 1) return 0;
    const T = DEPOSITS.SIPHON;
    for (let i = 0; i < T.length - 1; i++) {
        if (frac >= T[i].frac && frac <= T[i + 1].frac) {
            const k = (frac - T[i].frac) / (T[i + 1].frac - T[i].frac);
            return T[i].rate + (T[i + 1].rate - T[i].rate) * k;
        }
    }
    // beyond the last anchor the slope continues to the radius edge --
    // §4.4's "2.8 kg/s at 0.9" is exactly this tail (3.1 - 0.15 * 2.8)
    const a = T[T.length - 2], b = T[T.length - 1];
    const slope = (b.rate - a.rate) / (b.frac - a.frac);
    return Math.max(0, b.rate + slope * (frac - b.frac));
}

// the claim under the drill point, nearest centre wins. DISCOVERY-BLIND by
// ruling: geodes are unpingable and the drill still hits them -- physics
// does not care whether the marker was ever drawn.
/** The claim under the drill point, nearest centre wins — discovery-blind (geodes are unpingable but the drill still hits them). */
export function claimUnderProbe(run: RunState, seed: number, world: WorldSpec, x: number): ResolvedDeposit | null {
    const list = resolveDeposits(run, seed, x - 48, x + 48, world);
    let best: ResolvedDeposit | null = null;
    for (const d of list) {
        if (Math.abs(x - d.cx) <= d.radius
            && (!best || Math.abs(x - d.cx) < Math.abs(x - best.cx))) best = d;
    }
    return best;
}

// mutable drill state, owned by the scene (one per probe)
/** Fresh mutable drill state, owned by the scene (one per probe). */
export function newDrillState(): DrillState {
    return { engaged: null, deployT: 0, rate: 0, heat: 0, extractAcc: 0, fired: false };
}

// one drilling tick. Events returned on the object, never thrown:
//   drained  kg moved claim -> hold this tick
//   full     hold reached its cap (siphon stops)
//   dead     claim boiled out (siphon stops)
//   ignited  a clathrate cooked off (the scene runs the blast + crash path)
// The scene decides engagement/disengagement; this just ticks.
/** One drilling tick: throughput, the drain/re-baseline seam, bore subsidence and the clathrate heat fuse. */
export function stepDrill(drill: DrillState, lander: DrillLander, terrain: DrillTerrain, claim: ResolvedDeposit, run: RunState, seed: number, world: WorldSpec, dt: number): DrillEvents {
    const events: DrillEvents = {};
    if (drill.deployT < DRILL.deployS) {   // deploying: sprite animates, no siphon
        drill.deployT += dt;
        return events;
    }
    const cap = (lander.shipCfg ? lander.shipCfg.holdCapacityKg : SHIPS.RL1.holdCapacityKg);
    const room = cap - lander.cargoKg;
    if (room <= 0.001) { events.full = true; return events; }
    if (claimDead(claim, run.elapsedS)) { events.dead = true; return events; }

    // throughput at this landing offset
    drill.rate = siphonRateAt(claim, lander.x);
    if (drill.rate <= 0) return events;
    const live = liveMassKg(claim, run.elapsedS);
    const take = Math.min(drill.rate * dt, live, room);
    if (take <= 0) return events;

    // claim drains through the re-baseline seam; hold fills; mass follows
    drainMass(claim, run.elapsedS, take);
    lander.cargoKg = Math.min(cap, lander.cargoKg + take);
    if (lander.shipCfg) lander.massKg = lander.shipCfg.dryMassKg + lander.fuelKg + lander.cargoKg;
    events.drained = take;
    // the drill PIERCES the pocket (M3g): the first siphoned kg breaks the
    // seal -- the exposure clock starts here, not when the (far shallower)
    // terrain bore happens to reach the band
    if (claim.exposedAtS == null) claim.exposedAtS = run.elapsedS;

    // extraction subsidence (M3h): pulled mass leaves the claim's surface --
    // spread proportionally across the span EXCEPT the protected footing
    // zone -- and the CA turns the subsidence into landslides where the
    // terrain steepens. The probe's footing is never directly undermined; a
    // slide reaching it is gameplay (see the burial meter). Single pass, no
    // cursor loop: nothing here can hang.
    drill.extractAcc = (drill.extractAcc || 0) + take * DRILL.subsidencePxPerKg;
    if (drill.extractAcc >= 0.35) {
        const spanCols: number[] = [];
        for (let x = Math.round(claim.x0); x <= Math.round(claim.x1); x++) {
            if (Math.abs(x - lander.x) > DRILL.footGuard) spanCols.push(x);
        }
        if (spanCols.length) {
            const per = Math.min(2, drill.extractAcc / spanCols.length);
            let lowered = 0;
            for (const x of spanCols) {
                if (terrain.lowerColumn(x, per)) lowered++;
            }
            drill.extractAcc = Math.max(0, drill.extractAcc - per * lowered);
        } else {
            drill.extractAcc = 0;
        }
    }

    // heat: the plume-fringe fuse at lower intensity. Hair trigger is
    // CLATHRATE only (ruling: CO2's drill interaction is its exposed boil,
    // ice is stable) -- the target or any neighbour whose nearest EDGE is
    // within heatRadius of the drill point (edge metric, not centre-cell:
    // a wide pocket's fringe is close even when its centre is far, and a
    // far pocket sharing the cell must not cook).
    drill.heat += take * DRILL.heatPerKg;
    if (!drill.fired && drill.heat >= DRILL.heatIgnite) {
        const near = resolveDeposits(run, seed, lander.x - DRILL.heatRadius - 384, lander.x + DRILL.heatRadius + 384, world)
            .find((d) => !d.erupts && d.type === 'CLATHRATE' && !claimDead(d, run.elapsedS)
                && Math.max(0, Math.abs(lander.x - d.cx) - d.radius) <= DRILL.heatRadius);
        if (near) {
            drill.fired = true;
            events.ignited = near;
            return events;
        }
    }
    return events;
}

// heat cooldown while not drilling
/** Heat cooldown while not drilling. */
export function coolDrill(drill: DrillState, dt: number): void {
    drill.heat = Math.max(0, drill.heat - DRILL.heatDecay * dt);
}

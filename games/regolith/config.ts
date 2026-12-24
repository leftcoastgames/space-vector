/**
 * config — the single source of truth for ship and world specs (Sortie M2c).
 * Produces: UNITS/SHIPS/WORLDS (real units: kg, newtons, Isp seconds), the DEPOSITS/DRILL/BURIAL/PING tuning tables and stripWorld().
 * Consumes: strata's geology worlds and surface sampler (the merged spec adds gravPx to the geology).
 */
// The single source of truth for ship and world physical specs: real units
// (kg, newtons, seconds of Isp) over the world scale (6 px/m). The lander,
// predictor, sound and HUD read these through scene.ship / scene.world --
// never module constants -- so swapping ships or landing on heavier worlds
// is a config change. The launch-ship thrust values are DERIVED for exact
// feel identity with the pre-M2 build (TUNE main 253/10.1 = 25.0495 px/s^2,
// RCS 28.75/10.1 = 2.8465 px/s^2 at the 1000 kg reference load): the M2c
// simtrace --expect check proves the retrofit changed nothing at reference
// mass. Verified against the design doc's economy shape by
// tools/regolith-devkit/harness/massecon.mjs (which imports this file).
import { WORLDS as GEO_WORLDS, surfaceHeightAt } from './strata.js';
import type { Structure } from './strata.js';

interface Units {
    PX_PER_M: number;
    G0: number;
}

/** Suspension coefficients of a ship, per kg of live mass. */
export interface LegTune {
    kPerKg: number;
    dPerKg: number;
    rest: number;
    min: number;
    mu: number;
    ext: number;
}

/** A ship in real units (kg, newtons, seconds of Isp). */
export interface ShipSpec {
    name: string;
    dryMassKg: number;
    fuelCapacityKg: number;
    holdCapacityKg: number;
    mainThrustN: number;
    mainIspS: number;
    rcsThrustN: number;
    rcsIspS: number;
    spoolUp: number;
    spoolDown: number;
    rotAccel: number;
    maxRot: number;
    legTune: LegTune;
}

/** Key of DEPOSITS.TYPES; the band material a claim wraps, or the geode wildcard. */
export type DepositType = 'ICE' | 'CO2' | 'CLATHRATE' | 'GEODE';

/** Table-4 row of one deposit type. */
export interface DepositSpec {
    /** Pristine mass range in kg; hashed per claim at generation. */
    massKg: [number, number];
    valueCr: number;
    /** Boil-off half-life in seconds; null for materials with no clock. */
    halfLifeS: number | null;
    erupts: boolean;
    label: string;
}

/** A tutorial claim placed by the world spec at world column x. */
export interface DepositOverride {
    x: number;
    type: DepositType;
    /** Generated-mass range midpoint when omitted. */
    massKg?: number;
}

/**
 * A world spec: geology (strata: seed / structures) plus physics (gravPx)
 * and what it shows of its deposits.
 */
export interface WorldSpec {
    name: string;
    seed: number;
    structures: Structure[];
    gravPx: number;
    preRevealDeposits: boolean;
    depositOverrides?: DepositOverride[];
}

interface DepositsTune {
    TYPES: Record<DepositType, DepositSpec>;
    /** Siphon throughput anchors by landing offset (fraction of the radius). */
    SIPHON: SiphonAnchor[];
    GEODE_CHANCE: number;
    HUSK_KG: number;
}

interface SiphonAnchor {
    frac: number;
    rate: number;
}

interface DrillTune {
    deployS: number;
    subsidencePxPerKg: number;
    footGuard: number;
    heatPerKg: number;
    heatDecay: number;
    heatIgnite: number;
    heatRadius: number;
    geodeImpulse: number;
}

interface BurialTune {
    warn: number;
    dead: number;
}

export interface PingTune {
    max: number;
    rechargeS: number;
    speed: number;
    maxR: number;
}

export const UNITS: Units = {
    PX_PER_M: 6,          // world scale (1.62 m/s^2 lunar x 6 ~= 10 px/s^2)
    G0: 9.80665,          // standard gravity, for Isp <-> exhaust velocity
};

export const SHIPS: Record<'RL1', ShipSpec> = {
    RL1: {
        name: 'RL-1 Gervin',
        dryMassKg: 600,
        fuelCapacityKg: 600,       // fuel tracked in MASS (kg), its own weight.
                                   // M2g torchship retune: 600 kg @ Isp 42 s
                                   // gives ~59 s of full throttle (was 16.9 s
                                   // @ 400 kg / 18 s -- playtest: not enough
                                   // margin for a deposit sortie, let alone a
                                   // skim-return loop)
        holdCapacityKg: 350,       // volatile cargo cap (fills at M3)
        mainThrustN: 4174.9175,    // -> 25.0495 px/s^2 at 1000 kg (identity;
                                   // unchanged by M2g -- thrust is the feel)
        mainIspS: 42,              // -> mdot ~= 10.14 kg/s at full throttle
        rcsThrustN: 474.4224,      // -> 2.8465 px/s^2 (identity)
        rcsIspS: 30,               // cold-gas attitude/translation reserve
        spoolUp: 2.2,              // PB spool lag, kept from the live build
        spoolDown: 5.0,
        rotAccel: 1.25,            // rad/s^2 attitude authority
        maxRot: 0.85,              // spin limit
        // suspension, per-kg (scales through the fuel/mass model). M2h:
        // longer legs (rest 20) with the SAME 4 px travel (min = rest - 4) --
        // the ride character is unchanged, the silhouette is bigger; they
        // splay 45 degrees via lander.legSpan (see integrate()).
        legTune: { kPerKg: 2.5, dPerKg: 2.0, rest: 20, min: 16, mu: 0.9, ext: 2 },
    },
};

// world specs = geology (strata: seed/structures) + physics (grav).
// TRAINING_GROUNDS is the fixed-seed teaching world: its tutorial claims are
// explicit overrides (forgiving ice pockets at clear, non-pad spots) and are
// VISIBLE as beacons here -- it is the teaching world. THE_STRIP is the
// per-run-seeded main-game world (no structures): radar-only sensing per
// §6.3 -- unrevealed claims are invisible and silent. Selection is M5's
// title screen; stripWorld() resolves the seed.
export const WORLDS: Record<'TRAINING_GROUNDS' | 'THE_STRIP', WorldSpec> = {
    TRAINING_GROUNDS: ((): WorldSpec => {
        // tutorial claim placement (M3g): each override x resolves to the
        // FLATTEST nearby site (least relief over +-24 px, clear of the pads
        // and their ramps) -- a teaching claim on a 42-degree dune face is
        // not a lesson anyone needs
        const flat = (x0: number): number => {
            const st = GEO_WORLDS.TRAINING_GROUNDS.structures || [];
            const seed = GEO_WORLDS.TRAINING_GROUNDS.seed;
            let best = x0;
            let bestS = Math.abs(surfaceHeightAt(seed, x0 + 24) - surfaceHeightAt(seed, x0 - 24));
            for (let x = x0 - 250; x <= x0 + 250; x += 16) {
                // span-aware clearance: the claim's +-60 span must clear the
                // pad's +170 ramp zone too (the M3b reachability contract)
                if (st.some((s) => x >= s.x0 - 230 && x <= s.x1 + 230)) continue;
                const rel = Math.abs(surfaceHeightAt(seed, x + 24) - surfaceHeightAt(seed, x - 24));
                if (rel < bestS) { bestS = rel; best = x; }
            }
            return best;
        };
        return {
            ...GEO_WORLDS.TRAINING_GROUNDS,
            gravPx: 10,
            depositOverrides: [
                { x: flat(300), type: 'ICE', massKg: 120 },
                { x: flat(1520), type: 'ICE', massKg: 140 },
                { x: flat(1900), type: 'ICE', massKg: 100 },
            ],
            preRevealDeposits: true,
        };
    })(),
    THE_STRIP: { name: 'THE STRIP', seed: 0, structures: [], gravPx: 10, preRevealDeposits: false },
};

// per-run THE STRIP world: same spec, the run's own seed
/** Per-run THE STRIP world: the same spec, the run's own seed. */
export function stripWorld(seed: number): WorldSpec {
    return { ...WORLDS.THE_STRIP, seed };
}

// --------------------------------------------------- deposits (M3b/Table 4) --
// The launch bestiary as data (Table 4 anchors; §5.4). massKg ranges are
// hashed per claim at generation; half-life drives the boil-off clock (M3d),
// which starts at EXPOSURE, not at the ping: the regolith blanket is a
// perfect insulator and materials are totally inert until uncovered (user
// ruling 3d -- supersedes the M3-plan "decay from ping" reading and Table 3's
// stale "unrevealed" row; under launch tuning the exposed uncontested row is
// 80 -> 35/15/7/3 kg at 30/60/90/120 s -- continuous exponential, 25 s t-half). erupts marks the geode wildcard
// (drill puncture, M3e). SIPHON is the throughput by landing offset from the
// claim centre (§5.4: a sloppy landing costs a third of throughput -- and on
// a contested claim, the race).
export const DEPOSITS: DepositsTune = {
    TYPES: {
        ICE:       { massKg: [80, 150], valueCr: 1, halfLifeS: 90, erupts: false, label: 'WATER ICE' },
        CO2:       { massKg: [60, 100], valueCr: 2, halfLifeS: 45, erupts: false, label: 'FROZEN CO2' },
        CLATHRATE: { massKg: [40, 80], valueCr: 4, halfLifeS: 25, erupts: false, label: 'CLATHRATE' },
        GEODE:     { massKg: [0, 0], valueCr: 0, halfLifeS: null, erupts: true, label: 'GEODE' },
    },
    SIPHON: [
        { frac: 0, rate: 5.0 },
        { frac: 0.25, rate: 4.4 },
        { frac: 0.5, rate: 3.8 },
        { frac: 0.75, rate: 3.1 },
    ],
    GEODE_CHANCE: 0.08,   // bandless cells that carry a geode instead
    HUSK_KG: 1,           // below this a claim reads EMPTY (the boil floor)
};

// the drill (M3e / §4.4, §6.2): deploys automatically when the settled probe
// sits inside a claim's siphon radius. Throughput falls with landing offset
// (the SIPHON table). Each kg siphoned carves the bore -- loose sand the CA
// slumps back in, so a long session sinks the probe into its own hole. Heat
// is the hair-trigger: sustained drilling cooks CLATHRATE (target or a
// neighbour within heatRadius) through the plume-ignition path. Geodes
// puncture on engagement: an eruption is a free launch if ridden, a crash if
// it isn't -- physics does all of it, no direct damage.
export const DRILL: DrillTune = {
    deployS: 0.4,       // sprite deploy time before siphon starts
    subsidencePxPerKg: 0.9, // terrain removed from the claim's span per kg pulled
    footGuard: 28,          // the probe's footing is never directly undermined
    heatPerKg: 0.55,    // heat units per kg siphoned (clathrate cooks at ~5s of centre drilling)
    heatDecay: 6,       // heat units/s cooled while not drilling
    heatIgnite: 14,     // the cook-off threshold
    heatRadius: 40,     // a neighbour claim this close catches the fuse too
    geodeImpulse: 140,  // px/s upward launch on puncture
};

// burial (M3h): sand sliding over the skids of an anchored probe. A little
// is tolerable (the sensors foul); too much is the end of that probe --
// landslides you ignored become your grave marker.
export const BURIAL: BurialTune = {
    warn: 10,   // px of rise at the feet: sensors fouling (HUD warning)
    dead: 18,   // px of rise: BURIED -- probe lost
};

// radar ping (M3c / §4.2): the search phase's only sensor. Rate-limited by
// recharge, not fuel -- the decision to ping is about information, not the
// ascent budget. maxR ~2.3 s of travel: a bit past the min-zoom view.
export const PING: PingTune = {
    max: 3,          // charges held
    rechargeS: 2.5,  // one charge at a time
    speed: 600,      // wavefront px/s
    maxR: 1800,      // wavefront expiry radius (M3g playtest: sweeps a little
                     // past the visual area at every zoom -- min-zoom
                     // half-diagonal is ~1000 px)
};

/**
 * run — the run-state holder (Sortie M1d): everything that outlives a probe.
 * Produces: getRun (the persistent module-level state) and resetRun (a fresh run with a new seed and empty journals).
 * Consumes: config's merged world spec (geology + gravPx — a spec missing gravPx poisons the probe with NaN).
 */
import { WORLDS } from './config.js';
import type { WorldSpec } from './config.js';
import type { ResolvedDeposit } from './deposits.js';

/** One page's edit journal (terrain.capturePages): packed per-column overrides. */
export interface PageJournal {
    /** 1 where the column differs from the pristine strata sample. */
    edited: Uint8Array;
    h: Float32Array;
    mat: Uint8Array;
}

/** The run: everything that outlives a probe (see the module note above). */
export interface RunState {
    world: WorldSpec;
    /** Terrain's page edit journals (page index -> journal), attached after buildStrip. */
    journals: Map<number, PageJournal> | null;
    /** Touched claims only (M3b): id -> the stored claim record. */
    depositState: Map<string, ResolvedDeposit>;
    elapsedS: number;
    exposeT: number;
    sorties: number;
    banked: number;
    lives: number;
}

let state: RunState | null = null;

/** The run singleton, created on first access (ES module state survives scene restarts). */
export function getRun(): RunState {
    if (!state) {
        state = {
            world: WORLDS.TRAINING_GROUNDS, // M5 adds the world choice
            journals: null,                 // attached to terrain post-buildStrip
            depositState: new Map(),        // touched claims only (M3b): id ->
                                            // {discovered, massKg, ...} -- the
                                            // entity-clock state (M3d ticks it
                                            // whether the page is in-window or not)
            elapsedS: 0,                    // run-lifetime seconds (M3d): the
                                            // entity clock -- decay reads are
                                            // closed-form off this, ticking in
                                            // every game state
            exposeT: 0,                     // exposure-stamp throttle (M3d)
            sorties: 0,
            banked: 0,                      // M2: banked cargo value
            lives: 3,                       // M4: refit screen consumes this
        };
    }
    return state;
}

// fresh run: new seed (once the strip is per-run), empty journals, reset counters
/** Fresh run: a new seed, empty journals, reset counters. */
export function resetRun(): RunState {
    state = null;
    return getRun();
}

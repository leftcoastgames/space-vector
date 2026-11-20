// Regolith - Run (Sortie M1d)
// The run-state holder: everything that outlives a probe. Module-level state,
// because Phaser destroys scenes on restart while ES module state persists --
// so the run (and through buildStrip's journals parameter, the edited world)
// survives probe reissue, sortie ends, and R presses without ever rebuilding.
// M3/M4 grow deposits, the swarm, banked score and lives into this object;
// M5's title screen and __rg.newRun() call resetRun() for a fresh run.
// The world spec is CONFIG's merged world (geology + gravPx) -- not strata's
// geology-only world: scene.update passes world.gravPx into the lander every
// frame, and a spec missing it would poison the probe with NaN on takeoff.
import { WORLDS } from './config.js';

let state = null;

export function getRun() {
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
export function resetRun() {
    state = null;
    return getRun();
}

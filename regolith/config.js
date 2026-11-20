// Regolith - Config (Sortie M2c)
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
import { WORLDS as GEO_WORLDS } from './strata.js';

export const UNITS = {
    PX_PER_M: 6,          // world scale (1.62 m/s^2 lunar x 6 ~= 10 px/s^2)
    G0: 9.80665,          // standard gravity, for Isp <-> exhaust velocity
};

export const SHIPS = {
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
        legTune: { kPerKg: 0.606, dPerKg: 0.1414, rest: 20, min: 16 },
    },
};

// world specs = geology (strata: seed/structures) + physics (grav).
// The per-run-seeded STRIP world (no structures) arrives with M3's deposits;
// until then every sortie flies the fixed-seed training ground.
export const WORLDS = {
    TRAINING_GROUNDS: { ...GEO_WORLDS.TRAINING_GROUNDS, gravPx: 10 },
};

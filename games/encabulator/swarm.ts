// ENCABULATOR EMULATOR - the sky (simulated swarm status)
//
// In the fiction the lattice's weights come from the live swarm; that needs a
// backend the v1 demo does not have. This module stands in with a DETERMINISTIC
// simulated swarm - every player sees the same sky for the same UTC minute, so
// the readout is honest about being a simulation but never random. The real
// swarm (FAF frames, eigenstate consensus, pinned snapshots) replaces this
// module without touching the terminal commands.

import { dayKeyUTC, orbitOfDayUTC, seedKeyHash } from './lattice.js';

/** One snapshot of the (simulated) swarm. */
export interface SwarmStatus {
    /** 'YYYYMMDD' - the UTC day this sky belongs to. */
    dayKey: string;
    /** The SVE's orbit index 0..47 (30-minute orbit, 48 a day). */
    orbit: number;
    /** `${dayKey}-${orbit}` - the snapshot id the session's lattice pins to. */
    snapshot: string;
    /** Live devices in the swarm (simulated headcount). */
    peers: number;
    /** Folds the swarm has landed so far today (grows through the UTC day). */
    foldsToday: number;
    /** How far the live weights have wandered from baseline, in percent. */
    restlessness: number;
    /** Stale FAF entries the swarm is currently keeping at arm's length. */
    echoes: number;
}

/**
 * The simulated swarm for a moment in time. Deterministic: the day key seeds
 * the headcount and the jitter, the minute of day drives the fold count.
 */
export function swarmStatus(now: Date): SwarmStatus {
    const dayKey = dayKeyUTC(now);
    const orbit = orbitOfDayUTC(now);
    const h = seedKeyHash(`sky:${dayKey}`);
    const peers = 16 + (h % 11);
    const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    const progress = minutes / 1440;
    const foldsToday = Math.floor(peers * progress * 0.55);
    return {
        dayKey,
        orbit,
        snapshot: `${dayKey}-${orbit}`,
        peers,
        foldsToday,
        restlessness: 3 + ((h >>> 8) % 9),
        echoes: (h >>> 16) % 4,
    };
}

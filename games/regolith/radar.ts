/**
 * radar — the ping state machine (M3c/§4.2), pure enough to T1.
 * Produces: RadarState — one-at-a-time recharge, expanding wavefronts and the deposits they reveal (each reported once).
 * Consumes: PING tuning, a deposit query for a world-x span and the surface sampler; the caller owns the discovered flags.
 */
import { PING } from './config.js';
import type { PingTune } from './config.js';
import type { ResolvedDeposit } from './deposits.js';

/** One expanding wavefront (RadarState.fire). */
interface Wavefront {
    x: number;
    y: number;
    t: number;
    r: number;
}

/** depsQuery(x0, x1): the deposit list for a world-x span. */
type DepositQuery = (x0: number, x1: number) => ResolvedDeposit[];

/** surfY(x): the surface height a deposit's reveal point sits at. */
type SurfaceQuery = (x: number) => number;

/** The ping instrument: charges, the recharge clock and the live wavefronts. */
export class RadarState {
    declare tune: PingTune;
    declare charges: number;
    declare recharge: number;
    declare wavefronts: Wavefront[];
    // accumulated radar time: created by the first update() (and never reset),
    // so the first read of `this.t || 0` sees undefined
    declare t: number | undefined;

    constructor(tune: PingTune = PING) {
        this.tune = tune;
        this.charges = tune.max;
        this.recharge = 0;      // progress toward the next charge (s)
        this.wavefronts = [];   // { x, y, t, r }
    }

    /** Restores full charges and clears the wavefronts. */
    reset(): void {
        this.charges = this.tune.max;
        this.recharge = 0;
        this.wavefronts = [];
    }

    // spend a charge; returns the new wavefront or null when dry
    /** Spends a charge; returns the new wavefront, or null when dry. */
    fire(x: number, y: number): Wavefront | null {
        if (this.charges < 1) return null;
        this.charges -= 1;
        const w: Wavefront = { x, y, t: 0, r: 0 };
        this.wavefronts.push(w);
        return w;
    }

    // advance the wavefronts; depsQuery(x0, x1) returns the deposit list for a
    // span (works out-of-window: the strip is infinite); surfY(x) gives the
    // surface height a deposit's reveal point sits at. Returns the deposits
    // crossed THIS tick (the caller flips their discovered flags).
    /** Advances the wavefronts and recharges; returns the deposits crossed THIS tick. */
    update(dt: number, depsQuery: DepositQuery, surfY: SurfaceQuery): ResolvedDeposit[] {
        this.t = (this.t || 0) + dt;
        if (this.charges < this.tune.max) {
            this.recharge += dt;
            // epsilon guard: accumulated 0.05s ticks drift under the exact
            // threshold (50 ticks = 2.49999...), stalling the instrument
            while (this.recharge >= this.tune.rechargeS - 1e-6 && this.charges < this.tune.max) {
                this.recharge -= this.tune.rechargeS;
                this.charges += 1;
            }
            if (this.charges >= this.tune.max) this.recharge = 0;
        }
        const revealed: ResolvedDeposit[] = [];
        for (const w of this.wavefronts) {
            const rPrev = w.r;
            w.t += dt;
            w.r = this.tune.speed * w.t;
            const list = depsQuery(w.x - w.r - 8, w.x + w.r + 8);
            for (const d of list) {
                if (d.erupts || d.discovered) continue;
                const dist = Math.hypot(d.cx - w.x, surfY(d.cx) - w.y);
                if (dist <= w.r && dist > rPrev) revealed.push(d);
            }
        }
        this.wavefronts = this.wavefronts.filter((w) => w.r < this.tune.maxR);
        return revealed;
    }
}

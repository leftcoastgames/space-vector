// Regolith - Radar (M3c): the ping state machine (§4.2). Pure enough to T1:
// charges recharge one-at-a-time, wavefronts expand at the fixed speed and
// reveal deposits the moment the front crosses their surface point -- the
// delay-encodes-distance texture of the returns is the mechanic itself, not
// polish. Crossings are reported once; the caller mutates run state (the
// discovered flag lives in run.depositState, so reveals survive probe death).
// Geodes are never revealed: silent hazards until the drill finds them.
import { PING } from './config.js';
export class RadarState {
    constructor(tune = PING) {
        this.tune = tune;
        this.charges = tune.max;
        this.recharge = 0; // progress toward the next charge (s)
        this.wavefronts = []; // { x, y, t, r }
    }
    reset() {
        this.charges = this.tune.max;
        this.recharge = 0;
        this.wavefronts = [];
    }
    // spend a charge; returns the new wavefront or null when dry
    fire(x, y) {
        if (this.charges < 1)
            return null;
        this.charges -= 1;
        const w = { x, y, t: 0, r: 0 };
        this.wavefronts.push(w);
        return w;
    }
    // advance the wavefronts; depsQuery(x0, x1) returns the deposit list for a
    // span (works out-of-window: the strip is infinite); surfY(x) gives the
    // surface height a deposit's reveal point sits at. Returns the deposits
    // crossed THIS tick (the caller flips their discovered flags).
    update(dt, depsQuery, surfY) {
        this.t = (this.t || 0) + dt;
        if (this.charges < this.tune.max) {
            this.recharge += dt;
            // epsilon guard: accumulated 0.05s ticks drift under the exact
            // threshold (50 ticks = 2.49999...), stalling the instrument
            while (this.recharge >= this.tune.rechargeS - 1e-6 && this.charges < this.tune.max) {
                this.recharge -= this.tune.rechargeS;
                this.charges += 1;
            }
            if (this.charges >= this.tune.max)
                this.recharge = 0;
        }
        const revealed = [];
        for (const w of this.wavefronts) {
            const rPrev = w.r;
            w.t += dt;
            w.r = this.tune.speed * w.t;
            const list = depsQuery(w.x - w.r - 8, w.x + w.r + 8);
            for (const d of list) {
                if (d.erupts || d.discovered)
                    continue;
                const dist = Math.hypot(d.cx - w.x, surfY(d.cx) - w.y);
                if (dist <= w.r && dist > rPrev)
                    revealed.push(d);
            }
        }
        this.wavefronts = this.wavefronts.filter((w) => w.r < this.tune.maxR);
        return revealed;
    }
}

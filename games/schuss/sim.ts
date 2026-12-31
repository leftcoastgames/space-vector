/**
 * sim — the pure run state machine: the fixed-step physics and the wipe rules.
 * Produces: RunState, InputFrame, initState() and step() — the only physics in the game, no Phaser, no clock, no RNG.
 * Consumes: config.ts (the tunables) and mountain.ts (the seeded solids for the wipe test).
 */
import { CONFIG, difficulty } from './config.js';
import { bandOf, hitsSolid } from './mountain.js';

/** One run's full state: position, speed, the wipe and the results flags. */
export interface RunState {
    x: number;         // m across the corridor (+right)
    y: number;         // m descended (the score spine)
    speed: number;     // m/s downhill
    lateral: number;   // m/s across
    wiping: boolean;   // the tumble is playing
    wipeT: number;     // s since the wipe
    over: boolean;     // the results card is up
}

/** One frame of steering intent: steer -1..1 and the tuck hold. */
export interface InputFrame { steer: number; tuck: boolean; }

/** A fresh run at the drop-in: centered, at cruise, upright. */
export function initState(): RunState {
    return { x: 0, y: 0, speed: CONFIG.cruise, lateral: 0, wiping: false, wipeT: 0, over: false };
}

/** Advances one fixed step: the cap algebra, the fog wall, the descent, and the wipe when a solid lands. */
export function step(s: RunState, input: InputFrame, dt: number, seed: number): void {
    if (s.over) return;
    if (s.wiping) {
        s.wipeT += dt;
        s.speed = Math.max(0, s.speed - 18 * dt);
        s.y += s.speed * dt;
        if (s.wipeT >= CONFIG.wipeTime) s.over = true;
        return;
    }
    // the cap: grade-limited and distance-eased, tuck-boosted, carve-bled
    const d = difficulty(s.y);
    const cap = (CONFIG.cruise + (CONFIG.maxSpeed - CONFIG.cruise) * d)
        * (input.tuck ? CONFIG.tuckBoost : 1)
        - Math.abs(input.steer) * CONFIG.steerBleed;
    s.speed += (cap - s.speed) * Math.min(1, CONFIG.speedEase * dt);
    // lateral: authority against damping
    s.lateral += input.steer * CONFIG.steerRate * dt;
    s.lateral -= s.lateral * Math.min(1, CONFIG.steerDamp * dt);
    s.x += s.lateral * dt;
    // the fog wall: past the soft edge it curves the skier back, never a hard stop
    const over = Math.abs(s.x) - (CONFIG.corridorHalf - CONFIG.edgeSoft);
    if (over > 0) s.lateral -= Math.sign(s.x) * CONFIG.edgePush * dt * (over / CONFIG.edgeSoft);
    s.x = Math.max(-CONFIG.corridorHalf, Math.min(CONFIG.corridorHalf, s.x));
    // the descent
    s.y += s.speed * dt;
    // the solids: the wipe test reads the skier's own band
    const index = Math.floor(s.y / CONFIG.bandMeters);
    if (hitsSolid(bandOf(seed, index), index, s.x, s.y, CONFIG.skierRadius)) {
        s.wiping = true;
        s.wipeT = 0;
    }
}

/** The run's results: the distance and whether the mountain won. */
export function results(s: RunState): { distance: number; wiped: boolean } {
    return { distance: Math.floor(s.y), wiped: s.wiping };
}

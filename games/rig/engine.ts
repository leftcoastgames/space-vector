/**
 * engine — the Dragster core: RPM, the gearbox, the sweet window, heat and the blow.
 * Produces: EngineState/EngineInput, initEngine(), stepEngine() and shiftEngine() — the pure M1 physics, no Phaser, no clock, no RNG.
 * Consumes: config.ts only.
 */
import { CONFIG, MPH } from './config.js';

/** The engine's full state: gear, rpm within the gear's span, speed, heat, the bog/wheelspin timers and the blow. */
export interface EngineState {
    gear: number;      // 1..5
    rpm: number;       // 0..1: the fill of the gear's mph span
    mph: number;       // the speed (SI internally; mph is heritage display)
    heat: number;      // 0..1: the redline accumulator (0.6 s in the red = blown)
    bogT: number;      // s of dead-zone mush left after a low shift
    spinT: number;     // s of holeshot wheelspin left (gear 1, full throttle)
    blown: boolean;    // the motor died where the run stood
}

/** One frame of pedal input: the throttle hold and the shift direction (0 none, -1 down, +1 up). */
export interface EngineInput { throttle: boolean; shift: number; }

/** The result flags of one shift, for the ledger and the flash. */
export interface ShiftResult { perfect: boolean; bog: boolean; }

/** A fresh engine on the line: gear 1, cold, idle. */
export function initEngine(): EngineState {
    return { gear: 1, rpm: 0, mph: 0, heat: 0, bogT: 0, spinT: 0, blown: false };
}

/** The gear's mph span in SI. */
function span(gear: number): { low: number; high: number } {
    const g = CONFIG.gears[gear - 1];
    return { low: g.low * MPH, high: g.high * MPH };
}

/** Advances the engine one fixed step: the span fill, the red heat and the blow; returns the shift result if a shift landed. */
export function stepEngine(s: EngineState, input: EngineInput, dt: number): ShiftResult | null {
    if (s.blown) return null;
    let result: ShiftResult | null = null;
    if (input.shift !== 0) result = shiftEngine(s, input.shift);
    const sp = span(s.gear);
    const width = sp.high - sp.low;
    const fill = Math.max(0, Math.min(1, (s.mph - sp.low) / width));
    if (s.bogT > 0) {
        // the dead zone: the throttle does almost nothing while the mush lasts
        s.bogT = Math.max(0, s.bogT - dt);
        s.rpm += (CONFIG.bogRpm - s.rpm) * Math.min(1, 3.2 * dt);
    } else if (input.throttle) {
        s.rpm += CONFIG.throttleRpm * (1 - fill * 0.82) * dt;
    } else {
        s.rpm -= CONFIG.dragRpm * dt;
    }
    s.rpm = Math.max(0, Math.min(1, s.rpm));
    // the holeshot: gear 1 at full throttle from the line spins before it grips
    if (s.gear === 1 && input.throttle && s.spinT <= 0 && s.mph < 1 && s.rpm > 0.45) {
        s.spinT = CONFIG.wheelspinTime;
    }
    if (s.spinT > 0) {
        s.spinT = Math.max(0, s.spinT - dt);
        if (s.mph < CONFIG.gripMph * MPH) return result;   // the wheels churn, the car barely creeps
    }
    // heat: the redline accumulates toward the blow; off it, the motor cools
    if (s.rpm >= CONFIG.sweetHigh) {
        s.heat = Math.min(1, s.heat + CONFIG.heatRate * dt);
        if (s.heat >= 1) s.blown = true;
    } else {
        s.heat = Math.max(0, s.heat - CONFIG.coolRate * dt);
    }
    // the speed: the throttle converts rpm into mph inside the span; drag bleeds it
    const target = sp.low + s.rpm * width;
    if (input.throttle) s.mph += (target - s.mph) * Math.min(1, 1.6 * dt);
    else s.mph = Math.max(0, s.mph - 6 * MPH * dt);
    return result;
}

/** Executes a shift: the sweet window pays the surge, low pays the bog; returns the flags for the ledger. */
export function shiftEngine(s: EngineState, dir: number): ShiftResult {
    if (s.blown) return { perfect: false, bog: false };
    const next = Math.max(1, Math.min(5, s.gear + dir));
    if (next === s.gear) return { perfect: false, bog: false };   // no gear there
    const perfect = dir > 0 && s.rpm >= CONFIG.sweetLow && s.rpm <= CONFIG.sweetHigh;
    const low = dir > 0 && s.rpm < CONFIG.sweetLow;
    s.gear = next;
    if (perfect) s.mph += CONFIG.perfectSurge * MPH;
    if (low) {
        s.rpm = Math.max(0, s.rpm - 0.55);
        s.bogT = CONFIG.bogTime;
    }
    // the rpm refills relative to the new span
    const sp = span(s.gear);
    const width = sp.high - sp.low;
    s.rpm = Math.max(0, Math.min(1, (s.mph - sp.low) / width));
    return { perfect, bog: low };
}

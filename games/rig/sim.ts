/**
 * sim — the pure run state machine: the strip, the ET, the style ledger and the two endings.
 * Produces: RunState/RunInput, initRun() and stepRun() — deterministic given (seed, input log); the results manifest carries the future hooks.
 * Consumes: config.ts, engine.ts and strip.ts — no Phaser, no clock.
 */
import { CONFIG, STYLE, MPH } from './config.js';
import { initEngine, stepEngine, type EngineState, type ShiftResult } from './engine.js';
import { segmentOf } from './strip.js';

/** One run's full state: position, lane, the clocks, the ledgers and both endings. */
export interface RunState {
    seed: number;
    distance: number;      // m down the strip
    lane: number;          // 0 near, 1 mid, 2 far
    et: number;            // s since the green light
    style: number;
    streak: number;        // consecutive pads (the ledger multiplies by it)
    wobbleT: number;       // s of wobble left after a bump
    engine: EngineState;
    finished: boolean;     // the strip ended
    finishEt: number;
    finishStyle: number;
    engineBlown: boolean;  // the motor died mid-strip
    perfectShifts: number;
    flips: number;         // the manifest hook (the air game fills it, M3)
}

/** One frame of run intent: the throttle hold, the shift direction and the lane edges. */
export interface RunInput { throttle: boolean; shift: number; laneUp: boolean; laneDown: boolean; }

/** A fresh run on the line: the quarter, cold engine, clean ledgers. */
export function initRun(seed: number): RunState {
    return {
        seed,
        distance: 0,
        lane: 1,
        et: 0,
        style: 0,
        streak: 0,
        wobbleT: 0,
        engine: initEngine(),
        finished: false,
        finishEt: 0,
        finishStyle: 0,
        engineBlown: false,
        perfectShifts: 0,
        flips: 0,
    };
}

/** The results manifest: the hooks the bar integration will read (the spec's section 9). */
export function results(s: RunState): { et: number; style: number; engineBlown: boolean; perfectShifts: number; flips: number } {
    return { et: s.finished ? s.finishEt : 0, style: s.style, engineBlown: s.engineBlown, perfectShifts: s.perfectShifts, flips: s.flips };
}

/** Applies one shift's ledger: the perfect shift pays, a bog is free. */
function ledgerShift(s: RunState, result: ShiftResult | null): void {
    if (result?.perfect) {
        s.perfectShifts++;
        s.style += STYLE.perfect;
    }
}

/** Advances one fixed step: the engine, the lane, the segment features, the ledgers and both endings. */
export function stepRun(s: RunState, input: RunInput, dt: number): void {
    if (s.finished || s.engine.blown) return;
    s.et += dt;
    // the lanes: edges only, clamped to the strip
    if (input.laneUp && s.lane < CONFIG.laneCount - 1) s.lane++;
    if (input.laneDown && s.lane > 0) s.lane--;
    // the engine (its shift lands here, the ledger reads the result)
    ledgerShift(s, stepEngine(s.engine, { throttle: input.throttle, shift: input.shift }, dt));
    // the descent — sorry, the RUN: speed is the engine's mph
    const wobble = s.wobbleT > 0 ? 0.75 : 1;   // a bump's wobble dulls the acceleration
    const mph = s.engine.mph * (s.engine.spinT > 0 ? 0.15 : 1) * wobble;
    const prev = s.distance;
    s.distance += (mph * MPH * dt);
    s.wobbleT = Math.max(0, s.wobbleT - dt);
    // the segment features: chosen before arrival, applied as the car crosses in
    const seg = Math.floor(s.distance / CONFIG.segment);
    const prevSeg = Math.floor(prev / CONFIG.segment);
    if (seg > prevSeg && seg > 0) {
        for (const f of segmentOf(s.seed, seg).features) {
            if (f.lane !== s.lane) continue;
            if (f.kind === 'pad') {
                s.streak = Math.min(STYLE.cap, s.streak + 1);
                s.style += STYLE.pad * s.streak;
                s.engine.mph += CONFIG.padBoost * MPH;
            } else {
                s.streak = 0;
                s.wobbleT = CONFIG.bumpWobble;
                s.engine.mph = Math.max(0, s.engine.mph - CONFIG.bumpCost * MPH);
            }
        }
    }
    // the endings: the finish line, or the redline where the motor died
    if (s.engine.blown) {
        s.engineBlown = true;
        return;
    }
    if (s.distance >= CONFIG.quarter) {
        s.finished = true;
        s.finishEt = s.et;
        s.style += STYLE.finish;
        s.finishStyle = s.style;
    }
}

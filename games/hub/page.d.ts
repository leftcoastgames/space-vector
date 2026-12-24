/**
 * page — the hub page's window-bridge declarations.
 * Produces: the Window additions (solarBooted, solarDebug, svListUrl) and the debug/perf-summary types the smoke test and harnesses read.
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts, the running scene.
 */
import type { ShipState } from './system.js';

/** Debug state fields (smoke + harness probes). */
export interface DebugState {
    x: number;
    y: number;
    speed: number;
    soi: string | null;
    dockedTo: string | null;
    fps: number;
    target: string | null;
    matching: boolean;
    orbiting: string | null;
    stationOpen: boolean;
    stationHint: boolean;
    glyphs: number;
    stationDist: number;
    autopilot: boolean;
    apPhase: 'burn' | 'flip' | 'brake' | 'zero' | 'circularize' | null;
    stationOnScreen: boolean;

    overlayGame: string | null;
    overlayPaused: boolean;}

/** One profiling phase's distribution (solarDebug.perf()). Percentiles are
 * over REAL samples only — `n` is the number of pushes since perfReset. */
export interface PerfSummary {
    n: number;
    mean: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
}

/** The debug handle installed by the hub scene once the ship exists. */
export interface SolarDebug {
    scene(): unknown;
    state(): DebugState;
    ship(): ShipState;
    audio(): string;
    renderer(): string;
    perf(): Record<string, PerfSummary>;
    perfReset(): void;
    board(id: string): string;
}

declare global {
    interface Window {
        solarBooted: boolean;
        // showFatalError / webkitAudioContext: the shared bridge, declared
        // once in ../shared/sv-core.ts
        solarDebug?: SolarDebug;
        svListUrl(): string;
        __svFalling?: boolean;
    }
}

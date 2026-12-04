// Window bridge for index.html (boot fallback) and the title-screen debug
// handle used by the smoke test and the devkit harnesses.

import type { ShipState } from './ship.js';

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

/** The debug handle installed by the hub scene once the ship exists. */
export interface SolarDebug {
    scene(): unknown;
    state(): DebugState;
    ship(): ShipState;
    audio(): string;
    perf(): Record<string, { p50: number; p95: number; p99: number; max: number }>;
    perfReset(): void;
    board(id: string): string;
}

declare global {
    interface Window {
        solarBooted: boolean;
        showFatalError(message: string): void;
        solarDebug?: SolarDebug;
        webkitAudioContext?: typeof AudioContext;
    }
}

// Window bridge for index.html (boot fallback) and the title-screen debug
// handle used by the smoke test and the devkit harnesses.

import type { ShipState } from './ship.js';

/** What window.solarDebug.state() reports (?debug=1 smoke probe). */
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
}

/** The debug handle installed by the hub scene once the ship exists. */
export interface SolarDebug {
    scene(): unknown;
    state(): DebugState;
    ship(): ShipState;
}

declare global {
    interface Window {
        solarBooted: boolean;
        showFatalError(message: string): void;
        solarDebug?: SolarDebug;
        webkitAudioContext?: typeof AudioContext;
    }
}

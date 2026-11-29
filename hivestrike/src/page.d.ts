// Globals provided by the inline <script> in ../index.html (gameLoaded is set
// by the game itself). index.html stays the runtime definition; this file
// only declares its shape for the TypeScript modules.
interface Window {
    /** index.html keeps its fake loading bar going until the game flips this. */
    gameLoaded: boolean;
    /** HUD above the canvas: score, high score, shields, wave, distance (hm), fps, vector lines. */
    updateStats(score: number, high: number, ships: number, wave: number, dist: number, fps: number, lines: number): void;
    /** Shows the full-screen red "FATAL: <message>" overlay. */
    showFatalError(message: string): void;
    /** Debug/telemetry handle the scene assigns in create() (window.__hive = this). */
    __hive: unknown;
    /** Frame-gap entries kept by perfFrame() while the page runs with ?perf=1. */
    __hitchLog: HitchEntry[];
    /** Prefixed AudioContext alias of older Safari; absent from the DOM typings. */
    webkitAudioContext?: typeof AudioContext;
}

/** One entry of window.__hitchLog: time of the frame, gap and simulation cost in ms. */
interface HitchEntry {
    t: number;
    gap: number;
    sim: number;
}

/**
 * page — the Hive Strike page's window-bridge declarations.
 * Produces: the Window additions unique to the Hive Strike page (the HUD callback, the debug handle, the hitch log).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts.
 */
interface Window {
    /** HUD above the canvas: score, high score, shields, wave, distance (hm), fps, vector lines. */
    updateStats(score: number, high: number, ships: number, wave: number, dist: number, fps: number, lines: number): void;
    /** Debug/telemetry handle the scene assigns in create() (window.__hive = this). */
    __hive: unknown;
    /** Frame-gap entries kept by perfFrame() while the page runs with ?perf=1. */
    __hitchLog: HitchEntry[];
}

/** One entry of window.__hitchLog: time of the frame, gap and simulation cost in ms. */
interface HitchEntry {
    t: number;
    gap: number;
    sim: number;
}

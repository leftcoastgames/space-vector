/**
 * page — the Schuss page's window-bridge declarations.
 * Produces: the Window additions unique to the Schuss page (the HUD callback, the scene handle).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts.
 */
interface Window {
    /** HUD above the canvas: distance (m), speed (m/s), the high distance, the seed label and fps. */
    updateStats(dist: number, speed: number, hi: number, seed: string, fps: number): void;
    /** Debug/telemetry handle the scene assigns at boot (window.__schuss = SchussScene). */
    __schuss: unknown;
}

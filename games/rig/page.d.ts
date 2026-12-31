/**
 * page — the RIG page's window-bridge declarations.
 * Produces: the Window additions unique to the RIG page (the HUD callback, the scene handle).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts.
 */
interface Window {
    /** HUD above the canvas: speed (mph), gear, distance (m), style, the seed label and fps. */
    updateStats(mph: number, gear: number, dist: number, style: number, seed: string, fps: number): void;
    /** Debug/telemetry handle the scene assigns at boot (window.__rig = RigScene). */
    __rig: unknown;
}

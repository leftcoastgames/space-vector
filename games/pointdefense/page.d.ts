/**
 * page — the Point Defense page's window-bridge declarations.
 * Produces: the Window interface addition unique to the Point Defense page (the HUD callback).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts.
 */
interface Window {
    /** HUD above the canvas: score, high score, buildings left, wave. */
    updateStats(score: number, high: number, cities: number, wave: number): void;
}

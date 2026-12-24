/**
 * page — the Phix page's window-bridge declarations.
 * Produces: the Window interface additions unique to the Phix page (progress and HUD callbacks).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts.
 */
interface Window {
    /** Width of the loading bar in percent (claimed-area progress). */
    updateProgress(pct: number): void;
    /** HUD above the canvas: score, high score, lives, level. */
    updateStats(score: number, highScore: number, lives: number, level: number): void;
}

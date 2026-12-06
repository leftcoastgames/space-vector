// Globals unique to the Phix page (the shared bridge — gameLoaded,
// showFatalError, svPad — is declared once in ../shared/sv-core.ts, which
// every game folder symlinks in as sv-core.ts).
interface Window {
    /** Width of the loading bar in percent (claimed-area progress). */
    updateProgress(pct: number): void;
    /** HUD above the canvas: score, high score, lives, level. */
    updateStats(score: number, highScore: number, lives: number, level: number): void;
}

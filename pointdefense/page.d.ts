// Globals unique to the Point Defense page (the shared bridge — gameLoaded,
// showFatalError, svPad — is declared once in ../shared/sv-core.ts).
interface Window {
    /** HUD above the canvas: score, high score, buildings left, wave. */
    updateStats(score: number, high: number, cities: number, wave: number): void;
}

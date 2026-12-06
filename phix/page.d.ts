// Globals provided by the inline <script> in ../index.html (gameLoaded is set
// by the game itself). index.html stays the runtime definition; this file
// only declares its shape for the TypeScript modules.
interface Window {
    /** index.html keeps its fake loading bar going until the game flips this. */
    gameLoaded: boolean;
    /** Width of the loading bar in percent (claimed-area progress). */
    updateProgress(pct: number): void;
    /** HUD above the canvas: score, high score, lives, level. */
    updateStats(score: number, highScore: number, lives: number, level: number): void;
    /** Replaces the loading text with "LOAD ERROR: <message>". */
    showFatalError(message: string): void;
    /** On-screen D-pad maintained by index.html's touch controls. */
    svPad?: {
        state(): {
            x: number;
            y: number;
            held(id: string): boolean;
            aim(): { x: number; y: number };
        };
        setVisible(v: boolean): void;
    };
}

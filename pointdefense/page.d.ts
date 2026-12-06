// Globals provided by the inline <script> in ../index.html (gameLoaded is set
// by the game itself). index.html stays the runtime definition; this file
// only declares its shape for the TypeScript modules.
interface Window {
    /** index.html's 10 s watchdog raises the fatal overlay unless the game flips this. */
    gameLoaded: boolean;
    /** HUD above the canvas: score, high score, buildings left, wave. */
    updateStats(score: number, high: number, cities: number, wave: number): void;
    /** Replaces the page with "FATAL: <message>". */
    showFatalError(message: string): void;
    /** Shared pad (sv-embed.js v3): analog joystick, GENESIS buttons, aim. */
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

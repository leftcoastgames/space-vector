// Globals the page and the game share. The inline <script> in ../index.html
// provides gameLoaded (flipped by the game), updateProgress, updateStats,
// showFatalError and touchInput; the scene installs lpScene, setMusicVol and
// setFxVol on window in create() (index.html calls the two setters only once
// they exist). index.html stays the runtime definition; this file only
// declares their shape for the TypeScript modules.
import type { PeriluneScene } from './perilune.js';

declare global {
    interface Window {
        /** index.html keeps its fake loading bar going until the game flips this. */
        gameLoaded: boolean;
        /** Width of the loading bar in percent (missile re-arm state). */
        updateProgress(pct: number): void;
        /** HUD above the canvas: score, high score, ships, wave, distance in metres. */
        updateStats(score: number, highScore: number, lives: number, wave: number, dist: number): void;
        /** Replaces the loading text with "LOAD ERROR: <message>". */
        showFatalError(message: string): void;
        /** Touch driving: left/right are maintained by the scene from tap-and-drag gestures. */
        touchInput: { left: boolean; right: boolean };
        /** Dev hook: the running scene, assigned in create() (used by tools/framecheck.mjs). */
        lpScene: PeriluneScene;
        /** Music volume 0..1. Absent until the scene registers it; index.html calls it only `if (window.setMusicVol)`. */
        setMusicVol?(p: number): void;
        /** Effects volume 0..1. Absent until the scene registers it; index.html calls it only `if (window.setFxVol)`. */
        setFxVol?(p: number): void;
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
}

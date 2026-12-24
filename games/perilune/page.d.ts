/**
 * page — the PeriLune page's window-bridge declarations.
 * Produces: the Window additions unique to PeriLune's page (progress, the HUD callback, touch driving, the dev hook, the volume setters).
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts, the running scene.
 */
import type { PeriluneScene } from './perilune.js';

declare global {
    interface Window {
        /** Width of the loading bar in percent (missile re-arm state). */
        updateProgress(pct: number): void;
        /** HUD above the canvas: score, high score, ships, wave, distance in metres. */
        updateStats(score: number, highScore: number, lives: number, wave: number, dist: number): void;
        /** Touch driving: left/right are maintained by the scene from tap-and-drag gestures. */
        touchInput: { left: boolean; right: boolean };
        /** Dev hook: the running scene, assigned in create() (used by tools/framecheck.mjs). */
        lpScene: PeriluneScene;
        /** Music volume 0..1. Absent until the scene registers it; index.html calls it only `if (window.setMusicVol)`. */
        setMusicVol?(p: number): void;
        /** Effects volume 0..1. Absent until the scene registers it; index.html calls it only `if (window.setFxVol)`. */
        setFxVol?(p: number): void;
    }
}

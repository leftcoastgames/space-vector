/**
 * page — the Platinum Belt page's window-bridge declarations.
 * Produces: the Window additions (the HUD callback, the ?perf=1 hitch log) and the title-screen debug handle types.
 * Consumes: the shared bridge declared once in ../shared/sv-core.ts, the running scene.
 */
import type { CollisteroidsScene } from './collisteroids.js';

/**
 * One window.__hitchLog entry (?perf=1): the frame's clock, real frame gap,
 * top-level sim total, and every nested perf section that took over 0.3ms
 * (added dynamically by section name).
 */
export interface HitchEntry {
    t: number;
    gap: number;
    sim: number;
    [section: string]: number;
}

/** What window.collisteroidsDebug.state() reports. */
export interface DebugState {
    state: string;
    bodies: number;
    gravel: number;
    score: number;
    ore: number;
    fps: number;
}

/** The title-screen debug handle installed by CollisteroidsScene.create(). */
export interface CollisteroidsDebug {
    scene(): CollisteroidsScene;
    state(): DebugState;
    boom(x: number, y: number, p?: number): void;
    stress(n?: number): void;
    fire(): boolean;
}

declare global {
    interface Window {
        // gameLoaded / showFatalError / webkitAudioContext / svPad: the shared
        // bridge, declared once in ../shared/sv-core.ts
        updateStats(score: number, high: number, wave: number, lives: number, ore: number, oreTotal: number): void;
        __hitchLog: HitchEntry[];
        collisteroidsDebug: CollisteroidsDebug;
    }
}

// Global bridge for the regolith page: the functions index.html provides
// (gameLoaded / showFatalError / updateStats) and the debug/testing handles
// the scene installs on window (__rgScene, __rg). Shapes mirror the object
// literals in regolith.ts exactly; regolith.ts imports them to annotate the
// methods of the window.__rg literal.
import type { RegolithScene } from './regolith.js';
import type { RunState } from './run.js';

/** window.__rg.state().lander */
export interface RgLander {
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    spool: number;
    onGround: boolean;
    dead: boolean;
    legYields: number;
    fuelKg: number;
    cargoKg: number;
    massKg: number;
    bingoKg: number | null;
    canBank: boolean | null;
}

/** window.__rg.state() */
export interface RgState {
    gameState: string;
    level: number;
    score: number;
    lastVerdict: number | null;
    elapsedS: number;
    sorties: number;
    highScore: number;
    plume: boolean;
    lander: RgLander | null;
}

/** window.__rg.drill() */
export interface RgDrill {
    engaged: boolean;
    claimId: string | null;
    rate: number;
    heat: number;
    enabled: boolean;
    cargoKg: number | null;
}

/** One radar wavefront in window.__rg.radar(). */
export interface RgWavefront {
    x: number;
    y: number;
    r: number;
}

/** window.__rg.radar() */
export interface RgRadar {
    charges: number;
    recharge: number;
    wavefronts: RgWavefront[];
}

/** Regolith.journalStats() as exposed through the bridge. */
export interface RgJournalStats {
    pages: number;
    columns: number;
}

/** One resolved claim in window.__rg.deposits(). */
export interface RgDeposit {
    id: string;
    type: string;
    cx: number;
    baseKg: number;
    massKg: number;
    halfLifeS: number | null;
    discovered: boolean;
    exposed: boolean;
    dead: boolean;
    erupts: boolean;
}

/** The devkit bridge the scene installs as window.__rg. */
export interface RgBridge {
    version: number;
    scene: RegolithScene;
    state(): RgState;
    drill(): RgDrill;
    journalStats(): RgJournalStats | null;
    radar(): RgRadar | null;
    deposits(x0Opt?: number, x1Opt?: number): RgDeposit[] | null;
    newRun(): RunState;
    terrainHash(): string | null;
}

declare global {
    interface Window {
        // gameLoaded / showFatalError / svPad: the shared bridge, declared
        // once in ../shared/sv-core.ts
        updateStats(score: number, high: number, level: number, sortie: number): void;
        __rgScene: RegolithScene;
        __rg: RgBridge;
    }
}

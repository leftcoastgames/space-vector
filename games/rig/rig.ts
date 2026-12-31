/**
 * rig — the entry scene: the countdown, the fixed-step loop, the strip render and the run lifecycle.
 * Produces: the RigScene (the playable quarter mile: launch, shift, thread, finish or blow) and the svGame handle the embed contract drives.
 * Consumes: config/engine/strip/sim (the pure game), controls.ts (the input), sv-core.ts (the high score), the URL's ?seed= and the shell's HUD bridge.
 */
import { CONFIG, MPH } from './config.js';
import { segmentOf } from './strip.js';
import { initRun, stepRun, type RunState, type RunInput } from './sim.js';
import { Controls } from './controls.js';
import { drawCar } from './car.js';
import { drawTach } from './hud.js';
import { loadHighScore, saveHighScore } from './sv-core.js';

const W = 800;
const H = 600;
const STEP = 1 / 60;   // s: the fixed sim step (the spec's determinism shape)
const ET_KEY = 'rig.et.qmile';   // the quarter's best (the half and the mile join with their strips, M4)

/** Hashes a seed code string (djb2) so ?seed=anything works; empty maps to 1. */
function hashSeed(code: string): number {
    if (!code) return 1;
    let h = 5381;
    for (let i = 0; i < code.length; i++) h = ((h << 5) + h + code.charCodeAt(i)) >>> 0;
    return h >>> 0;
}

/** The URL's ?seed= code (empty: the default strip). */
function initialSeed(): string {
    return new URLSearchParams(location.search).get('seed') ?? '';
}

class RigScene extends Phaser.Scene {
    declare seed: number;
    declare seedLabel: string;
    declare state: RunState;
    declare controls: Controls;
    declare g: Phaser.GameObjects.Graphics;
    declare hi: number;
    declare savedRun: boolean;
    declare acc: number;
    declare fps: number;
    declare lastInput: RunInput;
    declare etText: Phaser.GameObjects.Text;
    declare cardTexts: Phaser.GameObjects.Text[];
    declare card: Phaser.GameObjects.Graphics;

    constructor() {
        super('rig');
    }

    /** Boots the seed, the run, the controls, the canvas art and the text pools; flips the shell's load flag. */
    create(): void {
        window.gameLoaded = true;
        const code = initialSeed();
        this.seedLabel = code || 'daily';
        this.seed = hashSeed(code);
        this.state = initRun(this.seed);
        this.controls = new Controls(this);
        this.g = this.add.graphics();
        this.hi = loadHighScore(ET_KEY);
        this.savedRun = false;
        this.acc = 0;
        this.fps = 0;
        this.lastInput = { throttle: false, shift: 0, laneUp: false, laneDown: false };
        this.etText = this.add.text(W - 120, 16, '', { color: '#00e5ff', fontSize: '22px', fontFamily: 'Courier New, monospace' });
        this.card = this.add.graphics().setVisible(false);
        this.cardTexts = [
            this.add.text(0, 0, '', { color: '#00e5ff', fontSize: '26px', fontStyle: 'bold', fontFamily: 'Courier New, monospace' }),
            this.add.text(0, 0, '', { color: '#ff2d95', fontSize: '17px', fontFamily: 'Courier New, monospace' }),
            this.add.text(0, 0, '', { color: '#9fb4c8', fontSize: '13px', fontFamily: 'Courier New, monospace' }),
        ].map((t) => t.setOrigin(0.5).setVisible(false));
    }

    /** The Phaser frame: accumulates real time into fixed sim steps, renders the strip, bridges the HUD. */
    override update(_time: number, delta: number): void {
        this.fps = Math.round(this.game.loop.actualFps);
        this.acc = Math.min(this.acc + delta / 1000, 0.25);
        while (this.acc >= STEP) {
            const input = this.controls.update();
            this.lastInput = input;
            if ((this.state.finished || this.state.engine.blown) && input.restart) this.restart();
            else stepRun(this.state, input, STEP);
            this.acc -= STEP;
        }
        if ((this.state.finished || this.state.engine.blown) && !this.savedRun) {
            // one-shot per run: the ET ledger and the announcer
            this.savedRun = true;
            const et = this.state.finished ? this.state.finishEt : 0;
            const best = this.state.finished && (this.hi === 0 || et < this.hi);
            if (best) {
                this.hi = et;
                saveHighScore(ET_KEY, this.hi);
            }
            window.svAnnounce?.(this.state.engine.blown
                ? 'Blown engine. Press R to run again.'
                : `Finished the quarter in ${et.toFixed(2)} seconds, style ${this.state.style}. Press R to run again.`);
        }
        this.render();
        this.hud();
    }

    /** A fresh run on the SAME strip (the rerun guarantee: the seed never changes mid-session). */
    private restart(): void {
        this.state = initRun(this.seed);
        this.savedRun = false;
        this.card.setVisible(false);
        this.cardTexts.forEach((t) => t.setVisible(false));
    }

    // ---- the render ----

    /** Screens a world x (meters down the strip): the road scrolls left as the car runs right. */
    private sx(worldX: number): number {
        return W * CONFIG.view.carX + (worldX - this.state.distance) * 2.2;
    }

    /** Screens a lane (0..2): the three depth lanes step down the screen. */
    private sy(lane: number): number {
        return H * 0.62 + lane * CONFIG.view.laneGap;
    }

    /** Draws the whole view: the night, the grid road, the segment features, the car, the tach and the card. */
    private render(): void {
        const g = this.g;
        const s = this.state;
        g.clear();
        // the indigo night
        g.fillStyle(0x14002e, 1);
        g.fillRect(0, 0, W, H);
        // the grid horizon: perspective rails + scrolling rungs
        g.lineStyle(1, 0x2a0a52, 1);
        const horizon = H * 0.34;
        const rung = (s.distance * 2.2) % 56;
        for (let x = 0; x <= W; x += 80) {
            g.lineBetween(x, horizon, (x - W / 2) * 2.4 + W / 2, H);
        }
        for (let y = horizon + 40 - rung; y < H; y += 56) {
            const k = (y - horizon) / (H - horizon);
            g.lineBetween(W / 2 - k * W * 0.9, y, W / 2 + k * W * 0.9, y);
        }
        // the three lanes: near / mid / far rails
        for (let lane = 0; lane < CONFIG.laneCount; lane++) {
            g.lineStyle(1, 0x3d1470, 1);
            g.lineBetween(0, this.sy(lane) - CONFIG.view.laneGap / 2, W, this.sy(lane) - CONFIG.view.laneGap / 2);
        }
        // the segment features in view: pads as chevrons, bumps as dark circles
        const i0 = Math.floor(s.distance / CONFIG.segment) - 1;
        for (let i = i0; i <= i0 + 5; i++) {
            if (i < 0) continue;
            const seg = segmentOf(s.seed, i);
            for (const f of seg.features) {
                const fx = this.sx(i * CONFIG.segment + 25);
                const fy = this.sy(f.lane);
                if (fx < -60 || fx > W + 60) continue;
                if (f.kind === 'pad') {
                    g.lineStyle(3, 0x00e5ff, 0.95);
                    for (let k = 0; k < 3; k++) {
                        const cx = fx + k * 12;
                        g.lineBetween(cx - 8, fy - 8, cx, fy);
                        g.lineBetween(cx, fy, cx - 8, fy + 8);
                    }
                } else {
                    g.fillStyle(0x552244, 1);
                    g.fillCircle(fx, fy + 6, 7);
                    g.lineStyle(1, 0xff2d95, 0.9);
                    g.strokeCircle(fx, fy + 6, 7);
                }
            }
        }
        // the finish line
        const finishX = this.sx(CONFIG.quarter);
        if (finishX > -20 && finishX < W + 20) {
            g.lineStyle(4, 0xffffff, 1);
            g.lineBetween(finishX, H * 0.3, finishX, H);
        }
        // the car on its lane
        drawCar(g, W * CONFIG.view.carX, this.sy(s.lane), this.lastInput.throttle, s.wobbleT, s.engine.blown);
        // the tach centerpiece
        drawTach(g, 96, H - 96, 58, s.engine.rpm, s.engine.heat);
        // the results card
        if (s.finished || s.engine.blown) this.renderCard();
        else this.card.setVisible(false);
    }

    /** The results card: the ET (or the blow), the style ledger and the restart hint. */
    private renderCard(): void {
        const cx = W / 2;
        const cy = H / 2 - 20;
        const distance = Math.floor(this.state.distance);
        this.card.setVisible(true);
        this.card.fillStyle(0x14002e, 0.94);
        this.card.lineStyle(3, 0x00e5ff, 1);
        this.card.strokeRect(cx - 190, cy - 74, 380, 148);
        this.cardTexts[0].setText(this.state.engine.blown ? 'BLOWN ENGINE' : 'QUARTER MILE').setPosition(cx, cy - 40).setVisible(true);
        this.cardTexts[1].setText(this.state.engine.blown
            ? `DNF at ${distance} m`
            : `ET ${this.state.finishEt.toFixed(2)}s  STYLE ${this.state.finishStyle}`).setPosition(cx, cy + 4).setVisible(true);
        this.cardTexts[2].setText('R / RUN - THE SAME STRIP').setPosition(cx, cy + 46).setVisible(true);
    }

    /** Bridges the HUD rows, the ET clock and the announcer. */
    private hud(): void {
        const s = this.state;
        this.etText.setText(s.engine.blown ? 'DNF' : `${s.et.toFixed(2)}s`);
        if (window.updateStats) {
            window.updateStats(Math.round(s.engine.mph / MPH), s.engine.gear, Math.floor(s.distance), s.style, this.seedLabel, this.fps || 0);
        }
    }
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: W,
    height: H,
    backgroundColor: '#14002e',
    scene: RigScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
};

// the contract's game handle (window.svGame): the contract drives scale.refresh() on every relayout
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

// the scene's debug/telemetry handle (the house window.* bridge)
(window as unknown as { __rig?: unknown }).__rig = RigScene;


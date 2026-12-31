/**
 * schuss — the entry scene: the fixed-step loop, the mountain render and the run lifecycle.
 * Produces: the SchussScene (the playable downhill: drop-in, carve, tuck, wipe, results) and the svGame handle the embed contract drives.
 * Consumes: config/sim/mountain (the pure game), controls.ts (the input), sv-core.ts (the high score), the URL's ?seed= and the shell's HUD bridge.
 */
import { CONFIG } from './config.js';
import { bandOf } from './mountain.js';
import { initState, step, type RunState } from './sim.js';
import { Controls } from './controls.js';
import { drawSkier } from './skier.js';
import { loadHighScore, saveHighScore } from './sv-core.js';

const W = 800;
const H = 600;
const STEP = 1 / 60;   // s: the fixed sim step (the spec's determinism shape)
const HI_KEY = 'schussDist';

/** Hashes a seed code string (djb2) so ?seed=anything works; empty maps to 1. */
function hashSeed(code: string): number {
    if (!code) return 1;
    let h = 5381;
    for (let i = 0; i < code.length; i++) h = ((h << 5) + h + code.charCodeAt(i)) >>> 0;
    return h >>> 0;
}

/** The URL's ?seed= code (empty: the default mountain). */
function initialSeed(): string {
    return new URLSearchParams(location.search).get('seed') ?? '';
}

class SchussScene extends Phaser.Scene {
    declare seed: number;
    declare seedLabel: string;
    declare state: RunState;
    declare controls: Controls;
    declare g: Phaser.GameObjects.Graphics;
    declare hi: number;
    declare announced: boolean;
    declare savedRun: boolean;
    declare acc: number;
    declare fps: number;
    declare lastSteer: number;
    declare lastTuck: boolean;
    declare markers: Phaser.GameObjects.Text[];
    declare cardTexts: Phaser.GameObjects.Text[];
    declare card: Phaser.GameObjects.Graphics;

    constructor() {
        super('schuss');
    }

    /** Boots the seed, the state, the controls, the render canvas and the text pools; flips the shell's load flag. */
    create(): void {
        window.gameLoaded = true;
        const code = initialSeed();
        this.seedLabel = code || 'daily';
        this.seed = hashSeed(code);
        this.state = initState();
        this.controls = new Controls(this);
        this.g = this.add.graphics();
        this.hi = loadHighScore(HI_KEY);
        this.announced = false;
        this.savedRun = false;
        this.acc = 0;
        this.fps = 0;
        this.lastSteer = 0;
        this.lastTuck = false;
        this.markers = [0, 1, 2].map(() => this.add.text(0, 0, '', { color: '#5b6f83', fontSize: '11px', fontFamily: 'Courier New, monospace' }));
        this.card = this.add.graphics().setVisible(false);
        this.cardTexts = [
            this.add.text(0, 0, '', { color: '#1c2733', fontSize: '26px', fontStyle: 'bold', fontFamily: 'Courier New, monospace' }),
            this.add.text(0, 0, '', { color: '#1c2733', fontSize: '17px', fontFamily: 'Courier New, monospace' }),
            this.add.text(0, 0, '', { color: '#5b6f83', fontSize: '13px', fontFamily: 'Courier New, monospace' }),
        ].map((t) => t.setOrigin(0.5).setVisible(false));
    }

    /** The Phaser frame: accumulates real time into fixed sim steps, then renders one view and bridges the HUD. */
    override update(_time: number, delta: number): void {
        this.fps = Math.round(this.game.loop.actualFps);
        this.acc = Math.min(this.acc + delta / 1000, 0.25);
        while (this.acc >= STEP) {
            const input = this.controls.update();
            this.lastSteer = input.steer;
            this.lastTuck = input.tuck;
            if (this.state.over && input.restart) this.restart();
            else step(this.state, input, STEP, this.seed);
            this.acc -= STEP;
        }
        if (this.state.over && !this.savedRun) {
            // one-shot per run: the distance ledger and the announcer
            this.savedRun = true;
            const distance = Math.floor(this.state.y);
            this.hi = Math.max(this.hi, distance);
            saveHighScore(HI_KEY, this.hi);
            window.svAnnounce?.(`Run over: ${distance} meters. Press R or AGAIN to ski the same mountain.`);
        }
        this.render();
        this.hud();
    }

    /** Starts a fresh run on the SAME mountain (the rerun guarantee: the seed never changes mid-session). */
    private restart(): void {
        this.state = initState();
        this.announced = false;
        this.savedRun = false;
        this.card.setVisible(false);
        this.cardTexts.forEach((t) => t.setVisible(false));
    }

    /** Screens a world x: the camera pins the skier at center. */
    private sx(worldX: number): number {
        return W / 2 + (worldX - this.state.x) * CONFIG.view.ppm;
    }

    /** Screens a world y: the camera pins the skier on the upper-third line. */
    private sy(worldY: number): number {
        return H * CONFIG.view.skierY + (worldY - this.state.y) * CONFIG.view.ppm;
    }

    // ---- the render ----

    /** Draws the whole view: the slope, the contours, the fog wall, the solids, the markers, the skier, the card. */
    private render(): void {
        const g = this.g;
        const s = this.state;
        const ppm = CONFIG.view.ppm;
        const topY = s.y - (H * CONFIG.view.skierY) / ppm;
        const botY = s.y + (H * (1 - CONFIG.view.skierY)) / ppm;
        g.clear();
        // the slope field
        g.fillStyle(0xeef4f9, 1);
        g.fillRect(0, 0, W, H);
        // the contour lines: blue-gray, wavy, scrolling with the mountain
        const stepM = 9 / ppm;
        g.lineStyle(1, 0xa8bccd, 0.85);
        const first = Math.floor(topY / stepM) * stepM;
        for (let wy = first; wy < botY + stepM; wy += stepM) {
            const ly = this.sy(wy);
            for (let px = 0; px < W; px += 40) {
                const wob = Math.sin(px * 0.045 + wy * 0.9) * 2.2;
                g.lineBetween(px, ly + wob, px + 40, ly + Math.sin((px + 40) * 0.045 + wy * 0.9) * 2.2);
            }
        }
        // the corridor edges: the fog wall (dashed) and the dimmer out-of-bounds
        g.fillStyle(0xe2eaf1, 0.8);
        const leftEdge = this.sx(-CONFIG.corridorHalf);
        const rightEdge = this.sx(CONFIG.corridorHalf);
        if (leftEdge > 0) g.fillRect(0, 0, leftEdge, H);
        if (rightEdge < W) g.fillRect(rightEdge, 0, W - rightEdge, H);
        g.lineStyle(2, 0xb3c4d4, 1);
        for (const ex of [leftEdge, rightEdge]) {
            for (let y = 0; y < H; y += 18) g.lineBetween(ex, y, ex, y + 9);
        }
        // the solids and the markers: every band in view, rolled on demand
        const i0 = Math.floor(topY / CONFIG.bandMeters);
        const i1 = Math.floor(botY / CONFIG.bandMeters);
        let markerI = 0;
        for (let i = i0; i <= i1; i++) {
            const band = bandOf(this.seed, i);
            const y0 = i * CONFIG.bandMeters;
            for (const t of band.trees) {
                const tx = this.sx(t.x);
                const ty = this.sy(y0 + t.y);
                if (tx < -60 || tx > W + 60 || ty < -60 || ty > H + 60) continue;
                this.tree(g, tx, ty, t.h * ppm);
            }
            for (const r of band.rocks) {
                const rx = this.sx(r.x);
                const ry = this.sy(y0 + r.y);
                if (rx < -40 || rx > W + 40 || ry < -40 || ry > H + 40) continue;
                g.fillStyle(0x6a7885, 1);
                g.fillCircle(rx, ry, r.r * ppm);
                g.lineStyle(2, 0x4d5966, 1);
                g.strokeCircle(rx, ry, r.r * ppm);
            }
            // the distance markers: one line + label at every band boundary
            const my = this.sy(y0);
            if (my > 0 && my < H && i > 0 && markerI < this.markers.length) {
                g.lineStyle(1, 0x9fb4c8, 0.9);
                g.lineBetween(0, my, W, my);
                this.markers[markerI].setText(`${i * CONFIG.bandMeters} m`).setPosition(W - 74, my + 3).setVisible(true);
                markerI++;
            }
        }
        for (let i = markerI; i < this.markers.length; i++) this.markers[i].setVisible(false);
        // the skier
        drawSkier(g, W / 2, H * CONFIG.view.skierY, ppm, this.lastSteer, this.lastTuck, s.wiping, s.wipeT);
        // the results card
        if (s.over) this.renderCard();
        else this.card.setVisible(false);
    }

    /** One stacked-triangle pine at screen (tx, ty), hpx tall. */
    private tree(g: Phaser.GameObjects.Graphics, tx: number, ty: number, hpx: number): void {
        const w = hpx * 0.42;
        g.fillStyle(0x2a3b4d, 1);
        g.fillTriangle(tx, ty - hpx, tx - w * 0.7, ty - hpx * 0.45, tx + w * 0.7, ty - hpx * 0.45);
        g.fillTriangle(tx, ty - hpx * 0.72, tx - w, ty - hpx * 0.12, tx + w, ty - hpx * 0.12);
        g.fillTriangle(tx, ty - hpx * 0.5, tx - w * 1.15, ty + 2, tx + w * 1.15, ty + 2);
        g.lineStyle(2, 0x3d2f23, 1);
        g.lineBetween(tx, ty + 2, tx, ty + 7);
    }

    /** The results card: the outcome, the distance against the high line and the restart hint. */
    private renderCard(): void {
        const cx = W / 2;
        const cy = H / 2 - 20;
        const distance = Math.floor(this.state.y);
        const hiNew = distance >= this.hi && distance > 0;
        this.card.setVisible(true);
        this.card.fillStyle(0xf7fafc, 0.94);
        this.card.lineStyle(3, 0x1c2733, 1);
        this.card.strokeRect(cx - 190, cy - 74, 380, 148);
        this.cardTexts[0].setText(this.state.wiping ? 'WIPEOUT' : 'RUN OVER').setPosition(cx, cy - 40).setVisible(true);
        this.cardTexts[1].setText(`${distance} m  ${hiNew ? '(NEW HI)' : `HI ${this.hi} m`}`).setPosition(cx, cy + 4).setVisible(true);
        this.cardTexts[2].setText('R / AGAIN - SKI THE SAME MOUNTAIN').setPosition(cx, cy + 46).setVisible(true);
    }

    /** Bridges the HUD rows and the announcer: distance, speed, the high line, the seed and fps. */
    private hud(): void {
        const s = this.state;
        if (!this.announced && s.wiping) {
            this.announced = true;
            window.svAnnounce?.(`Wipeout at ${Math.floor(s.y)} meters.`);
        }
        if (window.updateStats) {
            window.updateStats(Math.floor(s.y), Math.round(s.speed * 10) / 10, Math.max(this.hi, Math.floor(s.y)), this.seedLabel, this.fps || 0);
        }
    }
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: W,
    height: H,
    backgroundColor: '#dfe9f2',
    scene: SchussScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
};

// the contract's game handle (window.svGame): the contract drives scale.refresh() on every relayout
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

// the scene's debug/telemetry handle (the house window.* bridge)
(window as unknown as { __schuss?: unknown }).__schuss = SchussScene;


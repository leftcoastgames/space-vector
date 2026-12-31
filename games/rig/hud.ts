/**
 * hud — the in-canvas instruments: the tach centerpiece and the ET clock.
 * Produces: drawTach() and drawEtclock() — canvas instruments over the indigo night, the sweet window marked.
 * Consumes: a Phaser Graphics canvas, the engine state and the ET — the instruments read, they never write.
 */
import { CONFIG } from './config.js';

const CYAN = 0x00e5ff;
const PINK = 0xff2d95;
const NIGHT = 0x14002e;

/** Draws the tach: an arc 0..100% with the sweet window (88-96) banded, the needle at the rpm, pink as heat builds. */
export function drawTach(g: Phaser.GameObjects.Graphics, cx: number, cy: number, r: number, rpm: number, heat: number): void {
    const a0 = Math.PI * 0.75;                 // the arc sweeps 225 deg (up over the top)
    const sweep = Math.PI * 1.5;
    // the face
    g.lineStyle(3, NIGHT, 1);
    g.strokeCircle(cx, cy, r + 4);
    g.fillStyle(NIGHT, 0.85);
    g.slice(cx, cy, r + 3, a0 - 0.05, a0 + sweep + 0.05, false);
    g.fillPath();
    // the sweet window: an accent band on the arc from sweetLow to sweetHigh
    const a1 = a0 + sweep * CONFIG.sweetLow;
    const a2 = a0 + sweep * CONFIG.sweetHigh;
    g.lineStyle(6, CYAN, 0.85);
    g.beginPath();
    g.arc(cx, cy, r - 6, a1, a2);
    g.strokePath();
    // the ticks: every 10%
    g.lineStyle(2, CYAN, 0.9);
    for (let k = 0; k <= 10; k++) {
        const a = a0 + (sweep * k) / 10;
        const inner = k % 5 === 0 ? r - 14 : r - 9;
        g.lineBetween(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner, cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
    }
    // the needle: cyan when clean, pink as the heat builds
    const na = a0 + sweep * rpm;
    const col = heat > 0 ? PINK : CYAN;
    g.lineStyle(4, col, 1);
    g.lineBetween(cx, cy, cx + Math.cos(na) * (r - 16), cy + Math.sin(na) * (r - 16));
    g.fillStyle(col, 1);
    g.fillCircle(cx, cy, 5);
    // the heat ring: a thin pink arc outside, growing with the accumulator
    if (heat > 0) {
        g.lineStyle(3, PINK, 0.4 + heat * 0.6);
        g.beginPath();
        g.arc(cx, cy, r + 8, a0, a0 + sweep * heat);
        g.strokePath();
    }
}

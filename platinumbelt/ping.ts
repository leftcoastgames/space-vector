// Collisteroids - Geologist Ping
// Faults and buried platinum are invisible until pinged. The ring sweeps
// outward from the ship, flaring cyan faults and orange platinum; faults
// stay bright at the ping then fade out over FAULT_REVEAL seconds, while
// platinum keeps a faint ghost memory (inherited by fragments).
// The ring is also a broadcast: it keeps going past the field edges.

import type { CollisteroidsScene } from './collisteroids.js';

export const PING = {
    speed: 700,
    maxR: 1200,
    cooldown: 4.0,
    flashTime: 1.25
};

export const FAULT_REVEAL = 30;   // seconds a fault stays visible after a ping

export class PingSystem {
    declare scene: CollisteroidsScene;
    declare r: number;
    declare active: boolean;
    declare cooldown: number;
    declare gfx: Phaser.GameObjects.Graphics;
    // Ring origin: set by tryPing() before `active` can become true, and only
    // read while a ping is active
    declare ox: number;
    declare oy: number;

    constructor(scene: CollisteroidsScene) {
        this.scene = scene;
        this.r = 0;
        this.active = false;
        this.cooldown = 0;
        this.gfx = scene.add.graphics().setDepth(9);
    }

    tryPing(): boolean {
        let scene = this.scene;
        if (this.cooldown > 0 || this.active) return false;
        this.active = true;
        this.r = 0;
        this.cooldown = PING.cooldown;
        // pings only fire with a ship in play (PLAYING state); the original
        // reads the ship without a null check here
        this.ox = scene.ship!.x;
        this.oy = scene.ship!.y;   // same invariant as the line above
        for (let b of scene.bodies) b.pingPassed = false;
        if (scene.snd) scene.snd.ping();
        return true;
    }

    update(dt: number): void {
        if (this.cooldown > 0) this.cooldown -= dt;
        for (let b of this.scene.bodies) {
            if (b.revealT > 0) b.revealT -= dt;
        }
        if (!this.active) return;
        let scene = this.scene;
        this.r += PING.speed * dt;
        for (let b of scene.bodies) {
            if (b.destroyed || b.pingPassed) continue;
            let d = Math.hypot(b.x - this.ox, b.y - this.oy);
            if (this.r >= d - b.boundR) {
                b.pingPassed = true;
                b.revealed = true;
                b.flash = PING.flashTime;
                b.revealT = FAULT_REVEAL;
            }
        }
        if (this.r > PING.maxR) { this.active = false; this.gfx.clear(); return; }
        this.draw();
    }

    draw(): void {
        let g = this.gfx;
        g.clear();
        let a = Math.max(0.55, 1 - this.r / PING.maxR);
        g.lineStyle(2, 0x00ffcc, a * 0.85);
        g.strokeCircle(this.ox, this.oy, this.r);
        g.lineStyle(1, 0x00ffcc, a * 0.4);
        g.strokeCircle(this.ox, this.oy, Math.max(0, this.r - 14));
    }
}

// Per-frame reveal drawing: bright flash right after a ping, faint ghost after.
// Lines paint ON TOP of the rock sprites (revealGfx depth > body depth); bodies
// straddling a wrap seam also draw translated copies so reveals never clip.
// Per-frame reveal drawing: bright flash right after a ping; faults stay
// bright, then fade out over FAULT_REVEAL seconds; platinum keeps a faint
// ghost memory (inherited by fragments). Lines paint ON TOP of the rock
// sprites; bodies straddling a wrap seam also draw translated copies.

export function drawReveals(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics): void {
    gfx.clear();
    for (let b of scene.bodies) {
        if (b.destroyed) continue;
        let showFaults = b.revealT > 0;
        let showPgms = b.revealed || b.flash > 0;
        if (!showFaults && !showPgms) continue;
        // fault brightness: peak at the ping, then a linear fade to zero
        let faultAlpha = b.flash > 0
            ? Math.min(1, b.flash * 1.6)
            : 0.9 * Math.min(1, b.revealT / (FAULT_REVEAL - PING.flashTime));
        let ox = b.x < b.wrapMin + b.boundR ? b.period : (b.x > b.wrapMax - b.boundR ? -b.period : 0);
        let oy = b.y < b.wrapMinY + b.boundR ? b.periodY : (b.y > b.wrapMaxY - b.boundR ? -b.periodY : 0);
        let line = (x1: number, y1: number, x2: number, y2: number, color: number, alpha: number, width: number): void => {
            gfx.lineStyle(width || 1, color, alpha);
            gfx.lineBetween(x1, y1, x2, y2);
            if (ox) gfx.lineBetween(x1 + ox, y1, x2 + ox, y2);
            if (oy) gfx.lineBetween(x1, y1 + oy, x2, y2 + oy);
            if (ox && oy) gfx.lineBetween(x1 + ox, y1 + oy, x2 + ox, y2 + oy);
        };
        let rect = (x: number, y: number, w: number, h: number, color: number, alpha: number, strokeOnly: boolean): void => {
            if (strokeOnly) {
                gfx.lineStyle(1, color, alpha);
                gfx.strokeRect(x, y, w, h);
                if (ox) gfx.strokeRect(x + ox, y, w, h);
                if (oy) gfx.strokeRect(x, y + oy, w, h);
            } else {
                gfx.fillStyle(color, alpha);
                gfx.fillRect(x, y, w, h);
                if (ox) gfx.fillRect(x + ox, y, w, h);
                if (oy) gfx.fillRect(x, y + oy, w, h);
            }
        };
        if (showFaults) {
            let width = b.flash > 0 ? 2 : 1;
            for (let f of b.faults) {
                if (f.failed) continue;
                // one bright cyan line, edge to edge of the rock
                let [p1, p2] = b.faultEdgePoints(f);
                line(p1.x, p1.y, p2.x, p2.y, 0x00ffcc, faultAlpha, width);
            }
        }
        if (!showPgms) continue;
        if (b.flash > 0) b._pgmShown = true;
        let pgmAlpha = b.flash > 0 ? Math.min(1, b.flash * 1.6) : 0.30;
        for (let piece of b.pgms) {
            if (piece.exposed) continue; // exposed pieces get the 4x4 overlay + flare
            for (let c of piece.cells) {
                let w = b.l2w(c.x, c.y);
                rect(w.x - 2, w.y - 2, 4, 4, 0xff8800, pgmAlpha, false);
                if (b.flash > 0) rect(w.x - 3, w.y - 3, 6, 6, 0xff8800, pgmAlpha * 0.45, true);
            }
        }
    }
}

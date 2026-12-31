/**
 * mountain — the deterministic mountain: any band regenerates on demand from the seed.
 * Produces: Band/Tree/Rock, bandOf(seed, index) (pure, no lookahead storage — the ghost/rerun guarantee) and hitsSolid for the wipe test.
 * Consumes: sv-core.ts (mulberry32) and config.ts (the ramp and the densities).
 */
import { mulberry32 } from './sv-core.js';
import { CONFIG, difficulty } from './config.js';

/** One solid tree: corridor meters across, band-local meters down, height in meters. */
export interface Tree { x: number; y: number; h: number; }

/** One solid rock: corridor meters across, band-local meters down, radius in meters. */
export interface Rock { x: number; y: number; r: number; }

/** One generation band's solids: trees and rocks, band-local y in [0, bandMeters). */
export interface Band { trees: Tree[]; rocks: Rock[]; }

/** Rolls any band on demand: density ramps with difficulty, the layout is pure from (seed, index). */
export function bandOf(seed: number, index: number): Band {
    const rng = mulberry32(((seed ^ 0x5bf03635) + Math.imul(index + 1, 0x9e3779b9)) >>> 0);
    const d = difficulty(index * CONFIG.bandMeters);
    const band: Band = { trees: [], rocks: [] };
    const trees = Math.round(5 + d * 16);
    for (let i = 0; i < trees; i++) {
        band.trees.push({ x: (rng() * 2 - 1) * CONFIG.corridorHalf, y: rng() * CONFIG.bandMeters, h: 2.4 + rng() * 3.2 });
    }
    const rocks = Math.round(d * 9);
    for (let i = 0; i < rocks; i++) {
        band.rocks.push({ x: (rng() * 2 - 1) * CONFIG.corridorHalf, y: rng() * CONFIG.bandMeters, r: 0.9 + rng() * 1.5 });
    }
    return band;
}

/** Whether a skier point hits a band's solids (a trunk is ~0.35 m; a rock is its radius), sy in absolute meters. */
export function hitsSolid(band: Band, bandIndex: number, sx: number, sy: number, radius: number): boolean {
    const y0 = bandIndex * CONFIG.bandMeters;
    for (const t of band.trees) {
        const dx = sx - t.x;
        const dy = sy - (y0 + t.y);
        const rr = radius + 0.35;
        if (dx * dx + dy * dy < rr * rr) return true;
    }
    for (const r of band.rocks) {
        const dx = sx - r.x;
        const dy = sy - (y0 + r.y);
        const rr = radius + r.r;
        if (dx * dx + dy * dy < rr * rr) return true;
    }
    return false;
}

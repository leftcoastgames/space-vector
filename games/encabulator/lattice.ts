/**
 * lattice — the puzzle engine: a tiny deterministic net plus the day's target search.
 * Produces: the pure engine (buildLattice, evaluate, searchTarget, the amulite squash, the UTC day/orbit keys) and the tables (DIALS, CHANNELS, DETENTS, BINS).
 * Consumes: sv-core.ts (mulberry32) and nothing environmental — no DOM, no storage, no wall clock (tools/encabtest.mjs runs this exact module).
 */

import { mulberry32 } from './sv-core.js';

/** The four dials - the lattice's inputs - in panel order. */
export const DIALS = ['deplen', 'girdle', 'wane', 'trim'] as const;
export type DialName = (typeof DIALS)[number];

/** The four output channels - the needles - in meter order. */
export const CHANNELS = ['gram', 'trem', 'faf', 'eign'] as const;
export type ChannelName = (typeof CHANNELS)[number];

/** The hidden layer, named in the manual. */
export const HIDDEN = ['amul', 'marz', 'side', 'depl'] as const;
export type HiddenName = (typeof HIDDEN)[number];

/** Apprentice tier: hex detents and hex bins. */
export const DETENTS = 16;
export const BINS = 16;
export const DIAL_COUNT = 4;
export const CHANNEL_COUNT = 4;
export const HIDDEN_COUNT = 4;

/** The day's target must be solvable by at least this many dial settings. */
export const MIN_PREIMAGES = 64;
/** The best-centered preimage must sit at least this far from a bin edge. */
export const MIN_MARGIN = 0.18;
/** Characters the output string is built from (hex, lower case). */
const HEX = '0123456789abcdef';

/** The lattice's weights: [hidden][dial] in, [channel][hidden] out. */
export interface LatticeWeights {
    /** Input weights: w1[hidden][dial]. */
    w1: number[][];
    /** Input biases: b1[hidden]. */
    b1: number[];
    /** Output weights: w2[channel][hidden]. */
    w2: number[][];
    /** Output biases: b2[channel]. */
    b2: number[];
}

/** A built lattice: the day's weights plus its searched target. */
export interface Lattice {
    /** 'daily:YYYYMMDD' or 'seed:CODE' - the key this lattice derives from. */
    seedKey: string;
    weights: LatticeWeights;
    /** The day's target: one hex character per channel. */
    target: string;
    /** How many dial settings produce the target (the difficulty knob). */
    preimages: number;
    /** Bin-edge margin of the best-centered preimage, in bin units (0..0.5). */
    margin: number;
}

/** One probe: the dials pushed through the lattice. */
export interface Probe {
    /** The dial settings that were evaluated, 0..DETENTS-1 each. */
    dials: number[];
    /** Per-channel activations, 0..1 - the needle positions. */
    activations: number[];
    /** The quantized output: one hex character per channel. */
    output: string;
    /** The target's digits, parsed once for the caller's convenience. */
    targetDigits: number[];
    /** True when the channel's digit equals its target digit. */
    inBin: boolean[];
    /** Coarse 0..100 alignment signal - the side-fumble index. */
    sideFumble: number;
    /** True when output === target - the fold condition. */
    folded: boolean;
}

/** A candidate target string during the search. */
interface Candidate {
    output: string;
    count: number;
    margin: number;
}

/** The amulite resonance curve: a smooth saturating squash whose plateaus make the wide basins. */
export function amulite(t: number): number {
    return 0.5 * (1 + Math.tanh(t));
}

/** FNV-1a 32-bit over a string: the seed key -> PRNG seed step. */
export function seedKeyHash(key: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** 'YYYYMMDD' in UTC - the daily fold's canonical day key. */
export function dayKeyUTC(now: Date): string {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
}

/** The station's orbit index 0..47: the 30-minute orbit the sky readout breathes on. */
export function orbitOfDayUTC(now: Date): number {
    const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
    return Math.floor(mins / 30);
}

/** The seeded weights: dominated own/cross gains sized for ~4-detent basins, every unit centered at mid-dial. */
function buildWeights(rng: () => number): LatticeWeights {
    const w1: number[][] = [];
    const b1: number[] = [];
    for (let j = 0; j < HIDDEN_COUNT; j++) {
        const row: number[] = [];
        for (let i = 0; i < DIAL_COUNT; i++) {
            if (i === j) {
                row.push(0.80 + 0.20 * rng());
            } else {
                row.push((rng() < 0.5 ? -1 : 1) * (0.02 + 0.03 * rng()));
            }
        }
        w1.push(row);
        // center the own contribution at mid-dial; cross terms average out
        b1.push(-0.5 * row[j] + (rng() - 0.5) * 0.08);
    }
    const w2: number[][] = [];
    const b2: number[] = [];
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        const row: number[] = [];
        for (let j = 0; j < HIDDEN_COUNT; j++) {
            if (j === k) {
                row.push(1.0 + 0.2 * rng());
            } else {
                row.push((rng() < 0.5 ? -1 : 1) * (0.02 + 0.04 * rng()));
            }
        }
        w2.push(row);
        // center the channel at mid-dials: every hidden unit sits at 0.5 there
        let sum = 0;
        for (let j = 0; j < HIDDEN_COUNT; j++) sum += row[j];
        b2.push(-0.5 * sum + (rng() - 0.5) * 0.06);
    }
    return { w1, b1, w2, b2 };
}

/** The hidden layer's activations for a normalized input vector. */
function hiddenActivations(weights: LatticeWeights, x: number[]): number[] {
    const h: number[] = [];
    for (let j = 0; j < HIDDEN_COUNT; j++) {
        let t = weights.b1[j];
        for (let i = 0; i < DIAL_COUNT; i++) t += weights.w1[j][i] * x[i];
        h.push(amulite(t));
    }
    return h;
}

/** Per-channel activations (0..1) for a normalized input vector. */
function channelActivations(weights: LatticeWeights, x: number[]): number[] {
    const h = hiddenActivations(weights, x);
    const a: number[] = [];
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        let t = weights.b2[k];
        for (let j = 0; j < HIDDEN_COUNT; j++) t += weights.w2[k][j] * h[j];
        a.push(amulite(t));
    }
    return a;
}

/** Quantizes one activation to its bin: 0..BINS-1. */
export function quantize(activation: number): number {
    const q = Math.floor(activation * BINS);
    return q < 0 ? 0 : (q >= BINS ? BINS - 1 : q);
}

/** The output string for a set of channel activations. */
function outputString(activations: number[]): string {
    let s = '';
    for (let k = 0; k < CHANNEL_COUNT; k++) s += HEX.charAt(quantize(activations[k]));
    return s;
}

/** The dial setting's preimage margin in bins: 0 on an edge, 0.5 dead center (the basin shape). */
function preimageMargin(activations: number[]): number {
    let m = 0.5;
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        const frac = activations[k] * BINS - Math.floor(activations[k] * BINS);
        m = Math.min(m, frac, 1 - frac);
    }
    return m;
}

/** The day's target: well-centered candidates with enough preimages first, else the most-preimaged string. */
export function searchTarget(weights: LatticeWeights): Candidate {
    const byOutput = new Map<string, Candidate>();
    const total = Math.pow(DETENTS, DIAL_COUNT);
    const x: number[] = [0, 0, 0, 0];
    const digits: number[] = [0, 0, 0, 0];
    for (let n = 0; n < total; n++) {
        let rest = n;
        for (let i = 0; i < DIAL_COUNT; i++) {
            digits[i] = rest % DETENTS;
            rest = (rest - digits[i]) / DETENTS;
        }
        for (let i = 0; i < DIAL_COUNT; i++) x[i] = digits[i] / (DETENTS - 1);
        const activations = channelActivations(weights, x);
        const out = outputString(activations);
        const margin = preimageMargin(activations);
        const c = byOutput.get(out);
        if (c === undefined) {
            byOutput.set(out, { output: out, count: 1, margin });
        } else {
            c.count++;
            if (margin > c.margin) c.margin = margin;
        }
    }
    let best: Candidate | null = null;
    for (const c of byOutput.values()) {
        if (c.count < MIN_PREIMAGES || c.margin < MIN_MARGIN) continue;
        if (best === null || c.margin > best.margin ||
            (c.margin === best.margin && (c.count > best.count ||
                (c.count === best.count && c.output < best.output)))) {
            best = c;
        }
    }
    if (best !== null) return best;
    let fallback: Candidate = { output: '0000', count: -1, margin: 0 };
    for (const c of byOutput.values()) {
        if (c.count > fallback.count) fallback = c;
    }
    return fallback;
}

/** Builds the lattice for a seed key: weights from the seed, the target from the preimage search. */
export function buildLattice(seedKey: string): Lattice {
    const rng = mulberry32(seedKeyHash(seedKey) ^ 0x9e3779b9);
    const weights = buildWeights(rng);
    const found = searchTarget(weights);
    return {
        seedKey,
        weights,
        target: found.output,
        preimages: found.count,
        margin: found.margin,
    };
}

/** Parses a target string into per-channel digits. */
export function targetDigits(target: string): number[] {
    const digits: number[] = [];
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        const d = parseInt(target.charAt(k), 16);
        digits.push(Number.isNaN(d) ? 0 : d);
    }
    return digits;
}

/** Probes the lattice with dials: activations, the output string, in-bin flags, side-fumble and the verdict. */
export function evaluate(lattice: Lattice, dials: number[]): Probe {
    const x: number[] = [];
    for (let i = 0; i < DIAL_COUNT; i++) {
        const d = dials[i];
        x.push(d <= 0 ? 0 : (d >= DETENTS - 1 ? 1 : d / (DETENTS - 1)));
    }
    const activations = channelActivations(lattice.weights, x);
    const output = outputString(activations);
    const td = targetDigits(lattice.target);
    const inBin: boolean[] = [];
    let dist = 0;
    for (let k = 0; k < CHANNEL_COUNT; k++) {
        inBin.push(output.charAt(k) === lattice.target.charAt(k));
        dist += Math.abs(activations[k] * BINS - (td[k] + 0.5));
    }
    const meanBins = dist / CHANNEL_COUNT;
    const sideFumble = Math.max(0, Math.min(100, Math.round(100 - meanBins * 25)));
    return {
        dials: dials.slice(),
        activations,
        output,
        targetDigits: td,
        inBin,
        sideFumble,
        folded: output === lattice.target,
    };
}

/** The target's preimage count (the test asserts a real basin, not a fallback). */
export function preimagesOf(lattice: Lattice): number {
    return lattice.preimages;
}

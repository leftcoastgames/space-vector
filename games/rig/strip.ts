/**
 * strip — the deterministic strip: 50 m segments rolled from the seed.
 * Produces: Segment/Feature, segmentOf(seed, index) — pure, with the fairness rule (the fork never closes every lane).
 * Consumes: sv-core.ts (mulberry32) and config.ts (the lane count and the ramp).
 */
import { mulberry32 } from './sv-core.js';
import { CONFIG } from './config.js';

export type FeatureKind = 'pad' | 'bump';

/** One road feature: the lane (0 near, 1 mid, 2 far) and its kind. */
export interface Feature { lane: number; kind: FeatureKind; }

/** One 50 m segment's features, chosen before the car arrives. */
export interface Segment { index: number; features: Feature[]; }

/** Rolls any segment on demand: hazards ramp with distance, and one lane always stays clean (the fairness rule). */
export function segmentOf(seed: number, index: number): Segment {
    const rng = mulberry32(((seed ^ 0x1b873593) + Math.imul(index + 1, 0x85ebca6b)) >>> 0);
    const seg: Segment = { index, features: [] };
    if (index === 0) return seg;   // the launch segment is clean: the holeshot owns it
    const d = Math.min(1, (index * CONFIG.segment) / CONFIG.quarter);
    const roll = rng();
    const laneA = Math.floor(rng() * CONFIG.laneCount);
    const laneB = (laneA + 1 + Math.floor(rng() * (CONFIG.laneCount - 1))) % CONFIG.laneCount;
    if (roll < 0.22 - d * 0.08) return seg;   // the clean breathers thin out down the strip
    if (roll < 0.62) {
        seg.features.push({ lane: laneA, kind: 'bump' });
    } else if (roll < 0.85) {
        // THE FORK: bumps across two lanes, the pad in the third — pass or boost
        seg.features.push({ lane: laneA, kind: 'bump' }, { lane: laneB, kind: 'bump' }, { lane: CONFIG.laneCount - laneA - laneB, kind: 'pad' });
    } else {
        seg.features.push({ lane: laneA, kind: 'pad' });
    }
    return seg;
}

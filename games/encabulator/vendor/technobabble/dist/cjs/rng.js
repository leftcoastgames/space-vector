"use strict";
// src/rng.ts — deterministic 32-bit RNG core, lexicon container and shared types.
// Zero dependencies, no Math.random: mulberry32 seeded by FNV-1a of the seed string.
// Uses only Math.imul / >>>, which are spec-fixed, so output is identical on every
// JS engine and platform — the "SMALL language model" contract.
Object.defineProperty(exports, "__esModule", { value: true });
exports.Lexicon = exports.Rng = void 0;
exports.fnv1a32 = fnv1a32;
/** FNV-1a 32-bit hash of a string (proper UTF-8 encoding), stable everywhere. */
function fnv1a32(str) {
    let h = 0x811c9dc5;
    for (const ch of str) {
        const cp = ch.codePointAt(0);
        if (cp < 0x80) {
            h ^= cp;
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        else if (cp < 0x800) {
            for (const b of [0xc0 | (cp >> 6), 0x80 | (cp & 63)]) {
                h ^= b;
                h = Math.imul(h, 0x01000193) >>> 0;
            }
        }
        else if (cp < 0x10000) {
            for (const b of [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)]) {
                h ^= b;
                h = Math.imul(h, 0x01000193) >>> 0;
            }
        }
        else {
            for (const b of [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)]) {
                h ^= b;
                h = Math.imul(h, 0x01000193) >>> 0;
            }
        }
    }
    return h >>> 0;
}
/** mulberry32 PRNG wrapper — deterministic across engines/platforms. */
class Rng {
    constructor(seed) { this.s = (seed >>> 0) || 1; }
    static fromSeed(str) { return new Rng(fnv1a32(str)); }
    /** float in [0,1) */
    next() {
        this.s = (this.s + 0x6d2b79f5) >>> 0;
        let t = this.s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    /** integer in [min,max] inclusive */
    int(min, max) { return min + Math.floor(this.next() * (max - min + 1)); }
    /** float in [min,max] rounded to `dec` decimals */
    float(min, max, dec = 2) {
        return +(min + this.next() * (max - min)).toFixed(dec);
    }
    chance(p) { return this.next() < p; }
    pick(arr) { return arr[Math.floor(this.next() * arr.length)]; }
    /** n distinct picks without replacement */
    pickDistinct(arr, n) {
        const pool = arr.slice();
        const out = [];
        while (out.length < n && pool.length)
            out.push(pool.splice(Math.floor(this.next() * pool.length), 1)[0]);
        return out;
    }
    /** weighted pick (weights aligned with items) */
    weighted(items, weights) {
        let total = 0;
        for (const w of weights)
            total += w;
        let r = this.next() * total;
        for (let i = 0; i < items.length; i++) {
            r -= weights[i];
            if (r <= 0)
                return items[i];
        }
        return items[items.length - 1];
    }
}
exports.Rng = Rng;
const POS_PRIORITY = ['material', 'compound', 'prefix', 'noun', 'noun-pl', 'adj', 'verb', 'adv'];
/** POS-tagged lexicon with flavor sub-pools and a reverse word→POS index. */
class Lexicon {
    constructor(data) {
        this.byPos = new Map();
        this.byPosFlavor = new Map(); // "pos|flavor"
        this.reverse = new Map();
        let count = 0;
        const seen = new Set();
        for (const pos of POS_PRIORITY) {
            const union = [];
            for (const flavor of Object.keys(data[pos] ?? {})) {
                const terms = data[pos][flavor].filter(t => {
                    const k = t.toLowerCase();
                    if (seen.has(k))
                        return false;
                    seen.add(k);
                    return true;
                });
                if (terms.length)
                    this.byPosFlavor.set(pos + '|' + flavor, terms.slice().sort());
                for (const t of terms) {
                    if (!union.includes(t))
                        union.push(t);
                    const rk = t.toLowerCase();
                    if (!this.reverse.has(rk))
                        this.reverse.set(rk, pos);
                    count++;
                }
            }
            if (union.length)
                this.byPos.set(pos, union.slice().sort());
        }
        this.total = count;
    }
    /** pool for pos+flavor; falls back to the union pool when the flavored pool is thin */
    pool(pos, flavor) {
        if (flavor !== 'all') {
            const p = this.byPosFlavor.get(pos + '|' + flavor);
            if (p && p.length >= 5)
                return p;
        }
        return this.byPos.get(pos) ?? [];
    }
    /** union pool across flavors */
    union(pos) { return this.byPos.get(pos) ?? []; }
    /** primary POS of a word (case-insensitive), or undefined */
    posOf(word) {
        const bare = word.toLowerCase().replace(/[^a-z' -]/g, '');
        return this.reverse.get(bare);
    }
    byFlavorCounts() {
        const out = {};
        for (const key of this.byPosFlavor.keys()) {
            const [, f] = key.split('|');
            out[f] = (out[f] ?? 0) + this.byPosFlavor.get(key).length;
        }
        return out;
    }
}
exports.Lexicon = Lexicon;

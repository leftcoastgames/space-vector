// src/rng.ts — deterministic 32-bit RNG core, lexicon container and shared types.
// Zero dependencies, no Math.random: mulberry32 seeded by FNV-1a of the seed string.
// Uses only Math.imul / >>>, which are spec-fixed, so output is identical on every
// JS engine and platform — the "SMALL language model" contract.

export type Pos =
  | 'noun' | 'noun-pl' | 'adj' | 'verb' | 'adv'
  | 'material' | 'compound' | 'prefix';

export type Flavor = 'all' | 'encabulator' | 'startrek' | 'retrotech' | 'scifi';
export type EngineId = 'markov' | 'grammar' | 'hybrid';
export type ModeId = 'sentence' | 'paragraph' | 'datasheet';

export interface LexiconData {
  [pos: string]: { [flavor: string]: string[] };
}
export interface CorpusLine { text: string; source: string }
export interface CorpusData {
  [flavor: string]: CorpusLine[];
}
export interface TemplateLine { f: string; t: string }
export interface BrandLine { name: string; flavor: string }
export interface SpecRow { label: string; unit: string; min: number; max: number; dec: number }

export interface TechnobabbleData {
  lexicon: LexiconData;
  corpus: CorpusData;
  templates: TemplateLine[];
  brands: BrandLine[];
  specs: SpecRow[];
}

/** FNV-1a 32-bit hash of a string (proper UTF-8 encoding), stable everywhere. */
export function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (const ch of str) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x80) { h ^= cp; h = Math.imul(h, 0x01000193) >>> 0; }
    else if (cp < 0x800) {
      for (const b of [0xc0 | (cp >> 6), 0x80 | (cp & 63)]) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    } else if (cp < 0x10000) {
      for (const b of [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)]) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    } else {
      for (const b of [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63)]) { h ^= b; h = Math.imul(h, 0x01000193) >>> 0; }
    }
  }
  return h >>> 0;
}

/** mulberry32 PRNG wrapper — deterministic across engines/platforms. */
export class Rng {
  private s: number;
  constructor(seed: number) { this.s = (seed >>> 0) || 1; }
  static fromSeed(str: string): Rng { return new Rng(fnv1a32(str)); }
  /** float in [0,1) */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** integer in [min,max] inclusive */
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  /** float in [min,max] rounded to `dec` decimals */
  float(min: number, max: number, dec = 2): number {
    return +(min + this.next() * (max - min)).toFixed(dec);
  }
  chance(p: number): boolean { return this.next() < p; }
  pick<T>(arr: readonly T[]): T { return arr[Math.floor(this.next() * arr.length)]; }
  /** n distinct picks without replacement */
  pickDistinct<T>(arr: readonly T[], n: number): T[] {
    const pool = arr.slice();
    const out: T[] = [];
    while (out.length < n && pool.length) out.push(pool.splice(Math.floor(this.next() * pool.length), 1)[0]);
    return out;
  }
  /** weighted pick (weights aligned with items) */
  weighted<T>(items: readonly T[], weights: readonly number[]): T {
    let total = 0;
    for (const w of weights) total += w;
    let r = this.next() * total;
    for (let i = 0; i < items.length; i++) { r -= weights[i]; if (r <= 0) return items[i]; }
    return items[items.length - 1];
  }
}

const POS_PRIORITY: Pos[] = ['material', 'compound', 'prefix', 'noun', 'noun-pl', 'adj', 'verb', 'adv'];

/** POS-tagged lexicon with flavor sub-pools and a reverse word→POS index. */
export class Lexicon {
  private byPos = new Map<Pos, string[]>();
  private byPosFlavor = new Map<string, string[]>(); // "pos|flavor"
  private reverse = new Map<string, Pos>();
  readonly total: number;

  constructor(data: LexiconData) {
    let count = 0;
    const seen = new Set<string>();
    for (const pos of POS_PRIORITY) {
      const union: string[] = [];
      for (const flavor of Object.keys(data[pos] ?? {})) {
        const terms = data[pos][flavor].filter(t => {
          const k = t.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        if (terms.length) this.byPosFlavor.set(pos + '|' + flavor, terms.slice().sort());
        for (const t of terms) {
          if (!union.includes(t)) union.push(t);
          const rk = t.toLowerCase();
          if (!this.reverse.has(rk)) this.reverse.set(rk, pos);
          count++;
        }
      }
      if (union.length) this.byPos.set(pos, union.slice().sort());
    }
    this.total = count;
  }

  /** pool for pos+flavor; falls back to the union pool when the flavored pool is thin */
  pool(pos: Pos, flavor: Flavor): string[] {
    if (flavor !== 'all') {
      const p = this.byPosFlavor.get(pos + '|' + flavor);
      if (p && p.length >= 5) return p;
    }
    return this.byPos.get(pos) ?? [];
  }

  /** union pool across flavors */
  union(pos: Pos): string[] { return this.byPos.get(pos) ?? []; }

  /** primary POS of a word (case-insensitive), or undefined */
  posOf(word: string): Pos | undefined {
    const bare = word.toLowerCase().replace(/[^a-z' -]/g, '');
    return this.reverse.get(bare);
  }

  byFlavorCounts(): { [flavor: string]: number } {
    const out: { [f: string]: number } = {};
    for (const key of this.byPosFlavor.keys()) {
      const [, f] = key.split('|');
      out[f] = (out[f] ?? 0) + (this.byPosFlavor.get(key) as string[]).length;
    }
    return out;
  }
}

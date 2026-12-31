export type Pos = 'noun' | 'noun-pl' | 'adj' | 'verb' | 'adv' | 'material' | 'compound' | 'prefix';
export type Flavor = 'all' | 'encabulator' | 'startrek' | 'retrotech' | 'scifi';
export type EngineId = 'markov' | 'grammar' | 'hybrid';
export type ModeId = 'sentence' | 'paragraph' | 'datasheet';
export interface LexiconData {
    [pos: string]: {
        [flavor: string]: string[];
    };
}
export interface CorpusLine {
    text: string;
    source: string;
}
export interface CorpusData {
    [flavor: string]: CorpusLine[];
}
export interface TemplateLine {
    f: string;
    t: string;
}
export interface BrandLine {
    name: string;
    flavor: string;
}
export interface SpecRow {
    label: string;
    unit: string;
    min: number;
    max: number;
    dec: number;
}
export interface TechnobabbleData {
    lexicon: LexiconData;
    corpus: CorpusData;
    templates: TemplateLine[];
    brands: BrandLine[];
    specs: SpecRow[];
}
/** FNV-1a 32-bit hash of a string (proper UTF-8 encoding), stable everywhere. */
export declare function fnv1a32(str: string): number;
/** mulberry32 PRNG wrapper — deterministic across engines/platforms. */
export declare class Rng {
    private s;
    constructor(seed: number);
    static fromSeed(str: string): Rng;
    /** float in [0,1) */
    next(): number;
    /** integer in [min,max] inclusive */
    int(min: number, max: number): number;
    /** float in [min,max] rounded to `dec` decimals */
    float(min: number, max: number, dec?: number): number;
    chance(p: number): boolean;
    pick<T>(arr: readonly T[]): T;
    /** n distinct picks without replacement */
    pickDistinct<T>(arr: readonly T[], n: number): T[];
    /** weighted pick (weights aligned with items) */
    weighted<T>(items: readonly T[], weights: readonly number[]): T;
}
/** POS-tagged lexicon with flavor sub-pools and a reverse word→POS index. */
export declare class Lexicon {
    private byPos;
    private byPosFlavor;
    private reverse;
    readonly total: number;
    constructor(data: LexiconData);
    /** pool for pos+flavor; falls back to the union pool when the flavored pool is thin */
    pool(pos: Pos, flavor: Flavor): string[];
    /** union pool across flavors */
    union(pos: Pos): string[];
    /** primary POS of a word (case-insensitive), or undefined */
    posOf(word: string): Pos | undefined;
    byFlavorCounts(): {
        [flavor: string]: number;
    };
}

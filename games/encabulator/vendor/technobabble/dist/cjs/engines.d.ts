import { BrandLine, CorpusData, Flavor, Lexicon, Rng, TemplateLine } from './rng';
export interface MarkovOptions {
    flavor?: Flavor;
    subRate?: number;
}
export declare class MarkovEngine {
    private corpus;
    private lex;
    private chains;
    constructor(corpus: CorpusData, lex: Lexicon);
    totalStates(): number;
    private chainFor;
    /** one sentence; deterministic given (rng state, chain, opts) */
    sentence(rng: Rng, opts?: MarkovOptions): string;
    private walk;
    private nextTok;
    /** swap a content word for a same-POS lexicon word with probability subRate */
    private substitute;
}
export interface GrammarOptions {
    flavor?: Flavor;
    depth?: number;
    hybrid?: boolean;
    harvestRate?: number;
}
export type Harvest = {
    [flavor: string]: string[];
};
/** verb morphology with a small irregular table + conservative doubling rule */
export declare function morph(v: string, kind: 'past' | '3s' | 'ger'): string;
/** naive but safe pluralization of the last word of a (multi)word term */
export declare function pluralize(w: string): string;
export declare class GrammarEngine {
    private templates;
    private brands;
    private lex;
    private harvest?;
    private hybridMode;
    private harvestRate;
    constructor(templates: TemplateLine[], brands: BrandLine[], lex: Lexicon, harvest?: Harvest | undefined);
    sentence(rng: Rng, opts?: GrammarOptions): string;
    private fill;
    private slot;
    private pickWord;
    private pickPlural;
    private verbForm;
    private pickBrand;
    /** recursive noun phrase: [det] [adj]* core [of X] [which was V by Y] */
    private np;
}
/**
 * Harvest real noun-phrase chunks from the corpus: maximal runs of content
 * words (adj/noun/plural/compound/material) of length 2-4 that contain a head
 * noun. The hybrid engine grafts these authentic fragments ("hydrocoptic
 * marzelvanes", "annular confinement beam") into grammar templates.
 */
export declare function buildHarvest(corpus: CorpusData, lex: Lexicon): Harvest;

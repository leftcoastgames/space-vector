import { EngineId, Flavor, ModeId, TechnobabbleData } from './rng';
import { VERSION } from './data.generated';
export { VERSION };
export interface GenerateOptions {
    seed: string;
    engine?: EngineId;
    flavor?: Flavor;
    mode?: ModeId;
    sentences?: number;
    subRate?: number;
    depth?: number;
    harvestRate?: number;
    polish?: boolean;
}
export interface Datasheet {
    brand: string;
    model: string;
    tagline: string;
    specs: {
        label: string;
        value: string;
    }[];
    price: string;
    weight: string;
    finish: string;
    warning: string;
}
export interface BabbleResult {
    seed: string;
    engine: EngineId;
    flavor: Flavor;
    mode: ModeId;
    text: string;
    sentences?: string[];
    datasheet?: Datasheet;
    fixes?: string[];
}
export interface GeneratorStats {
    version: string;
    lexiconTerms: number;
    byFlavor: Record<string, number>;
    corpusSentences: number;
    markovStates: number;
    templates: number;
    brands: number;
    specs: number;
}
export declare function createGenerator(data?: TechnobabbleData): {
    generate: (opts: GenerateOptions) => BabbleResult;
    sentence: (opts: GenerateOptions & {
        engine?: EngineId;
        mode?: "sentence";
    }) => BabbleResult;
    paragraph: (opts: GenerateOptions & {
        mode?: "paragraph";
    }) => BabbleResult;
    datasheet: (opts: GenerateOptions & {
        mode?: "datasheet";
    }) => {
        text: string;
        datasheet: Datasheet;
        seed: string;
        engine: EngineId;
        flavor: Flavor;
        fixes: string[];
    };
    stats: () => GeneratorStats;
};
export type Generator = ReturnType<typeof createGenerator>;

// src/generator.ts — public API. createGenerator() wires data + engines together.
// Every result is fully determined by (seed, engine, flavor, mode, tuning options):
// the same inputs always produce byte-identical output on any machine.
import {
  BrandLine, CorpusData, EngineId, Flavor, Lexicon, ModeId, Pos,
  Rng, SpecRow, TemplateLine, TechnobabbleData,
} from './rng';
import { buildHarvest, GrammarEngine, MarkovEngine } from './engines';
import { polish } from './polish';
import { DEFAULT_DATA, VERSION } from './data.generated';

export { VERSION };

export interface GenerateOptions {
  seed: string;
  engine?: EngineId;
  flavor?: Flavor;
  mode?: ModeId;
  sentences?: number;     // paragraph mode: how many sentences
  subRate?: number;       // markov engine: probability of swapping a word for a same-POS lexicon word (0..1, default 0.12)
  depth?: number;         // grammar/hybrid: noun-phrase recursion depth (1..3, default 2)
  harvestRate?: number;   // hybrid engine: share of noun phrases grafted from the real corpus (0..1, default 0.55)
  polish?: boolean;       // grammar-repair pass on/off (default on)
}

export interface Datasheet {
  brand: string;
  model: string;
  tagline: string;
  specs: { label: string; value: string }[];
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
  fixes?: string[];       // what the polish pass repaired, if anything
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

function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII'];
const FINISHES = ['regulation gray', 'almond enamel', 'hammerite', 'oxide red', 'naval bronze', 'wrinkle black'];

export function createGenerator(data: TechnobabbleData = DEFAULT_DATA) {
  const lex = new Lexicon(data.lexicon);
  const markov = new MarkovEngine(data.corpus, lex);
  const grammar = new GrammarEngine(data.templates, data.brands, lex, buildHarvest(data.corpus, lex));

  function oneSentence(engine: EngineId, rng: Rng, flavor: Flavor, opts: GenerateOptions): { text: string; fixes: string[] } {
    let text: string;
    if (engine === 'grammar') {
      text = grammar.sentence(rng, { flavor, depth: opts.depth ?? 2 });
    } else if (engine === 'hybrid') {
      text = grammar.sentence(rng, { flavor, depth: opts.depth ?? 2, hybrid: true, harvestRate: opts.harvestRate });
    } else {
      text = markov.sentence(rng, { flavor, subRate: opts.subRate ?? 0.12 });
    }
    if (opts.polish === false) return { text, fixes: [] };
    const p = polish(text);
    return { text: p.text, fixes: p.fixes };
  }

  function pickWord(pos: Pos, flavor: Flavor, rng: Rng, fallback: string): string {
    const pool = lex.pool(pos, flavor);
    return pool.length ? rng.pick(pool) : fallback;
  }

  function pickModelCore(rng: Rng, flavor: Flavor): string {
    const r = rng.next();
    const comps = lex.pool('compound', flavor);
    if (r < 0.4 && comps.length) return rng.pick(comps);
    const prefixes = lex.pool('prefix', flavor);
    if (r < 0.6 && prefixes.length) {
      return prefixes[rng.int(0, prefixes.length - 1)].replace(/-+$/, '') + '-' + pickWord('noun', flavor, rng, 'unit');
    }
    return pickWord('noun', flavor, rng, 'encabulator');
  }

  function makeSeries(rng: Rng): string {
    const r = rng.next();
    if (r < 0.4) return `Mk. ${ROMAN[rng.int(2, 13)]}`;
    if (r < 0.7) return `Model ${rng.int(100, 9999)}`;
    return `Series ${String.fromCharCode(65 + rng.int(0, 25))}${rng.int(10, 99)}`;
  }

  function makeDatasheet(rng: Rng, flavor: Flavor, doPolish: boolean): { sheet: Datasheet; fixes: string[] } {
    const pool = data.brands.filter(b => b.flavor === flavor || flavor === 'all');
    const brand = (pool.length ? rng.pick(pool) : rng.pick(data.brands)).name;
    const model = `${brand} ${cap(pickModelCore(rng, flavor))} ${makeSeries(rng)}`;
    let tagline = grammar.sentence(rng, { flavor, depth: 2 });
    const rows: SpecRow[] = rng.pickDistinct(data.specs, rng.int(6, 9));
    const specs = rows.map(r => {
      const v = rng.float(r.min, r.max, r.dec);
      let value = `${v} ${r.unit}`;
      if (rng.chance(0.3)) value += ` ± ${Math.max(0.01, Math.abs(v) * 0.05).toFixed(r.dec)} ${r.unit}`;
      return { label: r.label, value };
    });
    const price = '$' + rng.float(19, 9800, 2).toFixed(2);
    const weight = `${rng.int(3, 4800)} lb`;
    const finish = rng.pick(FINISHES);
    let warning = cap(`WARNING: may exhibit ${pickWord('adj', flavor, rng, 'spurious')} `
      + `${pickWord('noun', flavor, rng, 'fumbling')} during ${pickWord('compound', flavor, rng, 'phase overrun')}; `
      + `do not ${pickWord('verb', flavor, rng, 'recalibrate')} without ${pickWord('compound', flavor, rng, 'supervision')}.`);
    const fixes: string[] = [];
    if (doPolish) {
      const pt = polish(tagline);
      tagline = pt.text;
      fixes.push(...pt.fixes);
      const pw = polish(warning);
      warning = pw.text;
      fixes.push(...pw.fixes);
    }
    return { sheet: { brand, model, tagline, specs, price, weight, finish, warning }, fixes };
  }

  function renderDatasheet(ds: Datasheet): string {
    const lines = [
      `MODEL:   ${ds.model}`,
      `FINISH:  ${ds.finish}   WEIGHT: ${ds.weight}`,
      '',
      `"${ds.tagline}"`,
      '',
      'SPECIFICATIONS',
      ...ds.specs.map(s => `  ${s.label}: ${s.value}`),
      '',
      `PRICE: ${ds.price}`,
      ds.warning,
    ];
    return lines.join('\n');
  }

  function generate(opts: GenerateOptions): BabbleResult {
    const seed = opts.seed ?? 'encabulator';
    const engine: EngineId = opts.engine ?? 'markov';
    const flavor: Flavor = opts.flavor ?? 'all';
    const mode: ModeId = opts.mode ?? 'sentence';
    // engines each get their own stream derived from the same seed
    const rng = Rng.fromSeed(`${seed}::${engine}::${flavor}::${mode}`);
    if (mode === 'datasheet') {
      const { sheet, fixes } = makeDatasheet(rng, flavor, opts.polish !== false);
      return { seed, engine, flavor, mode, text: renderDatasheet(sheet), datasheet: sheet, fixes };
    }
    if (mode === 'paragraph') {
      const n = Math.max(1, Math.min(12, opts.sentences ?? 3));
      const sentences: string[] = [];
      const fixes: string[] = [];
      for (let i = 0; i < n; i++) {
        const one = oneSentence(engine, rng, flavor, opts);
        sentences.push(one.text);
        fixes.push(...one.fixes);
      }
      return { seed, engine, flavor, mode, text: sentences.join(' '), sentences, fixes };
    }
    const one = oneSentence(engine, rng, flavor, opts);
    return { seed, engine, flavor, mode, text: one.text, sentences: [one.text], fixes: one.fixes };
  }

  function sentence(opts: GenerateOptions & { engine?: EngineId; mode?: 'sentence' }): BabbleResult {
    return generate({ ...opts, mode: 'sentence' });
  }
  function paragraph(opts: GenerateOptions & { mode?: 'paragraph' }): BabbleResult {
    return generate({ ...opts, mode: 'paragraph' });
  }
  function datasheet(opts: GenerateOptions & { mode?: 'datasheet' }): { text: string; datasheet: Datasheet; seed: string; engine: EngineId; flavor: Flavor; fixes: string[] } {
    const r = generate({ ...opts, mode: 'datasheet' });
    return { text: r.text, datasheet: r.datasheet as Datasheet, seed: r.seed, engine: r.engine, flavor: r.flavor, fixes: r.fixes ?? [] };
  }

  function stats(): GeneratorStats {
    let corpusSentences = 0;
    for (const lines of Object.values(data.corpus)) corpusSentences += lines.length;
    return {
      version: VERSION,
      lexiconTerms: lex.total,
      byFlavor: lex.byFlavorCounts(),
      corpusSentences,
      markovStates: markov.totalStates(),
      templates: data.templates.length,
      brands: data.brands.length,
      specs: data.specs.length,
    };
  }

  return { generate, sentence, paragraph, datasheet, stats };
}

export type Generator = ReturnType<typeof createGenerator>;

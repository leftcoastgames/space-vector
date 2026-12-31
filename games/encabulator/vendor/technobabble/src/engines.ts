// src/engines.ts — the two deterministic generation engines:
//   MarkovEngine  : word-level trigram chain over the mined corpus, with unigram
//                   backoff and seeded lexicon "remix" substitution for novelty.
//   GrammarEngine : slot-filling sentence templates with recursive noun phrases.
// Both draw every random decision from the caller's Rng stream, so a seed fully
// determines the output.
import { BrandLine, CorpusData, Flavor, Lexicon, Pos, Rng, TemplateLine } from './rng';

const EOS = '\u0002';
const START = '\u0001';
const PAIR = '\u0001';
const SUB_POS: Pos[] = ['noun', 'adj', 'verb', 'adv'];

// ---------------------------------------------------------------- Markov ---

interface Chain {
  bigram: Map<string, string[]>;
  bigramW: Map<string, number[]>;
  unigram: Map<string, string[]>;
  unigramW: Map<string, number[]>;
  starts: string[];
  startsW: number[];
  states: number;
}

function splitSentences(text: string): string[] {
  return text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [];
}

function tokenizeSentence(s: string): string[] {
  const toks: string[] = [];
  for (const raw of s.split(' ')) {
    let t = raw.trim().replace(/^["'(]+/, '').replace(/["')]+$/, '');
    if (!t || /[{}]|https?:|www\./.test(t)) continue;
    if (/[.!?]$/.test(t)) {
      const bare = t.replace(/[.!?]+$/, '');
      if (bare) toks.push(bare.toLowerCase());
      toks.push(EOS);
    } else {
      toks.push(t.toLowerCase());
    }
  }
  return toks;
}

function emptyChain(): Chain {
  return { bigram: new Map(), bigramW: new Map(), unigram: new Map(), unigramW: new Map(), starts: [], startsW: [], states: 0 };
}

function addObs(keyMap: Map<string, string[]>, wMap: Map<string, number[]>, key: string, tok: string): void {
  let toks = keyMap.get(key);
  if (!toks) {
    toks = [];
    keyMap.set(key, toks);
    wMap.set(key, []);
  }
  const ws = wMap.get(key) as number[];
  const i = toks.indexOf(tok);
  if (i >= 0) ws[i] += 1;
  else { toks.push(tok); ws.push(1); }
}

export interface MarkovOptions { flavor?: Flavor; subRate?: number }

export class MarkovEngine {
  private chains = new Map<string, Chain>();

  constructor(private corpus: CorpusData, private lex: Lexicon) {}

  totalStates(): number {
    let n = 0;
    for (const f of ['all', 'encabulator', 'startrek', 'retrotech', 'scifi'] as Flavor[]) n += this.chainFor(f).states;
    return n;
  }

  private chainFor(flavor: Flavor): Chain {
    const key = flavor;
    let c = this.chains.get(key);
    if (c) return c;
    c = emptyChain();
    const lines = flavor === 'all'
      ? Object.values(this.corpus).flat()
      : (this.corpus[flavor] ?? []);
    for (const line of lines) {
      for (const s of splitSentences(line.text)) {
        const toks = tokenizeSentence(s);
        const real = toks.filter(t => t !== EOS);
        if (real.length < 4) continue;
        const seq = [START, START, ...toks, EOS];
        for (let i = 2; i < seq.length; i++) {
          const a = seq[i - 2], b = seq[i - 1], t = seq[i];
          addObs(c.bigram, c.bigramW, a + PAIR + b, t);
          addObs(c.unigram, c.unigramW, b, t);
          if (a === START && b === START) addObsStart(c, t);
        }
      }
    }
    c.states = c.bigram.size;
    this.chains.set(key, c);
    return c;
  }

  /** one sentence; deterministic given (rng state, chain, opts) */
  sentence(rng: Rng, opts: MarkovOptions = {}): string {
    const flavor = opts.flavor ?? 'all';
    const subRate = opts.subRate === undefined ? 0.12 : opts.subRate;
    const c = this.chainFor(flavor);
    let toks: string[] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      toks = this.walk(c, rng, attempt < 4 ? subRate : 0);
      if (toks.length >= 5) break;
    }
    return finishSentence(toks);
  }

  private walk(c: Chain, rng: Rng, subRate: number): string[] {
    const out: string[] = [];
    const used = new Set<string>();
    let a = START, b = START, guard = 0;
    while (out.length < 40) {
      const t = this.nextTok(c, a, b, rng, out.length < 6);
      if (t === EOS) { if (++guard > 400) break; continue; }
      out.push(this.substitute(t, rng, subRate, used));
      a = b; b = out[out.length - 1];
    }
    return out;
  }

  private nextTok(c: Chain, a: string, b: string, rng: Rng, allowEOS: boolean): string {
    let toks = c.bigram.get(a + PAIR + b);
    let ws = c.bigramW.get(a + PAIR + b);
    if (!toks) { toks = c.unigram.get(b); ws = c.unigramW.get(b); }
    if (!toks) { toks = c.starts; ws = c.startsW; }
    if (!toks || !toks.length) return EOS;
    let total = 0;
    for (let i = 0; i < toks.length; i++) if (allowEOS || toks[i] !== EOS) total += (ws as number[])[i];
    if (total <= 0) return EOS;
    let r = rng.next() * total;
    for (let i = 0; i < toks.length; i++) {
      if (!allowEOS && toks[i] === EOS) continue;
      r -= (ws as number[])[i];
      if (r <= 0) return toks[i];
    }
    for (let i = 0; i < toks.length; i++) if (allowEOS || toks[i] !== EOS) return toks[i];
    return EOS;
  }

  /** swap a content word for a same-POS lexicon word with probability subRate */
  private substitute(t: string, rng: Rng, subRate: number, used: Set<string>): string {
    if (subRate <= 0 || !rng.chance(subRate)) return t;
    const m = t.match(/^([^,;:]+)([,;:])?$/);
    if (!m) return t;
    const bare = m[1];
    const punct = m[2] ?? '';
    const pos = this.lex.posOf(bare);
    if (!pos || !SUB_POS.includes(pos)) return t;
    const union = this.lex.union(pos);
    const pool = union.filter(w => w !== bare && !used.has(w));
    if (!pool.length) return t;
    const w = rng.pick(pool);
    used.add(w);
    return w + punct;
  }
}

function addObsStart(c: Chain, tok: string): void {
  const i = c.starts.indexOf(tok);
  if (i >= 0) c.startsW[i] += 1;
  else { c.starts.push(tok); c.startsW.push(1); }
}

function finishSentence(toks: string[]): string {
  if (!toks.length) return 'The turbo encabulator is offline.';
  let s = toks.join(' ');
  s = dedupeArticles(s);
  s = s.charAt(0).toUpperCase() + s.slice(1);
  if (!/[.!?]$/.test(s)) s += '.';
  return s;
}

// --------------------------------------------------------------- grammar ---

export interface GrammarOptions { flavor?: Flavor; depth?: number; hybrid?: boolean; harvestRate?: number }
export type Harvest = { [flavor: string]: string[] };

const IRREG: Record<string, string[]> = {
  build: ['built', 'builds', 'building'],
  run: ['ran', 'runs', 'running'],
  feed: ['fed', 'feeds', 'feeding'],
  hold: ['held', 'holds', 'holding'],
  keep: ['kept', 'keeps', 'keeping'],
  set: ['set', 'sets', 'setting'],
  put: ['put', 'puts', 'putting'],
  cut: ['cut', 'cuts', 'cutting'],
  shut: ['shut', 'shuts', 'shutting'],
  begin: ['began', 'begins', 'beginning'],
  draw: ['drew', 'draws', 'drawing'],
  fly: ['flew', 'flies', 'flying'],
  rise: ['rose', 'rises', 'rising'],
  fall: ['fell', 'falls', 'falling'],
  give: ['gave', 'gives', 'giving'],
  take: ['took', 'takes', 'taking'],
  make: ['made', 'makes', 'making'],
  send: ['sent', 'sends', 'sending'],
  spend: ['spent', 'spends', 'spending'],
  bend: ['bent', 'bends', 'bending'],
  find: ['found', 'finds', 'finding'],
  get: ['got', 'gets', 'getting'],
  go: ['went', 'goes', 'going'],
  stand: ['stood', 'stands', 'standing'],
  swing: ['swung', 'swings', 'swinging'],
  wind: ['wound', 'winds', 'winding'],
  lead: ['led', 'leads', 'leading'],
  grind: ['ground', 'grinds', 'grinding'],
  sweep: ['swept', 'sweeps', 'sweeping'],
  overwrite: ['overwrote', 'overwrites', 'overwriting'],
};

const DOUBLERS = /[bcdfgklmnprstvz]$/;
const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII'];

/** verb morphology with a small irregular table + conservative doubling rule */
export function morph(v: string, kind: 'past' | '3s' | 'ger'): string {
  const ir = IRREG[v];
  if (ir) return ir[kind === 'past' ? 0 : kind === '3s' ? 1 : 2];
  if (kind === '3s') {
    if (/(s|x|z|ch|sh)$/.test(v)) return v + 'es';
    if (/[^aeiou]y$/.test(v)) return v.slice(0, -1) + 'ies';
    return v + 's';
  }
  if (kind === 'ger') {
    if (/ie$/.test(v)) return v.slice(0, -2) + 'ying';
    if (/[^aeiou]e$/.test(v)) return v.slice(0, -1) + 'ing';
    if (DOUBLERS.test(v) && /[^aeiouw][aeiou][bcdfgklmnprstvz]$/.test(v)) return v + v.slice(-1) + 'ing';
    return v + 'ing';
  }
  if (/e$/.test(v)) return v + 'd';
  if (/[^aeiou]y$/.test(v)) return v.slice(0, -1) + 'ied';
  if (DOUBLERS.test(v) && /[^aeiouw][aeiou][bcdfgklmnprstvz]$/.test(v)) return v + v.slice(-1) + 'ed';
  return v + 'ed';
}

/** naive but safe pluralization of the last word of a (multi)word term */
export function pluralize(w: string): string {
  const parts = w.split(' ');
  const last = parts[parts.length - 1];
  if (/(s|x|z|ch|sh)$/i.test(last)) parts[parts.length - 1] = last + 'es';
  else if (/[^aeiou]y$/i.test(last)) parts[parts.length - 1] = last.slice(0, -1) + 'ies';
  else parts[parts.length - 1] = last + 's';
  return parts.join(' ');
}

function articleFor(word: string, rng: Rng): string {
  if (rng.chance(0.6)) return 'the';
  const c = (word[0] ?? '').toLowerCase();
  if ('aeio'.includes(c)) return 'an';
  if (/^ul/.test(word)) return 'an'; // "ultra-...", pronounced vowel
  return 'a';
}

/** collapse duplicated articles produced when templates wrap {np} ("the the ...") */
function dedupeArticles(s: string): string {
  return s.replace(/\b(the|a|an)\s+\1\b/gi, '$1');
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export class GrammarEngine {
  private hybridMode = false;
  private harvestRate = 0.55;
  constructor(private templates: TemplateLine[], private brands: BrandLine[], private lex: Lexicon, private harvest?: Harvest) {}

  sentence(rng: Rng, opts: GrammarOptions = {}): string {
    const flavor = opts.flavor ?? 'all';
    const depth = opts.depth === undefined ? 2 : opts.depth;
    this.hybridMode = !!opts.hybrid && !!this.harvest;
    this.harvestRate = opts.harvestRate === undefined ? 0.55 : opts.harvestRate;
    let pool = this.templates.filter(t => t.f === flavor || t.f === 'all');
    if (!pool.length) pool = this.templates;
    let out = '';
    for (let i = 0; i < 8 && !out; i++) {
      const filled = this.fill(rng.pick(pool).t, flavor, rng, depth);
      if (!/\{\w+\}/.test(filled) && filled.split(' ').length >= 5) out = filled;
    }
    if (!out) {
      out = `The ${this.np(rng, flavor, 1)} is ${this.verbForm(rng, flavor, 'past')} by ${this.np(rng, flavor, 1)}.`;
    }
    return out;
  }

  private fill(tpl: string, flavor: Flavor, rng: Rng, depth: number): string {
    return tpl
      .replace(/\{(\w+)\}/g, (_m, slot: string) => this.slot(slot, flavor, rng, depth))
      .replace(/\s+/g, ' ')
      .replace(/\b(the|a|an)\s+\1\b/gi, '$1')
      .replace(/^\s+/, '');
  }

  private slot(slot: string, flavor: Flavor, rng: Rng, depth: number): string {
    switch (slot) {
      case 'np': return this.np(rng, flavor, Math.max(1, depth));
      case 'npPl': return (rng.chance(0.35) ? 'the ' : '') + this.pickPlural(rng, flavor);
      case 'noun': return this.pickWord('noun', flavor, rng, 'unit');
      case 'nounPl': return this.pickPlural(rng, flavor);
      case 'compound': return this.pickWord('compound', flavor, rng, this.pickWord('noun', flavor, rng, 'encabulator'));
      case 'compoundPl': return pluralize(this.pickWord('compound', flavor, rng, 'girdle spring'));
      case 'adj': return this.pickWord('adj', flavor, rng, 'thermal');
      case 'adv': return this.pickWord('adv', flavor, rng, 'precisely');
      case 'verb': return this.pickWord('verb', flavor, rng, 'recalibrate');
      case 'verbPast': return this.verbForm(rng, flavor, 'past');
      case 'verb3s': return this.verbForm(rng, flavor, '3s');
      case 'verbGer': return this.verbForm(rng, flavor, 'ger');
      case 'material': return this.pickWord('material', flavor, rng, 'prefabulated amulite');
      case 'qtyNoun': {
        const n = rng.int(2, 12);
        return `${NUM_WORDS[n]} ${this.pickPlural(rng, flavor)}`;
      }
      case 'brand': return this.pickBrand(flavor, rng);
      case 'num': return String(rng.int(2, 98));
      case 'percent': return `${rng.int(3, 99)}%`;
      default: return `[${slot}]`;
    }
  }

  private pickWord(pos: Pos, flavor: Flavor, rng: Rng, fallback: string): string {
    const pool = this.lex.pool(pos, flavor);
    return pool.length ? rng.pick(pool) : fallback;
  }

  private pickPlural(rng: Rng, flavor: Flavor): string {
    const pl = this.lex.pool('noun-pl', flavor);
    if (pl.length && rng.chance(0.6)) return rng.pick(pl);
    const comp = this.lex.pool('compound', flavor);
    if (comp.length && rng.chance(0.5)) return pluralize(rng.pick(comp));
    return pluralize(this.pickWord('noun', flavor, rng, 'unit'));
  }

  private verbForm(rng: Rng, flavor: Flavor, kind: 'past' | '3s' | 'ger'): string {
    return morph(this.pickWord('verb', flavor, rng, 'recalibrate'), kind);
  }

  private pickBrand(flavor: Flavor, rng: Rng): string {
    const pool = this.brands.filter(b => b.flavor === flavor || flavor === 'all');
    return pool.length ? rng.pick(pool).name : 'the Works';
  }

  /** recursive noun phrase: [det] [adj]* core [of X] [which was V by Y] */
  private np(rng: Rng, flavor: Flavor, depth: number): string {
    // hybrid mode: graft a real noun phrase harvested from the corpus
    if (this.hybridMode && this.harvest && rng.chance(this.harvestRate)) {
      const pool = this.harvest[flavor] ?? this.harvest['all'] ?? [];
      if (pool.length) return rng.pick(pool);
    }
    const parts: string[] = [];
    const bare = rng.chance(0.12);
    let head: string;
    const r = rng.next();
    if (r < 0.42) {
      head = this.pickWord('compound', flavor, rng, this.pickWord('noun', flavor, rng, 'unit'));
    } else if (r < 0.6 && depth > 0) {
      const p = this.pickWord('prefix', flavor, rng, '');
      head = p ? p.replace(/-+$/, '') + '-' + this.pickWord('noun', flavor, rng, 'unit')
               : this.pickWord('noun', flavor, rng, 'unit');
    } else if (r < 0.78) {
      const mod = this.pickWord('noun', flavor, rng, '');
      const comp = this.pickWord('compound', flavor, rng, '');
      head = mod && comp ? `${mod} ${comp}` : (comp || mod || 'unit');
    } else {
      head = this.pickWord('noun', flavor, rng, 'unit');
    }
    if (!bare) parts.push(articleFor(head, rng));
    const nAdj = rng.int(0, depth > 0 ? 2 : 1);
    const seen = new Set<string>();
    for (let i = 0; i < nAdj; i++) {
      const a = this.pickWord('adj', flavor, rng, '');
      if (a && !seen.has(a)) { seen.add(a); parts.push(a); }
    }
    parts.push(head);
    let out = parts.join(' ');
    if (depth > 0 && rng.chance(0.22)) {
      out += ' of ' + (this.pickWord('material', flavor, rng, this.np(rng, flavor, depth - 1)));
    }
    if (depth > 0 && rng.chance(0.1)) {
      out += ` which was ${this.verbForm(rng, flavor, 'past')} by ${this.np(rng, flavor, depth - 1)}`;
    }
    if (depth > 1 && rng.chance(0.08)) {
      out += ` that ${this.verbForm(rng, flavor, '3s')} ${this.np(rng, flavor, depth - 1)}`;
    }
    return out;
  }
}

// ------------------------------------------------------------- harvesting ---

/**
 * Harvest real noun-phrase chunks from the corpus: maximal runs of content
 * words (adj/noun/plural/compound/material) of length 2-4 that contain a head
 * noun. The hybrid engine grafts these authentic fragments ("hydrocoptic
 * marzelvanes", "annular confinement beam") into grammar templates.
 */
export function buildHarvest(corpus: CorpusData, lex: Lexicon): Harvest {
  const sets: { [f: string]: Set<string> } = {};
  const add = (f: string, phrase: string): void => {
    (sets[f] = sets[f] ?? new Set()).add(phrase);
    (sets['all'] = sets['all'] ?? new Set()).add(phrase);
  };
  const CORE: Pos[] = ['adj', 'noun', 'noun-pl', 'compound', 'material'];
  for (const [flavor, lines] of Object.entries(corpus)) {
    for (const line of lines) {
      for (const sent of splitSentences(line.text)) {
        const toks = tokenizeSentence(sent).filter(t => t !== EOS);
        let run: string[] = [];
        const flush = (): void => {
          if (run.length >= 2 && run.length <= 4) {
            const hasHead = run.some(w => {
              const p = lex.posOf(w);
              return p === 'noun' || p === 'compound' || p === 'noun-pl';
            });
            if (hasHead) add(flavor, run.join(' '));
          }
          run = [];
        };
        for (const w of toks) {
          const base = w.replace(/[,;:]$/, '');
          const pos = lex.posOf(base);
          if (pos && CORE.includes(pos)) run.push(base);
          else flush();
        }
        flush();
      }
    }
  }
  const out: Harvest = {};
  for (const [f, set] of Object.entries(sets)) out[f] = [...set].sort();
  return out;
}

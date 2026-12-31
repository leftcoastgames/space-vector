#!/usr/bin/env node
// src/cli.ts — command line interface. Zero dependencies.
// Examples:
//   technobabble --seed malmsteen --engine all --mode sentence
//   technobabble --seed voyager --engine hybrid --mode paragraph --flavor startrek --sentences 4
//   technobabble --mode datasheet --seed xj-900 --flavor scifi
//   echo -e "seed-a\nseed-b" | technobabble --batch --engine markov
import { createGenerator } from './generator';
import { EngineId, Flavor, ModeId } from './rng';

interface Args {
  seed: string;
  engines: EngineId[];
  mode: ModeId;
  flavor: Flavor;
  sentences: number;
  sub: number;
  depth: number;
  harvest: number;
  noPolish: boolean;
  json: boolean;
  batch: boolean;
  help: boolean;
}

const USAGE = `
technobabble — deterministic babble from a small (very small) language model

Options:
  --seed <str>       seed string (default: encabulator). Same seed + settings = same output, always.
  --engine <which>   markov | grammar | hybrid | all | both   (default: all)
                     all/both = markov + grammar + hybrid, side by side
  --mode <which>     sentence | paragraph | datasheet   (default: sentence)
  --flavor <which>   all | encabulator | startrek | retrotech | scifi   (default: all)
  --sentences <n>    paragraph length                   (default: 3)
  --sub <0..1>       markov lexicon-remix probability   (default: 0.12)
  --depth <1..3>     grammar/hybrid noun-phrase depth   (default: 2)
  --harvest <0..1>   hybrid: share of noun phrases grafted from the real corpus (default: 0.55)
  --no-polish        disable the grammar-repair pass (determiner/a-an fixes)
  --json             emit JSON instead of text
  --batch            read one seed per line from stdin
  --help             this screen
`.trim();

function parseArgs(argv: string[]): Args {
  const a: Args = {
    seed: 'encabulator', engines: ['markov', 'grammar', 'hybrid'], mode: 'sentence', flavor: 'all',
    sentences: 3, sub: 0.12, depth: 2, harvest: 0.55, noPolish: false, json: false, batch: false, help: false,
  };
  const num = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const val = () => (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]);
    if (arg === '--help' || arg === '-h') a.help = true;
    else if (arg === '--json') a.json = true;
    else if (arg === '--batch') a.batch = true;
    else if (arg === '--no-polish') a.noPolish = true;
    else if (arg.startsWith('--seed')) a.seed = val() ?? a.seed;
    else if (arg.startsWith('--engine')) {
      const v = val() ?? 'all';
      a.engines = (v === 'both' || v === 'all') ? ['markov', 'grammar', 'hybrid'] : [v as EngineId];
    } else if (arg.startsWith('--mode')) a.mode = (val() ?? 'sentence') as ModeId;
    else if (arg.startsWith('--flavor')) a.flavor = (val() ?? 'all') as Flavor;
    else if (arg.startsWith('--sentences')) a.sentences = num(val(), 3);
    else if (arg.startsWith('--sub')) a.sub = num(val(), 0.12);
    else if (arg.startsWith('--depth')) a.depth = num(val(), 2);
    else if (arg.startsWith('--harvest')) a.harvest = num(val(), 0.55);
    else if (arg === '--') break;
  }
  return a;
}

function emit(results: ReturnType<ReturnType<typeof createGenerator>['generate']>[], json: boolean): void {
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  for (const r of results) {
    const header = `${r.engine} engine | seed "${r.seed}" | ${r.flavor}/${r.mode}`;
    console.log('='.repeat(Math.min(72, header.length + 3)));
    console.log(header);
    console.log('');
    console.log(r.text);
    if (r.fixes && r.fixes.length) console.log(`\n  [polish] ${r.fixes.join(', ')}`);
    console.log('');
  }
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  if (a.help) { console.log(USAGE); return; }
  const g = createGenerator();
  const run = (seed: string) => a.engines.map(engine =>
    g.generate({
      seed, engine, mode: a.mode, flavor: a.flavor, sentences: a.sentences,
      subRate: a.sub, depth: a.depth, harvestRate: a.harvest, polish: !a.noPolish,
    }));
  if (a.batch) {
    const chunks: string[] = [];
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) chunks.push(String(chunk));
    const seeds = chunks.join('').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const seed of seeds) emit(run(seed), a.json);
  } else {
    emit(run(a.seed), a.json);
  }
}

main().catch((e: unknown) => { console.error(e); process.exit(1); });

# technobabble

A **deterministic** technobabble generator in the lineage of the Turbo-Encabulator
(J. H. Quick 1944 → Bud Haggart 1977 → Rockwell "Retro Encabulator" 1997).
No LLM, no neural network — a *small* language model: seeded arithmetic, mined
real-world vocabulary, and two switchable engines so you can compare the babble.

## Two engines, one seed

| Engine | How it works | Character |
|---|---|---|
| `markov` | Word-level trigram chain over a corpus of real technobabble (unigram backoff), plus a seeded "lexicon remix" that swaps content words for same-POS words from the 1,400-term lexicon | quotes-and-mashups; sounds like the sources having a stroke |
| `grammar` | 38 hand-authored slot templates (`{np}`, `{adj}`, `{compound}`…) with recursive noun phrases, a/an agreement, verb morphology | fluent Encabulator-style pastiche; grammatical nonsense |

Both draw every random decision from one 32-bit PRNG (mulberry32, seeded by
FNV-1a of the seed string). `Math.imul`/`>>>` are spec-fixed, so output is
byte-identical on every platform, engine, and century. **Same seed + settings ⇒
same text, forever.**

## Quick start

```bash
npm install
npm run build          # compile data -> tsc -> browser bundle -> preview page -> tests
npm start              # CLI demo: both engines, one seed
```

CLI:

```bash
node dist/cjs/cli.js --seed malmsteen --engine both --mode sentence
node dist/cjs/cli.js --seed voyager --engine grammar --mode paragraph --flavor startrek --sentences 4
node dist/cjs/cli.js --mode datasheet --seed xj-900 --flavor scifi
echo -e "seed-a\nseed-b" | node dist/cjs/cli.js --batch --engine markov
node dist/cjs/cli.js --help
```

Open **preview.html** (also written to `download/technobabble/preview.html` by the build)
for a side-by-side Markov-vs-Grammar playground with sliders.

## Library API (for your puzzle game)

```ts
import { createGenerator } from 'technobabble';

const g = createGenerator();

const r = g.generate({
  seed: 'player-42-puzzle-7',   // any string
  engine: 'markov' | 'grammar',
  mode: 'sentence' | 'paragraph' | 'datasheet',
  flavor: 'all' | 'encabulator' | 'startrek' | 'retrotech' | 'scifi',
  sentences: 3,      // paragraph mode
  subRate: 0.12,     // markov: probability a content word gets remixed from the lexicon
  depth: 2,          // grammar: noun-phrase recursion depth
});
// r.text               plain text (rendered datasheet in datasheet mode)
// r.sentences          individual sentences (paragraph mode)
// r.datasheet          structured { model, tagline, specs[], price, weight, finish, warning }

g.stats();             // lexicon/corpus/model sizes
```

Convenience wrappers: `g.sentence(opts)`, `g.paragraph(opts)`, `g.datasheet(opts)`.

## Data

Everything lives in `data/` and is embedded into the build:

- `data/lexicon.tsv` — 1,413 terms: `pos | flavors | term` (noun, noun-pl, adj, verb, adv, material, compound, prefix)
- `data/lexicon/<pos>.txt` — human-readable per-POS lists, grouped by flavor
- `data/corpus/{encabulator,startrek,retrotech,scifi}.txt` — mined sentences (attribution comments preserved)
- `data/corpus/templates.txt` — grammar engine templates (`flavor|template`)
- `data/lexicon/{brands,specs}.txt` — datasheet garnish

Re-mining / editing: change the research notes in `scripts/research/*.md` or the
data files, then `npm run build` (or just `npm run compile-data && node tools/embed-data.mjs`).

## Project layout

```
src/rng.ts          PRNG + lexicon container + types
src/engines.ts      MarkovEngine, GrammarEngine, morphology
src/generator.ts    createGenerator() public API + datasheet composer
src/cli.ts          CLI (bin: technobabble)
src/browser.ts      window.Technobabble bundle entry
tools/              data compiler, embedder, preview builder, build-all.sh
test/               determinism test (the contract)
```

// test/determinism.test.mjs — the contract: same seed + settings => byte-identical output.
import assert from 'node:assert';
import { execSync } from 'node:child_process';
import { createGenerator } from '../dist/cjs/index.js';

const g = createGenerator();
const s = g.stats();
console.log('stats:', JSON.stringify(s));
assert.ok(s.lexiconTerms >= 500, 'lexicon must have 500+ terms, got ' + s.lexiconTerms);
assert.ok(s.corpusSentences >= 80, 'corpus too small');

for (const engine of ['markov', 'grammar', 'hybrid']) {
  for (const mode of ['sentence', 'paragraph', 'datasheet']) {
    for (const flavor of ['all', 'encabulator', 'startrek', 'retrotech', 'scifi']) {
      const a = g.generate({ seed: 'malmsteen', engine, mode, flavor });
      const b = g.generate({ seed: 'malmsteen', engine, mode, flavor });
      assert.equal(a.text, b.text, `reproducibility failed: ${engine}/${mode}/${flavor}`);
      assert.ok(a.text.length > 20, `${engine}/${mode}/${flavor} output too short: "${a.text}"`);
    }
  }
}

const a = g.generate({ seed: 'alpha', engine: 'markov' });
const b = g.generate({ seed: 'beta', engine: 'markov' });
assert.notEqual(a.text, b.text, 'different seeds must differ (usually)');

// datasheets carry structured data for the puzzle game
const ds = g.generate({ seed: 'xj-900', engine: 'grammar', mode: 'datasheet' });
assert.ok(ds.datasheet && ds.datasheet.specs.length >= 6, 'datasheet must include 6+ specs');

// CLI reproducibility
const out1 = execSync('node dist/cjs/cli.js --seed retro --engine both --mode sentence').toString();
const out2 = execSync('node dist/cjs/cli.js --seed retro --engine both --mode sentence').toString();
assert.equal(out1, out2, 'CLI output must be reproducible');
assert.ok(out1.includes('markov engine') && out1.includes('grammar engine') && out1.includes('hybrid engine'), 'CLI all-engine mode');

// polish pass: repairs the "turn the an encabulator" class of errors
const { polish, lint } = await import('../dist/cjs/index.js');
assert.equal(polish('turn the an encabulator').text, 'Turn an encabulator.');
assert.equal(polish('the the plate voltage').text, 'The plate voltage.');
assert.equal(polish('a ultra-antideuterium unit').text, 'An ultra-antideuterium unit.');
assert.ok(lint('turn the an encabulator').includes('removed doubled determiner'), 'lint reports determiner fix');

console.log('OK — determinism tests passed');

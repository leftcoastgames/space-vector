"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VERSION = void 0;
exports.createGenerator = createGenerator;
// src/generator.ts — public API. createGenerator() wires data + engines together.
// Every result is fully determined by (seed, engine, flavor, mode, tuning options):
// the same inputs always produce byte-identical output on any machine.
const rng_1 = require("./rng");
const engines_1 = require("./engines");
const polish_1 = require("./polish");
const data_generated_1 = require("./data.generated");
Object.defineProperty(exports, "VERSION", { enumerable: true, get: function () { return data_generated_1.VERSION; } });
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII'];
const FINISHES = ['regulation gray', 'almond enamel', 'hammerite', 'oxide red', 'naval bronze', 'wrinkle black'];
function createGenerator(data = data_generated_1.DEFAULT_DATA) {
    const lex = new rng_1.Lexicon(data.lexicon);
    const markov = new engines_1.MarkovEngine(data.corpus, lex);
    const grammar = new engines_1.GrammarEngine(data.templates, data.brands, lex, (0, engines_1.buildHarvest)(data.corpus, lex));
    function oneSentence(engine, rng, flavor, opts) {
        let text;
        if (engine === 'grammar') {
            text = grammar.sentence(rng, { flavor, depth: opts.depth ?? 2 });
        }
        else if (engine === 'hybrid') {
            text = grammar.sentence(rng, { flavor, depth: opts.depth ?? 2, hybrid: true, harvestRate: opts.harvestRate });
        }
        else {
            text = markov.sentence(rng, { flavor, subRate: opts.subRate ?? 0.12 });
        }
        if (opts.polish === false)
            return { text, fixes: [] };
        const p = (0, polish_1.polish)(text);
        return { text: p.text, fixes: p.fixes };
    }
    function pickWord(pos, flavor, rng, fallback) {
        const pool = lex.pool(pos, flavor);
        return pool.length ? rng.pick(pool) : fallback;
    }
    function pickModelCore(rng, flavor) {
        const r = rng.next();
        const comps = lex.pool('compound', flavor);
        if (r < 0.4 && comps.length)
            return rng.pick(comps);
        const prefixes = lex.pool('prefix', flavor);
        if (r < 0.6 && prefixes.length) {
            return prefixes[rng.int(0, prefixes.length - 1)].replace(/-+$/, '') + '-' + pickWord('noun', flavor, rng, 'unit');
        }
        return pickWord('noun', flavor, rng, 'encabulator');
    }
    function makeSeries(rng) {
        const r = rng.next();
        if (r < 0.4)
            return `Mk. ${ROMAN[rng.int(2, 13)]}`;
        if (r < 0.7)
            return `Model ${rng.int(100, 9999)}`;
        return `Series ${String.fromCharCode(65 + rng.int(0, 25))}${rng.int(10, 99)}`;
    }
    function makeDatasheet(rng, flavor, doPolish) {
        const pool = data.brands.filter(b => b.flavor === flavor || flavor === 'all');
        const brand = (pool.length ? rng.pick(pool) : rng.pick(data.brands)).name;
        const model = `${brand} ${cap(pickModelCore(rng, flavor))} ${makeSeries(rng)}`;
        let tagline = grammar.sentence(rng, { flavor, depth: 2 });
        const rows = rng.pickDistinct(data.specs, rng.int(6, 9));
        const specs = rows.map(r => {
            const v = rng.float(r.min, r.max, r.dec);
            let value = `${v} ${r.unit}`;
            if (rng.chance(0.3))
                value += ` ± ${Math.max(0.01, Math.abs(v) * 0.05).toFixed(r.dec)} ${r.unit}`;
            return { label: r.label, value };
        });
        const price = '$' + rng.float(19, 9800, 2).toFixed(2);
        const weight = `${rng.int(3, 4800)} lb`;
        const finish = rng.pick(FINISHES);
        let warning = cap(`WARNING: may exhibit ${pickWord('adj', flavor, rng, 'spurious')} `
            + `${pickWord('noun', flavor, rng, 'fumbling')} during ${pickWord('compound', flavor, rng, 'phase overrun')}; `
            + `do not ${pickWord('verb', flavor, rng, 'recalibrate')} without ${pickWord('compound', flavor, rng, 'supervision')}.`);
        const fixes = [];
        if (doPolish) {
            const pt = (0, polish_1.polish)(tagline);
            tagline = pt.text;
            fixes.push(...pt.fixes);
            const pw = (0, polish_1.polish)(warning);
            warning = pw.text;
            fixes.push(...pw.fixes);
        }
        return { sheet: { brand, model, tagline, specs, price, weight, finish, warning }, fixes };
    }
    function renderDatasheet(ds) {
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
    function generate(opts) {
        const seed = opts.seed ?? 'encabulator';
        const engine = opts.engine ?? 'markov';
        const flavor = opts.flavor ?? 'all';
        const mode = opts.mode ?? 'sentence';
        // engines each get their own stream derived from the same seed
        const rng = rng_1.Rng.fromSeed(`${seed}::${engine}::${flavor}::${mode}`);
        if (mode === 'datasheet') {
            const { sheet, fixes } = makeDatasheet(rng, flavor, opts.polish !== false);
            return { seed, engine, flavor, mode, text: renderDatasheet(sheet), datasheet: sheet, fixes };
        }
        if (mode === 'paragraph') {
            const n = Math.max(1, Math.min(12, opts.sentences ?? 3));
            const sentences = [];
            const fixes = [];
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
    function sentence(opts) {
        return generate({ ...opts, mode: 'sentence' });
    }
    function paragraph(opts) {
        return generate({ ...opts, mode: 'paragraph' });
    }
    function datasheet(opts) {
        const r = generate({ ...opts, mode: 'datasheet' });
        return { text: r.text, datasheet: r.datasheet, seed: r.seed, engine: r.engine, flavor: r.flavor, fixes: r.fixes ?? [] };
    }
    function stats() {
        let corpusSentences = 0;
        for (const lines of Object.values(data.corpus))
            corpusSentences += lines.length;
        return {
            version: data_generated_1.VERSION,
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

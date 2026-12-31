#!/usr/bin/env node
// tools/compile-data.mjs — compile web-mined research notes into canonical data files.
// Input:  /home/z/my-project/scripts/research/{encabulator,startrek,retro-scifi}.md
// Output: data/lexicon.tsv, data/lexicon/<pos>.txt (readable), data/corpus/<flavor>.txt,
//         data/corpus/templates.txt, data/lexicon/brands.txt, data/lexicon/specs.txt
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const RES = '/home/z/my-project/scripts/research';
const LEX = path.join(ROOT, 'data', 'lexicon');
const COR = path.join(ROOT, 'data', 'corpus');
fs.mkdirSync(LEX, { recursive: true });
fs.mkdirSync(COR, { recursive: true });

// ---------- parse the research markdown ----------
function parseResearch(file) {
  const txt = fs.readFileSync(path.join(RES, file), 'utf8');
  const out = { terms: {}, corpus: [] };
  let mode = '', section = '', cur = null;
  for (const raw of txt.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    let m;
    if ((m = line.match(/^##\s+(.*)$/))) { mode = m[1].toUpperCase(); section = ''; cur = null; continue; }
    if ((m = line.match(/^###\s+(.*)$/))) {
      if (mode === 'CORPUS') {
        const head = m[1];
        const label = (head.match(/^SOURCE:\s*(.*?)\s*\|/)?.[1] ?? head).trim();
        const url = head.match(/url=(\S+)/)?.[1] ?? '';
        const kind = /kind=TEMPLATE/.test(head) ? 'TEMPLATE' : 'QUOTE';
        cur = { label, url, kind, lines: [] };
        out.corpus.push(cur);
      } else if (mode === 'TERMS') {
        section = m[1].trim();
        out.terms[section] = out.terms[section] || [];
        cur = null;
      } else { cur = null; }
      continue;
    }
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (mode === 'CORPUS' && cur) cur.lines.push(line.trim());
    else if (mode === 'TERMS' && section) out.terms[section].push(line.trim());
  }
  return out;
}

const enc = parseResearch('encabulator.md');
const trek = parseResearch('startrek.md');
const retro = parseResearch('retro-scifi.md');

// ---------- canonical lexicon ----------
const rows = []; // { pos, flavor, term }
function addTerm(pos, flavor, term) {
  let t = String(term).trim().replace(/[.,;]+$/, '');
  if (!t || t.length > 60) return;
  if (t !== t.toLowerCase() && t !== t.toUpperCase() && /^.*/.test(t) === false) return; // keep normal casing
  rows.push({ pos, flavor, term: t });
}

const ENC_MAP = { NOUNS: 'noun', NOUNS_PLURAL: 'noun-pl', ADJECTIVES: 'adj', VERBS: 'verb', ADVERBS: 'adv', MATERIALS: 'material', COMPOUNDS: 'compound' };
const TREK_MAP = { NOUNS: 'noun', NOUNS_PLURAL: 'noun-pl', ADJECTIVES: 'adj', VERBS: 'verb', ADVERBS: 'adv', COMPOUNDS: 'compound', PREFIXES: 'prefix' };

for (const [sec, pos] of Object.entries(ENC_MAP)) for (const t of enc.terms[sec] ?? []) addTerm(pos, 'encabulator', t);
for (const [sec, pos] of Object.entries(TREK_MAP)) for (const t of trek.terms[sec] ?? []) addTerm(pos, 'startrek', t);
for (const [sec, list] of Object.entries(retro.terms)) {
  if (!sec.startsWith('RETRO_') && !sec.startsWith('SCIFI_')) continue;
  const flavor = sec.startsWith('RETRO_') ? 'retrotech' : 'scifi';
  const pos = sec.replace(/^(RETRO|SCIFI)_/, '').toLowerCase() === 'nouns' ? 'noun'
    : sec.endsWith('NOUNS_PLURAL') ? 'noun-pl'
    : sec.endsWith('ADJECTIVES') ? 'adj'
    : sec.endsWith('VERBS') ? 'verb' : 'compound';
  for (const t of list) addTerm(pos, flavor, t);
}

// dedupe (case-insensitive key), merging flavors
const merged = new Map();
for (const r of rows) {
  const key = r.pos + '|' + r.term.toLowerCase();
  if (!merged.has(key)) merged.set(key, { pos: r.pos, flavors: new Set(), term: r.term });
  merged.get(key).flavors.add(r.flavor);
}
const lex = [...merged.values()].sort((a, b) =>
  a.pos.localeCompare(b.pos) || a.term.toLowerCase().localeCompare(b.term.toLowerCase()));

// lexicon.tsv: pos \t flavors \t term
fs.writeFileSync(path.join(LEX, 'lexicon.tsv'),
  lex.map(r => [r.pos, [...r.flavors].join(','), r.term].join('\t')).join('\n') + '\n');

// readable per-POS files
const POS_ORDER = ['noun', 'noun-pl', 'adj', 'verb', 'adv', 'material', 'compound', 'prefix'];
const FLAVORS = ['encabulator', 'startrek', 'retrotech', 'scifi'];
for (const pos of POS_ORDER) {
  const lines = ['# compiled by tools/compile-data.mjs — sources in ATTRIBUTION.md'];
  for (const f of FLAVORS) {
    const terms = lex.filter(r => r.pos === pos && r.flavors.has(f)).map(r => r.term);
    if (!terms.length) continue;
    lines.push(`# flavor: ${f} (${terms.length})`, ...terms);
  }
  fs.writeFileSync(path.join(LEX, pos + '.txt'), lines.join('\n') + '\n');
}

// ---------- corpus ----------
const SCIFI_HINT = /\b(hyperdrive|deflector|tractor|flux|chameleon|warp|intermix|inertial|sonic|repulsor|teleport|droid|hyperspace|time rotor|tardis|holo|photon|tachyon|slipstream|subspace)\b/i;
function writeCorpus(file, blocks) {
  const body = [];
  for (const b of blocks) {
    if (!b.lines.length) continue;
    body.push(`# SOURCE: ${b.label} | ${b.url}`);
    body.push(...b.lines);
    body.push('');
  }
  fs.writeFileSync(path.join(COR, file), body.join('\n'));
  return body.filter(l => l && !l.startsWith('#')).length;
}
const encN = writeCorpus('encabulator.txt', enc.corpus);
const trekN = writeCorpus('startrek.txt', trek.corpus.filter(b => b.kind === 'QUOTE'));

// retro/scifi: route line-by-line by content hints
const retroBlocks = [];
const scifiBlocks = [];
for (const b of retro.corpus) {
  for (const line of b.lines) {
    const dst = SCIFI_HINT.test(line) ? scifiBlocks : retroBlocks;
    let last = dst[dst.length - 1];
    if (!last || last.label !== b.label) { last = { label: b.label, url: b.url, kind: b.kind, lines: [] }; dst.push(last); }
    last.lines.push(line);
  }
}
const retroN = writeCorpus('retrotech.txt', retroBlocks);
const scifiN = writeCorpus('scifi.txt', scifiBlocks);

// ---------- grammar templates (hand-authored, slot syntax of the grammar engine) ----------
const TEMPLATES = [
  // generic — work with any flavor
  `all|The {np} is {verbPast} by {np}, preventing {adj} {noun} under {adj} conditions.`,
  `all|We are seeing {num} percent more {nounPl} than the {adj} {compound} can tolerate.`,
  `all|First {verb} the {np}; then {verb} the {npPl} until the {compound} stabilizes.`,
  `all|A properly {verbPast} {np} will {verb} the {npPl} without {adj} {noun}.`,
  `all|Every {qtyNoun} must be {verbPast} before the {np} can {verb} the {npPl}.`,
  `all|The new {brand} unit replaces the {np} entirely, {verbGer} {adj} {nounPl} in the process.`,
  `all|Consult the {adj} {compound} before attempting to {verb} {npPl} above {num} percent.`,
  `all|In theory the {np} {verb3s} the {npPl}; in practice it merely {verb3s} the {compound}.`,
  `all|Do not {verb} the {np} unless the {np} has been {verbPast} and the {compound} {verb3s} within tolerance.`,
  `all|The manual recommends {verbGer} the {npPl} {adv}, one {qtyNoun} at a time.`,
  `all|Failure to {verb} the {np} may result in {adj} {noun} of the {compound}.`,
  `all|It's not cheap, but the {brand} {compound} will {verb} {npPl} for years.`,
  `all|Report any {adj} {noun} to the {brand} duty engineer and {verb} the {np} immediately.`,
  `all|Under {adj} load the {np} will {verb} until the {compound} {verb3s} beyond {num} percent.`,
  // encabulator canon phrasing
  `encabulator|The original machine had a base plate of {material}, surmounted by a malleable logarithmic casing in such a way that the two {adj} {nounPl} were in direct line with the {compound}.`,
  `encabulator|The latter consisted simply of {qtyNoun}, so fitted to the {adj} {compound} that side fumbling was effectively prevented.`,
  `encabulator|Whenever a {adj} {compound} is required, it may be employed in conjunction with a drawn reciprocating {noun} to reduce sinusoidal {noun}.`,
  `encabulator|The main winding was of the normal {adj} type, placed in {adj} {compoundPl} of the {noun}, every seventh conductor being connected by a non-reversible tremie pipe.`,
  `encabulator|Electrical engineers will appreciate the difficulty of {verbGer} a {adj} {noun} and a {adj} {compound}.`,
  `encabulator|Initially the {noun} was measured with a {adj} {noun}, but nothing has been found to equal the {adj} {compound}.`,
  `encabulator|This is a distinct advance on the standard {compound} in that no {material} is required after the {nounPl} have {verbPast}.`,
  `encabulator|Undoubtedly the {brand} encabulator has now reached a very high level of technical development.`,
  // star trek ops-deck phrasing
  `startrek|We need to {verb} the {adj} {np} before the {compound} destabilizes and the {nounPl} go offline.`,
  `startrek|I can {verb} the {np}, but it will take {num} hours and we'd lose {npPl} in the process.`,
  `startrek|Reroute {npPl} through the {adj} {compound} and {verb} the {np} within three percent.`,
  `startrek|The {compound} is locked in a continuous cycle with the {adj} {np}.`,
  `startrek|Sensors are reading an overload in the {adj} {compound} — recommend {verbGer} the {npPl} immediately.`,
  `startrek|If we {verb} the {np}, we might {verb} the {npPl} before the {compound} collapses.`,
  // vintage tech bench phrasing
  `retrotech|{verb} the {np} until the {compound} catches; if the {noun} persists, {verb} the {npPl} by hand.`,
  `retrotech|The {adj} {np} is way out of alignment — {verb} the {compound} and re-check the {npPl}.`,
  `retrotech|A {adj} {compound}, a {adj} {noun}, and one {adj} {noun}: that's the whole machine.`,
  `retrotech|{verb} the {np}, {verb} the {compound}, and let the {np} settle overnight.`,
  `retrotech|The {compound} hums like a {adj} {noun} about to {verb}.`,
  // sci-fi cockpit phrasing
  `scifi|Punch the coordinates into the {compound} and hope the {compound} holds.`,
  `scifi|Keep the {compound} steady or the {compound} loses lock — brace for {adj} {noun}.`,
  `scifi|{verb} {npPl} to {num} percent or the {compound} will overload.`,
  `scifi|The {compound} is fried again; we'll need a new {compound} before we can {verb}.`,
  `scifi|Inertial {nounPl} offline — all hands, brace for {adj} {compound}.`,
];
fs.writeFileSync(path.join(COR, 'templates.txt'), TEMPLATES.join('\n') + '\n');

// ---------- brands & datasheet spec rows ----------
const BRANDS = [
  'encabulator|Rockwell Automation', 'encabulator|General Electric', 'encabulator|Ford–GM–Skoda Works',
  'encabulator|TM/Fimo Manufacturing', 'encabulator|Allen-Bradley', 'encabulator|Reliance Electric',
  'encabulator|Milford Instruments', 'encabulator|Dodge Bearing Division',
  'startrek|Daystrom Institute', 'startrek|Starfleet Corps of Engineers', 'startrek|Vulcan Science Academy',
  'retrotech|Heath Company', 'retrotech|Hallicrafters', 'retrotech|General Radio Works',
  'scifi|Incom Corporation', 'scifi|Cygnus Hyperworks', 'scifi|Alliance Timepiece Co.',
];
fs.writeFileSync(path.join(LEX, 'brands.txt'), BRANDS.join('\n') + '\n');

const SPECS = [
  'Marzlevane flow|marzel/min|0.4|9.9|1',
  'Prefabulation index|amulite|1|9|1',
  'Sinusoidal depleneration|delsius|2|14|1',
  'Annular reliancy|AR|1|9|1',
  'Inverse reactive current|A|3|94|0',
  'Hydrocoptic tolerance|mm|0.02|0.40|2',
  'Side fumbling coefficient|sm|0|4|1',
  'Grid bias|V|-180|180|0',
  'Plate voltage|V|90|450|0',
  'Filament current|A|0.15|1.20|2',
  'Deflector gain|dB|12|48|0',
  'Warp field coherence|cochranes|120|9800|0',
  'Plasma throughput|L/s|4|220|0',
  'Tachyon flux|p/cm2s|100|9000|0',
  'EPS conduit pressure|kPa|50|2000|0',
  'Isolinear access time|ns|2|90|0',
  'Vernier resolution|arcsec|0.5|30|1',
  'Spurving bearing clearance|thou|1|24|0',
  'Pentametric fan speed|rpm|120|9800|0',
  'Magneto-reluctance|gorps|0.1|5.0|1',
  'Phase detractor offset|deg|0|45|1',
  'Dingle arm travel|mm|10|600|0',
  'Capacitive directance|farad|0.02|4.50|2',
  'Grammeter sync drift|ppm|1|99|0',
];
fs.writeFileSync(path.join(LEX, 'specs.txt'), SPECS.join('\n') + '\n');

// ---------- summary ----------
const byPos = {};
for (const r of lex) byPos[r.pos] = (byPos[r.pos] ?? 0) + 1;
console.log('lexicon total:', lex.length, JSON.stringify(byPos));
console.log('corpus sentences: encabulator', encN, '| startrek', trekN, '| retrotech', retroN, '| scifi', scifiN);
console.log('templates:', TEMPLATES.length, '| brands:', BRANDS.length, '| specs:', SPECS.length);

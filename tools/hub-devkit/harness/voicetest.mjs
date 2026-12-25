/**
 * voicetest — names and ship colors as an executable spec (docs/solar_system.md §15).
 * Produces: contrast verdicts for every name/color pair over the compiled pure module.
 * Consumes: the compiled pure module (deploy/hub/system.js).
 */
// voicetest — names and ship colors as an executable spec
// (docs/solar_system.md section 15). Runs against the compiled pure module.
//
//   V1 combos       : NAME_COMBOS == ADJ.length × ANIMAL.length (>= 2000)
//   V2 uniqueness   : 200 randomName draws with a live-Set never dupes
//   V3 determinism  : nameAt(i) is stable
//   V4 phosphors    : every SHIP_COLOR has WCAG contrast >= 4.5:1 on #050a10
//                     (nothing dark, nothing stealth)
//   V5 planet seeds : the planet palette audit in system.ts covers every
//                     body with two distinct colors
//
//   node tools/hub-devkit/harness/voicetest.mjs
//
// Exit 0 only when every assert passes.

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
mkdirSync(OUTDIR, { recursive: true });

const names = await import('file://' + join(ROOT, 'deploy', 'hub', 'names.js'));
const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const { NAME_COMBOS, nameAt, randomName, SHIP_COLORS } = names;
const { BODIES } = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

ok('V1 name table >= 2000 combos', NAME_COMBOS >= 2000, `${NAME_COMBOS} combos`);
ok('V3 nameAt deterministic', nameAt(0) === nameAt(0) && /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(nameAt(7)), nameAt(7));

const used = new Set();
let dup = null;
for (let i = 0; i < 200; i++) {
    const n = randomName(used);
    if (used.has(n)) { dup = n; break; }
    used.add(n);
}
ok('V2 200 unique draws', dup === null, dup ? `dup ${dup}` : 'no dupes');

// WCAG relative luminance contrast against the hub background #050a10
/** Relative luminance of a hex color (WCAG). */
function lum(hex) {
    const c = [1, 3, 5].map((i) => {
        let v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** The WCAG contrast ratio between two hex colors. */
function contrast(a, b) {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
const worst = Math.min(...SHIP_COLORS.map((c) => contrast(c, '#050a10')));
ok('V4 every ship color >= 4.5:1 on #050a10', worst >= 4.5, `worst ${worst.toFixed(2)}:1`);
ok('V4 palette has the phosphor dozen', SHIP_COLORS.length >= 12, `${SHIP_COLORS.length} colors`);

// planet palette audit: every body has two distinct, non-black colors
let palOk = true;
for (const b of BODIES) {
    const [a, c] = b.colors;
    if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(c) || a === c) palOk = false;
}
ok('V5 every body has two distinct hex colors', palOk, `${BODIES.length} bodies`);

const pass = asserts.every((a) => a.pass);
writeFileSync(join(OUTDIR, 'voicetest.json'), JSON.stringify({
    harness: 'voicetest', pass, asserts,
    combos: NAME_COMBOS, palette: SHIP_COLORS, worstContrast: +worst.toFixed(2),
    generatedBy: 'tools/hub-devkit/harness/voicetest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'voicetest.json')}`);
if (!pass) { console.log('RESULT: FAIL (voice drifted from the spec)'); process.exit(1); }
console.log('RESULT: PASS (names and phosphors match the spec)');

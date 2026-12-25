/**
 * apicompat — the Phaser API compatibility scanner.
 * Produces: a scan of every game's Phaser API usage against the target bundle (names survive minification) with v4 removals flagged — exit 1 on any hit.
 * Consumes: games/<name>/*.ts and the target Phaser bundle text; zero dependencies.
 */
// API compatibility scanner for the SPACE_VECTOR arcade.
// Scans every game's sources for Phaser API usage and checks each call
// against a target Phaser bundle (method/property names survive minification).
// Also flags any API that Phaser 4 removed (blocklist from the v4 migration
// guide). Zero dependencies; exit code 1 on any hit.
//
// Usage:
//   node tools/apicompat.mjs [--bundle phaser4.min.js] [--games a,b,c]

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteOf } from './games.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');

const ALL_GAMES = ['games/platinumbelt', 'games/perilune', 'games/phix', 'games/pointdefense', 'games/regolith', 'games/hivestrike'];

let bundle = 'phaser4.min.js';
let games = ALL_GAMES;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--bundle') bundle = process.argv[++i];
    else if (a === '--games') games = process.argv[++i].split(',');
}

const bundlePath = join(ROOT, 'games/phix', bundle);   // all bundles are identical copies
if (!existsSync(bundlePath)) {
    console.error(`apicompat: bundle not found: ${bundlePath}`);
    process.exit(2);
}
const bundleText = readFileSync(bundlePath, 'utf8');
const bundleVer = (bundleText.match(/3\.\d+\.\d+|4\.\d+\.\d+/) || ['?'])[0];

// scene-system managers whose method calls we verify against the bundle
const MANAGERS = 'add|textures|tweens|time|cameras|load|anims|sound|cache|registry|data|scale|plugins|lights|input|input\\.keyboard|input\\.mouse';
// ScenePlugin (this.scene.X) only exposes a few real Phaser methods; the rest
// are game-code properties (this.scene.sand etc) and must not be checked
const SCENE_PLUGIN_OK = new Set(['restart', 'start', 'launch', 'stop', 'sleep', 'resume', 'pause', 'get', 'add', 'run', 'bringToTop', 'sendToBack']);
// these are EventEmitter / arbitrary game state — never check
const SKIP_MANAGERS = new Set(['events', 'game']);

// APIs removed or redefined in Phaser 4 (v4 migration guide)
const BLOCKLIST = [
    [/Phaser\.Geom\.Point\b/, 'Geom.Point removed in v4 (use Vector2)'],
    [/Phaser\.Struct\.(Set|Map)/, 'Struct.Set/Map removed in v4 (use native Set/Map)'],
    [/Phaser\.Create\.GenerateTexture/, 'Create.GenerateTexture removed in v4'],
    [/\.generate\(/, 'TextureManager.generate removed in v4'],
    [/setTintFill/, 'setTintFill removed in v4 (setTint + TintModes.FILL)'],
    [/setPipeline\(/, 'Pipelines removed in v4 (render nodes)'],
    [/Phaser\.(Mesh|Plane)\b/, 'Mesh/Plane removed in v4'],
    [/Phaser\.Math\.TAU/, 'Phaser.Math.TAU value changed in v4 (was PI/2, now PI*2)'],
    [/Phaser\.Math\.PI2/, 'Phaser.Math.PI2 renamed to Math.TAU in v4'],
];

let failures = 0;
const statics = new Map();      // static path -> [game:line]
const members = new Map();      // manager.method -> [game:line]
const blocks = [];              // blocklist hits

for (const game of games) {
    const dir = join(ROOT, 'deploy', remoteOf(game));
    if (!existsSync(dir)) { console.error(`apicompat: no staged build for ${game} — run npm run build`); failures++; continue; }
    for (const f of readdirSync(dir)) {
        if (!f.endsWith('.js') || /phaser\d*\.min\.js$/.test(f)) continue;
        const path = join(dir, f);
        const rel = `${game}/${f}`;
        const lines = readFileSync(path, 'utf8').split('\n');
        lines.forEach((line, idx) => {
            for (const m of line.matchAll(/\bPhaser\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)/g)) {
                push(statics, m[1], `${rel}:${idx + 1}`);
            }
            for (const m of line.matchAll(new RegExp(`\\bthis\\.(${MANAGERS})\\.([A-Za-z_$][\\w$]*)`, 'g'))) {
                const [, mgr, method] = m;
                if (mgr === 'scene' && !SCENE_PLUGIN_OK.has(method)) continue;
                push(members, `${mgr}.${method}`, `${rel}:${idx + 1}`);
            }
            for (const [re, why] of BLOCKLIST) {
                if (re.test(line)) blocks.push(`${rel}:${idx + 1}  ${why}  →  ${line.trim().slice(0, 90)}`);
            }
        });
    }
}

/** Records one API hit under its key. */
function push(map, key, loc) { if (!map.has(key)) map.set(key, []); map.get(key).push(loc); }

console.log(`== apicompat :: bundle=${bundle} (detected version ${bundleVer}) ==`);

for (const [api, locs] of statics) {
    const leaf = api.split('.').pop();
    if (!bundleHas(leaf)) {
        failures++;
        console.log(`MISSING STATIC  Phaser.${api}   used at ${locs.join(', ')}`);
    }
}
for (const [api, locs] of members) {
    const method = api.split('.').pop();
    if (!bundleHas(method)) {
        failures++;
        console.log(`MISSING MEMBER  this.${api}   used at ${locs.join(', ')}`);
    }
}
for (const b of blocks) { failures++; console.log(`BLOCKLIST       ${b}`); }

const stat = [...statics.keys()].length, memb = [...members.keys()].length;
console.log(`checked ${games.length} game(s): ${stat} unique Phaser statics, ${memb} unique scene calls, ${blocks.length} blocklist hits`);
if (failures === 0) console.log('RESULT: PASS — every API the games use exists in the target bundle');
else console.log(`RESULT: FAIL — ${failures} problem(s)`);
process.exit(failures ? 1 : 0);

/** True when the bundle text mentions the dotted name. */
function bundleHas(name) {
    return new RegExp(`\\b${name.replace(/[.$]/g, '\\$&')}\\b`).test(bundleText);
}
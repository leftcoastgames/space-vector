#!/usr/bin/env node
// Headless browser smoke test for the SPACE_VECTOR arcade.
// Serves deploy/ — the staged build (run `npm run build` first; with --no-serve,
// point your own server at deploy/). For each game: load it in headless
// Chromium (serving the requested Phaser bundle via route interception — game
// files are never modified), wait for
// window.gameLoaded, play a scripted input session, and assert:
//   - the game reports gameLoaded and no FATAL overlay
//   - zero page errors / console errors during the session
//   - the canvas is actually painting (two screenshots differ)
// Screenshots land in tools/shots/, the verdict JSON in tools/last-smoke-*.json.
//
// Usage:
//   node tools/smoke.mjs [--bundle phaser4.min.js|phaser.min.js]
//        [--games phix,pointdefense] [--seconds 12] [--port 8000]
//        [--no-serve] [--label v4] [--compare tools/last-smoke-v3.json]
//
// Exit code 0 only if every game passes (and, with --compare, is no worse
// than the baseline run).

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteOf } from './games.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const GAMES = ['platinumbelt', 'perilune', 'phix', 'pointdefense', 'regolith', 'hivestrike', 'hub'];

let bundle = 'phaser4.min.js';
let games = GAMES.slice();
let port = 8000;
let seconds = 12;
let serve = true;
let label = null;
let compare = null;

for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--bundle') bundle = process.argv[++i];
    else if (a === '--games') games = process.argv[++i].split(',');
    else if (a === '--port') port = Number(process.argv[++i]);
    else if (a === '--seconds') seconds = Number(process.argv[++i]);
    else if (a === '--no-serve') serve = false;
    else if (a === '--label') label = process.argv[++i];
    else if (a === '--compare') compare = process.argv[++i];
    else { console.error(`smoke: unknown arg ${a}`); process.exit(2); }
}
if (!label) label = bundle.replace(/\.min\.js$/, '').replace(/^phaser/, 'ph');

// deterministic PRNG so every run plays the same scripted session
function makeRng(seed) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

mkdirSync(join(TOOLDIR, 'shots'), { recursive: true });

let server = null;
if (serve) {
    server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: join(ROOT, 'deploy'), stdio: 'ignore' });
    await new Promise(r => setTimeout(r, 900));
}

const base = `http://127.0.0.1:${port}`;
const bundleBody = readFileSync(join(ROOT, 'phix', bundle));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 900, height: 900 } });

// serve whichever bundle the run asks for, regardless of what each
// index.html references — this is how v3/v4 baselines compare without
// touching any game files
await context.route('**/phaser*min.js', route =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: bundleBody }));

const KEYS = ['w', 'a', 's', 'd', 'q', 'e', ' ', 'p', 't', 'Shift', 'j', 'r'];
const results = [];

for (const game of games) {
    const page = await context.newPage();
    const errors = [], cerr = [];
    page.on('pageerror', e => errors.push(String(e?.stack || e?.message || e)));
    page.on('console', m => { if (m.type() === 'error') cerr.push(m.text()); });

    const verdict = { game, bundle, label, loaded: false, fatal: false, painted: false, errors, consoleErrors: cerr };
    try {
        await page.goto(`${base}/${remoteOf(game)}/`, { waitUntil: 'load', timeout: 30000 });
        try {
            await page.waitForFunction('window.gameLoaded === true || window.solarBooted === true', null, { timeout: 20000 });
            verdict.loaded = true;
        } catch { /* loaded flag never flipped */ }
        verdict.fatal = await page.evaluate(() => {
            const f = document.getElementById('fatal');
            return !!(f && (f.style.display === 'block' || f.classList.contains('show')));
        });

        if (verdict.loaded && !verdict.fatal) {
            const rand = makeRng(0xc0ffee + game.length * 7919);
            const box = await page.evaluate(() => {
                const r = document.querySelector('canvas').getBoundingClientRect();
                return { x: r.x, y: r.y, w: r.width, h: r.height };
            });
            const end = Date.now() + seconds * 1000;
            let shot1 = null;
            let nextClick = Date.now() + 1200;
            while (Date.now() < end) {
                const k = KEYS[Math.floor(rand() * KEYS.length)];
                await page.keyboard.down(k);
                await page.waitForTimeout(90 + Math.floor(rand() * 160));
                await page.keyboard.up(k);
                await page.mouse.move(box.x + box.w * (0.15 + rand() * 0.7), box.y + box.h * (0.15 + rand() * 0.7));
                if (Date.now() >= nextClick) {
                    await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);
                    await page.mouse.down();
                    await page.mouse.up();
                    nextClick = Date.now() + 1500 + rand() * 1500;
                }
                if (!shot1) shot1 = await page.screenshot({ type: 'jpeg', quality: 60 });
                await page.waitForTimeout(60);
            }
            const shot2 = await page.screenshot({ type: 'jpeg', quality: 60 });
            verdict.painted = Buffer.compare(shot1, shot2) !== 0;
            await page.screenshot({ path: join(TOOLDIR, 'shots', `${game}-${label}.png`) });
        }
    } catch (e) {
        errors.push('harness: ' + String(e?.message || e));
    }
    verdict.ok = verdict.loaded && !verdict.fatal && errors.length === 0 && cerr.length === 0 && verdict.painted;
    verdict.allErrors = [...errors, ...cerr];
    results.push(verdict);
    await page.close();
}

await browser.close();
if (server) server.kill();

// baseline comparison: the v4 run must be no worse than the reference run
let regressions = [];
if (compare) {
    const cmpPath = compare.startsWith('/') ? compare : join(TOOLDIR, compare.replace(/^tools[\\/]/, ''));
    const prev = JSON.parse(readFileSync(cmpPath, 'utf8'));
    for (const r of results) {
        const baseRun = prev.results.find(p => p.game === r.game);
        if (!baseRun) { regressions.push(`${r.game}: no baseline run`); continue; }
        if (baseRun.loaded && !r.loaded) regressions.push(`${r.game}: stopped reporting gameLoaded`);
        if (!baseRun.fatal && r.fatal) regressions.push(`${r.game}: FATAL overlay appeared`);
        if (baseRun.painted && !r.painted) regressions.push(`${r.game}: canvas stopped painting`);
        const baseErrs = new Set(baseRun.allErrors);
        for (const e of r.allErrors) {
            if (!baseErrs.has(e)) regressions.push(`${r.game}: new error vs baseline: ${e}`);
        }
    }
}

console.log(`\n== smoke :: bundle=${bundle} label=${label} ${seconds}s/game ==`);
console.log('game           loaded  fatal  painted  errors  consoleErrors');
for (const r of results) {
    console.log(`${r.game.padEnd(14)} ${String(r.loaded).padEnd(7)} ${String(r.fatal).padEnd(6)} ${String(r.painted).padEnd(8)} ${String(r.errors.length).padEnd(7)} ${r.consoleErrors.length}`);
    for (const e of r.errors) console.log(`   pageerror: ${e}`);
    for (const e of r.consoleErrors) console.log(`   console:   ${e}`);
}
const outPath = join(TOOLDIR, `last-smoke-${label}.json`);
writeFileSync(outPath, JSON.stringify({ bundle, label, seconds, results }, null, 2));
console.log(`verdict JSON: ${outPath}`);

let failed = results.some(r => !r.ok);
if (compare && regressions.length) {
    failed = true;
    console.log('\nREGRESSIONS vs baseline:');
    for (const r of regressions) console.log('  ' + r);
}
if (failed) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS');
process.exit(0);
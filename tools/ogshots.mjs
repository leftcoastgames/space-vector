/**
 * ogshots — render each game (and the hub) at 1200x630 into the committed og.png files.
 * Produces: deploy/<dir>/og.png — the og:image target of every rendered page — regenerated whenever a game's look changes.
 * Consumes: tools/games.mjs (the ONE table) and playwright chromium against a devserver.
 */
// ogshots.mjs — renders each game (and the hub) at 1200x630 and saves the
// committed og.png the pages' og:image tags point at (tools/page.mjs +
// hub/index.html). Regenerate whenever a game's look changes:
//
//   node tools/ogshots.mjs [--games perilune,phix] [--port 8144]
//
// The shots are the REAL game (deploy/ staged, headless Chromium): the title
// screen for games, the spawn view for the hub. Files land in the SOURCE
// folders (<game>/og.png, hub/og.png) so npm run build ships them verbatim.
// They are tracked; a rebuild never regenerates them.

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from './games.mjs';
import { loadRoutes } from './routes.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const DEPLOY = join(ROOT, 'deploy');
const PORT = 8144;
const BASE = `http://127.0.0.1:${PORT}`;

let dirs = ['hub', ...GAMES.filter((g) => g.dir !== 'hub').map((g) => g.dir)];
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--games') dirs = process.argv[++i].split(',');
    else if (a === '--port') { /* reserved */ }
    else { console.error(`ogshots: unknown arg ${a}`); process.exit(2); }
}

if (!existsSync(DEPLOY)) { console.error('ogshots: deploy/ missing — run npm run build'); process.exit(1); }
const routes = await loadRoutes(DEPLOY);

const server = spawn(process.execPath, [join(TOOLDIR, 'hub-devkit', 'serve.mjs'), DEPLOY, String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${BASE}/hub/`); if (r.ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1200, height: 630 } });

for (const dir of dirs) {
    const g = GAMES.find((x) => x.dir === dir);
    const remote = g ? g.remote : 'hub';
    const route = dir === 'hub' ? '/hub/' : Object.entries(routes).find(([, d]) => d === g?.remote)?.[0] ?? `/${remote}/`;
    const booted = dir === 'hub' ? 'window.solarBooted === true' : 'window.gameLoaded === true';
    const page = await context.newPage();
    try {
        await page.goto(BASE + route, { waitUntil: 'load', timeout: 30000 });
        await page.waitForFunction(booted, null, { timeout: 20000 });
        await page.waitForTimeout(1800);   // the scene finishes its entrance
        const out = join(ROOT, dir, 'og.png');
        await page.screenshot({ path: out });
        console.log(`ogshot: ${dir} -> ${out.replace(ROOT + '/', '')} (${route})`);
    } catch (e) {
        console.error(`ogshot: ${dir} FAILED: ${e?.message || e}`);
        process.exitCode = 1;
    }
    await page.close();
}
await browser.close();
server.kill();

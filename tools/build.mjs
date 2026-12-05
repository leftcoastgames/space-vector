#!/usr/bin/env node
// build.mjs — compile the games and stage deploy/, the folder deploy.sh ships.
//
// deploy/<remote>/ is an exact mirror of server:~/opt/web/<remote>/ (see
// games.mjs; perilune ships as `lunarpatrol`), and deploy/site/ mirrors
// ~/opt/web/site/. deploy/ is 100% derived and git-ignored: every build wipes
// and rebuilds each target, so it can never drift from the sources.
//
//   npm run build                        # all six games + site
//   node tools/build.mjs --games phix,regolith
//
// Per game: `tsc -p <game>/tsconfig.json` compiles the .ts modules beside
// index.html to deploy/<remote>/, then every runtime asset in <game>/ is
// copied over (everything that is not a build input: index.html,
// phaser4.min.js, *.mp3, ...). The legacy phaser.min.js (v3) stays source-only:
// nothing loads it, smoke.mjs reads it from the game folder for v3 baselines.
// Finally the staged index.html's local script srcs are cache-busted
// (file.js?v=<content hash> — bustScripts below), and game-nginx/ (the shared
// <game>-web container conf) ships verbatim beside hub-nginx/.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES, remoteOf } from './games.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const DEPLOY = join(ROOT, 'deploy');
const EMBED_SRC = join(TOOLDIR, 'embed', 'sv-embed.js');
const TSC = join(ROOT, 'node_modules', '.bin', 'tsc');

let games = GAMES.map((g) => g.dir);
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--games') {
        const want = process.argv[++i].split(',');
        games = want.map((d) => { if (!GAMES.some((g) => g.dir === d)) { console.error(`build: unknown game ${d}`); process.exit(2); } return d; });
    }
    else { console.error(`build: unknown arg ${a}`); process.exit(2); }
}

if (!existsSync(TSC)) {
    console.error('build: tsc not found — run npm ci (installs typescript + phaser typings)');
    process.exit(1);
}

// build inputs never ship; the v3 bundle is a smoke-test baseline, source-only
const isBuildInput = (f) => f.endsWith('.ts') || f === 'tsconfig.json' || f === 'phaser.min.js';

// cache-bust the staged entry page: every local <script src="*.js"> gets
// ?v=<first 10 hex of the file's sha256>. A rebuilt module ships under a NEW
// URL no cache layer can serve stale; an unchanged file keeps its URL, so the
// browser cache (and its 304s) keeps working. Pairs with the no-cache header
// the game containers now send (tools/nginx/game-container.conf): the header
// forces revalidation, the URL change guarantees freshness even where a cache
// ignores the header. Idempotent — an existing ?v= is stripped before rehash.
function bustScripts(outDir) {
    const htmlPath = join(outDir, 'index.html');
    if (!existsSync(htmlPath)) return 0;
    let n = 0;
    const html = readFileSync(htmlPath, 'utf8').replace(
        /(<script\b[^>]*?\bsrc=")([^"?]+?\.js)(?:\?[^"]*)?(")/g,
        (tag, open, src, quote) => {
            if (/^(https?:)?\/\//i.test(src) || src.startsWith('/')) return tag; // external/absolute
            const file = join(outDir, src);
            if (!existsSync(file)) return tag; // nothing staged under that src
            const v = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
            n++;
            return `${open}${src}?v=${v}${quote}`;
        },
    );
    writeFileSync(htmlPath, html);
    return n;
}

let failed = 0;
for (const dir of games) {
    const remote = remoteOf(dir);
    const srcDir = join(ROOT, dir);
    const outDir = join(DEPLOY, remote);
    const t0 = Date.now();

    if (!existsSync(join(srcDir, 'tsconfig.json'))) {
        console.error(`build: ${dir}/tsconfig.json missing — is ${dir} a game folder?`);
        failed++;
        continue;
    }

    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });

    const tsc = spawnSync(TSC, ['-p', join(dir, 'tsconfig.json')], { cwd: ROOT, stdio: 'inherit' });
    if (tsc.status !== 0) {
        console.error(`build: tsc failed for ${dir} — deploy/${remote}/ left unwritten`);
        failed++;
        continue;
    }

    let assets = 0;
    for (const f of readdirSync(srcDir)) {
        const p = join(srcDir, f);
        // the hub's nginx.conf ships via deploy/hub-nginx (the container's
        // conf.d mount) — never inside the publicly served html root
        if ((dir === 'hub' && f === 'nginx.conf') || isBuildInput(f) || !statSync(p).isFile()) continue;
        copyFileSync(p, join(outDir, f));
        assets++;
    }

    // the embed contract ships with every game (byte-identical copies;
    // embedtest.mjs verifies), never with the hub itself — and a PARTIAL
    // build must still refresh the copies in the games it didn't stage,
    // or their contracts go stale (the "only phix loads" class of bug)
    if (dir !== 'hub') {
        copyFileSync(EMBED_SRC, join(outDir, 'sv-embed.js'));
        assets++;
    }

    // cache-bust the staged entry page LAST — every hashed file must be the
    // bytes actually shipped (sv-embed.js included)
    const busted = bustScripts(outDir);

    // sanity: the staged folder must be exactly modules + runtime assets
    const leaks = readdirSync(outDir).filter((f) => f.endsWith('.ts') || f === 'tsconfig.json');
    if (leaks.length) {
        console.error(`build: build inputs leaked into deploy/${remote}/: ${leaks.join(', ')}`);
        failed++;
        continue;
    }

    const mods = readdirSync(outDir).filter((f) => f.endsWith('.js') && f !== 'phaser4.min.js').length;
    console.log(`deploy/${remote.padEnd(13)} ${String(mods).padStart(2)} modules + ${assets} assets + ${busted} busted srcs   (${dir}/ -> ${Date.now() - t0} ms)`);
}

// refresh the embed contract in EVERY staged game deploy — even ones this run
// didn't build — so a partial build can never leave a stale contract behind
for (const g of GAMES) {
    if (g.dir === 'hub') continue;
    const outDir = join(DEPLOY, g.remote);
    if (existsSync(outDir)) {
        copyFileSync(EMBED_SRC, join(outDir, 'sv-embed.js'));
        bustScripts(outDir); // re-hash: the refreshed copy may have new bytes,
                             // and the src in index.html must follow it
    }
}

// site/ ships verbatim (Dockerfile included — the compose file builds ./site)
if (failed === 0 && games.length === GAMES.length) {
    const siteDir = join(ROOT, 'site');
    rmSync(join(DEPLOY, 'site'), { recursive: true, force: true });
    mkdirSync(join(DEPLOY, 'site'), { recursive: true });
    let n = 0;
    for (const f of readdirSync(siteDir)) {
        copyFileSync(join(siteDir, f), join(DEPLOY, 'site', f));
        n++;
    }
    console.log(`deploy/site          ${n} files   (${'site'}/ -> verbatim copy)`);
}

// hub-nginx/ ships verbatim (the hub-web container's conf.d mount — the
// dunaway.io server block: hub files at /, the list at /list/, the game
// routes reverse-proxied same-origin for the overlay iframes)
if (failed === 0 && games.length === GAMES.length) {
    const nginxOut = join(DEPLOY, 'hub-nginx');
    rmSync(nginxOut, { recursive: true, force: true });
    mkdirSync(nginxOut, { recursive: true });
    copyFileSync(join(ROOT, 'hub', 'nginx.conf'), join(nginxOut, 'default.conf'));
    console.log('deploy/hub-nginx     1 file     (hub/nginx.conf -> default.conf)');
}

// game-nginx/ ships verbatim — the shared server block EVERY <game>-web
// container mounts at /etc/nginx/conf.d/default.conf: the Cache-Control
// no-cache header, mirroring what hub-nginx does for hub-web (deploy.sh
// recreates containers that predate the mount)
if (failed === 0 && games.length === GAMES.length) {
    const nginxOut = join(DEPLOY, 'game-nginx');
    rmSync(nginxOut, { recursive: true, force: true });
    mkdirSync(nginxOut, { recursive: true });
    copyFileSync(join(TOOLDIR, 'nginx', 'game-container.conf'), join(nginxOut, 'default.conf'));
    console.log('deploy/game-nginx    1 file     (tools/nginx/game-container.conf -> default.conf)');
}

console.log(failed ? `RESULT: FAIL (${failed} target(s))` : `RESULT: PASS — deploy/ staged (${games.length} game(s)${games.length === GAMES.length ? ' + site' : ''})`);
process.exit(failed ? 1 : 0);

/**
 * build — compile every game and stage deploy/, the exact mirror of the server web root that deploy.sh and release_ship.mjs ship.
 * Produces: deploy/<remote>/ per the games table — tsc output, cache-busted script/import URLs (?v=<sha256>), module preloads, schema.org LD, the staged nginx confs.
 * Consumes: tools/games.mjs (the ONE table), each game's tsconfig + page.html fragment, the phaser4.min.js copies (the build fails on drift).
 */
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
// page.html to deploy/<remote>/ (sv-core.js included — each game folder
// symlinks shared/sv-core.ts, so every deploy gets a byte-identical copy),
// then every runtime asset in <game>/ is copied over (everything that is not
// a build input: page.html, phaser4.min.js, *.mp3, ...). The entry page is
// RENDERED from the fragment by tools/page.mjs (one shared shell — loading
// overlay, fatal panel, watchdog, HUD bridge — per game fragment). Finally
// the staged index.html's local script srcs are cache-busted
// (file.js?v=<content hash> — bustScripts below), and game-nginx/ (the shared
// <game>-web container conf) ships verbatim beside hub-nginx/.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES, remoteOf } from './games.mjs';
import { renderPage } from './page.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const DEPLOY = join(ROOT, 'deploy');
const EMBED_DIR = join(TOOLDIR, 'embed');
const EMBED_SRC = join(EMBED_DIR, 'sv-embed.js');
// the brand icons, stamped byte-identical into every game deploy beside the
// embed contract (the shell links them; game origins had no favicon at all)
const ICONS = ['favicon-32.png', 'apple-touch-icon.png', 'favicon.ico'];
const TSC = join(ROOT, 'node_modules', '.bin', 'tsc');

let games = GAMES.map((g) => g.dir);
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--games') {
        const want = process.argv[++i].split(',');
        games = want.map((d) => { if (!GAMES.some((g) => g.dir === d || g.dir === 'games/' + d)) { console.error(`build: unknown game ${d}`); process.exit(2); } return d; });
    }
    else { console.error(`build: unknown arg ${a}`); process.exit(2); }
}

if (!existsSync(TSC)) {
    console.error('build: tsc not found — run npm ci (installs typescript + phaser typings)');
    process.exit(1);
}

// the engine copies must stay byte-identical across all seven folders (the
// README's promise). Enforced here because two things now DEPEND on it: the
// hub's nginx 301 that lets a hosted game reuse the hub's cached
// phaser4.min.js, and the ?v= hash being equal across origins.
const phaserHashes = new Map();
for (const dir of GAMES.map((g) => g.dir)) {
    const p = join(ROOT, dir, 'phaser4.min.js');
    if (existsSync(p)) phaserHashes.set(dir, createHash('sha256').update(readFileSync(p)).digest('hex'));
}
if (new Set(phaserHashes.values()).size > 1) {
    console.error('build: phaser4.min.js copies have DRIFTED — ' +
        [...phaserHashes].map(([d, h]) => `${d}=${h.slice(0, 8)}`).join(' ') +
        '\n  sync the copies (one Phaser version everywhere), then rebuild.');
    process.exit(1);
}

// build inputs never ship
const isBuildInput = (f) => f.endsWith('.ts') || f === 'tsconfig.json' || f === 'page.html';

// cache-bust the staged entry page: every local <script src="*.js"> AND every
// <link rel="modulepreload" href="*.js"> / <link rel="preload" as="script">
// gets ?v=<first 10 hex of the file's sha256>. A rebuilt module ships under a
// NEW URL no cache layer can serve stale; an unchanged file keeps its URL, so
// the browser cache (and its 304s) keeps working. Pairs with the versioned
// asset header the origins now send (?v= URLs answer immutable — see the
// nginx confs): the URL change guarantees freshness even where a cache
// ignores the header. Idempotent — an existing ?v= is stripped before rehash.
/** Cache-busts every script src in a rendered index.html (?v=<sha256>). */
function bustScripts(outDir) {
    const htmlPath = join(outDir, 'index.html');
    if (!existsSync(htmlPath)) return 0;
    let n = 0;
    const html = readFileSync(htmlPath, 'utf8').replace(
        /(<script\b[^>]*?\bsrc="|<link\b[^>]*?rel="modulepreload" href="|<link\b[^>]*?rel="preload" as="script" href=")([^"?]+?\.js)(?:\?[^"]*)?(")/g,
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

// preload the MODULE GRAPH: for the staged index.html's module entry, emit a
// <link rel="modulepreload"> for every transitive dependency. Without it the
// browser discovers the graph only after the entry downloads and parses — a
// serial waterfall on top of the Phaser download (the audit's 5.2 s mobile
// home). Runs BEFORE bustImports/bustScripts so the hrefs carry the FINAL
// hashes. Idempotent.
/** Adds modulepreload links for the entry's import graph to index.html. */
function injectModulePreload(outDir) {
    const htmlPath = join(outDir, 'index.html');
    if (!existsSync(htmlPath)) return 0;
    const html = readFileSync(htmlPath, 'utf8');
    if (/<link rel="modulepreload"/.test(html)) return 0;
    const entry = html.match(/<script type="module" src="([^"?]+?\.js)(?:\?[^"]*)?">/);
    if (!entry) return 0;
    const js = new Set(readdirSync(outDir).filter((f) => f.endsWith('.js')));
    const seen = new Set([entry[1]]);
    const order = [];
    const stack = [entry[1]];
    while (stack.length) {
        const f = stack.pop();
        if (!js.has(f)) continue;
        const src = readFileSync(join(outDir, f), 'utf8');
        for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*)(['"])(\.\/[^'"]+?\.js)(?:\?[^'"]*)?\1/g)) {
            const dep = m[2].slice(2);
            if (js.has(dep) && !seen.has(dep)) { seen.add(dep); order.push(dep); stack.push(dep); }
        }
    }
    if (!order.length) return 0;
    const links = order.map((d) => `<link rel="modulepreload" href="${d}">`).join('\n');
    writeFileSync(htmlPath, html.replace('</head>', `${links}\n</head>`));
    return order.length;
}

// the hub's ItemList JSON-LD (the placeholder script in hub/index.html) is
// generated from the ONE table, so the crawlable game list can never drift
// from the deploy table. Numero (bj21) lives only on the server, but it is a
// live, listed game — it belongs in the list too.
/** Stamps the schema.org VideoGame LD (from the ONE table) into index.html. */
function stampGamesLD(outDir) {
    const htmlPath = join(outDir, 'index.html');
    if (!existsSync(htmlPath)) return;
    const html = readFileSync(htmlPath, 'utf8');
    if (!html.includes('id="sv-games-ld"')) return;
    const games = GAMES.filter((g) => g.dir !== 'games/hub' && !g.soon);   // coming-soon rows stay out of the crawlable list (#72)
    const items = games.map((g, i) => ({ '@type': 'ListItem', position: i + 1, name: g.name, url: `${g.url}/` }));
    items.push({ '@type': 'ListItem', position: items.length + 1, name: 'Numero', url: 'https://bj21.dunaway.io/' });
    const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'ItemList', name: 'Left Coast Games', itemListElement: items });
    writeFileSync(htmlPath, html.replace(
        /(<script type="application\/ld\+json" id="sv-games-ld">)[^<]*(<\/script>)/,
        (_m, a, b) => a + ld + b,
    ));
}

// cache-bust the MODULE GRAPH: every relative import specifier in the staged
// JS gets ?v=<content hash of the imported file's FINAL bytes> — the same
// recipe as bustScripts, but for `from './x.js'`. Without it a browser can
// mix a fresh importer (its src is hash-busted) with a stale cached
// dependency: the mixed-graph crash class (this.snd.quiet is not a function).
// Dependencies finalize BEFORE their importers (topological), so every hash
// is the sha256 of the bytes actually shipped. Idempotent — existing ?v= is
// stripped before rehash. Cycle-guarded: a cyclic edge falls back to the
// pre-rewrite hash (no cycles exist in this codebase).
/** Cache-busts the static import specifiers inside the staged JS modules. */
function bustImports(outDir) {
    const js = readdirSync(outDir).filter((f) => f.endsWith('.js'));
    const jsSet = new Set(js);
    const raw = {};
    const finalContent = {};
    const finalHash = {};
    const inProgress = new Set();
    const rawOf = (f) => {
        if (raw[f] === undefined) raw[f] = readFileSync(join(outDir, f), 'utf8');
        return raw[f];
    };
    const hashOf = (f) => {
        if (finalHash[f]) return finalHash[f];
        if (inProgress.has(f)) return createHash('sha256').update(rawOf(f)).digest('hex').slice(0, 10);
        inProgress.add(f);
        const content = fileContent(f);
        inProgress.delete(f);
        finalContent[f] = content;
        finalHash[f] = createHash('sha256').update(content).digest('hex').slice(0, 10);
        return finalHash[f];
    };
    const fileContent = (f) => {
        if (finalContent[f] !== undefined) return finalContent[f];
        return rawOf(f).replace(
            /(\bfrom\s*|\bimport\s*)(['"])(\.\/[^'"]+?\.js)(?:\?[^'"]*)?\2/g,
            (m, kw, q, spec) => {
                const dep = spec.slice(2);
                if (!jsSet.has(dep)) return m;   // not staged here: leave as-is
                return `${kw}${q}./${dep}?v=${hashOf(dep)}${q}`;
            },
        );
    };
    let n = 0;
    for (const f of js) {
        const before = rawOf(f);
        const after = fileContent(f);
        if (after !== before) {
            writeFileSync(join(outDir, f), after);
            n++;
        }
    }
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

    // every game but the hub renders its entry page from its fragment —
    // a hand-rolled index.html would reintroduce the drift the shell kills
    const pageFragment = join(srcDir, 'page.html');
    if (dir !== 'games/hub' && !existsSync(pageFragment)) {
        console.error(`build: ${dir}/page.html missing — every game renders its page from a fragment (tools/page.mjs)`);
        failed++;
        continue;
    }
    if (dir !== 'games/hub' && existsSync(join(srcDir, 'index.html'))) {
        console.error(`build: ${dir}/index.html must not exist — move it to page.html (the fragment; tools/page.mjs owns the shell)`);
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
        if ((dir === 'games/hub' && f === 'nginx.conf') || isBuildInput(f) || !statSync(p).isFile()) continue;
        copyFileSync(p, join(outDir, f));
        assets++;
    }

    // the embed contract ships with EVERY page — games AND the hub (v3: the
    // hub owns its pad via the same module) — byte-identical copies;
    // embedtest.mjs verifies, and a PARTIAL build must still refresh the
    // copies in the games it didn't stage, or their contracts go stale (the
    // "only phix loads" class of bug)
    copyFileSync(EMBED_SRC, join(outDir, 'sv-embed.js'));
    assets++;
    for (const icon of ICONS) {
        copyFileSync(join(EMBED_DIR, icon), join(outDir, icon));
        assets++;
    }

    // the entry page is RENDERED, not copied: tools/page.mjs wraps the game's
    // page.html fragment in the shared shell (loading overlay, fatal panel,
    // watchdog, HUD bridge). The hub keeps its own bespoke index.html.
    if (dir !== 'games/hub') {
        const g = GAMES.find((x) => x.dir === dir);
        writeFileSync(join(outDir, 'index.html'), renderPage(g, readFileSync(pageFragment, 'utf8')));
        assets++;
    }

    // cache-bust the staged entry page LAST — every hashed file must be the
    // bytes actually shipped (sv-embed.js included). The module graph busts
    // FIRST (its specifiers change file bytes), the entry page re-hashes the
    // final bytes after them. The hub's ItemList JSON-LD is stamped from the
    // table first (it never carries srcs), then the modulepreload links go in
    // (they must carry the final hashes too).
    stampGamesLD(outDir);
    const pre = injectModulePreload(outDir);
    const imp = bustImports(outDir);
    const busted = bustScripts(outDir);

    // sanity: the staged folder must be exactly modules + runtime assets
    const leaks = readdirSync(outDir).filter((f) => f.endsWith('.ts') || f === 'tsconfig.json');
    if (leaks.length) {
        console.error(`build: build inputs leaked into deploy/${remote}/: ${leaks.join(', ')}`);
        failed++;
        continue;
    }

    const mods = readdirSync(outDir).filter((f) => f.endsWith('.js') && f !== 'phaser4.min.js').length;
    console.log(`deploy/${remote.padEnd(13)} ${String(mods).padStart(2)} modules + ${assets} assets + ${busted} busted srcs + ${imp} busted imports + ${pre} preloads   (${dir}/ -> ${Date.now() - t0} ms)`);
}

// refresh the embed contract in EVERY staged deploy — even ones this run
// didn't build (the hub included — it owns its pad via the same module) —
// so a partial build can never leave a stale contract behind. Same for the
// stamped icons and the modulepreload links.
for (const g of GAMES) {
    const outDir = join(DEPLOY, g.remote);
    if (existsSync(outDir)) {
        copyFileSync(EMBED_SRC, join(outDir, 'sv-embed.js'));
        for (const icon of ICONS) copyFileSync(join(EMBED_DIR, icon), join(outDir, icon));
        stampGamesLD(outDir);
        injectModulePreload(outDir);
        bustImports(outDir);  // module graph first: refreshed specifiers change bytes…
        bustScripts(outDir);  // …then the entry srcs re-hash the final bytes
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
    copyFileSync(join(ROOT, 'games/hub', 'nginx.conf'), join(nginxOut, 'default.conf'));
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

// sitemap.xml + robots.txt for the hub (dunaway.io) and every game deploy
// (its own subdomain — crawlers treat subdomains as separate sites). Every
// LIVE game is listed; titles that are not live yet ("coming soon") are
// intentionally absent — the sitemap comment says so.
if (failed === 0 && games.length === GAMES.length) {
    const xml = (urls) => `<?xml version="1.0" encoding="UTF-8"?>\n<!-- "Coming soon" titles (not yet live) are intentionally not listed. -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}\n</urlset>\n`;
    const robots = (sitemapUrl) => `User-agent: *\nAllow: /\n\nSitemap: ${sitemapUrl}\n`;
    const gameUrls = GAMES.filter((g) => g.dir !== 'games/hub' && !g.soon).map((g) => `${g.url}/`);   // coming-soon rows stay unadvertised (#72)
    // Numero (bj21) is live and listed on the plain site; it ships from the
    // server only, so its URL is pinned here beside the table.
    const hubUrls = ['https://dunaway.io/', 'https://dunaway.io/list/', 'https://dunaway.io/list/terms.html', 'https://dunaway.io/list/privacy.html', ...gameUrls, 'https://bj21.dunaway.io/'];
    writeFileSync(join(DEPLOY, 'hub', 'sitemap.xml'), xml(hubUrls));
    writeFileSync(join(DEPLOY, 'hub', 'robots.txt'), robots('https://dunaway.io/sitemap.xml'));
    let n = 0;
    for (const g of GAMES) {
        if (g.dir === 'games/hub' || g.soon) continue;   // the hub's sitemap was written above; coming-soon deploys stay unadvertised (#72)
        const outDir = join(DEPLOY, g.remote);
        if (!existsSync(outDir)) continue;
        writeFileSync(join(outDir, 'sitemap.xml'), xml([`${g.url}/`]));
        writeFileSync(join(outDir, 'robots.txt'), robots(`${g.url}/sitemap.xml`));
        n++;
    }
    console.log(`deploy/hub           sitemap.xml + robots.txt (${hubUrls.length} urls); ${n} game sitemaps`);
}

console.log(failed ? `RESULT: FAIL (${failed} target(s))` : `RESULT: PASS — deploy/ staged (${games.length} game(s)${games.length === GAMES.length ? ' + site' : ''})`);
process.exit(failed ? 1 : 0);

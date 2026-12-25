/**
 * page — renders each game's entry page from ONE shared shell plus the game's own fragment (<game>/page.html).
 * Produces: deploy/<remote>/index.html — the shell's load ramp/watchdog/fatal panel/HUD bridge around the fragment's markup, styles and scripts, plus the SEO block.
 * Consumes: tools/games.mjs (dir/entry/url) and the game's page.html fragment (title, data-sv-game, HUD rows, pad buttons).
 */
// page.mjs — renders each game's entry page from ONE shared shell plus the
// game's own fragment (<game>/page.html).
//
// Every index.html used to be an 80–90% paste of the same boilerplate with UI
// drift: three different fatal screens, three different loading behaviors,
// fake Math.random() loading bars, watchdogs of 10s/10s/15s/none. The shell
// below owns all of it; a fragment declares only what makes the game the
// game — its HUD, its page CSS, its pad buttons, its entry flavor.
//
// Fragment contract (<game>/page.html):
//   <title>…</title>                          required
//   <meta name="sv-loading-text" content="…"> optional (default: LOADING <TITLE>...)
//   <style>…</style>                          zero or more (page CSS)
//   <body data-sv-game="<dir>" …attrs>        required; attrs pass through
//     …markup…                                the HUD; data-sv-stat marks the
//                                             positional updateStats targets
//     <script>…</script>                      zero or more (classic scripts)
//   </body>
// The shell appends the loading overlay, the #fatal[data-sv-fatal] panel, the
// shared inline script and the module entry tag. The build rejects a fragment
// that still hand-rolls any of those.
import { HUB_URL, REPO_URL } from './games.mjs';

const SHELL_CSS = `  html, body { margin: 0; padding: 0; height: 100%; background: var(--sv-bg, #050a10);
               overflow: hidden; font-family: 'Courier New', Courier, monospace; }
  /* the game surface opts out of browser gestures (pinch/double-tap would
     fight the controls) — the PAGE itself stays zoomable (the viewport meta
     no longer locks it; WCAG 1.4.4). The pad sets its own touch-action. */
  [data-sv-root], [data-sv-root] canvas { touch-action: none; }
  /* the visually-hidden page heading (axe: every page needs a real h1) */
  .sv-vh { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
           overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  #page { height: 100%; display: flex; flex-direction: column; align-items: center;
          justify-content: center; gap: 6px; }
  #loading-screen { position: fixed; inset: 0; background: var(--sv-bg, #050a10); z-index: 90;
                    display: flex; flex-direction: column; justify-content: center;
                    align-items: center; pointer-events: none; }
  #loadbar-container { width: 60%; max-width: 420px; height: 16px; border: 2px solid #00ffcc; }
  #loadbar { width: 0%; height: 100%; background: #00ffcc; transition: width 0.2s; }
  #loadtext { color: #00ffcc; font-size: 13px; margin-top: 10px; letter-spacing: 1px; }
  #fatal { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.92);
           color: #ff3333; font-size: 16px; padding: 40px; z-index: 99; text-align: center; }
`;

// One copy of the page behaviors every game used to re-implement (and drift):
// the loading ramp (deterministic — no fake Math.random() progress), the
// pre-load error listener, the load watchdog, the fatal overlay, and the
// positional HUD bridge (the Nth updateStats argument fills the Nth
// [data-sv-stat] element, so each game keeps its exact call signature).
const SHELL_JS = `  window.gameLoaded = false;
  (function () {
    var bar = document.getElementById('loadbar');
    var screen = document.getElementById('loading-screen');
    var pct = 0;
    window.showFatalError = function (msg) {
      clearInterval(tick);
      if (screen) screen.style.display = 'none';
      var el = document.getElementById('fatal');
      if (el) {
        el.dataset.svFatal = '1';
        el.style.display = 'block';
        el.textContent = 'FATAL: ' + msg;
      }
      if (window.svAnnounce) window.svAnnounce('FATAL: ' + msg, true);   // a11y #28
    };
    // deterministic ramp capped at 90% until the game flips gameLoaded
    var tick = setInterval(function () {
      if (window.gameLoaded) {
        clearInterval(tick);
        if (bar) bar.style.width = '100%';
        setTimeout(function () { if (screen) screen.style.display = 'none'; }, 250);
        // a11y #28: name the canvas and announce the load, exactly once
        if (!window.__svNamed) {
          window.__svNamed = true;
          var root = document.querySelector('[data-sv-root]');
          if (root) {
            root.setAttribute('role', 'img');
            root.setAttribute('aria-label', root.getAttribute('data-sv-canvas-label') ||
              document.title + ' — real-time arcade game (canvas)');
          }
          if (window.svAnnounce) window.svAnnounce(document.title + ' loaded.');
        }
        return;
      }
      pct = Math.min(90, pct + 7);
      if (bar) bar.style.width = pct + '%';
    }, 60);
    window.addEventListener('error', function (e) {
      if (!window.gameLoaded) window.showFatalError(e.message);
    });
    setTimeout(function () {
      if (!window.gameLoaded) window.showFatalError('Game failed to load (timeout).');
    }, 15000);
    window.svSetStats = function () {
      var els = document.querySelectorAll('[data-sv-stat]');
      for (var i = 0; i < els.length && i < arguments.length; i++) els[i].textContent = arguments[i];
    };
    window.updateStats = window.svSetStats;
    if (window.matchMedia('(pointer: coarse)').matches) document.body.classList.add('coarse');
  })();
`;

/** Throws the page-build error for a fragment that violates the shell contract. */
function fail(game, why) {
    throw new Error(`page: ${game}: ${why}`);
}

/** Extracts and validates the fragment pieces; returns the parts object. */
function parseFragment(game, fragment) {
    const title = fragment.match(/<title>([\s\S]*?)<\/title>/);
    if (!title) fail(game, 'fragment has no <title>');
    const bodyOpen = fragment.match(/<body([^>]*)>/);
    if (!bodyOpen) fail(game, 'fragment has no <body> tag');
    const bodyClose = fragment.lastIndexOf('</body>');
    if (bodyClose < 0) fail(game, 'fragment has no </body> tag');
    const bodyStart = fragment.indexOf('>', bodyOpen.index) + 1;
    const attrs = bodyOpen[1];
    const gameAttr = attrs.match(/data-sv-game="([^"]*)"/);
    if (!gameAttr) fail(game, 'fragment <body> lacks data-sv-game');
    const gameId = game.split('/').pop();   // the game identity — dir may carry a games/ prefix
    if (gameAttr[1] !== gameId) fail(game, `fragment declares data-sv-game="${gameAttr[1]}", expected "${gameId}"`);
    if (/\bid="fatal"\b|\bdata-sv-fatal\b|\bid="loading-screen"\b/.test(fragment)) {
        fail(game, 'fragment hand-rolls the fatal/loading overlay — the shell owns them');
    }
    if (/<script[^>]*\bsrc=/.test(fragment)) {
        fail(game, 'fragment loads a script by src — only the shell may (sv-embed/phaser/entry)');
    }
    const inner = fragment.slice(bodyStart, bodyClose);
    // hoist classic inline scripts after the shell (a fragment script may
    // override updateStats, which the shell defines)
    const scripts = [];
    const markup = inner.replace(/<script>([\s\S]*?)<\/script>\s*/g, (m, code) => {
        scripts.push(code.trim());
        return '';
    });
    const styles = [...fragment.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1].trim()).join('\n');
    const loadingMeta = fragment.match(/<meta name="sv-loading-text" content="([^"]*)">/);
    const loadingText = loadingMeta
        ? loadingMeta[1]
        : 'LOADING ' + title[1].toUpperCase() + '...';
    return { title: title[1], attrs: attrs.trim(), styles, markup: markup.trim(), scripts, loadingText };
}

/**
 * The SEO/metadata block, rendered from the ONE table (tools/games.mjs —
 * `description` per game) plus the game's own <title>. og.png is a committed
 * 1200x630 screenshot (tools/ogshots.mjs regenerates it).
 */
/** The SEO/metadata block rendered from the ONE table: description, canonical, og/twitter cards, favicon touches, schema.org VideoGame LD. */
function headMeta(game, title) {
    const url = `${game.url}/`;
    const desc = game.description ?? `${title} — a free browser arcade game from Left Coast Games.`;
    const ld = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'VideoGame',
        name: title,
        description: desc,
        url,
        image: `${url}og.png`,
        genre: 'Arcade',
        gamePlatform: 'Web browser',
        applicationCategory: 'Game',
        operatingSystem: 'Any',
        playMode: 'SinglePlayer',
        publisher: { '@type': 'Organization', name: 'Left Coast Games' },
    });
    return `<meta name="description" content="${desc}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Left Coast Games">
<meta property="og:title" content="${title} — Left Coast Games">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${url}og.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<script type="application/ld+json">${ld}</script>`;
}

/**
 * Renders deploy/<remote>/index.html for one game.
 * `game` is the games.mjs entry ({ dir, entry }), `fragment` the raw text of
 * <game>/page.html.
 */
/** Renders deploy/<remote>/index.html: the shared shell around the game's fragment. */
export function renderPage(game, fragment) {
    const f = parseFragment(game.dir, fragment);
    const scripts = f.scripts.map(s => `<script>\n${s}\n</script>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${f.title}</title>
${headMeta(game, f.title)}
<style>
${SHELL_CSS}</style>
${f.styles ? `<style>\n${f.styles}\n</style>\n` : ''}<script src="sv-embed.js"></script>
<script src="phaser4.min.js" defer></script>
<!-- the module entry lives in <head>: module scripts are deferred, so it is
     fetched in PARALLEL with the deferred phaser4.min.js instead of after it
     (build.mjs adds the modulepreload links for the whole graph) -->
<script type="module" src="${game.entry}"></script>
</head>
<body ${f.attrs} data-sv-pauseable data-sv-home="${HUB_URL}" data-sv-source="${REPO_URL}/tree/main/${game.dir}">
<main>
<h1 class="sv-vh">${f.title} — Left Coast Games</h1>
${f.markup}
<div id="loading-screen" role="status">
  <div id="loadbar-container"><div id="loadbar"></div></div>
  <div id="loadtext">${f.loadingText}</div>
</div>
<div id="fatal" data-sv-fatal role="alert"></div>
</main>
<script>
${SHELL_JS}</script>
${scripts ? scripts + '\n' : ''}</body>
</html>
`;
}
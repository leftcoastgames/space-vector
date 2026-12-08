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
import { HUB_URL } from './games.mjs';

const SHELL_CSS = `  html, body { margin: 0; padding: 0; height: 100%; background: var(--sv-bg, #050a10);
               overflow: hidden; font-family: 'Courier New', Courier, monospace; touch-action: none; }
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
    };
    // deterministic ramp capped at 90% until the game flips gameLoaded
    var tick = setInterval(function () {
      if (window.gameLoaded) {
        clearInterval(tick);
        if (bar) bar.style.width = '100%';
        setTimeout(function () { if (screen) screen.style.display = 'none'; }, 250);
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
    if (gameAttr[1] !== game) fail(game, `fragment declares data-sv-game="${gameAttr[1]}", expected "${game}"`);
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
 * Renders deploy/<remote>/index.html for one game.
 * `game` is the games.mjs entry ({ dir, entry }), `fragment` the raw text of
 * <game>/page.html.
 */
export function renderPage(game, fragment) {
    const f = parseFragment(game.dir, fragment);
    const scripts = f.scripts.map(s => `<script>\n${s}\n</script>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<title>${f.title}</title>
<style>
${SHELL_CSS}</style>
${f.styles ? `<style>\n${f.styles}\n</style>\n` : ''}<script src="sv-embed.js"></script>
<script src="phaser4.min.js"></script>
</head>
<body ${f.attrs} data-sv-pauseable data-sv-home="${HUB_URL}">
${f.markup}
<div id="loading-screen">
  <div id="loadbar-container"><div id="loadbar"></div></div>
  <div id="loadtext">${f.loadingText}</div>
</div>
<div id="fatal" data-sv-fatal></div>
<script>
${SHELL_JS}</script>
${scripts ? scripts + '\n' : ''}<script type="module" src="${game.entry}"></script>
</body>
</html>
`;
}
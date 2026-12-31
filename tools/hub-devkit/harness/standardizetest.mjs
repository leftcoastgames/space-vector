/**
 * standardizetest — the site-wide control-interface regression (docs §12 v6).
 * Produces: the verdict that every game displays and plays identically in every configuration — standalone/hosted × pad on/off × desktop/portrait/landscape.
 * Consumes: deploy/ via its own devserver, playwright chromium — a fresh browser per case.
 */
// standardizetest — the site-wide control-interface regression (docs §12 v6).
// EVERY game must display and play identically in EVERY configuration:
//   standalone or hub-hosted × pad on/off × desktop / touch-portrait /
//   touch-landscape. The invariant matrix:
//     GAME set (the data-sv-hud rows; hosted: their hub mirror):
//       pad ON  landscape/desktop -> RIGHT of the game, never under it
//       pad ON  portrait          -> the band's RIGHT half (under the game box,
//                                    but strictly right of the midline)
//       pad OFF                   -> the letterbox BOTTOM row, under the game
//     SYSTEM set (title · status · fullscreen · pad):
//       pad ON  -> LEFT column / band's LEFT half — never the right
//       pad OFF -> the letterbox TOP row, above the game
//     the canvas always equals the contract-sized root (4:3, no clipping);
//     hosted frames render NO chrome of their own (pure game) and the hub
//     mirror carries every row into the same positions as standalone.
//
//   node tools/hub-devkit/harness/standardizetest.mjs   (needs playwright)
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8136;

const GAMES = ['phix', 'pointdefense', 'perilune', 'platinumbelt', 'regolith', 'hivestrike', 'schuss', 'rig'];
const ROUTES = { phix: 'phix', pointdefense: 'pointdefense', perilune: 'perilune', platinumbelt: 'platinumbelt', regolith: 'regolith', hivestrike: 'hivestrike', schuss: 'schuss', rig: 'rig' };
const VIEWPORTS = [
    { name: 'desktop', vp: { width: 1280, height: 800 }, touch: false },
    { name: 'portrait', vp: { width: 430, height: 860 }, touch: true },
    { name: 'landscape', vp: { width: 860, height: 430 }, touch: true },
];

let pass = true;
let n = 0;
const ok = (cond, label, detail = '') => {
    n++;
    if (!cond) { pass = false; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
};

const server = spawn('node', [join(ROOT, 'tools', 'devserver.mjs'), String(PORT)], { stdio: 'ignore' });
process.on('exit', () => server.kill());   // CI-safe: no orphaned devserver on a failure exit
for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/hub/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

// ---- the /list/ fallback page (build of record): no hub tile, footer link ----
{
    const site = readFileSync(join(ROOT, 'site', 'index.html'), 'utf8');
    ok(!/href="\/" class="cell"/.test(site), 'list fallback: no solar-system tile in the grid');
    ok(/Return to Solar System Menu/.test(site), 'list fallback: footer text link present');
}

// a FRESH browser per case (see the launch helper below): one long-lived
// browser's GPU process wedges after ~a dozen WebGL boots — later games never
// reach gameLoaded — and --enable-unsafe-swiftshader keeps boots off the
// driver's GL state entirely, so CI never inherits the machine's GPU mood
const launch = () => chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'] });

// the hub-playable set, from the staged hub build (one source of truth): a
// game is hosted in the matrix only when its body carries a hubPath — the
// COMING SOON worlds (soon: true, hubPath null) have no overlay to open yet
const hubPlayable = await (async () => {
    try {
        const sys = await import(pathToFileURL(join(ROOT, 'deploy', 'hub', 'system.js')).href);
        return new Set((sys.BODIES ?? []).filter((b) => b.hubPath && b.dir).map((b) => b.dir));
    } catch {
        return new Set(GAMES);   // no staged hub build: keep the old host-everything behavior
    }
})();

// geometry facts for one page: where the GAME rows and the SYSTEM set sit
// relative to the game root, and whether the canvas tracks the root. Hosted:
// rows come from the HUB's mirror, the SYSTEM set from the HUB's left block,
// the root/canvas from the frame (which is pure game).
const geometry = (page, inFrame) => page.evaluate((fd) => {
    const frame = fd ? document.getElementById('hub-frame').contentDocument : document;
    const gameRowsScope = fd ? document : frame;
    const root = frame.querySelector('[data-sv-root]');
    if (!root) return { missing: 'data-sv-root' };
    const rr = root.getBoundingClientRect();
    // hosted: the hub's rows live in the PARENT's coordinate system — compare
    // them against the frame element's box (the game area), not the frame's
    // internal root (which is measured in the iframe's own coordinates)
    const gameArea = fd ? document.getElementById('hub-frame').getBoundingClientRect() : rr;
    const canvas = root.querySelector('canvas');
    const cr = canvas ? canvas.getBoundingClientRect() : { width: 0, height: 0 };
    const [aw, ab] = (root.getAttribute('data-sv-aspect') || '4/3').split('/').map(Number);
    const rows = [...gameRowsScope.querySelectorAll('#sv-set-game [data-sv-hud]')];
    const rowPos = rows.map((e) => {
        let r = e.getBoundingClientRect();
        if (!r.width) {
            // a dissolved row (display:contents) has no box — measure the
            // union of its visible pieces instead
            const ks = [...e.children].map((k) => k.getBoundingClientRect()).filter((k) => k.width > 0);
            if (!ks.length) return 'hidden';
            r = { left: Math.min(...ks.map((k) => k.left)), right: Math.max(...ks.map((k) => k.right)),
                  top: Math.min(...ks.map((k) => k.top)), bottom: Math.max(...ks.map((k) => k.bottom)) };
        }
        // VERTICAL first: a justified letterbox row spans the full width and
        // legitimately sits beside the game horizontally — it is still UNDER
        if (r.top >= gameArea.bottom - 2) return 'UNDER';
        if (r.bottom <= gameArea.top + 2) return 'ABOVE';
        if (r.right <= gameArea.left + 2) return 'LEFT';
        if (r.left >= gameArea.right - 2) return 'RIGHT';
        return 'OVERLAP';
    });
    const fs = document.getElementById('sv-set-frame');
    const fsR = fs ? fs.getBoundingClientRect() : null;
    const fsPos = !fsR || !fsR.width ? 'hidden'
        : fsR.right <= gameArea.left + 2 ? 'LEFT'
        : fsR.left >= gameArea.right - 2 ? 'RIGHT'
        : fsR.bottom <= gameArea.top + 2 ? 'ABOVE'
        : fsR.top >= gameArea.bottom - 2 ? 'UNDER' : 'OVERLAP';
    return {
        n: rows.length, rowPos, fsPos,
        fsHalfLeft: fsR ? fsR.right <= window.innerWidth / 2 + 4 : false,
        canvasEq: Math.abs(cr.width - rr.width) < 3 && Math.abs(cr.height - rr.height) < 3,
        aspect: rr.width / Math.max(1, rr.height), aspectW: aw, aspectH: ab,
    };
}, inFrame);

const check = (label, padOn, orient, g, halves, fsHalf) => {
    const portrait = orient === 'portrait';
    // portrait pad-on: the whole pad band sits under the game box — the GAME
    // set must be in the band's RIGHT half, the SYSTEM set its LEFT half
    const rowsOk = padOn
        ? (portrait ? g.rowPos.every((p) => p === 'UNDER') && halves
                    : g.rowPos.every((p) => p === 'RIGHT') && g.n > 0)
        : g.rowPos.every((p) => p === 'UNDER') && g.n > 0;
    const fsOk = padOn
        ? (portrait ? g.fsPos === 'UNDER' && fsHalf : g.fsPos === 'LEFT')
        : g.fsPos === 'ABOVE';
    ok(rowsOk, `${label}: GAME set ${padOn ? (portrait ? 'band RIGHT half' : 'RIGHT of game') : 'letterbox bottom row'}`,
       `n=${g.n} pos=${JSON.stringify(g.rowPos)} halves=${halves}`);
    ok(fsOk, `${label}: SYSTEM set ${padOn ? (portrait ? 'band LEFT half' : 'LEFT column') : 'letterbox top row'}`,
       `fsPos=${g.fsPos} fsHalfLeft=${fsHalf}`);
    ok(g.canvasEq && Math.abs(g.aspect - g.aspectW / g.aspectH) < 0.02,
       `${label}: canvas == root, aspect kept`, `aspect=${g.aspect?.toFixed(3)} eq=${g.canvasEq}`);
};

// ---- layout standard details: one piece per row pad-on, centered group,
// justified letterbox row pad-off, fixed-length bars, no volume sliders ----
const layoutStd = (page, padOn) => page.evaluate((on) => {
    const set = document.getElementById('sv-set-game');
    if (!set) return { missing: 'sv-set-game' };
    const out = { sliders: document.querySelectorAll('#sv-set-game input[type=range]').length };
    const rows = [...set.querySelectorAll('[data-sv-hud]')].filter((e) => getComputedStyle(e).visibility !== 'hidden');
    const vis = (e) => e.getBoundingClientRect().width > 0;
    // pad-off the rows dissolve (display:contents) — the PIECES are the
    // justified items of the letterbox row. EXCEPT bar rows (data-sv-bar):
    // they stay intact boxes and the TRACK is the piece (their fill child is
    // the game's data, never a layout piece)
    const pieces = rows.flatMap((r) => ('svBar' in r.dataset ? [r] : [...r.children])).filter(vis);
    const barPieces = rows.filter((r) => 'svBar' in r.dataset).filter(vis);
    if (on) {
        const col = document.body.classList.contains('sv-sides') ? document.getElementById('sv-side-r') : document.getElementById('sv-btnwrap');
        const cr = col?.getBoundingClientRect();
        if (!cr || !cr.height) return { ...out, missing: 'right column' };
        const rs = pieces.map((e) => e.getBoundingClientRect());
        let overlap = 0;
        for (let i = 1; i < rs.length; i++) if (rs[i].top < rs[i - 1].bottom - 1) overlap++;
        out.ownRows = overlap === 0;
        out.overlap = overlap;
        const els = ['sv-set-game', 'sv-slot', 'sv-tip', 'sv-btns'].map((id) => document.getElementById(id))
            .filter((e) => e && e.offsetHeight > 0);   // display:none surfaces (an empty slot) sit at 0,0
        const top = Math.min(...els.map((e) => e.getBoundingClientRect().top));
        const bot = Math.max(...els.map((e) => e.getBoundingClientRect().bottom));
        out.centerOff = Math.round(Math.abs((top + bot) / 2 - (cr.top + cr.bottom) / 2));
        out.centered = out.centerOff <= 8;
        const setR = set.getBoundingClientRect();
        const tipR = document.getElementById('sv-tip')?.getBoundingClientRect();
        out.noBehind = !tipR || setR.bottom <= tipR.top + 1;
        const barErr = barPieces.map((e) => Math.round(Math.abs(e.getBoundingClientRect().width - cr.width)));
        out.barFull = barErr.every((e) => e <= 6);
        out.barErr = Math.max(0, ...barErr);
        // the joystick is a SQUARE that width-fits its panel
        const joy = document.getElementById('sv-joy');
        if (joy && joy.offsetHeight > 0) {
            const jr = joy.getBoundingClientRect();
            out.joySquare = Math.abs(jr.width - jr.height) <= 2;
            out.joy = [Math.round(jr.width), Math.round(jr.height)];
        }
        // no two visible system buttons share a GENESIS cell
        const sys = [...document.querySelectorAll('#sv-sysbtns :is(button, a)')]
            .filter((e) => e.offsetHeight > 0).map((e) => e.style.gridRow + ',' + e.style.gridColumn);
        out.sysUnique = new Set(sys).size === sys.length;
    } else {
        const rr = set.getBoundingClientRect();
        const prs = pieces.map((e) => e.getBoundingClientRect());
        out.leftGap = prs.length ? Math.round(prs[0].left - rr.left) : 0;
        out.rightGap = prs.length ? Math.round(rr.right - prs[prs.length - 1].right) : 0;
        out.justified = prs.length < 2 || (out.leftGap <= 26 && out.rightGap <= 26);
        const dims = barPieces.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
        // width: the standard 96px piece · height: one text row (~1.5em, 14-20px)
        out.barsFixed = dims.every(([wd, ht]) => Math.abs(wd - 96) <= 3 && ht >= 13 && ht <= 22);
        out.dims = dims;
        // the TOP row is justified the same way: first piece flush left,
        // last piece flush right
        const top = document.getElementById('sv-top');
        const tp = top ? [...top.querySelectorAll('#sv-set-frame > *')]
            .filter(vis).map((e) => e.getBoundingClientRect()) : [];
        out.topJustified = tp.length < 2 || (Math.round(tp[0].left - rr.left) <= 26 && Math.round(rr.right - tp[tp.length - 1].right) <= 26);
    }
    return out;
}, padOn);

// ---- standalone: every game × pad × viewport --------------------------------
for (const v of VIEWPORTS) {
    for (const padOn of [true, false]) {
        for (const game of GAMES) {
            // a FRESH browser + context per case — see the launch helper note above (#15)
            const browser = await launch();
            const ctx = await browser.newContext({ bypassCSP: true, viewport: v.vp, hasTouch: v.touch, isMobile: v.touch });
            const page = await ctx.newPage();
            page.on('pageerror', (e) => { pass = false; console.log(`  FAIL  ${v.name} ${game} pageerror — ${String(e?.message).slice(0, 120)}`); });
            const label = `${v.name} ${padOn ? 'pad-on' : 'pad-off'} ${game} standalone`;
            try {
                await page.addInitScript((on) => { try { localStorage.setItem('sv.pad', on ? 'on' : 'off'); } catch (e) { /* private */ } }, padOn);
                await page.goto(`http://127.0.0.1:${PORT}/${ROUTES[game]}/`, { waitUntil: 'load' });
                await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 });
                await page.waitForTimeout(1300);
                const g = await geometry(page, null);
                const halves = await page.evaluate(() => {
                    const rows = [...document.querySelectorAll('#sv-set-game [data-sv-hud]')];
                    const midX = innerWidth / 2;
                    return rows.length > 0 && rows.every((e) => e.getBoundingClientRect().left >= midX - 4);
                });
                check(label, padOn, v.name, g, halves, g.fsHalfLeft);
                const std = await layoutStd(page, padOn);
                ok(std.sliders === 0, `${label}: no volume slider in the GAME set`, `sliders=${std.sliders}`);
                if (std.missing) ok(false, `${label}: layout standard`, std.missing);
                else if (padOn) {
                    ok(std.ownRows, `${label}: each game-info piece on its own row`, `overlap=${std.overlap}`);
                    ok(std.centered, `${label}: [info + tooltip + buttons] centered in the column`, `off=${std.centerOff}px`);
                    ok(std.noBehind, `${label}: nothing behind the tooltip/buttons`);
                    ok(std.barFull, `${label}: bars exactly the column width`, `err=${std.barErr}px`);
                } else {
                    ok(std.justified, `${label}: letterbox game info justified`, `l=${std.leftGap} r=${std.rightGap}`);
                    ok(std.barsFixed, `${label}: bars are the standard 96px`, `dims=${JSON.stringify(std.dims)}`);
                }
                // button standard: ≤4 characters everywhere; system buttons are
                // the gamepad button's twin (same cell metrics) while the pad is
                // on. #hub-about is exempt: ABOUT is the user's authored word
                // (the authorship law) and the cap is a compactness rule, not a
                // law on the user's vocabulary.
                const btn = await page.evaluate(() => {
                    const all = [...document.querySelectorAll('.sv-tbtn, .sv-sbtn')];
                    const long = all.filter((b) => (b.textContent || '').trim().length > 4 && b.id !== 'hub-about')
                        .map((b) => (b.dataset.id || b.id || b.textContent) + ':' + (b.textContent || '').trim());
                    const pad0 = [...document.querySelectorAll('#sv-btns .sv-tbtn')].find((b) => b.offsetHeight > 0);
                    const sys0 = [...document.querySelectorAll('#sv-sysbtns :is(button, a)')].find((b) => b.offsetHeight > 0);
                    const p0 = pad0?.getBoundingClientRect();
                    const s0 = sys0?.getBoundingClientRect();
                    // the pad grid's column count follows its button count
                    // (2-button pads use 2 wider cells); the SYSTEM grid is
                    // always 3 columns — so WIDTH parity is asserted only
                    // when the counts agree; HEIGHT always matches (same
                    // padding + typography)
                    const padCols = getComputedStyle(document.getElementById('sv-btns')).gridTemplateColumns.split(' ').length;
                    const sysCols = getComputedStyle(document.getElementById('sv-sysbtns')).gridTemplateColumns.split(' ').length;
                    let sizeOk = true;
                    if (p0 && s0) {
                        const heightOk = Math.abs(p0.height - s0.height) <= 2;
                        const widthOk = padCols === sysCols ? Math.abs(p0.width - s0.width) <= 2 : true;
                        sizeOk = heightOk && widthOk;
                    }
                    return { long, sizeOk };
                });
                ok(btn.long.length === 0, `${label}: every button label ≤4 chars`, JSON.stringify(btn.long));
                if (padOn) ok(btn.sizeOk, `${label}: system buttons match gamepad button size`);
                if (padOn) {
                    ok(std.joySquare !== false, `${label}: joystick is a square`, `joy=${JSON.stringify(std.joy)}`);
                    ok(std.sysUnique !== false, `${label}: system grid cells unique`);
                } else {
                    ok(std.topJustified, `${label}: letterbox top row justified`);
                }
            } catch (e) {
                ok(false, label, `boot failed: ${String(e?.message).slice(0, 80)}`);
                const fatal = await page.evaluate(() => document.getElementById('fatal')?.textContent ?? '').catch(() => '');
                if (fatal) console.log(`        fatal: ${fatal.slice(0, 120)}`);
            }
            await page.close();
            await ctx.close();
            await browser.close();
        }
    }
}

// ---- hosted: the hub mirrors every game into the SAME positions -------------
for (const v of VIEWPORTS) {
    for (const padOn of [true, false]) {
        const browser = await launch();   // fresh browser per case, as standalone (#15)
        const ctx = await browser.newContext({ bypassCSP: true, viewport: v.vp, hasTouch: v.touch, isMobile: v.touch });
        const page = await ctx.newPage();
        page.on('pageerror', (e) => { pass = false; console.log(`  FAIL  ${v.name} hosted pageerror — ${String(e?.message).slice(0, 120)}`); });
        await page.addInitScript((on) => { try { localStorage.setItem('sv.pad', on ? 'on' : 'off'); } catch (e) { /* private */ } }, padOn);
        await page.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
        await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
        await page.waitForTimeout(800);
        for (const game of GAMES) {
            if (!hubPlayable.has(game)) {
                console.log(`  skip  ${v.name} ${padOn ? 'pad-on' : 'pad-off'} ${game} hosted — not hub-playable (coming soon)`);
                continue;
            }
            const label = `${v.name} ${padOn ? 'pad-on' : 'pad-off'} ${game} hosted`;
            try {
                await page.evaluate((id) => {
                    const scene = window.solarDebug.scene();
                    const body = (scene.menuBodies || []).find((b) => b.id === id);
                    if (!body) throw new Error('no menu body ' + id);
                    scene.openGame(body);
                }, game);
                await page.waitForFunction(
                    `document.getElementById('hub-overlay-state')?.textContent === 'RUNNING'`, null, { timeout: 20000 },
                ).catch(() => {});
                await page.waitForTimeout(1200);
                const opened = await page.evaluate(() => document.body.classList.contains('sv-playing'));
                if (!opened) throw new Error('the game never opened (state never reached RUNNING)');
                await page.waitForFunction(() => {
                    const d = document.getElementById('hub-frame').contentDocument;
                    return !!d && !!d.querySelector('[data-sv-root]') && !!d.querySelector('[data-sv-root] canvas');
                }, null, { timeout: 20000 });
                await page.waitForTimeout(1000);
                const g = await geometry(page, true);
                const halves = await page.evaluate(() => {
                    const rows = [...document.querySelectorAll('#sv-hudmirror [data-sv-hud]')];
                    const midX = innerWidth / 2;
                    return rows.length > 0 && rows.every((e) => e.getBoundingClientRect().left >= midX - 4);
                });
                const framePure = await page.evaluate(() => {
                    const d = document.getElementById('hub-frame').contentDocument;
                    const rows = [...d.querySelectorAll('[data-sv-hud]')];
                    const gone = rows.every((e) => getComputedStyle(e).visibility === 'hidden');
                    const root = d.querySelector('[data-sv-root]').getBoundingClientRect();
                    const fr = document.getElementById('hub-frame').getBoundingClientRect();
                    return { gone, fills: Math.abs(root.width - fr.width) < 3 && Math.abs(root.height - fr.height) < 3 };
                });
                check(label, padOn, v.name, g, halves, g.fsHalfLeft);
                ok(framePure.gone && framePure.fills, `${label}: hosted frame is pure game`, JSON.stringify(framePure));
                const stdH = await layoutStd(page, padOn);
                ok(stdH.sliders === 0, `${label}: no volume slider in the mirror`, `sliders=${stdH.sliders}`);
                if (stdH.missing) ok(false, `${label}: layout standard (hosted)`, stdH.missing);
                else if (padOn) {
                    ok(stdH.ownRows, `${label}: each game-info piece on its own row`, `overlap=${stdH.overlap}`);
                    ok(stdH.centered, `${label}: [info + tooltip + buttons] centered in the column`, `off=${stdH.centerOff}px`);
                    ok(stdH.noBehind, `${label}: nothing behind the tooltip/buttons`);
                    ok(stdH.barFull, `${label}: bars exactly the column width`, `err=${stdH.barErr}px`);
                } else {
                    ok(stdH.justified, `${label}: letterbox game info justified`, `l=${stdH.leftGap} r=${stdH.rightGap}`);
                    ok(stdH.barsFixed, `${label}: bars are the standard 96px, one text row tall`, `dims=${JSON.stringify(stdH.dims)}`);
                    ok(stdH.topJustified, `${label}: letterbox top row justified`);
                }
                // the hub's own system rows: session fits, SOI pieces stack
                // pad-on / flow inline pad-off (hidden while a game is open),
                // PD stats read true values
                const hubRows = await page.evaluate(() => {
                    const soi = document.getElementById('hub-soi-line');
                    const kids = soi ? [...soi.children].filter((e) => e.offsetHeight > 0) : [];
                    const sess = document.getElementById('hub-session');
                    const frame = document.getElementById('hub-frame').contentDocument;
                    const stats = frame ? [...frame.querySelectorAll('[data-sv-stat]')].map((s) => s.textContent) : [];
                    return { playing: document.body.classList.contains('sv-playing'),
                             soiRows: kids.length, soiH: soi ? Math.round(soi.getBoundingClientRect().height) : 0,
                             sessFits: !sess || sess.scrollWidth <= sess.clientWidth + 1, stats };
                });
                ok(hubRows.sessFits, `${label}: session row fits the panel`);
                if (hubRows.playing) {
                    if (game === 'pointdefense') {
                        ok(hubRows.stats[2] === '1' && hubRows.stats[3] === '24',
                           `${label}: PD stats in true order (WAVE=level, BUILDINGS=24)`, `stats=${JSON.stringify(hubRows.stats)}`);
                    }
                } else {
                    if (padOn) ok(hubRows.soiRows >= 2 && hubRows.soiH >= 24, `${label}: SOI name and speed on separate rows`, `rows=${hubRows.soiRows} h=${hubRows.soiH}`);
                    else ok(hubRows.soiRows >= 2 && hubRows.soiH < 22, `${label}: SOI pieces flow inline in the letterbox`, `rows=${hubRows.soiRows} h=${hubRows.soiH}`);
                }
                // hub-side: labels ≤4 (#hub-about exempt: the user's authored
                // word), system cells == pad cells, the SYSTEM
                // rows are plain (no chips), title hidden, RUNNING said once
                const hub = await page.evaluate(() => {
                    const all = [...document.querySelectorAll('.sv-tbtn, .sv-sbtn')];
                    const long = all.filter((b) => (b.textContent || '').trim().length > 4 && b.id !== 'hub-about')
                        .map((b) => (b.dataset.id || b.id || b.textContent) + ':' + (b.textContent || '').trim());
                    const pad0 = [...document.querySelectorAll('#sv-btns .sv-tbtn')].find((b) => b.offsetHeight > 0);
                    const sys0 = [...document.querySelectorAll('#sv-sysbtns :is(button, a)')].find((b) => b.offsetHeight > 0);
                    const p0 = pad0?.getBoundingClientRect();
                    const s0 = sys0?.getBoundingClientRect();
                    const padCols = getComputedStyle(document.getElementById('sv-btns')).gridTemplateColumns.split(' ').length;
                    const sysCols = getComputedStyle(document.getElementById('sv-sysbtns')).gridTemplateColumns.split(' ').length;
                    const sizeOk = !p0 || !s0 || Math.abs(p0.height - s0.height) <= 2 &&
                        (padCols === sysCols ? Math.abs(p0.width - s0.width) <= 2 : true);
                    const title = document.getElementById('sv-title');
                    const frame = document.getElementById('sv-set-frame');
                    // count VISIBLE occurrences (a display:none #sv-status still
                    // carries the string in textContent)
                    const visible = [...frame.querySelectorAll('*')]
                        .filter((e) => !e.children.length &&
                                       getComputedStyle(e).display !== 'none' &&
                                       getComputedStyle(e).visibility !== 'hidden')
                        .map((e) => e.textContent).join(' ');
                    const runningCount = visible.split('RUNNING').length - 1;
                    const playing = document.body.classList.contains('sv-playing');
                    const rows = ['hub-soi-line', 'hub-session'].map((id) => document.getElementById(id)).filter(Boolean);
                    return { long, sizeOk,
                             titleHidden: !title || getComputedStyle(title).display === 'none',
                             runningCount, playing,
                             rowsPlain: rows.every((e) => getComputedStyle(e).borderTopWidth === '0px') };
                });
                ok(hub.long.length === 0, `${label}: every button label ≤4 chars`, JSON.stringify(hub.long));
                if (padOn) ok(hub.sizeOk, `${label}: system buttons match gamepad button size`);
                ok(hub.titleHidden, `${label}: hub title hidden (redundant)`);
                if (hub.playing) ok(hub.runningCount <= 1, `${label}: RUNNING appears at most once`, `n=${hub.runningCount}`);
                ok(hub.rowsPlain, `${label}: system info rows are plain (no chips)`);
                // the mirror must render as ONE letterbox row pad-off (the
                // clones used to wrap into multiple rows — each demanded the
                // full row width)
                if (!padOn) {
                    const single = await page.evaluate(() => {
                        // the mirror's PIECES are the justified items (the rows
                        // themselves are display:contents in the letterbox)
                        const rows = [...document.querySelectorAll('#sv-hudmirror [data-sv-hud] > *')]
                            .filter((e) => e.getBoundingClientRect().width > 0);
                        if (rows.length === 0) return { ok: false, n: 0 };
                        // one ROW = vertical centers aligned (the row centers
                        // items of differing heights, e.g. volume sliders) and
                        // every piece inside #sv-bottom's box
                        const centers = rows.map((e) => {
                            const r = e.getBoundingClientRect();
                            return r.top + r.height / 2;
                        });
                        const spread = Math.max(...centers) - Math.min(...centers);
                        const bot = document.getElementById('sv-bottom').getBoundingClientRect();
                        const inside = rows.every((e) => {
                            const r = e.getBoundingClientRect();
                            return r.top >= bot.top - 2 && r.bottom <= bot.bottom + 2;
                        });
                        return { ok: (rows.length === 1 || spread <= 3) && inside,
                                 n: rows.length, spread: Math.round(spread), botH: Math.round(bot.height) };
                    });
                    ok(single.ok, `${label}: hosted mirror is ONE letterbox row`, JSON.stringify(single));
                }
                await page.evaluate(() => document.getElementById('hub-frame')?.contentDocument?.getElementById('sv-pause-quit')?.click());
                await page.waitForTimeout(400);
            } catch (e) {
                ok(false, label, `failed: ${String(e?.message).slice(0, 80)}`);
                await page.evaluate(() => document.getElementById('hub-frame')?.contentDocument?.getElementById('sv-pause-quit')?.click()).catch(() => {});
                await page.waitForTimeout(300);
            }
        }
        await page.close();
        await ctx.close();
        await browser.close();
    }
}

server.kill();
console.log('');
if (!pass) { console.log(`RESULT: FAIL (${n} checks)`); process.exit(1); }
console.log(`RESULT: PASS — the control interface is identical across ${n} game × context × pad × orientation checks`);

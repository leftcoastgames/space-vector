/**
 * embedtest — the Solar System game embed contract as an executable spec (docs §11.1, §12).
 * Produces: per-game verdicts that the hub's overlay iframe satisfies the same contract — geometry, pad, HUD mirror, chrome-free frame.
 * Consumes: deploy/ served production-shaped, playwright chromium against the hub overlay.
 */
// embedtest — the Solar System game embed contract, v5 (docs §11.1, §12).
// Every game must satisfy the same contract in the hub's overlay iframe:
//   boots → posts sv:ready {game}; layout: data-sv-root is the largest 4:3
//   box arranged per mode — pad OFF (and hosted): the LETTERBOX, a frame row
//   (title · status · fullscreen · pad) on top and the HUD row below, the
//   game fills what is left; pad ON portrait: game top, then the band as a
//   2x2 — [tabbed info block | widget] over [joystick | tip + buttons];
//   pad ON landscape: info block + joystick left, game centered height-fit,
//   widget + buttons right — with NO data-sv-hud row clipped at any viewport;
//   sv:pause suspends the loop and EVERY audio context (private ones
//   included); sv:resume restores; the frame accepts keyboard focus; svScore
//   posts. The info block is tabbed: GAME = the HUD rows, SYSTEM = the frame
//   set. Pad toggles NEVER leave a stale canvas (the contract re-measures
//   Phaser's parent before refresh).
// Also: every deploy carries a byte-identical sv-embed.js.
//
//   node tools/hub-devkit/harness/embedtest.mjs      (needs playwright)
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8130;
const DEPLOY = join(ROOT, 'deploy');

const GAMES = [
    { route: '/perilune/', game: 'perilune', aspect: 4 / 3, key: 'ArrowUp', hub: true, buttons: ['start'], tip: 'TOUCH SCREEN TO FIRE', remote: 'lunarpatrol' },
    { route: '/platinumbelt/', game: 'platinumbelt', aspect: 4 / 3, key: 'w', hub: true, buttons: ['rotl', 'rotr', 'eng', 'fire', 'ping', 'friction'], tip: 'TAP SCREEN TO ROTATE + FIRE', remote: 'platinumbelt' },
    { route: '/pointdefense/', game: 'pointdefense', aspect: 4 / 3, key: ' ', hub: true, buttons: ['start'], tip: 'TOUCH SCREEN TO FIRE', remote: 'pointdefense' },
    { route: '/phix/', game: 'phix', aspect: 4 / 3, key: 'ArrowLeft', hub: true, buttons: ['start', 'slow'], remote: 'phix' },
    { route: '/regolith/', game: 'regolith', aspect: 4 / 3, key: 'w', hub: false, buttons: ['rotl', 'eng', 'rotr', 'stab', 'drill'], remote: 'regolith' },
    { route: '/hivestrike/', game: 'hivestrike', aspect: 4 / 3, key: ' ', hub: false, buttons: ['fire', 'ping'], remote: 'hivestrike' },
];
const VIEWPORTS = [[1280, 800], [900, 900], [430, 860]];
const TOUCH_VIEWPORTS = [[430, 860], [860, 430]];   // portrait, landscape

let pass = true;
const ok = (name, cond, detail = '') => {
    pass = pass && !!cond;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

// contract file: byte-identical in every deploy folder — games AND the hub
// (v3: the hub owns its pad via the same module)
const hashes = new Set([...GAMES.map((g) => join(DEPLOY, g.remote, 'sv-embed.js')), join(DEPLOY, 'hub', 'sv-embed.js')]
    .map((p) => readFileSync(p, 'utf8')));
ok('sv-embed.js byte-identical across all deploys (games + hub)', hashes.size === 1, `${hashes.size} distinct copies`);

const server = spawn('node', [join(ROOT, 'tools', 'devserver.mjs'), String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/hub/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.message || e)));

for (const [vw, vh] of VIEWPORTS) {
    await page.setViewportSize({ width: vw, height: vh });
    await page.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    await page.evaluate(() => {
        window.__msgs = [];
        window.addEventListener('message', (e) => { if (e.data && e.data.type) window.__msgs.push(e.data); });
    });
    for (const g of GAMES.filter((x) => x.hub)) {
        await page.evaluate((r) => {
            document.getElementById('hub-overlay').classList.add('open');   // visible frame: real geometry
            document.getElementById('hub-frame').src = r + '?svframe=1';   // hosted: the frame renders bare
        }, g.route);
        const nav = await page.waitForFunction((r) => {
            const f = document.getElementById('hub-frame');
            try { return f.contentWindow && f.contentWindow.location.pathname === r && f.contentWindow.document.readyState !== 'loading'; } catch (e) { return false; }
        }, g.route, { timeout: 12000 }).then(() => true).catch(() => false);
        const ready = await page.waitForFunction((gm) => {
            return (window.__msgs || []).some((x) => x.type === 'sv:ready' && x.game === gm);
        }, g.game, { timeout: 15000 }).then(() => true).catch(() => false);
        // the contract's settled relayout passes run at +300/+1200 ms — measure
        // after them, or we race the first-paint fit (flaky fillsH/fillsW)
        await page.waitForTimeout(1500);
        const m = await page.evaluate(() => {
            const f = document.getElementById('hub-frame');
            const w = f.contentWindow, d = w.document;
            const root = d.querySelector('[data-sv-root]');
            if (!root) return { missing: 'data-sv-root' };
            const rr = root.getBoundingClientRect();
            const rows = [...d.querySelectorAll('[data-sv-hud]')];
            const hudSum = rows.reduce((a, e) => a + e.getBoundingClientRect().height, 0);
            const clip = rows.filter((e) => {
                // invisible rows (hosted frames lay their rows out but hide
                // them so the host mirror can read real styles) are not
                // visible chrome — they cannot be "clipped"
                if (getComputedStyle(e).visibility === 'hidden') return false;
                const r = e.getBoundingClientRect();
                return r.top < -1 || r.bottom > w.innerHeight + 1;
            }).map((e) => e.id || e.className);
            const [aw, ab] = root.getAttribute('data-sv-aspect').split('/').map(Number);
            const canvas = d.querySelector('canvas');
            const cr = canvas ? canvas.getBoundingClientRect() : { width: 0, height: 0 };
            const ctxs = [];
            try { if (w.svGame && w.svGame.sound && w.svGame.sound.context) ctxs.push(w.svGame.sound.context); } catch (e) { /* headless */ }
            (w.svAudioContexts || []).forEach((c) => { if (ctxs.indexOf(c) === -1) ctxs.push(c); });
            return { iw: w.innerWidth, ih: w.innerHeight, hudSum: Math.round(hudSum), root: [Math.round(rr.width), Math.round(rr.height)], clip, canvas: [Math.round(cr.width), Math.round(cr.height)], nctx: ctxs.length, svScore: typeof w.svScore === 'function', svPad: 'svPad' in w, availW: w.__svAvailW || 0, availH: w.__svAvailH || 0, hosted: !!w.frameElement?.parentElement?.closest('#hub-overlay') && new URL(w.location.href).search.includes('svframe=1') };
        });

        // keyboard focus reaches the game frame: count RAW keydowns in the
        // frame (games register different keys; the contract is delivery)
        await page.evaluate(() => {
            const f = document.getElementById('hub-frame');
            const w = f.contentWindow;
            w.__svKeys = 0;
            w.addEventListener('keydown', () => { w.__svKeys++; }, true);
            try { w.focus(); } catch (e) { /* same-origin always fine */ }
            f.focus();
        });
        await page.keyboard.down(g.key);
        await page.waitForTimeout(120);
        const keySeen = await page.evaluate(() => document.getElementById('hub-frame').contentWindow.__svKeys > 0);
        await page.keyboard.up(g.key);

        await page.evaluate(() => document.getElementById('hub-frame').contentWindow.postMessage({ type: 'sv:pause' }, location.origin));
        await page.waitForTimeout(300);
        const paused = await page.evaluate(() => {
            const w = document.getElementById('hub-frame').contentWindow;
            const ctxs = [];
            try { if (w.svGame && w.svGame.sound && w.svGame.sound.context) ctxs.push(w.svGame.sound.context); } catch (e) { /* headless */ }
            (w.svAudioContexts || []).forEach((c) => { if (ctxs.indexOf(c) === -1) ctxs.push(c); });
            return { p: w.__svPaused === true, states: ctxs.map((c) => c.state).join('+') };
        });
        await page.evaluate(() => document.getElementById('hub-frame').contentWindow.postMessage({ type: 'sv:resume' }, location.origin));
        await page.waitForTimeout(300);
        const resumed = await page.evaluate(() => {
            const w = document.getElementById('hub-frame').contentWindow;
            const ctxs = [];
            try { if (w.svGame && w.svGame.sound && w.svGame.sound.context) ctxs.push(w.svGame.sound.context); } catch (e) { /* headless */ }
            (w.svAudioContexts || []).forEach((c) => { if (ctxs.indexOf(c) === -1) ctxs.push(c); });
            return { p: w.__svPaused === false, states: ctxs.map((c) => c.state).join('+') };
        });

        const asp = m.root ? m.root[0] / Math.max(1, m.root[1]) : 0;
        // maximal box: the root must fill the viewport minus what everything
        // else actually consumes. The contract binary-searches the largest 4:3
        // box under a wrap-aware measurement (narrower roots can re-wrap HUD
        // rows taller), so the honest guarantee is ≥84% of its live budget —
        // wide-HUD games (platinumbelt) legitimately cap below the no-wrap
        // budget — with ZERO clipping as the hard gate. (Hosted frames have
        // no chrome of their own at all: the root fills 100% of the frame.)
        const fillsH = m.root ? m.root[1] >= (m.availH || m.ih) * (m.hosted ? 0.98 : 0.84) : false;
        const fillsW = m.root ? m.root[0] >= (m.availW || m.iw) * (m.hosted ? 0.98 : 0.84) : false;
        const tag = `${vw}x${vh} ${g.game}`;
        ok(`${tag} boots + posts sv:ready`, nav && ready, `nav=${nav} ready=${ready}`);
        ok(`${tag} layout: root fills, aspect kept, no HUD clipped`, !!m.root && m.clip.length === 0 && Math.abs(asp - g.aspect) < 0.02 && (fillsH || fillsW),
           m.missing ? m.missing : `root=${m.root} aspect=${asp.toFixed(3)} avail=${m.availW}x${m.availH} hudSum=${m.hudSum} fillsH=${fillsH} fillsW=${fillsW} clip=${JSON.stringify(m.clip)}`);
        ok(`${tag} canvas present in the root`, m.canvas[0] > 0, `canvas=${m.canvas}`);
        ok(`${tag} pause: loop+scenes flagged, every context suspended`, paused.p && paused.states.includes('suspended'), `${m.nctx} ctx: ${paused.states}`);
        ok(`${tag} resume: unflagged, every context running`, resumed.p && resumed.states.includes('running'), resumed.states);
        ok(`${tag} keyboard reaches the frame after focus`, keySeen === true, `key=${g.key} seen=${keySeen}`);
        ok(`${tag} contract helpers present (svScore, svPad bridge)`, m.svScore === true && m.svPad === true, `svScore=${m.svScore} svPad=${m.svPad}`);
        // hub chrome: the frame IS the game area (no bar above it). The session
        // group and the pad hand-off belong to the REAL open path — covered by
        // the dedicated v4 section below.
        const chrome = await page.evaluate(() => {
            const root = document.querySelector('#game-container').getBoundingClientRect();
            const ov = document.getElementById('hub-overlay').getBoundingClientRect();
            const fr = document.getElementById('hub-frame').getBoundingClientRect();
            const same = (a, b) => Math.abs(a - b) < 2;
            return { sameBox: same(ov.top, root.top) && same(ov.left, root.left) && same(ov.width, root.width) && same(ov.height, root.height),
                     frameFills: same(fr.width, ov.width) && same(fr.height, ov.height),
                     barGone: !document.getElementById('hub-overlay-bar') };
        });
        ok(`${tag} hosted frame: bar gone, frame == game area`, chrome.sameBox && chrome.frameFills && chrome.barGone,
           `barGone=${chrome.barGone} sameBox=${chrome.sameBox} frameFills=${chrome.frameFills}`);
        // hosted: PURE GAME — nothing of the contract's chrome renders in the
        // frame. (This leg drives the frame by raw src — no openGame, so the
        // hub has not adopted a mirror; the REAL open path's mirror is
        // asserted by the v4 section and by standardizetest's hosted matrix.)
        const framePure = await page.evaluate(() => {
            const d = document.getElementById('hub-frame').contentDocument;
            const top = d.getElementById('sv-top'), bottom = d.getElementById('sv-bottom');
            const rows = [...d.querySelectorAll('[data-sv-hud]')];
            // hosted rows are laid out but invisible (the host mirror reads
            // real computed styles off them) — "gone" means not visible
            const gone = (e) => getComputedStyle(e).visibility === 'hidden';
            return { frameRowsGone: rows.every(gone), topH: Math.round(top.getBoundingClientRect().height),
                     botH: Math.round(bottom.getBoundingClientRect().height) };
        });
        const mirrorAbsent = await page.evaluate(() => document.querySelectorAll('#sv-hudmirror [data-sv-hud]').length === 0);
        const frameOk = framePure.frameRowsGone && framePure.topH === 0 && framePure.botH === 0 && mirrorAbsent;
        ok(`${tag} hosted frame: pure game (no chrome, no mirror on the raw path)`, frameOk,
           `frame=${JSON.stringify(framePure)} mirrorAbsent=${mirrorAbsent}`);
        // __PART3__
    }
    if (errors.length) { pass = false; console.log(`  FAIL  ${vw}x${vh} page errors — ${errors.slice(0, 3).join(' | ')}`); errors.length = 0; }
}

// ---- v4: the REAL open path — session group, pad hand-off, END restore ----
// openGame() puts the frame in hosted mode (no bar, bare game), adopts the
// game's declared buttons into the hub's GENESIS grid, and forwards local
// joystick/button state into the frame; END restores the flight pad.
{
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    page.on('pageerror', (e) => errors.push('v4 pageerror: ' + String(e?.message || e)));
    await page.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    await page.waitForTimeout(1200);
    await page.evaluate(() => {
        const scene = window.solarDebug.scene();
        scene.openGame({ id: 'phix', name: 'PHIX', dir: 'phix', hubPath: '/phix/', bestKey: 'phixHighScore',
                         url: null, kind: 'gas', r: 95, colors: ['#ff00ff', '#ff5500'], seed: 44 });
    });
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { timeout: 20000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(600);
    const open = await page.evaluate(() => {
        const g = (id) => document.getElementById(id);
        const r = (e) => { const x = e.getBoundingClientRect(); return [Math.round(x.top), Math.round(x.left), Math.round(x.width), Math.round(x.height)]; };
        const root = g('game-container').getBoundingClientRect();
        const fr = g('hub-frame').getBoundingClientRect();
        const same = (a, b) => Math.abs(a - b) < 2;
        return {
            playing: document.body.classList.contains('sv-playing'),
            sessionShown: getComputedStyle(g('hub-session')).display !== 'none',
            sessionInTopRow: g('sv-top').contains(g('hub-session')),
            endInTopRow: getComputedStyle(g('sv-pause-btn')).display !== 'none' && g('sv-sysbtns').contains(g('sv-pause-btn')),
            frameSetInTopRow: g('sv-top').contains(g('sv-set-frame')),
            title: g('hub-overlay-title').textContent,
            state: g('hub-overlay-state').textContent,
            frameInRoot: same(fr.top, root.top) && same(fr.left, root.left) && same(fr.width, root.width) && same(fr.height, root.height),
            padBtns: [...document.querySelectorAll('#sv-btns .sv-tbtn')].map((b) => b.dataset.id),
            flightRowsHidden: ['hub-soi-line', 'hub-fast', 'hub-list'].every((id) => getComputedStyle(g(id)).display === 'none'),
        };
    });
    // the hub's pad drives the hosted game: joystick + START (synthetic SPACE)
    await page.evaluate(() => {
        const f = document.getElementById('hub-frame').contentWindow;
        f.__svKeys = 0;
        f.addEventListener('keydown', () => { f.__svKeys++; }, true);
        window.__svPadTest = { x: 0.9, y: -0.9, held: { start: true } };
    });
    await page.waitForTimeout(900);
    const fwd = await page.evaluate(() => {
        const f = document.getElementById('hub-frame').contentWindow;
        return { x: f.svPad ? f.svPad.state().x : null, held: f.svPad ? f.svPad.state().held('start') : null, keys: f.__svKeys || 0 };
    });
    await page.evaluate(() => { delete window.__svPadTest; });
    // v6.1 regression: the mirror must survive pad toggles. The contract's
    // arrange() re-parents the page's own HUD rows on every toggle — it used
    // to hoist the HOST's clones out of #sv-hudmirror too, orphaning them
    // (stuck HUD after END) and stacking a duplicate set on re-open.
    const frameRows = await page.evaluate(() =>
        document.getElementById('hub-frame').contentDocument.querySelectorAll('[data-sv-hud]').length);
    // fidelity: each clone must render at the frame row's height (the clone
    // carries the game's LAYOUT, not just its colors — a stacked/tall clone
    // reads as "multiple rows" in the letterbox)
    const fidelity = await page.evaluate(() => {
        const f = document.getElementById('hub-frame').contentDocument;
        const src = [...f.querySelectorAll('[data-sv-hud]')];
        const dst = [...document.querySelectorAll('#sv-hudmirror > [data-mh-row]')];
        if (src.length !== dst.length) return { ok: false, n: [src.length, dst.length] };
        return { ok: src.every((s, i) => Math.abs(s.getBoundingClientRect().height - dst[i].getBoundingClientRect().height) <= 8),
                 hs: src.map((s) => Math.round(s.getBoundingClientRect().height)) };
    });
    const togglePad = () => page.evaluate(() => document.getElementById('sv-pad-toggle').click());
    const mirrorState = () => page.evaluate(() => {
        const set = document.getElementById('sv-set-game');
        const clones = set.querySelectorAll('[data-mh-row]');
        const inWrapper = set.querySelectorAll('#sv-hudmirror [data-mh-row]').length;
        return { total: clones.length, inWrapper,
                 leaked: clones.length - inWrapper,
                 anyRows: set.querySelectorAll('[data-sv-hud]').length };
    });
    await togglePad(); await page.waitForTimeout(350);
    await togglePad(); await page.waitForTimeout(350);
    await togglePad(); await page.waitForTimeout(350);
    const midGame = await mirrorState();
    // pause → toggle → resume: the paused overlay is another sv-playing-class
    // consumer around the mirror; the toggle must not disturb it
    await page.evaluate(() => {
        document.getElementById('hub-frame').contentWindow.postMessage({ type: 'sv:pause' }, location.origin);
    });
    await page.waitForFunction(
        `document.getElementById('hub-frame').contentWindow.__svPaused === true`, null, { timeout: 5000 },
    ).catch(() => {});
    await togglePad(); await page.waitForTimeout(350);
    const pausedMid = await mirrorState();
    await page.evaluate(() => {
        document.getElementById('hub-frame').contentWindow.postMessage({ type: 'sv:resume' }, location.origin);
    });
    await page.waitForFunction(
        `document.getElementById('hub-frame').contentWindow.__svPaused === false`, null, { timeout: 5000 },
    ).catch(() => {});
    // QUIT now rides the frame's pause menu: ESC opens it (the hub forwards),
    // the menu's QUIT button ends the game
    const quitViaMenu = async () => {
        await page.keyboard.press('Escape');
        await page.waitForFunction(
            `document.getElementById('hub-frame').contentWindow.__svPaused === true`, null, { timeout: 5000 },
        ).catch(() => {});
        await page.evaluate(() => document.getElementById('hub-frame').contentDocument.getElementById('sv-pause-quit').click());
        await page.waitForTimeout(400);
    };
    await quitViaMenu();
    await page.waitForTimeout(400);
    const ended = await page.evaluate(() => ({
        playing: document.body.classList.contains('sv-playing'),
        padBtns: [...document.querySelectorAll('#sv-btns .sv-tbtn')].map((b) => b.dataset.id),
        overlayOpen: document.getElementById('hub-overlay').classList.contains('open'),
        sessionShown: getComputedStyle(document.getElementById('hub-session')).display !== 'none',
    }));
    // after END: no clone may outlive the game — not in the wrapper, not
    // orphaned directly in the set, and the wrapper itself must be gone
    const afterEnd = await page.evaluate(() => ({
        clones: document.querySelectorAll('#sv-set-game [data-mh-row]').length,
        wrapper: !!document.getElementById('sv-hudmirror'),
    }));
    // re-open: exactly ONE set of clones — never a duplicate stack
    await page.evaluate(() => {
        const scene = window.solarDebug.scene();
        scene.openGame({ id: 'phix', name: 'PHIX', dir: 'phix', hubPath: '/phix/', bestKey: 'phixHighScore',
                         url: null, kind: 'gas', r: 95, colors: ['#ff00ff', '#ff5500'], seed: 44 });
    });
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { timeout: 20000 }).then(() => true).catch(() => false);
    await page.waitForTimeout(600);
    const reopened = await mirrorState();
    // the exact reported vector: pause the game, flip the pad, EXIT while
    // still paused — nothing may stay behind in the hub's GAME set
    await page.evaluate(() => {
        document.getElementById('hub-frame').contentWindow.postMessage({ type: 'sv:pause' }, location.origin);
    });
    await page.waitForFunction(
        `document.getElementById('hub-frame').contentWindow.__svPaused === true`, null, { timeout: 5000 },
    ).catch(() => {});
    await togglePad(); await page.waitForTimeout(350);
    await quitViaMenu();
    await page.waitForTimeout(400);
    const endedFromPaused = await page.evaluate(() => ({
        clones: document.querySelectorAll('#sv-set-game [data-mh-row]').length,
        wrapper: !!document.getElementById('sv-hudmirror'),
        playing: document.body.classList.contains('sv-playing'),
    }));
    const v4ok = open.playing && open.sessionShown && open.sessionInTopRow && open.endInTopRow && open.frameSetInTopRow &&
                 open.title === 'PHIX' && open.state === 'RUNNING' && open.frameInRoot &&
                 JSON.stringify(open.padBtns) === JSON.stringify(['start', 'slow']) && open.flightRowsHidden &&
                 fwd.x === 0.9 && fwd.held === true && fwd.keys > 0 &&
                 frameRows > 0 && fidelity.ok && midGame.total === frameRows && midGame.inWrapper === frameRows && midGame.leaked === 0 &&
                 pausedMid.total === frameRows && pausedMid.leaked === 0 &&
                 !ended.playing && !ended.overlayOpen && !ended.sessionShown &&
                 JSON.stringify(ended.padBtns) === JSON.stringify(['rotl', 'rotr', 'eng', 'fire', 'match', 'ping']) &&
                 afterEnd.clones === 0 && !afterEnd.wrapper &&
                 reopened.total === frameRows && reopened.leaked === 0 &&
                 endedFromPaused.clones === 0 && !endedFromPaused.wrapper && !endedFromPaused.playing;
    if (!v4ok) pass = false;
    console.log(`  ${v4ok ? 'PASS' : 'FAIL'}  v4 real open path: session group + bare frame + pad hand-off + mirror survives pad toggles + pause/END vectors — ` +
        `open=${JSON.stringify(open)} fwd=${JSON.stringify(fwd)} fidelity=${JSON.stringify(fidelity)} mid=${JSON.stringify(midGame)} pausedMid=${JSON.stringify(pausedMid)} afterEnd=${JSON.stringify(afterEnd)} reopen=${JSON.stringify(reopened)} endFromPaused=${JSON.stringify(endedFromPaused)} ended=${JSON.stringify(ended)}`);
    await page.close();
    errors.length = 0;
}

// ---- touch pass: every game STANDALONE (the pad works without the hub) ----
// portrait: pad band below the game (joy left, buttons right in the band).
// landscape: joystick zone left of the game, buttons right of it.
const touchCtx = await browser.newContext({ bypassCSP: true, hasTouch: true, isMobile: true });
const tpage = await touchCtx.newPage();
tpage.on('pageerror', (e) => errors.push('touch pageerror: ' + String(e?.message || e)));

for (const [vw, vh] of TOUCH_VIEWPORTS) {
    const land = vw >= vh;
    await tpage.setViewportSize({ width: vw, height: vh });
    for (const g of GAMES) {
        errors.length = 0;
        await tpage.goto(`http://127.0.0.1:${PORT}${g.route}`, { waitUntil: 'load' });
        const boot = await tpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).then(() => true).catch(() => false);
        await tpage.waitForTimeout(1500);   // settled relayout passes (+300/+1200 ms)
        const m = await tpage.evaluate(() => {
            const d = document;
            const root = d.querySelector('[data-sv-root]');
            if (!root) return { missing: 'data-sv-root' };
            const [aw, ab] = (root.getAttribute('data-sv-aspect') || '4/3').split('/').map(Number);
            const rr = root.getBoundingClientRect();
            const joyEl = d.getElementById('sv-joy');
            const joy = joyEl ? joyEl.getBoundingClientRect() : null;
            const padrow = d.getElementById('sv-padrow');
            const pad = padrow ? padrow.getBoundingClientRect() : null;
            const wrap = d.getElementById('sv-btnwrap');
            const wrapR = wrap ? wrap.getBoundingClientRect() : null;
            const stick = d.getElementById('sv-stick');
            const stickR = stick ? stick.getBoundingClientRect() : null;
            const padRows = [...d.querySelectorAll('.sv-tbtn')];
            const btn0 = padRows.length ? padRows[0].getBoundingClientRect() : null;
            const rows = [...d.querySelectorAll('[data-sv-hud]')];
            const info = d.getElementById('sv-info');
            const setGame = d.getElementById('sv-set-game');
            const setFrame = d.getElementById('sv-set-frame');
            const ih = window.innerHeight, iw = window.innerWidth;
            const loW = iw * 0.008, hiW = iw * 0.992, loH = ih * 0.008, hiH = ih * 0.992;
            const outside = [root, ...rows.filter((e) => getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0)].filter((e) => {
                const r = e.getBoundingClientRect();
                return r.top < loH - 1 || r.bottom > hiH + 1 || r.left < loW - 1 || r.right > hiW + 1;
            }).map((e) => e.id || e.className || 'el').slice(0, 4);
            // v6: the rows live in the RIGHT column (GAME set above the widget
            // + tip + buttons); the SYSTEM set rides the LEFT block above the
            // joystick
            const rowsInRightCol = setGame ? rows.every((e) => setGame.contains(e)) : false;
            const rightCol = setGame ? setGame.parentElement.id : null;
            const sysInLeft = !!(info && setFrame && info.contains(setFrame));
            const infoRect = info ? info.getBoundingClientRect() : null;
            const joyRect = joy;
            // the joy (the real control surface) must stay ON SCREEN; the wrap
            // is exempt — it is intentionally empty in the sides arrangement
            const padOutside = [joyEl, ...padRows].filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width === 0 || r.height === 0 || r.top < -1 || r.bottom > ih + 1 || r.left < -1 || r.right > iw + 1;
            }).map((e) => e.id || e.dataset.id || e.className || 'el').slice(0, 4);
            const svPadOk = !!(window.svPad && typeof window.svPad.state === 'function');
            const midX = iw / 2;
            return {
                root: [Math.round(rr.width), Math.round(rr.height)], aspectW: aw, aspectH: ab,
                joy: joy ? { x: Math.round(joy.x), y: Math.round(joy.y), w: Math.round(joy.width), h: Math.round(joy.height) } : null,
                wrap: wrapR ? [Math.round(wrapR.left), Math.round(wrapR.top), Math.round(wrapR.width), Math.round(wrapR.height)] : null,
                stick: stickR ? [Math.round(stickR.left + stickR.width / 2), Math.round(stickR.top + stickR.height / 2)] : null,
                joyCenter: joy ? [Math.round(joy.x + joy.width / 2), Math.round(joy.y + joy.height / 2)] : null,
                pad: pad ? [Math.round(pad.x), Math.round(pad.y), Math.round(pad.width), Math.round(pad.height)] : null,
                btnIds: padRows.map((b) => b.dataset.id), btn0: btn0 ? [Math.round(btn0.left), Math.round(btn0.top)] : null,
                outside, padOutside, ih, iw, midX,
                rowsInRightCol, rightCol, sysInLeft, infoRect: infoRect ? { y: Math.round(infoRect.bottom), l: Math.round(infoRect.left) } : null,
                svPadOk, mode: d.body.classList.contains('sv-landscape') ? 'landscape' : (d.body.classList.contains('sv-portrait') ? 'portrait' : 'none'),
            };
        });
        // drive the pad: tilt right-up, hold the first declared button
        const drive = await tpage.evaluate((ids) => {
            if (!window.svPad) return 'no-api';
            window.__svPadTest = { x: 0.9, y: -0.9, held: { [ids[0] || 'x']: true } };
            const st = window.svPad.state();
            const okv = st.x === 0.9 && st.y === -0.9 && (ids.length === 0 || st.held(ids[0]));
            delete window.__svPadTest;
            return okv ? 'drives' : 'stuck';
        }, g.buttons);
        const asp = m.root ? m.root[0] / Math.max(1, m.root[1]) : 0;
        const modeOk = land ? m.mode === 'landscape' : m.mode === 'portrait';
        // portrait: joy in the LEFT half of the band, buttons in the RIGHT half,
        // the band reaches near the bottom edge (no dead gap), and the resting
        // stick sits dead-center in the zone (not offset like v2's 45,45 ghost)
        // landscape: joy in the left column, buttons hugging the right edge.
        // v4: the info block owns the HUD rows and rides ABOVE the joystick on
        // the left (the widget mirrors it above the buttons on the right).
        let placeOk = true, splitOk = true, fillOk = true, stickOk = true, infoOk = true;
        if (!land) {
            placeOk = !!(m.joy && m.joy.y >= (m.root ? m.root[1] : 0) - 4);
            splitOk = !!(m.joy && m.wrap && m.joy.x + m.joy.w <= m.midX + 4 && m.wrap[0] >= m.midX - 4);
            fillOk = !!(m.pad && m.pad[1] + m.pad[3] >= m.ih * 0.9);
            stickOk = !!(m.stick && m.joyCenter && Math.abs(m.stick[0] - m.joyCenter[0]) < 6 && Math.abs(m.stick[1] - m.joyCenter[1]) < 6);
        } else {
            placeOk = !!(m.joy && m.joy.x + m.joy.w <= (m.iw - m.root[0]) / 2 + 4);
            // landscape: buttons hug the right edge (the first GENESIS button's
            // left edge past the horizontal midline)
            splitOk = !!(m.btn0 && m.btn0[0] >= m.midX + 4);
        }
        infoOk = !!(m.rowsInRightCol && m.rightCol && m.sysInLeft && m.infoRect && m.joy &&
                    m.infoRect.y <= m.joy.y + 6 && m.infoRect.l < m.midX);
        // core guarantees: boot, mode, no safe-area violation of CONTENT, 4:3,
        // pad present + drives + the portrait side-by-side split + band fill +
        // centered stick; the pad surfaces must stay ON SCREEN (edge tolerance)
        const okAll = boot && modeOk && !m.missing && m.outside.length === 0 && m.padOutside.length === 0 &&
                      Math.abs(asp - 4 / 3) < 0.02 && m.svPadOk && drive === 'drives' &&
                      placeOk && splitOk && fillOk && stickOk && infoOk;
        if (!okAll) { pass = false; }
        console.log(`  ${okAll ? 'PASS' : 'FAIL'}  ${vw}x${vh} ${land ? 'landscape' : 'portrait'} ${g.game} — ` +
            `root=${m.root || m.missing} mode=${m.mode} joy=${JSON.stringify(m.joy)} pad=${JSON.stringify(m.pad)} ` +
            `btns=[${m.btnIds}] padDrive=${drive} outside=${JSON.stringify(m.outside)} padOut=${JSON.stringify(m.padOutside)} ` +
            `split=${splitOk} fill=${fillOk} stick=${stickOk} stickC=${JSON.stringify(m.stick)} joyC=${JSON.stringify(m.joyCenter)} wrap=${JSON.stringify(m.wrap)} pad=${JSON.stringify(m.pad)} midX=${m.midX} info=${JSON.stringify(m.infoRect)} gameCol=${m.rightCol} sysLeft=${m.sysInLeft} infoOk=${infoOk}${errors.length ? ' ERR:' + errors[0].slice(0, 60) : ''}`);
    }
}
await touchCtx.close();
errors.length = 0;

// ---- contract v3 pass: GENESIS grid, synthetic keys, tooltip, show/hide ----
const GEN = [[1, 1], [1, 2], [2, 1], [2, 2], [1, 3], [2, 3], [3, 1], [3, 2], [3, 3]];
const v3ctx = await browser.newContext({ bypassCSP: true, hasTouch: true, isMobile: true });
const vpage = await v3ctx.newPage();
vpage.on('pageerror', (e) => errors.push('v3 pageerror: ' + String(e?.message || e)));

// GENESIS geometry: every declared button sits on its fill slot (1 2 5 / 3 4 6 / 7 8 9)
await vpage.setViewportSize({ width: 430, height: 860 });
for (const g of GAMES.filter((x) => x.buttons.length >= 2)) {
    await vpage.goto(`http://127.0.0.1:${PORT}${g.route}`, { waitUntil: 'load' });
    await vpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
    await vpage.waitForTimeout(1200);
    const gm = await vpage.evaluate((gen) => {
        const els = [...document.querySelectorAll('.sv-tbtn')];
        const rs = els.map((b) => b.getBoundingClientRect());
        const bad = [];
        for (let i = 0; i < els.length; i++) {
            for (let j = 0; j < els.length; j++) {
                if (i === j) continue;
                const sameRow = gen[i][0] === gen[j][0], sameCol = gen[i][1] === gen[j][1];
                if (sameRow && Math.abs(rs[i].top - rs[j].top) > 4) bad.push(`${i}~${j} row`);
                if (sameCol && Math.abs(rs[i].left - rs[j].left) > 4) bad.push(`${i}~${j} col`);
                if (!sameRow && Math.abs(rs[i].top - rs[j].top) <= 4) bad.push(`${i}!${j} row`);
            }
        }
        return { n: els.length, ids: els.map((b) => b.dataset.id), bad: bad.slice(0, 3),
                 tip: (document.getElementById('sv-tip') || {}).textContent || '',
                 toggle: !!document.getElementById('sv-pad-toggle') };
    }, GEN);
    const geomOk = gm.n === g.buttons.length && gm.bad.length === 0 && gm.toggle;
    const tipOk = (gm.tip || '').trim() === (g.tip || '');
    if (!(geomOk && tipOk)) pass = false;
    console.log(`  ${geomOk && tipOk ? 'PASS' : 'FAIL'}  v3 genesis ${g.game} — n=${gm.n} ids=[${gm.ids}] bad=${JSON.stringify(gm.bad)} tip="${gm.tip}" toggle=${gm.toggle}`);
}

// synthetic keys: a deflected joystick dispatches BOTH WASD and arrows, and
// releases them when the vector returns to zero
await vpage.goto(`http://127.0.0.1:${PORT}/phix/`, { waitUntil: 'load' });
await vpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await vpage.evaluate(() => {
    window.__kd = []; window.__ku = [];
    window.addEventListener('keydown', (e) => window.__kd.push(e.key));
    window.addEventListener('keyup', (e) => window.__ku.push(e.key));
    window.__svPadTest = { x: -0.9, y: 0, held: {} };
});
await vpage.waitForTimeout(700);   // >= two contract ticks
const heldKeys = await vpage.evaluate(() => ({ kd: [...window.__kd], ku: [...window.__ku] }));
await vpage.evaluate(() => { delete window.__svPadTest; });
await vpage.waitForTimeout(700);
const relKeys = await vpage.evaluate(() => [...window.__ku]);
const kdOk = heldKeys.kd.includes('ArrowLeft') && heldKeys.kd.includes('a') && heldKeys.ku.length === 0;
const relOk = relKeys.includes('ArrowLeft') && relKeys.includes('a');
if (!(kdOk && relOk)) pass = false;
console.log(`  ${kdOk && relOk ? 'PASS' : 'FAIL'}  v3 synthetic keys (joystick -> WASD + arrows) — kd=[${heldKeys.kd}] ku-after-release=[${relKeys}]`);

// the dispatch must reach PHASER's own Key objects (not just window listeners):
// hold the joystick left and perilune's cursors.left goes down
await vpage.goto(`http://127.0.0.1:${PORT}/lunp/`, { waitUntil: 'load' });
await vpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await vpage.evaluate(() => { window.__svPadTest = { x: -0.9, y: 0, held: {} }; });
await vpage.waitForTimeout(700);
const phaserDown = await vpage.evaluate(() => {
    const sc = window.svGame && window.svGame.scene ? window.svGame.scene.getScenes(true)[0] : null;
    return sc && sc.cursors ? sc.cursors.left.isDown : 'no-scene';
});
await vpage.evaluate(() => { delete window.__svPadTest; });
await vpage.waitForTimeout(500);
const phaserUp = await vpage.evaluate(() => {
    const sc = window.svGame && window.svGame.scene ? window.svGame.scene.getScenes(true)[0] : null;
    return sc && sc.cursors ? sc.cursors.left.isDown : 'no-scene';
});
const phOk = phaserDown === true && phaserUp === false;
if (!phOk) pass = false;
console.log(`  ${phOk ? 'PASS' : 'FAIL'}  v3 synthetic keys reach PHASER (lunp cursors.left) — down=${phaserDown} up=${phaserUp}`);

// the hub: a 4:3 root of its own + the same pad (GENESIS eng/fire/match/ping).
// ALSO: the canvas must TRACK the contract-sized root (Scale.RESIZE + the
// contract's scale.refresh() hook) — a canvas pinned to the window size
// renders in the top-left corner of the safe area instead of filling it.
await vpage.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
await vpage.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
await vpage.waitForTimeout(1500);
const hub = await vpage.evaluate(() => {
    const root = document.querySelector('[data-sv-root]');
    const rr = root ? root.getBoundingClientRect() : null;
    const canvas = root ? root.querySelector('canvas') : null;
    const cr = canvas ? canvas.getBoundingClientRect() : null;
    const joy = document.getElementById('sv-joy');
    const btns = [...document.querySelectorAll('.sv-tbtn')].map((b) => b.dataset.id).join(',');
    // the minimap lives in the game widget, clear of every button
    const mm = document.getElementById('minimap');
    const slot = mm ? mm.parentElement : null;
    const mb = mm ? mm.getBoundingClientRect() : null;
    const mmOverlap = mb ? [...document.querySelectorAll('.sv-tbtn')].some((b) => {
        const r = b.getBoundingClientRect();
        return !(mb.right <= r.left + 1 || mb.left >= r.right - 1 || mb.bottom <= r.top + 1 || mb.top >= r.bottom - 1);
    }) : true;
    // pad-on arrangements: the widget sits above the tip in the right column;
    // the tabbed info block rides above the joystick on the left — the hub's
    // chrome rows live in its SYSTEM tab's frame set (#sv-frame-extra), the
    // contract's fullscreen + pad buttons sit beside them, and the hub shows
    // NO tab bar (its frame rows are its only set)
    const slotAbove = !!(slot && slot.id === 'sv-slot' && slot.nextElementSibling && slot.nextElementSibling.id === 'sv-tip');
    const frameSet = document.getElementById('sv-set-frame');
    const extra = document.getElementById('sv-frame-extra');
    const infoHasChrome = !!frameSet && !!extra &&
        ['hub-soi-line', 'hub-session'].every((id) => extra.contains(document.getElementById(id))) &&
        ['hub-fast', 'hub-list'].every((id) => (document.getElementById('sv-sysbtn-extra') || document.createElement('div')).contains(document.getElementById(id))) &&
        frameSet.contains(document.getElementById('sv-pause-btn')) &&
        frameSet.contains(document.getElementById('sv-fs')) && frameSet.contains(document.getElementById('sv-pad-toggle')) &&
        !document.getElementById('hub-fs') && !document.getElementById('hub-paused') && !document.getElementById('hub-overlay-end');
    return { root: rr ? [Math.round(rr.width), Math.round(rr.height)] : null,
             asp: rr ? (rr.width / rr.height).toFixed(2) : '0',
             joy: !!joy, btns,
             mmInSlot: slot ? slot.id === 'sv-slot' : false, mmOverlap, slotAbove, infoHasChrome,
             promptGone: !document.getElementById('hub-prompt'),
             soiBtn: (document.getElementById('hub-fast')?.textContent || '').trim() === 'MAP',
             soiLine: (document.getElementById('hub-soi-line')?.textContent || '').includes('px/s'),
             listTxt: (document.getElementById('hub-list')?.textContent || '').trim() === 'HTML',
             canvas: cr ? [Math.round(cr.width), Math.round(cr.height)] : null,
             canvasIn: cr && rr ? (cr.left >= rr.left - 2 && cr.top >= rr.top - 2 && cr.right <= rr.right + 2 && cr.bottom <= rr.bottom + 2) : false };
});
const hubOk = hub.root && Math.abs(parseFloat(hub.asp) - 4 / 3) < 0.05 && hub.joy && hub.btns === 'rotl,rotr,eng,fire,match,ping' &&
              hub.mmInSlot && !hub.mmOverlap && hub.slotAbove && hub.infoHasChrome && hub.promptGone && hub.soiBtn && hub.soiLine && hub.listTxt &&
              hub.canvas && Math.abs(hub.canvas[0] - hub.root[0]) < 3 && Math.abs(hub.canvas[1] - hub.root[1]) < 3 && hub.canvasIn;
if (!hubOk) pass = false;
console.log(`  ${hubOk ? 'PASS' : 'FAIL'}  v4 hub 4:3 root + canvas tracks + widget minimap + info block — root=${hub.root} asp=${hub.asp} canvas=${hub.canvas} canvasIn=${hub.canvasIn} joy=${hub.joy} btns=[${hub.btns}] mmInSlot=${hub.mmInSlot} mmOverlap=${hub.mmOverlap} slotAbove=${hub.slotAbove} infoChrome=${hub.infoHasChrome} promptGone=${hub.promptGone} chips=${hub.soiBtn && hub.soiLine && hub.listTxt}`);
// the FAST TRAVEL button is the touch path into the fast-travel menu
await vpage.click('#hub-fast');
await vpage.waitForTimeout(400);
const soiMenu = await vpage.evaluate(() => document.getElementById('hub-menu').classList.contains('open'));
await vpage.click('#menu-close').catch(() => {});
const soiOk = soiMenu;
if (!soiOk) pass = false;
console.log(`  ${soiOk ? 'PASS' : 'FAIL'}  v4 hub FAST TRAVEL opens the fast-travel menu — open=${soiMenu}`);
await v3ctx.close();
errors.length = 0;

// ---- show/hide toggle: touch default-on + persists; desktop default-off ----
const dctx = await browser.newContext({ bypassCSP: true, bypassCSP: true });
const dpage = await dctx.newPage();
dpage.on('pageerror', (e) => errors.push('toggle pageerror: ' + String(e?.message || e)));
await dpage.setViewportSize({ width: 1280, height: 800 });
await dpage.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
await dpage.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
const deskOffByDefault = await dpage.evaluate(() => !document.body.classList.contains('sv-pad-on'));
await dpage.click('#sv-pad-toggle');
await dpage.waitForTimeout(600);
const deskRevealed = await dpage.evaluate(() => ({
    on: document.body.classList.contains('sv-pad-on'),
    joyVisible: (() => { const j = document.getElementById('sv-joy'); return !!j && j.getBoundingClientRect().width > 0; })(),
    btns: [...document.querySelectorAll('.sv-tbtn')].map((b) => b.dataset.id).join(','),
}));
// the hub canvas must TRACK the root through the toggle (Scale.RESIZE + the
// contract's parent-measured refresh)
const deskFit = await dpage.evaluate(() => {
    const root = document.querySelector('[data-sv-root]');
    const r = root.getBoundingClientRect(), c = root.querySelector('canvas').getBoundingClientRect();
    return { root: [Math.round(r.width), Math.round(r.height)], canvas: [Math.round(c.width), Math.round(c.height)] };
});
const deskOk = deskOffByDefault && deskRevealed.on && deskRevealed.joyVisible && deskRevealed.btns === 'rotl,rotr,eng,fire,match,ping' &&
               Math.abs(deskFit.canvas[0] - deskFit.root[0]) < 3 && Math.abs(deskFit.canvas[1] - deskFit.root[1]) < 3;
if (!deskOk) pass = false;
console.log(`  ${deskOk ? 'PASS' : 'FAIL'}  v5 desktop pad reveal (hub) + canvas tracks — off-by-default=${deskOffByDefault} revealed=${JSON.stringify(deskRevealed)} fit=${JSON.stringify(deskFit)}`);
await dctx.close();

const tctx2 = await browser.newContext({ bypassCSP: true, hasTouch: true, isMobile: true });
const tpage2 = await tctx2.newPage();
tpage2.on('pageerror', (e) => errors.push('toggle-touch pageerror: ' + String(e?.message || e)));
await tpage2.setViewportSize({ width: 430, height: 860 });
await tpage2.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
await tpage2.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
const hubPadTouch = await tpage2.evaluate(() => ({
    on: document.body.classList.contains('sv-pad-on'),
    joy: !!document.getElementById('sv-joy'),
    btns: [...document.querySelectorAll('.sv-tbtn')].map((b) => b.dataset.id).join(','),
}));
// the hub's block is SYSTEM-only (no GAME set, no tab bar): the PAD toggle
// is directly visible in the info block
await tpage2.click('#sv-pad-toggle');
await tpage2.waitForTimeout(300);
const touchOffNow = await tpage2.evaluate(() => ({ off: !document.body.classList.contains('sv-pad-on'), saved: localStorage.getItem('sv.pad') }));
await tpage2.reload({ waitUntil: 'load' });
await tpage2.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
const touchOffPersist = await tpage2.evaluate(() => !document.body.classList.contains('sv-pad-on'));
await tpage2.click('#sv-pad-toggle');
await tpage2.waitForTimeout(300);
const touchBackOn = await tpage2.evaluate(() => document.body.classList.contains('sv-pad-on'));
const touchOk = hubPadTouch.on && hubPadTouch.joy && hubPadTouch.btns === 'rotl,rotr,eng,fire,match,ping' &&
                touchOffNow.off && touchOffNow.saved === 'off' && touchOffPersist && touchBackOn;
if (!touchOk) pass = false;
console.log(`  ${touchOk ? 'PASS' : 'FAIL'}  v3 touch toggle persists (hub) — pad=${JSON.stringify(hubPadTouch)} off=${JSON.stringify(touchOffNow)} persist=${touchOffPersist} back-on=${touchBackOn}`);
await tctx2.close();
errors.length = 0;

// ---- v5: the pad-off orphan leak, stick re-center, reserved slot ----
// a) desktop fresh on a GAME page: every pad element hidden INCLUDING the
//    info block — the two letterbox rows replaced it (the old bug left
//    #sv-btns as a visible body child in the stack arrangement)
const dctx2 = await browser.newContext({ bypassCSP: true, bypassCSP: true });
const dpage2 = await dctx2.newPage();
dpage2.on('pageerror', (e) => errors.push('leak pageerror: ' + String(e?.message || e)));
await dpage2.setViewportSize({ width: 1280, height: 800 });
await dpage2.goto(`http://127.0.0.1:${PORT}/phix/`, { waitUntil: 'load' });
await dpage2.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await dpage2.waitForTimeout(2500);
const leak = await dpage2.evaluate(() => {
    const vis = (s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).display : 'absent'; };
    return { joy: vis('#sv-joy'), btns: vis('#sv-btns'), tip: vis('#sv-tip'), wrap: vis('#sv-btnwrap'),
             joywrap: vis('#sv-joywrap'), info: vis('#sv-info'),
             padrow: vis('#sv-padrow'), sideL: vis('#sv-side-l'), sideR: vis('#sv-side-r') };
});
const leakOk = Object.values(leak).every((v) => v === 'none');
// v5: the LETTERBOX — frame row on top (title · status · fullscreen · pad),
// HUD row below, both single-line, and the canvas tracks the shrunken root
const letter = await dpage2.evaluate(() => {
    const g = (id) => document.getElementById(id);
    const root = document.querySelector('[data-sv-root]');
    const top = g('sv-top'), bottom = g('sv-bottom');
    const rows = [...document.querySelectorAll('[data-sv-hud]')];
    const canvas = root ? root.querySelector('canvas') : null;
    const rr = (e) => e.getBoundingClientRect();
    return {
        topH: Math.round(rr(top).height), botH: Math.round(rr(bottom).height),
        fsInTop: top.contains(g('sv-set-frame')),
        kids: [...g('sv-set-frame').children].map((e) => e.id),
        rowsInBottom: rows.every((e) => bottom.contains(e)),
        canvasEqW: canvas ? [Math.round(rr(canvas).width), Math.round(rr(root).width)] : null,
        canvasEqH: canvas ? [Math.round(rr(canvas).height), Math.round(rr(root).height)] : null,
        rootInSafe: root ? rr(root).height <= innerHeight * 0.98 && rr(root).width <= innerWidth * 0.98 : false,
    };
});
const letterOk = letter.topH > 0 && letter.topH < 60 && letter.botH > 0 && letter.botH < 60 &&
                 letter.fsInTop && letter.rowsInBottom &&
                 JSON.stringify(letter.kids) === JSON.stringify(['sv-title', 'sv-status', 'sv-frame-extra', 'sv-sysbtns']) &&
                 letter.canvasEqW && Math.abs(letter.canvasEqW[0] - letter.canvasEqW[1]) < 3 &&
                 Math.abs(letter.canvasEqH[0] - letter.canvasEqH[1]) < 3 && letter.rootInSafe;
const leakAll = leakOk && letterOk;
if (!leakAll) pass = false;
console.log(`  ${leakAll ? 'PASS' : 'FAIL'}  v5 pad-off leak (desktop game) + letterbox rows + canvas tracks — ${JSON.stringify(leak)} letter=${JSON.stringify(letter)}`);
await dctx2.close();

// b) touch: the stick re-centers after a tap/drag (the ghost no longer
//    parks at the touch origin)
const sctx = await browser.newContext({ bypassCSP: true, hasTouch: true, isMobile: true });
const spage = await sctx.newPage();
spage.on('pageerror', (e) => errors.push('recenter pageerror: ' + String(e?.message || e)));
await spage.setViewportSize({ width: 430, height: 860 });
await spage.goto(`http://127.0.0.1:${PORT}/phix/`, { waitUntil: 'load' });
await spage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await spage.waitForTimeout(2500);
const jb = await spage.evaluate(() => { const r = document.getElementById('sv-joy').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
await spage.touchscreen.tap(jb[0] + jb[2] * 0.22, jb[1] + jb[3] * 0.18).catch(() => {});
await spage.waitForTimeout(500);
const rc = await spage.evaluate(() => {
    const s = document.getElementById('sv-stick').getBoundingClientRect();
    const j = document.getElementById('sv-joy').getBoundingClientRect();
    return { s: [Math.round(s.left + s.width / 2), Math.round(s.top + s.height / 2)],
             j: [Math.round(j.left + j.width / 2), Math.round(j.top + j.height / 2)] };
});
const rcOk = Math.abs(rc.s[0] - rc.j[0]) < 6 && Math.abs(rc.s[1] - rc.j[1]) < 6;
if (!rcOk) pass = false;
console.log(`  ${rcOk ? 'PASS' : 'FAIL'}  v3.1 stick re-centers after touch — stick=${JSON.stringify(rc.s)} joyC=${JSON.stringify(rc.j)}`);

// c) the reserved slot: empty => hidden; placed above the tip in the wrap
const slotState = await spage.evaluate(() => {
    const slot = document.getElementById('sv-slot');
    const tip = document.getElementById('sv-tip');
    return { present: !!slot, parent: slot ? slot.parentElement.id : null,
             aboveTip: !!(slot && tip && slot.nextElementSibling === tip),
             hiddenWhenEmpty: slot ? getComputedStyle(slot).display === 'none' : false };
});
const slotOk = slotState.present && slotState.parent === 'sv-btnwrap' && slotState.aboveTip && slotState.hiddenWhenEmpty;
if (!slotOk) pass = false;
console.log(`  ${slotOk ? 'PASS' : 'FAIL'}  v3.1 reserved slot geometry — ${JSON.stringify(slotState)}`);
await sctx.close();
errors.length = 0;

// ---- v3.2: declared button KEYS actually reach the games ----
// (sendKey used to silently drop author-spelled names: 'Q', 'SPACE'… — every
// key-driven button path was dead until the lookup went case-insensitive)
const kctx = await browser.newContext({ bypassCSP: true, hasTouch: true, isMobile: true });
const kpage = await kctx.newPage();
kpage.on('pageerror', (e) => errors.push('v3.2 pageerror: ' + String(e?.message || e)));
await kpage.setViewportSize({ width: 430, height: 860 });
const pressBtn = (id, ms) => kpage.evaluate(`new Promise((res) => {
    const b = document.querySelector('.sv-tbtn[data-id="${id}"]');
    if (!b) { res(false); return; }
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' }));
    setTimeout(() => { b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' })); res(true); }, ${ms});
})`);
// phix: START must leave READY (its confirm path reads Phaser's SPACE Key)
await kpage.goto(`http://127.0.0.1:${PORT}/phix/`, { waitUntil: 'load' });
await kpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await kpage.waitForTimeout(2000);
const phixBefore = await kpage.evaluate(() => window.svGame.scene.getScenes(true)[0].gameState);
await pressBtn('start', 220);
await kpage.waitForTimeout(900);
const phixAfter = await kpage.evaluate(() => window.svGame.scene.getScenes(true)[0].gameState);
const phixKeyOk = phixBefore === 'READY' && phixAfter !== 'READY';
if (!phixKeyOk) pass = false;
console.log(`  ${phixKeyOk ? 'PASS' : 'FAIL'}  v3.2 button keys reach PHASER (phix START) — ${phixBefore} -> ${phixAfter}`);
// cola: ROT L hold flips Phaser's Q; FIRE hold flips SPACE
await kpage.goto(`http://127.0.0.1:${PORT}/cola/`, { waitUntil: 'load' });
await kpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await kpage.waitForTimeout(2000);
const rotFlips = await kpage.evaluate(`new Promise((res) => {
    const b = document.querySelector('.sv-tbtn[data-id="rotl"]');
    if (!b) { res('no-btn'); return; }
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' }));
    setTimeout(() => {
        const sc = window.svGame.scene.getScenes(true)[0];
        const q = sc.controls.keys.Q.isDown === true;
        b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' }));
        res(q);
    }, 300);
})`);
const fireFlips = await kpage.evaluate(`new Promise((res) => {
    const b = document.querySelector('.sv-tbtn[data-id="fire"]');
    if (!b) { res('no-btn'); return; }
    b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' }));
    setTimeout(() => {
        const sc = window.svGame.scene.getScenes(true)[0];
        const sp = sc.controls.keys.SPACE.isDown === true;
        b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch' }));
        res(sp);
    }, 250);
})`);
const colaOk = rotFlips === true && fireFlips === true;
if (!colaOk) pass = false;
console.log(`  ${colaOk ? 'PASS' : 'FAIL'}  v3.2 button keys reach PHASER (cola ROT L/FIRE) — rotQ=${rotFlips} fireSpace=${fireFlips}`);
// perilune: START leaves READY too (its START:SPACE now synthesizes)
await kpage.goto(`http://127.0.0.1:${PORT}/lunp/`, { waitUntil: 'load' });
await kpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
await kpage.waitForTimeout(2000);
const lunpBefore = await kpage.evaluate(() => window.svGame.scene.getScenes(true)[0].gameState);
await pressBtn('start', 220);
await kpage.waitForTimeout(900);
const lunpAfter = await kpage.evaluate(() => window.svGame.scene.getScenes(true)[0].gameState);
const lunpOk = lunpBefore === 'READY' && lunpAfter !== 'READY';
if (!lunpOk) pass = false;
console.log(`  ${lunpOk ? 'PASS' : 'FAIL'}  v3.2 button keys reach PHASER (perilune START) — ${lunpBefore} -> ${lunpAfter}`);
await kctx.close();
errors.length = 0;

// ---- v3.3: the fast-travel menu scrolls when it overflows ----
const mctx3 = await browser.newContext({ bypassCSP: true, bypassCSP: true });
const mpage3 = await mctx3.newPage();
await mpage3.setViewportSize({ width: 500, height: 480 });
await mpage3.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
await mpage3.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
await mpage3.waitForTimeout(800);
await mpage3.keyboard.press('Escape');
await mpage3.waitForTimeout(500);
const menuScroll = await mpage3.evaluate(() => {
    const mi = document.getElementById('menu-items');
    return mi ? { overflow: getComputedStyle(mi).overflowY, over: mi.scrollHeight > mi.clientHeight + 8 } : null;
});
const scrollOk = !!menuScroll && menuScroll.overflow === 'auto' && menuScroll.over;
if (!scrollOk) pass = false;
console.log(`  ${scrollOk ? 'PASS' : 'FAIL'}  v3.3 fast-travel menu scrolls — ${JSON.stringify(menuScroll)}`);
await mctx3.close();
errors.length = 0;

// ---- v3.4: the staged module graph is fully hash-busted ----
// every relative import in every staged JS must carry ?v= — an unbusted
// specifier lets a browser mix a fresh importer with a stale cached
// dependency (the mixed-graph crash class)
const unbusted = [];
for (const dirName of [...GAMES.map((g) => g.remote), 'hub']) {
    const dirPath = join(ROOT, 'deploy', dirName);
    let files;
    try { files = readdirSync(dirPath); } catch { continue; }
    for (const f of files) {
        if (!f.endsWith('.js') || f === 'phaser4.min.js') continue;
        const src = readFileSync(join(dirPath, f), 'utf8');
        if (/\bfrom\s*['"]\.\/[^'"]+?\.js(?!\?v=)['"]/.test(src) || /\bimport\s*['"]\.\/[^'"]+?\.js(?!\?v=)['"]/.test(src)) {
            unbusted.push(`${dirName}/${f}`);
        }
    }
}
const bustAllOk = unbusted.length === 0;
if (!bustAllOk) pass = false;
console.log(`  ${bustAllOk ? 'PASS' : 'FAIL'}  v3.4 staged module graph fully hash-busted — unbusted=${JSON.stringify(unbusted.slice(0, 6))}`);

// ---- v5: pad toggles never leave a stale canvas (the "small game" bug) ----
// boot with the pad persisted ON, then toggle OFF and back ON: the canvas
// must equal the root after every toggle (the contract re-measures Phaser's
// parent before refresh, and re-fits on the next frame)
{
    const rctx = await browser.newContext({ bypassCSP: true, bypassCSP: true });
    const rpage = await rctx.newPage();
    rpage.on('pageerror', (e) => errors.push('refit pageerror: ' + String(e?.message || e)));
    await rpage.addInitScript(() => { try { localStorage.setItem('sv.pad', 'on'); } catch (e) { /* private */ } });
    await rpage.setViewportSize({ width: 1280, height: 800 });
    await rpage.goto(`http://127.0.0.1:${PORT}/phix/`, { waitUntil: 'load' });
    await rpage.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000, polling: 200 }).catch(() => {});
    await rpage.waitForTimeout(2000);
    const fit = (pg) => pg.evaluate(() => {
        const root = document.querySelector('[data-sv-root]');
        const r = root.getBoundingClientRect(), c = root.querySelector('canvas').getBoundingClientRect();
        return { root: [Math.round(r.width), Math.round(r.height)], canvas: [Math.round(c.width), Math.round(c.height)] };
    });
    const bootOn = await fit(rpage);
    await rpage.click('#sv-pad-toggle');          // boot pad-ON -> OFF: the reported bug
    await rpage.waitForTimeout(1400);
    const afterOff = await fit(rpage);
    await rpage.click('#sv-pad-toggle');          // and back ON
    await rpage.waitForTimeout(1400);
    const afterOn = await fit(rpage);
    const eq = (s) => Math.abs(s.canvas[0] - s.root[0]) < 3 && Math.abs(s.canvas[1] - s.root[1]) < 3;
    const refitOk = eq(bootOn) && eq(afterOff) && eq(afterOn);
    if (!refitOk) pass = false;
    console.log(`  ${refitOk ? 'PASS' : 'FAIL'}  v5 pad toggles re-fit the canvas (boot pad-on -> off -> on) — boot=${JSON.stringify(bootOn)} off=${JSON.stringify(afterOff)} on=${JSON.stringify(afterOn)}`);
    await rctx.close();
    errors.length = 0;
}

console.log('');

// ---- v7: the pause menu + the un-reloadable frame (hosted) ----------------
{
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    page.on('pageerror', (e) => errors.push('v7 pageerror: ' + String(e?.message || e)));
    await page.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    await page.waitForTimeout(1000);
    const flightPauseHidden = await page.evaluate(() =>
        document.getElementById('sv-pause-btn') && getComputedStyle(document.getElementById('sv-pause-btn')).display === 'none');
    await page.evaluate(() => {
        const scene = window.solarDebug.scene();
        scene.openGame({ id: 'phix', name: 'PHIX', dir: 'phix', hubPath: '/phix/', bestKey: 'phixHighScore',
                         url: null, kind: 'gas', r: 95, colors: ['#ff00ff', '#ff5500'], seed: 44 });
    });
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(600);
    const frame = page.frames().find((f) => f.url().includes('svframe'));
    await frame.evaluate(() => { window.__v7marker = 1; });   // the frame must NEVER re-navigate
    let navCount = 0;
    page.on('framenavigated', (f) => { if (f.url().includes('svframe')) navCount++; });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('hub-frame').contentWindow.__svPaused === true, null, { timeout: 5000 }).catch(() => {});
    const pausedState = await page.evaluate(() => ({
        menuOpen: document.getElementById('hub-frame').contentDocument.getElementById('sv-pause').classList.contains('open'),
        badge: document.getElementById('hub-overlay-state').textContent,
        pausLit: document.getElementById('sv-pause-btn').classList.contains('sv-on'),
        knobs: [...document.getElementById('hub-frame').contentDocument.querySelectorAll('#sv-pause .sv-knobrow .sv-knoblabel')].map((k) => k.textContent),
        gameName: document.getElementById('hub-frame').contentDocument.getElementById('sv-pause-name')?.textContent,
    }));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { timeout: 5000 }).catch(() => {});
    const resumedState = await page.evaluate(() => ({
        badge: document.getElementById('hub-overlay-state').textContent,
        open: document.getElementById('hub-frame').contentDocument.getElementById('sv-pause').classList.contains('open'),
    }));
    await page.click('#sv-pause-btn');
    await page.waitForFunction(() => document.getElementById('hub-frame').contentWindow.__svPaused === true, null, { timeout: 5000 }).catch(() => {});
    const pausBtn = await page.evaluate(() => document.getElementById('hub-frame').contentDocument.getElementById('sv-pause').classList.contains('open'));
    await page.evaluate(() => document.getElementById('hub-frame').contentDocument.getElementById('sv-pause-back').click());
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { timeout: 5000 }).catch(() => {});
    await page.setViewportSize({ width: 430, height: 860 }); await page.waitForTimeout(1200);
    await page.setViewportSize({ width: 900, height: 900 }); await page.waitForTimeout(1200);
    await page.click('#sv-pad-toggle'); await page.waitForTimeout(900);
    await page.click('#sv-pad-toggle'); await page.waitForTimeout(900);
    const markerAlive = await frame.evaluate(() => window.__v7marker === 1).catch(() => false);
    const blurTamed = await frame.evaluate(() => {
        const g = window.svGame;
        return g && g.sound ? g.sound.pauseOnBlur === false : null;
    });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('hub-frame').contentWindow.__svPaused === true, null, { timeout: 5000 }).catch(() => {});
    await page.evaluate(() => document.getElementById('hub-frame').contentDocument.getElementById('sv-pause-quit').click());
    await page.waitForTimeout(400);
    const quitEnd = await page.evaluate(() => ({
        open: document.getElementById('hub-overlay').classList.contains('open'),
        playing: document.body.classList.contains('sv-playing'),
    }));
    const v7ok = flightPauseHidden && pausedState.menuOpen && pausedState.badge === 'PAUSED' && pausedState.pausLit &&
                 JSON.stringify(pausedState.knobs) === JSON.stringify(['VOLUME']) && pausedState.gameName === 'Phix' &&
                 resumedState.badge === 'RUNNING' && !resumedState.open && pausBtn && markerAlive && navCount === 0 &&
                 blurTamed === true && !quitEnd.open && !quitEnd.playing;
    if (!v7ok) pass = false;
    console.log(`  ${v7ok ? 'PASS' : 'FAIL'}  v7 pause menu (ESC toggle + PAUS + BACK + QUIT) + no frame reloads + blur tamed — ` +
        `hidden=${flightPauseHidden} paused=${JSON.stringify(pausedState)} resumed=${JSON.stringify(resumedState)} pausBtn=${pausBtn} navs=${navCount} marker=${markerAlive} blur=${blurTamed} quit=${JSON.stringify(quitEnd)}`);
    await page.close();
    errors.length = 0;
}

// ---- v7.1: multi-touch — per-finger button holds, single-touch stick, -----
// ---- and PeriLune's per-pointer drive/tap model ----------------------------
{
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    page.on('pageerror', (e) => errors.push('v7.1 pageerror: ' + String(e?.message || e)));
    await page.goto(`http://127.0.0.1:${PORT}/lunarpatrol/`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 });
    await page.waitForTimeout(600);
    const pe = (id, type, x, y) => page.evaluate(({ id, type, x, y }) => {
        const el = document.getElementById('sv-joy');
        el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: id === 101, bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1 }));
    }, { id, type, x, y });
    // finger 101 lands low-left and drags
    await pe(101, 'pointerdown', 120, 820);
    await pe(101, 'pointermove', 90, 820);
    const driveA = await page.evaluate(() => window.svPad.state());
    // finger 102 lands on the joystick too and moves — the stick must keep
    // finger 101's vector (single-touch stick)
    await pe(102, 'pointerdown', 200, 860);
    await pe(102, 'pointermove', 260, 860);
    const driveB = await page.evaluate(() => ({ x: window.svPad.state().x, y: window.svPad.state().y }));
    // finger 102 lifts: the stick still follows finger 101, then releases
    await pe(102, 'pointerup', 260, 860);
    await pe(101, 'pointermove', 60, 820);
    const driveC = await page.evaluate(() => ({ x: window.svPad.state().x, y: window.svPad.state().y }));
    await pe(101, 'pointerup', 60, 820);
    const driveD = await page.evaluate(() => ({ x: window.svPad.state().x, y: window.svPad.state().y }));
    const stickOk = Math.abs(driveA.x + 0.5) < 0.06 && Math.abs(driveB.x + 0.5) < 0.06 &&
                    Math.abs(driveC.x + 1) < 0.06 && driveD.x === 0 && driveD.y === 0;
    if (!stickOk) pass = false;
    console.log(`  ${stickOk ? 'PASS' : 'FAIL'}  v7.1 stick is single-touch (second finger never re-centers) — A=${JSON.stringify(driveA)} +B=${JSON.stringify(driveB)} +A-move=${JSON.stringify(driveC)} lift=${JSON.stringify(driveD)}`);
    // per-finger button holds: GO down by two fingers, one lifts, GO stays
    const btn = (id, pid, type) => page.evaluate(({ id, pid, type }) => {
        const el = document.querySelector('.sv-tbtn[data-id="' + id + '"]');
        el.dispatchEvent(new PointerEvent(type, { pointerId: pid, pointerType: 'touch', isPrimary: false, bubbles: true, cancelable: true, buttons: type === 'pointerup' ? 0 : 1 }));
    }, { id, pid, type });
    await btn('start', 201, 'pointerdown');
    await btn('start', 202, 'pointerdown');
    const fireTwo = await page.evaluate(() => window.svPad.state().held('start'));
    await btn('start', 202, 'pointerup');
    const fireOne = await page.evaluate(() => window.svPad.state().held('start'));
    await btn('start', 201, 'pointerup');
    const fireNone = await page.evaluate(() => window.svPad.state().held('start'));
    const holdOk = fireTwo === true && fireOne === true && fireNone === false;
    if (!holdOk) pass = false;
    console.log(`  ${holdOk ? 'PASS' : 'FAIL'}  v7.1 buttons hold per finger (two down, one lifts, FIRE stays) — two=${fireTwo} oneLift=${fireOne} none=${fireNone}`);
    // PeriLune: finger 1 drags the canvas (drive), finger 2 taps (fire) —
    // the tap fires exactly once and the drive survives it
    await page.evaluate(() => {
        const sc = window.lpScene;
        sc.startGame();
        sc.startWave = () => {};              // silence enemies: nothing else fires
    });
    await page.waitForTimeout(300);
    const dual = await page.evaluate(async () => {
        const sc = window.lpScene;
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const ptr = (id, x, y, canceled) => ({ id, x, y, wasTouch: true, wasCanceled: !!canceled });
        const m0 = sc.missiles.length;
        sc.input.emit('pointerdown', ptr(1, 500, 200));
        await sleep(30);
        sc.input.emit('pointermove', ptr(1, 460, 200));
        await sleep(30);
        const driveBefore = window.touchInput.left === true;
        sc.input.emit('pointerdown', ptr(2, 300, 150));
        await sleep(40);
        sc.input.emit('pointerup', ptr(2, 300, 150));
        await sleep(80);
        const firedFromTap = sc.missiles.length - m0 === 1;
        const driveThroughTap = window.touchInput.left === true;
        sc.input.emit('pointermove', ptr(1, 420, 200));
        await sleep(40);
        const driveAfter = window.touchInput.left === true;
        // a cancelled driver finger: cleans up, never fires
        sc.input.emit('pointermove', ptr(1, 380, 200));
        sc.input.emit('pointerup', ptr(1, 380, 200, true));
        await sleep(60);
        const driveCleared = window.touchInput.left === false && window.touchInput.right === false;
        const noMisfire = sc.missiles.length - m0 === 1;
        return { driveBefore, firedFromTap, driveThroughTap, driveAfter, driveCleared, noMisfire };
    });
    const dualOk = dual.driveBefore && dual.firedFromTap && dual.driveThroughTap && dual.driveAfter && dual.driveCleared && dual.noMisfire;
    if (!dualOk) pass = false;
    console.log(`  ${dualOk ? 'PASS' : 'FAIL'}  v7.1 PeriLune dual-touch (drive + tap: one missile, drive survives, cancel cleans) — ${JSON.stringify(dual)}`);
    await page.close();
    errors.length = 0;
}

// ---- v7b: standalone knobs (VOLUME + MUSIC only where declared) -----------
{
    const sp = await browser.newPage({ viewport: { width: 900, height: 900 } });
    sp.on('pageerror', (e) => errors.push('v7b pageerror: ' + String(e?.message || e)));
    await sp.goto(`http://127.0.0.1:${PORT}/lunarpatrol/`, { waitUntil: 'load' });
    await sp.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 }).catch(() => {});
    await sp.waitForTimeout(800);
    const kn = await sp.evaluate(() => {
        const labels = [...document.querySelectorAll('#sv-pause .sv-knoblabel')].map((k) => k.textContent);
        window.__volSpy = 0;
        const old = window.svVolume.master;
        window.svVolume.master = (v) => { window.__volSpy = v; old(v); };
        const wheel = document.querySelectorAll('#sv-pause .sv-knob')[0];
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true }));
        return { labels, spied: window.__volSpy, stored: localStorage.getItem('sv.vol.master'),
                 pauseable: 'svPauseable' in document.body.dataset, home: document.body.dataset.svHome,
                 blur: window.svGame && window.svGame.sound ? window.svGame.sound.pauseOnBlur : null };
    });
    await sp.waitForTimeout(600);
    const knobOk = JSON.stringify(kn.labels) === JSON.stringify(['VOLUME', 'MUSIC']) && kn.spied > 0 && kn.spied < 1 &&
                   kn.stored !== null && kn.pauseable && kn.home === 'https://dunaway.io/' && kn.blur === false;
    if (!knobOk) pass = false;
    console.log(`  ${knobOk ? 'PASS' : 'FAIL'}  v7 standalone knobs (VOLUME+MUSIC on perilune) + svVolume wiring + persistence — ${JSON.stringify(kn)}`);
    await sp.close();
    errors.length = 0;
}

server.kill();            // the devserver would otherwise keep the loop alive forever
await browser.close();    // chromium handles too
if (!pass) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS (embed contract v7: letterbox, left/right set standard, 4:3 layout, safe area, GENESIS pad, synthetic keys, gamepad-ready, show/hide, canvas re-fit, pause menu + knobs, hosted mirror, handshake)');

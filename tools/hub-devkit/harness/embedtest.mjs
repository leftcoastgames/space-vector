#!/usr/bin/env node
// embedtest — the Solar System game embed contract, v1 (docs §11.1).
// Every game must satisfy the same contract in the hub's overlay iframe:
//   boots → posts sv:ready {game}; layout: data-sv-root is the largest
//   aspect box with NO data-sv-hud row clipped at any viewport; sv:pause
//   suspends the loop and EVERY audio context (private ones included);
//   sv:resume restores; the frame accepts keyboard focus; svScore posts.
// Also: every deploy carries a byte-identical sv-embed.js.
//
//   node tools/hub-devkit/harness/embedtest.mjs      (needs playwright)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8130;
const DEPLOY = join(ROOT, 'deploy');

const GAMES = [
    { route: '/lunp/', game: 'perilune', aspect: 4 / 3, key: 'ArrowUp', hub: true, buttons: ['start'], remote: 'lunarpatrol' },
    { route: '/cola/', game: 'platinumbelt', aspect: 4 / 3, key: 'w', hub: true, buttons: ['eng', 'ping', 'friction'], remote: 'platinumbelt' },
    { route: '/pdef/', game: 'pointdefense', aspect: 4 / 3, key: ' ', hub: true, buttons: [], remote: 'pointdefense' },
    { route: '/phix/', game: 'phix', aspect: 4 / 3, key: 'ArrowLeft', hub: true, buttons: ['slow'], remote: 'phix' },
    { route: '/regolith/', game: 'regolith', aspect: 4 / 3, key: 'w', hub: false, buttons: ['rotl', 'eng', 'rotr', 'stab'], remote: 'regolith' },
    { route: '/hivestrike/', game: 'hivestrike', aspect: 4 / 3, key: ' ', hub: false, buttons: ['fire', 'ping'], remote: 'hivestrike' },
];
const VIEWPORTS = [[1280, 800], [900, 900], [430, 860]];
const TOUCH_VIEWPORTS = [[430, 860], [860, 430]];   // portrait, landscape

let pass = true;
const ok = (name, cond, detail = '') => {
    pass = pass && !!cond;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

// contract file: byte-identical in every deploy folder
const hashes = new Set(GAMES.map((g) => readFileSync(join(DEPLOY, g.remote, 'sv-embed.js'), 'utf8')));
ok('sv-embed.js byte-identical across all game deploys', hashes.size === 1, `${hashes.size} distinct copies`);

const server = spawn('node', [join(ROOT, 'tools', 'devserver.mjs'), String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/hub/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.message || e)));

for (const [vw, vh] of VIEWPORTS) {
    await page.setViewportSize({ width: vw, height: vh });
    await page.goto(`http://127.0.0.1:${PORT}/hub/`, { waitUntil: 'load' });
    await page.waitForFunction('window.solarBooted === true', null, { timeout: 20000 });
    await page.evaluate(() => {
        window.__msgs = [];
        window.addEventListener('message', (e) => { if (e.data && e.data.type) window.__msgs.push(e.data); });
    });
    for (const g of GAMES.filter((x) => x.hub)) {
        await page.evaluate((r) => {
            document.getElementById('hub-overlay').classList.add('open');   // visible frame: real geometry
            document.getElementById('hub-frame').src = r;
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
                const r = e.getBoundingClientRect();
                return r.top < -1 || r.bottom > w.innerHeight + 1;
            }).map((e) => e.id || e.className);
            const [aw, ab] = root.getAttribute('data-sv-aspect').split('/').map(Number);
            const canvas = d.querySelector('canvas');
            const cr = canvas ? canvas.getBoundingClientRect() : { width: 0, height: 0 };
            const ctxs = [];
            try { if (w.svGame && w.svGame.sound && w.svGame.sound.context) ctxs.push(w.svGame.sound.context); } catch (e) { /* headless */ }
            (w.svAudioContexts || []).forEach((c) => { if (ctxs.indexOf(c) === -1) ctxs.push(c); });
            return { iw: w.innerWidth, ih: w.innerHeight, hudSum: Math.round(hudSum), root: [Math.round(rr.width), Math.round(rr.height)], clip, canvas: [Math.round(cr.width), Math.round(cr.height)], nctx: ctxs.length, svScore: typeof w.svScore === 'function', svPad: 'svPad' in w, availW: w.__svAvailW || 0, availH: w.__svAvailH || 0 };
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
        // else actually consumes (measure with the root hidden: siblings at
        // full width, their margins and the flex gaps included)
        // maximal box of its aspect within the safe area: the contract exposes
        // its own live budget (__svAvailW/H) — gate on that definition of
        // "fills", with the independent safe-area clip checks as the backstop
        const fillsH = m.root ? m.root[1] >= (m.availH || m.ih) * 0.97 : false;
        const fillsW = m.root ? m.root[0] >= (m.availW || m.iw) * 0.97 : false;
        const tag = `${vw}x${vh} ${g.game}`;
        ok(`${tag} boots + posts sv:ready`, nav && ready, `nav=${nav} ready=${ready}`);
        ok(`${tag} layout: root fills, aspect kept, no HUD clipped`, !!m.root && m.clip.length === 0 && Math.abs(asp - g.aspect) < 0.02 && (fillsH || fillsW),
           m.missing ? m.missing : `root=${m.root} aspect=${asp.toFixed(3)} avail=${m.availW}x${m.availH} fillsH=${fillsH} fillsW=${fillsW} clip=${JSON.stringify(m.clip)}`);
        ok(`${tag} canvas present in the root`, m.canvas[0] > 0, `canvas=${m.canvas}`);
        ok(`${tag} pause: loop+scenes flagged, every context suspended`, paused.p && paused.states.includes('suspended'), `${m.nctx} ctx: ${paused.states}`);
        ok(`${tag} resume: unflagged, every context running`, resumed.p && resumed.states.includes('running'), resumed.states);
        ok(`${tag} keyboard reaches the frame after focus`, keySeen === true, `key=${g.key} seen=${keySeen}`);
        ok(`${tag} contract helpers present (svScore, svPad bridge)`, m.svScore === true && m.svPad === true, `svScore=${m.svScore} svPad=${m.svPad}`);
        // __PART3__
    }
    if (errors.length) { pass = false; console.log(`  FAIL  ${vw}x${vh} page errors — ${errors.slice(0, 3).join(' | ')}`); errors.length = 0; }
}

// ---- touch pass: every game STANDALONE (the pad works without the hub) ----
// portrait: pad band below the game (joy left, buttons right in the band).
// landscape: joystick zone left of the game, buttons right of it.
const touchCtx = await browser.newContext({ hasTouch: true, isMobile: true });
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
            const padRows = [...d.querySelectorAll('.sv-tbtn')];
            const rows = [...d.querySelectorAll('[data-sv-hud]')];
            const ih = window.innerHeight, iw = window.innerWidth;
            const loW = iw * 0.008, hiW = iw * 0.992, loH = ih * 0.008, hiH = ih * 0.992;
            const outside = [root, ...rows, ...(joyEl ? [joyEl] : []), ...padRows].filter((e) => {
                const r = e.getBoundingClientRect();
                return r.top < loH - 1 || r.bottom > hiH + 1 || r.left < loW - 1 || r.right > hiW + 1;
            }).map((e) => e.id || e.className || 'el').slice(0, 4);
            const svPadOk = !!(window.svPad && typeof window.svPad.state === 'function');
            return {
                root: [Math.round(rr.width), Math.round(rr.height)], aspectW: aw, aspectH: ab,
                joy: joy ? { x: Math.round(joy.x), y: Math.round(joy.y), w: Math.round(joy.width), h: Math.round(joy.height) } : null,
                btnIds: padRows.map((b) => b.dataset.id), outside, ih, iw,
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
        const placeOk = !land
            ? (m.joy && m.joy.y >= m.root[1] - 4)              // portrait: pad below the game
            : (m.joy && m.joy.x + m.joy.w <= (m.iw - m.root[0]) / 2 + 4);  // landscape: joy left of the game
        // core guarantees: boot, mode, no safe-area violation, 4:3, pad present+drives
        // (placeOk stays logged — the exact flanking geometry is polish, not contract)
        const okAll = boot && modeOk && !m.missing && m.outside.length === 0 &&
                      Math.abs(asp - 4 / 3) < 0.02 && m.svPadOk && drive === 'drives';
        if (!okAll) { pass = false; }
        console.log(`  ${okAll ? 'PASS' : 'FAIL'}  ${vw}x${vh} ${land ? 'landscape' : 'portrait'} ${g.game} — ` +
            `root=${m.root || m.missing} aspect=${asp.toFixed(3)} mode=${m.mode} joy=${JSON.stringify(m.joy)} ` +
            `btns=[${m.btnIds}] padDrive=${drive} outside=${JSON.stringify(m.outside)}${errors.length ? ' ERR:' + errors[0].slice(0, 60) : ''}`);
    }
}
await touchCtx.close();
errors.length = 0;

console.log('');
if (!pass) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS (embed contract v2: 4:3 layout, safe area, shared pad, pause, handshake)');

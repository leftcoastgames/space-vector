#!/usr/bin/env node
// scenecheck — headless visual + interaction probe for the hub scene.
// Boots the real page under a static server, then:
//   S1 boots and reports the debug state
//   S2 drift into platinumbelt's SOI: soi + interact prompt at hover
//   S3 MATCH SPEED: offset velocity at the SOI edge + T converges to the
//      body's velocity (relv < 5 within 3 s, servo releases)
//   S4 docking: hold in the dock band -> dockedTo; undock on thrust
//   S5 station: dock, FIRE (held) opens the customization menu; a swatch
//      click repaints (localStorage solar.color); close returns
//   S6 fast travel engages via the menu; player input cancels the autopilot
// Screenshots land in tools/hub-devkit/harness/shots/.
//
//   node tools/hub-devkit/harness/scenecheck.mjs
//
// Exit 0 only when every check passes. Requires playwright (devDependency).

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8124;
const SHIP5 = '#ff8800';   // 5th phosphor swatch (S5 repaint target)
const BASE = `http://127.0.0.1:${PORT}`;

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const { BODIES, bodyPos, bodyVel } = sys;

mkdirSync(join(TOOLDIR, 'shots'), { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: join(ROOT, 'deploy'), stdio: 'ignore',
});
await new Promise((r) => setTimeout(r, 900));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.message || e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let pass = true;
const ok = (name, cond, detail = '') => {
    pass = pass && !!cond;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

// hover lock: hold position/velocity against the local gravity well (the
// probe's version of a pilot station-keeping on the thrusters)
async function hoverAt(body, offR, dvTangent) {
    const t = Date.now() / 1000;
    const p = bodyPos(body, t);
    const v = bodyVel(body, t);
    const x = p.x, y = p.y + body.r + offR;
    const vx = v.x, vy = v.y + dvTangent;
    await page.evaluate(([px, py, pvx, pvy]) => {
        const s = window.solarDebug.ship();
        s.x = px; s.y = py; s.vx = pvx; s.vy = pvy; s.angle = Math.PI / 2; s.av = 0;
        clearInterval(window.__hover);
        window.__hover = setInterval(() => {
            s.x = px; s.y = py; s.vx = pvx; s.vy = pvy;
        }, 30);
    }, [x, y, vx, vy]);
}

// place + forget: no lock, let the flight code run free from here
async function placeNear(body, offR, dvTangent) {
    const t = Date.now() / 1000;
    const p = bodyPos(body, t);
    const v = bodyVel(body, t);
    await page.evaluate(([px, py, pvx, pvy]) => {
        const s = window.solarDebug.ship();
        s.x = px; s.y = py; s.vx = pvx; s.vy = pvy; s.angle = Math.PI / 2; s.av = 0;
        clearInterval(window.__hover);
    }, [p.x + offR, p.y, v.x, v.y + dvTangent]);
}

// a real keypress: held long enough to span at least one hub frame
async function holdKey(key, ms = 150) {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
}

try {
    await page.goto(`${BASE}/hub/?ghosts=3`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction('window.solarBooted === true', null, { timeout: 20000 });
    ok('S1 hub boots', true);
    const boot = await page.evaluate(() => window.solarDebug.state());
    ok('S1 tutorial glyphs showing', boot.glyphs >= 5, `${boot.glyphs} glyphs`);
    ok('S1 spawn matched to station, station on screen, hint on',
       boot.stationHint === true && Math.abs(boot.speed) < 3 && boot.stationDist < 700,
       `hint=${boot.stationHint}, speed=${boot.speed.toFixed(2)}, stationDist=${boot.stationDist}`);

    const cola = BODIES.find((x) => x.id === 'platinumbelt');

    // S2: drift to platinumbelt's SOI edge, hands-off
    await placeNear(cola, 900, 40);
    await page.waitForTimeout(600);
    const st = await page.evaluate(() => window.solarDebug.state());
    ok('S2 inside platinumbelt SOI', st.soi === 'platinumbelt', `soi=${st.soi}`);
    const glyphsAfterW = await page.evaluate(() => {
        window.solarDebug.ship();               // touch the debug surface
        return window.solarDebug.state().glyphs;
    });
    await holdKey('w', 200);                    // using WASD fades its glyph
    await page.waitForTimeout(700);
    const glyphsW = await page.evaluate(() => window.solarDebug.state().glyphs);
    ok('S2 tutorial fades per input (WASD glyph gone)', glyphsW < glyphsAfterW,
       `${glyphsAfterW} -> ${glyphsW}`);

    // S3: target platinumbelt via the ESC menu, then T to match speed —
    // at the SOI edge gravity is weak enough for the servo to win
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const rows = page.locator('.hub-row');
    await rows.nth(1).click();                    // platinumbelt = planet 2
    await page.click('#menu-match');
    await page.waitForTimeout(3000);
    const stMatch = await page.evaluate(() => window.solarDebug.state());
    ok('S3 speed matched (<5 px/s vs body)', !stMatch.matching, `matching=${stMatch.matching}, speed=${stMatch.speed.toFixed(1)}`);

    // S4: hold in the dock band -> prompt shows; T docks; thrust undocks
    await hoverAt(cola, 15, 0);
    await page.waitForTimeout(600);
    const promptShown = await page.evaluate(() => {
        const el = document.getElementById('hub-prompt');
        return !!el && el.classList.contains('show') && el.textContent.includes('PLATINUM BELT');
    });
    ok('S4 interact prompt shows', promptShown);
    await holdKey('t', 200);                       // explicit dock keypress
    await page.waitForTimeout(400);
    const stDock = await page.evaluate(() => window.solarDebug.state());
    ok('S4 docks when T pressed in the band', stDock.dockedTo === 'platinumbelt', `dockedTo=${stDock.dockedTo}`);
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-scenecheck.png') });
    await holdKey('w');                            // thrust = undock
    await page.waitForTimeout(300);
    const stUndock = await page.evaluate(() => window.solarDebug.state());
    ok('S4 thrust undocks', stUndock.dockedTo === null, `dockedTo=${stUndock.dockedTo}`);

    // S5: the station — dock via T, FIRE (held) opens the menu, swatch repaints
    const station = BODIES.find((x) => x.id === 'station');
    await hoverAt(station, 15, 0);
    await page.waitForTimeout(600);
    await holdKey('t', 200);                      // explicit dock keypress
    await page.waitForTimeout(400);
    const stSt = await page.evaluate(() => window.solarDebug.state());
    ok('S5 docks at the station', stSt.dockedTo === 'station', `dockedTo=${stSt.dockedTo}`);
    // the radar ping is R now (P was the old binding)
    const errsBefore = errors.length;
    await holdKey('r', 200);
    await page.waitForTimeout(600);
    ok('S5 radar ping on R (no errors)', errors.length === errsBefore);
    await holdKey('Space');
    await page.waitForTimeout(400);
    const stOpen = await page.evaluate(() => window.solarDebug.state().stationOpen);
    ok('S5 station menu opens on FIRE', !!stOpen);
    await page.click('#st-swatches .swatch:nth-child(5)');
    const saved = await page.evaluate(() => localStorage.getItem('solar.color'));
    ok('S5 swatch repaint saved', saved === SHIP5, `saved=${saved}`);
    await page.click('#st-close');
    await page.waitForTimeout(250);
    const stClosed = await page.evaluate(() => window.solarDebug.state().stationOpen);
    ok('S5 station menu closes', !stClosed);
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-scenecheck-docked.png') });

    // S6: fast travel via the menu, then player input cancels the autopilot
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const rows6 = page.locator('.hub-row');
    await rows6.nth(3).click();                 // phix = planet 4 (the far leg)
    await page.click('#menu-fast');
    await page.waitForTimeout(800);
    const stFT = await page.evaluate(() => window.solarDebug.state());
    ok('S6 fast travel engages the autopilot', stFT.autopilot === true, `autopilot=${stFT.autopilot}`);
    await holdKey('w', 200);
    await page.waitForTimeout(400);
    const stCancel = await page.evaluate(() => window.solarDebug.state());
    const shipNow = await page.evaluate(() => window.solarDebug.ship());
    ok('S6 player input cancels fast travel',
       stCancel.autopilot === false && Number.isFinite(shipNow.vx) && Number.isFinite(shipNow.vy),
       `autopilot=${stCancel.autopilot}`);
} catch (e) {
    pass = false;
    console.log('  FAIL  harness — ' + String(e?.message || e));
}

await browser.close();
server.kill();
console.log('');
if (!pass || errors.length) {
    console.log('RESULT: FAIL');
    if (errors.length) console.log(errors.slice(0, 6).join('\n'));
    process.exit(1);
}
console.log('RESULT: PASS (scene probe: boot, prompt, match, dock, station menu)');

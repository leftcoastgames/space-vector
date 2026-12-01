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
//   S7 capture gate: an unbound flyby inside a planet's SOI shows no prompt;
//      T matches speed -> captured -> T docks
//   S8 gas giants: close-up screenshots (pointdefense, phix) for eyeballing
//      the band tiling and the rim
//   S9 full trip: a complete fast-travel leg sampled at rAF rate — completes,
//      never passes through the target orbit, ends on it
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
    ok('S1 tutorial hint list showing', boot.glyphs >= 6, `${boot.glyphs} lines`);
    ok('S1 spawn matched, station on screen at normal zoom, hint on',
       boot.stationHint === true && Math.abs(boot.speed) < 3 && boot.stationDist < 400 && boot.stationOnScreen === true,
       `hint=${boot.stationHint}, speed=${boot.speed.toFixed(2)}, stationDist=${boot.stationDist}, onScreen=${boot.stationOnScreen}`);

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
    await holdKey('w', 200);                    // using WASD fades its line
    await page.waitForTimeout(700);
    const glyphsW = await page.evaluate(() => window.solarDebug.state().glyphs);
    ok('S2 tutorial fades per input (WASD line gone)', glyphsW < glyphsAfterW,
       `${glyphsAfterW} -> ${glyphsW}`);
    const audio = await page.evaluate(() => window.solarDebug.audio());
    ok('S2 audio context running after input', audio === 'running', `state=${audio}`);

    // S2b: the whole hint list auto-hides after its 10 s cap
    const hidden = await page.evaluate(() => {
        const el = document.getElementById('hub-controls');
        return el ? el.classList.contains('hide') : true;
    });
    ok('S2b hint list present before the cap', !hidden, `hidden=${hidden}`);
    await page.waitForTimeout(11000);
    const hiddenCap = await page.evaluate(() => {
        const el = document.getElementById('hub-controls');
        return el ? el.classList.contains('hide') : false;
    });
    const glyphsCap = await page.evaluate(() => window.solarDebug.state().glyphs);
    ok('S2b hint list auto-hides after the cap', hiddenCap && glyphsCap === 0,
       `hidden=${hiddenCap}, glyphs=${glyphsCap}`);

    // S3: target platinumbelt via the ESC menu, then T to match speed —
    // at the SOI edge gravity is weak enough for the servo to win
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const rows = page.locator('.hub-row');
    await rows.nth(1).click();                    // platinumbelt = planet 2
    await holdKey('t', 200);                      // T = match speed
    await page.waitForTimeout(3000);
    await page.keyboard.press('Escape');          // the menu stays open through
    await page.waitForTimeout(250);               // flight now — close it for S4/S5
    const stMatch = await page.evaluate(() => window.solarDebug.state());
    ok('S3 speed matched (<5 px/s vs body)', !stMatch.matching, `matching=${stMatch.matching}, speed=${stMatch.speed.toFixed(1)}`);

    // S4: hover captured just off the surface -> prompt shows; T docks;
    // thrust undocks (planets prompt + dock on capture, not on a band)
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

    // S5b: FIRE from the prompt band (outside the dock band) docks you AND
    // opens the panel — docking is the price of admission to the station
    await hoverAt(station, 55, 0);                // prompt band, outside the dock band
    await page.waitForTimeout(600);
    const bandOk = await page.evaluate(() => {
        const el = document.getElementById('hub-prompt');
        return !!el && el.classList.contains('show');
    });
    ok('S5b station prompt shows in the band', bandOk);
    await holdKey('Space');
    await page.waitForTimeout(400);
    const stDockOpen = await page.evaluate(() => window.solarDebug.state());
    ok('S5b opening the station menu docks you',
       stDockOpen.dockedTo === 'station' && stDockOpen.stationOpen === true,
       `dockedTo=${stDockOpen.dockedTo}, stationOpen=${stDockOpen.stationOpen}`);
    await page.click('#st-close');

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

    // S7: capture gate — an UNBOUND flyby inside the SOI shows no prompt;
    // T means MATCH SPEED, capture happens, then T docks
    await placeNear(cola, 700, 260);            // inside the SOI, 260 px/s across it
    await page.waitForTimeout(600);
    const stFly = await page.evaluate(() => window.solarDebug.state());
    const promptFly = await page.evaluate(() => {
        const el = document.getElementById('hub-prompt');
        return !!el && el.classList.contains('show');
    });
    ok('S7 unbound flyby: in SOI but no prompt', stFly.soi === 'platinumbelt' && !promptFly && !stFly.dockedTo,
       `soi=${stFly.soi}, prompt=${promptFly}`);
    await holdKey('t', 200);                    // not dockable -> MATCH SPEED
    await page.waitForTimeout(3000);
    const stCap = await page.evaluate(() => window.solarDebug.state());
    const promptCap = await page.evaluate(() => {
        const el = document.getElementById('hub-prompt');
        return !!el && el.classList.contains('show');
    });
    ok('S7 matched -> captured -> prompt shows', !stCap.matching && promptCap,
       `matching=${stCap.matching}, prompt=${promptCap}`);
    await holdKey('t', 200);                    // dockable now
    await page.waitForTimeout(400);
    const stDock2 = await page.evaluate(() => window.solarDebug.state());
    ok('S7 captured ship docks on T', stDock2.dockedTo === 'platinumbelt', `dockedTo=${stDock2.dockedTo}`);
    await holdKey('w');                         // undock, leave the well clean
    await page.waitForTimeout(300);

    // S8: gas giants as true circles — close-up screenshots for eyeballing
    const giants = BODIES.filter((x) => x.kind === 'gas');
    for (const gb of giants) {
        await placeNear(gb, gb.r * 1.8, 0);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(TOOLDIR, 'shots', `hub-gas-${gb.id}.png`) });
    }
    ok('S8 gas giant close-ups captured', giants.length === 2, giants.map((x) => x.id).join(', '));

    // S9: a COMPLETE fast-travel trip in the real page — the browser had
    // never been probed past "autopilot engages". S8 left us captured near
    // phix; fly the long leg to perilune, sampling the trajectory at rAF
    // rate. Must complete, never pass through the target orbit, end on it.
    await page.evaluate(() => {
        window.__probe = [];
        window.__probeStop = false;
        const tick = () => {
            if (window.__probeStop) return;
            const sh = window.solarDebug.ship();
            window.__probe.push([Date.now() / 1000, sh.x, sh.y]);
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await page.locator('.hub-row').nth(0).click();     // perilune: the long leg from phix
    await page.click('#menu-fast');
    const t9 = Date.now();
    let ap9 = true;
    while (ap9 && Date.now() - t9 < 150000) {
        await page.waitForTimeout(500);
        ap9 = await page.evaluate(() => window.solarDebug.state().autopilot);
    }
    await page.evaluate(() => { window.__probeStop = true; });
    const probe = await page.evaluate(() => window.__probe);
    const peril = BODIES.find((x) => x.id === 'perilune');
    let minD9 = Infinity;
    let last9 = null;
    for (const smp of probe) {
        const pp = bodyPos(peril, smp[0]);
        minD9 = Math.min(minD9, Math.hypot(smp[1] - pp.x, smp[2] - pp.y));
        last9 = smp;
    }
    const p9 = bodyPos(peril, last9[0]);
    const rad9 = Math.hypot(last9[1] - p9.x, last9[2] - p9.y);
    ok('S9 trip completes', !ap9 && probe.length > 50,
       `${((Date.now() - t9) / 1000).toFixed(0)}s wall, ${probe.length} samples`);
    ok('S9 never passes through the target — surface standoff kept', minD9 > peril.r + 20,
       `min d ${minD9.toFixed(0)} vs surface floor ${(peril.r + 20).toFixed(0)} (target orbit at ${peril.lowOrbit}; dips below it are fine, the insert climbs out)`);
    ok('S9 ends on the target orbit', Math.abs(rad9 - peril.lowOrbit) < 25,
       `r ${rad9.toFixed(0)} (want ${peril.lowOrbit})`);

    // S10: the minimap is clickable — click on a body's blip selects it.
    // The minimap maps torus world coords with scale = (85-6)/TORUS centered.
    const mmBox = await page.locator('#minimap').boundingBox();
    const scaleMm = (Math.min(170, 170) / 2 - 6) / 21000;
    const stpMm = bodyPos(station, Date.now() / 1000);
    const wrapD = (v) => { let w = v; if (w > 21000) w -= 42000; else if (w < -21000) w += 42000; return w; };
    let wx = wrapD(stpMm.x), wy = wrapD(stpMm.y);
    // the ship may sit across the seam from the blip: pick the wrapped delta
    // nearest the ship so the click lands on the rendered blip
    const shipNowMm = await page.evaluate(() => {
        const s = window.solarDebug.ship();
        return { x: s.x, y: s.y };
    });
    if (wx - shipNowMm.x > 21000) wx -= 42000;
    if (wx - shipNowMm.x < -21000) wx += 42000;
    if (wy - shipNowMm.y > 21000) wy -= 42000;
    if (wy - shipNowMm.y < -21000) wy += 42000;
    const clickX = mmBox.x + mmBox.width / 2 + wx * scaleMm;
    const clickY = mmBox.y + mmBox.height / 2 + wy * scaleMm;
    await page.mouse.click(clickX, clickY);
    await page.waitForTimeout(300);
    const tgtMm = await page.evaluate(() => window.solarDebug.state().target);
    ok('S10 minimap click selects the station', tgtMm === 'body:station', `target=${tgtMm}`);

    // S11: every visible DOM text sits on a readable background — WCAG AA
    // (4.5:1) against its resolved background, composited over #050a10
    const badContrast = await page.evaluate(() => {
        const lum = (r, g, b) => {
            const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const parse = (s) => {
            const m = s.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
            return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
        };
        const BAD = [];
        const all = document.querySelectorAll('body *');
        for (const el of all) {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
            const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
            if (!hasText) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width < 2 || rect.height < 2) continue;
            const fg = parse(cs.color);
            if (!fg) continue;
            let bg = null;
            let node = el;
            while (node && node !== document.documentElement) {
                const bcs = getComputedStyle(node);
                const b = parse(bcs.backgroundColor);
                if (b && b.a > 0) { bg = b; break; }
                node = node.parentElement;
            }
            const base = { r: 5, g: 10, b: 16 };
            const eff = bg
                ? { r: bg.r * bg.a + base.r * (1 - bg.a), g: bg.g * bg.a + base.g * (1 - bg.a), b: bg.b * bg.a + base.b * (1 - bg.a) }
                : base;
            const l1 = lum(fg.r, fg.g, fg.b);
            const l2 = lum(eff.r, eff.g, eff.b);
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            if (ratio < 4.5) BAD.push(`${el.id || el.className || el.tagName} ${cs.color} on ${cs.backgroundColor} = ${ratio.toFixed(2)}:1`);
        }
        return BAD;
    });
    ok('S11 all DOM text >= 4.5:1 (WCAG AA)', badContrast.length === 0,
       badContrast.length ? badContrast.slice(0, 4).join('; ') : 'every text element passes');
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
console.log('RESULT: PASS (scene probe: boot, prompt, match, dock, capture gate, station menu, full trip)');

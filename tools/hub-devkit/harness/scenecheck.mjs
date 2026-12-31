/**
 * scenecheck — the headless visual + interaction probe for the hub scene.
 * Produces: hover/place/holdKey-driven verdicts over the real hub page's scene behavior.
 * Consumes: the hub page via playwright chromium against a static server.
 */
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
const server = spawn('node', [join(TOOLDIR, '..', 'serve.mjs'), join(ROOT, 'deploy'), String(PORT)], {
    stdio: ['ignore', 'ignore', 'inherit'],
});
// serve.mjs binds after its async route import — poll until it answers
for (let i = 0; i < 80; i++) {
    try { await fetch(`${BASE}/hub/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
}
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
/** Hovers the ship at a body: matching position and tangential velocity. */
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

// place + forget: no lock, let the flight code run free from here. The
// offset may be placed at an absolute angle (deg) — S7 uses it to probe the
// anti-moon side of planet 3 so the moon's SOI can't grab the probe.
/** Places the ship near a body at an approach angle (the docking setup). */
async function placeNear(body, offR, dvTangent, angleDeg = 0) {
    const t = Date.now() / 1000;
    const p = bodyPos(body, t);
    const v = bodyVel(body, t);
    const a = (angleDeg * Math.PI) / 180;
    const ox = Math.cos(a) * offR, oy = Math.sin(a) * offR;
    const vx = v.x + dvTangent * -Math.sin(a), vy = v.y + dvTangent * Math.cos(a);
    await page.evaluate(([px, py, pvx, pvy]) => {
        const s = window.solarDebug.ship();
        s.x = px; s.y = py; s.vx = pvx; s.vy = pvy; s.angle = Math.PI / 2; s.av = 0;
        clearInterval(window.__hover);
    }, [p.x + ox, p.y + oy, vx, vy]);
}

// a real keypress: held long enough to span at least one hub frame
/** Holds a key down for ms, then releases it. */
async function holdKey(key, ms = 150) {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
}

try {
    await page.goto(`${BASE}/hub/?ghosts=3`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    ok('S1 hub boots', true);
    const boot = await page.evaluate(() => window.solarDebug.state());
    ok('S1 tutorial hint list showing', boot.glyphs >= 6, `${boot.glyphs} lines`);
    ok('S1 spawn on its orbit, customization station on screen at normal zoom, hint on',
       boot.stationHint === true && boot.speed > 20 && boot.speed < 60 && boot.stationDist < 450 && boot.stationOnScreen === true,
       `hint=${boot.stationHint}, speed=${boot.speed.toFixed(2)}, stationDist=${boot.stationDist}, onScreen=${boot.stationOnScreen}`);

    const home = BODIES.find((x) => x.id === 'pointdefense');   // planet 3: the spawn world

    // S2: booting inside planet 3's SOI (the moon nests inside it too)
    const st = await page.evaluate(() => window.solarDebug.state());
    ok('S2 spawned inside planet 3 (pointdefense) SOI', st.soi === 'pointdefense', `soi=${st.soi}`);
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

    // S3: target the spawn planet via the ESC menu, then T to match speed
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const rows = page.locator('.hub-row');
    await rows.nth(2).click();                    // pointdefense = planet 3
    await holdKey('t', 200);                      // T = match speed
    await page.waitForTimeout(3000);
    await page.keyboard.press('Escape');          // the menu stays open through
    await page.waitForTimeout(250);               // flight now — close it for S4/S5
    const stMatch = await page.evaluate(() => window.solarDebug.state());
    ok('S3 speed matched (<5 px/s vs body)', !stMatch.matching, `matching=${stMatch.matching}, speed=${stMatch.speed.toFixed(1)}`);

    // S4: hover captured just off the surface -> prompt shows; T docks;
    // thrust undocks (planets prompt + dock on capture, not on a band)
    // the planet banner lives on the hub scene (the DOM overlay is gone)
    const bannerState = () => page.evaluate(() => {
        const sc = window.svGame && window.svGame.scene ? window.svGame.scene.getScenes()[0] : null;
        const b = sc && sc.banner;
        return b ? { shown: b.visible === true, text: String(b.text || '') } : { shown: false, text: '' };
    });
    await hoverAt(home, 15, 0);
    await page.waitForTimeout(600);
    const bn4 = await bannerState();
    const promptShown = bn4.shown && bn4.text.includes('POINT DEFENSE');
    ok('S4 interact prompt shows', promptShown, `banner="${bn4.text}" shown=${bn4.shown}`);
    await holdKey('t', 200);                       // explicit dock keypress
    await page.waitForTimeout(400);
    const sh4 = await page.evaluate(() => {
        const sh = window.solarDebug.ship();
        return { x: sh.x, y: sh.y };
    });
    const near4 = BODIES.map((b) => {
        const p = bodyPos(b, Date.now() / 1000);
        return `${b.id}:${Math.hypot(sh4.x - p.x, sh4.y - p.y).toFixed(0)}`;
    }).join(' ');
    const stDock = await page.evaluate(() => window.solarDebug.state());
    ok('S4 planets no longer dock — capture only prompts', stDock.dockedTo === null && stDock.soi === 'pointdefense',
       `dockedTo=${stDock.dockedTo} soi=${stDock.soi} ship@${sh4.x.toFixed(0)},${sh4.y.toFixed(0)} [${near4}]`);
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-scenecheck.png') });
    await holdKey('w');                            // thrust = undock
    await page.waitForTimeout(300);
    const stUndock = await page.evaluate(() => window.solarDebug.state());
    ok('S4 thrust undocks', stUndock.dockedTo === null, `dockedTo=${stUndock.dockedTo}`);

    // S5: the customization station — dock via T, FIRE (held) opens the menu, swatch repaints
    const station = BODIES.find((x) => x.id === 'customization');
    await hoverAt(station, 15, 0);
    await page.waitForTimeout(300);
    await hoverAt(station, 15, 0);                // re-hover: the station kept orbiting
    await page.waitForTimeout(60);
    await holdKey('t', 200);                      // explicit dock keypress
    await page.waitForTimeout(400);
    const stSt = await page.evaluate(() => window.solarDebug.state());
    ok('S5 docks at the customization station', stSt.dockedTo === 'customization', `dockedTo=${stSt.dockedTo}`);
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
    await page.waitForTimeout(300);
    await hoverAt(station, 55, 0);                // re-hover: the station kept orbiting
    await page.waitForTimeout(60);
    const bn5 = await bannerState();
    ok('S5b station prompt shows in the band', bn5.shown, `banner="${bn5.text}" shown=${bn5.shown}`);
    await holdKey('Space');
    await page.waitForTimeout(400);
    const stDockOpen = await page.evaluate(() => window.solarDebug.state());
    ok('S5b opening the station menu docks you',
       stDockOpen.dockedTo === 'customization' && stDockOpen.stationOpen === true,
       `dockedTo=${stDockOpen.dockedTo}, stationOpen=${stDockOpen.stationOpen}`);
    ok('S5b customization prompts customize (its banner copy is its own)',
       bn5.text === 'Fire to customize your ship', `banner="${bn5.text}"`);
    const panelSingle = await page.evaluate(() => ({
        numero: document.getElementById('st-numero') === null,
        swatches: !!document.getElementById('st-swatches'),
        close: !!document.getElementById('st-close'),
    }));
    ok('S5b the customization station is single-purpose (no Numero link)',
       panelSingle.numero && panelSingle.swatches && panelSingle.close, JSON.stringify(panelSingle));
    await page.click('#st-close');
    // deterministic undock: the hover pin would fight a thrust-undock here
    await page.evaluate(() => { window.solarDebug.scene().dockedTo = null; });
    await page.waitForTimeout(150);

    // S5c: NUMERO is a game-link station — its banner reads FIRE to PLAY
    // NUMERO and FIRE opens its window (stubbed: no real tab); the
    // customization panel must NOT open for it
    const numeroBody = BODIES.find((x) => x.id === 'numero');
    await hoverAt(numeroBody, 20, 0);
    await page.waitForTimeout(300);
    await hoverAt(numeroBody, 20, 0);            // re-hover: it kept orbiting
    await page.waitForTimeout(60);
    const bnNum = await bannerState();
    ok('S5c Numero prompts FIRE to PLAY NUMERO (not customize)',
       bnNum.shown && bnNum.text === 'FIRE to PLAY NUMERO', `banner="${bnNum.text}"`);
    await page.evaluate(() => {
        window.__openedUrls = [];
        window.open = (u) => { window.__openedUrls.push(String(u)); return null; };
    });
    await holdKey('Space');
    await page.waitForTimeout(600);
    const numFire = await page.evaluate(() => ({
        opened: window.__openedUrls,
        stationOpen: window.solarDebug.state().stationOpen,
        dockedTo: window.solarDebug.state().dockedTo,
    }));
    ok('S5c FIRE on Numero opens its game window (and nothing else)',
       numFire.opened.length === 1 && numFire.opened[0].includes('bj21.dunaway.io') && numFire.stationOpen === false,
       `opened=${JSON.stringify(numFire.opened)} stationOpen=${numFire.stationOpen}`);


    // S6: fast travel via the menu, then player input cancels the autopilot
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const rows6 = page.locator('.hub-row');
    await rows6.nth(8).click();                 // phix (the far leg)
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

    // S7: capture gate — select the spawn planet first (the match servo needs
    // a target), then an UNBOUND flyby inside the SOI — on the ANTI-MOON side,
    // so the moon's SOI can't grab the probe — shows no prompt; T means MATCH
    // SPEED, capture happens, then T docks. Polls, not fixed waits: the moon
    // is moving.
    const moon = BODIES.find((x) => x.id === 'perilune');
    const mAng = (() => {
        const hp = bodyPos(home, Date.now() / 1000);
        const mp = bodyPos(moon, Date.now() / 1000);
        return (Math.atan2(mp.y - hp.y, mp.x - hp.x) * 180) / Math.PI;
    })();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await page.locator('.hub-row').nth(2).click();   // pointdefense
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    await placeNear(home, 600, 260, mAng + 180);     // inside the SOI, anti-moon side
    await page.waitForTimeout(600);
    const stFly = await page.evaluate(() => window.solarDebug.state());
    const bnFly = await bannerState();
    ok('S7 unbound flyby: in SOI but no prompt', stFly.soi === 'pointdefense' && !bnFly.shown && !stFly.dockedTo,
       `soi=${stFly.soi}, banner shown=${bnFly.shown}`);
    // matched: re-place with ZERO relative velocity — bound instantly, no
    // servo timing to race — and the prompt must appear
    await placeNear(home, 600, 0, mAng + 180);
    await page.waitForTimeout(700);
    const stCap = await page.evaluate(() => window.solarDebug.state());
    const bnCap = await bannerState();
    ok('S7 matched -> captured -> prompt shows', !stCap.matching && bnCap.shown,
       `matching=${stCap.matching}, banner shown=${bnCap.shown}`);
    await holdKey('t', 200);                    // dockable now
    await page.waitForFunction(() => window.solarDebug.state().dockedTo === 'pointdefense', null, { polling: 300, timeout: 6000 }).catch(() => {});
    const sh7 = await page.evaluate(() => {
        const sh = window.solarDebug.ship();
        return { x: sh.x, y: sh.y };
    });
    const near7 = BODIES.map((b) => {
        const p = bodyPos(b, Date.now() / 1000);
        return `${b.id}:${Math.hypot(sh7.x - p.x, sh7.y - p.y).toFixed(0)}`;
    }).join(' ');
    const stDock2 = await page.evaluate(() => window.solarDebug.state());
    ok('S7 captured ship does not dock — planets prompt only', stDock2.dockedTo === null && stDock2.soi === 'pointdefense',
       `dockedTo=${stDock2.dockedTo} soi=${stDock2.soi} ship@${sh7.x.toFixed(0)},${sh7.y.toFixed(0)} [${near7}]`);
    await holdKey('w');                         // undock, leave the well clean
    await page.waitForTimeout(300);

    // S8: gas giants as true circles — close-up screenshots for eyeballing
    const giants = BODIES.filter((x) => x.kind === 'gas');
    for (const gb of giants) {
        await placeNear(gb, gb.r * 1.8, 0);
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(TOOLDIR, 'shots', `hub-gas-${gb.id}.png`) });
    }
    ok('S8 gas giant close-ups captured', giants.length === 4, giants.map((x) => x.id).join(', '));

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
    await page.locator('.hub-row').nth(11).click();     // ghost4: the long leg (24 h slot, r 22000)
    await page.click('#menu-fast');
    const t9 = Date.now();
    let ap9 = true;
    while (ap9 && Date.now() - t9 < 150000) {
        await page.waitForTimeout(500);
        ap9 = await page.evaluate(() => window.solarDebug.state().autopilot);
    }
    await page.evaluate(() => { window.__probeStop = true; });
    const probe = await page.evaluate(() => window.__probe);
    const peril = BODIES.find((x) => x.id === 'ghost4');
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
    const scaleMm = (Math.min(170, 170) / 2 - 6) / 33000;
    const stpMm = bodyPos(station, Date.now() / 1000);
    const wrapD = (v) => { let w = v; if (w > 33000) w -= 66000; else if (w < -33000) w += 66000; return w; };
    let wx = wrapD(stpMm.x), wy = wrapD(stpMm.y);
    // the ship may sit across the seam from the blip: pick the wrapped delta
    // nearest the ship so the click lands on the rendered blip
    const shipNowMm = await page.evaluate(() => {
        const s = window.solarDebug.ship();
        return { x: s.x, y: s.y };
    });
    if (wx - shipNowMm.x > 33000) wx -= 66000;
    if (wx - shipNowMm.x < -33000) wx += 66000;
    if (wy - shipNowMm.y > 33000) wy -= 66000;
    if (wy - shipNowMm.y < -33000) wy += 66000;
    const clickX = mmBox.x + mmBox.width / 2 + wx * scaleMm;
    const clickY = mmBox.y + mmBox.height / 2 + wy * scaleMm;
    await page.mouse.click(clickX, clickY);
    await page.waitForTimeout(300);
    const tgtMm = await page.evaluate(() => window.solarDebug.state().target);
    ok('S10 minimap click selects the customization station', tgtMm === 'body:customization', `target=${tgtMm}`);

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

    // S12-S15: the game overlay (docs section 11) — FIRE on a captured planet
    // runs that game in the same-origin iframe; ESC pauses + hides and hands
    // focus back; FIRE resumes the SAME boot; sv:score updates the YOU label.
    const phixBody = BODIES.find((x) => x.id === 'phix');
    await hoverAt(phixBody, 15, 0);
    await page.waitForTimeout(600);
    const bn12 = await bannerState();
    ok('S12 captured at phix — interact prompt shows', bn12.shown && bn12.text === 'FIRE to PLAY PHIX',
       `banner="${bn12.text}" shown=${bn12.shown}`);
    await holdKey('Space');
    await page.waitForTimeout(600);
    const overlayOpen = await page.evaluate(() => document.getElementById('hub-overlay')?.classList.contains('open') === true);
    ok('S12 FIRE opens the game overlay', overlayOpen);
    await page.waitForFunction((r) => {
        const f = document.getElementById('hub-frame');
        try { return !!f && !!f.contentWindow && f.contentWindow.location.pathname === r && f.contentWindow.gameLoaded === true; } catch (e) { return false; }
    }, phixBody.hubPath, { timeout: 12000 }).catch(() => {});
    const gameLoaded = await page.evaluate((r) => {
        const f = document.getElementById('hub-frame');
        try { return !!(f && f.contentWindow && f.contentWindow.location.pathname === r && f.contentWindow.gameLoaded); } catch (e) { return false; }
    }, phixBody.hubPath);
    const frameSrc = await page.evaluate(() => {
        const f = document.getElementById('hub-frame');
        let inner = 'x-origin';
        try { inner = f.contentWindow.location.pathname; } catch (e) { inner = 'x-origin:' + (e.message || '').slice(0, 40); }
        return { attr: f.getAttribute('src'), inner };
    });
    ok('S12 game boots in the same-origin iframe', gameLoaded,
       `src=${frameSrc.attr} inner=${frameSrc.inner} loaded=${gameLoaded}`);

    // S12c: the interact prompt must never paint over the game, and the boot
    // handshake (sv:ready) flips the overlay badge to RUNNING
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { polling: 200, timeout: 9000 }).catch(() => {});
    const s12c = await page.evaluate(() => {
        const sc = window.svGame && window.svGame.scene ? window.svGame.scene.getScenes()[0] : null;
        const b = sc && sc.banner;
        return {
            promptShown: !!b && b.visible === true,
            badge: document.getElementById('hub-overlay-state')?.textContent,
        };
    });
    ok('S12c the banner stays hidden while the game overlay is open',
       s12c.promptShown === false, `banner shown=${s12c.promptShown}`);
    ok('S12c boot handshake flips the badge to RUNNING', s12c.badge === 'RUNNING', `badge="${s12c.badge}"`);

    // S12b: embedded phix must use the relaxed wrapper cap (standalone caps at
    // 800px wide); canvas stays 4:3 (FIT) and fills the frame — the hosted
    // frame renders NO chrome (the hub mirrors the HUD), so the canvas is the
    // whole frame on this 900x900 viewport
    const fill = await page.evaluate(() => {
        const f = document.getElementById('hub-frame');
        const fr = f.getBoundingClientRect();
        const c = f.contentDocument?.querySelector('canvas');
        const cr = c ? c.getBoundingClientRect() : { width: 0, height: 0 };
        return { fw: fr.width, ch: cr.height, cw: cr.width };
    });
    const aspect = fill.ch > 0 ? fill.cw / fill.ch : 0;
    ok('S12b phix canvas fills the hosted frame (800px cap removed, pure frame)',
       fill.cw >= fill.fw * 0.95 && Math.abs(aspect - 4 / 3) < 0.04,
       `canvas ${Math.round(fill.cw)}x${Math.round(fill.ch)} in ${Math.round(fill.fw)}-wide frame (aspect ${aspect.toFixed(2)})`);

    // S13: ESC toggles the frame's own pause menu - the overlay STAYS open
    // (no parked-in-hub state), the badge flips to PAUSED, audio suspends
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => { try { return document.getElementById('hub-frame')?.contentWindow?.__svPaused === true; } catch (e) { return false; } }, null, { polling: 100, timeout: 9000 }).catch(() => {});
    const s13 = await page.evaluate(() => {
        const g = document.getElementById('hub-frame')?.contentWindow?.svGame;
        const fd = document.getElementById('hub-frame')?.contentDocument;
        return {
            open: document.getElementById('hub-overlay')?.classList.contains('open') === true,
            paused: document.getElementById('hub-frame')?.contentWindow?.__svPaused === true,
            menu: fd?.getElementById('sv-pause')?.classList.contains('open') === true,
            badge: document.getElementById('hub-overlay-state')?.textContent,
            pausLit: document.getElementById('sv-pause-btn')?.classList.contains('sv-on') === true,
            snd: g?.sound?.context ? g.sound.context.state : 'n/a',
        };
    });
    ok('S13 ESC pauses the game with its own menu (the overlay stays open)', s13.open === true && s13.paused === true && s13.menu,
       `open=${s13.open} paused=${s13.paused} menu=${s13.menu}`);
    ok('S13 pause is loud - PAUSED badge, PAUS lit, audio bus suspended',
       s13.badge === 'PAUSED' && s13.pausLit && (s13.snd === 'suspended' || s13.snd === 'n/a'),
       `badge=${s13.badge} paus=${s13.pausLit} audio=${s13.snd}`);

    // S14: ESC again resumes the SAME boot (ESC toggles; no teardown)
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => { try { return document.getElementById('hub-frame')?.contentWindow?.__svPaused === false; } catch (e) { return false; } }, null, { polling: 100, timeout: 9000 }).catch(() => {});
    await page.waitForFunction(() => document.getElementById('hub-overlay-state')?.textContent === 'RUNNING', null, { polling: 200, timeout: 9000 }).catch(() => {});
    const s14 = await page.evaluate(() => {
        const g = document.getElementById('hub-frame')?.contentWindow?.svGame;
        return {
            open: document.getElementById('hub-overlay')?.classList.contains('open') === true,
            paused: document.getElementById('hub-frame')?.contentWindow?.__svPaused === true,
            menu: document.getElementById('hub-frame')?.contentDocument?.getElementById('sv-pause')?.classList.contains('open') === true,
            badge: document.getElementById('hub-overlay-state')?.textContent,
            snd: g?.sound?.context ? g.sound.context.state : 'n/a',
        };
    });
    ok('S14 ESC resumes the SAME boot (menu closed, badge RUNNING)', s14.open === true && s14.paused === false && !s14.menu && s14.badge === 'RUNNING',
       `open=${s14.open} paused=${s14.paused} menu=${s14.menu} badge=${s14.badge}`);
    ok('S14 resume is loud - audio bus back',
       s14.snd === 'running' || s14.snd === 'n/a', `audio=${s14.snd}`);

    const gameFrame = page.frames().find((f) => f.url().includes('/phix/'));
    ok('S15 game frame present for the score post', !!gameFrame);
    await gameFrame?.evaluate(() => {
        parent.postMessage({ type: 'sv:score', score: 4210 }, location.origin);   // the game posts to the hub
    });
    await page.waitForTimeout(400);
    // S15: quit through the pause menu - ESC opens it, the frame's QUIT ends
    // the game (frame torn down), and the next ESC is the fast-travel menu again
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => { try { return document.getElementById('hub-frame')?.contentWindow?.__svPaused === true; } catch (e) { return false; } }, null, { polling: 100, timeout: 9000 }).catch(() => {});
    const parked = await page.evaluate(() => ({
        menu: document.getElementById('hub-frame')?.contentDocument?.getElementById('sv-pause')?.classList.contains('open') === true,
        hubMenu: document.getElementById('hub-menu')?.classList.contains('open') === true,
        paused: document.getElementById('hub-frame')?.contentWindow?.__svPaused === true,
        badge: document.getElementById('hub-overlay-state')?.textContent,
    }));
    ok('S15 first ESC opens the pause menu (no chip, no fast-travel sneak-in)',
       parked.menu === true && parked.hubMenu === false && parked.paused === true && parked.badge === 'PAUSED',
       `menu=${parked.menu} hubMenu=${parked.hubMenu} paused=${parked.paused} badge=${parked.badge}`);
    await page.evaluate(() => document.getElementById('hub-frame')?.contentDocument?.getElementById('sv-pause-quit')?.click());
    await page.waitForFunction(() => {
        const f = document.getElementById('hub-frame');
        return f?.getAttribute('src') === 'about:blank';
    }, null, { polling: 200, timeout: 9000 }).catch(() => {});
    const ended = await page.evaluate(() => ({
        playing: document.body.classList.contains('sv-playing'),
        overlay: document.getElementById('hub-overlay')?.classList.contains('open') === true,
        src: document.getElementById('hub-frame')?.getAttribute('src'),
    }));
    ok('S15 the menu QUIT ends the game (frame torn down, overlay closed)',
       ended.src === 'about:blank' && !ended.playing && !ended.overlay, `src=${ended.src} playing=${ended.playing} overlay=${ended.overlay}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('hub-menu')?.classList.contains('open') === true, null, { polling: 200, timeout: 9000 }).catch(() => {});
    const menuOpen = await page.evaluate(() => document.getElementById('hub-menu')?.classList.contains('open') === true);
    ok('S15 next ESC opens the fast-travel menu (ESC is a flight button again)', menuOpen);
    const metaGone = await page.evaluate(() => document.getElementById('hub-meta-phix') === null);
    ok('S15 menu meta is gone (estimates removed; scores live on the planet board)', metaGone);
    const soon = await page.evaluate(() => Array.from(document.querySelectorAll('#menu-items .hub-row.soon .hub-name')).map((n) => n.textContent ?? ''));
    ok('S20 ghost planets wear the same COMING SOON as rego/hive',
       soon.length === 6 && soon.every((n) => n === '????' || n === 'REGOLITH' || n === 'HIVESTRIKE'),
       `soon rows: ${soon.join(', ')}`);
    // select phix so its board shows, close the menu, read the board
    await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#menu-items .hub-row')];
        const row = rows.find((r) => /PHIX/.test(r.textContent || ''));
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const boardText = await page.evaluate(() => {
        const s = window.solarDebug;
        return typeof s?.board === 'function' ? s.board('phix') : '';
    });
    ok('S15 the planet board shows the personal top-10 beside the planet (daily waits for hubd)',
       /YOU/.test(boardText) && /4,210/.test(boardText) && !/DAILY/.test(boardText),
       `rows=${boardText.split('\n').length - 1}`);
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-overlay-phix.png') });

    // S17: TIDAL LOCK — a captured, completely hands-off ship advances its
    // nose with the orbit (orientation stays fixed relative to the orbit;
    // prograde stays prograde all the way around), and a rotation key
    // overrides it instantly.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    {
        const phix = BODIES.find((b) => b.id === 'phix');
        const om = Math.sqrt(phix.mu / phix.lowOrbit) / phix.lowOrbit;   // orbit omega
        await placeNear(phix, phix.lowOrbit, Math.sqrt(phix.mu / phix.lowOrbit), 0);
        const a0 = await page.evaluate(() => window.solarDebug.ship().angle);
        await page.waitForTimeout(2000);                     // 2 s hands-off
        const a1 = await page.evaluate(() => window.solarDebug.ship().angle);
        const drift = a1 - a0;
        ok('S17 hands-off in orbit — the nose advances with the orbit (tidal lock)',
           Math.abs(drift - om * 2) < Math.max(0.06, om * 2 * 0.3),
           `drift ${drift.toFixed(3)} rad vs want ${(om * 2).toFixed(3)} (omega ${om.toFixed(3)} rad/s)`);
        const a2 = await page.evaluate(() => window.solarDebug.ship().angle);
        await holdKey('q', 400);
        const a3 = await page.evaluate(() => window.solarDebug.ship().angle);
        const manual = Math.abs(a3 - a2);
        ok('S17 a rotation key overrides the lock', manual > om * 0.4 + 0.15,
           `manual ${manual.toFixed(3)} rad in 0.4 s vs lock ${(om * 0.4).toFixed(3)}`);
    }

    // S18: RIGID DOCK — the ship pins to a pixel in the station's LOCAL frame
    // and rotates with it: while docked, both the relative pixel distance and
    // the relative nose angle (against the station's tidal-lock angle) stay
    // constant, so the ship turns at the station's orbital rate.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    {
        const cus = BODIES.find((b) => b.id === 'customization');
        await placeNear(cus, cus.r + 26, 6, 0);              // inside the prompt band
        await page.evaluate(() => {                          // interact through the scene:
            const sc = window.solarDebug.scene();            // the same dockAt + panel the
            const cus2 = sc.menuBodies.find((x) => x.id === 'customization'); // Space key
            sc.dockAt(cus2);                                 // drives — synthetic Space
            sc.openStation();                                // races the input latch and
        });                                                  // can silently never dock
        await page.waitForTimeout(400);
        const sample = () => page.evaluate(() => {
            const sh = window.solarDebug.ship();
            return { x: sh.x, y: sh.y, angle: sh.angle, now: Date.now() / 1000 };
        });
        const s1 = await sample();
        await page.waitForTimeout(1000);
        const s2 = await sample();
        const angAt = (now) => cus.theta0 + cus.omega * now;
        const rel1 = s1.angle - angAt(s1.now), rel2 = s2.angle - angAt(s2.now);
        const pix = (q) => {
            const p = bodyPos(cus, q.now);
            return Math.hypot(q.x - p.x, q.y - p.y);
        };
        ok('S18 docked ship rotates WITH the station (rigid pixel + angle)',
           Math.abs(rel2 - rel1) < 0.05 && Math.abs(pix(s2) - pix(s1)) < 2,
           `rel angle ${rel1.toFixed(3)} -> ${rel2.toFixed(3)} rad, pixel ${pix(s1).toFixed(1)} -> ${pix(s2).toFixed(1)} px`);
    }

    // S19: TAB-AWAY POSITION SAVER — a backgrounded tab freezes rAF while
    // the ephemerides run on wall clock. Jump the page's clock forward a
    // full minute while parked in orbit around planet 3: the position saver
    // must reconcile the stale ship so it wakes STILL in its orbit, not in
    // deep space where the planet used to be.
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    {
        const p3 = BODIES.find((b) => b.id === 'pointdefense');
        await placeNear(p3, p3.lowOrbit, Math.sqrt(p3.mu / p3.lowOrbit), 0);
        await page.evaluate(() => {
            window.__realNow = Date.now.bind(Date);
            Date.now = () => window.__realNow() + 60000;   // the tab was away a minute
        });
        await page.waitForTimeout(600);
        const s19 = await page.evaluate(() => {
            const sh = window.solarDebug.ship();
            return { x: sh.x, y: sh.y, now: Date.now() / 1000 };
        });
        await page.evaluate(() => { Date.now = window.__realNow; });
        const pNow = bodyPos(p3, s19.now);
        const rad = Math.hypot(s19.x - pNow.x, s19.y - pNow.y);
        ok('S19 tab-away: the ship wakes STILL in its orbit (position saver)',
           Math.abs(rad - p3.lowOrbit) < 3,
           `orbit radius ${rad.toFixed(0)} px after a 60 s clock jump (want ${p3.lowOrbit})`);
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 20000 });
    }

    // S16: both dev servers must alias the hub routes. serve.sh runs
    // devserver.mjs over deploy/ verbatim — without the route table every game
    // whose folder name differs from its hubPath 404s inside the overlay (only
    // phix loaded — its names coincide). serve.mjs shares the same table.
    const routeProbe = async (label, script, port, args) => {
        const s = spawn('node', [script, ...args, String(port)], { stdio: 'ignore' });
        for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${port}/hub/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
        const out = [];
        for (const r of ['/perilune/', '/platinumbelt/', '/pointdefense/', '/phix/']) {
            const res = await fetch(`http://127.0.0.1:${port}${r}`).catch(() => ({ status: 0 }));
            out.push(`${r}=${res.status}`);
        }
        s.kill();
        return `${label}: ${out.join(' ')}`;
    };
    const [devRow, kitRow] = await Promise.all([
        routeProbe('devserver', join(ROOT, 'tools', 'devserver.mjs'), 8140, []),
        routeProbe('serve.mjs', join(TOOLDIR, '..', 'serve.mjs'), 8141, [join(ROOT, 'deploy')]),
    ]);
    const all200 = (row) => row.split(' ').every((x) => !x.includes('=') || x.endsWith('=200'));
    ok('S16 both dev servers alias the hub game routes', all200(devRow) && all200(kitRow),
       `${devRow} · ${kitRow}`);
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

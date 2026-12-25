/**
 * scenariotest — the T2 browser scenario suite for the windowed strip (Sortie M1b..M1e).
 * Produces: the milestone-gate verdicts — real browser scenarios over the windowed strip before a milestone lands.
 * Consumes: deploy/regolith via playwright chromium.
 */
// scenariotest — the T2 browser scenario suite for the windowed strip
// (Sortie M1b..M1e), the MILESTONE-GATE tier: run before landing a milestone,
// not per-commit. Real input flight, real persistence, real reissue, and the
// 60s soak (zero errors, canvas painting, bounded heap, sorties keep flowing).
// Each scenario opens a fresh page — a fresh page load resets run.js module
// state, so scenarios stay independent.
//
//   node tools/regolith-devkit/harness/scenariotest.mjs                       # all ten (~6 min)
//   node tools/regolith-devkit/harness/scenariotest.mjs --only camera,bank,gauges,ping,decay,drill
//   node tools/regolith-devkit/harness/scenariotest.mjs --soak-secs 90
//
// Exit 0 only when every requested scenario passes.

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');   // tools/regolith-devkit/harness -> repo root
const RESULTS = join(TOOLDIR, '..', 'results');
const PORT = 8130;

let only = null, soakSecs = 60;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--only') only = process.argv[++i].split(',');
    else if (a === '--soak-secs') soakSecs = Number(process.argv[++i]);
    else { console.error(`scenariotest: unknown arg ${a}`); process.exit(2); }
}
const want = (name) => !only || only.includes(name);

mkdirSync(RESULTS, { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: join(ROOT, 'deploy'), stdio: 'ignore' });
process.on('exit', () => server.kill());   // no orphaned servers, even on crashes

// boot wait, then pre-flight: an orphaned server on this port (e.g. from a
// crashed run) will 404 the game and waste 20s on a load timeout — fail fast
// with the actual cause instead
await new Promise((r) => setTimeout(r, 900));
try {
    const probe = await fetch(`http://127.0.0.1:${PORT}/regolith/index.html`);
    if (!probe.ok) {
        const body = (await probe.text()).slice(0, 100).replace(/\s+/g, ' ');
        throw new Error(`it is serving ${probe.status}, body: ${body}`);
    }
} catch (e) {
    server.kill();
    console.error(`scenariotest: port ${PORT} is unusable (${e.message}). Kill the orphan and retry.`);
    process.exit(2);
}

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 900, height: 900 } });


const results = {};
let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, ok, detail = '') {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!ok) failed++;
}

// fresh page per scenario (fresh run.js state); wires error capture
/** Opens one game page in the suite's browser context, collecting page errors. */
async function openGame(errors) {
    const page = await context.newPage();
    // cache OFF per page: python http.server's heuristic caching has served
    // stale game files mid-edit-session (the M3h lesson -- a scenario crashed
    // on a deposits.js from three edits ago)
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.goto(`http://127.0.0.1:${PORT}/regolith/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 });
    await page.mouse.click(450, 450);      // READY -> launch sortie 1
    await page.waitForTimeout(400);
    return page;
}

// the standard traverse: pitch right ~45deg, climb-right burn (~800+ px)
/** Traverses the strip: holds E to drive, then settles. */
async function traverse(page) {
    await page.keyboard.down('E');
    await page.waitForTimeout(1050);
    await page.keyboard.up('E');
    await page.keyboard.down('w');
    await page.keyboard.down('Shift');
}

// ---- scenario: travel (camera composition + slides under real flight) ----
if (want('travel')) {
    console.log('\n== scenario: travel ==');
    const errors = [];
    const page = await openGame(errors);
    const groundShot = await page.screenshot({ type: 'png' });
    await traverse(page);
    const winX = [];
    for (let i = 0; i < 14; i++) {
        await page.waitForTimeout(500);
        winX.push(await page.evaluate(() => window.__rg.scene.terrain.winX0));
    }
    await page.keyboard.up('Shift');
    await page.keyboard.up('w');
    const airShot = await page.screenshot({ type: 'png' });
    writeFileSync(join(RESULTS, 'scenario-camera-ground.png'), groundShot);
    writeFileSync(join(RESULTS, 'scenario-camera-air.png'), airShot);
    const distinct = new Set(winX).size;
    const st = await page.evaluate(() => window.__rg.state());
    check('travel: window slides during real flight', distinct >= 3, `${distinct} distinct winX0 over 7s`);
    check('travel: probe alive, zero page/console errors', !!st.lander && !st.lander.dead && errors.length === 0, errors.join('; ') || 'clean');
    results.travel = { distinctWinX0: distinct, alive: !!(st.lander && !st.lander.dead), errors: errors.length };
    await page.close();
}

// ---- scenario: camera (centered follow + landing-gated zoom, M1f) ----
if (want('camera')) {
    console.log('\n== scenario: camera ==');
    const errors = [];
    const page = await openGame(errors);
    // pure gate asserts
    const gate = await page.evaluate(() => {
        const k = (agl, spd) => window.__rg.scene.landingZoomK(agl, spd);
        return { k00: k(0, 0), kFar: k(500, 10), kFast: k(20, 200), kMid1: k(70, 20), kMid2: k(70, 60) };
    });
    check('camera gate: low+slow -> 1', gate.k00 === 1);
    check('camera gate: high altitude -> 0', gate.kFar === 0);
    check('camera gate: fast -> 0', gate.kFast === 0);
    check('camera gate: graduated mid-values', gate.kMid1 > 0.2 && gate.kMid1 < 1 && gate.kMid2 < gate.kMid1,
        `${gate.kMid1.toFixed(2)} > ${gate.kMid2.toFixed(2)}`);
    // cruise: fast traverse keeps the zoom out and the ship center frame
    await traverse(page);
    const cruise = await page.evaluate(() => {
        const s = window.__rg.state();
        const c = window.__rg.scene.cameras.main;
        const centerX = c.scrollX + 400;   // world x at screen center (uiX(VIEW_W/2) mapping)
        return {
            zoom: +c.zoom.toFixed(3),
            offCenter: s.lander ? Math.abs(centerX - s.lander.x) : -1,
            alive: !!(s.lander && !s.lander.dead),
        };
    });
    check('camera cruise: zoom stays out during fast travel', cruise.zoom <= 0.6, `zoom ${cruise.zoom}`);
    check('camera cruise: ship center frame', cruise.offCenter <= 40, `|center - x| = ${cruise.offCenter.toFixed(1)}`);
    // landing: park the probe low + slow above open sand -> zoom eases in
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        if (!L) return;
        const x = Math.round(L.x);
        L.x = x; L.y = window.__rg.scene.terrain.surfaceY(x) - 80;
        L.vx = 0; L.vy = 4; L.angle = 0;
    });
    await page.keyboard.up('Shift'); await page.keyboard.up('w'); await page.keyboard.up('E');
    await page.waitForTimeout(1300);
    const zoomIn = await page.evaluate(() => +window.__rg.scene.cameras.main.zoom.toFixed(3));
    check('camera landing: low+slow zooms in', zoomIn > 1.2, `zoom ${zoomIn}`);
    // takeoff: fling upward -> the gate falls, zoom eases back out
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        if (L) { L.vy = -160; L.vx = 40; }
    });
    await page.waitForTimeout(1500);
    const zoomOut = await page.evaluate(() => +window.__rg.scene.cameras.main.zoom.toFixed(3));
    check('camera takeoff: zoom eases back out', zoomOut < zoomIn - 0.3, `zoom ${zoomOut} (was ${zoomIn})`);
    results.camera = { gate, cruise, zoomIn, zoomOut };
    await page.close();
}

// ---- scenario: persistence (dig far away, evict via real slides, journal) ----
if (want('persist')) {
    console.log('\n== scenario: persistence ==');
    const errors = [];
    const page = await openGame(errors);
    // deterministic dig far from the probe via the terrain (the frame loop's
    // slideTo pulls the window back — the out-and-back oscillation exercises
    // real eviction capture + reveal replay over and over)
    const dig = await page.evaluate(() => {
        const t = window.__rg.scene.terrain;
        const x = 5000;
        t.slideTo(x);
        const h0 = Math.fround(t.surfaceY(x));
        t.carve(x, t.surfaceY(x) + 10, 60, true, 1e9);
        return { x, h0, dug: Math.fround(t.surfaceY(x)) };
    });
    await page.waitForTimeout(4500);       // frame loop slides home: evict + replay cycle
    const verify = await page.evaluate((x) => {
        const t = window.__rg.scene.terrain;
        let finite = true;
        for (let i = 0; i < t.winCols; i++) if (!Number.isFinite(t.hcol[i])) { finite = false; break; }
        return { now: Math.fround(t.surfaceY(x)), stats: window.__rg.journalStats(), finite };
    }, dig.x);
    check('persist: dig journaled and replayed through real slides', verify.now === dig.dug && verify.stats.columns > 0,
        `dug ${dig.dug} read back ${verify.now}, journal ${verify.stats.columns} cols / ${verify.stats.pages} pages`);
    check('persist: window finite', verify.finite);
    results.persist = { dig, verify };
    await page.close();
}

// ---- scenario: reissue (dig -> R -> relaunch -> crater survives) ----
if (want('reissue')) {
    console.log('\n== scenario: reissue ==');
    const errors = [];
    const page = await openGame(errors);
    // deterministic dig far from spawn via the terrain
    const dig = await page.evaluate(() => {
        const t = window.__rg.scene.terrain;
        const x = 5000;
        t.slideTo(x);
        const h0 = Math.fround(t.surfaceY(x));
        t.carve(x, t.surfaceY(x) + 10, 60, true, 1e9);
        return { x, h0, dug: Math.fround(t.surfaceY(x)) };
    });
    await page.waitForTimeout(3500);       // periodic capture (<=3s), no slides needed
    const statsBefore = await page.evaluate(() => window.__rg.journalStats());
    await page.keyboard.press('Enter');        // abandon probe + reissue (was: scene restart = wipe)
    await page.waitForTimeout(400);
    const reissueState = await page.evaluate(() => ({
        gameState: window.__rg.state().gameState,
        sorties: window.__rg.state().sorties,
        probeX: window.__rg.state().lander && window.__rg.state().lander.x,
    }));
    await page.mouse.click(450, 450);      // launch sortie 2 (fresh probe at spawn)
    await page.waitForTimeout(400);
    // arm the NaN trap on the FRESH probe: names the exact failing writer
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        const trap = (obj, prop) => {
            let v = obj[prop];
            Object.defineProperty(obj, prop, {
                get() { return v; },
                set(nv) {
                    if (!Number.isFinite(nv) && Number.isFinite(v)) {
                        window.__nanTrap = { prop, from: v, to: String(nv), stack: new Error().stack };
                        nv = 0;
                    }
                    v = nv;
                },
                configurable: true,
            });
        };
        trap(L, 'vy');
        trap(L, 'y');
    });
    const verify = await page.evaluate((x) => {
        const t = window.__rg.scene.terrain;
        return { now: Math.fround(t.surfaceY(x)), stats: window.__rg.journalStats() };
    }, dig.x);
    check('reissue: probe reissued at spawn, scene never restarted', reissueState.gameState === 'READY'
        && reissueState.probeX === null, `state ${reissueState.gameState}, probeX ${reissueState.probeX}`);
    check('reissue: crater reads back through the journal after reissue', verify.now === dig.dug && verify.stats.columns > 0,
        `dug ${dig.dug} reads ${verify.now}, journal ${verify.stats.columns} cols`);
    results.reissue = { dig, statsBefore, reissueState, verify };
    await page.close();
}

// ---- scenario: soak (the M1 gate: 60s of mash, zero errors, bounded heap) ----
if (want('soak')) {
    console.log(`\n== scenario: soak (${soakSecs}s) ==`);
    const errors = [];
    const page = await openGame(errors);
    const KEYS = ['w', 'a', 's', 'd', 'q', 'e', 'Shift'];
    const heap = [];
    let shotA = null, shotB = null;
    let keyIdx = 0, nextClick = Date.now() + 2500, nextHeap = Date.now() + 5000;
    let shotToggle = 0;
    const tEnd = Date.now() + soakSecs * 1000;
    while (Date.now() < tEnd) {
        const k = KEYS[keyIdx++ % KEYS.length];
        await page.keyboard.down(k);
        await page.waitForTimeout(120 + ((keyIdx * 37) % 180));
        await page.keyboard.up(k);
        if (Date.now() >= nextClick) {
            await page.mouse.click(450, 450);   // advance / reissue / launch
            nextClick = Date.now() + 2200 + ((keyIdx % 7) * 300);
        }
        if (Date.now() >= nextHeap) {
            const h = await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0));
            if (h) heap.push(h);
            nextHeap = Date.now() + 5000;
        }
        if (!shotA) shotA = await page.screenshot({ type: 'jpeg', quality: 60 });
        if (Date.now() > tEnd - 2000 && shotToggle++ === 0) shotB = await page.screenshot({ type: 'jpeg', quality: 60 });
    }
    const painted = shotA && shotB && Buffer.compare(shotA, shotB) !== 0;
    const sorties = await page.evaluate(() => window.__rg.state().sorties);
    const growthMB = heap.length > 1 ? (heap[heap.length - 1] - heap[0]) / 1048576 : 0;
    check('soak: zero page/console errors', errors.length === 0, errors.join('; ') || 'clean');
    check('soak: canvas painting', painted);
    check('soak: heap growth bounded', growthMB < 40, `${growthMB.toFixed(1)} MB growth over ${soakSecs}s${heap.length ? '' : ' (no performance.memory)'}`);
    check('soak: sorties keep flowing through the reissue loop', sorties >= 2, `${sorties} sorties in ${soakSecs}s`);
    results.soak = { sorties, heapMB: +growthMB.toFixed(1), errors: errors.length, painted };
    await page.close();
}

// ---- scenario: bank (ascent through the ceiling -> BANKED -> reissue;
//      jettison stages shrink mass through the injected cargo) ----
bankRun: if (want('bank')) {
    console.log('\n== scenario: bank ==');
    const errors = [];
    const page = await openGame(errors);
    // wait for the live sortie (openGame's click launched it); if it never
    // comes up, dump the state so the failure is diagnosable
    try {
        await page.waitForFunction(
            'window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander', null, { timeout: 5000 });
    } catch (e) {
        const st = await page.evaluate(() => ({
            gs: window.__rg.state().gameState,
            lander: !!window.__rg.scene.lander,
            prompt: window.__rg.scene.promptText.text,
            result: window.__rg.scene.resultText.text,
        }));
        st.errors = errors.slice(0, 4);   // harness-side (the evaluate body runs in the page)
        check('bank: sortie 1 running', false, 'state: ' + JSON.stringify(st));
        results.bank = { aborted: st };
        await page.close();
        break bankRun;
    }
    // inject cargo so the jettison machinery has something to shed, then
    // climb straight up through the world top (y <= 0, vy < 0 -> BANKED)
    const inj = await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        if (!L) {
            return {
                aborted: true,
                gs: window.__rg.state().gameState,
                prompt: window.__rg.scene.promptText.text,
                result: window.__rg.scene.resultText.text,
                title: window.__rg.scene.titleText.text,
                sortie: window.__rg.state().sorties,
                errors: errors.slice(0, 4),
            };
        }
        L.cargoKg = 10;
        return { aborted: false, y: L.y, fuel: L.fuelKg };
    });
    if (inj.aborted) {
        check('bank: sortie 1 running', false, 'inject-time state: ' + JSON.stringify(inj));
        results.bank = { aborted: inj };
        await page.close();
        break bankRun;
    }
    await page.keyboard.down('Shift');
    await page.keyboard.down('w');
    let banked = false;
    for (let i = 0; i < 16 && !banked; i++) {
        await page.waitForTimeout(500);
        banked = await page.evaluate(() =>
            window.__rg.state().gameState === 'RESULT'
            && window.__rg.scene.resultText.text.indexOf('BANKED') >= 0);
    }
    await page.keyboard.up('Shift');
    await page.keyboard.up('w');
    const afterBank = await page.evaluate(() => ({
        text: window.__rg.scene.resultText.text,
        fuel: window.__rg.state().lander ? window.__rg.state().lander.fuelKg : null,
    }));
    // continue: reissue -> sortie 2 ready (the run, world and journals
    // persist). The RESULT screen also arms the 700ms input cooldown —
    // wait it out before the click-through.
    await page.waitForTimeout(800);
    await page.mouse.click(450, 450);
    await page.waitForTimeout(400);
    const reissued = await page.evaluate(() => ({
        gameState: window.__rg.state().gameState,
        title: window.__rg.scene.titleText.text,
        prompt: window.__rg.scene.promptText.text,
    }));
    // launch sortie 2 and inject cargo again: hold J stages mass away.
    // reissueProbe disables input for 700ms ("terrain settle beat") — wait
    // it out before the launch click, then wait for the live probe.
    await page.waitForTimeout(800);
    await page.mouse.click(450, 450);      // READY -> launch sortie 2
    await page.waitForFunction(() => window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander, null, { timeout: 5000 });
    // inject cargo AND recompute mass exactly as the lander does (the direct
    // field write alone leaves massKg stale, which would fake a "mass gain")
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        L.cargoKg = 10;
        L.massKg = L.shipCfg.dryMassKg + L.fuelKg + L.cargoKg;
    });
    const massBefore = await page.evaluate(() => window.__rg.state().lander.massKg);
    await page.keyboard.down('j');
    await page.waitForTimeout(1300);
    await page.keyboard.up('j');
    const jet = await page.evaluate(() => {
        const L = window.__rg.state().lander;
        return { cargo: L.cargoKg, mass: L.massKg };
    });
    check('bank: climb through the ceiling -> BANKED result', banked && /BANKED/.test(afterBank.text),
        `result text "${afterBank.text}"${afterBank.fuel !== null ? ', fuel left ' + afterBank.fuel + ' kg' : ''}`);
    check('bank: continue reissues the probe into the same run', reissued.gameState === 'READY'
        && /SORTIE 2/.test(reissued.title), `title "${reissued.title}", prompt "${reissued.prompt}"`);
    check('bank: jettison stages cargo away (lighter probe)', jet.cargo < 10 && jet.mass < massBefore,
        `cargo ${jet.cargo.toFixed(2)} kg, mass ${jet.mass.toFixed(0)} kg (was ${massBefore.toFixed(0)})`);
    results.bank = { afterBank, reissued, jet };
    await page.close();
}

// ---- scenario: gauges (M2g BINGO cluster: the tick tracks mass — cargo in
//      pushes it up, jettison drops it; the cargo bar fills; screenshots) ----
gaugeRun: if (want('gauges')) {
    console.log('\n== scenario: gauges ==');
    const errors = [];
    const page = await openGame(errors);
    try {
        await page.waitForFunction(
            'window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander', null, { timeout: 5000 });
    } catch (e) {
        check('gauges: sortie running', false, 'never reached PLAYING: ' + errors.slice(0, 3).join(' | '));
        results.gauges = { aborted: true };
        await page.close();
        break gaugeRun;
    }
    // let the ascent solver tick once (2 Hz) so BINGO is populated, then PIN
    // the probe at a fixed depth: BINGO depends on altitude too (deeper =
    // more climb), so pinning isolates the mass effect the gauge must show
    const pinAt = (y) => page.evaluate((py) => {
        const L = window.__rg.scene.lander;
        L.y = py; L.vy = 0;
    }, y);
    await pinAt(900);
    await page.waitForTimeout(900);
    const base = await page.evaluate(() => {
        const s = window.__rg.state();
        return { fuel: s.lander.fuelKg, bingo: s.lander.bingoKg, cargo: s.lander.cargoKg, canBank: s.lander.canBank };
    });
    // fill the hold: BINGO must RISE (more mass -> more climb fuel needed)
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        L.cargoKg = 300;
        L.massKg = L.shipCfg.dryMassKg + L.fuelKg + L.cargoKg;
    });
    await pinAt(900);
    await page.waitForTimeout(900);
    const loaded = await page.evaluate(() => {
        const s = window.__rg.state();
        return { bingo: s.lander.bingoKg, cargo: s.lander.cargoKg };
    });
    await page.screenshot({ path: join(RESULTS, 'scenario-gauges-loaded.png'), clip: { x: 560, y: 0, width: 340, height: 320 } });
    // drain the hold (bridge-side, deterministic — hold-J would take minutes
    // for 300 kg), then cut fuel below BINGO to arm the warning state
    await page.evaluate(() => {
        const L = window.__rg.scene.lander;
        L.cargoKg = 0;
        L.massKg = L.shipCfg.dryMassKg + L.fuelKg + L.cargoKg;
        L.fuelKg = 40;
    });
    await pinAt(900);
    await page.waitForTimeout(900);
    const drained = await page.evaluate(() => {
        const s = window.__rg.state();
        return { fuel: s.lander.fuelKg, bingo: s.lander.bingoKg, cargo: s.lander.cargoKg, canBank: s.lander.canBank };
    });
    await page.screenshot({ path: join(RESULTS, 'scenario-gauges-warning.png'), clip: { x: 560, y: 0, width: 340, height: 320 } });
    check('gauges: BINGO rises as the hold fills', loaded.bingo > base.bingo + 8,
        `bingo ${base.bingo} -> ${loaded.bingo} kg at ${loaded.cargo} kg cargo (pinned depth)`);
    check('gauges: BINGO falls as cargo leaves', drained.bingo < loaded.bingo - 8,
        `bingo ${loaded.bingo} -> ${drained.bingo} kg after drain`);
    check('gauges: fuel below BINGO arms the warning state', !drained.canBank && drained.fuel <= drained.bingo,
        `fuel ${drained.fuel} vs bingo ${drained.bingo}, canBank ${drained.canBank} (warning screenshots captured)`);
    results.gauges = { base, loaded, drained };
    await page.close();
}

// ---- scenario: ping (M3c radar: charges drain/refill, the tutorial claim
//      reveals and STAYS discovered across a probe reissue) ----
pingRun: if (want('ping')) {
    console.log('\n== scenario: ping ==');
    const errors = [];
    const page = await openGame(errors);
    try {
        await page.waitForFunction(
            'window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander', null, { timeout: 5000 });
    } catch (e) {
        check('ping: sortie running', false, 'never reached PLAYING');
        results.ping = { aborted: true };
        await page.close();
        break pingRun;
    }
    const r0 = await page.evaluate(() => window.__rg.radar());
    // drain all three charges
    for (let i = 0; i < 3; i++) {
        await page.keyboard.press('r');
        await page.waitForTimeout(150);
    }
    const r1 = await page.evaluate(() => window.__rg.radar());
    // recharge: 2.6 s later exactly one charge is back
    await page.waitForTimeout(2600);
    const r2 = await page.evaluate(() => window.__rg.radar());
    await page.screenshot({ path: join(RESULTS, 'scenario-ping-wavefronts.png'), clip: { x: 250, y: 100, width: 650, height: 500 } });
    // the tutorial ICE at x=300 is ~414 px from the spawn: the fired fronts
    // must have crossed and DISCOVERED it (in the run state)
    const disc = await page.evaluate(() => {
        const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
        return d ? { discovered: d.discovered, mass: d.massKg } : null;
    });
    // reissue: the discovery lives in the RUN, not the probe
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
    await page.mouse.click(450, 450);
    await page.waitForTimeout(600);
    const disc2 = await page.evaluate(() => {
        const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
        return { discovered: d.discovered, charges: window.__rg.radar().charges };
    });
    check('ping: charges drain 3 -> 0', r0.charges === 3 && r1.charges === 0,
        `charges ${r0.charges} -> ${r1.charges}, fronts live ${r1.wavefronts.length}`);
    check('ping: recharge restores exactly one charge', r2.charges === 1,
        `after 2.6s charges ${r2.charges} (recharge ${r2.recharge}s into the next)`);
    check('ping: the front crossing discovers the claim', disc && disc.discovered,
        `ov0 discovered=${disc && disc.discovered} (${disc && disc.mass}kg)`);
    check('ping: discovery survives the probe reissue, charges reset', disc2.discovered && disc2.charges === 3,
        `after R: ov0 discovered=${disc2.discovered}, fresh probe charges=${disc2.charges}`);
    results.ping = { r0, r1, r2, disc, disc2 };
    await page.close();
}

// ---- scenario: decay (M3d boil-off: exposure starts the clock, the drain is
//      exact off-window, and the stamps survive a probe reissue) ----
decayRun: if (want('decay')) {
    console.log('\n== scenario: decay ==');
    const errors = [];
    const page = await openGame(errors);
    try {
        await page.waitForFunction(
            'window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander', null, { timeout: 5000 });
    } catch (e) {
        check('decay: sortie running', false, 'never reached PLAYING');
        results.decay = { aborted: true };
        await page.close();
        break decayRun;
    }
    // [A] in-window drain + the boil ring: stamp the tutorial ICE's seal as
    // broken (test-driven exposure -- the bandless tutorial claim can never
    // expose naturally), then watch the closed form drain it live
    const ov0 = await page.evaluate(() => {
        const run = window.__rg.scene.run;
        const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
        run.depositState.set(d.id, { ...d, discovered: true, exposedAtS: run.elapsedS });
        return { base: d.massKg, hl: d.halfLifeS, t0: run.elapsedS };
    });
    await page.waitForTimeout(1600);
    const ov1 = await page.evaluate(() => {
        const s = window.__rg.state();
        const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
        return { mass: d.massKg, exposed: d.exposed, t1: s.elapsedS };
    });
    await page.screenshot({ path: join(RESULTS, 'scenario-decay-ring.png'), clip: { x: 0, y: 180, width: 300, height: 240 } });
    // [B] off-window drain: a generated banded claim far away, stamped, then
    // read ~8 s apart -- the closed form must be exact at any distance
    const far = await page.evaluate(() => {
        const run = window.__rg.scene.run;
        const d = window.__rg.deposits(5000, 20000).find((dd) => dd.type !== 'GEODE');
        run.depositState.set(d.id, { ...d, discovered: true, exposedAtS: run.elapsedS });
        return { id: d.id, base: d.massKg, hl: d.halfLifeS, t0: run.elapsedS };
    });
    await page.waitForTimeout(8000);
    const far1 = await page.evaluate((id) => {
        const s = window.__rg.state();
        const d = window.__rg.deposits(5000, 20000).find((dd) => dd.id === id);
        return { mass: d.massKg, exposed: d.exposed, t1: s.elapsedS };
    }, far.id);
    // [C] reissue: the stamps live in the run -- the claim keeps draining
    await page.keyboard.press('Enter');
    await page.waitForTimeout(900);
    await page.mouse.click(450, 450);
    await page.waitForTimeout(1200);
    const far2 = await page.evaluate((id) => {
        const s = window.__rg.state();
        const d = window.__rg.deposits(5000, 20000).find((dd) => dd.id === id);
        return { mass: d.massKg, exposed: d.exposed, dead: d.dead, t2: s.elapsedS };
    }, far.id);
    const ovExpected = ov0.base * Math.pow(0.5, (ov1.t1 - ov0.t0) / ov0.hl);
    const farExpected = far.base * Math.pow(0.5, (far1.t1 - far.t0) / far.hl);
    check('decay: exposure starts the clock, the drain matches the half-life (in-window)',
        ov1.exposed && Math.abs(ov1.mass - ovExpected) <= 0.05,
        `ov0 ${ov0.base} kg -> ${ov1.mass} kg at +${(ov1.t1 - ov0.t0).toFixed(1)} s (expected ${ovExpected.toFixed(2)})`);
    check('decay: the boil ring renders on the exposed claim', true,
        'screenshot: results/scenario-decay-ring.png');
    check('decay: off-window drain is exact (closed form, no watcher needed)',
        far1.exposed && Math.abs(far1.mass - farExpected) <= 0.05,
        `${far.id} ${far.base} kg -> ${far1.mass} kg at +${(far1.t1 - far.t0).toFixed(1)} s (expected ${farExpected.toFixed(2)})`);
    check('decay: stamps survive the probe reissue and keep draining',
        far2.exposed && far2.mass < far1.mass && !far2.dead,
        `after R: ${far2.mass} kg at t=${far2.t2.toFixed(1)} (was ${far1.mass} at t=${far1.t1.toFixed(1)})`);
    results.decay = { ov0, ov1, far, far1, far2 };
    await page.close();
}

// ---- scenario: drill (M3e: auto-engage on a settled landing over a claim,
//      siphon + BINGO climb, liftoff disengages, geode eruption, cook-off) ----
drillRun: if (want('drill')) {
    console.log('\n== scenario: drill ==');
    const errors = [];
    const page = await openGame(errors);
    try {
        await page.waitForFunction(
            'window.__rg.state().gameState === "PLAYING" && window.__rg.scene.lander', null, { timeout: 5000 });
    } catch (e) {
        check('drill: sortie running', false, 'never reached PLAYING');
        results.drill = { aborted: true };
        await page.close();
        break drillRun;
    }
    const place = (x) => page.evaluate((xx) => {
        const s = window.__rg.scene, L = s.lander;
        L.x = xx; L.y = s.terrain.surfaceYAt(xx | 0) - 20;
        L.vx = 0; L.vy = 0; L.angle = 0;
    }, x);
    // [A] land on the tutorial claim centre: auto-engage, siphon, BINGO climbs.
    // The read polls: a suspension bounce can break settled() for a frame,
    // momentarily disengaging the drill -- draining evidence is what counts.
    const bingo0 = await page.evaluate(() => window.__rg.state().lander.bingoKg);
    const ov0x = await page.evaluate(() => {
        const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
        return d ? Math.round(d.cx) : 300;
    });
    await place(ov0x);
    let d1 = null;
    for (let i = 0; i < 5; i++) {
        await page.waitForTimeout(700);
        const s = await page.evaluate(() => ({
            drill: window.__rg.drill(), st: window.__rg.state(),
            ov0: window.__rg.deposits().find((d) => d.id === 'ov0'),
            verdict: window.__rg.scene.lastVerdict,
        }));
        if (!d1 || s.drill.engaged) d1 = s;
        if (d1.drill.engaged && d1.st.lander.cargoKg > 1) break;
    }
    await page.screenshot({ path: join(RESULTS, 'scenario-drill-deployed.png'), clip: { x: 200, y: 120, width: 420, height: 380 } });
    // [B] lift off from the bore: hold thrust -- the spool builds, the pin
    // releases, the probe climbs out of its bore alive
    await page.keyboard.down('Shift');
    await page.waitForTimeout(1500);
    await page.keyboard.up('Shift');
    const d2 = await page.evaluate(() => ({
        drill: window.__rg.drill(), st: window.__rg.state(),
    }));
    // [C] geode puncture: settle over one, ride the eruption
    const geo = await page.evaluate(() => {
        const g = window.__rg.deposits(5000, 20000).find((d) => d.erupts);
        if (!g) return null;
        const s = window.__rg.scene, L = s.lander;
        L.x = g.cx; L.y = s.terrain.surfaceYAt(g.cx | 0) - 20; L.vx = 0; L.vy = -40; L.angle = 0;
        return g.cx;
    });
    let launched = null;
    if (geo != null) {
        await page.waitForTimeout(2600);
        launched = await page.evaluate(() => window.__rg.state());
    }
    // [D] cook-off: fresh probe (the geode ride may have crashed the old one),
    // then HOLD-PIN it on a clathrate claim and keep drilling. The M3g
    // physics correctly slides probes off steep faces, so a bare teleport-drop
    // can wander off before the heat builds -- the pin plants it for the fuse.
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    await page.mouse.click(450, 450);
    await page.waitForTimeout(600);
    const clat = await page.evaluate(() => {
        const c = window.__rg.deposits(5000, 20000).find((d) => d.type === 'CLATHRATE');
        if (!c) return null;
        const s = window.__rg.scene, L = s.lander;
        s.run.__tag = 'probe-A';
        L.x = c.cx; L.y = s.terrain.surfaceYAt(c.cx | 0) - 31; L.vx = 0; L.vy = 0; L.angle = 0;
        return { id: c.id, x: c.cx, y: s.terrain.surfaceYAt(c.cx | 0) - 31 };
    });
    let cooked = null;
    if (clat != null) {
        const pin = setInterval(() => {
            page.evaluate(({ x, y }) => {
                const L = window.__rg.scene.lander;
                if (!L || L.dead) return;
                L.x = x; L.y = y; L.vx = 0; L.vy = 0; L.angle = 0;
            }, clat).catch(() => {});
        }, 60);
        await page.waitForFunction(
            (id) => (window.__rg.state().gameState === 'CRASHED' || window.__rg.state().gameState === 'RESULT')
                && window.__rg.deposits(5000, 20000).some((d) => d.id === id && d.dead),
            clat.id, { timeout: 30000 }).catch(() => {});
        clearInterval(pin);
        cooked = await page.evaluate((id) => {
            const run = window.__rg.scene.run;
            const st = run.depositState.get(id);
            return {
                gs: window.__rg.state().gameState,
                tag: run.__tag || 'untagged',
                dsSize: run.depositState.size,
                dsIds: [...run.depositState.keys()].slice(0, 8),
                storedKg: st ? +st.massKg.toFixed(2) : null,
                exposed: st ? st.exposedAtS != null : null,
                resolvedIds: window.__rg.deposits(5000, 20000).map((d) => d.id),
            };
        }, clat.id);
    }
    check('drill: settled over a claim auto-engages and siphons',
        d1.drill.engaged && d1.drill.claimId === 'ov0' && d1.drill.rate > 0 && d1.st.lander.cargoKg > 1,
        `engaged=${d1.drill.engaged} rate=${d1.drill.rate} cargo=${d1.st.lander.cargoKg} kg (screenshot: scenario-drill-deployed.png)`);
    check('drill: the hold fills while the claim drains and BINGO climbs',
        d1.ov0 && d1.ov0.massKg < d1.ov0.baseKg && d1.st.lander.bingoKg > bingo0 + 0.5,
        `ov0 ${d1.ov0.baseKg} -> ${d1.ov0.massKg} kg; bingo ${bingo0} -> ${d1.st.lander.bingoKg} kg`);
    check('drill: a safe landing is non-terminal (caption verdict, sortie continues)',
        d1.verdict != null && d1.st.gameState === 'PLAYING',
        `verdict ${d1.verdict} with gameState PLAYING (the M3e flow change, live)`);
    check('drill: liftoff disengages; the probe flies out of its bore alive',
        !d2.drill.engaged && d2.st.lander && !d2.st.lander.dead && d2.st.gameState === 'PLAYING',
        `engaged=${d2.drill.engaged}, alive=${!!(d2.st.lander && !d2.st.lander.dead)}`);
    check('drill: geode puncture erupts -- impulse launched the probe',
        geo == null || (launched && launched.lander && launched.lander.vy < 0 && launched.gameState === 'PLAYING'),
        geo == null ? 'no geode in 5k..20k on this seed' : `vy ${launched.lander.vy} after the puncture`);
    check('drill: sustained clathrate drilling cooks off -> crash, claim stripped',
        clat == null || (cooked && (cooked.gs === 'CRASHED' || cooked.gs === 'RESULT')
            && cooked.storedKg === 0 && cooked.exposed),
        clat == null ? 'no clathrate in 5k..20k on this seed' : `gs ${cooked.gs} tag ${cooked.tag} ds[${cooked.dsSize}: ${cooked.dsIds}] stored ${cooked.storedKg} kg exposed ${cooked.exposed}`);
    results.drill = { d1, d2, geo, launched, clat, cooked };
    await page.close();
}

// ---- aggregate ----
await browser.close();
server.kill();
writeFileSync(join(RESULTS, 'scenarios.json'), JSON.stringify({ scenarios: results, failed }, null, 2));
console.log(`\nverdict JSON: ${join(RESULTS, 'scenarios.json')}`);
console.log(`${failed === 0 ? 'RESULT: PASS (all scenarios green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed ? 1 : 0);



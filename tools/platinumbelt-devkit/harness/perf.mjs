/**
 * perf — the potato simulator for Platinum Belt.
 * Produces: deterministic heavy-scene frame timings from the real game in headless Chromium.
 * Consumes: deploy/platinumbelt via playwright chromium and a scripted drive.
 */
// Browser perf harness — the "potato simulator" for Platinum Belt.
// Loads the real game in headless Chromium, drives a deterministic heavy
// session (continuous aim wiggle = solver churn, sustained fire, pings,
// thrust), and measures requestAnimationFrame deltas at several CPU throttle
// rates via CDP Emulation.setCPUThrottlingRate (1x = this machine; 4x/6x
// approximate a weak laptop). Writes per-level frame stats as JSON.
//
//   node tools/perf.mjs --save                  baseline -> tools/perf-baseline.json
//   node tools/perf.mjs --label after --seconds 14
//
// Sim-side per-system costs come from tools/simtrace.mjs (Node); this file
// owns everything browser-side (update + render + engine).

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');

let seconds = 14;
let label = 'run';
let save = false;
let levels = '1,4,6';
let port = 8123;
let still = false;
let impact = false;
let impacts = 12;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--seconds') seconds = Number(process.argv[++i]);
    else if (a === '--label') label = process.argv[++i];
    else if (a === '--save') save = true;
    else if (a === '--levels') levels = process.argv[++i];
    else if (a === '--port') port = Number(process.argv[++i]);
    else if (a === '--still') still = true;
    else if (a === '--impact') impact = true;
    else if (a === '--impacts') impacts = Number(process.argv[++i]);
    else { console.error(`perf: unknown arg ${a}`); process.exit(2); }
}
const rates = levels.split(',').map(Number);

const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'],
    { cwd: join(ROOT, 'deploy'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 900));
const base = `http://127.0.0.1:${port}`;

// same interception trick as smoke.mjs: serve the bundle without touching
// game files
const bundleBody = readFileSync(join(ROOT, 'phix', 'phaser4.min.js'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
await context.route('**/phaser*min.js', route =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: bundleBody }));

const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e?.message || e)));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

// rAF delta sampler tagged with game state, resettable per level; also
// registers every Graphics layer as it is created (setDepth patch) so the
// command-count probe can attribute the per-frame Graphics burden per
// live layer — measurement only
await page.addInitScript(() => {
    window.__frames = [];   // entries: [deltaMs, gameState]
    window.__scene = null;
    let last = 0;
    const tick = now => {
        if (last && window.__frames.length < 60000) {
            const st = window.__scene ? window.__scene.gameState : '?';
            window.__frames.push([now - last, st]);
        }
        last = now;
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    const timer = setInterval(() => {
        if (window.Phaser && window.Phaser.GameObjects && window.Phaser.GameObjects.Graphics) {
            clearInterval(timer);
            window.__gfx = [];
            const orig = window.Phaser.GameObjects.Graphics.prototype.setDepth;
            window.Phaser.GameObjects.Graphics.prototype.setDepth = function (d) {
                if (!this.__tagged) {
                    this.__tagged = true;
                    window.__gfx.push(this);
                    if (!window.__scene && this.scene) window.__scene = this.scene;
                }
                return orig.call(this, d);
            };
        }
    }, 5);
});

const cdp = await context.newCDPSession(page);
const stats = [];
let gfxProbe = null, gfxProbe2 = null, vitals = null, cmdHist = null, gfxStale = 0;
let loaded = false;

// ---- --impact: hitch attribution mode -------------------------------
// Aims at the nearest rock and fires repeatedly; the game (running with
// ?perf=1) logs every frame whose instrumented sim sections exceed ~20ms
// into window.__hitchLog. Aggregates the per-section cost across all logged
// hitch frames — this is the "which system hitches on impact" view.
if (impact) {
    const perfLines = [];
    page.on('console', m => { if (m.text().startsWith('[perf]')) perfLines.push(m.text()); });
    try {
        await page.goto(`${base}/platinumbelt/?perf=1`, { waitUntil: 'load', timeout: 30000 });
        await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 });
        loaded = true;
        const box = await page.evaluate(() => {
            const r = document.querySelector('canvas').getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
        });
        await page.keyboard.press(' ');
        await page.waitForTimeout(1000);

        // hard deadline + game-state awareness: on GAMEOVER press SPACE to
        // restart (like a player), on a missing scene bail out
        const deadline = Date.now() + 120000;
        let done = 0;
        while (done < impacts && Date.now() < deadline) {
            const state = await page.evaluate(box => {
                const sc = window.__scene;
                if (!sc) return { state: 'noscene' };
                if (sc.gameState === 'GAMEOVER') return { state: 'GAMEOVER' };
                if (!sc.ship || sc.ship.destroyed) return { state: 'noship' };
                let best = null, bd = 1e9;
                for (const b of sc.bodies) {
                    if (b.destroyed || b.isShip || b.rockCount === 0) continue;
                    const d = Math.hypot(b.x - sc.ship.x, b.y - sc.ship.y);
                    if (d < bd) { bd = d; best = b; }
                }
                return best ? { state: 'ok', sx: best.x, sy: best.y } : { state: 'notarget' };
            }, box);
            if (state.state === 'GAMEOVER') { await page.keyboard.press(' '); await page.waitForTimeout(1800); continue; }
            if (state.state !== 'ok') { await page.waitForTimeout(700); if (state.state === 'noscene') break; continue; }
            await page.mouse.move(box.x + state.sx * (box.w / 800), box.y + state.sy * (box.h / 800));
            await page.waitForTimeout(450);   // slew onto the target
            await page.keyboard.down(' ');
            await page.waitForTimeout(1200);  // fire + fuse + explosion
            await page.keyboard.up(' ');
            done++;
            await page.waitForTimeout(400);
        }
        await page.waitForTimeout(800);
        const log = await page.evaluate(() => (window.__hitchLog || []).slice());

        const agg = {};
        let simSum = 0, frameSum = 0;
        for (const e of log) {
            for (const k in e) {
                if (k === 't' || k === 'sim') continue;
                agg[k] = +(+(agg[k] || 0) + e[k]).toFixed(1);
            }
            simSum += e.sim || 0;
        }
        const ranked = Object.entries(agg).filter(([k]) => k !== 'frameMs')
            .sort((a, b) => b[1] - a[1]);

        console.log(`\n== perf --impact :: ${log.length} hitch frames over ${impacts} impacts ==`);
        console.log('section            total-ms  avg-per-hitch');
        for (const [k, v] of ranked) console.log(`  ${k.padEnd(16)} ${String(v).padEnd(9)} ${(v / Math.max(1, log.length)).toFixed(2)}`);
        console.log(`  ${'TOTAL sim'.padEnd(16)} ${simSum.toFixed(1)}`);
        if (log.length) console.log(`  avg frameMs across hitches: ${(agg.frameMs / log.length).toFixed(1)}`);
        for (const l of perfLines.slice(0, 12)) console.log('  ' + l);

        const outPath = join(TOOLDIR, `perf-impact-${label}.json`);
        writeFileSync(outPath, JSON.stringify({ label, impacts, hitches: log, agg: Object.fromEntries(ranked), perfLines, errors }, null, 2));
        console.log(`verdict JSON: ${outPath}`);
    } catch (e) {
        errors.push('harness: ' + String(e?.message || e));
        console.log('RESULT: FAIL');
    }
    await browser.close();
    server.kill();
    if (!loaded || errors.length) process.exit(1);
    process.exit(0);
}

try {
    await page.goto(`${base}/platinumbelt/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 });
    loaded = true;

    const box = await page.evaluate(() => {
        const r = document.querySelector('canvas').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
    });

    // start the game, then give the field a moment to open up
    await page.keyboard.press(' ');
    await page.waitForTimeout(1200);
    await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2);

    for (const rate of rates) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate });
        await page.waitForTimeout(1500);   // settle into the new throttle
        await page.evaluate(() => { window.__frames.length = 0; });

        // heavy session: wiggle aim (solver churn), hold fire (bullets /
        // gravel / explosions), ping (fault reveals), thrust bursts
        const end = Date.now() + seconds * 1000;
        let nextPing = Date.now() + 3500;
        let nextThrust = Date.now() + 1500;
        let firing = false, nextToggle = Date.now() + 250;
        while (Date.now() < end) {
            const now = Date.now();
            if (!still) await page.mouse.move(   // --still: aim frozen, solver cache never rebuilds
                box.x + box.w * (0.5 + 0.35 * Math.sin(now * 0.0011)),
                box.y + box.h * (0.5 + 0.3 * Math.cos(now * 0.0009)));
            if (!firing && now >= nextToggle) { await page.keyboard.down(' '); firing = true; nextToggle = now + 900 + Math.random() * 500; }
            else if (firing && now >= nextToggle) { await page.keyboard.up(' '); firing = false; nextToggle = now + 450 + Math.random() * 400; }
            if (now >= nextPing) { await page.keyboard.press('r'); nextPing = now + 8000; }
            if (now >= nextThrust) { await page.keyboard.down('w'); await page.waitForTimeout(380); await page.keyboard.up('w'); nextThrust = now + 2400; }
            await page.waitForTimeout(45);
        }
        await page.keyboard.up(' ');
        await page.keyboard.up('w');

        const frames = await page.evaluate(() => { const f = window.__frames.slice(); window.__frames.length = 0; return f; });
        // segment by game state: only PLAYING frames are the gameplay target;
        // title/dying/gameover frames are reported separately
        const byState = {};
        for (const [d, st] of frames) (byState[st] ||= []).push(d);
        const mkStats = arr => {
            const sorted = arr.slice().sort((a, b) => a - b);
            const pick = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
            const avg = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
            return {
                frames: arr.length,
                fpsAvg: +(1000 / avg).toFixed(1),
                fpsMed: +(1000 / pick(0.5)).toFixed(1),
                p50: +pick(0.5).toFixed(1), p95: +pick(0.95).toFixed(1), p99: +pick(0.99).toFixed(1),
                max: +Math.max(...arr, 0).toFixed(1),
                over25: arr.filter(f => f > 25).length,
                over33: arr.filter(f => f > 33).length,
                over50: arr.filter(f => f > 50).length,
            };
        };
        const states = {};
        for (const st of Object.keys(byState)) states[st] = mkStats(byState[st]);
        stats.push({ rate, states, playing: states.PLAYING || null });
    }
    await page.screenshot({ path: join(TOOLDIR, 'shots', `platinumbelt-perf-${label}.png`) });

    // Graphics command-count probe: pending commands per layer at the moment
    // of capture (post-frame, pre-clear), plus scene vitals to explain them.
    // Double capture 150ms apart verifies clear() actually resets per frame.
    const cap = () => page.evaluate(() => {
        const raw = (window.__gfx || []);
        const live = raw.filter(g => g.scene && g.scene.scene && g.scene.scene.isActive() && g.active !== false);
        return {
            rawCount: raw.length,
            layers: live.map(g => ({
                depth: g.depth,
                cmds: Array.isArray(g.commandBuffer) ? g.commandBuffer.length : -1,
            })).sort((a, b) => b.cmds - a.cmds),
        };
    });
    const capRes = await cap();
    gfxProbe = capRes.layers;
    gfxStale = capRes.rawCount - gfxProbe.length;
    await page.waitForTimeout(150);
    const capRes2 = await cap();
    gfxProbe2 = capRes2.layers;
    cmdHist = await page.evaluate(() => {
        const g0 = (window.__gfx || []).find(g => g.depth === 4);
        if (!g0 || !Array.isArray(g0.commandBuffer)) return null;
        const byType = {};
        for (const c of g0.commandBuffer) {
            const k = c && c.type !== undefined ? String(c.type) : (c ? 'obj' : 'prim');
            byType[k] = (byType[k] || 0) + 1;
        }
        const sample = g0.commandBuffer.slice(0, 6).map(c =>
            c && typeof c === 'object' ? Object.keys(c).slice(0, 6).join(',') : typeof c);
        return { byType, sample };
    });
    vitals = await page.evaluate(() => {
        const g0 = (window.__gfx || [])[0];
        const scene = g0 && g0.scene;
        if (!scene) return null;
        const live = scene.bodies.filter(b => !b.destroyed);
        let verts = 0, loops = 0, offsets = 0;
        for (const b of live) {
            if (b.isShip || typeof b.computeContours !== 'function') continue;
            const c = b.computeContours();
            const all = c.outers.concat(c.holes);
            loops += all.length;
            verts += all.reduce((n, l) => n + l.length, 0);
            const near = b.x < b.wrapMin + b.boundR || b.x > b.wrapMax - b.boundR ||
                b.y < b.wrapMin + b.boundR || b.y > b.wrapMax - b.boundR;
            offsets += near ? 2 : 1;
        }
        return { bodies: live.length, gravel: scene.gravel.length, bullets: (scene.bullets || []).length, loops, verts, offsets };
    });
} catch (e) {
    errors.push('harness: ' + String(e?.message || e));
}

await browser.close();
server.kill();

console.log(`\n== perf :: label=${label} ${seconds}s/level (platinumbelt) ==`);
console.log('PLAYING-frames only — throttle  frames  fpsAvg  fpsMed   p50    p95    p99    max   >25ms  >33ms  >50ms');
for (const s of stats) {
    const p = s.playing || { frames: 0, fpsAvg: '-', fpsMed: '-', p50: '-', p95: '-', p99: '-', max: '-', over25: '-', over33: '-', over50: '-' };
    const others = Object.entries(s.states).filter(([k]) => k !== 'PLAYING').map(([k, v]) => `${k}:${v.frames}`).join(' ');
    console.log(`${(s.rate + 'x').padEnd(8)} ${String(p.frames).padEnd(7)} ${String(p.fpsAvg).padEnd(7)} ${String(p.fpsMed).padEnd(7)} ${String(p.p50).padEnd(6)} ${String(p.p95).padEnd(6)} ${String(p.p99).padEnd(6)} ${String(p.max).padEnd(6)} ${String(p.over25).padEnd(6)} ${String(p.over33).padEnd(6)} ${p.over50}${others ? '   [' + others + ']' : ''}`);
}
const outPath = save ? join(TOOLDIR, 'perf-baseline.json') : join(TOOLDIR, `perf-${label}.json`);
writeFileSync(outPath, JSON.stringify({ label, seconds, rates, still, stats, gfxProbe, gfxProbe2, gfxStale, vitals, cmdHist, errors, loaded }, null, 2));
console.log(`verdict JSON: ${outPath}`);
if (vitals) console.log(`vitals: ${JSON.stringify(vitals)}`);
if (gfxStale) console.log(`(stale/dead-scene graphics excluded from probe: ${gfxStale})`);
if (cmdHist) console.log(`depth-4 command histogram: ${JSON.stringify(cmdHist.byType)}  sample-keys: ${JSON.stringify(cmdHist.sample)}`);
if (gfxProbe && gfxProbe.length) {
    console.log('graphics layers (pending commands at capture, by depth):');
    for (let i = 0; i < gfxProbe.length; i++) {
        const g = gfxProbe[i];
        const g2 = (gfxProbe2 || [])[i];
        console.log(`  depth ${String(g.depth).padEnd(4)} cmds=${g.cmds}${g2 ? ` -> ${g2.cmds} (+150ms)` : ''}`);
    }
    console.log(`  total ${gfxProbe.reduce((n, g) => n + Math.max(0, g.cmds), 0)}`);
}
for (const e of errors) console.log('  error: ' + e);
if (!loaded || errors.length || !stats.length) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS');

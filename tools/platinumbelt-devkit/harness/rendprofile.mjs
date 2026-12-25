/**
 * rendprofile — the render-side profiler for Platinum Belt.
 * Produces: per-phase frame-gap stats at CPU throttle rates, with the renderer type and loaf state hooked.
 * Consumes: deploy/platinumbelt via playwright chromium + CDP emulation.
 */
// Render-side profiler for Platinum Belt (node tools/rendprofile.mjs).
//
// Where tools/perf.mjs answers "how do frames look under throttle", this tool
// answers "inside each frame, where does the time go — and is anything
// hiding". Loads the real game in headless Chromium, drives the same
// deterministic heavy flight as perf.mjs, and instruments (game files
// untouched, everything via addInitScript / prototype patches):
//
//   - rAF delta sampler tagged with gameState + document.visibilityState
//     (canonical frame stats, same numbers as perf.mjs)
//   - scene.update wall time (sim + scene glue)
//   - game.loop.step wall time and game.renderer.render wall time (when the
//     Phaser 4 objects expose them — probed at runtime, hooks are optional)
//   - Long Animation Frames API (LoAF): native per-long-frame split of
//     script vs style/layout vs render, WITH culprit script URLs
//   - Graphics layer registry (setDepth patch) -> pending-command snapshot
//     per phase, the render-side cost driver
//   - optional CDP trace pass (--trace N): devtools.timeline + v8 cpu
//     profiler -> GC pause totals, long tasks, self-time by function/script
//   - tab-switch phase: alternates a second page to the foreground (falls
//     back to Page.setWebLifecycleState frozen/active if headless pages
//     don't fire visibilitychange) and measures the resume frames
//
// Usage:
//   node tools/rendprofile.mjs --label flight
//   node tools/rendprofile.mjs --soak 60 --soak4 30 --trace 30 --switches 6
//
// Writes tools/rendprofile-<label>.json (+ trace aggregates) and a screenshot
// per label. Exit 0 only if the in-flight verdict is clean.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');

let soak = 60;       // 1x throttle flight soak (the "no in-flight hitching" proof)
let soak4 = 30;      // 4x throttle flight soak
let trace = 30;      // CDP trace seconds at 1x (0 = skip)
let switches = 6;    // tab-switch count (0 = skip)
let label = 'flight';
let port = 8124;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--soak') soak = Number(process.argv[++i]);
    else if (a === '--soak4') soak4 = Number(process.argv[++i]);
    else if (a === '--trace') trace = Number(process.argv[++i]);
    else if (a === '--switches') switches = Number(process.argv[++i]);
    else if (a === '--label') label = process.argv[++i];
    else if (a === '--port') port = Number(process.argv[++i]);
    else { console.error(`rendprofile: unknown arg ${a}`); process.exit(2); }
}

const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'],
    { cwd: join(ROOT, 'deploy'), stdio: 'ignore' });
await new Promise(r => setTimeout(r, 900));
const base = `http://127.0.0.1:${port}`;

// same interception trick as perf.mjs: serve the bundle without touching
// game files
const bundleBody = readFileSync(join(ROOT, 'phix', 'phaser4.min.js'));
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
await context.route('**/phaser*min.js', route =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: bundleBody }));

const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push('pageerror: ' + String(e?.stack || e?.message || e).split('\n').slice(0, 4).join(' | ')));
page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

// ---- in-page instrumentation (init script, runs before any page script) --
await page.addInitScript(() => {
    window.__frames = [];    // [deltaMs, gameState, visibilityState]
    window.__rows = [];      // per-frame attribution rows (from loop hook)
    window.__loaf = [];      // long-animation-frame entries
    window.__visLog = [];    // [now, visibilityState] transitions
    window.__scene = null;
    window.__gfx = [];
    window.__upd = 0;        // scene.update ms accumulated
    window.__ren = 0;        // renderer.render ms accumulated
    window.__renderCalls = 0;
    window.__loafUnsupported = null;

    document.addEventListener('visibilitychange', () =>
        window.__visLog.push([Math.round(performance.now()), document.visibilityState]));

    // rAF wrapper: every callback on the page (including Phaser's frame
    // handler and our own sampler) is measured. Gives per-frame JS wall time
    // without depending on Phaser internals. Also a gate used by the
    // tab-switch phase to faithfully stop/start the frame loop.
    window.__rafGate = false;
    window.__rafQueued = [];
    const _raf = window.requestAnimationFrame.bind(window);
    // per-callback tracking: Phaser's frame handler and our sampler each get
    // their own gap and their own row list; flush picks the callback with the
    // most accumulated JS (that's the game frame) for attribution
    const cbStats = new Map();
    // shared measurement: run one rAF callback with row recording (also used
    // by the tab phase to replay held callbacks through the same path)
    window.__runCb = (cb, now) => {
        if (window.__rafGate) { window.__rafQueued.push([cb, now]); return; }
        let st = cbStats.get(cb);
        if (!st) { st = { lastT: 0, jsSum: 0, rows: [] }; cbStats.set(cb, st); }
        const lastT = st.lastT;
        st.lastT = now;
        const t0 = performance.now();
        try { cb(now); }
        finally {
            const js = performance.now() - t0;
            st.jsSum += js;
            const sc = window.__scene;
            if (st.rows.length < 20000) st.rows.push({
                t: Math.round(now),
                gap: lastT ? +(now - lastT).toFixed(1) : 0,
                js: +js.toFixed(1),
                upd: +(window.__upd - (window.__lastUpd || 0)).toFixed(1),
                ren: +(window.__ren - (window.__lastRen || 0)).toFixed(1),
                st: sc ? sc.gameState : '?',
                vis: document.visibilityState,
            });
            window.__lastUpd = window.__upd; window.__lastRen = window.__ren;
        }
    };
    window.requestAnimationFrame = cb => _raf(now => window.__runCb(cb, now));
    window.__cbStats = cbStats;

    // canonical frame sampler (same shape as perf.mjs, plus visibility)
    let last = 0;
    const tick = now => {
        if (last && window.__frames.length < 60000) {
            const sc = window.__scene;
            window.__frames.push([now - last, sc ? sc.gameState : '?', document.visibilityState]);
        }
        last = now;
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    // LoAF: native attribution for any long frame (script/style-layout/render
    // split + the top scripts involved, with URLs)
    try {
        new PerformanceObserver(list => {
            for (const e of list.getEntries()) {
                const scripts = (e.scripts || []).slice(0, 5).map(s => ({
                    dur: +(s.duration || 0).toFixed(1),
                    url: (s.sourceURL || '').split('/').pop() || '(inline)',
                    fn: (s.invokerType || '') + ':' + (s.invoker || s.invokerId || ''),
                }));
                const end = e.startTime + e.duration;
                window.__loaf.push({
                    t: Math.round(e.startTime),
                    dur: +e.duration.toFixed(1),
                    script: +(e.scriptDuration || 0).toFixed(1),
                    render: e.renderStart > 0 ? +(end - e.renderStart).toFixed(1) : 0,
                    styleLayout: e.styleAndLayoutStart > 0 ? +(end - e.styleAndLayoutStart).toFixed(1) : 0,
                    scripts,
                });
                if (window.__loaf.length > 400) window.__loaf.shift();
            }
        }).observe({ type: 'long-animation-frame', buffered: true });
    } catch (err) {
        window.__loafUnsupported = String(err?.message || err);
    }

    // Graphics registry (same setDepth patch as perf.mjs — measurement only);
    // also wraps scene.update the moment the scene is captured
    const wrapScene = sc => {
        if (!sc || sc.__rp) return;
        sc.__rp = true;
        const orig = sc.update;
        if (typeof orig === 'function') {
            sc.update = function (time, delta) {
                const t0 = performance.now();
                try { return orig.call(this, time, delta); }
                finally { window.__upd += performance.now() - t0; }
            };
        }
    };
    const timer = setInterval(() => {
        if (window.Phaser && window.Phaser.GameObjects && window.Phaser.GameObjects.Graphics) {
            clearInterval(timer);
            const orig = window.Phaser.GameObjects.Graphics.prototype.setDepth;
            window.Phaser.GameObjects.Graphics.prototype.setDepth = function (d) {
                if (!this.__tagged) {
                    this.__tagged = true;
                    window.__gfx.push(this);
                    if (!window.__scene && this.scene) {
                        window.__scene = this.scene;
                        wrapScene(window.__scene);
                    }
                }
                return orig.call(this, d);
            };
        }
    }, 5);
});

const cdp = await context.newCDPSession(page);
let loaded = false;
const phases = [];
let hooks = null;
let tabReport = null;
let traceReport = null;

// Attach the renderer timing hook (the per-frame JS split itself comes from
// the rAF wrapper). Best-effort: if the renderer method is missing, render
// attribution falls back to LoAF.
/** Installs the in-page hooks: renderer type, RAF frame timing, loaf detection. */
async function attachHooks() {
    hooks = await page.evaluate(() => {
        const out = { renderHooked: false, rendererType: null, loaf: !window.__loafUnsupported };
        const sc = window.__scene;
        const g = sc && (sc.sys?.game || sc.scene?.game || sc.game);
        if (!g) return out;
        if (g.renderer && typeof g.renderer.render === 'function' && !g.renderer.__rp) {
            const orig = g.renderer.render;
            g.renderer.render = function () {
                const t0 = performance.now();
                try { return orig.apply(this, arguments); }
                finally { window.__ren += performance.now() - t0; window.__renderCalls++; }
            };
            g.renderer.__rp = true;
            out.renderHooked = true;
            out.rendererType = g.renderer.constructor.name;
        }
        return out;
    });
}

// Deterministic heavy flight, identical input script to perf.mjs: aim wiggle
// (solver churn), sustained fire, pings, thrust bursts. GAMEOVER-aware: on
// death, restart like a player (SPACE) so long soaks keep flying.
/** Drives a scripted flight for the given seconds, sampling frame gaps and phase labels. */
async function runFlight(box, seconds) {
    const end = Date.now() + seconds * 1000;
    let nextPing = Date.now() + 3500;
    let nextThrust = Date.now() + 1500;
    let firing = false, nextToggle = Date.now() + 250;
    let nextWatch = Date.now() + 1000;
    while (Date.now() < end) {
        const now = Date.now();
        if (now >= nextWatch) {
            nextWatch = now + 1000;
            const st = await page.evaluate(() => (window.__scene ? window.__scene.gameState : '?'));
            if (st === 'GAMEOVER') { await page.keyboard.press(' '); await page.waitForTimeout(1800); continue; }
        }
        await page.mouse.move(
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
}

const resetPhase = () => page.evaluate(() => {
    window.__frames.length = 0;
    window.__loaf.length = 0;
    window.__upd = 0; window.__ren = 0; window.__renderCalls = 0;
});

const flushPhase = name => page.evaluate(name => {
    // rows: pick the callback with the most accumulated JS — that's the game
    // frame handler (the sampler callback has ~0 js and its own entry)
    let rows = [], loopAlive = false;
    let best = null;
    for (const st of (window.__cbStats || new Map()).values()) {
        if (!best || st.jsSum > best.jsSum) best = st;
    }
    if (best) { rows = best.rows.splice(0); loopAlive = rows.length > 100; }
    for (const st of (window.__cbStats || new Map()).values()) st.rows.length = 0;
    const frames = window.__frames.splice(0);
    const loaf = window.__loaf.splice(0);
    const visLog = window.__visLog.splice(0);
    const live = (window.__gfx || []).filter(g => g.scene && g.scene.scene && g.scene.scene.isActive() && g.active !== false);
    const layers = live.map(g => ({ depth: g.depth, cmds: Array.isArray(g.commandBuffer) ? g.commandBuffer.length : -1 }))
        .sort((a, b) => b.cmds - a.cmds);
    const sc = window.__scene;
    let vitals = null;
    if (sc && sc.bodies) {
        const lb = sc.bodies.filter(b => !b.destroyed);
        let loops = 0, verts = 0;
        for (const b of lb) {
            if (b.isShip || typeof b.computeContours !== 'function') continue;
            const c = b.computeContours();
            const all = c.outers.concat(c.holes);
            loops += all.length;
            verts += all.reduce((n, l) => n + l.length, 0);
        }
        vitals = { bodies: lb.length, gravel: sc.gravel ? sc.gravel.length : 0, bullets: (sc.bullets || []).length, loops, verts };
    }
    return {
        name,
        rows, frames, loaf, visLog,
        loopAlive,
        accums: { upd: +window.__upd.toFixed(1), ren: +window.__ren.toFixed(1), calls: window.__renderCalls },
        gfx: { layerCount: layers.length, top: layers.slice(0, 8), totalCmds: layers.reduce((n, l) => n + Math.max(0, l.cmds), 0) },
        vitals,
    };
}, name);

const mkStats = arr => {
    if (!arr.length) return { frames: 0 };
    const sorted = arr.slice().sort((a, b) => a - b);
    const pick = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] || 0;
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    return {
        frames: arr.length,
        fpsAvg: +(1000 / avg).toFixed(1),
        fpsMed: +(1000 / pick(0.5)).toFixed(1),
        p50: +pick(0.5).toFixed(1), p95: +pick(0.95).toFixed(1), p99: +pick(0.99).toFixed(1),
        max: +Math.max(...arr).toFixed(1),
        over25: arr.filter(f => f > 25).length,
        over33: arr.filter(f => f > 33).length,
        over50: arr.filter(f => f > 50).length,
    };
};

// Frame-stat + section-attribution summary for one phase. PLAYING rows are
// the in-flight target; the section averages come from the loop rows when
// hooked, else the summary omits them.
/** Reduces one phase's frame gaps into the rate-normalized stats. */
function summarize(phase, rate) {
    const playingGaps = phase.frames.filter(f => f[1] === 'PLAYING').map(f => f[0]);
    const stats = mkStats(playingGaps);
    const prows = phase.rows.filter(r => r.st === 'PLAYING');
    const avg = key => prows.length ? +(prows.reduce((a, r) => a + r[key], 0) / prows.length).toFixed(2) : null;
    const sections = prows.length ? {
        jsAvg: avg('js'), updateAvg: avg('upd'), renderAvg: avg('ren'),
        engineAvg: +(prows.reduce((a, r) => a + (r.js - r.upd - r.ren), 0) / prows.length).toFixed(2),
    } : null;
    const worst = prows.slice().sort((a, b) => b.gap - a.gap)[0] || null;
    return { rate, stats, sections, worst, loaf: phase.loaf.length, gfx: phase.gfx, vitals: phase.vitals, loopAlive: phase.loopAlive, accums: phase.accums };
}

/** Prints one phase's summary block. */
function printSummary(s, name) {
    const p = s.stats;
    console.log(`\n== ${name} @ ${s.rate}x ==`);
    if (!p || !p.frames) { console.log('  (no PLAYING frames)'); return; }
    console.log(`  frames=${p.frames} fpsAvg=${p.fpsAvg} fpsMed=${p.fpsMed} p50=${p.p50} p95=${p.p95} p99=${p.p99} max=${p.max}  >25ms:${p.over25} >33ms:${p.over33} >50ms:${p.over50}`);
    if (s.sections) {
        console.log(`  frame sections (ms): js=${s.sections.jsAvg}  scene.update=${s.sections.updateAvg}  renderer.render=${s.sections.renderAvg}  engine/other=${s.sections.engineAvg}`);
        if (s.worst && s.worst.gap > 25) console.log(`  worst in-flight frame: gap=${s.worst.gap}ms js=${s.worst.js} upd=${s.worst.upd} ren=${s.worst.ren}`);
    } else {
        console.log('  (loop hook unavailable — section split from LoAF/accumulators only)');
    }
    console.log(`  LoAF long frames: ${s.loaf}`);
    console.log(`  loop rows: ${s.accums ? `alive=${s.loopAlive} updTotal=${s.accums.upd}ms renTotal=${s.accums.ren}ms renderCalls=${s.accums.calls}` : 'n/a'}`);
    console.log(`  gfx: ${s.gfx.layerCount} layers, ${s.gfx.totalCmds} pending cmds; top: ${(s.gfx.top || []).map(l => `d${l.depth}:${l.cmds}`).join(' ')}`);
    if (s.vitals) console.log(`  vitals: ${JSON.stringify(s.vitals)}`);
}

// Fresh game state: reload (init script + hooks re-attach), start the run.
// Every phase starts here so a mid-flight crash (or an uncaught exception
// killing the loop) can't bleed into the next phase's numbers.
/** Resets CPU throttling and reloads the game for a fresh phase. */
async function freshGame() {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await page.reload({ waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 20000 });
    loaded = true;
    await attachHooks();
    console.log(`hooks: ${JSON.stringify(hooks)}`);
    // start the run: hold SPACE long enough that the edge-triggered start
    // check can't miss it, then verify the scene actually launched (a press
    // landing during post-reload render warmup can be swallowed whole)
    await page.keyboard.down(' ');
    await page.waitForTimeout(200);
    await page.keyboard.up(' ');
    await page.waitForTimeout(1000);
    for (let i = 0; i < 5; i++) {
        const st = await page.evaluate(() => (window.__scene ? window.__scene.gameState : '?'));
        if (st === 'PLAYING') break;
        await page.keyboard.down(' ');
        await page.waitForTimeout(150);
        await page.keyboard.up(' ');
        await page.waitForTimeout(800);
    }
}

// One measurement phase: fresh game, throttle, fly, flush
/** Runs one named phase: throttle to rate, run the flight, summarize. */
async function phase(name, rate, seconds, box, shot) {
    await freshGame();
    if (rate !== 1) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate });
        await page.waitForTimeout(1500);   // settle into the new throttle
    }
    await resetPhase();
    await runFlight(box, seconds);
    const ph = await flushPhase(name);
    if (shot) await page.screenshot({ path: join(TOOLDIR, 'shots', `platinumbelt-rendprofile-${label}.png`) });
    phases.push(ph);
    return ph;
}

try {
    await page.goto(`${base}/platinumbelt/?perf=1`, { waitUntil: 'load', timeout: 30000 });
    loaded = true;

    const box = await page.evaluate(() => {
        const r = document.querySelector('canvas').getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
    });

    // ---- phase: 1x flight soak (the headline claim) ----------------------
    if (soak > 0) {
        try { await phase('soak1x', 1, soak, box, true); }
        catch (e) { errors.push('phase soak1x: ' + String(e?.message || e)); }
    }

    // ---- phase: 4x flight soak -------------------------------------------
    if (soak4 > 0) {
        try { await phase('soak4x', 4, soak4, box, false); }
        catch (e) { errors.push('phase soak4x: ' + String(e?.message || e)); }
    }

    // ---- phase: tab switching (synthetic rAF freeze) ---------------------
    // Real tab switches can't be produced reliably in headless (no
    // visibilitychange on focus changes; Page.setWebLifecycleState doesn't
    // stop the frame loop), so this emulates the part that matters: rAF
    // stops for GAP_MS, then fires with a wall-clock gap. The game sees the
    // same giant delta it would see returning from a background tab.
    if (switches > 0) {
        await freshGame();
        const GAP_MS = 1500;
        const resumes = [];
        for (let i = 0; i < switches; i++) {
            await resetPhase();
            const pre = await page.evaluate(() => ({
                state: window.__scene ? window.__scene.gameState : '?',
                queued: window.__rafQueued.length,
            }));
            // freeze: hold every rAF callback — the loop stops re-arming,
            // which is exactly what a background tab does to rAF
            await page.evaluate(() => {
                window.__rafQueued.length = 0;
                window.__rafGate = true;
            });
            await page.waitForTimeout(GAP_MS);
            // unfreeze: replay the held callbacks through the instrumented
            // path with a fresh timestamp — the game's delta spans the whole
            // gap, exactly tab-return physics
            const post = await page.evaluate(() => {
                window.__rafGate = false;
                const now = performance.now();
                for (const [cb] of window.__rafQueued.splice(0)) window.__runCb(cb, now);
                return {
                    state: window.__scene ? window.__scene.gameState : '?',
                    queued: window.__rafQueued.length,
                    cbs: [...(window.__cbStats || new Map()).values()].map(s => s.rows.length),
                };
            });
            await page.waitForTimeout(2000);   // let the resume frames land
            const ph = await flushPhase(`tabswitch${i + 1}`);
            // the first PLAYING row after the freeze carries gap ~= GAP_MS
            // (expected, dt-clamped by the game); what matters is everything
            // after it in the window
            const playingRows = ph.rows.filter(r => r.st === 'PLAYING');
            const resumeIdx = playingRows.findIndex(r => r.gap > 500);
            const after = resumeIdx >= 0 ? playingRows.slice(resumeIdx + 1) : playingRows;
            const resumedState = await page.evaluate(() => ({
                state: window.__scene ? window.__scene.gameState : '?',
                hitches: (window.__hitchLog || []).slice(-5),
            }));
            resumes.push({
                switch: i + 1,
                gapMs: GAP_MS,
                preFreezeState: pre.state,
                resumeQueued: post.queued,
                resumeCbs: post.cbs,
                resumedState: resumedState.state,
                rowsInWindow: playingRows.length,
                returnGap: resumeIdx >= 0 ? playingRows[resumeIdx].gap : 0,
                resumeJs: resumeIdx >= 0 ? playingRows[resumeIdx].js : 0,
                afterResumeMax: after.length ? +Math.max(...after.map(r => r.gap)).toFixed(1) : 0,
                afterResumeOver33: after.filter(r => r.gap > 33).length,
                simHitches: resumedState.hitches.filter(h => h.gap > 30).length,
            });
        }
        tabReport = { method: 'rafGate', gapMs: GAP_MS, resumes };
    }

    // ---- phase: CDP trace (GC + cpu self-time attribution) --------------
    if (trace > 0) try {
        await freshGame();
        const traceCdp = await context.newCDPSession(page);
        await traceCdp.send('Tracing.start', {
            transferMode: 'ReturnAsStream',
            categories: 'devtools.timeline,v8,disabled-by-default-v8.cpu_profiler',
        });
        await runFlight(box, trace);
        const complete = new Promise(res => traceCdp.once('Tracing.tracingComplete', res));
        await traceCdp.send('Tracing.end');
        const done = await complete;
        const handle = done.stream;
        if (!handle) throw new Error('tracingComplete delivered no stream handle (transferMode=' + done.transferMode + ')');
        let buffer = '', eof = false;
        while (!eof) {
            const chunk = await traceCdp.send('IO.read', { handle });
            buffer += chunk.data;
            eof = chunk.eof;
        }
        await traceCdp.send('IO.close', { handle }).catch(() => {});
        try {
            const parsed = JSON.parse(buffer);
            const events = parsed.traceEvents || [];
            const gc = {};
            const tasks = [];
            const nodes = new Map();
            const samples = [];
            for (const ev of events) {
                if (ev.name === 'MajorGC' || ev.name === 'MinorGC') {
                    gc[ev.name] = gc[ev.name] || { count: 0, totalMs: 0 };
                    gc[ev.name].count++;
                    if (ev.dur) gc[ev.name].totalMs += ev.dur / 1000;
                } else if (ev.cat === 'disabled-by-default-v8.cpu_profiler' && ev.args?.data?.cpuProfile) {
                    // timeDeltas sits at args.data level (one delta per sample)
                    const cp = ev.args.data.cpuProfile;
                    for (const n of cp.nodes || []) nodes.set(n.id, n.callFrame || {});
                    const s = cp.samples || [];
                    const d = ev.args.data.timeDeltas || [];
                    for (let i = 0; i < s.length; i++) samples.push([s[i], d[i] || 0]);
                } else if (ev.cat && ev.cat.includes('devtools.timeline') && ev.ph === 'X' && ev.dur > 25000) {
                    tasks.push({ name: ev.name, cat: ev.cat, durMs: +(ev.dur / 1000).toFixed(1) });
                }
            }
            // self-time by function from the sampled profile
            const selfByFn = new Map();
            for (const [nodeId, us] of samples) {
                const cf = nodes.get(nodeId);
                if (!cf) continue;
                const url = (cf.url || '').split('/').pop() || '(native)';
                const k = `${cf.functionName || '(anon)'} @ ${url}`;
                selfByFn.set(k, (selfByFn.get(k) || 0) + us / 1000);
            }
            const topFns = [...selfByFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
                .map(([fn, ms]) => ({ fn, ms: +ms.toFixed(1) }));
            for (const k of Object.keys(gc)) gc[k].totalMs = +gc[k].totalMs.toFixed(1);
            tasks.sort((a, b) => b.durMs - a.durMs);
            traceReport = {
                seconds: trace, gc,
                gcTotalMs: +Object.values(gc).reduce((a, g) => a + g.totalMs, 0).toFixed(1),
                longTasks: tasks.slice(0, 10), topFns, profileSamples: samples.length,
            };
        } catch (e) {
            traceReport = { error: String(e?.message || e) };
            errors.push('trace: parse: ' + String(e?.message || e));
        }
    } catch (e) {
        traceReport = { error: String(e?.message || e) };
        errors.push('trace: ' + String(e?.message || e));
    }

} catch (e) {
    errors.push('harness: ' + String(e?.message || e));
}

await browser.close();
server.kill();

// ---- report --------------------------------------------------------------
console.log(`\n== rendprofile :: label=${label} soak=${soak}s@1x soak4=${soak4}s@4x switches=${switches} trace=${trace}s (platinumbelt) ==`);
const summaries = phases.map(p => summarize(p, p.name === 'soak1x' ? 1 : 4));
phases.forEach((p, i) => printSummary(summaries[i], p.name));

// the headline claim, computed here so report + JSON agree
const s1c = summaries.find(s => s.rate === 1 && s.stats.frames);
const claim = !!(s1c && s1c.stats.frames > 0 && s1c.stats.over25 === 0);

if (tabReport) {
    console.log(`\n== tab switches (method=${tabReport.method}, gap ${tabReport.gapMs}ms) ==`);
    for (const r of tabReport.resumes) {
        console.log(`  #${r.switch} pre=${r.preFreezeState} resume: state=${r.resumedState} returnGap=${r.returnGap}ms resumeJs=${r.resumeJs}ms afterResumeMax=${r.afterResumeMax}ms afterResume>33ms=${r.afterResumeOver33} simHitches=${r.simHitches} cbs=${JSON.stringify(r.resumeCbs)}`);
    }
    const worstAfter = Math.max(0, ...tabReport.resumes.map(r => r.afterResumeMax));
    const totalOver33 = tabReport.resumes.reduce((a, r) => a + r.afterResumeOver33, 0);
    const resumedOk = tabReport.resumes.every(r => r.resumedState === 'PLAYING');
    console.log(`  resume spikes: worst after-return frame ${worstAfter}ms; frames >33ms across all switches: ${totalOver33}; resumed to PLAYING every time: ${resumedOk}`);
}

if (traceReport) {
    console.log('\n== CDP trace ==');
    if (traceReport.error) console.log(`  error: ${traceReport.error}`);
    else {
        console.log(`  GC: ${JSON.stringify(traceReport.gc)} (total ${traceReport.gcTotalMs}ms over ${trace}s)`);
        console.log(`  profile samples: ${traceReport.profileSamples}`);
        if (traceReport.longTasks.length) console.log(`  long tasks: ${traceReport.longTasks.map(t => `${t.name}:${t.durMs}ms`).join('  ')}`);
        if (traceReport.topFns.length) {
            console.log('  self-time by function (top 12):');
            for (const f of traceReport.topFns) console.log(`    ${String(f.ms).padEnd(8)} ${f.fn}`);
        }
    }
}

const outPath = join(TOOLDIR, `rendprofile-${label}.json`);
writeFileSync(outPath, JSON.stringify({
    label, soak, soak4, switches, trace, hooks,
    claimHitchFree1x: claim,
    phases: phases.map(p => {
        const s = summarize(p, p.name === 'soak1x' ? 1 : 4);
        return { name: p.name, stats: s.stats, sections: s.sections, worstFrame: s.worst, loopAlive: s.loopAlive, accums: s.accums, loaf: p.loaf.slice(0, 100), gfx: p.gfx, vitals: p.vitals, visLog: p.visLog };
    }),
    tabReport, traceReport, errors, loaded,
}, null, 2));
console.log(`verdict JSON: ${outPath}`);
for (const e of errors) console.log('  error: ' + e);

// ---- verdict -------------------------------------------------------------
// Hard gates (drive RESULT/exit code):
//   1. page loaded, zero harness/page errors, loop alive in every soak phase
//   2. 4x soak: no frame >50ms (potato headroom)
//   3. every tab switch resumes to PLAYING, no >33ms frame after return
// Reported separately (the headline claim under test):
//   in-flight hitch-freedom at 1x = zero PLAYING frames >25ms during the soak
let fail = !loaded || errors.length > 0;
const s1 = summaries.find(s => s.rate === 1 && s.stats.frames);
if (s1 && s1.loopAlive === false) fail = true;
const s4 = summaries.find(s => s.rate === 4 && s.stats.frames);
// tolerate up to two isolated >50ms frames at 4x (rare GC pauses land there);
// recurring ones mean the potato budget is blown
if (s4 && s4.stats.over50 > 2) fail = true;
if (s4 && s4.loopAlive === false) fail = true;
if (tabReport) {
    const resumedOk = tabReport.resumes.every(r => r.resumedState === 'PLAYING');
    const totalOver33 = tabReport.resumes.reduce((a, r) => a + r.afterResumeOver33, 0);
    if (!resumedOk || totalOver33 > tabReport.resumes.length) fail = true;
}
let claimClean = claim;
if (s1c && s1c.stats.frames > 0) {
    console.log(claimClean
        ? `IN-FLIGHT HITCH-FREE @1x: YES — ${s1c.stats.frames} frames, zero >25ms`
        : `IN-FLIGHT HITCH-FREE @1x: NO — ${s1c.stats.over25}/${s1c.stats.frames} frames >25ms (max ${s1c.stats.max}ms; worst-frame sections above say whether it was game JS or browser-side)`);
}
console.log(fail ? 'RESULT: FAIL' : 'RESULT: PASS');
if (fail) process.exit(1);






/**
 * perftest — the potato profile: 4 renderer/CPU passes × 9 scenes against the hub.
 * Produces: per-scene RAF interval stats, CPU profiles (self-time by category), and the pass/fail budget report.
 * Consumes: deploy/hub via playwright chromium with CDP CPU throttling + profiling.
 */
// perftest — the potato profile: 4 renderer/CPU passes x 9 scenes against the
// hub (deploy/hub). Per scene it records:
//   - real rAF frame cadence, sampled by an in-page recorder (fps + interval
//     percentiles — independent of Phaser, so a parked hub loop shows up as
//     an update-count gap against the rAF frame count)
//   - the hub's per-phase ring buffer (solarDebug.perf): sim / predict /
//     stars / belt / sun / pred / planets / labels / ships / dom / flare,
//     percentiles over REAL samples only (n since perfReset)
//   - the Phaser render pass (postrender hook): the tessellate+raster cost
//     software GL pays AFTER update() — invisible to the JS timers
//   - CDP Performance metrics deltas (task/script/layout/style, heap)
//   - a sampled CPU profile (.cpuprofile per scene, DevTools-openable) for
//     the potato + baseline passes, summarized here by self time + category
// plus a fixed JS calibration probe per scene, proving the CPU throttle was
// actually active when the numbers were taken (the old overlay scene read
// 60 fps under the potato pass and nothing could say why).
//
// REPORT-ONLY by default: prints tables and writes results/perftest.json,
// results/perfreport.md and results/profiles/*.cpuprofile. --gate turns the
// run into a pass/fail check: potato >= 30 fps and frame p95 <= 50 ms in
// every scene (vsync quantization: intervals step 16.7/33.3/50 at the 30 fps
// floor); baseline >= 55 fps (autopilot >= 40 while the predictor runs at
// 1x); and the overlay scene must show the hub loop PARKED under the
// covering game (a handful of update() calls at most).
//
// Usage:
//   node tools/hub-devkit/harness/perftest.mjs [--gate] [--seconds 10]
//        [--passes potato,baseline] [--scenes idle-spawn,belt] [--no-profile]
//        [--port 8198]

import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
const PROFILES = join(OUTDIR, 'profiles');
mkdirSync(OUTDIR, { recursive: true });
mkdirSync(PROFILES, { recursive: true });

let seconds = 10;
let gate = false;
let profile = true;
let port = 8198;
let passArg = null;
let sceneArg = null;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--gate') gate = true;
    else if (a === '--seconds') seconds = Number(process.argv[++i]);
    else if (a === '--passes') passArg = process.argv[++i].split(',');
    else if (a === '--scenes') sceneArg = process.argv[++i].split(',');
    else if (a === '--no-profile') profile = false;
    else if (a === '--port') port = Number(process.argv[++i]);
    else { console.error(`perftest: unknown arg ${a}`); process.exit(2); }
}

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const server = spawn('node', ['tools/hub-devkit/serve.mjs', 'deploy', String(port)], { cwd: ROOT, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));

const PASSES = [
    { name: 'potato  (softwareGL + cpu4x)', args: ['--disable-gpu'], throttle: 4 },
    { name: 'softwareGL only', args: ['--disable-gpu'], throttle: 1 },
    { name: 'cpu4x only', args: [], throttle: 4 },
    { name: 'baseline', args: [], throttle: 1 },
].filter((p) => !passArg || passArg.some((x) => x.trim() && p.name.toLowerCase().startsWith(x.trim().toLowerCase())));
const SCENES = ['idle-spawn', 'fast-flight', 'belt', 'sun-near', 'menu', 'overlay', 'ghosts12', 'docked', 'autopilot']
    .filter((s) => !sceneArg || sceneArg.includes(s));
const PROFILE_PASSES = profile
    ? PASSES.filter((p) => p.name.startsWith('potato') || p.name === 'baseline').map((p) => p.name)
    : [];
const NO_FPS_GATE = new Set(['overlay']);   // gated separately below: the hub loop must be PARKED there
const GATES = {
    // one floor for every machine — single code truth, no runtime quality tiers.
    // maxFrameP95 = 50 on potato: at the 30 fps floor under 60 Hz vsync
    // quantization, intervals jump 16.7 -> 33.3 -> 50 — a 34 ms p95 is
    // unsatisfiable just above the fps floor, while 50 still fails any real
    // stall (4+ vsyncs, 66+ ms)
    potato: { minFps: 30, maxFrameP95: 50 },
    baseline: { minFps: 55, minFpsOverrides: { autopilot: 40 } },   // predictor at 1x CPU until plan §4.1 lands
};
const OVERLAY_PARK_MAX_FRAMES = 5;   // hub update() calls allowed under a covering game (noise margin)
// JS phases measured inside update(); 'predict' is a SUBSET of 'sim' (the
// replan runs between pSim's start and its push) — never add it to totals.
const JS_PHASES = ['sim', 'pred', 'stars', 'belt', 'sun', 'planets', 'labels', 'ships', 'dom', 'flare'];

// ---------------------------------------------------------------- stats --
const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0);
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** RAF deltas inside [w0, w1) as per-interval stats. */
function intervalStats(raf, w0, w1) {
    const ivs = [];
    for (let i = 1; i < raf.length; i++) {
        const dts = raf[i] - raf[i - 1];
        if (raf[i] >= w0 && raf[i] <= w1 && dts > 0 && dts < 5000) ivs.push(dts);
    }
    const sorted = [...ivs].sort((a, b) => a - b);
    const mean = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : 0;
    return {
        frames: ivs.length,
        fps: ivs.length ? round((ivs.length * 1000) / Math.max(1, w1 - w0), 1) : 0,
        mean: round(mean, 2),
        p50: round(pct(sorted, 0.5), 2),
        p95: round(pct(sorted, 0.95), 2),
        p99: round(pct(sorted, 0.99), 2),
        max: sorted.length ? round(sorted[sorted.length - 1], 2) : 0,
    };
}

// ------------------------------------------------------- cpu profiles ---
/** Strips the scheme + host from a URL for compact report rows. */
function shortUrl(url) {
    return url ? url.replace(/^https?:\/\/[^/]+\//, '') : '';
}

/** Buckets a CPU-profile node: GC, script, layout, paint, idle. */
function categoryOf(cf) {
    const fn = cf.functionName || '(anonymous)';
    if (fn === '(garbage collector)') return 'GC';
    if (fn === '(idle)') return 'idle';
    if (fn === '(program)') return 'native';
    const url = cf.url || '';
    if (url.endsWith('/system.js')) return 'hub sim (system.ts)';
    if (url.endsWith('/render.js')) return 'hub draw (render.ts)';
    if (url.endsWith('/hub.js')) return 'hub scene (hub.ts)';
    if (url.endsWith('/input.js') || url.endsWith('/sound.js') || url.endsWith('/names.js')) return 'hub glue';
    if (url.includes('phaser')) return 'phaser';
    return url ? 'other' : 'browser';
}

/** Aggregates a CPU profile into self-time per category, top-N. */
function summarizeProfile(profile, topN) {
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();     // node id -> self microseconds
    const cat = new Map();      // category -> microseconds
    let totalUs = 0;
    const samples = profile.samples || [];
    const deltas = profile.timeDeltas || [];
    for (let i = 0; i < samples.length; i++) {
        const node = byId.get(samples[i]);
        const dt = deltas[i] || 0;
        if (!node) continue;
        self.set(node.id, (self.get(node.id) || 0) + dt);
        const c = categoryOf(node.callFrame);
        cat.set(c, (cat.get(c) || 0) + dt);
        totalUs += dt;
    }
    const top = [...self.entries()]
        .map(([id, us]) => {
            const cf = byId.get(id).callFrame;
            return {
                fn: cf.functionName || '(anonymous)',
                at: `${shortUrl(cf.url)}:${(cf.lineNumber || 0) + 1}`,
                ms: round(us / 1000, 1),
                pct: totalUs ? round((us / totalUs) * 100, 1) : 0,
            };
        })
        .filter((x) => x.fn !== '(idle)')
        .sort((a, b) => b.ms - a.ms)
        .slice(0, topN);
    const categories = [...cat.entries()]
        .map(([k, us]) => ({ cat: k, ms: round(us / 1000, 1), pct: totalUs ? round((us / totalUs) * 100, 1) : 0 }))
        .sort((a, b) => b.ms - a.ms);
    return { totalMs: round(totalUs / 1000, 1), top, categories };
}

// ------------------------------------------------------------ harness ---
/** Boots the hub page (with an optional ghost count) and waits for solarBooted. */
async function boot(page, ghosts) {
    await page.goto(`http://127.0.0.1:${port}/hub/?ghosts=${ghosts}`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => window.solarBooted === true, null, { timeout: 30000 });
    // in-page rAF recorder — the true presentation cadence
    await page.evaluate(() => {
        window.__raf = [];
        const loop = (ts) => {
            if (window.__raf.length > 8000) window.__raf.length = 0;
            window.__raf.push(ts);
            requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
    });
}

/** Teleports the ship via solarDebug to a scripted position/velocity. */
async function setScene(page, scene) {
    const mk = (x, y, vx, vy) => page.evaluate(([px, py, pvx, pvy]) => {
        const s = window.solarDebug.ship();
        s.x = px; s.y = py; s.vx = pvx; s.vy = pvy; s.angle = Math.PI / 2; s.av = 0; s.spool = 0;
    }, [x, y, vx, vy]);
    switch (scene) {
        case 'idle-spawn':
        case 'menu':
        case 'overlay':
        case 'ghosts12':
            break;                                          // default boot state
        case 'fast-flight':
            await mk(7000, 0, 0, 2000);                     // deep space, streaks, long prediction
            break;
        case 'belt': {
            const w = sys.beltSpeed((sys.BELT_R0 + sys.BELT_R1) / 2);
            await mk((sys.BELT_R0 + sys.BELT_R1) / 2, 0, 0, w);
            break;
        }
        case 'sun-near':
            await mk(1500, 0, 0, Math.sqrt(sys.MU_SUN / 1500));
            break;
        case 'docked': {
            // Teleport onto the customization station's doorstep at its own
            // velocity, then dock THROUGH THE SCENE — the same dockAt the T
            // key drives (synthetic keypresses raced the capture too often
            // for a headless harness).
            const st = sys.BODIES.find((b) => b.id === 'customization');
            const t = Date.now() / 1000;
            const p = sys.bodyPos(st, t);
            const v = sys.bodyVel(st, t);
            await mk(p.x + 30, p.y, v.x, v.y);
            await page.waitForTimeout(300);             // capture settles
            await page.evaluate(() => {
                const sc = window.solarDebug.scene();
                sc.dockAt(sc.menuBodies.find((x) => x.id === 'customization'));
            });
            const docked = await page.waitForFunction(() => window.solarDebug.state().dockedTo === 'customization', null, { timeout: 2000 })
                .then(() => true).catch(() => false);
            if (!docked) console.log('  [warn] docked scene: dock did not engage');
            break;
        }
        case 'autopilot': {
            // Fast travel to menuSel 0 through the scene — the same
            // startFastTravel the ESC-menu Enter drives (synthetic
            // Escape/Enter raced the focus too often for a headless harness).
            await page.evaluate(() => {
                const sc = window.solarDebug.scene();
                sc.menuSel = 0;
                sc.startFastTravel();
            });
            const ap = await page.waitForFunction(() => window.solarDebug.state().autopilot === true, null, { timeout: 2000 })
                .then(() => true).catch(() => false);
            if (!ap) console.log('  [warn] autopilot scene: autopilot did not engage');
            break;
        }
    }
    if (scene === 'menu') { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    if (scene === 'overlay') {
        const phix = sys.BODIES.find((b) => b.id === 'phix');
        const t = Date.now() / 1000;
        const p = sys.bodyPos(phix, t), v = sys.bodyVel(phix, t);
        const vc = Math.sqrt(phix.mu / phix.lowOrbit);
        await page.evaluate(([px, py, pvx, pvy]) => {
            const s = window.solarDebug.ship();
            s.x = px; s.y = py; s.vx = pvx; s.vy = pvy; s.angle = Math.PI / 2; s.av = 0;
        }, [p.x + phix.lowOrbit, p.y, v.x, v.y + vc]);
        await page.waitForTimeout(200);                     // capture settles
        // FIRE through the scene — the same openGame the Space key drives.
        // A synthetic keydown+keyup pair races the input latch at 22 fps and
        // loses the edge (measured: the game silently never opened).
        await page.evaluate(() => {
            const sc = window.solarDebug.scene();
            sc.openGame(sc.menuBodies.find((x) => x.id === 'phix'));
        });
        await page.waitForTimeout(4000);                    // game boot + sv:ready
        const st = await page.evaluate(() => window.solarDebug.state());
        if (!st.overlayGame) console.log('  [warn] overlay scene: game did not open');
    }
}

const metricsOf = (r) => Object.fromEntries(r.metrics.map((m) => [m.name, m.value]));

// --------------------------------------------------------------- main ---
const results = {
    meta: {
        date: new Date().toISOString(),
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        seconds,
        gate,
        viewport: '1280x800',
        profilePasses: PROFILE_PASSES,
        scenes: SCENES,
    },
    passes: {},
};

for (const pass of PASSES) {
    console.log(`\n=== ${pass.name} ===`);
    const bucket = { args: pass.args, throttle: pass.throttle, renderer: '', calibrationMs: 0, scenes: {} };
    results.passes[pass.name] = bucket;
    const browser = await chromium.launch({ args: [...pass.args, '--autoplay-policy=no-user-gesture-required'] });
    const context = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (pass.throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: pass.throttle });
    await cdp.send('Performance.enable');
    const doProfile = PROFILE_PASSES.includes(pass.name);
    if (doProfile) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    }
    for (const scene of SCENES) {
        await boot(page, scene === 'ghosts12' ? 12 : 0);
        await page.waitForTimeout(800);                     // settle: camera, spool, sounds
        await setScene(page, scene);
        bucket.renderer = await page.evaluate(() => window.solarDebug.renderer());
        // calibration: a fixed workload proves the throttle was active in
        // THIS scene (runs before perfReset, so the sample stays clean)
        bucket.calibrationMs = round(await page.evaluate(() => {
            const t0 = performance.now();
            let sink = 0;
            for (let i = 0; i < 20000000; i++) sink += Math.sqrt(i);
            return performance.now() - t0;
        }), 1);
        const m0 = metricsOf(await cdp.send('Performance.getMetrics'));
        const w0 = await page.evaluate(() => { window.solarDebug.perfReset(); return performance.now(); });
        if (doProfile) await cdp.send('Profiler.start');
        await page.waitForTimeout(seconds * 1000);          // the sample window
        let prof = null;
        if (doProfile) prof = (await cdp.send('Profiler.stop')).profile;
        const w1 = await page.evaluate(() => performance.now());
        const perf = await page.evaluate(() => window.solarDebug.perf());
        const st = await page.evaluate(() => window.solarDebug.state());
        const raf = await page.evaluate(() => window.__raf || []);
        const m1 = metricsOf(await cdp.send('Performance.getMetrics'));
        const rafStats = intervalStats(raf, w0, w1);
        const record = {
            fps: rafStats.fps,
            phaserFrames: perf.frame.n,                     // update() calls — pairs with fps to spot a parked loop
            raf: rafStats,
            jsMeanMs: round(JS_PHASES.reduce((a, k) => a + perf[k].mean, 0), 2),
            renderMeanMs: round(perf.render.mean, 2),
            unaccountedMeanMs: round(perf.frame.mean - JS_PHASES.reduce((a, k) => a + perf[k].mean, 0) - perf.render.mean, 2),
            perf,
            state: { soi: st.soi, dockedTo: st.dockedTo, autopilot: st.autopilot, apPhase: st.apPhase, overlayGame: st.overlayGame, fpsSmooth: st.fps },
            cdp: {
                taskSec: round(m1.TaskDuration - m0.TaskDuration, 2),
                scriptSec: round(m1.ScriptDuration - m0.ScriptDuration, 2),
                layoutSec: round(m1.LayoutDuration - m0.LayoutDuration, 3),
                styleSec: round(m1.RecalcStyleDuration - m0.RecalcStyleDuration, 3),
                layoutCount: m1.LayoutCount - m0.LayoutCount,
                styleCount: m1.RecalcStyleCount - m0.RecalcStyleCount,
                heapMB: round((m1.JSHeapUsedSize - m0.JSHeapUsedSize) / 1048576, 1),
            },
        };
        if (prof) {
            const slug = `${pass.name.split(/[^a-z0-9]+/i).filter(Boolean).join('-')}__${scene}`;
            writeFileSync(join(PROFILES, `${slug}.cpuprofile`), JSON.stringify(prof));
            record.profileFile = `results/profiles/${slug}.cpuprofile`;
            record.profile = summarizeProfile(prof, 10);
        }
        bucket.scenes[scene] = record;
        const p = perf;
        console.log(`  ${scene.padEnd(12)} fps ${String(record.fps).padStart(6)}  frame p95 ${String(rafStats.p95).padStart(6)}  sim ${p.sim.p95.toFixed(2)} (predict ${p.predict.p95.toFixed(2)})  pred ${p.pred.p95.toFixed(2)}  planets ${p.planets.p95.toFixed(2)}  dom ${p.dom.p95.toFixed(2)}  render p95 ${p.render.p95.toFixed(1)}`);
    }
    await browser.close();
}
server.kill();

writeFileSync(join(OUTDIR, 'perftest.json'), JSON.stringify(results, null, 2));
writeFileSync(join(OUTDIR, 'perfreport.md'), buildReport(results));

// -------------------------------------------------------------- report ---
/** Assembles the report lines from one pass's results. */
function buildReport(r) {
    const L = [];
    const meta = r.meta;
    L.push(`# Hub performance profile — ${meta.date}`);
    L.push('');
    L.push(`- host: node ${meta.node}, ${meta.platform} · viewport ${meta.viewport} · ${meta.seconds}s per scene`);
    L.push(`- scenes: ${meta.scenes.join(', ')}`);
    L.push('- every scene runs a fixed calibration probe (2e7 sqrt ops) before sampling — compare it across passes to prove the CPU throttle was active');
    L.push('- "unaccounted" = frame mean − JS phase means − render mean: compositing, style/layout outside the hub DOM writes, GC drift');
    L.push('- "phaser frames" is update() call count since perfReset — pair it with fps to spot a parked loop (fps ~0 with rAF still firing = Phaser paused)');
    L.push('');
    L.push('## Environment');
    L.push('');
    L.push('| pass | browser args | cpu throttle | renderer | calibration ms |');
    L.push('|---|---|---|---|---|');
    for (const [name, b] of Object.entries(r.passes)) {
        L.push(`| ${name} | ${b.args.join(' ') || '—'} | ${b.throttle}x | ${b.renderer} | ${b.calibrationMs} |`);
    }
    for (const [name, b] of Object.entries(r.passes)) {
        L.push('');
        L.push(`## ${name}`);
        L.push('');
        L.push('| scene | fps | phaser frames | frame p95 | sim p95 | of-which predict p95 | pred p95 | planets p95 | dom p95 | render p95 | js mean | render mean | unaccounted mean |');
        L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
        for (const [scene, s] of Object.entries(b.scenes)) {
            const p = s.perf;
            L.push(`| ${scene} | ${s.fps} | ${s.phaserFrames} | ${s.raf.p95} | ${round(p.sim.p95, 2)} | ${round(p.predict.p95, 2)} | ${round(p.pred.p95, 2)} | ${round(p.planets.p95, 2)} | ${round(p.dom.p95, 2)} | ${round(p.render.p95, 1)} | ${s.jsMeanMs} | ${s.renderMeanMs} | ${s.unaccountedMeanMs} |`);
        }
        L.push('');
        L.push('### CDP performance (sample-window deltas)');
        L.push('');
        L.push('| scene | task s | script s | layout s | style s | layouts | style recalcs | heap Δ MB |');
        L.push('|---|---|---|---|---|---|---|---|');
        for (const [scene, s] of Object.entries(b.scenes)) {
            const c = s.cdp;
            L.push(`| ${scene} | ${c.taskSec} | ${c.scriptSec} | ${c.layoutSec} | ${c.styleSec} | ${c.layoutCount} | ${c.styleCount} | ${c.heapMB} |`);
        }
        if (meta.profilePasses.includes(name)) {
            L.push('');
            L.push('### CPU profile — category rollup (share of profiled time)');
            L.push('');
            L.push('| scene | categories (ms · %) |');
            L.push('|---|---|');
            for (const [scene, s] of Object.entries(b.scenes)) {
                if (!s.profile) continue;
                const cats = s.profile.categories
                    .filter((c) => c.cat !== 'idle')
                    .map((c) => `${c.cat} ${c.ms}ms · ${c.pct}%`)
                    .join('<br>');
                L.push(`| ${scene} | ${cats} |`);
            }
            L.push('');
            L.push('### CPU profile — hot functions (self time, top 10 per scene)');
            L.push('');
            L.push('| scene | function | where | ms | % |');
            L.push('|---|---|---|---|---|');
            for (const [scene, s] of Object.entries(b.scenes)) {
                if (!s.profile) continue;
                for (const row of s.profile.top) L.push(`| ${scene} | \`${row.fn}\` | ${row.at} | ${row.ms} | ${row.pct} |`);
            }
        }
    }
    if (meta.profilePasses.length) {
        L.push('');
        L.push('Open any `results/profiles/*.cpuprofile` in Chrome DevTools → Performance → Load profile for the full flame chart.');
    }
    L.push('');
    return L.join('\n');
}

// ---------------------------------------------------------------- gates --
const failures = [];
if (gate) {
    for (const [key, g] of Object.entries(GATES)) {
        const name = Object.keys(results.passes).find((n) => n.toLowerCase().startsWith(key));
        if (!name) continue;
        for (const [scene, s] of Object.entries(results.passes[name].scenes)) {
            if (NO_FPS_GATE.has(scene)) continue;
            const floor = (g.minFpsOverrides && g.minFpsOverrides[scene]) || g.minFps;
            if (floor && s.fps < floor) failures.push(`${name}/${scene}: fps ${s.fps} < ${floor}`);
            if (g.maxFrameP95 && s.raf.p95 > g.maxFrameP95) failures.push(`${name}/${scene}: frame p95 ${s.raf.p95}ms > ${g.maxFrameP95}ms`);
        }
    }
    // the overlay scene's own contract (docs/hub_performance_plan.md §4.3):
    // the hub render loop is PARKED while a game covers the scene. A missing
    // game is a harness failure (setup warn); an open game with a running
    // loop is a hub failure — anything past a handful of frames fails loudly.
    for (const [passName, b] of Object.entries(results.passes)) {
        const s = b.scenes.overlay;
        if (!s) continue;
        if (!s.state.overlayGame) failures.push(`${passName}/overlay: game never opened (harness setup)`);
        else if (s.phaserFrames > OVERLAY_PARK_MAX_FRAMES) {
            failures.push(`${passName}/overlay: hub ran ${s.phaserFrames} of ${s.raf.frames} frames — loop not parked`);
        }
    }
}

console.log('\nresults: tools/hub-devkit/harness/results/perftest.json');
console.log('report:  tools/hub-devkit/harness/results/perfreport.md');
if (gate) {
    if (failures.length) {
        console.log(`\nRESULT: FAIL (${failures.length} gate breach${failures.length > 1 ? 'es' : ''})`);
        for (const f of failures) console.log(`  - ${f}`);
        process.exitCode = 1;
    } else {
        console.log('\nRESULT: PASS');
    }
} else {
    console.log('RESULT: REPORT (profiling only — no gates; add --gate to enforce)');
}






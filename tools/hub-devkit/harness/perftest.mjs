// perftest — the potato profile: 4 renderer/CPU passes x 7 scenes, per-phase
// frame timings from the hub's own ring buffer (solarDebug.perf). REPORT-ONLY:
// prints the table + writes results/perftest.json, gates nothing yet.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
mkdirSync(OUTDIR, { recursive: true });
const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const PORT = 8198;
const server = spawn('node', ['tools/hub-devkit/serve.mjs', 'deploy', String(PORT)], { cwd: ROOT, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));

const PASSES = [
    { name: 'potato  (softwareGL + cpu4x)', args: ['--disable-gpu'], throttle: 4 },
    { name: 'softwareGL only', args: ['--disable-gpu'], throttle: 1 },
    { name: 'cpu4x only', args: [], throttle: 4 },
    { name: 'baseline', args: [], throttle: 1 },
];
const SCENES = ['idle-spawn', 'fast-flight', 'belt', 'sun-near', 'menu', 'overlay', 'ghosts12'];

async function boot(page, ghosts) {
    await page.goto(`http://127.0.0.1:${PORT}/hub/?ghosts=${ghosts}`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction('window.solarBooted === true', null, { timeout: 30000 });
}

async function setScene(page, scene) {
    const M = sys.BODIES.find((b) => b.id === 'pointdefense');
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
        await page.keyboard.press('Space');                 // FIRE: overlay opens + boots
        await page.waitForTimeout(4000);                    // game boot + sv:ready
    }
}

const results = {};
for (const pass of PASSES) {
    results[pass.name] = {};
    const browser = await chromium.launch({
        args: [...pass.args, '--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    if (pass.throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: pass.throttle });
    for (const scene of SCENES) {
        await boot(page, scene === 'ghosts12' ? 12 : 0);
        await page.waitForTimeout(800);                     // settle: camera, spool, sounds
        await setScene(page, scene);
        await page.evaluate(() => window.solarDebug.perfReset());
        await page.waitForTimeout(10000);                   // 10 s sample
        const perf = await page.evaluate(() => window.solarDebug.perf());
        const fps = await page.evaluate(() => window.solarDebug.state().fps);
        results[pass.name][scene] = { fps, perf };
        console.log(`[${pass.name}] ${scene}: fps ${fps}, sim p99 ${perf.sim.p99.toFixed(3)}, world-ish p95 stars ${perf.stars.p95.toFixed(2)} belt ${perf.belt.p95.toFixed(2)} bodies ${perf.bodies.p95.toFixed(2)} sun ${perf.sun.p95.toFixed(2)} dom ${perf.dom.p95.toFixed(2)} flare ${perf.flare.p95.toFixed(2)}`);
    }
    await browser.close();
}
server.kill();
writeFileSync(join(OUTDIR, 'perftest.json'), JSON.stringify(results, null, 2));
console.log(`\nresults: tools/hub-devkit/results/perftest.json`);
console.log('RESULT: REPORT (profiling only — no gates this round)');

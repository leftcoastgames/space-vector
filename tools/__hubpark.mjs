// __hubpark — one-shot probe: does game.loop.sleep() actually stop the hub's
// update loop in Phaser 4? Drives openGame/hideOverlay/endGame directly and
// counts update() pushes + rAF ticks around each transition.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';

const server = spawn('node', ['tools/hub-devkit/serve.mjs', 'deploy', '8198'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const browser = await chromium.launch({ args: ['--disable-gpu', '--autoplay-policy=no-user-gesture-required'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
await page.goto('http://127.0.0.1:8198/hub/', { waitUntil: 'load', timeout: 30000 });
await page.waitForFunction('window.solarBooted === true', null, { timeout: 30000 });
await page.evaluate(() => {
    window.__raf = 0;
    const loop = () => { window.__raf++; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
});
const step = async (label, fn, ms) => {
    const before = await page.evaluate(() => ({ n: window.solarDebug.perf().frame.n, raf: window.__raf, loop: !!window.solarDebug.scene().game.loop, sleep: typeof window.solarDebug.scene().game.loop?.sleep, wake: typeof window.solarDebug.scene().game.loop?.wake }));
    await fn();
    await page.waitForTimeout(ms);
    const after = await page.evaluate(() => ({ n: window.solarDebug.perf().frame.n, raf: window.__raf, overlay: document.getElementById('hub-overlay').classList.contains('open') }));
    console.log(`${label}: dUpdate=${after.n - before.n} dRaf=${after.raf - before.raf} overlay=${after.overlay} loop=${before.loop} sleep=${before.sleep} wake=${before.wake}`);
};
await step('idle     ', async () => {}, 1200);
await step('openGame', () => page.evaluate(() => window.solarDebug.scene().openGame(window.solarDebug.scene().menuBodies.find((b) => b.id === 'phix'))), 2500);
await step('parked?  ', async () => {}, 1200);
await step('hideOver', () => page.evaluate(() => window.solarDebug.scene().hideOverlay()), 1200);
await step('unparked?', async () => {}, 1200);
await browser.close();
server.kill();

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8147', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8147/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
const probe = await page.evaluate(() => {
    const t = window.__rg.scene.terrain;
    const out = {};
    for (const x of [8190, 8200, 8205, 8206, 8210]) {
        out['y' + x] = t.surfaceYAt(x);
    }
    out.winX0 = t.winX0;
    out.strata8205 = t.surfaceHeightAt ? 'n/a' : 'n/a';
    return out;
});
console.log(JSON.stringify(probe));
const after = await page.evaluate(() => {
    const s = window.__rg.scene, L = s.lander;
    L.x = 8205.7; L.y = s.terrain.surfaceYAt(8205 | 0) - 31; L.vx = 0; L.vy = 0; L.angle = 0;
    return { y: L.y, t: typeof L.y, win: s.terrain.winX0 };
});
console.log('after teleport:', JSON.stringify(after));
await page.waitForTimeout(1200);
const st2 = await page.evaluate(() => {
    const L = window.__rg.scene.lander;
    return { y: L.y === undefined ? 'UNDEF' : (+L.y).toFixed(1), t: typeof L.y,
        onG: L.onGround, anchored: L.anchored, x: +L.x.toFixed(0), win: window.__rg.scene.terrain.winX0 };
});
console.log('after 1.2s:', JSON.stringify(st2));
await browser.close();

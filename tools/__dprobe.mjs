import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8132', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' }).on('error', () => {});
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8132/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 }).catch(() => console.log('no PLAYING'));
await page.evaluate(() => { const s = window.__rg.scene, L = s.lander; L.x = 300; L.y = s.terrain.surfaceYAt(300) - 20; L.vx = 0; L.vy = 0; L.angle = 0; });
for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(500);
    const st = await page.evaluate(() => {
        const s = window.__rg.scene, L = s.lander;
        return {
            onG: L.onGround, vx: +L.vx.toFixed(2), vy: +L.vy.toFixed(2), ang: +L.angle.toFixed(3),
            settled: L.settled(), eng: !!s.drill.engaged, depT: +s.drill.deployT.toFixed(2),
            rate: s.drill.rate, cargo: +L.cargoKg.toFixed(2), y: +L.y.toFixed(1),
            surf: +s.terrain.surfaceYAt(300).toFixed(1),
        };
    });
    console.log(JSON.stringify(st));
}
await browser.close();

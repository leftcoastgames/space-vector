import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8135', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8135/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
await page.keyboard.press('Enter');
await page.waitForTimeout(800);
await page.mouse.click(450, 450);
await page.waitForTimeout(600);
console.log('post-reissue gs:', await page.evaluate(() => window.__rg.state().gameState));
const clat = await page.evaluate(() => {
    const c = window.__rg.deposits(5000, 20000).find((d) => d.type === 'CLATHRATE');
    if (!c) return null;
    const s = window.__rg.scene, L = s.lander;
    L.x = c.cx; L.y = s.terrain.surfaceYAt(c.cx | 0) - 18; L.vx = 0; L.vy = 0; L.angle = 0;
    return { id: c.id, x: c.cx, y: s.terrain.surfaceYAt(c.cx | 0) - 18 };
});
console.log('claim', JSON.stringify(clat));
const pin = setInterval(() => {
    page.evaluate(({ x, y }) => {
        const L = window.__rg.scene.lander;
        if (!L || L.dead) return;
        L.x = x; L.y = y; L.vx = 0; L.vy = 0; L.angle = 0;
    }, clat).catch(() => {});
}, 120);
for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(1500);
    const st = await page.evaluate((id) => {
        const s = window.__rg.state(), d = window.__rg.drill();
        const run = window.__rg.scene.run;
        const stt = run.depositState.get(id);
        const all = window.__rg.deposits(5000, 20000);
        return { gs: s.gameState, eng: d.engaged, heat: d.heat,
            stored: stt ? `mass=${stt.massKg.toFixed(1)} exp=${stt.exposedAtS} disc=${stt.discovered}` : 'ABSENT',
            inRange: all.some((dd) => dd.id === id), n: all.length };
    }, clat.id);
    console.log(JSON.stringify(st));
    if (st.gs !== 'PLAYING') break;
}
clearInterval(pin);
await browser.close();

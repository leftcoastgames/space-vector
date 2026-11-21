import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8148', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8148/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
await page.keyboard.press('Enter');
await page.waitForTimeout(800);
await page.mouse.click(450, 450);
await page.waitForTimeout(600);
const clat = await page.evaluate(() => {
    const c = window.__rg.deposits(5000, 20000).find((d) => d.type === 'CLATHRATE');
    const s = window.__rg.scene, L = s.lander;
    L.x = c.cx; L.y = s.terrain.surfaceYAt(c.cx | 0) - 31; L.vx = 0; L.vy = 0; L.angle = 0;
    return { id: c.id, x: c.cx };
});
console.log('claim', JSON.stringify(clat));
const pin = setInterval(() => {
    page.evaluate(({ x, y }) => {
        const L = window.__rg.scene.lander;
        if (!L || L.dead) return;
        L.x = x; L.y = y; L.vx = 0; L.vy = 0; L.angle = 0;
    }, clat).catch(() => {});
}, 60);
let bad = false;
for (let i = 0; i < 30 && !bad; i++) {
    await page.waitForTimeout(150);
    const st = await page.evaluate((id) => {
        const L = window.__rg.scene.lander;
        const bad = !Number.isFinite(L.x + L.y + L.vx + L.vy + L.angle + L.angularVel);
        return { bad, gs: window.__rg.state().gameState, eng: window.__rg.drill().engaged,
            x: L.x, y: L.y, vx: L.vx, vy: L.vy, ang: L.angle, av: L.angularVel,
            onG: L.onGround, comp0: L.legs[0].comp, comp1: L.legs[1].comp };
    }, clat.id);
    if (st.bad || i % 3 === 0) console.log(JSON.stringify(st));
    if (st.bad) bad = true;
}
clearInterval(pin);
await browser.close();

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8151', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8151/regolith/index.html');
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
    const y = s.terrain.surfaceYAt(c.cx | 0) - 31;
    L.x = c.cx; L.y = y; L.vx = 0; L.vy = 0; L.angle = 0;
    return { id: c.id, x: c.cx, y };
});
console.log('claim', JSON.stringify(clat));
const pin = setInterval(() => {
    page.evaluate(({ x, y }) => {
        const L = window.__rg.scene.lander;
        if (!L || L.dead) return;
        L.x = x; L.y = y; L.vx = 0; L.vy = 0; L.angle = 0;
    }, clat).catch(() => {});
}, 60);
for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(1000);
    const st = await page.evaluate((id) => {
        const s = window.__rg.scene, L = s.lander;
        return { gs: s.gameState, anchored: L.anchored, eng: !!s.drill.engaged, heat: +s.drill.heat.toFixed(1),
            onG: L.onGround, contacts: L.legs.map((l) => l.contact),
            vx: +L.vx.toFixed(1), vy: +L.vy.toFixed(1), y: +L.y.toFixed(1), x: +L.x.toFixed(0),
            stored: (() => { const v = s.run.depositState.get(id); return v ? v.massKg.toFixed(0) : 'ABSENT'; })() };
    }, clat.id);
    console.log(JSON.stringify(st));
    if (st.gs !== 'PLAYING') break;
}
clearInterval(pin);
await browser.close();

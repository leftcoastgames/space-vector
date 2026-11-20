import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8133', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8133/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
const clat = await page.evaluate(() => {
    const c = window.__rg.deposits(5000, 20000).find((d) => d.type === 'CLATHRATE');
    const s = window.__rg.scene, L = s.lander;
    L.x = c.cx; L.y = s.terrain.surfaceYAt(c.cx | 0) - 18; L.vx = 0; L.vy = 0; L.angle = 0;
    return { id: c.id, x: c.cx, y: s.terrain.surfaceYAt(c.cx | 0) - 18, base: c.baseKg };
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
        const all = window.__rg.deposits(5000, 20000);
        const c = all.find((dd) => dd.id === id);
        return { gs: s.gameState, eng: d.engaged, heat: d.heat, cargo: s.lander ? s.lander.cargoKg : null,
            lx: s.lander ? s.lander.x : null, claim: c ? `${c.massKg}/${c.baseKg} dead=${c.dead}` : 'ABSENT', n: all.length };
    }, clat.id);
    console.log(JSON.stringify(st));
    if (st.gs !== 'PLAYING') break;
}
clearInterval(pin);
await browser.close();

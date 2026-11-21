import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8149', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8149/regolith/index.html');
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
    return { id: c.id, x: c.cx, y: s.terrain.surfaceYAt(c.cx | 0) - 31 };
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
        const t = s.terrain;
        const cL = t.surfaceYAt((L.x - 20) | 0), cR = t.surfaceYAt((L.x + 20) | 0);
        const supportY = (cL + cR) / 2;
        const targetY = supportY - 33;
        const slopeAngle = Math.atan2(cR - cL, 40);
        const settledNow = L.settled();
        return { gs: s.gameState, eng: !!s.drill.engaged, anchored: L.anchored,
            onG: L.onGround, both: L.legs.every((l) => l.contact),
            vx: +L.vx.toFixed(1), vy: +L.vy.toFixed(1),
            dy: +(L.y - targetY).toFixed(1), dAng: +((L.angleNorm(L.angle) - slopeAngle) * 57.3).toFixed(1),
            ang: +(L.angle * 57.3).toFixed(1), slope: +(slopeAngle * 57.3).toFixed(1), x: +L.x.toFixed(0) };
    }, clat.id);
    console.log(JSON.stringify(st));
    if (st.gs !== 'PLAYING') break;
}
clearInterval(pin);
await browser.close();

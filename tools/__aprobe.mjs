import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8142', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
page.on('pageerror', (e) => console.log('PAGEERR', e.message));
await page.goto('http://127.0.0.1:8142/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
const ov = await page.evaluate(() => {
    const d = window.__rg.deposits().find((dd) => dd.id === 'ov0');
    const s = window.__rg.scene, L = s.lander;
    L.x = d.cx; L.y = s.terrain.surfaceYAt(d.cx | 0) - 20; L.vx = 0; L.vy = 0; L.angle = 0;
    return { id: d.id, cx: d.cx };
});
console.log('ov0 @', JSON.stringify(ov));
for (let i = 0; i < 7; i++) {
    await page.waitForTimeout(500);
    const st = await page.evaluate((id) => {
        const s = window.__rg.scene, L = s.lander;
        return { onG: L.onGround, vx: +L.vx.toFixed(1), vy: +L.vy.toFixed(1), ang: +(L.angle * 57.3).toFixed(1),
            anchored: L.anchored, settleT: +(L.settleT || 0).toFixed(2), eng: !!s.drill.engaged,
            contacts: L.legs.map(l => l.contact), y: +L.y.toFixed(1), x: +L.x.toFixed(1) };
    }, ov.id);
    console.log(JSON.stringify(st));
    if (st.anchored && st.eng) break;
}
await browser.close();

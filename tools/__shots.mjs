// __shots.mjs — close-up screenshots: station bakes (items 1/2), the comet
// kit (item 5), and the trimmed menu (item 4)
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const server = spawn('node', ['tools/hub-devkit/serve.mjs', 'deploy', '8198'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));
const sys = await import('file://' + join(process.cwd(), 'deploy/hub/system.js'));
const browser = await chromium.launch({ args: ['--disable-gpu'] });
const page = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
await page.goto('http://127.0.0.1:8198/hub/', { waitUntil: 'load', timeout: 30000 });
await page.waitForFunction('window.solarBooted === true', null, { timeout: 30000 });
const shot = (name) => page.screenshot({ path: join('tools', 'hub-devkit', 'harness', 'shots', `fix-${name}.png`) });
const teleport = (x, y) => page.evaluate(([px, py]) => {
    const s = window.solarDebug.ship();
    s.x = px; s.y = py; s.vx = 0; s.vy = 0; s.av = 0; s.spool = 0;
}, [x, y]);
const placeNear = async (b, off, t) => {
    const p = sys.bodyPos(b, t);
    await teleport(p.x + off, p.y + off * 0.3);
};
// 1. customization station close-up (two lock angles via a reload-free wait)
await placeNear(sys.BODIES.find((b) => b.id === 'customization'), 60, Date.now() / 1000);
await page.waitForTimeout(800);
await shot('fix-station-custom');
// 2. numero close-up
await placeNear(sys.BODIES.find((b) => b.id === 'numero'), 70, Date.now() / 1000);
await page.waitForTimeout(800);
await shot('fix-station-numero');
// 3. the comet: sit sun-side of it so head + tail stretch across the frame
{
    const t = Date.now() / 1000;
    const c = sys.cometPos(t);
    const d = Math.hypot(c.x, c.y) || 1;
    await teleport(c.x - (c.x / d) * 420, c.y - (c.y / d) * 420);
    await page.waitForTimeout(800);
    await shot('fix-comet');
}
// 4. the menu without estimates
await page.evaluate(() => window.solarDebug.scene().toggleMenu());
await page.waitForTimeout(400);
await shot('fix-menu');
await browser.close();
server.kill();

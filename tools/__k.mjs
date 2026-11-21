import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
const server = spawn('python3', ['-m', 'http.server', '8144', '--bind', '127.0.0.1'], { cwd: process.cwd() + '/..', stdio: 'ignore' });
process.on('exit', () => server.kill());
await new Promise(r => setTimeout(r, 900));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
await page.goto('http://127.0.0.1:8144/regolith/index.html');
await page.waitForTimeout(1400);
await page.mouse.click(450, 450);
await page.waitForFunction('window.__rg && window.__rg.state().gameState === "PLAYING"', null, { timeout: 6000 });
const ks = await page.evaluate(() => {
    const L = window.__rg.scene.lander;
    return { has: 'anchored' in L, keys: Object.keys(L).filter((k) => /anch|settle|drill|burial/i.test(k)) };
});
console.log(JSON.stringify(ks));
await browser.close();

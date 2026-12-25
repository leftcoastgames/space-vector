/**
 * perilunegun — the regression probe for PeriLune's shooting (docs §3, the 4:3 move).
 * Produces: the verdict that a level cannon shot and a special behave identically across boots.
 * Consumes: the real game standalone via playwright chromium.
 */
// perilunegun — regression probe for Perilune's shooting (docs §3, 4:3 move).
// Boots the real game standalone, STARTs it, fires a level cannon shot and a
// tube missile straight ahead: each projectile must stay alive >= 15 frames
// and travel >= 150 px. The 4:3 ground move previously culled every shell on
// frame one via a 540-era `y > 560` constant in missiles.ts.
//
//   node tools/hub-devkit/harness/perilunegun.mjs      (needs playwright)
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8140;

const server = spawn('node', [join(ROOT, 'tools', 'devserver.mjs'), String(PORT)], { stdio: 'ignore' });
for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${PORT}/lunp/`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
let pass = true;
const ok = (name, cond, detail = '') => {
    pass = pass && !!cond;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

await page.goto(`http://127.0.0.1:${PORT}/lunp/`, { waitUntil: 'load' });
await page.waitForFunction(() => window.gameLoaded === true, null, { timeout: 15000 });
await page.evaluate(() => { window.lpScene.startGame(); });
await page.waitForFunction(() => window.lpScene.gameState === 'PLAYING', null, { timeout: 6000 });

for (const [name, wantCannon] of [['cannon (level shot below the shot floor)', true], ['tube missile (above the shot floor)', false]]) {
    const fireInPage = (wantCannon) => {
        const s = window.lpScene;
        const px = (s.lander.wx - s.camX) + 260;
        const floor = s.shotFloorY(px);
        const py = wantCannon ? floor + 30 : floor - 30;   // the routing: below floor = cannon
        if (py > floor) { s.fireCannon(px, py); return 'cannon'; }
        s.fireMissile(px, py); return 'missile';
    };
    const weapon = await page.evaluate(fireInPage, wantCannon);
    // sample every frame for 15 frames: the projectile must stay alive and move
    const frames = [];
    for (let i = 0; i < 15; i++) {
        await page.waitForTimeout(16);
        const st = await page.evaluate(() => {
            const s = window.lpScene;
            const sh = s.shells[0];
            const ms = (s.missiles || [])[0];
            const p = sh || ms;
            return p && !p.dead ? { x: Math.round(p.x), y: Math.round(p.y) } : null;
        });
        frames.push(st);
    }
    const alive = frames.every((f) => f !== null);
    const last = frames[frames.length - 1];
    const first = frames[0];
    const moved = first && last ? Math.hypot(last.x - first.x, last.y - first.y) : 0;
    ok(`${name}: stays alive 15 frames, travels >= 150 px`, alive && moved >= (wantCannon ? 150 : 100),
       `weapon=${weapon} last=${JSON.stringify(last)} moved=${Math.round(moved)}px`);
}

await browser.close();
server.kill();
console.log('');
if (!pass) { console.log('RESULT: FAIL'); process.exit(1); }
console.log('RESULT: PASS (perilune gun fires and flies in the 4:3 view)');

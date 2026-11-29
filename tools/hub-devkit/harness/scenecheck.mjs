#!/usr/bin/env node
// scenecheck — headless visual probe for the hub scene (phase 1 gate aid).
// Boots the real page under a static server, teleports the ship beside
// platinumbelt at matched speed, presses P (ping) and SPACE (interact
// prompt), and asserts the DOM responses. Saves a screenshot for the
// operator's eyeball.
//
//   node tools/hub-devkit/harness/scenecheck.mjs
//
// Exit 0 only when every check passes. Requires playwright (devDependency).

import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const PORT = 8123;
const BASE = `http://127.0.0.1:${PORT}`;

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const { bodyPos, bodyVel } = sys;

mkdirSync(join(TOOLDIR, 'shots'), { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: join(ROOT, 'deploy'), stdio: 'ignore',
});
await new Promise((r) => setTimeout(r, 900));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e?.message || e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let pass = true;
const ok = (name, cond, detail = '') => {
    pass = pass && !!cond;
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

try {
    await page.goto(`${BASE}/hub/?ghosts=3`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction('window.solarBooted === true', null, { timeout: 20000 });
    ok('hub boots', true);

    // teleport beside platinumbelt and station-keep: this deep in the well
    // gravity is ~330 px/s^2, so a real pilot throttles to hold position —
    // the probe does the same with a 40 ms hover lock
    const t = Date.now() / 1000;
    const b = sys.BODIES.find((x) => x.id === 'platinumbelt');
    const p = bodyPos(b, t);
    const v = bodyVel(b, t);
    await page.evaluate(([x, y, vx, vy]) => {
        const s = window.solarDebug.ship();
        s.x = x; s.y = y; s.vx = vx; s.vy = vy; s.angle = Math.PI / 2; s.av = 0;
        window.__hover = setInterval(() => {
            s.x = x; s.y = y; s.vx = vx; s.vy = vy;
        }, 40);
    }, [p.x, p.y + b.r + 8, v.x, v.y]);
    await page.waitForTimeout(700);
    const st = await page.evaluate(() => window.solarDebug.state());
    ok('ship inside platinumbelt SOI', st.soi === 'platinumbelt', `soi=${st.soi}`);
    ok('speed matched for the prompt', st.speed < 60, `${Math.round(st.speed)} px/s`);

    // the interact prompt must be showing
    await page.waitForTimeout(400);
    const promptShown = await page.evaluate(() => {
        const el = document.getElementById('hub-prompt');
        return !!el && el.classList.contains('show') && el.textContent.includes('PLATINUM BELT');
    });
    ok('interact prompt shows the planet', promptShown);

    // radar ping: sweep + highlight, no errors
    await page.keyboard.press('p');
    await page.waitForTimeout(1600);
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-scenecheck.png') });
    const st2 = await page.evaluate(() => window.solarDebug.state());
    ok('still flying, zero page errors after ping', errors.length === 0 && st2.fps > 20, `fps=${st2.fps}`);

    // dock: still hovering, matched, inside the dock band — the 1 s hold docks
    await page.waitForTimeout(1600);
    const st3 = await page.evaluate(() => window.solarDebug.state());
    ok('docks when held matched', st3.dockedTo === 'platinumbelt', `dockedTo=${st3.dockedTo}`);
    await page.evaluate(() => clearInterval(window.__hover));
    await page.screenshot({ path: join(TOOLDIR, 'shots', 'hub-scenecheck-docked.png') });
} catch (e) {
    pass = false;
    console.log('  FAIL  harness — ' + String(e?.message || e));
}

await browser.close();
server.kill();
console.log('');
if (!pass || errors.length) {
    console.log('RESULT: FAIL');
    if (errors.length) console.log(errors.slice(0, 6).join('\n'));
    process.exit(1);
}
console.log('RESULT: PASS (scene probe: SOI, prompt, ping, dock)');

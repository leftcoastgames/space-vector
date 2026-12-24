#!/usr/bin/env node
/**
 * a11ygate — the accessibility gate (#11): axe-core over every deployed page.
 * Produces: an axe verdict per page (hub, list, the six games) and a strict pass/fail — zero serious/critical violations, no viewport zoom lock, every page booted.
 * Consumes: deploy/ (run `npm run build` first), tools/games.mjs + tools/routes.mjs (the URL table), tools/node_modules' axe-core + playwright, hub-devkit/serve.mjs (the production-shaped server).
 */
//   node tools/a11ygate.mjs          # serve deploy/, axe every page, gate
// The gates are ABSOLUTE (no baseline): pages must boot under the production
// CSP, the viewport meta must never lock zoom, and axe must report no
// serious/critical violations. Desktop pass only (the DOM is identical to
// mobile; axe is slow). Mirrors tools/webcheck.mjs's proven serve/boot
// pattern — that harness verified the pages clean first; this one keeps
// them clean in `npm run check`.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from './games.mjs';
import { loadRoutes } from './routes.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const DEPLOY = join(ROOT, 'deploy');
const AXE = join(TOOLDIR, 'node_modules', 'axe-core', 'axe.min.js');
const PORT = 8143;
const BOOT_MS = 30000;

if (!existsSync(DEPLOY)) { console.error('a11ygate: deploy/ missing — run npm run build first'); process.exit(1); }
if (!existsSync(AXE)) { console.error('a11ygate: axe-core missing — run npm ci --prefix tools'); process.exit(1); }

// the URL table, exactly webcheck's local shape: hub under /hub/, games at
// their hubPaths, the plain site at /site/
const routes = await loadRoutes(DEPLOY);
const TARGETS = [
    { id: 'hub', url: '/hub/', booted: 'solarBooted' },
    { id: 'list', url: '/site/', booted: null },
    ...GAMES.filter((g) => g.dir !== 'hub').map((g) => ({
        id: g.dir,
        url: Object.entries(routes).find(([, dir]) => dir === g.remote)?.[0] ?? `/${g.remote}/`,
        booted: 'gameLoaded',
    })),
];

// ---- serve deploy/ (the production-shaped server the devkit uses) ----------
const server = spawn(process.execPath, [join(TOOLDIR, 'hub-devkit', 'serve.mjs'), DEPLOY, String(PORT)], { stdio: 'ignore' });
const BASE = `http://127.0.0.1:${PORT}`;
let up = false;
for (let i = 0; i < 50 && !up; i++) {
    try { const r = await fetch(BASE + '/hub/'); if (r.ok) up = true; } catch { /* not up yet */ }
    if (!up) await new Promise((r) => setTimeout(r, 100));
}
if (!up) { console.error('a11ygate: dev server never came up'); server.kill(); process.exit(1); }

// ---- axe every page (desktop: the DOM is identical to mobile) ---------------
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1350, height: 940 } });
const findings = [];
for (const tgt of TARGETS) {
    const page = await context.newPage();
    let booted = false;
    let axe = null;
    try {
        await page.goto(BASE + tgt.url, { waitUntil: 'load', timeout: 45000 });
        // CSP stays ENFORCED (the dev server sends the production CSP), so
        // the boot wait polls with page.evaluate — never waitForFunction
        const deadline = Date.now() + (tgt.booted ? BOOT_MS : 3000);
        while (Date.now() < deadline && !booted) {
            booted = await page.evaluate((flag) => (flag
                ? (window.gameLoaded === true || window.solarBooted === true)
                : document.readyState === 'complete'), tgt.booted ?? '');
            if (!booted) await page.waitForTimeout(200);
        }
        await page.waitForTimeout(1500);   // settle: late DOM lands
        await page.addScriptTag({ path: AXE });
        const res = await page.evaluate(() => axe.run(document, { resultTypes: ['violations'] }));
        axe = res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help.slice(0, 70) }));
    } catch (e) {
        findings.push(`${tgt.id}: harness error — ${String(e?.message || e).slice(0, 120)}`);
    }
    const viewport = await page.evaluate(() => document.querySelector('meta[name="viewport"]')?.content ?? null).catch(() => null);
    const zoomLocked = !!(viewport || '').match(/user-scalable=no|maximum-scale=/);
    if (tgt.booted && !booted) findings.push(`${tgt.id}: page never booted`);
    if (zoomLocked) findings.push(`${tgt.id}: viewport zoom locked`);
    for (const v of axe || []) {
        if (['critical', 'serious'].includes(v.impact)) findings.push(`${tgt.id}: axe ${v.impact} ${v.id} ×${v.nodes} — ${v.help}`);
    }
    console.log(`${tgt.id.padEnd(14)} boot=${String(booted).padEnd(5)} zoom-lock=${String(zoomLocked).padEnd(5)} axe=${axe ? axe.length : '?'} violations`);
    for (const v of axe || []) console.log(`    ${v.impact || '?'}: ${v.id} ×${v.nodes} — ${v.help}`);
    await page.close();
}
await browser.close();
server.kill();

// ---- the gate ---------------------------------------------------------------
console.log(`\n== a11ygate :: ${TARGETS.length} pages ==`);
if (findings.length) {
    console.log('GATE FINDINGS:');
    for (const f of findings) console.log('  ' + f);
    console.log('RESULT: FAIL');
    process.exit(1);
}
console.log('RESULT: PASS — zero serious/critical axe violations, zoom unlocked, every page booted');

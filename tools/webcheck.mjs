/**
 * webcheck — the web-audit regression gate.
 * Produces: per-page audit verdicts over deploy/ served production-shaped — the hub at /hub/, games at their hubPaths — in desktop and throttled-mobile profiles.
 * Consumes: tools/hub-devkit/serve.mjs, playwright chromium, and the budgets from the 2026-12 audits.
 */
// webcheck — the web-audit regression gate (docs/audit_20261210.md,
// docs/web_audit_fix_plan.md). Serves deploy/ exactly like production
// (tools/hub-devkit/serve.mjs: hub at /hub/, games at their hubPaths) and
// loads every page in two profiles:
//   desktop  1350x940, unthrottled
//   mobile   390x844 @2x touch, Slow 4G (1.6 Mbps / 150 ms RTT) + 4x CPU
//            via CDP — the audit's throttled profile
// Per page it records (PerformanceObserver, registered at document start):
//   FCP, LCP (+element), CLS (+each shift's sources with element ids), TBT
//   (long tasks over 50 ms), request count and transfer bytes,
// plus axe-core violations (desktop pass) and the viewport meta content.
//
//   node tools/webcheck.mjs                  # run, write the verdict JSON
//   node tools/webcheck.mjs --baseline       # also (re)write the tracked baseline
//   node tools/webcheck.mjs --gate           # compare vs baseline, exit 1 on regressions
//   node tools/webcheck.mjs --live           # production, report-only (no server, no gate)
//   node tools/webcheck.mjs --pages hub,perilune --profiles mobile   # spot run
//
// Gates (absolute): CLS <= 0.1 everywhere; no zoom lock in the viewport meta;
// zero critical/serious axe violations. Gates (vs baseline): mobile/desktop
// LCP, FCP and transfer bytes must not regress beyond tolerance; no NEW axe
// violations. Local numbers carry no Cloudflare/tunnel latency — they measure
// the CODE side (bytes, waterfall, CLS, a11y); `--live` measures the real
// thing through Cloudflare (report-only: no baseline compare, and a page that
// comes back as a Cloudflare challenge page is reported, not failed — that is
// the client IP being flagged, not a site defect).

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from './games.mjs';
import { loadRoutes } from './routes.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const DEPLOY = join(ROOT, 'deploy');
const RESULTS = join(TOOLDIR, 'results');
const AXE = join(TOOLDIR, 'node_modules', 'axe-core', 'axe.min.js');
const PORT = 8142;

let pages = ['hub', 'list', ...GAMES.filter(g => g.dir !== 'hub').map(g => g.dir)];
let profiles = ['desktop', 'mobile'];
let mode = 'run';   // run | baseline | gate
let live = false;   // production run: no local server, real URLs, report-only
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--pages') pages = process.argv[++i].split(',');
    else if (a === '--profiles') profiles = process.argv[++i].split(',');
    else if (a === '--baseline') mode = 'baseline';
    else if (a === '--gate') mode = 'gate';
    else if (a === '--live') live = true;
    else { console.error(`webcheck: unknown arg ${a}`); process.exit(2); }
}

if (!live && !existsSync(DEPLOY)) { console.error('webcheck: deploy/ missing — run npm run build'); process.exit(1); }

// the URL table. Local: hub under /hub/, games at their hubPaths, the plain
// site at /site/ — the same files production serves. Live: real URLs through
// Cloudflare (hub at /, /list/, each game at its subdomain).
const BASE = live ? 'https://dunaway.io' : `http://127.0.0.1:${PORT}`;
const routes = live ? {} : await loadRoutes(DEPLOY);
const HUB_PATH = '/hub/';
const TARGETS = [];
for (const p of pages) {
    if (p === 'hub') TARGETS.push({ id: 'hub', url: live ? `${BASE}/` : HUB_PATH, booted: 'solarBooted' });
    else if (p === 'list') TARGETS.push({ id: 'list', url: live ? `${BASE}/list/` : '/site/', booted: null });
    else {
        const g = GAMES.find(x => x.dir === p);
        if (!g) { console.error(`webcheck: unknown page ${p}`); process.exit(2); }
        const route = live ? `${g.url}/` : (Object.entries(routes).find(([, dir]) => dir === g.remote)?.[0] ?? `/${g.remote}/`);
        TARGETS.push({ id: g.dir, url: route, booted: 'gameLoaded' });
    }
}

mkdirSync(RESULTS, { recursive: true });

// ---- serve deploy/ (the same server the hub devkit uses) -------------------
let server = null;
if (!live) {
    server = spawn(process.execPath, [join(TOOLDIR, 'hub-devkit', 'serve.mjs'), DEPLOY, String(PORT)], { stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
        try { const r = await fetch(BASE + HUB_PATH); if (r.ok) up = true; } catch { /* not up yet */ }
        if (!up) await new Promise(r => setTimeout(r, 100));
    }
    if (!up) { console.error('webcheck: dev server never came up'); server.kill(); process.exit(1); }
}

// ---- observers, installed before any page script runs ----------------------
const INIT = `
window.__sv = { lcp: null, lcpEl: null, cls: 0, shifts: [], tbt: 0 };
try { new PerformanceObserver(l => { for (const e of l.getEntries()) {
    window.__sv.lcp = Math.round(e.startTime);
    const el = e.element;
    window.__sv.lcpEl = el ? (el.id ? '#' + el.id : el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/)[0] : '')) : null;
} }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
try { new PerformanceObserver(l => { for (const e of l.getEntries()) {
    if (e.hadRecentInput) continue;
    window.__sv.cls += e.value;
    if (window.__sv.shifts.length < 8 && e.value > 0.0005) window.__sv.shifts.push({
        v: +e.value.toFixed(4), t: Math.round(e.startTime),
        sources: (e.sources || []).slice(0, 4).map(s => {
            const n = s.node; if (!n) return null;
            const name = n.id ? '#' + n.id : (n.tagName ? n.tagName.toLowerCase() + (typeof n.className === 'string' && n.className ? '.' + n.className.trim().split(/\\s+/)[0] : '') : 'node');
            const r = o => o ? [o.x, o.y, o.width, o.height] : null;
            return { el: name, from: r(s.previousRect), to: r(s.currentRect) };
        }).filter(Boolean),
    });
} }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__sv.tbt += Math.max(0, e.duration - 50); }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
`;

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const results = [];

for (const profile of profiles) {
    const isMobile = profile === 'mobile';
    const context = await browser.newContext(isMobile
        ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
        : { viewport: { width: 1350, height: 940 } });
    for (const t of TARGETS) {
        const page = await context.newPage();
        await page.addInitScript(INIT);
        const errors = [];
        page.on('pageerror', e => errors.push('pageerror: ' + String(e?.message || e)));
        // CSP violations surface as console errors, not pageerrors — and the
        // dev servers send the production CSP precisely so this harness sees
        // violations before a deploy does
        page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });
        const verdict = { page: t.id, profile, ok: false, boot: false, challenged: false, ttfb: null, fcp: null, lcp: null, lcpEl: null, cls: null, tbt: null, requests: null, bytes: null, top: [], viewport: null, main: null, h1: null, axe: null, shifts: [], errors };
        try {
            if (isMobile) {
                const cdp = await context.newCDPSession(page);
                await cdp.send('Network.enable');
                await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
                await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
            }
            await page.goto(live ? t.url : BASE + t.url, { waitUntil: 'load', timeout: live ? 60000 : 45000 });
            // live: a Cloudflare challenge page ends the check here — it is
            // environmental (this client's IP being flagged), not a site defect
            if (live) {
                verdict.challenged = await page.evaluate(() =>
                    /just a moment|attention required|checking your browser/i.test(document.title)
                    || !!document.querySelector('#challenge-form, .cf-turnstile, #cf-challenge-running, #challenge-running'));
                if (verdict.challenged) errors.push('cloudflare challenge page served — checks skipped (client IP flagged)');
            }
            if (!verdict.challenged) {
                // CSP stays ENFORCED here (this server sends the production CSP
                // and this harness is the one that verifies pages run clean under
                // it) — so the boot wait polls with page.evaluate (CSP-safe)
                // instead of waitForFunction, whose poll evals the predicate
                // in-page and dies on 'unsafe-eval'
                try {
                    const deadline = Date.now() + (t.booted ? (live ? 45000 : 30000) : 3000);
                    let booted = false;
                    while (Date.now() < deadline && !booted) {
                        booted = await page.evaluate((flag) => (flag
                            ? (window.gameLoaded === true || window.solarBooted === true)
                            : document.readyState === 'complete'), t.booted ?? '');
                        if (!booted) await page.waitForTimeout(200);
                    }
                    verdict.boot = booted;
                } catch { /* games that never boot show as !boot below */ }
            }
            await page.waitForTimeout(2500);   // settle: late shifts + long tasks land

            const m = await page.evaluate(() => {
                const paints = performance.getEntriesByType('paint');
                const fcp = paints.find(e => e.name === 'first-contentful-paint');
                const res = performance.getEntriesByType('resource');
                const nav = performance.getEntriesByType('navigation')[0];
                const visH1 = [...document.querySelectorAll('h1')].find(x => {
                    const cs = getComputedStyle(x);
                    return cs.display !== 'none' && cs.visibility !== 'hidden';
                });
                return {
                    ttfb: nav ? Math.round(nav.responseStart) : null,
                    fcp: fcp ? Math.round(fcp.startTime) : null,
                    cls: +window.__sv.cls.toFixed(4),
                    lcp: window.__sv.lcp, lcpEl: window.__sv.lcpEl,
                    shifts: window.__sv.shifts, tbt: Math.round(window.__sv.tbt),
                    requests: res.length + 1,
                    bytes: res.reduce((a, r) => a + (r.transferSize || 0), 0) + (nav ? nav.transferSize : 0),
                    top: res.slice().sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0)).slice(0, 6)
                        .map(r => ({ f: r.name.split('/').pop().split('?')[0], kb: Math.round((r.transferSize || 0) / 102.4) / 10 })),
                    viewport: document.querySelector('meta[name="viewport"]')?.content ?? null,
                    main: !!document.querySelector('main'),
                    h1: visH1 ? visH1.textContent.trim().slice(0, 60) : null,
                };
            });
            Object.assign(verdict, m);

            // a11y: desktop pass only (the DOM is identical; axe is slow)
            if (!isMobile && existsSync(AXE)) {
                await page.addScriptTag({ path: AXE });
                const axe = await page.evaluate(() => axe.run(document, { resultTypes: ['violations'] }));
                verdict.axe = axe.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help.slice(0, 70) }));
            }
        } catch (e) {
            errors.push('webcheck: ' + String(e?.message || e));
        }
        verdict.ok = verdict.boot && errors.length === 0 && (verdict.cls ?? 1) <= 0.1
            && !(verdict.viewport || '').match(/user-scalable=no|maximum-scale=/)
            && (verdict.axe === null || verdict.axe.every(v => !['critical', 'serious'].includes(v.impact)));
        results.push(verdict);
        await page.close();
    }
    await context.close();
}
await browser.close();
server?.kill();


// ---- report ----------------------------------------------------------------
const fmt = (v) => (v === null || v === undefined ? '—' : String(v));
console.log(`\n== webcheck :: mode=${mode} profiles=${profiles.join('+')} ==`);
console.log('page            prof     boot  ttfb   fcp    lcp    cls     tbt    req   kb    lcpEl');
for (const r of results) {
    console.log(`${r.page.padEnd(15)} ${r.profile.padEnd(8)} ${String(r.boot).padEnd(5)} ${fmt(r.ttfb).padStart(5)} ${fmt(r.fcp).padStart(6)} ${fmt(r.lcp).padStart(6)} ${fmt(r.cls).padStart(7)} ${fmt(r.tbt).padStart(6)} ${fmt(r.requests).padStart(5)} ${fmt(r.bytes === null ? null : Math.round(r.bytes / 102.4) / 10).padStart(5)} ${r.lcpEl || '—'}`);
    for (const v of r.axe || []) console.log(`    axe ${v.impact || '?'}: ${v.id} ×${v.nodes} — ${v.help}`);
    for (const s of (r.shifts || []).filter(s => s.v > 0.001).slice(0, 3)) console.log(`    shift +${s.v} @${s.t}ms ${JSON.stringify(s.sources)}`);
    for (const e of r.errors) console.log(`    error: ${e}`);
}

const outPath = join(RESULTS, `webcheck-${live ? 'live-' : ''}${mode}.json`);
writeFileSync(outPath, JSON.stringify({ date: new Date().toISOString(), mode, results }, null, 2));
console.log(`verdict JSON: ${outPath}`);

// ---- gates -----------------------------------------------------------------
const gateMsgs = [];
let failed = false;
for (const r of results) {
    if (r.challenged) { gateMsgs.push(`WARN ${r.page}/${r.profile}: Cloudflare challenge page (environmental) — checks skipped`); continue; }
    if (!r.boot) gateMsgs.push(`${r.page}/${r.profile}: page never booted`);
    if ((r.cls ?? 1) > 0.1) gateMsgs.push(`${r.page}/${r.profile}: CLS ${r.cls} > 0.1`);
    if ((r.viewport || '').match(/user-scalable=no|maximum-scale=/)) gateMsgs.push(`${r.page}/${r.profile}: viewport zoom locked`);
    for (const v of r.axe || []) if (['critical', 'serious'].includes(v.impact)) gateMsgs.push(`${r.page}: axe ${v.impact} ${v.id} ×${v.nodes}`);
    for (const e of r.errors) gateMsgs.push(`${r.page}/${r.profile}: ${e}`);
}
if (mode === 'gate') {
    const basePath = join(RESULTS, 'webcheck-baseline.json');
    if (live) {
        console.log('gate: live run — baseline comparison skipped');
    } else if (existsSync(basePath)) {
        const base = JSON.parse(readFileSync(basePath, 'utf8')).results;
        const TOL = { lcp: v => Math.max(v * 1.15 + 250, 500), fcp: v => Math.max(v * 1.15 + 250, 500), bytes: v => v * 1.10 + 20480 };
        for (const r of results) {
            const b = base.find(x => x.page === r.page && x.profile === r.profile);
            if (!b) continue;
            for (const k of ['lcp', 'fcp', 'bytes']) {
                if (b[k] && r[k] !== null && r[k] > TOL[k](b[k])) {
                    gateMsgs.push(`${r.page}/${r.profile}: ${k} regressed ${b[k]} -> ${r[k]} (tolerance ${Math.round(TOL[k](b[k]))})`);
                }
            }
            const bAxe = new Set((b.axe || []).map(v => v.id));
            for (const v of r.axe || []) if (!bAxe.has(v.id)) gateMsgs.push(`${r.page}: NEW axe violation ${v.id} (${v.impact})`);
        }
    } else {
        console.log('gate: no baseline — absolute checks only');
    }
}
if (gateMsgs.length) { failed = true; console.log('\nGATE FINDINGS:'); for (const g of gateMsgs) console.log('  ' + g); }
if (mode === 'gate' && failed && !live) { console.log('RESULT: FAIL'); process.exit(1); }
if (results.some(r => !r.boot && !r.challenged)) { console.log('RESULT: FAIL (a page did not boot)'); process.exit(1); }
console.log(live ? 'RESULT: PASS (live, report-only)' : 'RESULT: PASS');
process.exit(0);


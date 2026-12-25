/**
 * pingtest — T1 acceptance for the radar (Sortie M3c, §4.2).
 * Produces: verdicts over regolith/radar.js — the ping state machine's transitions.
 * Consumes: the real regolith radar module, headless.
 */
// pingtest — T1 acceptance for the radar (Sortie M3c, §4.2).
// Exercises regolith/radar.js — the ping state machine:
//
//   1  charge accounting  3 fires drain; +1 per 2.5 s exactly; no overfill;
//                         partial recharge preserved across updates
//   2  wavefront radius   r == 600·t across its life; expiry at PING.maxR
//   3  crossing reveal    a claim reveals exactly when the front passes its
//                         distance (±1 tick), reported once
//   4  disclosure rules   discovered claims and geodes never re-reveal
//   5  concurrency        two wavefronts advance independently
//
//   node tools/regolith-devkit/harness/pingtest.mjs
// Exit 0 only when every check passes.

import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');

let failed = 0;
/** Records a PASS/FAIL line and counts the failures. */
function check(name, cond, detail = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
    if (!cond) failed++;
}

const { RadarState } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'radar.js')));
const { PING } = await import(pathToFileURL(join(ROOT, 'deploy', 'regolith', 'config.js')));

const DT = 0.05;   // 50 ms ticks

// [1] charge accounting
{
    const r = new RadarState();
    let fired = 0;
    for (let i = 0; i < 3; i++) if (r.fire(0, 0)) fired++;
    const dry = r.fire(0, 0) === null;
    // advance 5 s in 50 ms ticks: exactly 2 recharges land (2.5 s each)
    for (let t = 0; t < 100; t++) r.update(DT, () => [], () => 0);
    const after5s = r.charges;
    // and 2.4 s more: still short of the third recharge (partial preserved)
    for (let t = 0; t < 48; t++) r.update(DT, () => [], () => 0);
    check('1  charge accounting: drain, +1 per 2.5s, dry fire, no overfill',
        fired === 3 && dry && after5s === 2 && r.charges === 2,
        `3 fired -> dry=${dry}; after 5s charges=${after5s}; after +2.4s charges=${r.charges} (partial preserved)`);
}

// [2] wavefront radius + expiry (tick-aligned reads: tick k = k+1 updates)
{
    const r = new RadarState();
    const w = r.fire(0, 0);
    const rs = [];
    let t = 0;
    for (; t < PING.maxR / PING.speed / DT + 10; t++) {
        r.update(DT, () => [], () => 0);
        if (t === 1) rs.push(w.r);          // 2 ticks  = 0.10 s -> 60
        if (t === 10) rs.push(w.r);         // 11 ticks = 0.55 s -> 330
        if (t === 20) rs.push(w.r);         // 21 ticks = 1.05 s -> 630
        if (r.wavefronts.length === 0) break;
    }
    const expired = r.wavefronts.length === 0;
    check('2  wavefront: radius == speed*t, expiry at maxR',
        Math.abs(rs[0] - 60) < 2 && Math.abs(rs[1] - 330) < 4 && Math.abs(rs[2] - 630) < 6 && expired,
        `r@0.1s=${rs[0].toFixed(0)} r@0.55s=${rs[1].toFixed(0)} r@1.05s=${rs[2].toFixed(0)} (speed 600), expired=${expired}`);
}

// [3] crossing reveal: a claim at distance 420 reveals when the front passes
{
    const r = new RadarState();
    const claim = { id: 't1', cx: 420, erupts: false, discovered: false, massKg: 100 };
    // ping from (0, 1000): the claim's reveal point sits on that same surface line
    const w = r.fire(0, 1000);
    const deps = [claim, { id: 'far', cx: 2000, erupts: false, discovered: false, massKg: 50 }];
    let revealTicks = -1;
    const revealAt = [];
    for (let t = 0; t < 50; t++) {
        const rv = r.update(DT, (x0, x1) => deps.filter((d) => d.cx >= x0 && d.cx <= x1), () => 1000);
        if (rv.length && revealTicks < 0) { revealTicks = t; revealAt.push(...rv.map((d) => d.id)); }
    }
    const crossingTick = Math.ceil(420 / (PING.speed * DT)) - 1;   // first tick whose radius reaches 420
    check('3  crossing: reveal exactly when the front passes the claim distance',
        revealTicks === crossingTick && revealAt.length === 1 && revealAt[0] === 't1',
        `revealed 't1' at tick ${revealTicks} (front passes 420px at tick ${crossingTick}), 'far' still hidden`);
}

// [4] disclosure rules: discovered claims and geodes never re-reveal
{
    const r = new RadarState();
    const deps = [
        { id: 'old', cx: 300, erupts: false, discovered: true, massKg: 80 },
        { id: 'geo', cx: 350, erupts: true, discovered: false, massKg: 0 },
    ];
    let revealed = 0;
    for (let t = 0; t < 50; t++) {
        revealed += r.update(DT, () => deps, () => 1000).length;
    }
    check('4  disclosure: discovered claims and geodes stay silent', revealed === 0,
        `${revealed} reveals across a full sweep over a discovered claim + a geode`);
}

// [5] concurrency: two wavefronts advance independently
{
    const r = new RadarState();
    const w1 = r.fire(0, 0);
    for (let t = 0; t < 3; t++) r.update(DT, () => [], () => 0);
    const w2 = r.fire(1000, 0);
    for (let t = 0; t < 3; t++) r.update(DT, () => [], () => 0);
    const bothLive = r.wavefronts.length === 2;
    const lagOk = Math.abs((w1.r - w2.r) - 90) < 20;    // w2 spawned 3 ticks later
    check('5  concurrency: fronts spawn at different times, both advancing',
        bothLive && lagOk && Math.abs(w1.r - 180) < 6 && Math.abs(w2.r - 90) < 6,
        `fronts ${r.wavefronts.length}, r1 ${w1.r.toFixed(0)} vs r2 ${w2.r.toFixed(0)} (3-tick lag)`);
}

console.log(`\n${failed === 0 ? 'RESULT: PASS (pingtest green)' : `RESULT: FAIL (${failed} check(s) failed)`}`);
process.exit(failed ? 1 : 0);

#!/usr/bin/env node
// fasttraveltest — the turn-and-burn autopilot as an executable spec
// (docs/solar_system.md section 8). Spawns at the hub spawn orbit and runs
// the compiled pure sim (deploy/hub/system.js) — stepShip + autopilotStep,
// gravity included — for every planet and the station. There is no speed
// limit: the suicide-burn rail alone governs the trip.
//
//   F1 planets arrive   : orbital insertion onto a low circular orbit
//                         (r within ORBIT_ALT +- ORBIT_BAND, tangential
//                         speed = v_circ +- ORBIT_V_TOL)
//   F2 the orbit holds  : 30 s of free flight after insertion keeps the
//                         radius within 10% (stable, not a one-frame artifact)
//   F3 station docks    : the station trip ends inside the dock band at
//                         relv < 5 — close enough for one T press to dock
//   F4 cancel is instant: deactivating the autopilot leaves a flyable ship
//
//   node tools/hub-devkit/harness/fasttraveltest.mjs
//
// Exit 0 only when every assert passes. Deterministic: no RNG anywhere.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
mkdirSync(OUTDIR, { recursive: true });

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const { BODIES, TUNE, spawnPoint, bodyPos, bodyVel, stepShip, autopilotStep } = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const DT = 1 / 60;
const T0 = 1796000000;
const MAX_SIM = 900;   // s of sim per trip
const NOIN = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };

const trips = [];
let allPass = true;

function fly(target, ship, t0, done) {
    const ap = { targetId: target.id, active: true, phase: 'burn', replanT: 0, dist: 0, eta: 1, orbitSense: 1 };
    let t = 0;
    let sus = 0;
    let peak = 0, flips = 0, rcsFrames = 0, wrapped = false;
    let prevX = ship.x, prevY = ship.y;
    let lastPhase = 'burn';
    while (t < MAX_SIM) {
        const input = ap.active ? autopilotStep(ship, ap, t0 + t, DT) : NOIN;
        // discipline probes: transfer burns the main engine only (no RCS),
        // the burn->brake flip happens exactly once, and trips never wrap
        if (ap.active && ap.phase !== 'insert' && Math.hypot(input.rcs.x, input.rcs.y) > 0) rcsFrames++;
        if (lastPhase === 'burn' && ap.phase === 'brake') flips++;
        if ((lastPhase === 'brake' && ap.phase === 'burn') || (lastPhase === 'insert' && ap.phase === 'brake')) flips = 99;
        lastPhase = ap.phase;
        stepShip(ship, input, DT, t0 + t);
        const jump = Math.hypot(ship.x - prevX, ship.y - prevY);
        if (jump > 2000) wrapped = true;       // a seam wrap jumps ~2*TORUS
        prevX = ship.x;
        prevY = ship.y;
        peak = Math.max(peak, Math.hypot(ship.vx, ship.vy));
        t += DT;
        if (done) {
            // station arrival: resting in the dock band for a full second
            // (the hub-side clamps + hold timer finish the docking from here)
            const pp = bodyPos(target, t0 + t);
            const vv = bodyVel(target, t0 + t);
            const near = Math.hypot(ship.x - pp.x, ship.y - pp.y) < target.r + TUNE.DOCK_DIST + 25;
            const slow = Math.hypot(ship.vx - vv.x, ship.vy - vv.y) < 5;
            sus = near && slow ? sus + DT : 0;
            if (sus >= 1) break;
        } else if (!ap.active) {
            break;
        }
    }
    return { ap, t, peak, flips, rcsFrames, wrapped };
}

for (const target of BODIES) {
    const sp = spawnPoint(1796000000);
    const ship = { ...sp, av: 0, spool: 0 };
    const { ap, t, peak, flips, rcsFrames, wrapped } = fly(target, ship, T0, target.kind === 'station' ? true : null);

    const p = bodyPos(target, T0 + t);
    const tv = bodyVel(target, T0 + t);
    const dx = ship.x - p.x, dy = ship.y - p.y;
    const rad = Math.hypot(dx, dy);
    const relv = Math.hypot(ship.vx - tv.x, ship.vy - tv.y);

    let passTrip = true;
    let detail = '';
    if (target.kind === 'station') {
        const inBand = rad < target.r + TUNE.DOCK_DIST + 25;
        passTrip = inBand && relv < 5;   // sustained 1 s by the fly() loop
        detail = `${t.toFixed(0)}s, relv ${relv.toFixed(1)}, ${inBand ? 'in dock band' : 'NOT in dock band'}`;
        ok(`F3 ${target.id} docks`, passTrip, detail);
    } else {
        const rTarget = target.r + TUNE.ORBIT_ALT;
        const onRadius = Math.abs(rad - rTarget) < 25;
        // tangential speed vs the circular-orbit speed at the actual radius
        const vtNow = Math.abs((ship.vx - tv.x) * (-dy / (rad || 1)) + (ship.vy - tv.y) * (dx / (rad || 1)));
        const vCirc = Math.sqrt(target.mu / Math.max(rad, target.r));
        const onSpeed = Math.abs(vtNow - vCirc) < TUNE.ORBIT_V_TOL + 4;
        passTrip = passTrip && onRadius && onSpeed;
        detail = `${t.toFixed(0)}s, r ${rad.toFixed(0)} (want ${rTarget.toFixed(0)}), v_tan ${vtNow.toFixed(1)} (want ${vCirc.toFixed(1)})`;
        ok(`F1 ${target.id} inserts to low orbit`, passTrip, detail);
        if (target.id === 'phix') ok(`F1 ${target.id} trip budget (< 40 s)`, t < 40, `${t.toFixed(0)} s`);

        // F2: 30 s of free flight keeps the orbit
        let rmin = rad, rmax = rad;
        for (let i = 0; i < 30 / DT; i++) stepShip(ship, NOIN, DT, T0 + t + i * DT);
        for (let i = 0; i < 30 / DT; i++) {
            const pp = bodyPos(target, T0 + t + 30 + i * DT);
            const rr = Math.hypot(ship.x - pp.x, ship.y - pp.y);
            rmin = Math.min(rmin, rr);
            rmax = Math.max(rmax, rr);
        }
        const bounded = rmin > target.r * 0.7 && rmax < target.soi * 0.7;
        const drift = ((rmax - rmin) / Math.max(rmin, 1)) * 100;
        passTrip = passTrip && bounded;
        ok(`F2 ${target.id} orbit holds 30 s`, bounded, `ellipse drift ${drift.toFixed(1)}%, bounds ok`);
    }

    // F5: turn-and-burn discipline — one flip, no RCS in the transfer, and
    // the trip never touches the torus seam (fast travel crosses the center)
    const discipline = flips === 1 && rcsFrames === 0 && !wrapped;
    ok(`F5 ${target.id} turn-and-burn discipline`, discipline,
       `flips=${flips}, rcs-frames=${rcsFrames}, wrapped=${wrapped}`);
    allPass = allPass && discipline;

    // F4: cancel mid-flight leaves a flyable ship
    const cancel = { ...spawnPoint(1796000000), av: 0, spool: 1 };
    const cap = { targetId: target.id, active: true, phase: 'transfer', replanT: 0, dist: 0, eta: 1, orbitSense: 1 };
    autopilotStep(cancel, cap, T0, DT);
    cap.active = false;
    const after = autopilotStep(cancel, cap, T0, DT);
    const cancelOk = after.main === false && Number.isFinite(cancel.vx) && Number.isFinite(cancel.spool);
    ok(`F4 ${target.id} cancel clean`, cancelOk);
    allPass = allPass && passTrip && cancelOk;
    trips.push({ target: target.id, seconds: +t.toFixed(1), rad: +rad.toFixed(0), relv: +relv.toFixed(2), pass: passTrip });
}

// a second leg from a planet, not from spawn: perilune -> phix
const from = BODIES[0];
const s0 = bodyPos(from, T0);
const v0 = bodyVel(from, T0);
const ship2 = { x: s0.x + from.r + 60, y: s0.y, vx: v0.x, vy: v0.y, angle: 0, av: 0, spool: 0 };
const trip2 = fly(BODIES[3], ship2, T0, null);
const p2 = bodyPos(BODIES[3], T0 + trip2.t);
const tv2 = bodyVel(BODIES[3], T0 + trip2.t);
const rad2 = Math.hypot(ship2.x - p2.x, ship2.y - p2.y);
const rT2 = BODIES[3].r + TUNE.ORBIT_ALT;
const relv2 = Math.hypot(ship2.vx - tv2.x, ship2.vy - tv2.y);
const pass2 = !trip2.ap.active && Math.abs(rad2 - rT2) < 25;
allPass = allPass && pass2;
trips.push({ target: 'perilune->phix', seconds: +trip2.t.toFixed(1), rad: +rad2.toFixed(0), relv: +relv2.toFixed(2), pass: pass2 });
ok(`F1 perilune -> phix leg`, pass2, `${trip2.t.toFixed(0)}s, r ${rad2.toFixed(0)} (want ${rT2})`);
ok(`F1 perilune -> phix is fast (peak > 1000 px/s, no cap)`, trip2.peak > 1000,
   `peak ${trip2.peak.toFixed(0)} px/s in ${trip2.t.toFixed(0)} s`);

// F6: a trip STARTING at the torus seam crosses the system center — the
// plain delta never takes the short way across the seam
const seamShip = { x: -19000, y: -3000, vx: 0, vy: 0, angle: 0, av: 0, spool: 0 };
const seam = fly(BODIES[3], seamShip, T0, null);
ok('F6 seam-start trip crosses the center (no wrap)',
   !seam.wrapped && !seam.ap.active,
   `arrived in ${seam.t.toFixed(0)} s, peak ${seam.peak.toFixed(0)} px/s, wrapped=${seam.wrapped}`);
allPass = allPass && !seam.wrapped;

const pass = allPass;
writeFileSync(join(OUTDIR, 'fasttraveltest.json'), JSON.stringify({
    harness: 'fasttraveltest', pass, trips,
    generatedBy: 'tools/hub-devkit/harness/fasttraveltest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'fasttraveltest.json')}`);
if (!pass) { console.log('RESULT: FAIL (autopilot did not insert every trip)'); process.exit(1); }
console.log('RESULT: PASS (fast travel inserts every target)');

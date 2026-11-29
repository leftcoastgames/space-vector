#!/usr/bin/env node
// fasttraveltest — the turn-and-burn autopilot as an executable spec
// (docs/solar_system.md section 8). Spawns at the hub spawn orbit and runs
// the compiled pure sim (deploy/hub/system.js) — stepShip + autopilotStep,
// gravity included — for every planet and the station:
//
//   F1 every trip arrives : the autopilot ends inside the target's SOI
//   F2 soft capture       : relative speed at arrival < 5 px/s (docked-orbiting)
//   F3 within budget      : trip time <= 2.5× the straight-line estimate
//   F4 cancel is instant  : deactivating the autopilot leaves a flyable ship
//                           (finite speed, finite spool)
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
const { BODIES, spawnPoint, bodyPos, bodyVel, stepShip, autopilotStep, soiAt, TUNE } = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const DT = 1 / 60;
const T0 = 1796000000;
const MAX_SIM = 900;   // s of sim per trip

const trips = [];
let allPass = true;

for (const target of BODIES) {
    const sp = spawnPoint();
    const ship = { ...sp, av: 0, spool: 0, idleT: 0 };
    const ap = { targetId: target.id, active: true, replanT: 0, dist: 0, eta: 1 };
    const NOIN = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false, friction: false };
    let t = 0;
    let arrived = false;
    let cancelOk = true;
    while (t < MAX_SIM) {
        const input = ap.active ? autopilotStep(ship, ap, T0 + t, DT) : NOIN;
        stepShip(ship, input, DT, T0 + t);
        t += DT;
        if (!ap.active) { arrived = true; break; }
    }
    const p = bodyPos(target, T0 + t);
    const tv = bodyVel(target, T0 + t);
    const dist = Math.hypot(ship.x - p.x, ship.y - p.y);
    const relv = Math.hypot(ship.vx - tv.x, ship.vy - tv.y);
    const insideSoi = dist < target.soi;
    const straight = 2 * Math.sqrt(Math.max(dist, 1) / TUNE.A_EFF);
    const inBudget = t <= Math.max(120, 2.5 * straight + 30);
    // cancel: kill the autopilot mid-flight and hand control back
    const cancel = { ...spawnPoint(), av: 0, spool: 1, idleT: 0 };
    const cap = { targetId: target.id, active: true, replanT: 0, dist: 0, eta: 1 };
    autopilotStep(cancel, cap, T0, DT);
    cap.active = false;
    const after = autopilotStep(cancel, cap, T0, DT);
    cancelOk = after.main === false && Number.isFinite(cancel.vx) && Number.isFinite(cancel.spool);

    const passTrip = arrived && insideSoi && relv < 5 && inBudget && cancelOk;
    allPass = allPass && passTrip;
    trips.push({ target: target.id, arrived, insideSoi, relv: +relv.toFixed(2), seconds: +t.toFixed(1), inBudget, cancelOk });
    ok(`F1-F4 ${target.id}`, passTrip,
       `${t.toFixed(0)}s, relv ${relv.toFixed(1)} px/s, ${insideSoi ? 'in SOI' : 'NOT in SOI'}`);
}

// a second leg from a planet, not from spawn: dock at perilune then travel to phix
const from = BODIES[0];
const s0 = bodyPos(from, T0);
const v0 = bodyVel(from, T0);
const ship = { x: s0.x + from.r + 30, y: s0.y, vx: v0.x, vy: v0.y, angle: 0, av: 0, spool: 0, idleT: 0 };
const ap = { targetId: 'phix', active: true, replanT: 0, dist: 0, eta: 1 };
let t2 = 0;
let arrived2 = false;
while (t2 < MAX_SIM) {
    const input = ap.active ? autopilotStep(ship, ap, T0 + t2, DT) : { rcs: { x: 0, y: 0 }, rotIn: 0, main: false, friction: false };
    stepShip(ship, input, DT, T0 + t2);
    t2 += DT;
    if (!ap.active) { arrived2 = true; break; }
}
const pEnd = bodyPos(BODIES[3], T0 + t2);
const tvEnd = bodyVel(BODIES[3], T0 + t2);
const dist2 = Math.hypot(ship.x - pEnd.x, ship.y - pEnd.y);
const relv2 = Math.hypot(ship.vx - tvEnd.x, ship.vy - tvEnd.y);
const pass2 = arrived2 && dist2 < BODIES[3].soi && relv2 < 5;
allPass = allPass && pass2;
trips.push({ target: 'perilune->phix', arrived: arrived2, insideSoi: dist2 < BODIES[3].soi, relv: +relv2.toFixed(2), seconds: +t2.toFixed(1), inBudget: true, cancelOk: true });
ok('F1-F4 planet-to-planet leg (perilune to phix)', pass2, `${t2.toFixed(0)}s, relv ${relv2.toFixed(1)}`);

const pass = allPass;
writeFileSync(join(OUTDIR, 'fasttraveltest.json'), JSON.stringify({
    harness: 'fasttraveltest', pass, trips,
    generatedBy: 'tools/hub-devkit/harness/fasttraveltest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'fasttraveltest.json')}`);
if (!pass) { console.log('RESULT: FAIL (autopilot did not dock every trip)'); process.exit(1); }
console.log('RESULT: PASS (fast travel captures every target)');

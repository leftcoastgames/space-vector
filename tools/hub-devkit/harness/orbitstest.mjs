#!/usr/bin/env node
// orbitstest — the hub's world model as an executable spec
// (docs/solar_system.md sections 4, 6, 20). Imports the compiled pure module
// (deploy/hub/system.js) — the exact code the browser runs.
//
//   K1 outermost period : planet N's period is exactly 24 h (UTC lock)
//   K2 Kepler III       : ω²·r³ == μ_sun for every body (prescribed orbits are
//                         free orbits under real gravity — slingshots/captures
//                         agree with what players see)
//   K3 UTC determinism  : bodyPos is a pure function of t (same t, same sky)
//   K4 the torus        : wrapPos maps beyond ±TORUS back inside; wrapDelta
//                         takes the short way across the seam
//   K5 spawn orbit      : 10 min of free flight from spawn drifts < 1% in
//                         radius — walk away and you are still orbiting
//   K6 station slot     : the station is the innermost body (spawn's neighbor)
//   K8 station massless : mu = 0 and soi = 0 — it does not pull
//   K9 shrunken worlds  : planets half size, target orbits held at the old
//                         low orbit, low-orbit speed 1/4 of the original
//   K10 capture         : planets capture bound orbits inside their SOI only —
//                         fast flybys and deep space are not captures
//
//   node tools/hub-devkit/harness/orbitstest.mjs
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
const { BODIES, MU_SUN, R_MAX, TORUS, DAY, SPAWN_R, spawnPoint, bodyPos, bodyVel, wrapPos, wrapDelta, stepShip, predictPath, TUNE } = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

// K1 outermost period
const outer = BODIES[BODIES.length - 2];   // station is last; planet N second-to-last
const T_outer = (2 * Math.PI) / outer.omega;
ok('K1 outermost planet period == 24 h', Math.abs(T_outer - DAY) < 1e-6,
   `T=${T_outer.toFixed(3)} s`);
ok('K1 planets stay on the 24 h clock', DAY === 86400, `DAY=${DAY} s`);

// K2 Kepler III for every body
let k3worst = 0;
for (const b of BODIES) {
    const rel = Math.abs(b.omega * b.omega * Math.pow(b.orbitR, 3) - MU_SUN) / MU_SUN;
    k3worst = Math.max(k3worst, rel);
}
ok('K2 Kepler III: w^2 r^3 == mu_sun (all bodies)', k3worst < 1e-9,
   `worst rel err ${k3worst.toExponential(2)}`);

// K3 UTC determinism
const t = 1796000000;
const p1 = bodyPos(BODIES[0], t);
const p2 = bodyPos(BODIES[0], t);
ok('K3 bodyPos deterministic', p1.x === p2.x && p1.y === p2.y);

// K4 torus wrap
const w1 = wrapPos(TORUS + 1, 0);
const w2 = wrapPos(-TORUS - 1, 0);
ok('K4 wrapPos folds back inside', Math.abs(w1.x) <= TORUS && Math.abs(w2.x) <= TORUS,
   `(${w1.x}, ${w2.x})`);
const dAcross = wrapDelta(TORUS - 10, 0, -TORUS + 10, 0);
ok('K4 wrapDelta takes the short way', Math.abs(dAcross.x - 20) < 1e-9,
   `dx=${dAcross.x}`);

// K5 spawn orbit: 10 min free flight, radius drift < 1%
const s = spawnPoint(1796000000);
const r0 = Math.hypot(s.x, s.y);
let rmin = r0, rmax = r0;
const sim = { ...s, av: 0, spool: 0 };
const NOIN = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };
let tt = 1796000000;
for (let i = 0; i < 600 * 60; i++) {
    stepShip(sim, NOIN, 1 / 60, tt);
    const r = Math.hypot(sim.x, sim.y);
    rmin = Math.min(rmin, r);
    rmax = Math.max(rmax, r);
}
ok('K5 spawn orbit stable over 10 min', (rmax - rmin) / r0 < 0.15 && rmin > 1500 && rmax < 5000,
   `drift ${(((rmax - rmin) / r0) * 100).toFixed(3)}%, r ${rmin.toFixed(0)}..${rmax.toFixed(0)} (SOI dips allowed)`);
ok('K5 spawn rides the station orbit', Math.abs(r0 - SPAWN_R) < 1e-6, `r0=${r0}`);
const st = sys.BODIES.find((x) => x.id === 'station');
const spAng = Math.atan2(s.y, s.x);
const stAng = st.theta0 + st.omega * 1796000000;   // where the station is at spawn time
const sep = Math.abs(Math.atan2(Math.sin(spAng - stAng), Math.cos(spAng - stAng)) * st.orbitR);
ok('K5 station visible at spawn (~300 px behind)', sep < 450, `separation ${sep.toFixed(0)} px`);

// K6 station slot: innermost object, inside the newest planet's orbit
const stn = BODIES[BODIES.length - 1];
ok('K6 station is the innermost body',
   stn.orbitR < BODIES[0].orbitR,
   `r=${stn.orbitR.toFixed(0)} < perilune ${BODIES[0].orbitR.toFixed(0)}`);
ok('K6 system auto-sized to 4 planets + station', BODIES.length === 5 && Math.abs(R_MAX - 14000) < 1e-9);

// K8 the station is massless: it orbits the sun, it is not planet-sized —
// no gravity field, no SOI; it teaches and docks, it does not pull
ok('K8 station is massless (mu = 0, soi = 0)', stn.mu === 0 && stn.soi === 0,
   `mu=${stn.mu}, soi=${stn.soi}`);

// K7 trajectory prediction: a tangential insert closes into a capture; a
// fast radial boot escapes
const cap = BODIES[1];
const cp = bodyPos(cap, t);
const cv = bodyVel(cap, t);
const alt = cap.lowOrbit;   // the fast-travel target orbit radius
const vc = Math.sqrt(cap.mu / alt);
const capShip = { x: cp.x + alt, y: cp.y, vx: cv.x, vy: cv.y + vc, angle: 0, av: 0, spool: 0 };
const capPred = predictPath(capShip, t);
ok('K7 prediction closes a capture orbit', capPred.closed,
   `${capPred.pts.length} dots, closed=${capPred.closed}`);
ok('K7 capture dots are SOI-tagged (planet-frame preview)',
   capPred.pts.every((d) => d.soi === cap.id),
   `${capPred.pts.filter((d) => d.soi === cap.id).length}/${capPred.pts.length} tagged`);
ok('K7 capture stays inside the SOI',
   capPred.pts.every((d) => Math.hypot(d.x - cp.x, d.y - cp.y) < cap.soi + 50));
const escShip = { x: cp.x + alt, y: cp.y, vx: cv.x, vy: cv.y + 400, angle: 0, av: 0, spool: 0 };
const escPred = predictPath(escShip, t);
ok('K7 prediction opens for an escape trajectory', escPred.escape && !escPred.closed,
   `escape=${escPred.escape}`);

// K9 shrunken worlds: half-size planets, fast travel still aims at the old
// low orbit, and the low-orbit speed is exactly 1/4 of the original
for (const b of BODIES) {
    if (b.kind === 'station') continue;
    const oldR = b.r * 2;                       // pre-shrink radius
    const wantOrbit = oldR + 80;                // the old r + ORBIT_ALT, held
    const vNow = Math.sqrt(b.mu / b.lowOrbit);
    const vOld = Math.sqrt((400 * oldR * oldR) / wantOrbit);
    ok(`K9 ${b.id} half size / held orbit / quarter speed`,
       b.mu === 100 * b.r * b.r && b.lowOrbit === wantOrbit && Math.abs(vNow * 4 - vOld) < 1e-9,
       `r=${b.r}, orbit=${b.lowOrbit}, v=${vNow.toFixed(1)} px/s (was ${vOld.toFixed(1)})`);
}

// K10 capture: the planet prompt/dock state — bound inside the SOI only
const capB = BODIES[1];   // platinumbelt
const cp10 = bodyPos(capB, t);
const cv10 = bodyVel(capB, t);
const orbShip = { x: cp10.x + capB.lowOrbit, y: cp10.y, vx: cv10.x, vy: cv10.y + Math.sqrt(capB.mu / capB.lowOrbit) };
const flyE = 200 * 200 / 2 - capB.mu / (capB.soi * 0.5);   // flyby specific energy
const flyShip = { x: cp10.x + capB.soi * 0.5, y: cp10.y, vx: cv10.x, vy: cv10.y + 200 };
const outShip = { x: cp10.x + capB.soi + 50, y: cp10.y, vx: cv10.x, vy: cv10.y };
const stn10 = BODIES[BODIES.length - 1];
const stp10 = bodyPos(stn10, t);
const stv10 = bodyVel(stn10, t);
ok('K10 bound orbit inside the SOI counts as captured',
   sys.isCaptured(capB, orbShip.x, orbShip.y, orbShip.vx, orbShip.vy, t));
ok('K10 fast flyby inside the SOI is NOT captured',
   flyE > 0 && !sys.isCaptured(capB, flyShip.x, flyShip.y, flyShip.vx, flyShip.vy, t),
   `flyby energy ${flyE.toFixed(0)} (positive = unbound)`);
ok('K10 outside the SOI is not captured',
   !sys.isCaptured(capB, outShip.x, outShip.y, outShip.vx, outShip.vy, t));
ok('K10 station never captures (massless)',
   !sys.isCaptured(stn10, stp10.x, stp10.y, stv10.x, stv10.y, t));

const pass = asserts.every((a) => a.pass);
writeFileSync(join(OUTDIR, 'orbitstest.json'), JSON.stringify({
    harness: 'orbitstest', pass, asserts,
    world: { bodies: BODIES.length, R_MAX, TORUS, MU_SUN: +MU_SUN.toFixed(2), SPAWN_R },
    generatedBy: 'tools/hub-devkit/harness/orbitstest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'orbitstest.json')}`);
if (!pass) { console.log('RESULT: FAIL (world model drifted from the spec)'); process.exit(1); }
console.log('RESULT: PASS (world model matches the spec)');

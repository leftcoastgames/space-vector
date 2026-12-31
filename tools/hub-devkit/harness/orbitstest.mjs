/**
 * orbitstest — the hub's world model as an executable spec (docs/solar_system.md §4, §6, §20).
 * Produces: verdicts over the compiled pure module — orbital geometry, periods, and the spawn/ghost placements.
 * Consumes: the compiled pure module (deploy/hub/system.js) directly.
 */
// orbitstest — the hub's world model as an executable spec
// (docs/solar_system.md sections 4, 6, 20). Imports the compiled pure module
// (deploy/hub/system.js) — the exact code the browser runs.
// K1 periods, K2 Kepler-vs-parent, K3 determinism, K4 torus, K5 spawn
// contract, K6 structure, K7 SOI discipline, K8 massless stations,
// K9 landing orbits, K10 capture + frames, K11 belt + comet.
// Exit 0 only when every assert passes. Deterministic: no RNG anywhere.

import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
mkdirSync(OUTDIR, { recursive: true });

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const {
    BODIES, MU_SUN, R_MAX, TORUS, DAY, spawnPoint, bodyPos, bodyVel, bodyById,
    wrapPos, wrapDelta, stepShip, predictPath, isCaptured, TUNE,
    BELT_R0, BELT_R1, inBelt, beltSpeed, beltTarget, cometPos, tidalRate,
    parkSnapshot, parkState,
} = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const byId = (id) => BODIES.find((b) => b.id === id);
const planets = BODIES.filter((b) => b.parent === 'sun' && b.mu > 0);
const T0 = 1796000000;

// K1 the eight period slots
const wantH = [1, 2, 3, 4, 6, 8, 12, 24];
planets.forEach((p, i) => {
    const T = (2 * Math.PI) / p.omega;
    ok(`K1 planet ${i + 1} period == ${wantH[i]} h`, Math.abs(T - wantH[i] * 3600) < 1e-6,
       `T=${(T / 3600).toFixed(4)} h`);
});
ok('K1 planets stay on the 24 h clock', DAY === 86400, `DAY=${DAY} s`);

// K2 Kepler III against the PARENT's mu (sun for planets/belt, planet for
// satellites) — prescribed orbits are free orbits under real gravity
let k3worst = 0, k3who = '';
for (const b of BODIES) {
    const mu = b.parent === 'sun' ? MU_SUN : byId(b.parent).mu;
    const rel = Math.abs(b.omega * b.omega * Math.pow(b.orbitR, 3) - mu) / mu;
    if (rel > k3worst) { k3worst = rel; k3who = b.id; }
}
ok('K2 Kepler III: w^2 r^3 == parent mu (all bodies)', k3worst < 1e-9,
   `worst ${k3who} rel err ${k3worst.toExponential(2)}`);

// K3 UTC determinism
ok('K3 bodyPos deterministic', (() => {
    const a = bodyPos(BODIES[0], T0), b = bodyPos(BODIES[0], T0);
    return a.x === b.x && a.y === b.y;
})());

// K4 the disc: radial wrap to the antipode; deltas are true distances
const w1 = wrapPos(TORUS + 1, 0);            // past the rim: re-enters opposite
ok('K4 radial wrap re-enters at the antipode',
   Math.abs(w1.x + (TORUS + 1)) < 1e-9 && w1.y === 0 && Math.hypot(w1.x, w1.y) > TORUS);
const wIn = wrapPos(100, 200);
ok('K4 inside points pass through unchanged', wIn.x === 100 && wIn.y === 200);
ok('K4 wrapDelta is the plain solar delta', (() => {
    const d = wrapDelta(100, 200, 300, 500);
    return d.x === 200 && d.y === 300;
})());

// K5 the spawn contract
const p3 = byId('pointdefense');
const customization = byId('customization');
const moon = byId('perilune');
const NOIN = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };
let k5ok = true, k5detail = '';
for (let k = 0; k < 6 && k5ok; k++) {
    const ts = T0 + k * 997;                 // deliberately unsampled times
    const s = spawnPoint(ts);
    const cp = bodyPos(p3, ts);
    const rP = Math.hypot(s.x - cp.x, s.y - cp.y);
    if (Math.abs(rP - customization.orbitR) > 1) { k5ok = false; k5detail = `orbit r ${rP.toFixed(1)} @k${k}`; break; }
    const sp = bodyPos(customization, ts);
    const dSt = Math.hypot(s.x - sp.x, s.y - sp.y);
    if (dSt > 450) { k5ok = false; k5detail = `station ${dSt.toFixed(0)} px @k${k}`; break; }
    const mp = bodyPos(moon, ts);
    const dMn = Math.hypot(s.x - mp.x, s.y - mp.y);
    if (dMn < 240) { k5ok = false; k5detail = `moon ${dMn.toFixed(0)} px @k${k}`; break; }
    // 10 min free flight: the orbit radius around planet 3 barely drifts and
    // the ship never enters the moon's SOI
    const sim = { ...s, av: 0, spool: 0 };
    let rmin = rP, rmax = rP, moonMin = dMn;
    let tt = ts;
    for (let i = 0; i < 600 * 60; i++) {
        stepShip(sim, NOIN, 1 / 60, tt);
        const x = sim.x - bodyPos(p3, tt).x, y = sim.y - bodyPos(p3, tt).y;
        const r = Math.hypot(x, y);
        rmin = Math.min(rmin, r); rmax = Math.max(rmax, r);
        const mpn = bodyPos(moon, tt);
        moonMin = Math.min(moonMin, Math.hypot(sim.x - mpn.x, sim.y - mpn.y));
        tt += 1 / 60;
    }
    const drift = (rmax - rmin) / customization.orbitR;
    if (drift > 0.08) { k5ok = false; k5detail = `drift ${(drift * 100).toFixed(1)}% @k${k}`; break; }
    if (moonMin < moon.soi - 5) { k5ok = false; k5detail = `moon close ${moonMin.toFixed(0)} @k${k}`; break; }
    k5detail = `k${k}: drift ${(drift * 100).toFixed(2)}%, station ${dSt.toFixed(0)}, moon min ${moonMin.toFixed(0)}`;
}
ok('K5 spawn: planet-3 circular orbit, station in view, moon clear, stable 10 min', k5ok, k5detail);

// K6 system structure
ok('K6 eight planets, R_MAX 22000', planets.length === 8 && R_MAX === 22000);
ok('K6 four ghost planets named ????',
   planets.filter((p) => p.name === '????').length === 4);
ok('K6 the coming-soon bodies: the encabulator station and the schuss and rig moons',
   byId('encabulator').kind === 'station' && byId('encabulator').parent === 'sun' && byId('encabulator').soon === true
   && byId('schuss').parent === 'phix' && byId('schuss').soon === true
   && byId('rig').parent === 'phix' && byId('rig').soon === true);
ok('K6 inner four rocky, outer four gaseous',
   planets.slice(0, 4).every((p) => p.kind === 'rocky') && planets.slice(4).every((p) => p.kind === 'gas'));
ok('K6 games land on the right worlds',
   byId('pointdefense').hubPath === '/pointdefense/' && byId('phix').hubPath === '/phix/'
   && byId('regolith').soon === true && byId('hivestrike').soon === true
   && byId('perilune').hubPath === '/perilune/');
ok('K6 the customization station orbits planet 3', customization.parent === 'pointdefense' && customization.kind === 'station');
ok('K6 the numero station orbits planet 4', byId('numero').parent === 'regolith' && byId('numero').kind === 'station');
const belt = byId('platinumbelt');
const p4 = byId('regolith'), p5 = byId('phix');
ok('K6 the belt sits between planets 4 and 5, clear of both SOIs',
   belt.kind === 'belt' && BELT_R0 > p4.orbitR + p4.soi && BELT_R1 < p5.orbitR - p5.soi,
   `belt ${BELT_R0}-${BELT_R1}, P4 edge ${(p4.orbitR + p4.soi).toFixed(0)}, P5 edge ${(p5.orbitR - p5.soi).toFixed(0)}`);

// K7 SOI discipline: pairwise sweep over a full outer period (planets only —
// the moon is ALLOWED to nest, inside planet 3's SOI like a real moon)
let worst = 1e9, worstPair = '';
for (let tt = T0; tt < T0 + DAY; tt += 120) {
    for (let i = 0; i < planets.length; i++) {
        for (let j = i + 1; j < planets.length; j++) {
            const a = bodyPos(planets[i], tt), b = bodyPos(planets[j], tt);
            const gap = Math.hypot(a.x - b.x, a.y - b.y) - planets[i].soi - planets[j].soi;
            if (gap < worst) { worst = gap; worstPair = `${planets[i].id}/${planets[j].id}`; }
        }
    }
}
ok('K7 no planet SOI intersects another (24 h sweep)', worst > 0,
   `min gap ${worst.toFixed(0)} px (${worstPair})`);
ok('K7 the moon nests inside planet 3',
   p3.soi > moon.orbitR + moon.soi,
   `P3 soi ${p3.soi} vs moon edge ${(moon.orbitR + moon.soi).toFixed(0)}`);
{
    const mp = bodyPos(moon, T0);
    ok('K7 soiAt resolves the nested moon', sys.soiAt(mp.x + 100, mp.y, T0)?.id === 'perilune');
}

// K8 both stations are massless: they teach and dock, they do not pull
for (const sid of ['customization', 'numero']) {
    const st = byId(sid);
    ok(`K8 ${sid} is massless (mu = 0, soi = 0)`, st.mu === 0 && st.soi === 0);
}

// K9 landing orbits: planets and the moon aim at 2r+80, stations at the dock radius
for (const b of BODIES) {
    if (b.kind === 'station') {
        ok(`K9 ${b.id} dock-target orbit`, b.lowOrbit === b.r + TUNE.ST_DOCK_DIST + 20, `orbit=${b.lowOrbit}`);
    } else if (b.kind !== 'belt') {
        ok(`K9 ${b.id} low orbit == 2r + 80`, b.lowOrbit === b.r * 2 + 80, `r=${b.r}, orbit=${b.lowOrbit}`);
    }
}

// K10 capture: bound inside the SOI only — satellites compose frames
const cap = byId('phix');
const cp = bodyPos(cap, T0);
const cv = bodyVel(cap, T0);
const alt = cap.lowOrbit;
const vc = Math.sqrt(cap.mu / alt);
const orbShip = { x: cp.x + alt, y: cp.y, vx: cv.x, vy: cv.y + vc, angle: 0, av: 0, spool: 0 };
ok('K10 bound orbit inside the SOI counts as captured',
   isCaptured(cap, orbShip.x, orbShip.y, orbShip.vx, orbShip.vy, T0));
const flyE = 200 * 200 / 2 - cap.mu / (cap.soi * 0.5);
const flyShip = { x: cp.x + cap.soi * 0.5, y: cp.y, vx: cv.x, vy: cv.y + 200, angle: 0, av: 0, spool: 0 };
ok('K10 fast flyby inside the SOI is NOT captured',
   flyE > 0 && !isCaptured(cap, flyShip.x, flyShip.y, flyShip.vx, flyShip.vy, T0),
   `flyby energy ${flyE.toFixed(0)} (positive = unbound)`);
const outShip = { x: cp.x + cap.soi + 50, y: cp.y, vx: cv.x, vy: cv.y, angle: 0, av: 0, spool: 0 };
ok('K10 outside the SOI is not captured',
   !isCaptured(cap, outShip.x, outShip.y, outShip.vx, outShip.vy, T0));
// satellites: the moon's frame composes — a ship at rest relative to the
// moon is captured by the MOON, not the planet
const mp10 = bodyPos(moon, T0), mv10 = bodyVel(moon, T0);
const ride = { x: mp10.x + moon.r + 5, y: mp10.y, vx: mv10.x, vy: mv10.y, angle: 0, av: 0, spool: 0 };
ok('K10 riding the moon (composed frame) counts as captured',
   isCaptured(moon, ride.x, ride.y, ride.vx, ride.vy, T0));
const capPred = predictPath({ ...orbShip }, T0);
ok('K10b prediction closes a capture orbit', capPred.closed,
   `${capPred.pts.length} dots, closed=${capPred.closed}`);

// K11 belt + comet
ok('K11 beltTarget clamps into the annulus and anchors at engagement', (() => {
    const a = beltTarget(5253, 0, T0);      // deep inside: clamps to the inner edge
    const b = beltTarget(30000, 0, T0);     // far outside: clamps to the outer edge
    const c = beltTarget(7200, 0, T0);      // inside: stays, angle anchored to NOW
    return a.orbitR === BELT_R0 + 30 && b.orbitR === BELT_R1 - 30
        && Math.abs(c.orbitR - 7200) < 1 && Math.abs(c.theta0 + c.omega * T0) < 1e-6;
})());
ok('K11 beltSpeed is the local circular speed',
   Math.abs(beltSpeed(7200) - Math.sqrt(MU_SUN / 7200)) < 1e-9);
ok('K11 inBelt bounds', inBelt(BELT_R0 + 1, 0) && inBelt(BELT_R1 - 1, 0)
   && !inBelt(BELT_R0 - 50, 0) && !inBelt(BELT_R1 + 50, 0));
{
    let okC = true, det = '';
    for (let k = 0; k < 8; k++) {
        const c = cometPos(T0 + k * 3600);
        const per = 9000 * (1 - 0.82), aph = 9000 * (1 + 0.82);
        if (c.r < per - 1 || c.r > aph + 1) { okC = false; det = `r ${c.r.toFixed(0)} out of [${per.toFixed(0)}, ${aph.toFixed(0)}]`; break; }
        if (c.tail < 40 || c.tail > 700) { okC = false; det = `tail ${c.tail.toFixed(0)} out of band`; break; }
    }
    ok('K11 comet sweeps a bounded Kepler ellipse with a bounded tail', okC, det);
}

// K12 moon berth: a circular landing orbit around the moon holds for a
// full minute inside its SOI — the parent's frame acceleration is part of
// the patched model (docs section 4), so moon orbits are real orbits.
{
    const ts = T0 + 1200;
    const mp = bodyPos(moon, ts);
    const mv = bodyVel(moon, ts);
    const r0 = moon.lowOrbit;
    const vc = Math.sqrt(moon.mu / r0);
    const berth = { x: mp.x + r0, y: mp.y, vx: mv.x, vy: mv.y + vc, angle: 0, av: 0, spool: 0 };
    let rmin = r0, rmax = r0;
    let tt = ts;
    for (let i = 0; i < 60 * 60; i++) {
        stepShip(berth, NOIN, 1 / 60, tt);
        const m = bodyPos(moon, tt);
        const rr = Math.hypot(berth.x - m.x, berth.y - m.y);
        rmin = Math.min(rmin, rr);
        rmax = Math.max(rmax, rr);
        tt += 1 / 60;
    }
    ok('K12 moon berth holds 60 s inside its SOI',
       rmax < moon.soi && rmin > moon.r && (rmax - rmin) / r0 < 0.4,
       `r ${rmin.toFixed(0)}..${rmax.toFixed(0)} (want ~${r0}), soi ${moon.soi}`);
}

// K13 satellite containment: a station's whole dock band (its orbit plus the
// outermost dock radius) stays inside its parent's SOI with margin — parked
// on the OUTWARD face you are still inside the frame that governs your
// gravity, so the projected path cannot escape by construction.
for (const sid of ['customization', 'numero']) {
    const st = byId(sid);
    const par = byId(st.parent);
    const edge = st.orbitR + st.r + TUNE.ST_DOCK_DIST;
    ok(`K13 ${sid} dock band inside ${par.id}'s SOI`,
       edge < par.soi - 20,
       `band edge ${edge.toFixed(0)} vs soi ${par.soi}`);
}

// K14 docked-park coast: the station-keeping model reports the LOCAL
// CIRCULAR velocity at the ship's own radius. Parked at numero's OUTWARD
// dock radius (the worst case) with that velocity, a 120 s free coast stays
// a circle inside regolith's SOI — undocking leaves you in a clean parking
// orbit instead of an escape ellipse.
{
    const ts = T0 + 900;
    const num = byId('numero');
    const par = byId(num.parent);
    const ang = num.theta0 + num.omega * ts;             // station's angle in the parent frame
    const ox = Math.cos(ang), oy = Math.sin(ang);        // outward unit from the planet
    const parkOff = num.r + TUNE.ST_DOCK_DIST;           // outermost dock radius from the station
    const pp = bodyPos(par, ts);
    const px = pp.x + ox * (num.orbitR + parkOff), py = pp.y + oy * (num.orbitR + parkOff);
    const rdx = px - pp.x, rdy = py - pp.y;
    const dd = Math.hypot(rdx, rdy);
    const vc = Math.sqrt(par.mu / dd);
    const sgn = num.omega >= 0 ? 1 : -1;
    const park = {
        x: px, y: py,
        vx: (-rdy / dd) * vc * sgn, vy: (rdx / dd) * vc * sgn,
        angle: 0, av: 0, spool: 0,
    };
    let rmax = dd;
    let tt = ts;
    for (let i = 0; i < 120 * 60; i++) {
        stepShip(park, NOIN, 1 / 60, tt);
        const pn = bodyPos(par, tt);
        rmax = Math.max(rmax, Math.hypot(park.x - pn.x, park.y - pn.y));
        tt += 1 / 60;
    }
    ok('K14 docked-park coast stays a circle inside the SOI',
       rmax < par.soi,
       `park r ${dd.toFixed(0)}, max r ${rmax.toFixed(0)} vs soi ${par.soi}`);
}

// K15 tidal lock: the hands-off nose rate is the orbit's own angular rate —
// a circular orbit reads +-v/r (sense-correct), a body-relative rest reads 0.
{
    const ts = T0 + 1500;
    const cap = byId('phix');
    const cp = bodyPos(cap, ts), cv = bodyVel(cap, ts);
    const r0 = cap.lowOrbit;
    const vc = Math.sqrt(cap.mu / r0);
    const want = vc / r0;                        // |omega| of the orbit
    const mk = (sense) => ({
        x: cp.x + r0, y: cp.y,
        vx: cv.x, vy: cv.y + vc * sense, angle: 0, av: 0, spool: 0,
    });
    const cw = tidalRate(mk(1), cap, ts);
    const ccw = tidalRate(mk(-1), cap, ts);
    ok('K15 tidal rate == orbital omega (both senses)',
       Math.abs(cw - want) < 1e-9 && Math.abs(ccw + want) < 1e-9,
       `cw ${cw.toFixed(4)}, ccw ${ccw.toFixed(4)}, want +-${want.toFixed(4)} rad/s`);
    const rest = { x: cp.x + r0, y: cp.y, vx: cv.x, vy: cv.y, angle: 0, av: 0, spool: 0 };
    ok('K15 tidal rate is 0 at body-relative rest', tidalRate(rest, cap, ts) === 0);
}

// K16 position saver: a parked ship DERIVES — a circular orbit parked for 10
// minutes wakes at its exact radius and speed, a parked ship can NEVER leave
// its frame's SOI for any gap length, and a deep-space (sun-frame) park
// holds its solar radius.
{
    const ts = T0 + 2100;
    const cap = byId('phix');
    const cp = bodyPos(cap, ts), cv = bodyVel(cap, ts);
    const r0 = cap.lowOrbit;
    const vc = Math.sqrt(cap.mu / r0);
    const orb = { x: cp.x + r0, y: cp.y, vx: cv.x, vy: cv.y + vc, angle: 0, av: 0, spool: 0 };
    const park = parkSnapshot(orb, ts);
    const wake = parkState(park, ts + 600);
    const wakeRad = Math.hypot(wake.x - bodyPos(cap, ts + 600).x, wake.y - bodyPos(cap, ts + 600).y);
    const wakeV = Math.hypot(wake.vx - bodyVel(cap, ts + 600).x, wake.vy - bodyVel(cap, ts + 600).y);
    ok('K16 parked 10 min wakes at radius + circular speed',
       Math.abs(wakeRad - r0) < 0.5 && Math.abs(wakeV - vc) < 0.5,
       `r ${wakeRad.toFixed(1)} (want ${r0}), v ${wakeV.toFixed(1)} (want ${vc.toFixed(1)})`);
    let worst = -1e9;
    for (let dt = 0; dt <= 86400; dt += 600) {
        const st = parkState(park, ts + dt);
        const rr = Math.hypot(st.x - bodyPos(cap, ts + dt).x, st.y - bodyPos(cap, ts + dt).y);
        worst = Math.max(worst, Math.abs(rr - park.d));
    }
    ok('K16 parked ship never leaves its frame (24 h sweep)',
       worst < 0.5, `worst radius drift ${worst.toFixed(4)} px`);
    // deep space: framed on the sun, holds its solar radius
    const deep = { x: 7600, y: 0, vx: 0, vy: Math.sqrt(MU_SUN / 7600), angle: 0, av: 0, spool: 0 };
    const dp = parkSnapshot(deep, ts);
    ok('K16 deep-space park frames on the sun', dp.frameId === null && Math.abs(dp.d - 7600) < 1,
       `frame ${dp.frameId}, d ${dp.d.toFixed(0)}`);
    const dw = parkState(dp, ts + 3600);
    const dRad = Math.hypot(dw.x, dw.y);
    ok('K16 solar park holds its radius over 1 h', Math.abs(dRad - 7600) < 1,
       `solar r ${dRad.toFixed(1)} after 1 h`);
}

const pass = asserts.every((a) => a.pass);
writeFileSync(join(OUTDIR, 'orbitstest.json'), JSON.stringify({
    harness: 'orbitstest', pass, asserts,
    world: { bodies: BODIES.length, planets: planets.length, R_MAX, TORUS, MU_SUN: +MU_SUN.toFixed(2) },
    generatedBy: 'tools/hub-devkit/harness/orbitstest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'orbitstest.json')}`);
if (!pass) { console.log('RESULT: FAIL (world model drifted from the spec)'); process.exit(1); }
console.log('RESULT: PASS (world model matches the spec)');
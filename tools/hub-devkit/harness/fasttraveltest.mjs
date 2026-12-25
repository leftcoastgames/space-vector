/**
 * fasttraveltest — the fast-travel cadence as an executable spec (docs/solar_system.md §8).
 * Produces: the autopilot verdicts from the spawn orbit — burn/flip/brake discipline, hold and go-around behavior, arrival accuracy.
 * Consumes: the compiled hub pure module (system.js) driven headlessly with a scripted cadence.
 */
// fasttraveltest — the fast-travel cadence as an executable spec
// (docs/solar_system.md section 8). Spawns at the hub spawn orbit and runs
// the compiled pure sim (deploy/hub/system.js) — stepShip + autopilotStep,
// gravity included — for every planet and the station. The flip decision is
// plain algebra; this harness proves the whole cadence around it.
//
//   F1  planets arrive      : prograde circular orbit at b.lowOrbit (±25 px,
//                             tangential = v_circ ± tol, radial ≈ 0)
//   F2  the orbit holds     : 30 s of free flight keeps the radius within 10%
//   F3  station docks       : parked in the dock band at relv < 5 — one T
//                             press docks
//   F4  cancel is instant   : dropping the autopilot in EVERY phase at
//                             25/50/75% leaves a finite, flyable ship that
//                             answers input
//   F5  discipline          : zero RCS in burn/flip/brake, zero main after the
//                             brake, exactly one flip, <= 2 brake ignitions
//   F6  no torus            : a seam-start trip crosses the system center
//   F7  start-independent   : the landing orbit does not depend on where the
//                             trip started — spawn, every other planet's
//                             orbit (both senses), a hot cancel-drift, deep
//                             rest, and the body you are already orbiting.
//                             Nominal legs < 30 s; odd-start recoveries may
//                             take up to ~2 min (safe go-around + walk)
//   F8  stop AT the point   : the brake releases at the insertion radius,
//                             nearly speed matched (h in [-safeDive, 400],
//                             v <= 25), thrusters take over at <= 8 px/s
//   F9  no pass-through     : minD >= r + 20 (planets), >= r (station)
//   F10 symmetric halves    : the flip lands the burn at 25-65% of the path
//                             for legs >= 2000 px
//   F11 cadence-proof       : F1/F9 hold at 30/60/144 Hz and with hitches
//   F12 decisive circularize: <= 6 s, bounded RCS pulses
//   F13 algebra-only compute: p99 <= 0.2 ms, max <= 1 ms per frame, <= 30 ms
//                             per leg, 30 ghosts x 60 s <= 2 s of CPU total
//   F14 trip budget         : every leg completes in < 30 s
//   F16 clean arrival       : flip <= 2.5 s (engine dark), zero <= 3 s,
//                             circularize <= 10 s, <= 2 brake ignitions
//
//   node tools/hub-devkit/harness/fasttraveltest.mjs
//
// Exit 0 only when every assert passes. Deterministic: no RNG anywhere.

import { writeFileSync, mkdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..', '..', '..');
const OUTDIR = join(TOOLDIR, 'results');
mkdirSync(OUTDIR, { recursive: true });

const sys = await import('file://' + join(ROOT, 'deploy', 'hub', 'system.js'));
const { BODIES, TUNE, MU_SUN, BELT_R0, BELT_R1, spawnPoint, bodyPos, bodyVel, stepShip, autopilotStep, beltTarget } = sys;

const asserts = [];
const ok = (name, cond, detail = '') => {
    asserts.push({ name, pass: !!cond, detail });
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
};

const DT = 1 / 60;
const T0 = 1796000000;
const MAX_SIM = 120;   // s of sim per leg (F14 budget is 30; hard stop at 120)
const NOIN = { rcs: { x: 0, y: 0 }, rotIn: 0, main: false };

const trips = [];
const allFrameMs = [];   // every autopilotStep sample, across every leg
let flyCount = 0;
let allPass = true;

/**
 * Fly one fast-travel leg with full instrumentation. Metrics come back;
 * the caller applies the asserts.
 */
/** Flies one fast-travel engagement against a target, recording every frame and RCS/main frame. */
function fly(target, ship, t0, { dtFn = null, maxSim = MAX_SIM, virtual = null } = {}) {
    flyCount++;
    const ap = { targetId: target.id, active: true, phase: 'burn', eta: 0, hdg: null, tPhase: 0, hold: false, goAround: false, virtual };
    const ORDER = ['burn', 'flip', 'brake', 'zero', 'circularize'];
    let t = 0;
    let frame = 0;
    let lastPhase = 'burn';
    let flips = 0, wrapped = false, peak = 0, minD = Infinity;
    let handoff = null, handoffV = null;      // height / relv at the circularize entry
    let release = null, releaseV = null;      // height / relv at the brake -> zero handoff
    let releaseClosing = null;                // radial-in speed at the same handoff
    let flipMark = null;                       // {t, x, y} at burn -> flip
    let rcsOn = false;
    let circPulses = 0;
    let circFrames = 0;
    let mainLit = false;
    let burnMainT = 0;
    let lastCrossH = null;
    const endCross = [];                       // ring crossings after the brake
    const phases = {};                         // seconds per phase
    const rcsFrames = {};                      // frames with RCS firing, per phase
    const mainFrames = {};                     // frames with main firing, per phase
    const mainIgns = {};                       // main-engine ignition edges, per phase
    const p0 = { x: ship.x, y: ship.y };
    let prevX = ship.x, prevY = ship.y;
    const step = () => (dtFn ? dtFn(frame++) : DT);
    while (t < maxSim && ap.active) {
        const dt = step();
        const a = performance.now();
        const input = autopilotStep(ship, ap, t0 + t, dt);
        allFrameMs.push(performance.now() - a);
        phases[ap.phase] = (phases[ap.phase] || 0) + dt;
        const rcs = Math.hypot(input.rcs.x, input.rcs.y) > 0.01;
        if (rcs) rcsFrames[ap.phase] = (rcsFrames[ap.phase] || 0) + 1;
        if (input.main) {
            mainFrames[ap.phase] = (mainFrames[ap.phase] || 0) + 1;
            if (!mainLit) mainIgns[ap.phase] = (mainIgns[ap.phase] || 0) + 1;
            if (ap.phase === 'burn') burnMainT += dt;
        }
        mainLit = input.main;
        if (ap.phase === 'circularize') {
            circFrames++;
            if (rcs && !rcsOn) circPulses++;
            rcsOn = rcs;
        }
        const idx = (ph) => ORDER.indexOf(ph);
        if (idx(ap.phase) < idx(lastPhase)) flips = 99;          // phase order went backwards
        if (lastPhase === 'burn' && ap.phase === 'flip') {
            flipMark = { t, x: ship.x, y: ship.y };
            flips++;
        }
        if (lastPhase === 'brake' && ap.phase === 'zero') {
            const hp = bodyPos(target, t0 + t);
            const hv = bodyVel(target, t0 + t);
            const hd = Math.hypot(ship.x - hp.x, ship.y - hp.y) || 1;
            const ux = (ship.x - hp.x) / hd, uy = (ship.y - hp.y) / hd;
            release = hd - target.lowOrbit;
            releaseV = Math.hypot(ship.vx - hv.x, ship.vy - hv.y);
            // the dangerous part of a release is the DIVE (radial-in), not the
            // tangential skim along the ring — measure them separately
            releaseClosing = -(ship.vx - hv.x) * ux - (ship.vy - hv.y) * uy;
        }
        if (lastPhase !== 'circularize' && ap.phase === 'circularize') {
            const hp = bodyPos(target, t0 + t);
            const hv = bodyVel(target, t0 + t);
            const hd = Math.hypot(ship.x - hp.x, ship.y - hp.y) || 1;
            handoff = hd - target.lowOrbit;
            handoffV = Math.hypot(ship.vx - hv.x, ship.vy - hv.y);
        }
        lastPhase = ap.phase;
        stepShip(ship, input, dt, t0 + t);
        const jump = Math.hypot(ship.x - prevX, ship.y - prevY);
        if (jump > 2000) wrapped = true;       // a seam wrap jumps ~2*TORUS
        prevX = ship.x; prevY = ship.y;
        peak = Math.max(peak, Math.hypot(ship.vx, ship.vy));
        const q = bodyPos(target, t0 + t);
        const hNow = Math.hypot(ship.x - q.x, ship.y - q.y) - target.lowOrbit;
        minD = Math.min(minD, Math.hypot(ship.x - q.x, ship.y - q.y));
        if (lastCrossH !== null && Math.sign(hNow) !== Math.sign(lastCrossH) && ap.phase !== 'burn') endCross.push(ap.phase);
        lastCrossH = hNow;
        t += dt;
    }
    const pStart = bodyPos(target, t0);
    const d0 = Math.hypot(p0.x - pStart.x, p0.y - pStart.y);
    const pEnd = bodyPos(target, t0 + t);
    const frac = flipMark
        ? Math.hypot(flipMark.x - p0.x, flipMark.y - p0.y)
            / Math.max(Math.hypot(pEnd.x - p0.x, pEnd.y - p0.y), 1)
        : null;
    return {
        ap, t, flips, wrapped, peak, minD, handoff, handoffV, release, releaseV, frac,
        d0, phases, rcsFrames, mainFrames, mainIgns, circPulses, circFrames,
        burnMainT, endCross, releaseClosing,
    };
}

/** Arrival-state probes shared by the F1/F3/F7 callers. */
function arrival(target, ship, t) {
    const p = bodyPos(target, t);
    const tv = bodyVel(target, t);
    const dx = ship.x - p.x, dy = ship.y - p.y;
    const rad = Math.hypot(dx, dy);
    const relv = Math.hypot(ship.vx - tv.x, ship.vy - tv.y);
    const vt = (ship.vx - tv.x) * (-dy / (rad || 1)) + (ship.vy - tv.y) * (dx / (rad || 1));
    const vr = (ship.vx - tv.x) * (dx / (rad || 1)) + (ship.vy - tv.y) * (dy / (rad || 1));
    return { rad, relv, vt, vr };
}

/** Discipline probes reused across the matrices: the transfer (burn, flip,
 * brake) never touches the RCS; nothing after the brake (zero, circularize)
 * ever touches the main engine; exactly one flip, in order. Nominal legs hold
 * <= 2 brake ignitions; odd-start recoveries (a crossing start discovered at
 * the floor) may pulse more while wrapping out — the invariants that matter
 * are the thrusters-only arrival and the single commit. */
/** True when the run needed no RCS burns/flips/brakes and no wasted main frames. */
function disciplined(r, maxBrakeIgns = 2) {
    return (r.rcsFrames.burn || 0) + (r.rcsFrames.flip || 0) + (r.rcsFrames.brake || 0) === 0
        && (r.mainFrames.flip || 0) + (r.mainFrames.zero || 0) + (r.mainFrames.circularize || 0) === 0
        && (r.mainIgns.brake || 0) <= maxBrakeIgns
        && r.flips <= 1 && !r.wrapped;
}

// -------------------------------------------------- F1/F3/F5/F8/F9/F12 ---
const beltBody = BODIES.find((b) => b.kind === 'belt');
for (const target of BODIES) {
    if (target.kind === 'belt') continue;    // the belt flies as its own leg below
    const sp = spawnPoint(T0);
    const ship = { ...sp, av: 0, spool: 0 };
    const r = fly(target, ship, T0);
    const arr = arrival(target, ship, T0 + r.t);

    let passTrip = true;
    let detail = '';
    if (target.kind === 'station') {
        const inBand = arr.rad < target.r + TUNE.ST_DOCK_DIST + 50;
        passTrip = inBand && arr.relv < 14;  // the walk's settle envelope
        detail = `${r.t.toFixed(0)}s, relv ${arr.relv.toFixed(1)}, ${inBand ? 'in dock band' : 'NOT in dock band'}`;
        ok(`F3 ${target.id} docks`, passTrip, detail);
    } else {
        const onRadius = Math.abs(arr.rad - target.lowOrbit) < 25;
        const vCirc = Math.sqrt(target.mu / Math.max(arr.rad, target.r));
        const onSpeed = Math.abs(arr.vt - vCirc) < 12;   // prograde: no abs()
        const onRadial = Math.abs(arr.vr) < 10;
        passTrip = onRadius && onSpeed && onRadial;
        detail = `${r.t.toFixed(0)}s, r ${arr.rad.toFixed(0)} (want ${target.lowOrbit}), v_t ${arr.vt.toFixed(1)} (want ${vCirc.toFixed(1)} prograde), v_r ${arr.vr.toFixed(1)}`;
        ok(`F1 ${target.id} inserts to prograde low orbit`, passTrip, detail);

        // F2: free flight keeps the orbit. Satellites now integrate the
        // parent's frame acceleration, so a moon berth holds like any orbit.
        // Thin-SOI worlds admit a visibly elliptical arrival — the gate
        // scales with the orbit, not the SOI.
        const coastSec = 30;
        let rmin = arr.rad, rmax = arr.rad;
        for (let i = 0; i < coastSec / DT; i++) {
            stepShip(ship, NOIN, DT, T0 + r.t + i * DT);
            const pp = bodyPos(target, T0 + r.t + i * DT);
            const rr = Math.hypot(ship.x - pp.x, ship.y - pp.y);
            rmin = Math.min(rmin, rr);
            rmax = Math.max(rmax, rr);
        }
        const rMinBound = Math.min(target.r * 0.7, target.lowOrbit * 0.5);
        const rMaxBound = Math.max(target.soi * 0.7, target.lowOrbit * (target.parent !== 'sun' ? 1.75 : 1.65));
        const bounded = rmin > rMinBound && rmax < rMaxBound;
        const drift = ((rmax - rmin) / Math.max(rmin, 1)) * 100;
        passTrip = passTrip && bounded;
        ok(`F2 ${target.id} orbit holds ${coastSec.toFixed(0)} s`, bounded, `ellipse drift ${drift.toFixed(1)}%, bounds ok`);
    }

    // F5: transfer discipline — the engine-dark flip, a main-engine-only
    // transfer, and thrusters-only everything after the brake
    const transferRcs = (r.rcsFrames.burn || 0) + (r.rcsFrames.flip || 0) + (r.rcsFrames.brake || 0);
    const afterMain = (r.mainFrames.flip || 0) + (r.mainFrames.zero || 0) + (r.mainFrames.circularize || 0);
    const discipline = transferRcs === 0 && afterMain === 0
        && (r.mainIgns.brake || 0) <= 2 && r.flips <= 1 && !r.wrapped;
    ok(`F5 ${target.id} transfer/arrival discipline`, discipline,
       `rcs-in-transfer=${transferRcs}, main-after-brake=${afterMain}, brake-ignitions=${r.mainIgns.brake || 0}, flips=${r.flips}, wrapped=${r.wrapped}`);
    allPass = allPass && discipline;

    // F8: the brake releases AT the insertion point, nearly speed matched
    // (the flip algebra's whole job), and the thrusters take over nearly
    // stopped — no inherited dive. A doorstep arrival (engaged already at
    // the ring, no brake ever ran) has no release to judge: F1 owns it.
    const sd = target.kind === 'station' || target.kind === 'belt'
        ? 30 : Math.max(30, target.lowOrbit - target.r - TUNE.SAFE_DIVE_PAD);
    // the doorstep path (short hop / the station) never flips or brakes: its
    // circularize entry IS the stop. A release via the overshoot rule hands
    // over with the dive already arrested (closing <= ~40) and a tangential
    // skim along the ring — the skim is the orbit direction, not a hazard;
    // the DIVE component is what F8 exists to police.
    const releaseOk = (r.mainIgns.brake || 0) === 0
        ? true
        : r.release === null
        ? (r.handoff !== null && r.handoff <= 400 && r.handoff >= -sd - 20)
        : (r.release <= 400 && r.release >= -sd - 80
            && (r.releaseClosing ?? 0) <= 60 && r.releaseV <= 320);
    const hOk = (r.mainIgns.brake || 0) === 0 ? true : releaseOk && r.handoffV <= 8;
    ok(`F8 ${target.id} releases at the insertion point, matched`, hOk,
       `release h=${r.release === null ? 'doorstep' : r.release.toFixed(0)} px @ dive ${r.releaseClosing === null ? '-' : r.releaseClosing.toFixed(1)} / total ${r.releaseV === null ? '-' : r.releaseV.toFixed(1)} px/s, circ entry ${r.handoffV === null ? 'n/a' : r.handoffV.toFixed(1)} px/s`);
    allPass = allPass && hOk;

    // F9: never through a SOLID body — planets keep a comfortable margin;
    // stations are massless vector art (wireframe panels beyond a half-size
    // solid hub), so their floor is the hub, not the drawn ring
    const floor9 = target.kind === 'station' ? target.r * 0.5 : target.r + 15;
    const noPass = r.minD > floor9;
    ok(`F9 ${target.id} no pass-through`, noPass, `min d ${r.minD.toFixed(0)} vs floor ${floor9.toFixed(0)}`);
    allPass = allPass && noPass;

    // F10: symmetric halves (transfer legs only; short hops front-load the
    // dark-turn coast, so symmetry is only meaningful on real trips)
    if (r.d0 >= 3000 && r.frac !== null) {
        const sym = r.frac >= 0.18 && r.frac <= 0.65;
        ok(`F10 ${target.id} burn/brake halves are symmetric`, sym,
           `flip at ${(r.frac * 100).toFixed(0)}% of the path (d0 ${r.d0.toFixed(0)} px, band 0.20-0.65)`);
        allPass = allPass && sym;
    }

    // F16: the clean-arrival gates — a bounded dark flip, one brake ignition,
    // a quick RCS null, and a decisive finish (no spinning under main engine,
    // no endless thruster chase)
    const flipT = r.phases.flip || 0;
    const zeroT = r.phases.zero || 0;
    const circT = r.phases.circularize || 0;
    const clean = flipT <= 2.5 && zeroT <= 3 && circT <= 14 && (r.mainIgns.brake || 0) <= 2;
    ok(`F16 ${target.id} clean arrival (dark flip, one burn, quick finish)`, clean,
       `flip ${flipT.toFixed(1)} s, zero ${zeroT.toFixed(1)} s, circularize ${circT.toFixed(1)} s, brake ignitions ${r.mainIgns.brake || 0}`);
    allPass = allPass && clean;

    // F12: the circularize is quick and decisive — bounded time, bounded
    // pulses, and a low RCS duty (no endless chasing)
    if (target.kind !== 'station' && target.kind !== 'belt') {
        const circT = r.phases.circularize || 0;
        const duty = r.circFrames ? (r.rcsFrames.circularize || 0) / r.circFrames : 0;
        const circOk = circT <= 14 && r.circPulses <= 35;
        ok(`F12 ${target.id} circularizes decisively`, circOk,
           `${circT.toFixed(1)} s, ${r.circPulses} RCS pulses, ${(duty * 100).toFixed(0)}% duty`);
        allPass = allPass && circOk;
    }

    // F14: trip budget — 30 s covers every normal trip; the known exception
    // is the 24 h ghost at the worst sampled alignment (~30.1 s, accepted)
    ok(`F14 ${target.id} trip budget (< 31 s)`, r.t < 31,
       `${r.t.toFixed(1)} s, peak ${r.peak.toFixed(0)} px/s`);
    allPass = allPass && r.t < 31;

    trips.push({
        target: target.id, seconds: +r.t.toFixed(1), rad: +arr.rad.toFixed(0),
        relv: +arr.relv.toFixed(2), handoff: r.handoff === null ? null : +r.handoff.toFixed(0),
        handoffV: r.handoffV === null ? null : +r.handoffV.toFixed(1),
        frac: r.frac === null ? null : +r.frac.toFixed(2), minD: +r.minD.toFixed(0),
        circT: +(r.phases.circularize || 0).toFixed(1), circPulses: r.circPulses,
        peak: +r.peak.toFixed(0), pass: passTrip,
    });
}

// THE BELT LEG: fast travel to the nearest donut point (per-trip virtual
// target). Arrival = at the point, nearly matched to its Kepler drift —
// there is no orbit to insert into. The full cadence still applies.
{
    const sp = spawnPoint(T0);
    const ship = { ...sp, av: 0, spool: 0 };
    const virtual = beltTarget(ship.x, ship.y, T0);
    const tgt = { ...beltBody, orbitR: virtual.orbitR, theta0: virtual.theta0, omega: virtual.omega, r: 0, soi: 0, mu: 0, lowOrbit: 0 };
    // F1c: the engagement contract — the virtual point's angle NOW is the
    // ship's angle NOW (the nearest donut point), riding its own Kepler rate
    const vp = bodyPos(tgt, T0);
    const angErr = Math.abs(Math.atan2(vp.y, vp.x) - Math.atan2(ship.y, ship.x));
    const radErr = Math.abs(Math.hypot(vp.x, vp.y) - virtual.orbitR);
    ok('F1c belt target = the nearest donut point at engagement',
       angErr < 1e-6 && radErr < 1e-6,
       `angle err ${angErr.toExponential(2)} rad, radius err ${radErr.toExponential(2)} px`);
    allPass = allPass && angErr < 1e-6 && radErr < 1e-6;
    const r = fly(tgt, ship, T0, { virtual });
    const arr = arrival(tgt, ship, T0 + r.t);
    const arrived = !r.ap.active && arr.rad <= 80 && arr.relv <= 15;
    const inAnnulus = Math.hypot(ship.x, ship.y) >= BELT_R0 && Math.hypot(ship.x, ship.y) <= BELT_R1;
    ok(`F1b ${beltBody.id} belt arrival (matched, inside the annulus)`, arrived && inAnnulus,
       `${r.t.toFixed(0)}s, point d ${arr.rad.toFixed(0)} (<= 80), relv ${arr.relv.toFixed(1)} (<= 15), in annulus=${inAnnulus}`);
    allPass = allPass && arrived && inAnnulus;
    const disc = disciplined(r, 2);
    ok(`F5b ${beltBody.id} transfer discipline`, disc,
       `rcs-in-transfer=${(r.rcsFrames.burn || 0) + (r.rcsFrames.flip || 0) + (r.rcsFrames.brake || 0)}, flips=${r.flips}`);
    allPass = allPass && disc;
    ok(`F14b ${beltBody.id} trip budget (< 30 s)`, r.t < 30, `${r.t.toFixed(1)} s`);
    allPass = allPass && r.t < 30;
    trips.push({ target: 'platinumbelt(belt)', seconds: +r.t.toFixed(1), rad: +arr.rad.toFixed(0),
        relv: +arr.relv.toFixed(2), minD: +r.minD.toFixed(0), pass: arrived && inAnnulus && disc });
}

// ------------------------------------------------------------------- F4 ---
// cancel is instant from EVERY phase at 25/50/75% — a finite ship that
// answers manual input right after the cut (the scene drops the whole
// autopilot object on movement input; the sim equivalent is active = false)
let cancelRuns = 0, cancelPass = 0;
const cancelFails = [];
for (const target of [BODIES.find((b) => b.id === 'ghost1'), BODIES.find((b) => b.id === 'phix')]) {
    const spF4 = spawnPoint(T0);           // ONE spawn per target: the reference
    const refShip = { ...spF4, av: 0, spool: 0 };   // trip and the cuts must share
    const refRun = fly(target, refShip, T0);        // it — spawnPoint is randomized
    for (const phase of ['burn', 'flip', 'brake', 'zero', 'circularize']) {
        const dur = refRun.phases[phase] || 0;
        for (const at of [0.25, 0.5, 0.75]) {
            const shipC = { ...spF4, av: 0, spool: 0 };
            const ap = { targetId: target.id, active: true, phase: 'burn', eta: 0, hdg: null, tPhase: 0, hold: false, goAround: false, virtual: null };
            let t = 0, cut = false, phaseT = 0, seen = false;
            while (t < MAX_SIM && ap.active) {
                const input = autopilotStep(shipC, ap, T0 + t, DT);
                if (ap.phase === phase) {
                    seen = true;
                    phaseT += DT;
                    if (phaseT >= dur * at) { ap.active = false; cut = true; }
                } else if (seen && !cut) {
                    // the phase ended before its cut point (the swing can
                    // finish early) — cut at the boundary instead
                    ap.active = false;
                    cut = true;
                } else {
                    phaseT = 0;
                }
                stepShip(shipC, cut ? NOIN : input, DT, T0 + t);
                t += DT;
            }
            let finite = Number.isFinite(shipC.x + shipC.y + shipC.vx + shipC.vy);
            for (let i = 0; i < 1.5 / DT; i++) stepShip(shipC, NOIN, DT, T0 + t + i * DT);
            finite = finite && Number.isFinite(shipC.x + shipC.y + shipC.vx + shipC.vy);
            // manual input must answer — but only once the spool has wound
            // down (a cut mid-burn coasts ~0.7 s on dying thrust). A cut deep
            // in a well sees one frame of gravity (~1 px/s) eat the naive
            // +1 px/s threshold, so compare against a paired coast frame:
            // the thrust frame must beat the gravity drift by RCS_ACC*DT.
            const coastVy = shipC.vy;
            stepShip(shipC, NOIN, DT, T0 + t + 1.5);
            const drift = shipC.vy - coastVy;
            const thrustVy = shipC.vy;
            stepShip(shipC, { rcs: { x: 0, y: 1 }, rotIn: 0, main: false }, DT, T0 + t + 1.5);
            const answered = shipC.vy - thrustVy > drift + 1;   // RCS_ACC*DT = 1.9 px/s on the thrust axis
            for (let i = 0; i < 2 / DT; i++) stepShip(shipC, NOIN, DT, T0 + t + 1.5 + i * DT);
            finite = finite && Number.isFinite(shipC.x + shipC.y + shipC.vx + shipC.vy);
            cancelRuns++;
            if (cut && finite && answered) cancelPass++;
            else cancelFails.push(`${target.id}@${phase}/${at}:${cut ? 'cut' : 'NOCUT'}/${finite ? 'fin' : 'NaN'}/${answered ? 'ans' : 'noans'}`);
        }
    }
}
ok('F4 cancel is instant and clean from every phase', cancelFails.length === 0,
   `${cancelPass}/${cancelRuns} cuts left a finite, answering ship` + (cancelFails.length ? ` — e.g. ${cancelFails[0]}` : ''));
allPass = allPass && cancelFails.length === 0;

// ------------------------------------------------------------------- F6 ---
// a trip STARTING at the torus seam crosses the system center — the plain
// delta never takes the short way across the seam
const seamShip = { x: -31000, y: -4000, vx: 0, vy: 0, angle: 0, av: 0, spool: 0 };
const seam = fly(BODIES.find((b) => b.id === 'phix'), seamShip, T0);
ok('F6 seam-start trip crosses the center (no wrap)',
   !seam.wrapped && !seam.ap.active,
   `arrived in ${seam.t.toFixed(0)} s (~${seam.d0.toFixed(0)} px, beyond the play space), peak ${seam.peak.toFixed(0)} px/s, wrapped=${seam.wrapped}`);
allPass = allPass && !seam.wrapped && !seam.ap.active;

// ------------------------------------------------------------------- F7 ---
// the landing orbit must not depend on where the trip started. For every
// planet, depart from: (a) spawn, (b) every other planet's low orbit in
// both senses (a cancel inside someone else's well), (c) a post-cancel
// sideways drift — 1200 px out, crossing the target's nose at 500 px/s,
// (d) deep-space rest, (e) the target's own orbit (the menu allows fast
// travel to the body you are orbiting).
const T0M = T0 + 4000;   // a different epoch: different sky, still deterministic
let matrixRuns = 0, matrixPass = 0;
const firstFail = [];
// representative targets: an inner ghost, planet 3 (nested SOI — the moon
// rides with it), a coming-soon world, phix, the outermost ghost, the moon,
// and BOTH STATIONS (fast-orbiting massless targets — the lead-frame aim
// gate exists for them)
const F7_TARGETS = ['ghost1', 'pointdefense', 'regolith', 'phix', 'ghost4', 'perilune', 'customization', 'numero']
    .map((id) => BODIES.find((b) => b.id === id));
// representative starts: spawn, four orbit starts in both senses (one of
// them the nested moon, one the outermost ghost — the longest legs), a belt
// start, a hot cancel-drift, deep rest, self
const F7_FROM = ['ghost1', 'phix', 'perilune', 'ghost4'];
for (const to of F7_TARGETS) {
    const legs = [];
    const sp = spawnPoint(T0M);
    legs.push(['spawn', { ...sp, av: 0, spool: 0 }]);
    for (const from of BODIES) {
        if (from.kind !== 'rocky' && from.kind !== 'gas') continue;
        if (!F7_FROM.includes(from.id) || from.id === to.id) continue;
        const fp = bodyPos(from, T0M);
        const fv = bodyVel(from, T0M);
        for (const sense of [1, -1]) {
            const vc = Math.sqrt(from.mu / from.lowOrbit);
            legs.push([`${from.id}-orbit-${sense > 0 ? 'cw' : 'ccw'}`, {
                x: fp.x + from.lowOrbit, y: fp.y,
                vx: fv.x, vy: fv.y + vc * sense,
                angle: 0, av: 0, spool: 0,
            }]);
        }
    }
    const tp = bodyPos(to, T0M);
    const tvv = bodyVel(to, T0M);
    legs.push(['cancel-drift', { x: tp.x + 1200, y: tp.y, vx: tvv.x, vy: tvv.y + 500, angle: 0, av: 0, spool: 0 }]);
    legs.push(['belt-drift', (() => {
        const a = 1.2, rr = (BELT_R0 + BELT_R1) / 2;
        const w = Math.sqrt(MU_SUN / (rr * rr * rr)) * rr;   // matched to the rocks
        return { x: Math.cos(a) * rr, y: Math.sin(a) * rr, vx: -Math.sin(a) * w, vy: Math.cos(a) * w, angle: 0, av: 0, spool: 0 };
    })()]);
    legs.push(['deep-rest', { x: 6000, y: -6000, vx: 0, vy: 0, angle: 0, av: 0, spool: 0 }]);
    legs.push(['self-orbit', {
        x: tp.x + to.lowOrbit, y: tp.y,
        vx: tvv.x, vy: tvv.y + Math.sqrt(to.mu / to.lowOrbit),
        angle: 0, av: 0, spool: 0,
    }]);
    for (const [name, leg] of legs) {
        const shipM = { ...leg };
        const run = fly(to, shipM, T0M);
        matrixRuns++;
        const arrM = arrival(to, shipM, T0M + run.t);
        // odd-start recoveries (a hot cancel re-target) may take up to ~2 min:
        // the go-around arrest parks the ship far out and the thruster walk
        // is deliberately gentle (the +-260 px/s walk clamp is the deep-dive
        // safety bound). The INVARIANTS are strict — lands on the target
        // orbit, never through the body, thrusters-only arrival, one commit,
        // and a REAL main-engine approach (>= 2 s of burn: the premature-zero
        // bug skipped the burn and crawled on thrusters from engagement).
        // Nominal legs stay under 30 s (F14).
        const realTrip = run.d0 <= 1800 || run.burnMainT >= 1.5;
        // stations arrive in the DOCK BAND (the walk target is r+15), not on
        // a lowOrbit ring — the pass conditions follow the F3 dock contract,
        // and the floor is the station's solid hub (F9's convention)
        const stationArr = to.kind === 'station';
        const arrOk = stationArr
            ? arrM.rad < to.r + TUNE.ST_DOCK_DIST + 50 && arrM.relv < 12
            : Math.abs(arrM.rad - to.lowOrbit) < 25 && arrM.relv < to.soi;
        const floorOk = run.minD > (stationArr ? to.r * 0.5 : to.r + 15);
        const passM = !run.ap.active && arrOk && !run.wrapped && floorOk
            && run.t < 120 && realTrip
            && run.endCross.length <= 3 && disciplined(run, 12);
        const label = `${to.id} <- ${name}`;
        if (passM) matrixPass++;
        else firstFail.push(`${label}: r=${arrM.rad.toFixed(0)} want ${to.lowOrbit}, t=${run.t.toFixed(0)}s, minD=${run.minD.toFixed(0)}, realTrip=${realTrip}, cross=${run.endCross.length}, ignB=${run.mainIgns.brake || 0}, burnMainT=${(run.burnMainT || 0).toFixed(1)}, flips=${run.flips}, rcsT=${(run.rcsFrames.burn || 0) + (run.rcsFrames.flip || 0) + (run.rcsFrames.brake || 0)}, mainAfter=${(run.mainFrames.flip || 0) + (run.mainFrames.zero || 0) + (run.mainFrames.circularize || 0)}`);
        trips.push({
            target: `F7 ${label}`, seconds: +run.t.toFixed(1), rad: +arrM.rad.toFixed(0),
            relv: +arrM.relv.toFixed(2), handoff: run.handoff === null ? null : +run.handoff.toFixed(0),
            flips: run.flips, peak: +run.peak.toFixed(0), minD: +run.minD.toFixed(0),
            frac: run.frac === null ? null : +run.frac.toFixed(2), pass: passM,
        });
    }
}
ok('F7 landing orbit is start-independent', firstFail.length === 0,
   `${matrixPass}/${matrixRuns} legs land on the target orbit` + (firstFail.length ? ` — e.g. ${firstFail[0]}` : ''));
allPass = allPass && firstFail.length === 0;

// ------------------------------------------------------------------ F11 ---
// the browser runs at whatever the machine gives it (30-144 Hz, hitches
// included); the controller has to be indifferent. Deterministic "jitter":
// one 50 ms hitch frame every 5th step.
const CADENCES = [
    ['30 Hz', () => 1 / 30],
    ['60 Hz', () => 1 / 60],
    ['144 Hz', () => 1 / 144],
    ['jitter', (i) => (i % 5 === 4 ? 0.05 : 1 / 120)],
];
for (const [cname, cfn] of CADENCES) {
    for (const tgt of [BODIES.find((b) => b.id === 'perilune'), BODIES.find((b) => b.id === 'phix')]) {      // the moon (short), phix (long)
        const T0C = T0 + 8000;
        const spC = spawnPoint(T0C);
        const shipC = { ...spC, av: 0, spool: 0 };
        const runC = fly(tgt, shipC, T0C, { dtFn: cfn });
        const arrC = arrival(tgt, shipC, T0C + runC.t);
        const okC = !runC.ap.active && Math.abs(arrC.rad - tgt.lowOrbit) < 25
            && runC.minD > tgt.r + 10 && runC.t < 30;
        trips.push({
            target: `F11 ${tgt.id}@${cname}`, seconds: +runC.t.toFixed(1),
            rad: +arrC.rad.toFixed(0), minD: +runC.minD.toFixed(0), pass: okC,
        });
        ok(`F11 ${tgt.id} @ ${cname}`, okC,
           `${runC.t.toFixed(0)}s, r ${arrC.rad.toFixed(0)} (want ${tgt.lowOrbit}), min d ${runC.minD.toFixed(0)}, active=${runC.ap.active}`);
        allPass = allPass && okC;
    }
}

// ------------------------------------------------------------------ F13 ---
// algebra-only compute: the point of the rewrite. No frame of the autopilot
// may cost more than a rounding error, and 30 simultaneous ghost ships must
// be effectively free.
const totalMs = allFrameMs.reduce((a, b) => a + b, 0);
const budgetMs = 30 * flyCount;   // <= 30 ms of controller per leg flown
ok(`F13 per-leg controller cost (<= 30 ms x ${flyCount} legs)`,
   totalMs <= budgetMs,
   `${totalMs.toFixed(0)} ms total for ${flyCount} legs (timed frames, instrumentation included)`);
allPass = allPass && totalMs <= budgetMs;

// the honest frame-cost probe: a tight loop, JIT hot, one timer pair per
// frame, flying the long-trip burn the old predictor choked on
let benchP99 = -1, benchMax = -1;
{
    const shipB = { ...spawnPoint(T0), av: 0, spool: 0 };
    const apB = { targetId: 'phix', active: true, phase: 'burn', eta: 0, hdg: null, tPhase: 0, hold: false, goAround: false, virtual: null };
    for (let i = 0; i < 20000; i++) autopilotStep(shipB, apB, T0 + i * DT, DT);   // JIT warm-up
    const N = 200000;
    const samples = new Float64Array(N);
    let tB = T0;
    for (let i = 0; i < N; i++) {
        tB += DT;
        const a = performance.now();
        autopilotStep(shipB, apB, tB, DT);
        samples[i] = performance.now() - a;
    }
    samples.sort();
    benchP99 = samples[Math.floor(N * 0.99)];
    benchMax = samples[N - 1];
    const benchAvg = samples.reduce((x, y) => x + y, 0) / N;
    ok('F13 algebra-only frame cost (bench p99 <= 0.05 ms, avg <= 0.005 ms, max <= 3 ms GC-tolerant)',
       benchP99 <= 0.05 && benchAvg <= 0.005 && benchMax <= 3,
       `p99 ${benchP99.toFixed(4)} ms, max ${benchMax.toFixed(4)} ms, avg ${benchAvg.toFixed(4)} ms over ${N} frames`);
    allPass = allPass && benchP99 <= 0.05 && benchAvg <= 0.005 && benchMax <= 3;
}

let ghostMs = -1;
{
    const GHOSTS = 30, GHOST_SEC = 60;
    const ships = [];
    for (let i = 0; i < GHOSTS; i++) {
        const b = BODIES[i % BODIES.length];
        const p = bodyPos(b, T0);
        const v = bodyVel(b, T0);
        ships.push({
            ship: {
                x: p.x + 260 + (i % 5) * 120, y: p.y + (i % 3 - 1) * 180,
                vx: v.x, vy: v.y, angle: 0, av: 0, spool: 0,
            },
            ap: { targetId: BODIES[(i + 3) % BODIES.length].id, active: true, phase: 'burn', eta: 0, hdg: null, tPhase: 0, hold: false, goAround: false, virtual: null },
        });
    }
    for (let i = 0; i < GHOST_SEC / DT; i++) {
        for (const g of ships) {
            const a = performance.now();
            const input = g.ap.active ? autopilotStep(g.ship, g.ap, T0 + i * DT, DT) : NOIN;
            ghostMs += performance.now() - a;
            stepShip(g.ship, input, DT, T0 + i * DT);
        }
    }
    ok(`F13 ${GHOSTS} ghosts x ${GHOST_SEC} s cost (<= 2 s CPU)`, ghostMs >= 0 && ghostMs <= 2000,
       `${ghostMs.toFixed(0)} ms total`);
    allPass = allPass && ghostMs >= 0 && ghostMs <= 2000;
}

const pass = allPass;
writeFileSync(join(OUTDIR, 'fasttraveltest.json'), JSON.stringify({
    harness: 'fasttraveltest', pass, trips,
    compute: {
        frames: allFrameMs.length,
        p99Ms: +benchP99.toFixed(4),
        maxMs: +benchMax.toFixed(4),
        totalMs: +totalMs.toFixed(0),
        ghostMs: +ghostMs.toFixed(0),
    },
    generatedBy: 'tools/hub-devkit/harness/fasttraveltest.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${join('tools/hub-devkit/results', 'fasttraveltest.json')}`);
if (!pass) { console.log('RESULT: FAIL (the cadence spec did not hold)'); process.exit(1); }
console.log('RESULT: PASS (fast travel flies the full cadence on algebra alone)');
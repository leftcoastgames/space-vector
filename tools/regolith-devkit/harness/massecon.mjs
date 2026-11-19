#!/usr/bin/env node
// massecon — the fuel-mass economy as an executable spec (Step 0.3 of the
// Sortie testable path, docs/Regolith_Sortie_Test_Plan.md §3, §5).
//
// Carries the LAUNCH ship/world constants in real units until M2 moves them
// into regolith/config.js (massecon then imports that file and this one is
// retired to an archivist). From the constants it derives everything else —
// burn rates from Isp, hover times, the ascent-capacity curve — and asserts
// the economy's shape invariants from the design doc §5:
//
//   A1 feel-continuity : loaded TWR at moon reference in [2.3, 2.7];
//                        mainAccel in [23, 27] px/s² (the live feel, re-derived)
//   A2 pacing          : full-throttle endurance in [15, 60] s;
//                        hover time full tank in [30, 150] s, quarter tank in [8, 60] s
//   A3 plateau         : capacity == hold cap over a contiguous fuel band >= 20% of tank
//   A4 the trade       : full tank + full hold banks with <= 30% tank left (tight but
//                        possible); at 70% tank + full hold the climb FAILS —
//                        "burn fuel, lift more" is a real lesson, not a caption
//   A5 legibility      : the plateau's lower edge (hold-limited -> physics-limited)
//                        sits in [0.55, 0.90] of the tank — the optimum is interior,
//                        never at either extreme
//
//   node tools/regolith-devkit/harness/massecon.mjs        # asserts + tables + JSON
//
// Exit 0 only when every assert passes. Deterministic: no RNG anywhere.

import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, mkdirSync } from 'node:fs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const RESULTS = join(TOOLDIR, '..', 'results');

// ----- units -----
export const UNITS = {
    PX_PER_M: 6,          // world scale (terrain.js: "moon gravity ~1.62 m/s² x 6")
    G0: 9.80665,          // standard gravity, for Isp <-> exhaust velocity
};

// ----- world (moon reference; heavier worlds are future WORLDS entries) -----
export const WORLD_MOON = {
    name: 'MOON REFERENCE',
    gravPx: 10,                                  // px/s² (live LEVELS grav)
    get gravMs() { return this.gravPx / UNITS.PX_PER_M; },   // ≈ 1.667 m/s²
    climbPx: 940,                                // touchdown ~y940 -> bank at y<0
    get climbM() { return this.climbPx / UNITS.PX_PER_M; },  // ≈ 156.7 m
};

// ----- launch ship (proposed; feel-continuous with the live build) -----
export const SHIP_LAUNCH = {
    name: 'RL-1 Gervin (launch probe, proposed)',
    dryMassKg: 600,
    fuelCapacityKg: 400,
    holdCapacityKg: 350,      // volatile cargo cap (kg)
    mainThrustN: 4200,        // -> accel 4.2 m/s² = 25.2 px/s² loaded (live: 25.05)
    mainIspS: 18,             // -> mdot ≈ 23.8 kg/s, full burn ≈ 16.8 s
    rcsThrustN: 478,          // PB maneuvering thrusters, quartered (live: 28.75 units)
    rcsIspS: 22,              // cold-gas attitude/translation reserve
};

// CONT-PHYSICS
// ----- physics -----
const mdot = (thrustN, ispS) => thrustN / (ispS * UNITS.G0);          // kg/s
const accelMs = (thrustN, massKg) => thrustN / massKg;                // m/s²
const accelPx = (thrustN, massKg) => (thrustN / massKg) * UNITS.PX_PER_M; // px/s²

// Climb sim: full throttle from rest at touchdown altitude, no gravity losses
// beyond the constant field. Returns reach + margins. dt = 1/60.
function climbSim(fuelKg, cargoKg, world = WORLD_MOON, ship = SHIP_LAUNCH) {
    const dt = 1 / 60;
    const burn = mdot(ship.mainThrustN, ship.mainIspS);
    let mass = ship.dryMassKg + Math.max(0, fuelKg) + Math.max(0, cargoKg);
    let fuel = Math.max(0, fuelKg);
    let yPx = 0, vMs = 0, t = 0, apexPx = 0;
    while (t < 600) {
        if (fuel <= 0) break;
        const a = accelMs(ship.mainThrustN, mass) - world.gravMs;
        vMs += a * dt;
        yPx += vMs * UNITS.PX_PER_M * dt;
        if (yPx > apexPx) apexPx = yPx;
        if (vMs < 0) break;                      // falling back: apex passed
        fuel -= burn * dt;
        mass = ship.dryMassKg + fuel + cargoKg;
        t += dt;
        if (yPx >= world.climbPx) {
            return { reached: true, apexPx, timeS: t, fuelLeftKg: fuel, margin: fuel / ship.fuelCapacityKg };
        }
    }
    return { reached: false, apexPx, timeS: t, fuelLeftKg: Math.max(0, fuel), margin: 0 };
}

// Max cargo that still banks, for a given fuel load (binary search on reach).
function maxCargo(fuelKg, world = WORLD_MOON, ship = SHIP_LAUNCH) {
    const hold = ship.holdCapacityKg;
    if (!climbSim(fuelKg, 0, world, ship).reached) return 0;
    if (climbSim(fuelKg, hold, world, ship).reached) return hold;
    let lo = 0, hi = hold;
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (climbSim(fuelKg, mid, world, ship).reached) lo = mid; else hi = mid;
    }
    return Math.floor(lo);
}

// Hover endurance at a given fuel load (throttle = g/a, constant mass approx).
function hoverS(fuelKg, ship = SHIP_LAUNCH, world = WORLD_MOON) {
    const mass = ship.dryMassKg + fuelKg;
    const throttle = world.gravMs / accelMs(ship.mainThrustN, mass);
    const burn = throttle * mdot(ship.mainThrustN, ship.mainIspS);
    return fuelKg / burn;
}

// ----- sweep + tables -----
const S = SHIP_LAUNCH, W = WORLD_MOON;
const mainBurn = mdot(S.mainThrustN, S.mainIspS);
const rcsBurn = mdot(S.rcsThrustN, S.rcsIspS);
const loadedMass = S.dryMassKg + S.fuelCapacityKg;
const twrLoaded = accelMs(S.mainThrustN, loadedMass) / W.gravMs;
const enduranceS = S.fuelCapacityKg / mainBurn;

const N = 20;
const curve = [];
for (let i = 1; i <= N; i++) {
    const f = Math.round((i / N) * S.fuelCapacityKg);
    curve.push({ fuelKg: f, frac: f / S.fuelCapacityKg, maxCargoKg: maxCargo(f) });
}
const hoverTable = [1, 0.75, 0.5, 0.25].map((frac) => ({
    frac, fuelKg: Math.round(frac * S.fuelCapacityKg), hoverS: +hoverS(frac * S.fuelCapacityKg).toFixed(1),
}));
const marginTable = curve.map((c) => {
    const r = climbSim(c.fuelKg, S.holdCapacityKg);
    return { fuelKg: c.fuelKg, frac: c.frac, reached: r.reached, margin: r.reached ? +r.margin.toFixed(3) : null };
});

// ----- asserts: the economy shape spec (design doc §5 intent) -----
const assertBand = (name, v, lo, hi) => ({ name, pass: v >= lo && v <= hi, value: +v.toFixed(3), band: [lo, hi] });
const accelLoadedPx = accelPx(S.mainThrustN, loadedMass);
const fullHoverS = hoverS(S.fuelCapacityKg);
const quarterHoverS = hoverS(S.fuelCapacityKg * 0.25);

let lowerEdge = null;
let plateauRun = 0, bestRun = 0;
for (const c of curve) {
    if (c.maxCargoKg >= S.holdCapacityKg) {
        if (lowerEdge === null) lowerEdge = c.frac;
        plateauRun++;
        if (plateauRun > bestRun) bestRun = plateauRun;
    } else plateauRun = 0;
}
const plateauWidthFrac = (bestRun - 1) / N;   // conservative: points strictly inside
const fullFull = climbSim(S.fuelCapacityKg, S.holdCapacityKg);
const midFull = climbSim(S.fuelCapacityKg * 0.70, S.holdCapacityKg);

const asserts = [
    assertBand('A1 loaded TWR (feel continuity)', twrLoaded, 2.3, 2.7),
    assertBand('A1 mainAccel px/s² (feel continuity)', accelLoadedPx, 23, 27),
    assertBand('A2 full-throttle endurance s', enduranceS, 15, 60),
    assertBand('A2 hover full tank s', fullHoverS, 30, 150),
    assertBand('A2 hover quarter tank s', quarterHoverS, 8, 60),
    { name: 'A3 plateau width >= 20% of tank', pass: plateauWidthFrac >= 0.20, value: +plateauWidthFrac.toFixed(3), band: [0.2, 1] },
    { name: 'A4 full tank + full hold banks, <=30% left', pass: fullFull.reached && fullFull.margin <= 0.30, value: fullFull.reached ? +fullFull.margin.toFixed(3) : 'FAIL', band: [0, 0.3] },
    { name: 'A4 70% tank + full hold fails to bank', pass: !midFull.reached, value: midFull.reached ? 'climbs' : `apex ${Math.round(midFull.apexPx)}/${W.climbPx}px`, band: ['apex<climb'] },
    assertBand('A5 plateau lower edge (interior optimum)', lowerEdge, 0.55, 0.9),
];

// ----- report -----
console.log(`== regolith massecon :: ${S.name} @ ${W.name} ==`);
console.log(`units: ${UNITS.PX_PER_M} px/m, g0 ${UNITS.G0} | grav ${W.gravPx} px/s² (${W.gravMs.toFixed(3)} m/s²) | climb ${W.climbPx} px (${W.climbM.toFixed(1)} m)`);
console.log(`mass: dry ${S.dryMassKg} + fuel ${S.fuelCapacityKg} = ${loadedMass} kg loaded; hold ${S.holdCapacityKg} kg`);
console.log(`main: ${S.mainThrustN} N @ Isp ${S.mainIspS}s -> mdot ${mainBurn.toFixed(2)} kg/s, endurance ${enduranceS.toFixed(1)} s, TWR ${twrLoaded.toFixed(2)}`);
console.log(`rcs:  ${S.rcsThrustN} N @ Isp ${S.rcsIspS}s -> mdot ${rcsBurn.toFixed(2)} kg/s`);
console.log(`\nascent capacity (max cargo that still banks):`);
console.log('fuel%   kg    maxCargo');
for (const c of curve) console.log(`${String(Math.round(c.frac * 100)).padStart(4)}% ${String(c.fuelKg).padStart(4)}  ${String(c.maxCargoKg).padStart(6)} kg`);
console.log(`\nmargin at full hold (fuel left at apex / tank):`);
for (const m of marginTable) console.log(`${String(Math.round(m.frac * 100)).padStart(4)}%  ${m.reached ? ('margin ' + m.margin) : 'cannot bank'}`);
console.log(`\nhover endurance: ${hoverTable.map((h) => `${Math.round(h.frac * 100)}% tank -> ${h.hoverS}s`).join(' | ')}`);
console.log(`\nplateau: lower edge ${(lowerEdge * 100).toFixed(0)}% tank, width ${(plateauWidthFrac * 100).toFixed(0)}% of tank`);

let pass = true;
for (const a of asserts) {
    if (!a.pass) pass = false;
    console.log(`${a.pass ? 'PASS' : 'FAIL'}  ${a.name}  (value ${a.value}, band ${JSON.stringify(a.band)})`);
}
mkdirSync(RESULTS, { recursive: true });
const outPath = join(RESULTS, 'massecon.json');
writeFileSync(outPath, JSON.stringify({
    units: UNITS, world: { ...W, gravMs: W.gravMs, climbM: W.climbM }, ship: S,
    derived: { mainBurnKgS: +mainBurn.toFixed(3), rcsBurnKgS: +rcsBurn.toFixed(3), loadedMassKg: loadedMass, twrLoaded: +twrLoaded.toFixed(3), enduranceS: +enduranceS.toFixed(1), fullHoverS: +fullHoverS.toFixed(1) },
    capacityCurve: curve, marginAtFullHold: marginTable, hoverTable,
    plateau: { lowerEdgeFrac: lowerEdge, widthFrac: +plateauWidthFrac.toFixed(3) },
    asserts, pass, generatedBy: 'tools/regolith-devkit/harness/massecon.mjs',
}, null, 2));
console.log(`\nverdict JSON: ${outPath}`);
if (!pass) { console.log('RESULT: FAIL (economy shape drifted — retune SHIP_LAUNCH or WORLD_MOON)'); process.exit(1); }
console.log('RESULT: PASS (launch economy matches the spec)');



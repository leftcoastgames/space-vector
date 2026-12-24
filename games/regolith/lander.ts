/**
 * lander — the probe: a hex pod with sprung legs, config-driven real-unit physics (Sortie M2).
 * Produces: Lander (integration, the mass/fuel model, the kinematic anchor, verdicts via the ONE classifier) plus hullVerdict/landingVerdict and the renderer.
 * Consumes: config's SHIPS/UNITS, terrain's solidity/slope, the controls' sample(), the scene's yield/hull hooks.
 */
// M2 probe retrofit: the ship is a hexagonal pod that extends a pair of
// landing legs down. Config-driven physics (config.js SHIPS.RL1): real units
// under the hood (kg, newtons, Isp) expressed in px world units through the
// 6 px/m scale. The mass model is dry + fuel + cargo -- fuel is tracked in
// MASS and burns through Isp (main and RCS have separate rates), so a heavy
// probe genuinely flies heavier: TWR sags as the tank fills and rises as it
// burns. Thrust values in SHIPS.RL1 are derived for exact feel identity with
// the pre-M2 chevron (TUNE main 253/10.1 = 25.0495 px/s^2 at the 1000 kg
// reference load) -- proven by the simtrace --expect baseline.
import { LEVELS } from './terrain.js';
import type { LevelSpec, Regolith } from './terrain.js';
import { SHIPS, UNITS } from './config.js';
import type { ShipSpec } from './config.js';
import type { RegolithScene } from './regolith.js';

export const LAND_VERDICTS = {
    VSAFE: 0,      // clean touchdown
    VDAMAGED: 1,   // survivable hard/bad landing
    VCRASHED: 2,   // hull impact / smash
    VOFFTARGET: 3  // soft touchdown outside the zone -- sortie lost
};

export const THRESH = {
    vLand: 26,    // px/s vertical for a clean landing
    vDamage: 52,  // px/s vertical where it lands hard
    hLand: 20,    // px/s horizontal for a clean landing
    hDamage: 42,  // px/s horizontal where it skids/tips
    tiltLand: 18 * Math.PI / 180,
    tiltDamage: 38 * Math.PI / 180,
    yieldImpact: 40, // px/s vertical at first contact that bends a leg
    slopeOK: 0.34,   // slope fraction for clean landing
    slopeDamage: 0.6 // slope fraction that counts as damage
};

/** Wrap an angle into (-PI, PI]. */
export function angleNorm(a: number): number {
    let x = a % (Math.PI * 2);
    if (x > Math.PI) x -= Math.PI * 2;
    if (x < -Math.PI) x += Math.PI * 2;
    return x;
}

/**
 * Hull-survival verdict for a touchdown state at surface x with approach
 * velocity (vx, vy) and hull tilt (radians, already normalized + abs'd):
 * CRASHED past the hard limits, DAMAGED past a damage threshold, else SAFE.
 * The ONE classifier — the live touchdown (Lander.assessLanding) and the
 * prediction's forward sim (verdictAt / verdictAtHull / the PNR search) all
 * read it, so the prediction can never disagree with the verdict it predicted
 * (the old three hand-rolled copies could drift, and a drifting PNR lies).
 */
/** The hull-survival verdict — the ONE classifier shared by the live touchdown and the prediction, so a PNR can never lie. */
export function hullVerdict(terrain: Regolith, x: number, vx: number, vy: number, tilt: number): number {
    if (vy > 110 || tilt > 60 * Math.PI / 180) return LAND_VERDICTS.VCRASHED;
    const slopePenalty = Math.abs(terrain.slopeAt(x | 0, 6)) / 6;
    if (vy > THRESH.vDamage || Math.abs(vx) > THRESH.hDamage || tilt > THRESH.tiltDamage || slopePenalty > THRESH.slopeDamage) return LAND_VERDICTS.VDAMAGED;
    if (vy > THRESH.vLand || Math.abs(vx) > THRESH.hLand || tilt > THRESH.tiltLand || slopePenalty > THRESH.slopeOK) return LAND_VERDICTS.VDAMAGED;
    return LAND_VERDICTS.VSAFE;
}

/**
 * Full verdict: hull survival (hullVerdict) gated by zone success — a soft
 * touchdown outside the pads/target is VOFFTARGET (sortie lost, hull intact).
 */
/** The full verdict: hull survival gated by zone success (a soft touchdown off-zone is VOFFTARGET). */
export function landingVerdict(terrain: Regolith, level: LevelSpec, x: number, y: number, vx: number, vy: number, tilt: number): number {
    let onZone = false;
    if (level.pads && level.pads.length > 0) {
        for (let p of level.pads) {
            if (x >= p.x0 && x <= p.x1) onZone = true;
        }
    }
    if (level.target) {
        let d = Math.hypot(x - level.target.cx, y - level.target.cy);
        if (d <= level.target.r) onZone = true;
    }
    if (!onZone) return LAND_VERDICTS.VOFFTARGET;
    return hullVerdict(terrain, x, vx, vy, tilt);
}

// skid contact depth below hull center (the foot rest position). The
// ballistic predictor probes the ground at this depth.
export const WINGTIP_Y = 35;   // skid rest depth below hull center (M2h 45°
                               // legs: mount y 14.72 + legRest 20); the
                               // predictor's ground-contact offset

// hex pod hull: 6-vertex outline, y-down local coords, ~40 px wide.
// The two BOTTOM vertices (index 3 right, 4 left) sit beside the leg mounts
// -- while a leg has contact, its neighbor vertex is the suspension point,
// not a hull impact (see integrate()).
// M2g: a REGULAR hexagon -- all six sides equal. Circumradius 17 with flat
// top/bottom and points left/right: vertices at (+/-17, 0) and (+/-8.5,
// +/-14.72) -- 34 x 29.4 px, near-identical footprint to the old hull so the
// silhouette mass (and feel) carries over. The two bottom vertices are the
// suspension-side vertices (see integrate()'s crash-check exemption).
const HEX_R = 17;
const HX = HEX_R / 2;           // 8.5
const HY = HEX_R * Math.sqrt(3) / 2;   // 14.72
const HULL_PTS = [
    { x: -HX, y: -HY }, { x: HX, y: -HY }, { x: HEX_R, y: 0 },
    { x: HX, y: HY }, { x: -HX, y: HY }, { x: -HEX_R, y: 0 }
];
const HULL_PIPS = [[-5, -10], [5, -10]];        // nose marker pips
const LEG_MOUNTS = [[-HX, HY], [HX, HY]];       // the two bottom vertices
const RCS_PORTS = [
    [-HX, -HY, -0.707, -0.707],   // upper-left vertex, exhaust up-left
    [HX, -HY, 0.707, -0.707],     // upper-right vertex, exhaust up-right
    [-HEX_R, 2, -0.707, 0.707],   // left point, exhaust down-left
    [HEX_R, 2, 0.707, 0.707]      // right point, exhaust down-right
];
const DRILL_MOUNT = { x: 0, y: 8 };             // reserved: M3 drill deploys here

// ship identity: the phosphor wireframe look (PB heritage), hex pod edition.
// Same stroke/pip colors, same hard-snap 80ms flicker on every plume.
const SHIP_STROKE = 0x5fff8a;
const SHIP_PIP = 0xaaffcc;
const FLAME_COLOR = 0xff8800;
const RCS_COLOR = 0xbfffd0;
const LEG_COLOR = 0x4fd8a0;

/** A point in the hull's local frame (also used for local<->world results). */
export interface LocalPt {
    x: number;
    y: number;
}

/** One landing leg (strut) and its suspension state. */
export interface Leg {
    /** mount position, local frame */
    x: number;
    y: number;
    comp: number;
    stress: number;
    yield: boolean;
    contact: boolean;
}

/** An RCS port candidate in selectRcsPorts (port + exhaust axis, local frame). */
interface PortCand {
    px: number;
    py: number;
    exx: number;
    exy: number;
    dot: number;
}

/** A firing RCS port in world coords (rcsFired): nozzle base + exhaust direction. */
interface RcsPort {
    nx: number;
    ny: number;
    ex: number;
    ey: number;
}

/** One scrape spark. */
interface Spark {
    x: number;
    y: number;
    life: number;
}

// discrete plume flicker: a new size every ~80ms, hard snap (PB parity).
// time is Phaser ms; phase staggers the ports so they never pulse in sync.
/** Discrete plume flicker: a new size every ~80ms, hard snap (PB parity); the phase staggers the ports. */
function flick(time: number, phase: number): number {
    return [0.55, 0.8, 1.0][Math.floor(time / 80 + phase) % 3];
}

/** The probe: rigid-body flight, the dry+fuel+cargo mass model, sprung legs and the M3h kinematic anchor. */
export class Lander {
    declare scene: RegolithScene;
    declare shipCfg: ShipSpec;
    declare x: number;
    declare y: number;
    declare vx: number;
    declare vy: number;
    declare angle: number;
    declare angularVel: number;
    // mass model (M2): dry + fuel + cargo, all kg
    declare fuelKg: number;
    declare cargoKg: number;
    declare massKg: number;
    declare noBurn: boolean;
    // derived accelerations in px world units (recomputed as mass changes)
    declare mainAccel: number;
    declare rcsAccel: number;
    // hex hull geometry (local coords, y-down)
    declare hull: LocalPt[];
    declare drillMount: LocalPt;
    // drill (M3e): deploy animation + siphon render state, driven by the scene
    declare drilling: boolean;
    declare drillExt: number;
    // M3h kinematic anchor: the settle window ends in a pinned rest state
    declare anchored: boolean;
    declare settleT: number;
    declare anchorSurfY: number;
    declare burialPx: number;
    declare mounts: LocalPt[];
    declare legRest: number;
    declare legMin: number;
    declare legK: number;
    declare legDamp: number;
    declare inertia: number;
    declare legSpan: number;
    declare legs: Leg[];
    declare dead: boolean;
    declare onGround: boolean;
    declare hadContact: boolean;
    declare impactVy: number;
    declare impactVx: number;
    declare impactAngle: number;
    declare bodyGfx: Phaser.GameObjects.Graphics;
    declare flameGfx: Phaser.GameObjects.Graphics;
    declare scrapeGfx: Phaser.GameObjects.Graphics;
    declare spool: number;      // PB spool lag: thrust output fraction 0..1
    declare thrusting: boolean;
    declare rcsFired: RcsPort[];      // RCS ports firing this frame (for plumes)
    declare rcsActive: boolean;  // true while thrusters burn (drives the hiss)
    declare rcsUse: number;         // maneuvering magnitude this frame (drives RCS fuel)
    declare jetAcc: number;         // jettison stage timer (M2f)
    declare scrapeSparks: Spark[];

    constructor(scene: RegolithScene, x: number, y: number, vx: number, vy: number) {
        this.scene = scene;
        const ship = scene.ship || SHIPS.RL1;   // config-driven (scene.ship wins)
        this.shipCfg = ship;
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0;
        this.angularVel = 0;

        // mass model (M2): dry + fuel + cargo, all kg. Launches with a full
        // tank. massKg feeds every force division in the sim -- the TWR sag
        // IS the economy.
        this.fuelKg = ship.fuelCapacityKg;
        this.cargoKg = 0;
        this.massKg = ship.dryMassKg + this.fuelKg + this.cargoKg;
        // noBurn: identity-baseline flag for the simtrace harness (fuel is
        // frozen so the flight reproduces the pre-fuel reference exactly)
        this.noBurn = false;

        // derived accelerations in px world units (recomputed as mass changes)
        this.mainAccel = this.accelMain(this.massKg);
        this.rcsAccel = this.accelRcs(this.massKg);

        // hex hull geometry (local coords, y-down)
        this.hull = HULL_PTS.map(p => ({ x: p.x, y: p.y }));
        this.drillMount = { ...DRILL_MOUNT };
        // drill (M3e): deploy animation + siphon render state, driven by the scene
        this.drilling = false;
        this.drillExt = 0;
        // M3h kinematic anchor: the settle window ends in a pinned rest state
        this.anchored = false;
        this.settleT = 0;
        this.anchorSurfY = 0;
        this.burialPx = 0;

        // two extending legs: hidden spring-damper skids hung below the hull,
        // rendered as struts whose length shows the suspension travel. Mounts
        // sit high so the rest position puts the skids exactly at SKID_Y.
        // Travel is capped at 4px so the adjacent hull vertices never sink.
        this.mounts = [
            { x: LEG_MOUNTS[0][0], y: LEG_MOUNTS[0][1] },
            { x: LEG_MOUNTS[1][0], y: LEG_MOUNTS[1][1] }
        ];
        this.legRest = ship.legTune.rest;    // skid travel at rest (foot at SKID_Y)
        this.legMin = ship.legTune.min;      // fully compressed
        // legacy-exact scaling: the suspension coefficients are defined per
        // pre-M2 mass unit (0.0101 legacy units per kg) so the ride feel is
        // byte-identical at the reference load.
        // M3g: kPerKg/dPerKg are applied against the LIVE mass every frame
        // (see integrate) so static equilibrium sits ~2 px inside the travel
        // at ANY load — the old once-at-spawn tuning bottomed the legs under
        // cargo and the hull sank through the pads once landings stopped
        // freezing the probe.
        this.legK = ship.legTune.kPerKg * this.massKg;      // spring FORCE per px
        this.legDamp = ship.legTune.dPerKg * this.massKg;   // damping FORCE per px/s
        this.inertia = 52.52 * this.massKg;  // leg torque response preserved
        this.legSpan = 20;   // feet splayed 45° out from their mounts (M2h):
                             // horizontal offset == vertical drop (legRest)
        this.legs = this.mounts.map(m => ({ x: m.x, y: m.y, comp: 0, stress: 0, yield: false, contact: false }));

        this.dead = false;
        this.onGround = false;
        this.hadContact = false;
        this.impactVy = 0;
        this.impactVx = 0;
        this.impactAngle = 0;

        this.bodyGfx = scene.add.graphics().setDepth(11);
        this.flameGfx = scene.add.graphics().setDepth(10);
        this.scrapeGfx = scene.add.graphics().setDepth(12);
        this.spool = 0;      // PB spool lag: thrust output fraction 0..1
        this.thrusting = false;
        this.rcsFired = [];      // RCS ports firing this frame (for plumes)
        this.rcsActive = false;  // true while thrusters burn (drives the hiss)
        this.rcsUse = 0;         // maneuvering magnitude this frame (drives RCS fuel)
        this.jetAcc = 0;         // jettison stage timer (M2f)
        this.scrapeSparks = [];
        this.render(0);
    }

    // derived accelerations (px/s^2) at a given total mass
    accelMain(massKg: number): number { return (this.shipCfg.mainThrustN / massKg) * UNITS.PX_PER_M; }
    accelRcs(massKg: number): number { return (this.shipCfg.rcsThrustN / massKg) * UNITS.PX_PER_M; }

    // fuel mass flow (kg/s) at full throttle for each system
    mdotMain(): number { return this.shipCfg.mainThrustN / (this.shipCfg.mainIspS * UNITS.G0); }
    mdotRcs(): number { return this.shipCfg.rcsThrustN / (this.shipCfg.rcsIspS * UNITS.G0); }

    /** World -> hull-local. */
    worldToLocal(wx: number, wy: number): LocalPt {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let dx = wx - this.x, dy = wy - this.y;
        return { x: dx * c + dy * s, y: -dx * s + dy * c };
    }
    /** Hull-local -> world. */
    localToWorld(lx: number, ly: number): LocalPt {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        return { x: this.x + lx * c - ly * s, y: this.y + lx * s + ly * c };
    }

        // fire the 1-2 RCS ports whose thrust axis best matches the desired
    // acceleration direction given the current facing. Records the firing
    // nozzles; the vector plume is drawn from the record (PB logic verbatim).
    /** Fires the 1-2 RCS ports whose thrust axis best matches the wanted direction; the plume draws from the record. */
    selectRcsPorts(dirX: number, dirY: number): void {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let ports = RCS_PORTS
            .map(([px, py, exx, exy]): PortCand => {
                let tx = -(exx * c - exy * s), ty = -(exx * s + exy * c); // thrust axis
                return { px, py, exx, exy, dot: tx * dirX + ty * dirY };
            })
            .filter(p => p.dot >= 0.45)
            .sort((a, b) => b.dot - a.dot)
            .slice(0, 2);
        for (let p of ports) {
            let nx = this.x + (p.px * c - p.py * s);
            let ny = this.y + (p.px * s + p.py * c);
            let ex = p.exx * c - p.exy * s, ey = p.exx * s + p.exy * c;
            this.rcsFired.push({ nx, ny, ex, ey });
        }
    }

    /** Re-poses the probe for a retry: fresh tank, cleared legs and latches. */
    resetForRetry(x: number, y: number, vx: number, vy: number): void {
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0; this.angularVel = 0;
        this.dead = false;
        this.onGround = false;
        this.hadContact = false;
        this.fuelKg = this.shipCfg.fuelCapacityKg;   // fresh tank
        this.cargoKg = 0;
        this.massKg = this.shipCfg.dryMassKg + this.fuelKg + this.cargoKg;
        this.spool = 0;
        this.rcsFired = [];
        this.rcsActive = false;
        this.rcsUse = 0;
        this.jetAcc = 0;
        this.scrapeSparks = [];
        for (let L of this.legs) { L.comp = 0; L.stress = 0; L.contact = false; }
        this.render(0);
    }

    /** The frame: attitude, shared fuel (main/RCS mdot), the spool, jettison, the anchor gate, then substepped integration. */
    update(time: number, dt: number, grav: number): void {
        if (this.dead) return;
        let inp = this.scene.controls.sample();

        // attitude: PB scheme -- accelerate toward the key, spin cap, no
        // auto-damping. Stab (default on) brakes with attitude authority
        // (PB's 0.7 factor) once the key is released.
        this.angularVel += inp.rot * this.shipCfg.rotAccel * dt;
        this.angularVel = Math.max(-this.shipCfg.maxRot, Math.min(this.shipCfg.maxRot, this.angularVel));
        if (!inp.rot && this.scene.controls.stab) {
            let brake = this.shipCfg.rotAccel * 0.7 * dt;
            if (Math.abs(this.angularVel) <= brake) this.angularVel = 0;
            else this.angularVel -= Math.sign(this.angularVel) * brake;
        }
        this.angle += this.angularVel * dt;

        // fuel (M2d): propellant is shared -- the engine burns at main mdot
        // through the spool, the maneuvering thrusters at RCS mdot on input.
        // An empty tank cuts both: the spool decays and the thrust block
        // gates off (the sound dies through the updateEngine alive hook).
        const hasFuel = this.noBurn || this.fuelKg > 0;

        // RCS maneuvering thrusters: screen-relative translation (W is always
        // screen-up), instant -- no spool (PB parity)
        this.rcsFired = [];
        this.rcsActive = false;
        this.rcsUse = 0;
        if ((inp.rcsX || inp.rcsY) && hasFuel && !this.anchored) {
            this.rcsUse = Math.min(1.5, Math.hypot(inp.rcsX, inp.rcsY) + Math.abs(inp.rot) * 0.5);
            this.vx += inp.rcsX * this.rcsAccel * dt;
            this.vy += inp.rcsY * this.rcsAccel * dt;
            this.rcsActive = true;
            // half of frames record a puff so the plumes flicker (PB parity)
            if (Math.random() < 0.5) this.selectRcsPorts(inp.rcsX, inp.rcsY);
            if (!this.noBurn) {
                this.fuelKg = Math.max(0, this.fuelKg - this.mdotRcs() * this.rcsUse * dt);
                this.massKg = this.shipCfg.dryMassKg + this.fuelKg + this.cargoKg;
                this.rcsAccel = this.accelRcs(this.massKg);
            }
        }

        // main engine: PB spool lag -- the physics follows the spool, not the
        // key. It spools up at 2.2/s, spools down at 5.0/s after cutoff.
        let target = (inp.thrust === 1 && hasFuel) ? 1 : 0;
        let rate = target > this.spool ? this.shipCfg.spoolUp : this.shipCfg.spoolDown;
        this.spool += (target - this.spool) * Math.min(1, rate * dt);
        if (!Number.isFinite(this.spool)) this.spool = 0; // NaN dt must not latch the engine open
        this.thrusting = this.spool > 0.02 && hasFuel;
        if (this.thrusting) {
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            let accel = this.accelMain(this.massKg) * this.spool;
            this.vx += s * accel * dt;
            this.vy -= c * accel * dt;
            if (!this.noBurn) {
                this.fuelKg = Math.max(0, this.fuelKg - this.spool * this.mdotMain() * dt);
                this.massKg = this.shipCfg.dryMassKg + this.fuelKg + this.cargoKg;
            }
        }

        this.vy += grav * dt;

        // jettison (M2f): hold J to shed cargo in 0.25 kg stages, 0.4s apart
        // -- a lighter probe lifts more (the whole point of the economy).
        // M3 makes the shed ore land as journaled terrain deposits.
        if (inp.jet && this.cargoKg > 0) {
            this.jetAcc = (this.jetAcc || 0) + dt;
            if (this.jetAcc >= 0.4) {
                this.jetAcc -= 0.4;
                this.cargoKg = Math.max(0, this.cargoKg - 0.25);
                this.massKg = this.shipCfg.dryMassKg + this.fuelKg + this.cargoKg;
            }
        } else {
            this.jetAcc = 0;
        }

        // M3h kinematic anchor, M3h-followup guards: anchoring NEVER moves
        // the probe. The gate asks: is the probe AT REST on the ground, not
        // tilted past recovery? (A probe parked on a slope's skids is a
        // landed state -- the hold freezes that pose, no conform snapping.)
        // Once anchored, the hold freezes x/angle and the pose holds.
        if (!this.anchored) {
            const terrain = this.scene.terrain;
            const xL = (this.x - 20) | 0, xR = (this.x + 20) | 0;
            const slopeAngle = Math.atan2(terrain.surfaceYAt(xR) - terrain.surfaceYAt(xL), 40);
            // the gate asks: is the probe at rest on ground the skids can
            // actually hold? Slopes beyond the friction cone (atan mu ~ 42
            // deg) shed the probe no matter how it's posed -- those never
            // anchor. Within the cone, any at-rest pose is a landed state.
            const want = this.onGround
                && Math.abs(this.vx) < 3 && Math.abs(this.vy) < 5
                && Math.abs(angleNorm(this.angle)) < 26 * Math.PI / 180
                && Math.abs(slopeAngle) < Math.atan(this.shipCfg.legTune.mu);
            this.settleT = want ? (this.settleT || 0) + dt : Math.max(0, (this.settleT || 0) - dt * 2);
            if (this.settleT >= 0.3) this.doAnchor();
        }
        if (this.anchored) {
            if (inp.thrust && this.spool > 0.25) {
                // lift-off intent: the engine has authority -- release the pin
                this.unAnchor();
            } else {
                this.anchoredHold(dt);
                this.updatePlume();
                this.updateScrape();
                this.render(time);
                return;
            }
        }

        // substep integration for crisp leg contacts
        let sub = 3;
        let sdt = dt / sub;
        for (let s = 0; s < sub && !this.dead; s++) this.integrate(sdt);

        this.updatePlume();
        this.updateScrape();
        this.render(time);
    }

    /** One physics substep: raycast leg springs, friction, the hull crash check and the integration. */
    integrate(dt: number): void {
        let terrain = this.scene.terrain;
        // kept from the original though unused: the initializer calls Math.cos/sin on a
        // property (not provably pure), so noUnusedLocals is satisfied by the void reads
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        void c; void s;

        // M3h raycast suspension: each strut is a two-force member casting
        // along its own splayed axis from the mount. Compression = rest length
        // minus hit distance (continuous, no penetration algebra); legs can
        // EXTEND past rest (a slope loads the downhill strut and extends the
        // uphill one instead of tipping), and the 3-ray ~8 px footprint
        // bridges ripple noise instead of impaling it. Live per-mass
        // spring/damper constants (M3g) so equilibrium holds at any load.
        this.legK = this.shipCfg.legTune.kPerKg * this.massKg;
        this.legDamp = this.shipCfg.legTune.dPerKg * this.massKg;

        let totalFx = 0, totalFy = 0, totalTorque = 0;
        let anyContact = false;
        const travel = this.legRest - this.legMin;

        for (let L of this.legs) {
            let mountW = this.localToWorld(L.x, L.y);
            let outX = L.x < 0 ? -1 : 1;
            // rest direction: mount -> the splayed rest foot (hull frame)
            let restW = this.localToWorld(L.x + outX * this.legSpan, L.y + this.legRest);
            let dvx = restW.x - mountW.x, dvy = restW.y - mountW.y;
            let restLen = Math.hypot(dvx, dvy);
            let dX = dvx / restLen, dY = dvy / restLen;

            // sphere-bridging raycast: rays across a footprint along the strut
            // axis, earliest hit wins. A SKIDding foot smears over ripple
            // noise: the footprint widens with ground speed (M3h)
            const footW = 4 + Math.min(4, Math.abs(this.vx) * 0.16);
            let hit = Infinity;
            for (let off = -footW; off <= footW; off += 4) {
                const oX = -dY * off, oY = dX * off;
                for (let l = 6; l <= restLen + this.shipCfg.legTune.ext; l += 2) {
                    if (terrain.solidAt(mountW.x + dX * l + oX, mountW.y + dY * l + oY)) {
                        hit = Math.min(hit, l);
                        break;
                    }
                }
            }

            const contact = hit < Infinity;
            let fx = 0, fy = 0;
            if (contact) {
                anyContact = true;
                if (!this.hadContact) {
                    this.hadContact = true;
                    this.impactVy = this.vy;
                    this.impactVx = this.vx;
                    this.impactAngle = this.angle;
                }
                const comp = restLen - hit;               // >0 compressed, <0 extended
                // spring measured from FULL EXTENSION (the strut's hard stop
                // bears weight): a leg dangling to lower ground still holds
                // its share -- this is what lets the probe rest on slopes.
                // Capped at the bottom: a fully-bottomed strut is a RIGID
                // LINK -- it holds the hull at that height (the closing
                // velocity is killed below), it never trampolines.
                const cExt = Math.min((restLen + this.shipCfg.legTune.ext) - hit,
                    this.shipCfg.legTune.ext + travel);
                L.comp = Math.max(-this.shipCfg.legTune.ext, Math.min(travel, comp));
                // mount-point velocity along the strut axis (damper input)
                const r = this.worldToLocal(mountW.x, mountW.y);
                const mvx = this.vx - this.angularVel * r.y;
                const mvy = this.vy + this.angularVel * r.x;
                const compRate = mvx * dX + mvy * dY;     // >0 = compressing, <0 = extending
                // spring + BIDIRECTIONAL damper (a strut resists lengthening
                // too -- compression-only damping is what made the probe
                // pogo), no-tension capped (the strut pushes, never pulls)
                let fN = cExt * this.legK + compRate * this.legDamp;
                fN = Math.max(0, Math.min(fN, 25 * this.massKg));
                // rigid stop: a bottomed strut kills any closing velocity --
                // the hull rests at the stop instead of launching off it
                if (cExt >= this.shipCfg.legTune.ext + travel) {
                    const vClose = this.vx * dX + this.vy * dY;
                    if (vClose > 0) { this.vx -= vClose * dX; this.vy -= vClose * dY; }
                }
                // the strut pushes along its own axis, AWAY from the ground
                // (two-force member: compression pushes the mount up-strut)
                fx = -fN * dX; fy = -fN * dY;
                // Coulomb friction along the terrain tangent, with a static
                // hold: skids grip until the slope exceeds atan(mu) (~42 deg
                // at mu 0.9); a bent strut loses grip
                const cx = mountW.x + dX * hit, cy = mountW.y + dY * hit;
                const sl = terrain.slopeAt(cx | 0, 4) / 8;
                const nl = Math.hypot(sl, 1);
                const tx = 1 / nl, ty = sl / nl;
                const vT = this.vx * tx + this.vy * ty;
                let fT = -vT * 1.5 * this.massKg;
                if (Math.abs(vT) < 1.5) fT = -vT * 40 * this.massKg;
                const fMax = this.shipCfg.legTune.mu * fN;
                if (Math.abs(fT) > fMax) fT = Math.sign(fT) * fMax;
                if (L.yield) fT *= 0.12;
                fx += fT * tx; fy += fT * ty;
                totalFx += fx; totalFy += fy;
                const rc = this.worldToLocal(cx, cy);
                totalTorque += rc.x * fy - rc.y * fx;
                L.contact = true;
            } else {
                L.comp += (0 - L.comp) * Math.min(1, dt * 14);
                L.contact = false;
            }
            L.stress = Math.min(1, Math.max(0, L.comp) / travel);
            if (L.contact && this.hadContact && this.impactVy > THRESH.yieldImpact && !L.yield) {
                if (!L.yield) {
                    L.yield = true;
                    this.scene.onLegYield(L);
                }
            }
        }

        this.onGround = anyContact;

        // skid friction resists rotation while any strut is grounded: the
        // contact-plane angular brake that lets the settle window converge
        // (stronger once nearly stopped -- the parked pose locks in)
        const brake = Math.abs(this.vx) < 8 ? 14 : 8;
        if (anyContact) this.angularVel *= Math.max(0, 1 - dt * brake);

        // hull crash check: hull vertices. The two bottom vertices beside the
        // leg mounts are the suspension-side vertices -- while a strut has
        // contact AND travel left, its vertex is handled by the strut above,
        // not a crash. A BOTTOMED strut no longer exempts its vertex (M3g):
        // bottoming under real weight with the hull reaching the ground is a
        // hull impact, not a free sink-through.
        for (let vi = 0; vi < this.hull.length; vi++) {
            if (vi === 3 && this.legs[1].contact && this.legs[1].comp < travel - 0.5) continue;
            if (vi === 4 && this.legs[0].contact && this.legs[0].comp < travel - 0.5) continue;
            let v = this.hull[vi];
            let p = this.localToWorld(v.x, v.y);
            if (terrain.solidAt(p.x, p.y)) {
                this.scene.hullImpact(p);
                return;
            }
        }

        this.vx += (totalFx / this.massKg) * dt;
        this.vy += (totalFy / this.massKg) * dt;
        this.angularVel += (totalTorque / this.inertia) * dt;
        this.x += this.vx * dt;
        this.y += this.vy * dt;

        // horizontal flight is unbounded: the strip is infinite (M1b). The
        // terrain collision + (at M2) the banking ceiling are the only bounds.
    }

    /** Raycasts along the engine axis and drives the terrain plume (the ground-scour effect). */
    updatePlume(): void {
        let terrain = this.scene.terrain;
        if (this.spool > 0.1) {
            // raycast down along the engine axis to the ground (2x reach);
            // origin is the hull's bottom edge (the drill mount, M3)
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            let ox = this.x - s * 8, oy = this.y + c * 8;
            let dx = -s, dy = c;
            let maxLen = 220;
            let hitX = ox + dx * maxLen, hitY = oy + dy * maxLen;
            for (let l = 10; l < maxLen; l += 2) {
                let px = ox + dx * l, py = oy + dy * l;
                if (terrain.solidAt(px, py)) { hitX = px; hitY = py; break; }
            }
            terrain.jetOriginY = oy;
            terrain.setPlume(hitX, hitY, this.spool);
        } else {
            terrain.jetOriginY = null;
            terrain.clearPlume();
        }
    }

    /** Sparks when a stressed skid corner slides fast along the ground. */
    updateScrape(): void {
        // sparks when a stressed skid corner slides fast along the ground
        if (this.onGround && Math.abs(this.vx) > 14 && this.legs.some(L => L.yield && L.contact)) {
            this.spawnScrapeSpark();
        }
    }

    // ----- verdict -----
    // settled (M3h): the drill gate is the ANCHOR -- the pinned rest state,
    // not a velocity heuristic on a bouncing suspension
    /** The drill gate: the ANCHOR (the pinned rest state), not a velocity heuristic on a bouncing suspension. */
    settled(): boolean {
        return this.anchored && !this.dead;
    }

    // ----- kinematic anchor (M3h) -----
    /** Pins the probe at its touchdown pose and starts the burial meter. */
    doAnchor(): void {
        this.anchored = true;
        this.anchorSurfY = this.scene.terrain.surfaceYAt(this.x | 0);
        this.burialPx = 0;
        this.vx = 0; this.vy = 0; this.angularVel = 0;
    }

    /** Releases the anchor (liftoff intent). */
    unAnchor(): void {
        this.anchored = false;
        this.settleT = 0;
    }

    // the anchored hold: the probe is PINNED at its touchdown pose (the M3h
    // playtest: no snapping). The only movement is a slow settle DOWN when
    // the ground under both skids drops away (CA slumps, ablation) -- never
    // up, never sideways, and the pose never changes.
    /** The anchored hold: pinned pose; only a slow settle DOWN when the ground drops away, and the burial count. */
    anchoredHold(dt: number): void {
        const terrain = this.scene.terrain;
        const xL = (this.x - 20) | 0, xR = (this.x + 20) | 0;
        const supportY = (terrain.surfaceYAt(xL) + terrain.surfaceYAt(xR)) / 2;
        const targetY = supportY - 33;
        // the gate passed at <=10 px from this target, so the hold never
        // moves more than that -- bounded by construction. DOWN only: sand
        // rising over the skids is burial (the meter counts it), not motion.
        if (targetY > this.y + 0.5) this.y += Math.min(targetY - this.y, dt * 20);
        this.vx = 0; this.vy = 0; this.angularVel = 0;
        const x = this.x | 0;
        // rising ground = smaller surfaceY, hence the subtraction order
        this.burialPx = Math.max(0, this.anchorSurfY - terrain.surfaceYAt(x));
    }

    /** The touchdown verdict through the one classifier. */
    assessLanding(): number {
        // the one classifier (hullVerdict/landingVerdict, above)
        return landingVerdict(this.scene.terrain, LEVELS[this.scene.level], this.x, this.y,
            this.impactVx, this.impactVy, Math.abs(angleNorm(this.impactAngle)));
    }

    // ----- rendering -----
    // hex pod: phosphor wireframe (PB heritage), two extending legs whose
    // visible length tracks the suspension travel, vector exhaust with the
    // hard-snap 80ms flicker, scrape sparks while sliding on a bent leg.
    /** Draws the probe: legs behind the hull, the wireframe hex, pips, the drill tube, plumes and scrape sparks. */
    render(time: number): void {
        let g = this.bodyGfx;
        g.clear();
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let toWorld = (p: number[]): LocalPt => ({ x: this.x + p[0] * c - p[1] * s, y: this.y + p[0] * s + p[1] * c });

        // landing legs first (behind the hull): 45° splayed strut from mount
        // to skid plus a foot pad. Length shows compression live. (M2h: the
        // splay matches integrate()'s physics foot exactly.)
        g.lineStyle(4, LEG_COLOR, 1);
        for (let li = 0; li < this.legs.length; li++) {
            const m = this.mounts[li];
            const outX = m.x < 0 ? -1 : 1;
            const skidLocal = { x: m.x + outX * this.legSpan, y: m.y + this.legRest - this.legs[li].comp };
            const mw = toWorld([m.x, m.y]);
            const sw = toWorld([skidLocal.x, skidLocal.y]);
            g.lineBetween(mw.x, mw.y, sw.x, sw.y);
            const padEnd = toWorld([skidLocal.x + (m.x < 0 ? -7 : 7), skidLocal.y]);
            g.lineBetween(sw.x, sw.y, padEnd.x, padEnd.y);   // foot pad
            g.fillStyle(LEG_COLOR, 1);                       // knee knuckle
            g.fillCircle(sw.x, sw.y, 2.5);
        }

        // hull: closed wireframe outline via explicit segments, 4px stroke
        // (PB renders 2px at 1.5x base scale; the pod renders at 3.0x)
        g.lineStyle(4, SHIP_STROKE, 1);
        const hexWorld = this.hull.map(v => this.localToWorld(v.x, v.y));
        for (let i = 0; i < hexWorld.length; i++) {
            const a = hexWorld[i], b = hexWorld[(i + 1) % hexWorld.length];
            g.lineBetween(a.x, a.y, b.x, b.y);
        }
        // nose pips: the pod's eyes -- two VERTICAL lines (M2h: bigger)
        g.lineStyle(3, SHIP_PIP, 1);
        for (let p of HULL_PIPS) {
            let w = toWorld(p);
            g.lineBetween(w.x, w.y - 5, w.x, w.y + 5);
        }
        // drill mount notch (reserved, M3): a small bracket between the legs
        const dm = toWorld([this.drillMount.x, this.drillMount.y]);
        g.lineStyle(2, SHIP_STROKE, 0.8);
        g.lineBetween(dm.x - 5, dm.y, dm.x - 2, dm.y);
        g.lineBetween(dm.x + 2, dm.y, dm.x + 5, dm.y);
        // the drill itself (M3e): telescoping tube extending from the bracket
        // toward the ground while deploying/drilling, spark at the tip while
        // the siphon runs. this.drillExt 0..1 is animated by the scene.
        if (this.drillExt > 0.01) {
            const reach = 26 * this.drillExt;
            const tip = toWorld([this.drillMount.x, this.drillMount.y + reach]);
            g.lineStyle(3, 0x9fe8ff, 0.95);
            g.lineBetween(dm.x, dm.y, tip.x, tip.y);
            g.lineStyle(1, 0x9fe8ff, 0.6);
            const mid = toWorld([this.drillMount.x, this.drillMount.y + reach * 0.5]);
            g.lineBetween(mid.x - 3, mid.y, mid.x + 3, mid.y);
            if (this.drilling) {
                g.fillStyle(0xffcc66, 0.9);
                g.fillCircle(tip.x, tip.y, 2 + flick(time, 2.2) * 1.5);
            }
        }

            // exhaust: stroked triangle snapped to discrete flicker sizes,
        // growing straight out of the hull wireframe edges
        let fg = this.flameGfx;
        fg.clear();

        // main engine plume: base spans the hull's bottom edge, apex snaps
        // down toward the skids. Gated on live spool so the plume lingers
        // while the engine winds down.
        if (this.spool > 0.02) {
            let size = flick(time, 0);
            const baseL = toWorld([-13, 8]);
            const baseR = toWorld([13, 8]);
            const apex = toWorld([0, 8 + 26 * size]);
            fg.lineStyle(3, FLAME_COLOR, 0.95);
            fg.lineBetween(baseL.x, baseL.y, apex.x, apex.y);
            fg.lineBetween(apex.x, apex.y, baseR.x, baseR.y);
        }

        // rcs plumes: stroked triangle per firing port, apex out at ~1/3 hull
        fg.lineStyle(3, RCS_COLOR, 0.9);
        this.rcsFired.forEach((p, idx): void => {
            let size = flick(time, 1 + idx * 0.33);
            let len = 8 + 6 * size;
            let bx = -p.ey * 4, by = p.ex * 4;   // base half-width, perpendicular exhaust
            fg.lineBetween(p.nx + bx, p.ny + by, p.nx + p.ex * len, p.ny + p.ey * len);
            fg.lineBetween(p.nx + p.ex * len, p.ny + p.ey * len, p.nx - bx, p.ny - by);
        });

        // scrape sparks while sliding on a bent leg
        let sg = this.scrapeGfx;
        sg.clear();
        for (let sp of this.scrapeSparks) sp.life -= 0.06;
        this.scrapeSparks = this.scrapeSparks.filter(sp => sp.life > 0);
        for (let sp of this.scrapeSparks) {
            sg.fillStyle(0xffcc00, sp.life);
            sg.fillRect(Math.round(sp.x), Math.round(sp.y), 2, 2);
        }
    }

    /** One scrape spark at the hull, capped. */
    spawnScrapeSpark(): void {
        if (this.scrapeSparks.length < 30) {
            this.scrapeSparks.push({ x: this.x + (Math.random() * 18 - 9), y: this.y + 20, life: 1 });
        }
    }

    /** Destroys the probe's three Graphics layers. */
    destroy(): void {
        this.bodyGfx.destroy();
        this.flameGfx.destroy();
        this.scrapeGfx.destroy();
    }
}

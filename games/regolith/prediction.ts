/**
 * prediction — the landing prediction (the PNR instrument).
 * Produces: Predictor — the ballistic preview that recolors at the DAMAGE/CRASH point-of-no-return crossings, with verdict + countdown markers and the ascent-margin readout.
 * Consumes: lander's one verdict classifier, the terrain's solidity, the scene's lander/camera/label pool, the sv-core twinkle.
 */
// Draws the current ballistic trajectory as a twinkling dotted line that
// CHANGES COLOR as it crosses each point-of-no-return threshold
// (cyan -> yellow -> orange), marks the two threshold crossings with labeled
// deadline diamonds (DAMAGE / CRASH), and hangs a live time-to-landing
// countdown on the predicted touchdown ring:
//   * DAMAGE PNR -- the point past which immediate max retro-thrust can no
//     longer land you undamaged (burn by here or take damage)
//   * CRASH PNR -- the point past which immediate max retro-thrust can no
//     longer save the hull (burn by here or crash)
// The dust field is rendered ABOVE this layer: kicked-up dust occludes the
// prediction, so you fly the final approach by feel with fouled sensors.
import { LAND_VERDICTS, WINGTIP_Y, landingVerdict, hullVerdict, angleNorm } from './lander.js';
import { twinkle } from './sv-core.js';
import { LEVELS } from './terrain.js';
import type { RegolithScene } from './regolith.js';

const SIM_STEP = 0.05;       // ballistic forward-sim step
const HORIZON = 30;          // seconds of look-ahead (long enough to cover
                             // upward arcs at moon gravity)
const DOT_SPACING = 13;
const PNR_SCAN_STEP = 0.15;  // trajectory sampling for PNR search
const RETRO_BURN_SIM_STEP = 0.04;
const MAX_RETRO_TIME = 10;
const CACHE_MS = 80;

const COLOR_SAFE = 0x66ff66;
const COLOR_DAM = 0xffcc00;
const COLOR_CRASH = 0xff4444;

// trajectory segment colors, keyed to the PNR boundaries: cyan while a
// clean landing is still reachable, yellow past the damage boundary, orange
// past the crash boundary
const COLOR_LINE_SAFE = 0x00ffcc;
const COLOR_LINE_DAM = 0xffcc00;
const COLOR_LINE_CRASH = 0xff8800;

/** A twinkle curve of one trajectory dot. */
interface Twinkle {
    phase: number;
    speed: number;
    min: number;
    max: number;
}

/** One sampled point of the ballistic path. */
interface PathPt {
    x: number;
    y: number;
    t: number;
    impact: boolean;
}

/** A state (position + velocity) of the simulated probe. */
interface SimState {
    x: number;
    y: number;
    vx: number;
    vy: number;
}

/** The predicted impact state (+ arrival time). */
interface Impact extends SimState {
    t: number;
}

/** A state the retro-burn search starts from (+ the held attitude). */
interface RetroState extends SimState {
    angle: number;
}

/** A point-of-no-return crossing. */
interface PNR {
    x: number;
    y: number;
    t: number;
}

/** The two PNR crossings of a path (either may be absent). */
interface PNRs {
    crashPNR: PNR | null;
    damagePNR: PNR | null;
}

/** simulateBallistic(): the sampled path and its impact, if any. */
interface Ballistic {
    pts: PathPt[];
    impact: Impact | null;
}

/** analyze() when the path never reaches the ground inside the horizon. */
interface AnalysisNoImpact {
    pts: PathPt[];
    impact: null;
}

/** analyze() when it does: the verdict and the PNR crossings come along. */
interface AnalysisWithImpact extends Ballistic {
    verdict: number;
    crashPNR: PNR | null;
    damagePNR: PNR | null;
}

type Analysis = AnalysisNoImpact | AnalysisWithImpact;

/** ascentMargin() result. */
export interface Margin {
    reached: boolean;
    fuelLeftKg: number;
    frac: number;
}

/** Random twinkle params for one trajectory dot. */
function mkTwinkle(): Twinkle {
    return { phase: Math.random() * Math.PI * 2, speed: 1.5 + Math.random() * 3.5, min: 0.3, max: 1.0 };
}

/** The landing instrument: the ballistic preview, the PNR diamonds and the ascent margin. */
export class Predictor {
    declare scene: RegolithScene;
    declare g: Phaser.GameObjects.Graphics;
    declare dotTwinkles: Twinkle[];
    declare events: Analysis | null;
    declare cachedAt: number;
    declare lastTime: number;

    constructor(scene: RegolithScene) {
        this.scene = scene;
        this.g = scene.add.graphics().setDepth(15);
        this.dotTwinkles = [];
        this.events = null;
        this.cachedAt = -1e9;
        this.lastTime = 0;
    }

    // ----- ballistic trajectory (no thrust, constant grav) -----

    /** The ballistic path (no thrust, constant gravity) and its impact, if any. */
    simulateBallistic(): Ballistic {
        // non-null: only reached from update() after its `!this.scene.lander` guard
        let lander = this.scene.lander!;
        let grav = this.scene.world.gravPx;
        let pts: PathPt[] = [];
        let x = lander.x, y = lander.y;
        let vx = lander.vx, vy = lander.vy;
        let t = 0;
        let terrain = this.scene.terrain;
        while (t < HORIZON) {
            vy += grav * SIM_STEP;
            x += vx * SIM_STEP;
            y += vy * SIM_STEP;
            t += SIM_STEP;
            if (terrain.solidAt(x, y + WINGTIP_Y)) {
                pts.push({ x: x, y: y + WINGTIP_Y, t: t, impact: true });
                return { pts, impact: { x, y: y + WINGTIP_Y, t, vx, vy } };
            }
            pts.push({ x: x, y: y, t: t, impact: false });
        }
        return { pts, impact: null };
    }

    // ----- verdict classification of a touchdown state -----
    // Both delegates below read lander.ts's ONE classifier — the live
    // touchdown and the prediction cannot disagree about a verdict.

    /** The touchdown verdict (delegates to lander's one classifier — live and prediction cannot disagree). */
    verdictAt(x: number, y: number, vx: number, vy: number, angle: number): number {
        return landingVerdict(this.scene.terrain, LEVELS[this.scene.level], x, y,
            vx, vy, Math.abs(angleNorm(angle)));
    }

    // hull-only verdict (ignores the landing zone): used by the PNR search,
    // where "did the sortie succeed" is irrelevant -- "did the hull survive"
    // is the question. Zone success is judged separately at the impact marker,
    // so off-zone paths still get honest burn deadlines.
    /** The hull-only verdict (the PNR search's question — zone success is judged at the impact marker). */
    verdictAtHull(x: number, _y: number, vx: number, vy: number, angle: number): number {
        return hullVerdict(this.scene.terrain, x, vx, vy, Math.abs(angleNorm(angle)));
    }

    // ----- retro-burn outcome: "if I burn max retro starting NOW at (x,y,v,angle)" -----

    /** "If I burn max retro starting NOW" — a cold-engine simulation with spool lag, judged on hull survival. */
    retroOutcome(state: RetroState): number {
        // Simulate holding the CURRENT angle with max thrust along the hull
        // axis, starting from this future point, starting from a cold engine
        // ("start thrusting immediately") -- including the spool lag, so the
        // PNR markers price in the real engine's ramp-up. Judged on hull
        // survival only (verdictAtHull): the zone is scored separately at the
        // impact marker, so off-zone paths still get honest burn deadlines.
        let grav = this.scene.world.gravPx;
        // non-null: only reached from update() after its `!this.scene.lander` guard
        let lander = this.scene.lander!;
        let accel = lander.accelMain(lander.massKg);   // current-mass main accel

        let x = state.x, y = state.y, vx = state.vx, vy = state.vy;
        let angle = state.angle;
        let t = 0;
        let terrain = this.scene.terrain;
        let spool = 0;
        while (t < MAX_RETRO_TIME) {
            spool += (1 - spool) * Math.min(1, lander.shipCfg.spoolUp * RETRO_BURN_SIM_STEP);
            let c = Math.cos(angle), s = Math.sin(angle);
            vx += s * accel * spool * RETRO_BURN_SIM_STEP;
            vy -= c * accel * spool * RETRO_BURN_SIM_STEP;
            vy += grav * RETRO_BURN_SIM_STEP;
            x += vx * RETRO_BURN_SIM_STEP;
            y += vy * RETRO_BURN_SIM_STEP;
            t += RETRO_BURN_SIM_STEP;
            if (terrain.solidAt(x, y + WINGTIP_Y)) {
                return this.verdictAtHull(x, y + WINGTIP_Y, vx, vy, angle);
            }
            if (y < 0) {
                // a max burn that carries the sim off the top of the map means
                // the pilot has altitude to spare -- call it survivable. (The
                // old velocity-flip clamp here let a blind up-burn pump the
                // oscillation until it re-entered at crash speed, faking a
                // CRASH outcome for high-altitude samples.)
                return LAND_VERDICTS.VSAFE;
            }
        }
        // still airborne when sim budget runs out -- ballistic from here
        let r = this.ballisticImpact(x, y, vx, vy);
        return this.verdictAtHull(r.x, r.y, r.vx, r.vy, angle);
    }

    /** The pure ballistic continuation of a state to its touchdown. */
    ballisticImpact(x: number, y: number, vx: number, vy: number): SimState {
        let grav = this.scene.world.gravPx;
        let terrain = this.scene.terrain;
        let t = 0;
        while (t < HORIZON * 2) {
            vy += grav * SIM_STEP;
            x += vx * SIM_STEP;
            y += vy * SIM_STEP;
            t += SIM_STEP;
            if (terrain.solidAt(x, y + WINGTIP_Y)) return { x, y: y + WINGTIP_Y, vx, vy };
        }
        return { x, y, vx, vy };
    }

    // ----- PNR markers -----

    /** Walks the ballistic path for the first retro-unavoidable CRASH and DAMAGE crossings. */
    findPNR(): PNRs {
        // Walk the ballistic path; at each sample, ask: "if I started a max
        // retro burn here, what verdict would I get?" First sample that can
        // no longer avoid a crash = CRASH PNR; first that can no longer land
        // undamaged = DAMAGE PNR.
        // non-null: only reached from update() after its `!this.scene.lander` guard
        let lander = this.scene.lander!;
        let grav = this.scene.world.gravPx;
        let x = lander.x, y = lander.y, vx = lander.vx, vy = lander.vy;
        let angle = lander.angle;
        let t = 0;
        let terrain = this.scene.terrain;
        let crashPNR: PNR | null = null, damagePNR: PNR | null = null;

        while (t < HORIZON) {
            vy += grav * PNR_SCAN_STEP;
            x += vx * PNR_SCAN_STEP;
            y += vy * PNR_SCAN_STEP;
            t += PNR_SCAN_STEP;
            if (terrain.solidAt(x, y + WINGTIP_Y)) break;

            let verdict = this.retroOutcome({ x, y, vx, vy, angle });
            if (verdict === LAND_VERDICTS.VCRASHED && crashPNR === null) crashPNR = { x, y: y + WINGTIP_Y, t };
            if (verdict !== LAND_VERDICTS.VSAFE && damagePNR === null) damagePNR = { x, y: y + WINGTIP_Y, t };
            if (crashPNR && damagePNR) break;
        }
        return { crashPNR, damagePNR };
    }

    // ----- drawing -----

    /** The frame draw: cached analysis, the recoloring dotted line, the impact marker and the PNR diamonds. */
    update(time: number, _dt: number): void {
        this.lastTime = time;
        this.g.clear();
        if (this.scene.gameState !== 'PLAYING' || !this.scene.lander || this.scene.lander.dead) return;
        if (this.scene.lander.onGround) return;

        let cache = time - this.cachedAt < CACHE_MS && this.events;
        if (!cache) {
            this.events = this.analyze();
            this.cachedAt = time;
        }

        // non-null: a truthy cache implies events was set; otherwise analyze() just set it
        let an = this.events!;
        if (!an.impact) {
            this.hideMarkers();
            return;
        }
        let t = time / 1000;

        // dotted ballistic line with twinkling dots
        let lander = this.scene.lander;
        let start = { x: lander.x, y: lander.y };
        let pts = an.pts;
        let dist = 0, prev = start;
        let dotIdx = 0;
        for (let pt of pts) {
            let d = Math.hypot(pt.x - prev.x, pt.y - prev.y);
            dist += d;
            prev = pt;
            if (dist < DOT_SPACING) continue;
            while (dist >= DOT_SPACING) dist -= DOT_SPACING;
            while (this.dotTwinkles.length <= dotIdx) this.dotTwinkles.push(mkTwinkle());
            let tp = this.dotTwinkles[dotIdx];
            let a = twinkle(t, tp.phase, tp.speed, tp.min, tp.max);
            // segment color: cyan while a clean landing is still reachable,
            // yellow past the damage boundary, orange past the crash boundary
            // (changes exactly at the PNR diamonds). Sizes divide by the live
            // camera zoom so the solver stays equally visible at every zoom.
            let k = 1 / this.scene.cameras.main.zoom;
            let lineCol = COLOR_LINE_SAFE;
            if (an.damagePNR && pt.t >= an.damagePNR.t) lineCol = COLOR_LINE_DAM;
            if (an.crashPNR && pt.t >= an.crashPNR.t) lineCol = COLOR_LINE_CRASH;
            this.g.fillStyle(lineCol, a * 0.85);
            this.g.fillRect(Math.round(pt.x) - k, Math.round(pt.y) - k, 2 * k, 2 * k);
            dotIdx++;
        }

        // verdict + countdown marker at the impact point
        this.drawImpactMarker(an.impact, an.verdict, t);

        // PNR deadline markers: the labeled diamonds the line changes color at
        if (an.damagePNR) this.drawPNR(an.damagePNR, COLOR_DAM, t, 'DAMAGE', 'damagePNR');
        else this.scene.hidePoolLabel('damagePNR');
        if (an.crashPNR) this.drawPNR(an.crashPNR, COLOR_CRASH, t, 'CRASH', 'crashPNR');
        else this.scene.hidePoolLabel('crashPNR');
    }

    // stale pooled labels must not linger once their marker vanishes (e.g.
    // the player burns and the boundaries move away)
    /** Hides the pooled labels once their markers vanish. */
    hideMarkers(): void {
        this.scene.hidePoolLabel('verdict');
        this.scene.hidePoolLabel('damagePNR');
        this.scene.hidePoolLabel('crashPNR');
    }

    /** One analysis: the ballistic path, its impact verdict and the PNR crossings. */
    analyze(): Analysis {
        let { pts, impact } = this.simulateBallistic();
        if (!impact) return { pts, impact: null };
        // non-null: only reached from update() after its `!this.scene.lander` guard
        let verdict = this.verdictAt(impact.x, impact.y, impact.vx, impact.vy, this.scene.lander!.angle);
        let { crashPNR, damagePNR } = this.findPNR();
        return { pts, impact, verdict, crashPNR, damagePNR };
    }

    /** The touchdown ring with its verdict label and the live time-to-landing countdown. */
    drawImpactMarker(impact: Impact, verdict: number, t: number): void {
        let k = 1 / this.scene.cameras.main.zoom; // constant screen size
        let col = verdict === LAND_VERDICTS.VSAFE ? COLOR_SAFE : (verdict === LAND_VERDICTS.VDAMAGED ? COLOR_DAM : COLOR_CRASH);
        let label = verdict === LAND_VERDICTS.VSAFE ? 'SAFE'
            : (verdict === LAND_VERDICTS.VDAMAGED ? 'DAMAGE'
            : (verdict === LAND_VERDICTS.VOFFTARGET ? 'LOST' : 'CRASH'));
        let pulse = 0.55 + 0.45 * Math.sin(t * 5);
        this.g.lineStyle(2 * k, col, pulse);
        this.g.strokeCircle(impact.x, impact.y, (7 + 2 * pulse) * k);
        this.g.fillStyle(col, 1);
        this.g.fillRect(Math.round(impact.x) - k, Math.round(impact.y) - k, 2 * k, 2 * k);
        // verdict + time-to-landing label (mm:ss, counts down live), via the
        // scene's managed label pool (1 per marker)
        let total = Math.max(0, Math.ceil(impact.t));
        let clock = Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
        let lt = this.scene.resetTextPool('verdict', label + '\n' + clock, col, impact.x + 28 * k, impact.y - 16 * k);
        lt.setScale(k);
    }

    /** A labeled pulsing diamond at a PNR crossing. */
    drawPNR(p: PNR, col: number, t: number, label: string, key: string): void {
        let k = 1 / this.scene.cameras.main.zoom;
        let pulse = 0.55 + 0.45 * Math.sin(t * 5 + 1);
        this.g.lineStyle(2 * k, col, pulse);
        // diamond marker
        let r = 7 * k;
        this.g.lineBetween(p.x - r, p.y, p.x, p.y - r);
        this.g.lineBetween(p.x, p.y - r, p.x + r, p.y);
        this.g.lineBetween(p.x + r, p.y, p.x, p.y + r);
        this.g.lineBetween(p.x, p.y + r, p.x - r, p.y);
        if (label) {
            let lt = this.scene.resetTextPool(key, label, col, p.x + 20 * k, p.y - 20 * k);
            lt.setScale(k);
        }
    }

    // ----- ascent margin (M2e) -----
    // "Can I still bank from here?" -- a full-thrust vertical climb from REST
    // at the probe's current altitude, with mass and fuel evolving (Isp burn).
    // Conservative by design: no current velocity credit, no pitch. Returns
    // { reached, fuelLeftKg, frac } where frac is the tank fraction remaining
    // at the banking ceiling -- the live readout behind the HUD gauge, and the
    // number massecon's economy spec predicts.
    /** "Can I still bank from here?" — a conservative full-thrust vertical climb with evolving mass and fuel. */
    ascentMargin(fuelKg: number, cargoKg: number): Margin {
        const ship = this.scene.ship, PX_PER_M = 6;
        const g = this.scene.world.gravPx / PX_PER_M;
        const burn = ship.mainThrustN / (ship.mainIspS * 9.80665);
        const dt = 1 / 60;
        let fuel = Math.max(0, fuelKg);
        let y = this.scene.lander ? this.scene.lander.y : 0;
        let vy = 0, t = 0;
        while (fuel > 0 && t < 600) {
            const a = ship.mainThrustN / (ship.dryMassKg + fuel + cargoKg) - g;
            vy += a * dt;
            y -= vy * PX_PER_M * dt;
            if (y <= 0) {
                return { reached: true, fuelLeftKg: fuel, frac: fuel / ship.fuelCapacityKg };
            }
            if (vy < 0) break;                        // falling back: apex passed
            fuel -= burn * dt;
            t += dt;
        }
        return { reached: false, fuelLeftKg: Math.max(0, fuel), frac: 0 };
    }
}

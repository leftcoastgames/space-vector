// Regolith - Landing Prediction Module
// Draws the current ballistic trajectory as a twinkling dotted line, marks the
// predicted touchdown verdict, and computes two POINT OF NO RETURN markers:
//   * CRASH PNR -- the last point where immediate max retro-thrust still
//     avoids a crash (beyond it: crash is inevitable)
//   * DAMAGE PNR -- the last point where immediate max retro-thrust still
//     lands undamaged (beyond it: damage is inevitable, crash still avoidable)
// The dust field is rendered ABOVE this layer: kicked-up dust occludes the
// prediction, so you fly the final approach by feel with fouled sensors.
import { LEVELS } from './terrain.js';
import { THRESH, LAND_VERDICTS } from './lander.js';

const SIM_STEP = 0.05;       // ballistic forward-sim step
const HORIZON = 14;          // seconds of look-ahead
const DOT_SPACING = 13;
const PNR_SCAN_STEP = 0.15;  // trajectory sampling for PNR search
const RETRO_BURN_SIM_STEP = 0.04;
const MAX_RETRO_TIME = 10;
const CACHE_MS = 80;

const COLOR_SAFE = 0x66ff66;
const COLOR_DAM = 0xffcc00;
const COLOR_CRASH = 0xff4444;
const COLOR_PNR_CRASH = 0xff4444;
const COLOR_PNR_DAM = 0xffcc00;

function mkTwinkle() {
    return { phase: Math.random() * Math.PI * 2, speed: 1.5 + Math.random() * 3.5, min: 0.3, max: 1.0 };
}

export class Predictor {
    constructor(scene) {
        this.scene = scene;
        this.g = scene.add.graphics().setDepth(15);
        this.dotTwinkles = [];
        this.events = null;
        this.cachedAt = -1e9;
        this.lastTime = 0;
    }

    // ----- ballistic trajectory (no thrust, constant grav) -----

    simulateBallistic() {
        let lander = this.scene.lander;
        let grav = LEVELS[this.scene.level].grav;
        let pts = [];
        let x = lander.x, y = lander.y;
        let vx = lander.vx, vy = lander.vy;
        let t = 0;
        let terrain = this.scene.terrain;
        while (t < HORIZON) {
            vy += grav * SIM_STEP;
            x += vx * SIM_STEP;
            y += vy * SIM_STEP;
            t += SIM_STEP;
            if (x < 0 || x > 800) { x = Math.max(0, Math.min(800, x)); vx = -vx * 0.1; }
            if (terrain.solidAt(x, y)) {
                pts.push({ x: x, y: y, t: t, impact: true });
                return { pts, impact: { x, y, t, vx, vy } };
            }
            pts.push({ x: x, y: y, t: t, impact: false });
        }
        return { pts, impact: null };
    }

    // ----- verdict classification of a touchdown state -----

    verdictAt(x, y, vx, vy, angle) {
        let terrain = this.scene.terrain;
        let level = LEVELS[this.scene.level];
        let tilt = Math.abs(angleNorm(angle));
        let vS = vy, hS = Math.abs(vx);
        if (vS > 110 || tilt > 60 * Math.PI / 180) return LAND_VERDICTS.VCRASHED;

        let onZone = false;
        if (level.pads && level.pads.length > 0) {
            for (let p of level.pads) if (x >= p.x0 && x <= p.x1) onZone = true;
        }
        if (level.target) {
            let d = Math.hypot(x - level.target.cx, y - level.target.cy);
            if (d <= level.target.r) onZone = true;
        }
        let slope = terrain.slopeAt(x | 0, 6);
        let slopePenalty = Math.abs(slope) / 6;
        if (!onZone) return LAND_VERDICTS.VOFFTARGET;
        if (vS > THRESH.vDamage || hS > THRESH.hDamage || tilt > THRESH.tiltDamage || slopePenalty > THRESH.slopeDamage) return LAND_VERDICTS.VDAMAGED;
        if (vS > THRESH.vLand || hS > THRESH.hLand || tilt > THRESH.tiltLand || slopePenalty > THRESH.slopeOK) return LAND_VERDICTS.VDAMAGED;
        return LAND_VERDICTS.VSAFE;
    }

    // ----- retro-burn outcome: "if I burn max retro starting NOW at (x,y,v,angle)" -----

    retroOutcome(state) {
        // Simulate holding the CURRENT angle with max thrust along the hull
        // axis, starting from this future point. Fuel at decision time is the
        // lander's CURRENT fuel ("start thrusting immediately").
        let grav = LEVELS[this.scene.level].grav;
        let lander = this.scene.lander;
        let fuel = lander.fuel;
        let thrustAcc = lander.thrustAcc;
        let fuelBurn = lander.fuelBurn;

        let x = state.x, y = state.y, vx = state.vx, vy = state.vy;
        let angle = state.angle;
        let t = 0;
        let terrain = this.scene.terrain;
        while (t < MAX_RETRO_TIME) {
            if (fuel <= 0) {
                let r = this.ballisticImpact(x, y, vx, vy);
                return this.verdictAt(r.x, r.y, r.vx, r.vy, angle);
            }
            let c = Math.cos(angle), s = Math.sin(angle);
            // burn to kill vertical speed: thrust only while it still helps
            // (i.e. while vertical velocity would otherwise keep growing)
            let thrustOn = true;
            if (thrustOn) {
                vx += s * thrustAcc * RETRO_BURN_SIM_STEP;
                vy -= c * thrustAcc * RETRO_BURN_SIM_STEP;
                fuel -= fuelBurn * RETRO_BURN_SIM_STEP;
            }
            vy += grav * RETRO_BURN_SIM_STEP;
            x += vx * RETRO_BURN_SIM_STEP;
            y += vy * RETRO_BURN_SIM_STEP;
            t += RETRO_BURN_SIM_STEP;
            if (x < 0 || x > 800) { x = Math.max(0, Math.min(800, x)); vx = -vx * 0.1; }
            if (terrain.solidAt(x, y)) {
                return this.verdictAt(x, y, vx, vy, angle);
            }
            if (y < 0) { y = 0; vy = Math.abs(vy); }
        }
        // still airborne when sim budget runs out -- ballistic from here
        let r = this.ballisticImpact(x, y, vx, vy);
        return this.verdictAt(r.x, r.y, r.vx, r.vy, angle);
    }

    ballisticImpact(x, y, vx, vy) {
        let grav = LEVELS[this.scene.level].grav;
        let terrain = this.scene.terrain;
        let t = 0;
        while (t < HORIZON * 2) {
            vy += grav * SIM_STEP;
            x += vx * SIM_STEP;
            y += vy * SIM_STEP;
            t += SIM_STEP;
            if (x < 0 || x > 800) { x = Math.max(0, Math.min(800, x)); vx = -vx * 0.1; }
            if (terrain.solidAt(x, y)) return { x, y, vx, vy };
        }
        return { x, y, vx, vy };
    }

    // ----- PNR markers -----

    findPNR() {
        // Walk the ballistic path; at each sample, ask: "if I started a max
        // retro burn here, what verdict would I get?" First sample that can
        // no longer avoid a crash = CRASH PNR; first that can no longer land
        // undamaged = DAMAGE PNR.
        let lander = this.scene.lander;
        let grav = LEVELS[this.scene.level].grav;
        let x = lander.x, y = lander.y, vx = lander.vx, vy = lander.vy;
        let angle = lander.angle;
        let t = 0;
        let terrain = this.scene.terrain;
        let crashPNR = null, damagePNR = null;

        while (t < HORIZON) {
            vy += grav * PNR_SCAN_STEP;
            x += vx * PNR_SCAN_STEP;
            y += vy * PNR_SCAN_STEP;
            t += PNR_SCAN_STEP;
            if (x < 0 || x > 800) { x = Math.max(0, Math.min(800, x)); vx = -vx * 0.1; }
            if (terrain.solidAt(x, y)) break;

            let verdict = this.retroOutcome({ x, y, vx, vy, angle });
            if (verdict === LAND_VERDICTS.VCRASHED && crashPNR === null) crashPNR = { x, y, t };
            if (verdict !== LAND_VERDICTS.VSAFE && damagePNR === null) damagePNR = { x, y, t };
            if (crashPNR && damagePNR) break;
        }
        return { crashPNR, damagePNR };
    }

    // ----- drawing -----

    update(time, dt) {
        this.lastTime = time;
        this.g.clear();
        if (this.scene.gameState !== 'PLAYING' || !this.scene.lander || this.scene.lander.dead) return;
        if (this.scene.lander.onGround) return;

        let cache = time - this.cachedAt < CACHE_MS && this.events;
        if (!cache) {
            this.events = this.analyze();
            this.cachedAt = time;
        }

        let an = this.events;
        if (!an.impact) return;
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
            let a = tp.min + (tp.max - tp.min) * (0.5 + 0.5 * Math.sin(t * tp.speed + tp.phase));
            this.g.fillStyle(an.verdictColor, a * 0.85);
            this.g.fillRect(Math.round(pt.x) - 1, Math.round(pt.y) - 1, 2, 2);
            dotIdx++;
        }

        // verdict marker at the impact point
        this.drawImpactMarker(an.impact, an.verdict, t);

        // PNR markers
        if (an.crashPNR) this.drawPNR(an.crashPNR, COLOR_CRASH, t, 'CRASH');
        if (an.damagePNR) this.drawPNR(an.damagePNR, COLOR_DAM, t, '');
    }

    analyze() {
        let { pts, impact } = this.simulateBallistic();
        if (!impact) return { pts, impact: null };
        let verdict = this.verdictAt(impact.x, impact.y, impact.vx, impact.vy, this.scene.lander.angle);
        let verdictColor = verdict === LAND_VERDICTS.VSAFE ? COLOR_SAFE : (verdict === LAND_VERDICTS.VDAMAGED ? COLOR_DAM : COLOR_CRASH);
        let { crashPNR, damagePNR } = this.findPNR();
        return { pts, impact, verdict, verdictColor, crashPNR, damagePNR };
    }

    drawImpactMarker(impact, verdict, t) {
        let col = verdict === LAND_VERDICTS.VSAFE ? COLOR_SAFE : (verdict === LAND_VERDICTS.VDAMAGED ? COLOR_DAM : COLOR_CRASH);
        let label = verdict === LAND_VERDICTS.VSAFE ? 'SAFE' : (verdict === LAND_VERDICTS.VDAMAGED ? 'DAMAGE' : 'CRASH');
        let pulse = 0.55 + 0.45 * Math.sin(t * 5);
        this.g.lineStyle(2, col, pulse);
        this.g.strokeCircle(impact.x, impact.y, 7 + 2 * pulse);
        this.g.fillStyle(col, 1);
        this.g.fillRect(Math.round(impact.x) - 1, Math.round(impact.y) - 1, 2, 2);
        // verdict label via the scene's managed label pool (1 per marker)
        this.scene.resetTextPool('verdict', label, col, impact.x + 14, impact.y - 8);
    }

    drawPNR(p, col, t, label) {
        let pulse = 0.55 + 0.45 * Math.sin(t * 5 + 1);
        this.g.lineStyle(2, col, pulse);
        // diamond marker
        let r = 5;
        this.g.lineBetween(p.x - r, p.y, p.x, p.y - r);
        this.g.lineBetween(p.x, p.y - r, p.x + r, p.y);
        this.g.lineBetween(p.x + r, p.y, p.x, p.y + r);
        this.g.lineBetween(p.x, p.y + r, p.x - r, p.y);
        if (label) {
            this.scene.resetTextPool('crashPNR', label, col, p.x + 10, p.y - 10);
        }
    }
}

function angleNorm(a) {
    let x = a % (Math.PI * 2);
    if (x > Math.PI) x -= Math.PI * 2;
    if (x < -Math.PI) x += Math.PI * 2;
    return x;
}

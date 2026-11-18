// Regolith - Lander Module (rigid body + spring-damper legs)
// The lander is a single rigid body: position, velocity, angle, angularVel.
// Legs are spring-damper struts pushing back onto the hull at their mount
// points -- asymmetric touchdown produces real torque and tilt.
// TWR is ~2.5 (Apollo-ish): the engine can NOT stop on a dime, which is what
// makes the predictor's point-of-no-return markers mean something.
import { LEVELS } from './terrain.js';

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

export class Lander {
    constructor(scene, x, y, vx, vy) {
        this.scene = scene;
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0;
        this.angularVel = 0;

        // rigid-body params (px, px/s, rad)
        this.mass = 1;
        this.inertia = 5200;
        this.thrustAcc = 62;     // px/s^2 at full throttle (TWR ~2.5)
        this.gimbalRate = 2.2;   // rad/s at full input
        this.fuel = 100;
        this.fuelBurn = 3.0;     // per second at full throttle (~33s budget)

        // hull geometry (local coords, y-down)
        this.hull = [
            { x: -7, y: -5 }, { x: 7, y: -5 }, { x: 9, y: 7 }, { x: -9, y: 7 }
        ];
        this.mounts = [
            { x: -7, y: 5 }, { x: 7, y: 5 }
        ];
        this.legRest = 16;   // leg length at rest
        this.legMin = 7;     // fully compressed
        this.legK = 60;      // spring rate per px of compression
        this.legDamp = 14;   // damping per px/s of descent
        this.legSpan = 17;   // horizontal foot offset from hull center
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
        this.throttle = 0;
        this.thrusting = false;
        this.scrapeSparks = [];
        this.render();
    }

    worldToLocal(wx, wy) {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let dx = wx - this.x, dy = wy - this.y;
        return { x: dx * c + dy * s, y: -dx * s + dy * c };
    }
    localToWorld(lx, ly) {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        return { x: this.x + lx * c - ly * s, y: this.y + lx * s + ly * c };
    }

    inputs() {
        let t = window.touchInput || {};
        let c = this.scene.cursors;
        let rot = 0;
        if (c.left.isDown || t.left) rot = -1;
        else if (c.right.isDown || t.right) rot = 1;
        let thrust = (c.up.isDown || t.up || t.thrust) ? 1 : 0;
        return { rot: rot, thrust: thrust };
    }

    resetForRetry(x, y, vx, vy) {
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0; this.angularVel = 0;
        this.fuel = 100;
        this.dead = false;
        this.onGround = false;
        this.hadContact = false;
        this.throttle = 0;
        this.scrapeSparks = [];
        for (let L of this.legs) { L.comp = 0; L.stress = 0; L.contact = false; }
        this.render();
    }

    update(dt, grav) {
        if (this.dead) return;
        let inp = this.inputs();

        // attitude
        this.angularVel += inp.rot * this.gimbalRate * dt;
        this.angularVel *= Math.pow(0.05, dt);
        this.angle += this.angularVel * dt;

        // thrust (engine fires along the hull axis)
        this.thrusting = inp.thrust === 1 && this.fuel > 0;
        this.throttle += ((this.thrusting ? 1 : 0) - this.throttle) * Math.min(1, dt * 12);
        if (this.thrusting) {
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            this.vx += s * this.thrustAcc * dt;
            this.vy -= c * this.thrustAcc * dt;
            this.fuel = Math.max(0, this.fuel - this.fuelBurn * dt);
        }

        this.vy += grav * dt;

        // substep integration for crisp leg contacts
        let sub = 3;
        let sdt = dt / sub;
        for (let s = 0; s < sub && !this.dead; s++) this.integrate(sdt);

        this.updatePlume();
        this.updateScrape();
        this.render();
    }

    integrate(dt) {
        let terrain = this.scene.terrain;
        let c = Math.cos(this.angle), s = Math.sin(this.angle);

        let totalFx = 0, totalFy = 0, totalTorque = 0;
        let anyContact = false;

        for (let L of this.legs) {
            let mountW = this.localToWorld(L.x, L.y);
            // foot = mount + current extension along hull-down, splayed outward
            let outX = L.x < 0 ? -1 : 1;
            let footLocal = { x: L.x + outX * this.legSpan * c, y: L.y + (this.legRest - L.comp) };
            // account for hull rotation in the splay: project properly
            let fx0 = L.x + outX * this.legSpan;
            let fw = this.localToWorld(fx0, L.y + (this.legRest - L.comp));
            let footX = fw.x, footY = fw.y;

            let groundY = terrain.surfaceYAt(footX | 0);
            let pen = footY - groundY; // >0 means foot is below the surface
            let contact = terrain.solidAt(footX, footY);

            if (contact && pen >= 0) {
                anyContact = true;
                if (!this.hadContact) {
                    this.hadContact = true;
                    this.impactVy = this.vy;
                    this.impactVx = this.vx;
                    this.impactAngle = this.angle;
                }
                // ground forces this much compression
                let targetComp = Math.min(pen, this.legRest - this.legMin);
                L.comp += (targetComp - L.comp) * Math.min(1, dt * 30);
                // spring + damper push the hull UP (screen -y)
                let fUp = L.comp * this.legK + Math.max(0, this.vy) * this.legDamp;
                totalFy -= fUp;
                // lateral grip: shear against horizontal velocity
                let grip = -this.vx * 0.55;
                if (L.yield) grip *= 0.12; // a bent leg skids
                totalFx += grip;
                // torque about the center of mass
                let r = this.worldToLocal(footX, footY);
                totalTorque += r.x * (-fUp) - r.y * grip;
                L.contact = true;
            } else {
                L.comp += (0 - L.comp) * Math.min(1, dt * 14);
                L.contact = false;
            }
            L.stress = Math.abs(L.comp) / (this.legRest - this.legMin);
            if (L.stress > 0.78 || (L.contact && this.hadContact && this.impactVy > THRESH.yieldImpact && !L.yield)) {
                if (!L.yield) {
                    L.yield = true;
                    this.scene.onLegYield(L);
                }
            }
        }

        this.onGround = anyContact;

        // hull collision: any hull vertex inside solid terrain
        for (let v of this.hull) {
            let p = this.localToWorld(v.x, v.y);
            if (terrain.solidAt(p.x, p.y)) {
                this.scene.hullImpact(p);
                return;
            }
        }

        this.vx += totalFx * dt;
        this.vy += totalFy * dt;
        this.angularVel += totalTorque / this.inertia * dt;

        this.x += this.vx * dt;
        this.y += this.vy * dt;

        // keep it on the screen
        if (this.x < 10) { this.x = 10; this.vx = Math.max(0, this.vx); }
        if (this.x > 790) { this.x = 790; this.vx = Math.min(0, this.vx); }
    }

    updatePlume() {
        let terrain = this.scene.terrain;
        if (this.thrusting && this.throttle > 0.2) {
            // raycast down along the engine axis to the ground
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            let ox = this.x - s * 8, oy = this.y + c * 8;
            let dx = -s, dy = c;
            let maxLen = 110;
            let hitX = ox + dx * maxLen, hitY = oy + dy * maxLen;
            let len = maxLen;
            for (let l = 8; l < maxLen; l += 2) {
                let px = ox + dx * l, py = oy + dy * l;
                if (terrain.solidAt(px, py)) { hitX = px; hitY = py; len = l; break; }
            }
            terrain.jetOriginY = oy;
            terrain.setPlume(hitX, hitY, this.throttle);
        } else {
            terrain.jetOriginY = null;
            terrain.clearPlume();
        }
    }

    updateScrape() {
        // sparks when a yielded leg skids fast along the ground
        if (this.onGround && Math.abs(this.vx) > 14 && this.legs.some(L => L.yield && L.contact)) {
            this.spawnScrapeSpark();
        }
    }

    // ----- verdict -----
    assessLanding() {
        let terrain = this.scene.terrain;
        let level = LEVELS[this.scene.level];
        let tilt = Math.abs(this.angleNorm(this.impactAngle));
        let vS = this.impactVy, hS = Math.abs(this.impactVx);

        if (vS > 110 || tilt > 60 * Math.PI / 180) return LAND_VERDICTS.VCRASHED;

        // zone check: pads for level 1, target zone for level 2
        let onZone = false;
        let cx = this.x;
        if (level.pads && level.pads.length > 0) {
            for (let p of level.pads) if (cx >= p.x0 && cx <= p.x1) onZone = true;
        }
        if (level.target) {
            let d = Math.hypot(cx - level.target.cx, (this.y + 14) - level.target.cy);
            if (d <= level.target.r) onZone = true;
        }

        let slope = terrain.slopeAt(cx | 0, 6);
        let slopePenalty = Math.abs(slope) / 6;

        if (!onZone) return LAND_VERDICTS.VOFFTARGET;
        if (vS > THRESH.vDamage || hS > THRESH.hDamage || tilt > THRESH.tiltDamage || slopePenalty > THRESH.slopeDamage) return LAND_VERDICTS.VDAMAGED;
        if (vS > THRESH.vLand || hS > THRESH.hLand || tilt > THRESH.tiltLand || slopePenalty > THRESH.slopeOK) return LAND_VERDICTS.VDAMAGED;
        return LAND_VERDICTS.VSAFE;
    }

    angleNorm(a) {
        let x = a % (Math.PI * 2);
        if (x > Math.PI) x -= Math.PI * 2;
        if (x < -Math.PI) x += Math.PI * 2;
        return x;
    }

    // ----- rendering -----
    render() {
        let g = this.bodyGfx;
        g.clear();

        // legs: splayed struts from the hull mounts down to the feet
        for (let L of this.legs) {
            let mountW = this.localToWorld(L.x, L.y);
            let outX = L.x < 0 ? -1 : 1;
            let fw = this.localToWorld(L.x + outX * this.legSpan, L.y + (this.legRest - L.comp));
            // mid strut joint (bent legs bow outward)
            let mw = this.localToWorld(L.x + outX * this.legSpan * 0.55, L.y + (this.legRest - L.comp) * (L.yield ? 0.75 : 0.5));
            g.lineStyle(2, L.yield ? 0xff8800 : 0x00ffcc, 1);
            g.lineBetween(mountW.x, mountW.y, mw.x, mw.y);
            g.lineBetween(mw.x, mw.y, fw.x, fw.y);
            g.fillStyle(L.yield ? 0xff8800 : 0x00ffcc, 1);
            g.fillRect(Math.round(fw.x) - 1, Math.round(fw.y) - 1, 3, 3);
        }

        // hull
        let pts = this.hull.map(v => this.localToWorld(v.x, v.y));
        g.fillStyle(0x0c2228, 1);
        g.fillPoints(pts, true);
        g.lineStyle(2, 0x00ffcc, 1);
        g.strokePoints(pts, true, true);
        // cockpit pip
        let cp = this.localToWorld(0, -2);
        g.fillStyle(0xffffff, 1);
        g.fillRect(Math.round(cp.x) - 1, Math.round(cp.y) - 1, 2, 2);

        // engine flame (flickering vector)
        let fg = this.flameGfx;
        fg.clear();
        if (this.thrusting && this.throttle > 0.1 && this.fuel > 0) {
            let flick = 0.7 + 0.3 * Math.random();
            let len = (8 + 14 * this.throttle) * flick;
            let w1 = this.localToWorld(-3, 7);
            let w2 = this.localToWorld(3, 7);
            let tailL = this.localToWorld(-2, 7 + len * 0.9);
            let tailR = this.localToWorld(2, 7 + len * 0.9);
            fg.fillStyle(0xffffff, 0.9);
            fg.fillPoints([w1, w2, tailR, tailL], true);
            let tail = this.localToWorld(0, 7 + len);
            fg.fillStyle(0xff8800, 0.85);
            fg.fillPoints([w1, w2, tail, tail], true);
        }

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

    spawnScrapeSpark() {
        if (this.scrapeSparks.length < 30) {
            this.scrapeSparks.push({ x: this.x + (Math.random() * 18 - 9), y: this.y + 16, life: 1 });
        }
    }

    destroy() {
        this.bodyGfx.destroy();
        this.flameGfx.destroy();
        this.scrapeGfx.destroy();
    }
}

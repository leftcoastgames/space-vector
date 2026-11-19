// Regolith - Lander Module (rigid body + hidden spring-damper skids)
// Force-based physics: engine and RCS are PB-derived forces divided by a
// tunable mass; gravity comes from the level (terrain.js LEVELS).
// TWR = thrustForce/(mass * grav) ~= 2.5 at moon gravity -- the engine can
// NOT stop on a dime (PB spool lag included), which is what makes the
// predictor's point-of-no-return markers mean something.
// It touches down on its own hull corners: two invisible spring-damper skids
// at the wingtips absorb the impact, so asymmetric touchdowns still produce
// real torque and tilt.
import { LEVELS, W } from './terrain.js';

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

// Physics model: PB-derived forces over a tunable mass. Gravity is per-level
// (terrain.js LEVELS). Derived accelerations:
//   mainAccel = thrustForce / mass  ->  TWR = mainAccel / grav (2.5 @ g=10)
//   rcsAccel  = rcsForce  / mass
export const TUNE = {
    thrustForce: 253,   // PB main engine (controls.js mainAccel, as a force)
    rcsForce:    28.75, // PB maneuvering thrusters, quartered (115 / 4)
    mass:        10.1,  // tuned: TWR = 253/(10.1 x 10) ~= 2.5
    spoolUp:     2.2,   // PB thrust lag: fraction/s toward 1 on ignition
    spoolDown:   5.0,   // ...and toward 0 on cutoff
    rotAccel:    1.25,  // PB 5.0 / 4: rad/s^2 of attitude authority
    maxRot:      0.85   // PB 3.4 / 4: spin limit
};
export const WINGTIP_Y = 18; // skid contact depth below hull center (2x scale)

// Ship identity: the Platinum Belt player ship (phosphor wireframe chevron),
// rotated -90 deg into lander orientation (nose up, engine exhaust out the
// tail notch between the skids): (x, y) -> (y, -x) at 2x the PB scale (PB
// renders at 1.5x of base; we render at 3.0x). Same colors, same render rules
// as collisteroids' drawShip/drawEngineFx, plume lengths scaled to match.
const SHIP_PTS = [[0, -24], [15, 18], [7.5, 13.5], [-7.5, 13.5], [-15, 18]];
const SHIP_PIPS = [[-2, -18], [2, -18]];
const SHIP_STROKE = 0x5fff8a;
const SHIP_PIP = 0xaaffcc;
const FLAME_COLOR = 0xff8800;
const RCS_COLOR = 0xbfffd0;

// RCS ports: [px, py, exx, exy] -- mount point + unit exhaust direction in
// local coords (Platinum Belt's RCS_PORTS rotated the same way, positions 2x).
const RCS_PORTS = [
    [-4.5, -14, -0.707, -0.707], // nose-port flank, exhaust up-left
    [-13, 15, -0.707, 0.707],    // lower wingtip-left, exhaust down-left
    [13, 15, 0.707, 0.707],      // lower wingtip-right, exhaust down-right
    [4.5, -14, 0.707, -0.707]    // nose-starboard flank, exhaust up-right
];

// discrete plume flicker: a new size every ~80ms, hard snap (PB parity).
// time is Phaser ms; phase staggers the ports so they never pulse in sync.
function flick(time, phase) {
    return [0.55, 0.8, 1.0][Math.floor(time / 80 + phase) % 3];
}

export class Lander {
    constructor(scene, x, y, vx, vy) {
        this.scene = scene;
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0;
        this.angularVel = 0;

        // rigid-body params: PB-derived forces over a tunable mass
        this.mass = TUNE.mass;
        this.inertia = 5200 * this.mass; // scales with mass: leg torque response preserved
        this.thrustForce = TUNE.thrustForce; // main engine (PB)
        this.rcsForce = TUNE.rcsForce;       // maneuvering thrusters (PB/4)
        this.mainAccel = this.thrustForce / this.mass; // ~25 px/s^2 @ mass 10.1
        this.rcsAccel = this.rcsForce / this.mass;     // ~2.85 px/s^2

        // hull geometry (local coords, y-down): the PB chevron outline
        this.hull = SHIP_PTS.map(p => ({ x: p[0], y: p[1] }));
        // invisible spring-damper skids: the hull's own wingtips are the feet.
        // mounts sit high in the hull so the rest position (mount.y + legRest)
        // puts the skids exactly at the wingtips (y=18): the chevron rests ON
        // the terrain. Travel is capped at 4px so the tail-notch vertices
        // (4.5px above the wingtips) never sink into the ground on landing.
        this.mounts = [
            { x: -15, y: 14 }, { x: 15, y: 14 }
        ];
        this.legRest = 4;    // skid travel at rest (foot rests at the wingtip)
        this.legMin = 0;     // fully compressed (hull sunk 4px)
        this.legK = 60 * this.mass;    // spring FORCE per px (true forces now)
        this.legDamp = 14 * this.mass; // damping FORCE per px/s
        this.legSpan = 0;    // feet directly below their mounts (no splay)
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
        this.scrapeSparks = [];
        this.render(0);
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

    // fire the 1-2 RCS ports whose thrust axis best matches the desired
    // acceleration direction given the current facing. Records the firing
    // nozzles; the vector plume is drawn from the record (PB logic verbatim).
    selectRcsPorts(dirX, dirY) {
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let ports = RCS_PORTS
            .map(([px, py, exx, exy]) => {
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

    resetForRetry(x, y, vx, vy) {
        this.x = x; this.y = y;
        this.vx = vx; this.vy = vy;
        this.angle = 0; this.angularVel = 0;
        this.dead = false;
        this.onGround = false;
        this.hadContact = false;
        this.spool = 0;
        this.rcsFired = [];
        this.rcsActive = false;
        this.scrapeSparks = [];
        for (let L of this.legs) { L.comp = 0; L.stress = 0; L.contact = false; }
        this.render(0);
    }

    update(time, dt, grav) {
        if (this.dead) return;
        let inp = this.scene.controls.sample();

        // attitude: PB scheme -- accelerate toward the key, spin cap, no
        // auto-damping. Stab (default on) brakes with attitude authority
        // (PB's 0.7 factor) once the key is released.
        this.angularVel += inp.rot * TUNE.rotAccel * dt;
        this.angularVel = Math.max(-TUNE.maxRot, Math.min(TUNE.maxRot, this.angularVel));
        if (!inp.rot && this.scene.controls.stab) {
            let brake = TUNE.rotAccel * 0.7 * dt;
            if (Math.abs(this.angularVel) <= brake) this.angularVel = 0;
            else this.angularVel -= Math.sign(this.angularVel) * brake;
        }
        this.angle += this.angularVel * dt;

        // RCS maneuvering thrusters: screen-relative translation (W is always
        // screen-up), instant -- no spool (PB parity)
        this.rcsFired = [];
        this.rcsActive = false;
        if (inp.rcsX || inp.rcsY) {
            this.vx += inp.rcsX * this.rcsAccel * dt;
            this.vy += inp.rcsY * this.rcsAccel * dt;
            this.rcsActive = true;
            // half of frames record a puff so the plumes flicker (PB parity)
            if (Math.random() < 0.5) this.selectRcsPorts(inp.rcsX, inp.rcsY);
        }

        // main engine: PB spool lag -- the physics follows the spool, not the
        // key. It spools up at 2.2/s, spools down at 5.0/s after cutoff.
        let target = inp.thrust === 1 ? 1 : 0;
        let rate = target > this.spool ? TUNE.spoolUp : TUNE.spoolDown;
        this.spool += (target - this.spool) * Math.min(1, rate * dt);
        if (!Number.isFinite(this.spool)) this.spool = 0; // NaN dt must not latch the engine open
        this.thrusting = this.spool > 0.02;
        if (this.thrusting) {
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            let accel = this.mainAccel * this.spool;
            this.vx += s * accel * dt;
            this.vy -= c * accel * dt;
        }

        this.vy += grav * dt;

        // substep integration for crisp leg contacts
        let sub = 3;
        let sdt = dt / sub;
        for (let s = 0; s < sub && !this.dead; s++) this.integrate(sdt);

        this.updatePlume();
        this.updateScrape();
        this.render(time);
    }

    integrate(dt) {
        let terrain = this.scene.terrain;
        let c = Math.cos(this.angle), s = Math.sin(this.angle);

        let totalFx = 0, totalFy = 0, totalTorque = 0;
        let anyContact = false;

        for (let L of this.legs) {
            let mountW = this.localToWorld(L.x, L.y);
            // foot = mount + current extension along hull-down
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
                // lateral grip: shear against horizontal velocity (force units)
                let grip = -this.vx * 0.55 * this.mass;
                if (L.yield) grip *= 0.12; // a stressed skid corner loses grip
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
            if (L.contact && this.hadContact && this.impactVy > THRESH.yieldImpact && !L.yield) {
                if (!L.yield) {
                    L.yield = true;
                    this.scene.onLegYield(L);
                }
            }
        }

        this.onGround = anyContact;

        // hull crash check: nose + tail-notch vertices. The wingtips are the
        // touchdown skids -- while a skid is in contact, its own vertex is the
        // suspension point (handled by the spring above), not a hull impact.
        for (let vi = 0; vi < this.hull.length; vi++) {
            if (vi === 1 && this.legs[1].contact) continue;
            if (vi === 4 && this.legs[0].contact) continue;
            let v = this.hull[vi];
            let p = this.localToWorld(v.x, v.y);
            if (terrain.solidAt(p.x, p.y)) {
                this.scene.hullImpact(p);
                return;
            }
        }

        this.vx += (totalFx / this.mass) * dt;
        this.vy += (totalFy / this.mass) * dt;
        this.angularVel += totalTorque / this.inertia * dt;

        this.x += this.vx * dt;
        this.y += this.vy * dt;

        // keep it on the screen
        if (this.x < 10) { this.x = 10; this.vx = Math.max(0, this.vx); }
        if (this.x > W - 10) { this.x = W - 10; this.vx = Math.min(0, this.vx); }
    }

    updatePlume() {
        let terrain = this.scene.terrain;
        if (this.spool > 0.1) {
            // raycast down along the engine axis to the ground (2x reach)
            let c = Math.cos(this.angle), s = Math.sin(this.angle);
            let ox = this.x - s * 13, oy = this.y + c * 13;
            let dx = -s, dy = c;
            let maxLen = 220;
            let hitX = ox + dx * maxLen, hitY = oy + dy * maxLen;
            let len = maxLen;
            for (let l = 14; l < maxLen; l += 2) {
                let px = ox + dx * l, py = oy + dy * l;
                if (terrain.solidAt(px, py)) { hitX = px; hitY = py; len = l; break; }
            }
            terrain.jetOriginY = oy;
            terrain.setPlume(hitX, hitY, this.spool);
        } else {
            terrain.jetOriginY = null;
            terrain.clearPlume();
        }
    }

    updateScrape() {
        // sparks when a stressed skid corner slides fast along the ground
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
            let d = Math.hypot(cx - level.target.cx, (this.y + 18) - level.target.cy);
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
    // Ship identity: Platinum Belt's phosphor wireframe chevron + stroked
    // vector exhaust (no fill, no glow, no drift) with the hard-snap 80ms
    // flicker. lineBetween is the one stroke API confirmed in this build.
    render(time) {
        let g = this.bodyGfx;
        g.clear();

        // hull: closed wireframe outline via explicit segments. Stroke is 4
        // world px: PB renders a 2px stroke at 1.5x base scale, we render the
        // same shape at 3.0x base scale -- 4px keeps the identical ratio.
        let c = Math.cos(this.angle), s = Math.sin(this.angle);
        let toWorld = (p) => ({ x: this.x + (p[0] * c - p[1] * s), y: this.y + (p[0] * s + p[1] * c) });
        g.lineStyle(4, SHIP_STROKE, 1);
        let pts = SHIP_PTS.map(toWorld);
        for (let i = 0; i < pts.length; i++) {
            let a = pts[i], b = pts[(i + 1) % pts.length];
            g.lineBetween(a.x, a.y, b.x, b.y);
        }
        // nose pips
        g.fillStyle(SHIP_PIP, 1);
        for (let p of SHIP_PIPS) {
            let w = toWorld(p);
            g.fillRect(Math.round(w.x) - 2, Math.round(w.y) - 2, 4, 4);
        }

        // exhaust: stroked triangles snapped to discrete flicker sizes,
        // growing straight out of the hull wireframe edges
        let fg = this.flameGfx;
        fg.clear();

        // main engine plume: base spans the tail notch of the hull wireframe
        // (shared corners = connected), apex snaps down toward the skids.
        // gated on live spool so the plume lingers while the engine winds down
        if (this.spool > 0.02) {
            let size = flick(time, 0);
            let apex = toWorld([0, 13.5 + 28 * size]);
            let a = toWorld(SHIP_PTS[2]);
            let b = toWorld(SHIP_PTS[3]);
            fg.lineStyle(3, FLAME_COLOR, 0.95);
            fg.lineBetween(a.x, a.y, apex.x, apex.y);
            fg.lineBetween(apex.x, apex.y, b.x, b.y);
        }

        // rcs plumes: stroked triangle per firing port, apex out at ~1/3 hull
        fg.lineStyle(3, RCS_COLOR, 0.9);
        this.rcsFired.forEach((p, idx) => {
            let size = flick(time, 1 + idx * 0.33);
            let len = 8 + 6 * size;
            let bx = -p.ey * 4, by = p.ex * 4;   // base half-width, ⟂ exhaust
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

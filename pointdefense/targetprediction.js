const W = 800;
export const MISSILE_SPEED = 420;
export const BLAST = {
    player: { maxR: 27, ri: 12, life: 1.1, color: 0x55ddff, hasShockwave: true },
    ground: { maxR: 42, ri: 8, life: 1.0, color: 0xff8800, hasShockwave: false }, // ri halved from 17
    enemy: { maxR: 32, ri: 6, life: 0.9, color: 0xff4422, hasShockwave: false } // ri halved from 13
};
export const SW_MULT = 2;
export const SW_TIME = 0.2;
export const SW_LIFE_DIV = 2;
export const SW_ALPHA = 1.0;
export const SW_FADE_AT = 0.99;
const SIM_STEP = 0.03;
const BLAST_MARGIN = 3;
const TERMINAL_PX = 8;
const DOT_SPACING = 14;
const PREVIEW_COLOR = 0xff8800;
const CACHE_MS = 100;
function blastRadiusAt(obj, t) {
    return Math.sin(Math.PI * Math.min(1, Math.max(0, t / obj.life))) * obj.maxR;
}
function swRadiusAt(obj, t) {
    return Math.min(1, Math.max(0, t / SW_TIME)) * obj.maxR * SW_MULT;
}
function lethalRadiusAt(obj, t) {
    let r = blastRadiusAt(obj, t) + BLAST_MARGIN;
    if (obj.hasShockwave && t < obj.life / SW_LIFE_DIV) {
        r = Math.max(r, swRadiusAt(obj, t) + BLAST_MARGIN);
    }
    return r;
}
function mkTwinkle() {
    return { phase: Math.random() * Math.PI * 2, speed: 1.5 + Math.random() * 3.5, min: 0.3, max: 1.0 };
}
export class TargetPrediction {
    constructor(scene) {
        this.scene = scene;
        this.g = scene.add.graphics().setDepth(5);
        this.dotTwinkles = [];
        this.events = [];
        this.eventsAt = -1e9;
        this.lastTime = 0;
    }
    futurePos(m, tSim) {
        let d = Math.min(m.total, m.traveled + m.speed * tSim);
        let f = d / m.total;
        return { x: m.ox + (m.tx - m.ox) * f, y: m.oy + (m.ty - m.oy) * f };
    }
    buildEvents() {
        let events = [];
        let live = this.scene.explosions;
        let inFlight = [];
        for (let m of this.scene.playerMissiles)
            if (!m.dead)
                inFlight.push({ m: m, cfg: BLAST.player });
        for (let e of this.scene.enemies)
            if (!e.dead && !e.noPredict)
                inFlight.push({ m: e, cfg: BLAST.ground });
        for (let f of inFlight) {
            let m = f.m;
            let tDet = (m.total - m.traveled) / m.speed;
            let ev = { x: m.tx, y: m.ty, tDet: tDet, cfg: f.cfg };
            let steps = Math.ceil(tDet / SIM_STEP);
            for (let i = 1; i <= steps; i++) {
                let tSim = Math.min(tDet, i * SIM_STEP);
                let p = this.futurePos(m, tSim);
                let hit = null;
                if (this.scene.sand.isSolid(p.x, p.y)) {
                    hit = { x: p.x, y: p.y, tDet: tSim, cfg: f.cfg };
                }
                else {
                    for (let ex of live) {
                        let age = ex.t + tSim;
                        if (age > ex.life)
                            continue;
                        if (Math.hypot(p.x - ex.x, p.y - ex.y) <= lethalRadiusAt(ex, age)) {
                            let cfg = (f.cfg === BLAST.ground) ? BLAST.enemy : f.cfg;
                            hit = { x: p.x, y: p.y, tDet: tSim, cfg: cfg };
                            break;
                        }
                    }
                }
                if (hit) {
                    ev = hit;
                    break;
                }
            }
            events.push(ev);
        }
        return events;
    }
    getEvents(timeMs) {
        if (timeMs - this.eventsAt > CACHE_MS) {
            this.events = this.buildEvents();
            this.eventsAt = timeMs;
        }
        return this.events;
    }
    pathSafe(mx, my, tx, ty, events) {
        let dx = tx - mx, dy = ty - my;
        let dist = Math.hypot(dx, dy) || 1;
        let tFly = dist / MISSILE_SPEED;
        let vx = dx / dist * MISSILE_SPEED, vy = dy / dist * MISSILE_SPEED;
        let live = this.scene.explosions;
        let steps = Math.ceil(tFly / SIM_STEP);
        for (let i = 0; i <= steps; i++) {
            let tSim = Math.min(tFly, i * SIM_STEP);
            let px = mx + vx * tSim, py = my + vy * tSim;
            if (Math.hypot(tx - px, ty - py) < TERMINAL_PX)
                break;
            if (this.scene.sand.isSolid(px, py)) {
                return { safe: false, x: px, y: py, t: tSim };
            }
            for (let ex of live) {
                let age = ex.t + tSim;
                if (age > ex.life)
                    continue;
                if (Math.hypot(px - ex.x, py - ex.y) <= lethalRadiusAt(ex, age)) {
                    return { safe: false, x: px, y: py, t: tSim };
                }
            }
            for (let ev of events) {
                let age = tSim - ev.tDet;
                if (age < 0 || age > ev.cfg.life)
                    continue;
                if (Math.hypot(px - ev.x, py - ev.y) <= lethalRadiusAt(ev.cfg, age)) {
                    return { safe: false, x: px, y: py, t: tSim };
                }
            }
        }
        return { safe: true, x: 0, y: 0, t: -1 };
    }
    selectBattery(tx, ty, force) {
        let ranked = [];
        for (let b of this.scene.batteries) {
            if (b.alive && b.missiles > 0)
                ranked.push(b);
        }
        if (ranked.length === 0)
            return null;
        ranked.sort((a, b) => Math.abs(a.x - tx) - Math.abs(b.x - tx));
        let events = force ? this.buildEvents() : this.getEvents(this.lastTime);
        let fallback = null;
        for (let b of ranked) {
            let res = this.pathSafe(b.x, b.muzzleY, tx, ty, events);
            if (res.safe)
                return { battery: b, result: res };
            if (!fallback)
                fallback = { battery: b, result: res };
        }
        return fallback;
    }
    update(time, _dt) {
        this.lastTime = time;
        this.g.clear();
        if (this.scene.gameState !== 'PLAYING' || !this.scene.hasMouse)
            return;
        let tx = Phaser.Math.Clamp(this.scene.crossX, 10, W - 10);
        let ty = Phaser.Math.Clamp(this.scene.crossY, 20, this.scene.shotFloorY);
        let sel = this.selectBattery(tx, ty, false);
        if (!sel)
            return;
        let b = sel.battery;
        let mx = b.x, my = b.muzzleY;
        let dx = tx - mx, dy = ty - my;
        let dist = Math.hypot(dx, dy);
        if (dist < DOT_SPACING)
            return;
        let n = Math.floor(dist / DOT_SPACING);
        while (this.dotTwinkles.length < n)
            this.dotTwinkles.push(mkTwinkle());
        let t = time / 1000;
        for (let i = 1; i <= n; i++) {
            let f = (i * DOT_SPACING) / dist;
            let tp = this.dotTwinkles[i - 1];
            let a = tp.min + (tp.max - tp.min) * (0.5 + 0.5 * Math.sin(t * tp.speed + tp.phase));
            this.g.fillStyle(PREVIEW_COLOR, a);
            this.g.fillRect(Math.round(mx + dx * f) - 1, Math.round(my + dy * f) - 1, 2, 2);
        }
    }
}

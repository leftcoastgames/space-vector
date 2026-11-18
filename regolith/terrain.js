// Regolith - Cellular Automata Terrain Module
// Grid codes: 0 EMPTY, 1 ROCK (loose regolith), 2 BEDROCK (indestructible),
//             3 GLASS (fused regolith, solid + slick).
// Dust is a separate grid + canvas so it can be layered IN FRONT of the
// prediction HUD: kicked-up dust fouls the lander's sensors.

export const W = 800;
export const H = 600;

const EMPTY = 0, ROCK = 1, BEDROCK = 2, GLASS = 3;

const ROCK_TICK_RATE = 12;
const DUST_TICK_RATE = 24;
const DUST_FALL_CHANCE = 0.35;   // ~8 px/s in low-g: dust never settles quickly
const DUST_DRIFT_CHANCE = 0.22;
const DUST_DECAY_CHANCE = 0.0004;
const DUST_MAX = 70000;

// Level geometry (shared with the scene for zone/pad verdict checks)
export const LEVELS = {
    1: {
        name: 'BASE APPROACH',
        grav: 25,
        spawn: { x: 100, y: 70, vx: 55, vy: 12 },
        pads: [
            { x0: 310, x1: 404, top: 468 },
            { x0: 552, x1: 624, top: 450 }
        ],
        target: null
    },
    2: {
        name: 'THE WILDS',
        grav: 18,
        spawn: { x: 90, y: 70, vx: 85, vy: 16 },
        pads: [],
        target: { cx: 520, cy: 470, r: 34 }
    }
};

export class Regolith {
    constructor(scene) {
        this.scene = scene;
        this.w = W;
        this.h = H;
        this.grid = new Uint8Array(this.w * this.h);
        this.rockAcc = 0;
        this.tickCount = 0;
        this.plume = null; // { ix, iy, power } set by the lander each frame

        if (scene.textures.exists('terrainTex')) scene.textures.remove('terrainTex');
        this.tex = scene.textures.createCanvas('terrainTex', this.w, this.h);
        this.ctx = this.tex.getContext();
        this.img = this.ctx.createImageData(this.w, this.h);
        this.image = scene.add.image(0, 0, 'terrainTex').setOrigin(0, 0).setDepth(2);
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };

        this.dust = new DustField(scene);
    }

    get(x, y) {
        x |= 0; y |= 0;
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) return BEDROCK;
        return this.grid[y * this.w + x];
    }
    set(x, y, v) {
        x |= 0; y |= 0;
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) return;
        let i = y * this.w + x;
        if (this.grid[i] === v) return;
        this.grid[i] = v;
        this.mark(x, y);
    }
    mark(x, y) {
        if (x < this.dirty.x0) this.dirty.x0 = x;
        if (x > this.dirty.x1) this.dirty.x1 = x;
        if (y < this.dirty.y0) this.dirty.y0 = y;
        if (y > this.dirty.y1) this.dirty.y1 = y;
        this.dirty.active = true;
    }

    solidAt(x, y) { return this.get(x, y) !== EMPTY; }

    surfaceYAt(x) {
        x |= 0;
        if (x < 0 || x >= this.w) return this.h;
        for (let y = 0; y < this.h; y++) {
            let v = this.grid[y * this.w + x];
            if (v !== EMPTY) return y;
        }
        return this.h;
    }

    slopeAt(x, span) {
        return this.surfaceYAt(x + span) - this.surfaceYAt(x - span);
    }

    // ----- level construction -----

    buildLevel(level) {
        this.grid.fill(EMPTY);
        this.dust.clear();

        if (level === 1) this.buildBase();
        else this.buildWilds();

        this.dirty = { x0: 0, y0: 0, x1: this.w - 1, y1: this.h - 1, active: true };
        this.repaint();
    }

    fillCol(x, y0, y1, v) {
        for (let y = Math.max(0, y0 | 0); y <= Math.min(this.h - 1, y1 | 0); y++) this.set(x, y, v);
    }
    fillRect(x0, y0, x1, y1, v) {
        for (let x = Math.max(0, x0 | 0); x <= Math.min(this.w - 1, x1 | 0); x++) this.fillCol(x, y0, y1, v);
    }

    buildBase() {
        // gentle regolith plain
        for (let x = 0; x < this.w; x++) {
            let y0 = 508 + 6 * Math.sin(x * 0.02 + 0.8) + 4 * Math.sin(x * 0.05);
            this.fillCol(x, Math.round(y0), this.h - 1, ROCK);
        }
        // raised bedrock plateau with two pads (exhaust-proof)
        this.fillRect(292, 468, 648, this.h - 1, BEDROCK);
        this.fillRect(540, 450, 632, 467, BEDROCK); // upper shelf for pad B
    }

    buildWilds() {
        // bedrock spine under the whole field keeps deep rock from slumping
        this.fillRect(0, 545, this.w - 1, this.h - 1, BEDROCK);
        for (let x = 0; x < this.w; x++) {
            let y0 = 470 + 55 * Math.sin(x * 0.011) + 25 * Math.sin(x * 0.023 + 1.7) + 12 * Math.sin(x * 0.05 + 0.5);
            y0 = Math.max(350, Math.min(560, y0));
            this.fillCol(x, Math.round(y0), this.h - 1, ROCK);
        }
        // surveyed touchdown shelf: a target zone cut into bedrock so the CA
        // can't slump it away (loose regolith slopes at ~1:1 max)
        let shelfY = 470;
        let flatR = 34, blendR = 74;
        for (let x = 520 - blendR; x <= 520 + blendR; x++) {
            let d = Math.abs(x - 520);
            let blend = d <= flatR ? shelfY : shelfY + (d - flatR) * ((560 - 470) / (blendR - flatR)) * 0.9;
            // carve the shelf into the rock, then lay bedrock at the surface
            this.fillRect(x, Math.round(blend), x, this.h - 1, EMPTY);
            this.fillCol(x, Math.round(blend), this.h - 1, BEDROCK);
            // clear loose rock that would slump onto the shelf from the walls
            this.fillRect(x, 0, x, Math.round(blend) - 1, EMPTY);
        }
        // boulder field: solid obstacles you can crash against or shade behind
        this.blob(196, 14, 2);
        this.blob(338, 11, 3);
        this.blob(688, 18, 2);
    }

    blob(cx, r, cell) {
        let yTop = this.surfaceYAt(cx);
        for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
                if (dx * dx + dy * dy <= r * r) this.set(cx + dx, yTop + dy - r, cell);
            }
        }
    }

    // ----- exhaust plume interaction -----

    // The lander raycasts its plume each frame; the CA consumes it at tick time.
    setPlume(ix, iy, power) { this.plume = { ix: ix, iy: iy, power: power }; }
    clearPlume() { this.plume = null; }

    applyPlumeCarve() {
        if (!this.plume) return;
        let { ix, iy, power } = this.plume;
        let r = 13 * power;
        let r2 = r * r;
        let carved = 0, fused = 0;

        let x0 = Math.max(0, Math.floor(ix - r - 8)), x1 = Math.min(this.w - 1, Math.ceil(ix + r + 8));
        let y0 = Math.max(0, Math.floor(iy - r - 8)), y1 = Math.min(this.h - 1, Math.ceil(iy + r + 8));
        for (let y = y0; y <= y1 && (carved < 5 || fused < 2); y++) {
            for (let x = x0; x <= x1; x++) {
                let i = y * this.w + x;
                let v = this.grid[i];
                if (v !== ROCK) continue;
                let dx = x - ix, dy = y - iy;
                let d2 = dx * dx + dy * dy;
                if (d2 <= r2 && carved < 5) {
                    // blasted out of the ground and thrown up as dust
                    this.grid[i] = EMPTY;
                    this.mark(x, y);
                    this.dust.spawn(x + (Math.random() * 3 | 0) - 1, y - 1 - (Math.random() * 3 | 0), 2);
                    carved++;
                } else if (d2 <= (r + 8) * (r + 8) && fused < 2 && this.grid[i - this.w] === EMPTY && Math.random() < 0.06) {
                    // fringe heat fuses the surface into slick glass
                    this.grid[i] = GLASS;
                    this.mark(x, y);
                    fused++;
                }
            }
        }

        // bedrock/pads hold, but the plume still kicks up scattered fines:
        // your own exhaust dust is the sensor-fouling hazard on level 1 too.
        // The jet rebounds off the ground and climbs the sensor column.
        if (carved === 0) {
            let jetLen = (this.jetOriginY !== null && this.jetOriginY !== undefined)
                ? Math.max(0, Math.min(1, (iy - this.jetOriginY) / 90)) : 0.5;
            let n = 1 + (Math.random() * (3 + 9 * jetLen) * power | 0);
            for (let k = 0; k < n; k++) {
                let a = Math.random() * Math.PI - Math.PI;
                let dist = 2 + Math.random() * r * 2.2;
                let height = 4 + Math.random() * Math.random() * 44 * jetLen;
                this.dust.spawn(ix + Math.cos(a) * dist, iy - height, 1);
            }
        }
    }

    explosion(x, y, r) {
        // rock craters; bedrock and glass hold
        let x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(this.w - 1, Math.ceil(x + r));
        let y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(this.h - 1, Math.ceil(y + r));
        let r2 = r * r;
        for (let yy = y0; yy <= y1; yy++) {
            for (let xx = x0; xx <= x1; xx++) {
                let dx = xx - x, dy = yy - y;
                if (dx * dx + dy * dy > r2) continue;
                let i = yy * this.w + xx;
                if (this.grid[i] === ROCK) this.grid[i] = EMPTY;
            }
        }
        this.mark(x0, y0); this.mark(x1, y1);
        this.dust.burst(x, y, r, 260);
    }

    // ----- simulation -----

    update(time, dt) {
        this.rockAcc += dt;
        let steps = 0;
        while (this.rockAcc >= 1 / ROCK_TICK_RATE && steps < 4) {
            this.rockAcc -= 1 / ROCK_TICK_RATE;
            this.tick();
            steps++;
        }
        if (steps > 0 || this.dirty.active) this.repaint();

        this.dust.update(time, dt, this.plume);
    }

    tick() {
        let g = this.grid, w = this.w, h = this.h;
        for (let y = h - 1; y >= 0; y--) {
            let row = y * w, below = row + w;
            let ltr = ((y + this.tickCount) & 1) === 0;
            for (let k = 0; k < w; k++) {
                let x = ltr ? k : (w - 1 - k);
                let i = row + x;
                if (g[i] !== ROCK) continue;
                if (y + 1 < h) {
                    if (g[below + x] === EMPTY) { g[below + x] = ROCK; g[i] = EMPTY; this.mark(x, y); this.mark(x, y + 1); continue; }
                    let d = Math.random() < 0.5 ? -1 : 1;
                    if (x + d >= 0 && x + d < w && g[below + x + d] === EMPTY) {
                        g[below + x + d] = ROCK; g[i] = EMPTY; this.mark(x, y); this.mark(x + d, y + 1);
                    } else if (x - d >= 0 && x - d < w && g[below + x - d] === EMPTY) {
                        g[below + x - d] = ROCK; g[i] = EMPTY; this.mark(x, y); this.mark(x - d, y + 1);
                    }
                }
            }
        }
        this.applyPlumeCarve();
        this.tickCount++;
    }

    repaint() {
        if (!this.dirty.active) return;
        let data = this.img.data, g = this.grid, w = this.w;
        let x0 = Math.max(0, this.dirty.x0);
        let y0 = Math.max(0, this.dirty.y0);
        let x1 = Math.min(this.w - 1, this.dirty.x1);
        let y1 = Math.min(this.h - 1, this.dirty.y1);
        for (let y = y0; y <= y1; y++) {
            let row = y * w;
            for (let x = x0; x <= x1; x++) {
                let i = row + x;
                let v = g[i];
                let p = i << 2;
                if (v === EMPTY) { data[p + 3] = 0; continue; }
                if (v === ROCK) {
                    let t = Math.min(1, (this.h - y) / 130);
                    data[p] = (255 * t) | 0; data[p + 1] = 255; data[p + 2] = 255; data[p + 3] = 255;
                } else if (v === BEDROCK) {
                    let edge = (y === 0 || g[i - w] === EMPTY);
                    if (edge) { data[p] = 47; data[p + 1] = 170; data[p + 2] = 184; }
                    else { data[p] = 13; data[p + 1] = 72; data[p + 2] = 82; }
                    data[p + 3] = 255;
                } else { // GLASS
                    data[p] = 159; data[p + 1] = 232; data[p + 2] = 255; data[p + 3] = 150;
                }
            }
        }
        this.ctx.putImageData(this.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        this.tex.refresh();
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };
    }
}

// DustField: loose particles, slow low-g settling, blown around by plumes.
// Lives on its own canvas ABOVE the prediction HUD: occlusion is the mechanic.
class DustField {
    constructor(scene) {
        this.scene = scene;
        this.w = W;
        this.h = H;
        this.grid = new Uint8Array(this.w * this.h);
        this.acc = 0;
        this.count = 0;

        if (scene.textures.exists('dustTex')) scene.textures.remove('dustTex');
        this.tex = scene.textures.createCanvas('dustTex', this.w, this.h);
        this.ctx = this.tex.getContext();
        this.img = this.ctx.createImageData(this.w, this.h);
        this.image = scene.add.image(0, 0, 'dustTex').setOrigin(0, 0).setDepth(20);
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };
    }

    clear() {
        this.grid.fill(0);
        this.count = 0;
        this.dirty = { x0: 0, y0: 0, x1: this.w - 1, y1: this.h - 1, active: true };
        this.repaint();
    }

    get(x, y) {
        x |= 0; y |= 0;
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) return 1;
        return this.grid[y * this.w + x];
    }

    mark(x, y) {
        if (x < this.dirty.x0) this.dirty.x0 = x;
        if (x > this.dirty.x1) this.dirty.x1 = x;
        if (y < this.dirty.y0) this.dirty.y0 = y;
        if (y > this.dirty.y1) this.dirty.y1 = y;
        this.dirty.active = true;
    }

    spawn(x, y, n) {
        for (let k = 0; k < n; k++) {
            if (this.count >= DUST_MAX) return;
            let px = (x | 0) + (Math.random() * 3 | 0) - 1;
            let py = (y | 0) - (Math.random() * 2 | 0);
            if (px < 0 || px >= this.w || py < 0 || py >= this.h) continue;
            let i = py * this.w + px;
            if (this.grid[i] || this.scene.terrain.solidAt(px, py)) continue;
            this.grid[i] = 1;
            this.count++;
            this.mark(px, py);
        }
    }

    burst(x, y, r, n) {
        for (let k = 0; k < n; k++) {
            let a = Math.random() * Math.PI - Math.PI; // upward half-disc
            let dist = r + 2 + Math.random() * r * 1.6;
            let px = (x + Math.cos(a) * dist) | 0;
            let py = (y - Math.abs(Math.sin(a)) * dist * 0.7 - 2) | 0;
            if (px < 0 || px >= this.w || py < 0 || py >= this.h) continue;
            let i = py * this.w + px;
            if (this.grid[i] || this.scene.terrain.solidAt(px, py)) continue;
            this.grid[i] = 1;
            this.count++;
            this.mark(px, py);
        }
    }

    update(time, dt, plume) {
        this.acc += dt;
        let steps = 0;
        while (this.acc >= 1 / DUST_TICK_RATE && steps < 6) {
            this.acc -= 1 / DUST_TICK_RATE;
            this.tick(plume);
            steps++;
        }
        if (steps > 0 || this.dirty.active) this.repaint();
    }

    tick(plume) {
        let g = this.grid, w = this.w, h = this.h;
        let terrain = this.scene.terrain.grid;

        for (let y = h - 1; y >= 0; y--) {
            let row = y * w, below = row + w;
            let ltr = ((y + (this.acc * 1000 | 0)) & 1) === 0;
            for (let k = 0; k < w; k++) {
                let x = ltr ? k : (w - 1 - k);
                let i = row + x;
                if (!g[i]) continue;

                // slow decay: the cloud lingers but the sky clears eventually
                if (Math.random() < DUST_DECAY_CHANCE) {
                    g[i] = 0; this.count--; this.mark(x, y); continue;
                }

                // plume deflection: dust near the exhaust impact point is
                // thrown up and outward, fouling the sensors
                if (plume && Math.random() < 0.92) {
                    let dx = x - plume.ix, dy = y - plume.iy;
                    let d = Math.hypot(dx, dy);
                    if (d < 70 && d > 2) {
                        let push = (1 - d / 70) * 4.2 * plume.power;
                        // radial component, with extra vertical bias so the
                        // cloud climbs the sensor column between lander & ground
                        let nx = (x + dx / d * push + (Math.random() * 2 - 1)) | 0;
                        let lift = dy < 0 ? 1.6 : 0.8; // above the plume: rise faster
                        let ny = (y + dy / d * push * lift - Math.random() * 2) | 0;
                        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                            let ni = ny * w + nx;
                            if (!g[ni] && terrain[ni] === 0) {
                                g[ni] = 1; g[i] = 0;
                                this.mark(x, y); this.mark(nx, ny);
                                continue;
                            }
                        }
                    }
                }

                // low-g settling
                if (Math.random() < DUST_FALL_CHANCE && y + 1 < h) {
                    let bi = below + x;
                    if (!g[bi] && terrain[bi] === 0) {
                        g[bi] = 1; g[i] = 0;
                        this.mark(x, y); this.mark(x, y + 1);
                        continue;
                    }
                }
                if (Math.random() < DUST_DRIFT_CHANCE) {
                    let d = Math.random() < 0.5 ? -1 : 1;
                    let ni = i + d;
                    if (x + d >= 0 && x + d < w && !g[ni] && terrain[ni] === 0) {
                        g[ni] = 1; g[i] = 0;
                        this.mark(x, y); this.mark(x + d, y);
                    }
                }
            }
        }
    }

    repaint() {
        if (!this.dirty.active) return;
        let data = this.img.data, g = this.grid, w = this.w;
        let x0 = Math.max(0, this.dirty.x0);
        let y0 = Math.max(0, this.dirty.y0);
        let x1 = Math.min(this.w - 1, this.dirty.x1);
        let y1 = Math.min(this.h - 1, this.dirty.y1);
        // dust renders as 2x2 soft puffs: a scatter reads as a fouling cloud
        for (let y = Math.max(0, y0 - 1); y <= Math.min(this.h - 1, y1 + 1); y++) {
            let row = y * w;
            for (let x = Math.max(0, x0 - 1); x <= Math.min(this.w - 1, x1 + 1); x++) {
                let i = row + x;
                let on = g[i] || (x > 0 && g[i - 1]) || (y > 0 && g[i - w]) || (x > 0 && y > 0 && g[i - w - 1]);
                let p = i << 2;
                if (!on) { data[p + 3] = 0; continue; }
                data[p] = 201; data[p + 1] = 201; data[p + 2] = 212; data[p + 3] = 215;
            }
        }
        this.ctx.putImageData(this.img, 0, 0, Math.max(0, x0 - 1), Math.max(0, y0 - 1), Math.min(this.w - 1, x1 + 1) - Math.max(0, x0 - 1) + 1, Math.min(this.h - 1, y1 + 1) - Math.max(0, y0 - 1) + 1);
        this.tex.refresh();
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };
    }
}

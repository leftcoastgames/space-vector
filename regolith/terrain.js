// Regolith - Terrain Module (column heightmap, PeriLune Road-style)
// One surface height + one material per 1px world column. Sand slumps to its
// repose angle between sand columns; glass holds steep faces forever;
// bedrock (pads, shelves) is carve-proof and slump-proof. Exhaust plumes
// carve glass-floored bowls and kick up dust; crashes blast sand craters.
// Dust is a separate grid + canvas so it can be layered IN FRONT of the
// prediction HUD: kicked-up dust fouls the lander's sensors.

export const W = 1600;      // world width (the 800x600 canvas views it @ zoom 0.5)
export const H = 1200;
export const VIEW_W = 800;  // canvas size the zoomed gameplay camera renders into
export const VIEW_H = 600;

// materials
const SAND = 0, GLASS = 1, BEDROCK = 2;

const SAND_REPOSE = 1.55;   // max px drop per column before sand flows
const FLOOR = H - 8;        // terrain can never dig past here
const DUST_TICK_RATE = 24;
const DUST_FALL_CHANCE = 0.35;   // ~8 px/s in low-g: dust never settles quickly
const DUST_DRIFT_CHANCE = 0.22;
const DUST_DECAY_CHANCE = 0.0004;
const DUST_MAX = 70000;

// Level geometry (shared with the scene for zone/pad verdict checks) --
// 2x the old 800x600 layout, spawn heights preserve the tuned fall distance.
export const LEVELS = {
    1: {
        name: 'BASE APPROACH',
        grav: 10, // moon gravity (~6px/m world scale: 1.62 m/s^2 x 6)
        // spawn at the top of the zone, over pad A: the whole descent is the sortie
        spawn: { x: 714, y: 60, vx: 0, vy: 15 },
        pads: [
            { x0: 620, x1: 808, top: 936 },
            { x0: 1104, x1: 1248, top: 900 }
        ],
        target: null
    },
    2: {
        name: 'THE WILDS',
        grav: 10, // moon gravity
        // top of the target shelf with a drift to manage on the way in
        spawn: { x: 1040, y: 60, vx: 30, vy: 15 },
        pads: [],
        target: { cx: 1040, cy: 940, r: 68 }
    }
};

export class Regolith {
    constructor(scene) {
        this.scene = scene;
        this.w = W;
        this.h = H;
        this.hcol = new Float32Array(W); // surface y per world column
        this.mat = new Uint8Array(W);    // SAND | GLASS | BEDROCK
        this.flowClock = Math.random();
        this.plume = null; // { ix, iy, power } set by the lander each frame
        this.jetOriginY = null;

        // vector terrain (PeriLune-style): body fills + surface line + bands
        this.gfx = scene.add.graphics().setDepth(2);

        this.dust = new DustField(scene);
    }

    // interpolated surface y at world x (columns are 1px, lerp for queries)
    surfaceY(x) {
        let x0 = Math.floor(x);
        if (x0 < 0 || x0 >= W - 1) return FLOOR;
        let f = x - x0;
        let a = this.hcol[x0], b = this.hcol[x0 + 1];
        return a + (b - a) * f;
    }
    surfaceYAt(x) { return this.surfaceY(x); }

    solidAt(x, y) {
        if (x < 0 || x >= this.w) return true;
        if (y < 0) return false;
        return y >= this.surfaceY(x);
    }

    slopeAt(x, span) {
        return this.surfaceY(x + span) - this.surfaceY(x - span);
    }

    // ----- level construction -----

    buildLevel(level) {
        this.dust.clear();
        if (level === 1) this.buildBase();
        else this.buildWilds();
        this.render();
    }

    buildBase() {
        // gentle regolith plain (2x wavelengths/amplitudes of the old map)
        for (let x = 0; x < W; x++) {
            this.hcol[x] = 1016 + 12 * Math.sin(x * 0.01 + 0.8) + 8 * Math.sin(x * 0.05);
            this.mat[x] = SAND;
        }
        // raised bedrock plateau with pad A on top (exhaust-proof)
        this.plateau(584, 1296, 936, 48);
        // upper shelf for pad B, stepped off the plateau
        this.plateau(1080, 1264, 900, 24);
    }

    buildWilds() {
        // rolling wilds: deep amplitude so terrain reads at moon gravity
        for (let x = 0; x < W; x++) {
            let h = 940 + 110 * Math.sin(x * 0.0055) + 50 * Math.sin(x * 0.0115 + 1.7) + 24 * Math.sin(x * 0.025 + 0.5);
            this.hcol[x] = Math.max(700, Math.min(1184, h));
            this.mat[x] = SAND;
        }
        // surveyed touchdown shelf: bedrock can't slump and the plume can't
        // carve it -- the target zone holds its exact shape forever
        this.plateau(952, 1128, 940, 40);
        // glass monoliths: steep-faced obstacles the plume can only re-melt
        this.monolith(392, 28);
        this.monolith(676, 22);
        this.monolith(1376, 36);
    }

    // flat bedrock span at height top, blended into the surroundings
    plateau(x0, x1, top, blend) {
        for (let x = x0 - blend; x <= x1 + blend; x++) {
            if (x < 0 || x >= W) continue;
            let t;
            if (x < x0) t = (x - (x0 - blend)) / blend;
            else if (x > x1) t = ((x1 + blend) - x) / blend;
            else { this.hcol[x] = top; this.mat[x] = BEDROCK; continue; }
            this.hcol[x] = this.hcol[x] * (1 - t) + top * t;
            this.mat[x] = t > 0.5 ? BEDROCK : SAND;
        }
    }

    // glass monolith: dome the surface up by ~0.85r above the local ground,
    // vitrified so slump can never round it off
    monolith(cx, r) {
        let base = this.hcol[cx];
        for (let dx = -r; dx <= r; dx++) {
            let x = cx + dx;
            if (x < 0 || x >= W) continue;
            let top = base - Math.sqrt(r * r - dx * dx) * 0.85;
            if (top < this.hcol[x]) {
                this.hcol[x] = top;
                this.mat[x] = GLASS;
            }
        }
    }

    // ----- exhaust plume interaction -----

    setPlume(ix, iy, power) { this.plume = { ix: ix, iy: iy, power: power }; }
    clearPlume() { this.plume = null; }

    // The plume digs a glass-floored bowl under the jet and scatters fines.
    // Bedrock pads hold their exact shape but still kick up the jet dust
    // that fouls the sensors on approach.
    applyPlumeCarve() {
        if (!this.plume) return;
        let { ix, iy, power } = this.plume;
        let r = 26 * power; // plume scales with the 2x hull
        let changed = this.carve(ix, iy, r, true, 3);

        let jetLen = (this.jetOriginY !== null && this.jetOriginY !== undefined)
            ? Math.max(0, Math.min(1, (iy - this.jetOriginY) / 90)) : 0.5;
        let n = 1 + (Math.random() * (3 + 9 * jetLen) * power | 0) + (changed > 0 ? 3 : 0);
        for (let k = 0; k < n; k++) {
            let a = Math.random() * Math.PI - Math.PI;
            let dist = 2 + Math.random() * r * 2.2;
            let height = 4 + Math.random() * Math.random() * 44 * jetLen;
            this.dust.spawn(ix + Math.cos(a) * dist, iy - height, 1);
        }
    }

    // One carve = one bowl. Every column in the radius is pushed to the
    // circle's bottom; vitrify sets glass so slump can't heal the crater.
    // Bedrock columns are untouched. maxDig caps how deep a single call may
    // take any column (used to pace the continuous plume). Returns the number
    // of columns changed.
    carve(cx, cy, r, vitrify, maxDig) {
        if (maxDig === undefined) maxDig = 1e9;
        let changed = 0;
        let x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r));
        for (let x = x0; x <= x1; x++) {
            if (this.mat[x] === BEDROCK) continue;
            let dx = x - cx;
            let dy2 = r * r - dx * dx;
            if (dy2 <= 0) continue;
            let blastBot = cy + Math.sqrt(dy2);
            let nh = Math.min(Math.max(this.hcol[x], blastBot), this.hcol[x] + maxDig, FLOOR);
            if (nh > this.hcol[x] + 0.25) {
                this.hcol[x] = nh;
                if (vitrify) this.mat[x] = GLASS;
                changed++;
            }
        }
        return changed;
    }

    explosion(x, y, r) {
        // hull crash: sand craters; bedrock and old glass hold their depth
        this.carve(x, y, r, false);
        this.dust.burst(x, y, r, 260);
    }

    // ----- simulation -----

    update(time, dt) {
        this.slump();
        // plume carving is paced at the old rock-tick rate with a per-column
        // dig cap -- otherwise a hovering ship raycasts into its own deepening
        // crater and drills a shaft to the floor
        this.plumeAcc = (this.plumeAcc || 0) + dt;
        let steps = 0;
        while (this.plumeAcc >= 1 / 12 && steps < 3) {
            this.plumeAcc -= 1 / 12;
            this.applyPlumeCarve();
            steps++;
        }
        this.dust.update(time, dt, this.plume);
        this.render();
    }

    // Slump: sand flows downhill at the repose angle -- but only between two
    // SAND columns. Glass is immovable CA state (steep faces hold forever)
    // and bedrock never flows. Stochastically paced, PeriLune-style.
    slump() {
        this.flowClock += 0.35;
        if (this.flowClock < 1) return;
        this.flowClock -= 1;
        for (let x = 1; x < W - 1; x++) {
            if (this.mat[x] !== SAND || this.mat[x + 1] !== SAND) continue;
            let dh = this.hcol[x + 1] - this.hcol[x]; // positive: x+1 sits lower
            if (dh > SAND_REPOSE) { this.hcol[x] += 1; this.hcol[x + 1] -= 1; }
            else if (dh < -SAND_REPOSE) { this.hcol[x] -= 1; this.hcol[x + 1] += 1; }
        }
    }

    // ----- rendering (vector, PeriLune-style) -----

    render() {
        let g = this.gfx;
        g.clear();

        // whole-map body in the pale regolith tone
        const body = [{ x: 0, y: H }];
        for (let x = 0; x < W; x += 8) body.push({ x, y: this.hcol[x] });
        body.push({ x: W - 1, y: this.hcol[W - 1] });
        body.push({ x: W, y: H });
        g.fillStyle(0xe8edf5, 1);
        g.fillPoints(body, true);

        // bedrock blocks render as distinct dark-teal fills with cyan top edges
        let runs = [];
        let start = -1;
        for (let x = 0; x <= W; x++) {
            let isBed = x < W && this.mat[x] === BEDROCK;
            if (isBed && start < 0) start = x;
            if (!isBed && start >= 0) { runs.push([start, x - 1]); start = -1; }
        }
        for (let [x0, x1] of runs) {
            const pts = [{ x: x0, y: H }];
            for (let x = x0; x <= x1; x += 4) pts.push({ x, y: this.hcol[x] });
            if ((x1 - x0) % 4 !== 0) pts.push({ x: x1, y: this.hcol[x1] });
            pts.push({ x: x1, y: H });
            g.fillStyle(0x0d4852, 1);
            g.fillPoints(pts, true);
            g.lineStyle(2, 0x2faab8, 1);
            let px = x0, py = this.hcol[x0];
            for (let x = x0 + 4; x <= x1; x += 4) {
                g.lineBetween(px, py, x, this.hcol[x]);
                px = x; py = this.hcol[x];
            }
        }

        // surface line: white over sand, cyan over bedrock, pale blue over glass
        let px = 0, py = this.hcol[0], seg = this.mat[0];
        for (let x = 1; x < W; x++) {
            let m = this.mat[x];
            let lineCol = m === GLASS ? 0x9fdcff : (m === BEDROCK ? 0x2faab8 : 0xffffff);
            if (m !== seg) {
                g.lineStyle(2, seg === GLASS ? 0x9fdcff : (seg === BEDROCK ? 0x2faab8 : 0xffffff), 1);
                g.lineBetween(px, py, x, py);
                px = x; py = this.hcol[x]; seg = m;
                g.lineStyle(2, lineCol, 1);
                g.lineBetween(px, py, x, py);
                continue;
            }
            g.lineStyle(2, lineCol, 1);
            g.lineBetween(px, py, x, this.hcol[x]);
            px = x; py = this.hcol[x];
        }

        // glass: one translucent band per vitrified column at its own height,
        // plus a wall connector between adjacent glass columns (steep faces
        // read as continuous vitrified surfaces instead of dot-staircases)
        g.fillStyle(0x9fdcff, 0.9);
        let prevGlassX = -2, prevGlassY = 0;
        for (let x = 0; x < W; x++) {
            if (this.mat[x] === GLASS) {
                let y = this.hcol[x];
                g.fillRect(x - 1, y - 1, 3, 5);
                if (prevGlassX === x - 1) {
                    let gap = Math.abs(y - prevGlassY);
                    if (gap > 2) {
                        g.fillStyle(0x9fdcff, 0.55);
                        g.fillRect(x - 1, Math.min(y, prevGlassY) - 1, 2, gap + 3);
                        g.fillStyle(0x9fdcff, 0.9);
                    }
                }
                prevGlassX = x; prevGlassY = y;
            } else {
                prevGlassX = -2;
            }
        }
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
        this.bandTop = 0;   // active row band: the only rows iterated by tick()
        this.bandBot = this.h - 1;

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
        this.bandTop = 0;
        this.bandBot = this.h - 1;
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
        if (y < this.bandTop) this.bandTop = y;
        if (y > this.bandBot) this.bandBot = y;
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
        let terrain = this.scene.terrain;

        // iterate only the active row band -- rows outside it hold no dust,
        // and the band tracks spawn/mark so it stays near the ground + jets
        let yTop = Math.max(0, this.bandTop);
        let yBot = Math.min(h - 1, this.bandBot);
        if (yBot < yTop) return;

        for (let y = yBot; y >= yTop; y--) {
            let row = y * w;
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
                    if (d < 140 && d > 2) {
                        let push = (1 - d / 140) * 8.4 * plume.power;
                        // radial component, with extra vertical bias so the
                        // cloud climbs the sensor column between lander & ground
                        let nx = (x + dx / d * push + (Math.random() * 2 - 1)) | 0;
                        let lift = dy < 0 ? 1.6 : 0.8; // above the plume: rise faster
                        let ny = (y + dy / d * push * lift - Math.random() * 2) | 0;
                        if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                            let ni = ny * w + nx;
                            if (!g[ni] && ny < terrain.surfaceY(nx)) {
                                g[ni] = 1; g[i] = 0;
                                this.mark(x, y); this.mark(nx, ny);
                                continue;
                            }
                        }
                    }
                }

                // low-g settling
                if (Math.random() < DUST_FALL_CHANCE && y + 1 < h) {
                    let bi = i + w;
                    if (!g[bi] && y + 1 < terrain.surfaceY(x)) {
                        g[bi] = 1; g[i] = 0;
                        this.mark(x, y); this.mark(x, y + 1);
                        continue;
                    }
                }
                if (Math.random() < DUST_DRIFT_CHANCE) {
                    let d = Math.random() < 0.5 ? -1 : 1;
                    let ni = i + d;
                    if (x + d >= 0 && x + d < w && !g[ni] && y < terrain.surfaceY(x + d)) {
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

/**
 * sand — the cellular-automata terrain.
 * Produces: Sand — the destructible pixel grid (sand/fire/fuel/smoke states), trail-to-sand conversion, the mountains and dirty-rect repainting.
 * Consumes: a canvas texture on the scene, the battery/building footprints, the tick-rate constants.
 */
import type { Battery, Rect } from './pointdefense.js';
export const MOUNTAIN_H = 52;
export const MOUNTAIN_HALF_W = 52;

const TICK_RATE = 12;
const FLASH_CHANCE = 0.04;

const EMPTY = 0, SAND = 1, ORANGE = 2, FLASH = 3, BORDER = 4, RED = 5, YELLOW = 6, INV_ORANGE = 7, FUEL = 8, DARK_YELLOW = 9, DARK_INV_ORANGE = 10;

/** One recorded position of a missile's trail. */
interface TrailPoint {
    x: number;
    y: number;
}

/**
 * What convertTrailToSand() reads from a missile: an enemy carries `trail`
 * or `dotted`, a player missile has neither (the lookups yield undefined).
 */
interface TrailSource {
    ox: number;
    oy: number;
    x: number;
    y: number;
    trail?: TrailPoint[] | null;
    dotted?: boolean;
}

/** Bounds of the grid cells changed since the last repaint. */
interface DirtyRect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    active: boolean;
}

/** The destructible pixel world: a Uint8Array grid painted into a canvas texture. */
export class Sand {
    declare scene: Phaser.Scene;
    declare w: number;
    declare h: number;
    declare grid: Uint8Array;
    declare acc: number;
    declare tickCount: number;
    // Created in the constructor, right after a texture of the same key is removed.
    declare tex: Phaser.Textures.CanvasTexture;
    declare ctx: CanvasRenderingContext2D;
    declare img: ImageData;
    declare image: Phaser.GameObjects.Image;
    declare dirty: DirtyRect;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.w = 800;
        this.h = 560;
        this.grid = new Uint8Array(this.w * this.h);
        this.acc = 0;
        this.tickCount = 0;

        if (scene.textures.exists('sandTex')) scene.textures.remove('sandTex');
        // createCanvas() returns null only for a key that is already taken, and the line above removed that key
        this.tex = scene.textures.createCanvas('sandTex', this.w, this.h)!;
        this.ctx = this.tex.getContext();
        this.img = this.ctx.createImageData(this.w, this.h);
        this.image = scene.add.image(0, 0, 'sandTex').setOrigin(0, 0).setDepth(2);
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };
    }

    /** The cell value at (x, y); BORDER outside the grid. */
    get(x: number, y: number): number {
        x |= 0; y |= 0;
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) return BORDER;
        return this.grid[y * this.w + x];
    }
    /** Writes a cell value and grows the dirty rect. */
    set(x: number, y: number, v: number): void {
        x |= 0; y |= 0;
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) return;
        let i = y * this.w + x;
        if (this.grid[i] === v) return;
        this.grid[i] = v;
        if (x < this.dirty.x0) this.dirty.x0 = x;
        if (x > this.dirty.x1) this.dirty.x1 = x;
        if (y < this.dirty.y0) this.dirty.y0 = y;
        if (y > this.dirty.y1) this.dirty.y1 = y;
        this.dirty.active = true;
    }
    /** Grows the dirty rect to include (x, y). */
    _mark(x: number, y: number): void {
        if (x < this.dirty.x0) this.dirty.x0 = x;
        if (x > this.dirty.x1) this.dirty.x1 = x;
        if (y < this.dirty.y0) this.dirty.y0 = y;
        if (y > this.dirty.y1) this.dirty.y1 = y;
        this.dirty.active = true;
    }
    /** True where missiles and bodies collide: SAND or BORDER. */
    isSolid(x: number, y: number): boolean {
        let v = this.get(x, y);
        return v === SAND || v === BORDER;
    }

    /** Clears the grid and stamps the battery mountains and the structure footprints. */
    buildWorld(batteries: Battery[], buildings: Rect[]): void {
        this.grid.fill(EMPTY);
        this.dirty = { x0: 0, y0: 0, x1: this.w, y1: this.h, active: true };
        for (let b of batteries) {
            this.heapMountain(b.x);
            this.fillRect(b.rect, BORDER);
        }
        for (let b of buildings) this.fillRect(b, BORDER);
        this.repaint();
    }

    /** Stamps the triangular sand mountain under a battery. */
    heapMountain(cx: number): void {
        for (let k = 0; k < MOUNTAIN_H; k++) {
            let hw = Math.max(1, Math.round(MOUNTAIN_HALF_W * (k + 1) / MOUNTAIN_H));
            let y = this.h - MOUNTAIN_H + k;
            for (let x = cx - hw; x <= cx + hw; x++) this.set(x, y, SAND);
        }
    }

    /** Fills a rectangle of cells with a value. */
    fillRect(rect: Rect, v: number): void {
        for (let y = rect.y; y < rect.y + rect.h; y++)
            for (let x = rect.x; x < rect.x + rect.w; x++) this.set(x, y, v);
    }
    
    clearRect(rect: Rect): void { this.fillRect(rect, EMPTY); }
    setBatteryBorder(b: Battery): void { this.fillRect(b.rect, BORDER); }

    /** Counts the sand gathered in a battery's footprint, then re-stamps its border. */
    countAndStampBorder(b: Battery): number {
        let count = 0;
        for (let y = b.rect.y; y < b.rect.y + b.rect.h; y++) {
            for (let x = b.rect.x; x < b.rect.x + b.rect.w; x++) {
                let v = this.get(x, y);
                if (v === SAND || v === ORANGE || v === FLASH) count++;
                this.set(x, y, BORDER);
            }
        }
        return count;
    }

    /** Stacks n sand grains in a column above a battery. */
    heapColumn(cx: number, n: number, rect: Rect): void {
        if (n <= 0) return;
        let halfW = Math.floor(rect.w / 2);
        let topY = rect.y - 1;
        let placed = 0;
        for (let layer = 1; placed < n; layer++) {
            let y = topY - layer + 1;
            if (y < 0) break;
            for (let off = -halfW; off <= halfW && placed < n; off++) {
                if (this.get(cx + off, y) === EMPTY) {
                    this.set(cx + off, y, SAND);
                    placed++;
                }
            }
        }
    }

    /** Counts the SAND cells in the mountain area of a battery. */
    countSandInBatteryFootprint(b: Battery): number {
        let count = 0;
        for (let y = this.h - MOUNTAIN_H; y < this.h; y++) {
            for (let x = b.x - MOUNTAIN_HALF_W; x <= b.x + MOUNTAIN_HALF_W; x++) {
                if (this.get(x, y) === SAND) count++;
            }
        }
        return count;
    }

    /** Drops `amount` sand back onto a battery's mountain. */
    restoreSandForBattery(b: Battery, amount: number): void {
        if (amount <= 0) return;
        let placed = 0;
        let peakY = this.h;
        for (let x = b.x - MOUNTAIN_HALF_W; x <= b.x + MOUNTAIN_HALF_W; x++) {
            let y = this.surfaceY(x);
            if (y < peakY) peakY = y;
        }
        let dropY = peakY - 2;
        for (let layer = 0; placed < amount; layer++) {
            let y = dropY - layer;
            if (y < 0) break;
            let spread = Math.min(MOUNTAIN_HALF_W, layer + 1);
            for (let off = -spread; off <= spread && placed < amount; off++) {
                if (this.get(b.x + off, y) === EMPTY) {
                    this.set(b.x + off, y, SAND);
                    placed++;
                }
            }
        }
    }

    /** The y of the first solid cell in a column (the grid height when empty). */
    surfaceY(x: number): number {
        x |= 0;
        if (x < 0 || x >= this.w) return this.h;
        for (let y = 0; y < this.h; y++) {
            let v = this.grid[y * this.w + x];
            if (v === SAND || v === BORDER) return y;
        }
        return this.h;
    }

    /** Stamps ORANGE grains along a segment. */
    spawnTrailSand(x0: number, y0: number, x1: number, y1: number): void {
        let dx = x1 - x0, dy = y1 - y0;
        let n = Math.max(1, Math.ceil(Math.hypot(dx, dy)));
        for (let s = 0; s <= n; s++) {
            let x = Math.round(x0 + dx * s / n);
            let y = Math.round(y0 + dy * s / n);
            if (this.get(x, y) === EMPTY) this.set(x, y, ORANGE);
        }
    }

    /** Stamps ORANGE grains along a segment every `pitch` pixels. */
    spawnDottedSand(x0: number, y0: number, x1: number, y1: number, pitch: number): void {
        let dx = x1 - x0, dy = y1 - y0;
        let n = Math.floor(Math.hypot(dx, dy)) || 1;
        for (let s = 0; s <= n; s += pitch) {
            let x = Math.round(x0 + dx * s / n);
            let y = Math.round(y0 + dy * s / n);
            if (this.get(x, y) === EMPTY) this.set(x, y, ORANGE);
        }
    }

    /** Lays a flight's trail into the grid: recorded trail, dotted leg or straight line. */
    convertTrailToSand(e: TrailSource): void {
        if (e.trail && e.trail.length > 1) {
            for (let i = 1; i < e.trail.length; i++) {
                this.spawnTrailSand(e.trail[i - 1].x, e.trail[i - 1].y, e.trail[i].x, e.trail[i].y);
            }
            let last = e.trail[e.trail.length - 1];
            this.spawnTrailSand(last.x, last.y, e.x, e.y);
        } else if (e.dotted) {
            this.spawnDottedSand(e.ox, e.oy, e.x, e.y, 8);
        } else {
            this.spawnTrailSand(e.ox, e.oy, e.x, e.y);
        }
    }

    /** Clears every burnable cell in a blast circle and marks the dirty rect. */
    carveCircle(cx: number, cy: number, r: number): void {
        let x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(this.w - 1, Math.ceil(cx + r));
        let y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(this.h - 1, Math.ceil(cy + r));
        let r2 = r * r;
        let g = this.grid, w = this.w;
        let dirty = this.dirty;
        for (let y = y0; y <= y1; y++) {
            let row = y * w;
            for (let x = x0; x <= x1; x++) {
                let dx = x - cx, dy = y - cy;
                if (dx * dx + dy * dy > r2) continue;
                let i = row + x;
                let v = g[i];
                if (v === SAND || v === ORANGE || v === FLASH || v === RED || v === YELLOW || v === FUEL || v === INV_ORANGE || v === DARK_YELLOW || v === DARK_INV_ORANGE) {
                    g[i] = EMPTY;
                    if (x < dirty.x0) dirty.x0 = x;
                    if (x > dirty.x1) dirty.x1 = x;
                    if (y < dirty.y0) dirty.y0 = y;
                    if (y > dirty.y1) dirty.y1 = y;
                    dirty.active = true;
                }
            }
        }
    }

    /** Accumulates time and runs the automata at TICK_RATE, then repaints. */
    update(_time: number, dt: number): void {
        this.acc += dt;
        let steps = 0;
        while (this.acc >= 1 / TICK_RATE && steps < 4) {
            this.acc -= 1 / TICK_RATE;
            this.tick();
            steps++;
        }
        if (steps > 0 || this.dirty.active) this.repaint();
    }

    /** One automata pass: falling sand and the fire/fuel/smoke rules, bottom-up with an alternating sweep direction. */
    tick(): void {
        let g = this.grid, w = this.w, h = this.h;
        for (let y = h - 1; y >= 0; y--) {
            let row = y * w, below = row + w, above = row - w;
            let ltr = ((y + this.tickCount) & 1) === 0;
            for (let k = 0; k < w; k++) {
                let x = ltr ? k : (w - 1 - k);
                let i = row + x;
                let v = g[i];
                if (v === EMPTY || v === BORDER) continue;

                // FLASH (White-hot debris) - Ignites Fuel, then dies
                if (v === FLASH) {
                    for (let oy = -1; oy <= 1; oy++) {
                        for (let ox = -1; ox <= 1; ox++) {
                            if (ox === 0 && oy === 0) continue;
                            let nx = x + ox, ny = y + oy;
                            if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                                let ni = ny * w + nx;
                                if (g[ni] === FUEL && Math.random() < 0.5) {
                                    g[ni] = RED; this._mark(nx, ny);
                                }
                            }
                        }
                    }
                    g[i] = EMPTY; this._mark(x, y); continue;
                }

                if (v === ORANGE) {
                    if (Math.random() < FLASH_CHANCE) { g[i] = FLASH; this._mark(x, y); continue; }
                    if (y + 1 < h && g[below + x] === EMPTY) { g[below + x] = ORANGE; g[i] = EMPTY; this._mark(x, y); this._mark(x, y + 1); }
                    continue;
                }

                // DARK_YELLOW (Transition state) - Does not move, turns to YELLOW
                if (v === DARK_YELLOW) {
                    g[i] = YELLOW; this._mark(x, y); continue;
                }

                // DARK_INV_ORANGE (Transition state) - Does not move, turns to INV_ORANGE
                if (v === DARK_INV_ORANGE) {
                    g[i] = INV_ORANGE; this._mark(x, y); continue;
                }

                // INV_ORANGE (Inverse Orange) - Falls UP, same rules as ORANGE, spreads up-diagonal
                if (v === INV_ORANGE) {
                    if (Math.random() < FLASH_CHANCE) { g[i] = FLASH; this._mark(x, y); continue; }
                    if (y > 0) {
                        let r = Math.random();
                        let nx = x;
                        if (r < 0.15) { // 15% chance to spread up-left
                            nx = x - 1;
                        } else if (r < 0.30) { // 15% chance to spread up-right
                            nx = x + 1;
                        } // else 70% chance to spread straight up
                        
                        if (nx >= 0 && nx < w && g[above + nx] === EMPTY) {
                            g[above + nx] = DARK_INV_ORANGE; g[i] = EMPTY; this._mark(x, y); this._mark(nx, y - 1);
                        }
                    }
                    continue;
                }

                // FLAME (Yellow) - Reverted to original probabilities, retains ping-pong & INV_ORANGE
                if (v === YELLOW) {
                    let isolated = true;
                    // ONLY considers RED pixels connected
                    if (x > 0 && g[i-1] === RED) isolated = false;
                    else if (x < w-1 && g[i+1] === RED) isolated = false;
                    else if (y > 0 && g[above + x] === RED) isolated = false;
                    else if (y < h-1 && g[below + x] === RED) isolated = false;

                    // Original death chances: 15% if isolated, 3% if connected to RED
                    if (Math.random() < (isolated ? 0.15 : 0.03)) {
                        g[i] = EMPTY;
                        if (Math.random() < 0.5) g[i] = INV_ORANGE; // Puff into smoke
                        this._mark(x, y);
                        continue;
                    }
                    
                    if (y > 0 && g[above + x] === EMPTY) {
                        // Original 15% chance to spread up, 5% chance to spawn smoke
                        if (Math.random() < 0.15) {
                            g[above + x] = DARK_YELLOW; this._mark(x, y - 1);
                        } else if (Math.random() < 0.05) {
                            g[above + x] = INV_ORANGE; this._mark(x, y - 1);
                        }
                    }
                    continue;
                }

                // FIRE (Red) - Falls like fuel, burns 10x longer, spreads, spawns flames
                if (v === RED) {
                    // Fall straight down
                    if (y + 1 < h && g[below + x] === EMPTY) {
                        g[below + x] = RED; g[i] = EMPTY; this._mark(x, y); this._mark(x, y + 1);
                        continue;
                    }
                    
                    if (Math.random() < 0.01) { // 1% burnout chance (10x longer)
                        g[i] = EMPTY;
                        if (Math.random() < 0.5) g[i] = INV_ORANGE; // Leave inverse orange smoke
                        this._mark(x, y);
                        continue;
                    }
                    
                    // Spread to adjacent FUEL
                    if (Math.random() < 0.4) {
                        for (let oy = -1; oy <= 1; oy++) {
                            for (let ox = -1; ox <= 1; ox++) {
                                if (ox === 0 && oy === 0) continue;
                                let nx = x + ox, ny = y + oy;
                                if (nx >= 0 && nx < w && ny >= 0 && ny < h) {
                                    let ni = ny * w + nx;
                                    if (g[ni] === FUEL && Math.random() < 0.5) {
                                        g[ni] = RED; this._mark(nx, ny);
                                    }
                                }
                            }
                        }
                    }
                    
                    // Spawn FLAME above
                    if (y > 0 && g[above + x] === EMPTY && Math.random() < 0.4) {
                        g[above + x] = YELLOW; this._mark(x, y - 1);
                    }
                    continue;
                }

                // FUEL (Dark Grey) - Falls vertically, ignites
                if (v === FUEL) {
                    // Fall straight down
                    if (y + 1 < h && g[below + x] === EMPTY) {
                        g[below + x] = FUEL; g[i] = EMPTY; this._mark(x, y); this._mark(x, y + 1);
                        continue;
                    }
                    
                    // Check if adjacent to RED or YELLOW (Fire)
                    let ignited = false;
                    if (x > 0 && (g[i-1] === RED || g[i-1] === YELLOW)) ignited = true;
                    else if (x < w-1 && (g[i+1] === RED || g[i+1] === YELLOW)) ignited = true;
                    else if (y > 0 && (g[above + x] === RED || g[above + x] === YELLOW)) ignited = true;
                    else if (y < h-1 && (g[below + x] === RED || g[below + x] === YELLOW)) ignited = true;
                    
                    if (ignited && Math.random() < 0.3) {
                        g[i] = RED; this._mark(x, y);
                    }
                    continue;
                }

                // SAND
                if (y + 1 < h) {
                    if (g[below + x] === EMPTY) { g[below + x] = SAND; g[i] = EMPTY; this._mark(x, y); this._mark(x, y + 1); continue; }
                    let d = Math.random() < 0.5 ? -1 : 1;
                    if (x + d >= 0 && x + d < w && g[below + x + d] === EMPTY) {
                        g[below + x + d] = SAND; g[i] = EMPTY; this._mark(x, y); this._mark(x + d, y + 1);
                    } else if (x - d >= 0 && x - d < w && g[below + x - d] === EMPTY) {
                        g[below + x - d] = SAND; g[i] = EMPTY; this._mark(x, y); this._mark(x - d, y + 1);
                    }
                }
            }
        }
        this.tickCount++;
    }

    /** Repaints the dirty rect into the canvas texture and resets the rect. */
    repaint(): void {
        if (!this.dirty.active) return;
        let data = this.img.data, g = this.grid, w = this.w, h = this.h;
        let x0 = Math.max(0, this.dirty.x0);
        let y0 = Math.max(0, this.dirty.y0);
        let x1 = Math.min(w - 1, this.dirty.x1);
        let y1 = Math.min(h - 1, this.dirty.y1);
        for (let y = y0; y <= y1; y++) {
            let row = y * w;
            for (let x = x0; x <= x1; x++) {
                let i = row + x;
                let v = g[i];
                let p = i << 2;
                if (v === EMPTY || v === BORDER) { data[p + 3] = 0; continue; }
                if (v === ORANGE || v === INV_ORANGE) {
                    data[p] = 255; data[p + 1] = 136; data[p + 2] = 0; data[p + 3] = 235;
                } else if (v === FLASH) {
                    data[p] = 255; data[p + 1] = 255; data[p + 2] = 255; data[p + 3] = 255;
                } else if (v === RED) {
                    data[p] = 255; data[p + 1] = 50; data[p + 2] = 50; data[p + 3] = 255;
                } else if (v === YELLOW) {
                    data[p] = 255; data[p + 1] = 200; data[p + 2] = 50; data[p + 3] = 200;
                } else if (v === DARK_YELLOW) {
                    data[p] = 200; data[p + 1] = 150; data[p + 2] = 0; data[p + 3] = 200;
                } else if (v === DARK_INV_ORANGE) {
                    data[p] = 200; data[p + 1] = 100; data[p + 2] = 0; data[p + 3] = 235;
                } else if (v === FUEL) {
                    data[p] = 80; data[p + 1] = 80; data[p + 2] = 80; data[p + 3] = 255;
                } else {
                    let t = Math.min(1, (h - y) / MOUNTAIN_H);
                    data[p] = (255 * t) | 0; data[p + 1] = 255; data[p + 2] = 255; data[p + 3] = 255;
                }
            }
        }
        this.ctx.putImageData(this.img, 0, 0, x0, y0, x1 - x0 + 1, y1 - y0 + 1);
        this.tex.refresh();
        this.dirty = { x0: this.w, y0: this.h, x1: 0, y1: 0, active: false };
    }
}

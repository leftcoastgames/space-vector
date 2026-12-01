// Solar System hub — rendering. Deterministic vector generators (rocky and
// gas-giant planets seeded per body), the sun, orbit paths, the ship, ghost
// ships with trails, gravity wells, the ping sweep and scale-free labels.
// Zero assets: everything is Graphics primitives, same seed → same planet
// on every client (docs/solar_system.md section 10). The minimap is a DOM
// 2D-canvas overlay so the camera's zoom can never warp it.

import {
    BODIES, type BodyDef, type PredDot, bodyById, bodyPos, TORUS,
} from './system.js';

/** Hash-based value noise: deterministic [0,1) for any seed/index. */
function hash(n: number): number {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
}

export function colorNum(hex: string): number {
    return parseInt(hex.slice(1), 16);
}

/** Pull an RGB color toward black by (1 - keep). */
function darken(rgb: number, keep: number): number {
    const r = Math.round(((rgb >> 16) & 255) * keep);
    const g = Math.round(((rgb >> 8) & 255) * keep);
    const b = Math.round((rgb & 255) * keep);
    return (r << 16) | (g << 8) | b;
}

// ---------------------------------------------------- planet geometry ---

interface Crater { a: number; d: number; r: number }
interface Blotch { a: number; d: number; rx: number; ry: number }
interface RockyGeom {
    bumps: number[];      // radial noise samples around the limb
    craters: Crater[];
    maria: Blotch[];
}
interface Band { y0: number; y1: number; mix: number; waveAmp: number; waveF: number; phase: number; dir: number }
interface GasGeom {
    bands: Band[];
    storms: Blotch[];
}

const GEOM = new Map<string, RockyGeom | GasGeom>();

function rockyGeom(seed: number): RockyGeom {
    const bumps: number[] = [];
    for (let i = 0; i < 36; i++) bumps.push(hash(seed * 7.31 + i * 2.17));
    const craters: Crater[] = [];
    const n = 8 + Math.floor(hash(seed * 3.7) * 13);
    for (let i = 0; i < n; i++) {
        craters.push({
            a: hash(seed * 11.3 + i * 5.1) * Math.PI * 2,
            d: 0.15 + hash(seed * 13.7 + i * 3.3) * 0.72,
            r: 0.06 + hash(seed * 17.9 + i * 7.7) * 0.13,
        });
    }
    const maria: Blotch[] = [];
    for (let i = 0; i < 2 + Math.floor(hash(seed * 23.1) * 2); i++) {
        maria.push({
            a: hash(seed * 29.3 + i * 9.1) * Math.PI * 2,
            d: hash(seed * 31.7 + i * 4.4) * 0.6,
            rx: 0.16 + hash(seed * 37.1 + i * 6.2) * 0.18,
            ry: 0.10 + hash(seed * 41.3 + i * 8.8) * 0.12,
        });
    }
    return { bumps, craters, maria };
}

function gasGeom(seed: number): GasGeom {
    const bands: Band[] = [];
    const n = 7 + Math.floor(hash(seed * 5.7) * 6);
    let y = -1;
    for (let i = 0; i < n; i++) {
        const h = 2 / n * (0.6 + hash(seed * 9.1 + i * 3.7) * 0.8);
        bands.push({
            y0: y,
            y1: Math.min(1, y + h),
            mix: hash(seed * 12.7 + i * 5.3),
            waveAmp: (0.01 + hash(seed * 15.3 + i * 7.1) * 0.03),
            waveF: 2 + hash(seed * 18.1 + i * 2.9) * 3,
            phase: hash(seed * 21.7 + i * 4.1) * Math.PI * 2,
            dir: hash(seed * 25.1 + i) > 0.5 ? 1 : -1,
        });
        y += h;
        if (y >= 1) break;
    }
    const storms: Blotch[] = [];
    const sn = 1 + Math.floor(hash(seed * 27.7) * 2);
    for (let i = 0; i < sn; i++) {
        storms.push({
            a: 0, d: 0,
            rx: 0.10 + hash(seed * 31.1 + i * 5.5) * 0.10,
            ry: 0.05 + hash(seed * 34.7 + i * 3.3) * 0.05,
        });
    }
    return { bands, storms };
}

function geomFor(b: BodyDef): RockyGeom | GasGeom {
    let g = GEOM.get(b.id);
    if (!g) {
        g = b.kind === 'gas' ? gasGeom(b.seed) : rockyGeom(b.seed);
        GEOM.set(b.id, g);
    }
    return g;
}

/** band color = base lerped toward accent by mix (in RGB). */
function lerpColor(base: string, accent: string, m: number): number {
    const br = parseInt(base.slice(1, 3), 16), bg = parseInt(base.slice(3, 5), 16), bb = parseInt(base.slice(5, 7), 16);
    const ar = parseInt(accent.slice(1, 3), 16), ag = parseInt(accent.slice(3, 5), 16), ab = parseInt(accent.slice(5, 7), 16);
    const r = Math.round(br + (ar - br) * m);
    const g = Math.round(bg + (ag - bg) * m);
    const bl = Math.round(bb + (ab - bb) * m);
    return (r << 16) | (g << 8) | bl;
}

// ---------------------------------------------------------- drawing ---

/** Static orbit paths around the sun (drawn once, in world coordinates). */
export function drawOrbits(gfx: Phaser.GameObjects.Graphics): void {
    gfx.lineStyle(1, 0x2a3c50, 0.35);
    for (const b of BODIES) gfx.strokeCircle(0, 0, b.orbitR);
}

/** The sun: a flickering phosphor star at the origin. */
export function drawSun(gfx: Phaser.GameObjects.Graphics, t: number): void {
    const f = 0.85 + 0.15 * Math.sin(t * 2.3) * Math.sin(t * 1.17 + 1.3);
    gfx.fillStyle(0xffd76e, 0.95 * f);
    gfx.fillCircle(0, 0, 88 * (0.97 + 0.03 * f));
    gfx.fillStyle(0xffffcc, 0.8);
    gfx.fillCircle(0, 0, 46);
    gfx.lineStyle(2, 0xffd76e, 0.22);
    gfx.strokeCircle(0, 0, 128 + 10 * Math.sin(t * 0.9));
    gfx.lineStyle(1, 0xffd76e, 0.10);
    gfx.strokeCircle(0, 0, 176 + 16 * Math.sin(t * 0.6 + 2));
}

function drawRocky(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, t: number, g: RockyGeom): void {
    // base surface: the palette color pulled well down toward rock, so the
    // bright accent stays reserved for rims and highlights
    const base = darken(colorNum(b.colors[0]), 0.42);
    const accent = colorNum(b.colors[1]);
    // limb: noise-displaced silhouette — ±1.5% now, so the body reads as a
    // true circle with texture instead of a lumpy blob (docs §10)
    const pts: Phaser.Types.Math.Vector2Like[] = [];
    for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        const r = b.r * (1 + (g.bumps[i] - 0.5) * 0.03);
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    gfx.fillStyle(base, 1);
    gfx.fillPoints(pts as unknown as Phaser.Math.Vector2[], true);
    // maria: darker blotches
    gfx.fillStyle(0x000000, 0.18);
    for (const m of g.maria) {
        const px = cx + Math.cos(m.a) * m.d * b.r;
        const py = cy + Math.sin(m.a) * m.d * b.r;
        gfx.fillEllipse(px, py, m.rx * 2 * b.r, m.ry * 2 * b.r);
    }
    // craters: dark floor + bright accent rim on the sun-facing side; drawn
    // fully on the disc (draw-time clamp — the seeded data is untouched)
    const sunAng = Math.atan2(-cy, -cx);   // toward the sun at the origin
    for (const c of g.craters) {
        const cd = Math.min(c.d, 0.94 - c.r);
        const px = cx + Math.cos(c.a) * cd * b.r;
        const py = cy + Math.sin(c.a) * cd * b.r;
        const cr = c.r * b.r;
        gfx.fillStyle(0x000000, 0.34);
        gfx.fillCircle(px, py, cr);
        gfx.lineStyle(1.5, accent, 0.75);
        gfx.beginPath();
        gfx.arc(px, py, cr, sunAng - 1.15, sunAng + 1.15);
        gfx.strokePath();
        gfx.lineStyle(1, 0x000000, 0.4);
        gfx.beginPath();
        gfx.arc(px, py, cr, sunAng + Math.PI - 0.9, sunAng + Math.PI + 0.9);
        gfx.strokePath();
    }
    // limb: dark edge along the ACTUAL silhouette polygon (a circle would cut
    // across the bumps) + a hair of accent light on the sun side
    gfx.lineStyle(2, 0x000000, 0.5);
    gfx.strokePoints(pts as unknown as Phaser.Math.Vector2[], true, false);
    gfx.lineStyle(1, accent, 0.3);
    gfx.beginPath();
    gfx.arc(cx, cy, b.r * 0.985 - 0.5, sunAng - 1.4, sunAng + 1.4);
    gfx.strokePath();
    void t;
}

function drawGas(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, t: number, g: GasGeom): void {
    const r = b.r;
    // base disc: a full circle even where no band reaches (poles of a short
    // band run) — the old generator drew translucent slivers over bare space
    gfx.fillStyle(lerpColor(b.colors[0], b.colors[1], 0.3), 1);
    gfx.fillCircle(cx, cy, r);
    const SAMPLES = 48;
    // shared boundaries: edge j (between band j-1 and band j) is computed ONCE
    // from band j's own wave — neighbours agree by construction, so bands tile
    // with no gaps and no double-painted slivers (the old code drew the same
    // boundary twice with different wave phases, which tore holes at the rim)
    const edgeY = (j: number, fx: number): number => {
        if (j <= 0) return -1;
        if (j >= g.bands.length) return 1;
        const bd = g.bands[j];
        return Math.min(bd.y0, 1)
            + Math.sin(fx * bd.waveF + t * 0.15 * bd.dir + bd.phase) * bd.waveAmp;
    };
    // one sample per column: the boundary point pulled onto the disc — inside
    // it stays on the wave, past the half-width it lands exactly on the rim,
    // so the silhouette is the true circle (the disc is convex, so every
    // polygon chord between on-disc points stays inside the disc)
    const onDisc = (fx: number, y: number): Phaser.Types.Math.Vector2Like => {
        const yy = Math.max(-1, Math.min(1, y));
        const hw = Math.sqrt(Math.max(0, 1 - yy * yy));
        return { x: cx + Math.max(-hw, Math.min(hw, fx)) * r, y: cy + yy * r };
    };
    const OVERLAP = 0.012;   // each band overdraws ~1% into its neighbour: no AA hairline seams
    for (let i = 0; i < g.bands.length; i++) {
        const band = g.bands[i];
        const col = lerpColor(b.colors[0], b.colors[1], band.mix);
        const top: Phaser.Types.Math.Vector2Like[] = [];
        const bot: Phaser.Types.Math.Vector2Like[] = [];
        for (let k = 0; k <= SAMPLES; k++) {
            const fx = -1 + (2 * k) / SAMPLES;
            top.push(onDisc(fx, edgeY(i, fx)));
            bot.push(onDisc(fx, edgeY(i + 1, fx) + (i < g.bands.length - 1 ? OVERLAP : 0)));
        }
        gfx.fillStyle(col, 1);
        gfx.fillPoints(top.concat(bot.reverse()) as unknown as Phaser.Math.Vector2[], true);
    }
    // storms: 1-2 oval swirls drifting with the bands, centers clamped so
    // the whole oval stays on the disc
    gfx.fillStyle(colorNum(b.colors[1]), 0.5);
    g.storms.forEach((s, i) => {
        let sx = (hash(b.seed * 41.9 + i) - 0.5) * 1.2 * r + Math.sin(t * 0.05 * (i ? 1 : -1) + i) * 4;
        let sy = (hash(b.seed * 47.3 + i) - 0.5) * 1.2 * r;
        const cd = Math.hypot(sx, sy);
        const lim = Math.max(0, r * 0.62 - s.rx * r);
        if (cd > lim) {
            sx *= lim / cd;
            sy *= lim / cd;
        }
        gfx.fillEllipse(cx + sx, cy + sy, s.rx * 2 * r, s.ry * 2 * r);
    });
    // limb darkening
    gfx.lineStyle(2, 0x000000, 0.4);
    gfx.strokeCircle(cx, cy, r);
}

function drawStation(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, t: number): void {
    const accent = colorNum(b.colors[1]);
    const rot = t * 0.05;
    gfx.lineStyle(2.5, colorNum(b.colors[0]), 1);
    gfx.strokeCircle(cx, cy, b.r);
    gfx.strokeCircle(cx, cy, b.r * 0.3);
    gfx.lineStyle(1.5, accent, 0.9);
    for (let i = 0; i < 6; i++) {
        const a = rot + (i / 6) * Math.PI * 2;
        gfx.beginPath();
        gfx.moveTo(cx + Math.cos(a) * b.r * 0.3, cy + Math.sin(a) * b.r * 0.3);
        gfx.lineTo(cx + Math.cos(a) * b.r, cy + Math.sin(a) * b.r);
        gfx.strokePath();
    }
    // the docking bay: a bright notch on the rim
    gfx.fillStyle(accent, 1);
    const ba = rot + Math.PI / 2;
    gfx.fillCircle(cx + Math.cos(ba) * b.r, cy + Math.sin(ba) * b.r, 5);
}

/** Draw one body at its UTC position; returns that position. */
export function drawBody(gfx: Phaser.GameObjects.Graphics, b: BodyDef, t: number, highlight: number): { x: number; y: number } {
    const p = bodyPos(b, t);
    if (b.kind === 'station') drawStation(gfx, b, p.x, p.y, t);
    else if (b.kind === 'gas') drawGas(gfx, b, p.x, p.y, t, geomFor(b) as GasGeom);
    else drawRocky(gfx, b, p.x, p.y, t, geomFor(b) as RockyGeom);
    if (highlight > 0) {
        gfx.lineStyle(2, colorNum(b.colors[1]), 0.3 + 0.5 * highlight);
        gfx.strokeCircle(p.x, p.y, b.r + 8 + 6 * (1 - highlight));
    }
    return p;
}

/** Fading gravity-well rings, shown while inside an SOI. */
export function drawGravityWell(gfx: Phaser.GameObjects.Graphics, b: BodyDef, t: number): void {
    const p = bodyPos(b, t);
    const alphas = [0.14, 0.09, 0.05];
    const fracs = [0.4, 0.62, 0.85];
    for (let i = 0; i < 3; i++) {
        gfx.lineStyle(1.5, colorNum(b.colors[1]), alphas[i]);
        gfx.strokeCircle(p.x, p.y, b.soi * fracs[i]);
    }
}

/** The vector chevron ship (and ghosts, dimmer, thinner). */
export function drawShip(gfx: Phaser.GameObjects.Graphics, x: number, y: number, angle: number, spool: number, color: string, ghost: boolean, t: number): void {
    const pts = [[14, 0], [-11, -8], [-7, 0], [-11, 8]];
    const c = Math.cos(angle), s = Math.sin(angle);
    const path = pts.map(([px, py]) => ({ x: x + px * c - py * s, y: y + px * s + py * c }));
    gfx.lineStyle(ghost ? 1.5 : 2, colorNum(color), ghost ? 0.55 : 1);
    gfx.beginPath();
    gfx.moveTo(path[0].x, path[0].y);
    for (let i = 1; i < path.length; i++) gfx.lineTo(path[i].x, path[i].y);
    gfx.closePath();
    gfx.strokePath();
    if (!ghost && spool > 0.15) {
        const flick = 0.7 + 0.3 * hash(Math.floor(t * 30));
        const len = 10 + spool * 16 * flick;
        gfx.lineStyle(2, 0xff8800, 0.8);
        gfx.beginPath();
        gfx.moveTo(x - 11 * c, y - 11 * s);
        gfx.lineTo(x - (11 + len) * c, y - (11 + len) * s);
        gfx.strokePath();
    }
}

/** A ghost's fading trail (oldest first). */
export function drawTrail(gfx: Phaser.GameObjects.Graphics, trail: Array<{ x: number; y: number }>, color: string): void {
    if (trail.length < 2) return;
    const cn = colorNum(color);
    gfx.lineStyle(1, cn, 0.35);
    gfx.beginPath();
    gfx.moveTo(trail[0].x, trail[0].y);
    for (let i = 1; i < trail.length; i++) gfx.lineTo(trail[i].x, trail[i].y);
    gfx.strokePath();
}

/** The expanding radar-ping sweep ring. */
export function drawPing(gfx: Phaser.GameObjects.Graphics, x: number, y: number, r: number, alpha: number): void {
    gfx.lineStyle(3, 0x00ffcc, alpha);
    gfx.strokeCircle(x, y, r);
    gfx.lineStyle(1, 0x00ffcc, alpha * 0.5);
    gfx.strokeCircle(x, y, Math.max(1, r - 14));
}

/** Scale-free labels: constant screen size regardless of camera zoom. */
export function makeLabels(scene: Phaser.Scene): { name: Phaser.GameObjects.Text; sub: Phaser.GameObjects.Text }[] {
    return BODIES.map((b) => {
        const name = scene.add.text(0, 0, b.name, {
            fontFamily: 'Courier New', fontSize: '13px', color: b.colors[1], fontStyle: 'bold',
        }).setOrigin(0.5, 0).setDepth(20);
        const sub = scene.add.text(0, 0, '', {
            fontFamily: 'Courier New', fontSize: '11px', color: '#9fb3c8',
        }).setOrigin(0.5, 0).setDepth(20);
        return { name, sub };
    });
}

// ------------------------------------------------------- minimap DOM ---

/**
 * The minimap: a small 2D-canvas overlay, bottom-right, torus-relative.
 * DOM because a Phaser object would warp under the camera's zoom.
 */
export function drawMinimapDOM(
    cv: HTMLCanvasElement,
    ship: { x: number; y: number; angle: number },
    ghosts: Array<{ x: number; y: number; color: string }>,
    t: number,
    targetId: string | null,
): void {
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const W = cv.width, H = cv.height;
    const cx = W / 2, cy = H / 2;
    const scale = (Math.min(W, H) / 2 - 6) / TORUS;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(5, 10, 16, 0.78)';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(W, H) / 2 - 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 130, 170, 0.5)';
    ctx.stroke();
    // orbits
    ctx.strokeStyle = 'rgba(42, 60, 80, 0.7)';
    for (const b of BODIES) {
        ctx.beginPath();
        ctx.arc(cx, cy, b.orbitR * scale, 0, Math.PI * 2);
        ctx.stroke();
    }
    // the sun
    ctx.fillStyle = '#ffd76e';
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fill();
    // bodies
    for (const b of BODIES) {
        const p = bodyPos(b, t);
        const px = cx + p.x * scale, py = cy + p.y * scale;
        ctx.fillStyle = b.colors[1];
        ctx.beginPath();
        ctx.arc(px, py, b.id === 'station' ? 2.5 : 3.5, 0, Math.PI * 2);
        ctx.fill();
        if (b.id === targetId) {
            ctx.strokeStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(px, py, 6 + 2 * Math.sin(t * 6), 0, Math.PI * 2);
            ctx.stroke();
        }
    }
    // ghosts
    for (const g of ghosts) {
        ctx.fillStyle = g.color;
        ctx.globalAlpha = 0.7;
        ctx.fillRect(cx + g.x * scale - 1, cy + g.y * scale - 1, 2.5, 2.5);
        ctx.globalAlpha = 1;
    }
    // the ship: dot + heading tick
    const sx = cx + ship.x * scale, sy = cy + ship.y * scale;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(sx, sy, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + Math.cos(ship.angle) * 8, sy + Math.sin(ship.angle) * 8);
    ctx.stroke();
}

/** Torus-relative compass bearing (world angle) from a to b. */
export function bearingTo(ax: number, ay: number, bx: number, by: number): number {
    let dx = bx - ax, dy = by - ay;
    if (dx > TORUS) dx -= 2 * TORUS; else if (dx < -TORUS) dx += 2 * TORUS;
    if (dy > TORUS) dy -= 2 * TORUS; else if (dy < -TORUS) dy += 2 * TORUS;
    return Math.atan2(dy, dx);
}

/**
 * The starfield: world-fixed, cell-repeated hashed stars with a twinkle —
 * motion has to read against something, and this is the zero-asset way.
 * Stars render at constant SCREEN size (radius compensated by the camera
 * zoom) so they stay visible fully zoomed out, and while the ship is moving
 * fast they stretch into motion streaks along the velocity vector. Drawn
 * first in the world graphics so everything paints over it.
 */
export function drawStarfield(
    gfx: Phaser.GameObjects.Graphics,
    view: Phaser.Geom.Rectangle,
    t: number,
    zoom: number,
    vx: number,
    vy: number,
): void {
    const CELL = 900;
    const PER = 7;
    const z = Math.max(zoom, 0.15);
    const speed = Math.hypot(vx, vy);
    // streaks: screen-space length ~2.2% of the speed, applied in world
    // units (divided by zoom), zero below ~300 px/s where motion reads fine
    const streak = speed > 300 ? Math.min(speed, 2800) * 0.022 / z : 0;
    const dirX = speed > 1 ? vx / speed : 0;
    const dirY = speed > 1 ? vy / speed : 0;
    const x0 = Math.floor(view.x / CELL) - 1, x1 = Math.floor((view.x + view.width) / CELL) + 1;
    const y0 = Math.floor(view.y / CELL) - 1, y1 = Math.floor((view.y + view.height) / CELL) + 1;
    for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
            for (let i = 0; i < PER; i++) {
                const hx = hash(cx * 13.37 + cy * 7.77 + i * 3.1);
                const hy = hash(cx * 5.19 + cy * 17.3 + i * 9.7);
                const sx = (cx + hx) * CELL;
                const sy = (cy + hy) * CELL;
                const tw = 0.55 + 0.45 * Math.abs(Math.sin(t * (0.5 + hx * 1.6) + hy * 6.28));
                const rad = (1 + Math.round(hash(cx * 2.1 + cy * 3.3 + i * 4.2))) / z;
                if (streak > 3) {
                    const len = streak * (0.45 + 0.55 * hx);
                    gfx.lineStyle(Math.max(1.2, 1.6 / z), 0xbfd8ff, Math.min(0.95, tw + 0.2));
                    gfx.beginPath();
                    gfx.moveTo(sx, sy);
                    gfx.lineTo(sx - dirX * len, sy - dirY * len);
                    gfx.strokePath();
                } else {
                    gfx.fillStyle(0xbfd8ff, Math.min(0.9, tw));
                    gfx.fillCircle(sx, sy, rad);
                }
            }
        }
    }
}

// -------------------------------------------- platinumbelt ship kit ---
// The hull, the barrel pips, the four RCS ports and the engine plume are
// platinumbelt's, verbatim — same geometry, same discrete 80 ms flicker,
// same colors. The hub ship is a cola ship with nowhere to go but places.

const SHIP_PTS = [[12, 0], [-9, -7.5], [-6.75, -3.75], [-6.75, 3.75], [-9, 7.5]];
const SHIP_PIPS = [[9, 1], [9, -1]];
const RCS_PORTS = [
    [7, -2.25, 0.707, -0.707],    // nose-starboard, exhaust up-right
    [-7.5, -6.5, -0.707, -0.707], // upper wingtip, exhaust up-left
    [-7.5, 6.5, -0.707, 0.707],   // lower wingtip, exhaust down-left
    [7, 2.25, 0.707, 0.707],      // nose-port, exhaust down-right
];

export interface RcsRecord {
    nx: number;   // nozzle position (world)
    ny: number;
    ex: number;   // exhaust axis (world unit)
    ey: number;
}

/** platinumbelt's thrusterPuff: fire the 1-2 ports whose thrust axis best
 * matches the wanted acceleration direction, given the current facing. */
export function rcsPortsFor(x: number, y: number, angle: number, dirX: number, dirY: number): RcsRecord[] {
    const c = Math.cos(angle), s = Math.sin(angle);
    return RCS_PORTS
        .map(([px, py, exx, exy]): RcsRecord & { dot: number } => {
            const tx = -(exx * c - exy * s), ty = -(exx * s + exy * c); // thrust axis
            return { nx: x + (px * c - py * s), ny: y + (px * s + py * c), ex: exx * c - exy * s, ey: exx * s + exy * c, dot: tx * dirX + ty * dirY };
        })
        .filter((p) => p.dot >= 0.45)
        .sort((a, b2) => b2.dot - a.dot)
        .slice(0, 2);
}

/** Draw the hull exactly like cola: wireframe chevron + two barrel pips. */
export function drawHull(gfx: Phaser.GameObjects.Graphics, x: number, y: number, angle: number, color: string, ghost: boolean): void {
    const c = Math.cos(angle), s = Math.sin(angle);
    const toWorld = (p: number[]): { x: number; y: number } => ({
        x: x + (p[0] * c - p[1] * s),
        y: y + (p[0] * s + p[1] * c),
    });
    gfx.lineStyle(ghost ? 1.5 : 2, colorNum(color), ghost ? 0.55 : 1);
    const pts = SHIP_PTS.map(toWorld);
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        gfx.lineBetween(a.x, a.y, b.x, b.y);
    }
    if (!ghost) {
        gfx.fillStyle(0xaaffcc, 1);
        for (const p of SHIP_PIPS) {
            const w = toWorld(p);
            gfx.fillRect(w.x - 1, w.y - 1, 2, 2);
        }
    }
}

/** The main engine plume: a stroked triangle snapped to discrete flicker
 * sizes, growing straight out of the hull's tail-notch corners. */
export function drawEngineFlame(gfx: Phaser.GameObjects.Graphics, x: number, y: number, angle: number, spool: number, t: number): void {
    if (spool <= 0.02) return;
    const c = Math.cos(angle), s = Math.sin(angle);
    const toWorld = (p: number[]): { x: number; y: number } => ({
        x: x + (p[0] * c - p[1] * s),
        y: y + (p[0] * s + p[1] * c),
    });
    const flick = [0.55, 0.8, 1.0][Math.floor(t / 0.08) % 3];
    const apex = toWorld([-6.75 - 14 * flick, 0]);
    const a = toWorld([-6.75, -3.75]);
    const b = toWorld([-6.75, 3.75]);
    gfx.lineStyle(1.5, 0xff8800, 0.95);
    gfx.lineBetween(a.x, a.y, apex.x, apex.y);
    gfx.lineBetween(apex.x, apex.y, b.x, b.y);
}

/** The RCS plumes: one stroked triangle per firing port, apex out at about
 * a third of the hull, discrete flicker with per-port phase offsets. */
export function drawRcsPlumes(gfx: Phaser.GameObjects.Graphics, fired: RcsRecord[], t: number): void {
    gfx.lineStyle(1.5, 0xbfffd0, 0.9);
    fired.forEach((p, idx) => {
        const flick = [0.55, 0.8, 1.0][Math.floor(t / 0.08 + 1 + idx * 0.33) % 3];
        const len = 4 + 3 * flick;
        const bx = -p.ey * 2, by = p.ex * 2;   // base half-width, perpendicular to exhaust
        gfx.lineBetween(p.nx + bx, p.ny + by, p.nx + p.ex * len, p.ny + p.ey * len);
        gfx.lineBetween(p.nx + p.ex * len, p.ny + p.ey * len, p.nx - bx, p.ny - by);
    });
}

/** Target brackets: four corner marks around the selected object. */
export function drawTargetBrackets(gfx: Phaser.GameObjects.Graphics, x: number, y: number, r: number, color: string, t: number): void {
    const cn = colorNum(color);
    const rr = r + 12 + 2 * Math.sin(t * 4);
    const arm = Math.max(6, rr * 0.28);
    gfx.lineStyle(2, cn, 0.9);
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const cx = x + sx * rr, cy = y + sy * rr;
        gfx.lineBetween(cx, cy, cx - sx * arm, cy);
        gfx.lineBetween(cx, cy, cx, cy - sy * arm);
    }
}

/** The predicted path: platinumbelt solver dots — orange, arc-spaced,
 * twinkling, alpha fading along the path. Dots that were generated inside a
 * body's SOI are drawn in that SOI's frame (planet-relative), so a capture
 * reads as a closed ellipse riding along with the planet. */
export function drawPrediction(gfx: Phaser.GameObjects.Graphics, pts: PredDot[], closed: boolean, t: number): void {
    const n = pts.length;
    for (let i = 0; i < n; i++) {
        const d = pts[i];
        let x = d.x, y = d.y;
        if (d.soi) {
            // this leg lives in the body's frame: draw it relative to where
            // the body is NOW, so the capture rides along with the planet
            const bp = bodyPos(bodyById(d.soi), t);
            x = bp.x + d.rx;
            y = bp.y + d.ry;
        }
        const fade = 0.9 - (i / n) * 0.55;
        const tw = 0.55 + 0.45 * Math.abs(Math.sin(t0() * 3 + i * 1.7));
        gfx.fillStyle(0xff8800, fade * tw);
        gfx.fillCircle(x, y, 1.5);
    }
    if (closed && n) {
        const last = pts[n - 1];
        let x = last.x, y = last.y;
        if (last.soi) {
            const bp = bodyPos(bodyById(last.soi), t);
            x = bp.x + last.rx;
            y = bp.y + last.ry;
        }
        gfx.lineStyle(1, 0x00ffcc, 0.5);
        gfx.strokeCircle(x, y, 8);
    }
}

function t0(): number {
    return performance.now() / 1000;
}

/** A dashed SOI boundary: segmented arcs in the body's accent color. */
export function drawSoiDash(gfx: Phaser.GameObjects.Graphics, b: BodyDef, t: number): void {
    const p = bodyPos(b, t);
    const SEG = 40;
    gfx.lineStyle(1.5, colorNum(b.colors[1]), 0.22);
    for (let i = 0; i < SEG; i++) {
        const a0 = (i / SEG) * Math.PI * 2;
        const a1 = a0 + (Math.PI * 2 / SEG) * 0.35;   // 35% duty = dash
        gfx.beginPath();
        gfx.arc(p.x, p.y, b.soi, a0, a1);
        gfx.strokePath();
    }
}

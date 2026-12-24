/**
 * render — the hub's vector rendering: bodies, stations, starfield, belts and the ship.
 * Produces: the color/lerp helpers, the rocky/gas geometry generators, the station and body draw passes, the baked sprites, the DOM minimap, the ship's hull/plumes and the trajectory prediction.
 * Consumes: system's BODIES/state (positions, palettes, the ship pose), Phaser Graphics/Images, the customization state.
 */
// Solar System hub — rendering. Deterministic vector generators (rocky and
// gas-giant planets seeded per body), the sun, orbit paths, the ship, ghost
// ships with trails, gravity wells, the ping sweep and scale-free labels.
// Zero assets: everything is Graphics primitives, same seed → same planet
// on every client (docs/solar_system.md section 10). The minimap is a DOM
// 2D-canvas overlay so the camera's zoom can never warp it.

import {
    BODIES, MU_SUN, BELT_R0, BELT_R1, type BodyDef, type PredDot, bodyById,
    bodyPos, TORUS,
} from './system.js';

/** Hash-based value noise: deterministic [0,1) for any seed/index. */
function hash(n: number): number {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
}

/** '#rrggbb' -> a 0xRRGGBB number. */
/** '#rrggbb' -> a 0xRRGGBB number. */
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

// ------------------------------------------------------ ping shimmer ---
// Platinum Belt's ping vocabulary: the ring sweeps, and whatever it passes
// gets its OWN LINES lit — bright at the hit, decaying over PING_FLASH, with
// a fast flutter on top (the shimmer). Strokes lerp toward the body's accent
// and gain a hair of width; fills stay put, so it reads as the object's
// lines lighting up, not a wash over the sprite. drawBody sets
// SHIM/SHIM_ACCENT per body and the body's art functions call ls() for every
// lineStyle (bake paths never set SHIM, so textures are untouched).

const PING_FLASH = 1.25;               // s — matches platinumbelt's flashTime
let SHIM = 0;                          // 0..1 shimmer, set per body draw
let SHIM_ACCENT = 0xffffff;            // the body's accent to lerp toward

/** The line-style shorthand: width, color and alpha in one call. */
function ls(gfx: Phaser.GameObjects.Graphics, width: number, color: number, alpha: number): void {
    if (SHIM <= 0) {
        gfx.lineStyle(width, color, alpha);
        return;
    }
    const s = SHIM * (0.75 + 0.25 * Math.sin(t0() * 26));
    gfx.lineStyle(width + s * 1.2, lerpNumColor(color, SHIM_ACCENT, s * 0.8), Math.min(1, alpha + s * 0.45));
}

/** Linear interpolation between two colors by mixer m in [0, 1]. */
function lerpNumColor(a: number, b: number, m: number): number {
    const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * m);
    const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * m);
    const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * m);
    return (r << 16) | (g << 8) | bl;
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

/** The seeded rocky-body geometry (jagged silhouette + craters). */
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

/** The seeded gas-giant geometry (banded ellipse arcs). */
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

/** The cached geometry for a body (rocky vs gas, by seed). */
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

/** How strongly the sun swamps the camera for a view: 1 with the sun near
 * the view center, fading to 0 past the frame — drives the starfield dim. */
/** How much the sun's wash suppresses markers inside a view (0..1). */
export function sunSwamp(view: Phaser.Geom.Rectangle): number {
    const d = Math.hypot(view.centerX, view.centerY);   // the sun sits at the origin
    const half = Math.hypot(view.width, view.height) / 2;
    const k = Math.max(0, Math.min(1, 1 - d / (half * 1.15)));
    return k * k * k;
}

/** Draws a rocky body: silhouette, craters and palette. */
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
        ls(gfx, 1.5, accent, 0.75);
        gfx.beginPath();
        gfx.arc(px, py, cr, sunAng - 1.15, sunAng + 1.15);
        gfx.strokePath();
        ls(gfx, 1, 0x000000, 0.4);
        gfx.beginPath();
        gfx.arc(px, py, cr, sunAng + Math.PI - 0.9, sunAng + Math.PI + 0.9);
        gfx.strokePath();
    }
    // limb: dark edge along the ACTUAL silhouette polygon (a circle would cut
    // across the bumps) + a hair of accent light on the sun side
    ls(gfx, 2, 0x000000, 0.5);
    gfx.strokePoints(pts as unknown as Phaser.Math.Vector2[], true, false);
    ls(gfx, 1, accent, 0.3);
    gfx.beginPath();
    gfx.arc(cx, cy, b.r * 0.985 - 0.5, sunAng - 1.4, sunAng + 1.4);
    gfx.strokePath();
    void t;
}

/** Draws a gas giant: banded disc, limb shading and palette. */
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
    ls(gfx, 2, 0x000000, 0.4);
    gfx.strokeCircle(cx, cy, r);
}

/** Draws the player-customized station hull (callsign, palette, trim). */
function drawCustomStation(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, rot: number): void {
    const accent = colorNum(b.colors[1]);
    const dark = darken(colorNum(b.colors[0]), 0.3);
    const r = b.r;
    // TIDAL LOCK: `rot` is the station's lock angle (live: theta0 + omega*t +
    // 1.5pi; bake: 0) — one face (the dock eye) stays pointed at the parent
    // planet, exactly like a real station keeping its orientation relative
    // to its orbit.
    const at = (lx: number, ly: number): { x: number; y: number } => ({
        x: cx + Math.cos(rot) * lx - Math.sin(rot) * ly,
        y: cy + Math.sin(rot) * lx + Math.cos(rot) * ly,
    });
    // ISS-PROPORTIONED ARRAY (reference: International_Space_Station_top_view):
    // a long central truss, two pairs of TALL outer panel wings (2x2 grid of
    // tall rectangles each), two pairs of shorter 3-COLUMN inner wings, and a
    // VERTICAL module stack through the middle with a crossbar on top.
    const ink = colorNum(b.colors[0]);
    const panel = (lx: number, ly: number, w: number, h: number): void => {
        const q = [
            at(lx - w, ly - h), at(lx + w, ly - h),
            at(lx + w, ly + h), at(lx - w, ly + h),
        ];
        gfx.fillStyle(dark, 1);
        gfx.fillPoints(q as unknown as Phaser.Math.Vector2[], true);
        ls(gfx, 1.5, accent, 0.9);
        gfx.strokePoints(q as unknown as Phaser.Math.Vector2[], true, false);
    };
    // outer wings: 2 tall panels per quadrant (a 2-column pair, split by the
    // reference's center gap), PUSHED OUT so the outer edge lands flush with
    // the truss ends — the arrays bound the central structure, not the other
    // way round
    for (const sx of [-1, 1]) {
        for (const c of [1.79, 2.84]) {         // pair columns, same spacing
            for (const sy of [-1, 1]) {
                panel(sx * c * r, sy * 1.12 * r, 0.26 * r, 0.78 * r);
            }
        }
    }
    // inner wings -> HEXAGON LATTICE: a 7-cell honeycomb flower each side of
    // the core — the "solar powered beehive". Defined here, drawn AFTER the
    // truss below (the lattice sits in front of the rails, not behind them).
    const hexPts: Array<[number, number]> = [];
    for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        hexPts.push([Math.cos(a), Math.sin(a)]);
    }
    const hexFill = darken(ink, 0.55);          // lit cells, not page-ink holes
    const hex = (hcx: number, hcy: number, hr: number): void => {
        const q = hexPts.map(([hx, hy]) => at(hcx + hx * hr, hcy + hy * hr));
        gfx.fillStyle(hexFill, 1);
        gfx.fillPoints(q as unknown as Phaser.Math.Vector2[], true);
        ls(gfx, 1.2, accent, 0.8);
        gfx.strokePoints(q as unknown as Phaser.Math.Vector2[], true, false);
    };
    // the truss: two rails with cross-gussets, full span
    ls(gfx, 1.5, ink, 1);
    for (const ry of [-0.09, 0.09]) {
        const a0 = at(-3.1 * r, ry * r);
        const a1 = at(3.1 * r, ry * r);
        gfx.beginPath();
        gfx.moveTo(a0.x, a0.y);
        gfx.lineTo(a1.x, a1.y);
        gfx.strokePath();
    }
    ls(gfx, 1, accent, 0.5);
    for (const gx of [-2.8, -1.6, 1.6, 2.8]) {
        const g0 = at(gx * r, -0.09 * r);
        const g1 = at(gx * r, 0.09 * r);
        gfx.beginPath();
        gfx.moveTo(g0.x, g0.y);
        gfx.lineTo(g1.x, g1.y);
        gfx.strokePath();
    }
    // the beehive flowers, drawn ON TOP of the truss (front structure)
    for (const sx of [-1, 1]) {
        const hc = sx * 1.02 * r;               // flower center, on the truss
        const cell = 0.2 * r;
        hex(hc, 0, cell);                       // center cell
        for (let k = 0; k < 6; k++) {           // six cells around it
            const a = (k / 6) * Math.PI * 2;
            hex(hc + Math.cos(a) * cell * 1.74, Math.sin(a) * cell * 1.74, cell * 0.96);
        }
    }
    // the central stack: a MIXED-SHAPE cluster through the middle — crossbar,
    // hex core (the beehive's heart), one circle module, a small keel rect —
    // with the dock eye on the hex's top vertex
    const cross = [
        at(-0.55 * r, -0.62 * r), at(0.55 * r, -0.62 * r),
        at(0.55 * r, -0.44 * r), at(-0.55 * r, -0.44 * r),
    ];
    gfx.fillStyle(dark, 1);
    gfx.fillPoints(cross as unknown as Phaser.Math.Vector2[], true);
    ls(gfx, 1.5, accent, 0.9);
    gfx.strokePoints(cross as unknown as Phaser.Math.Vector2[], true, false);
    // hex core: the main mass, echoing the lattice wings
    {
        const q = hexPts.map(([hx, hy]) => at(hx * 0.34 * r, hy * 0.34 * r));
        gfx.fillStyle(dark, 1);
        gfx.fillPoints(q as unknown as Phaser.Math.Vector2[], true);
        ls(gfx, 2, accent, 1);
        gfx.strokePoints(q as unknown as Phaser.Math.Vector2[], true, false);
    }
    // a circle module offset along the stack + a small keel rect below
    {
        const p = at(0.22 * r, 0.16 * r);
        gfx.fillStyle(darken(ink, 0.45), 1);
        gfx.fillCircle(p.x, p.y, 0.18 * r);
        ls(gfx, 1.5, accent, 0.85);
        gfx.strokeCircle(p.x, p.y, 0.18 * r);
    }
    {
        const kw = 0.34 * r, kh = 0.4 * r;
        const keel = [
            at(-kw / 2, 0.3 * r - kh / 2), at(kw / 2, 0.3 * r - kh / 2),
            at(kw / 2, 0.3 * r + kh / 2), at(-kw / 2, 0.3 * r + kh / 2),
        ];
        gfx.fillStyle(dark, 1);
        gfx.fillPoints(keel as unknown as Phaser.Math.Vector2[], true);
        ls(gfx, 1.5, accent, 0.8);
        gfx.strokePoints(keel as unknown as Phaser.Math.Vector2[], true, false);
    }
    // greeble dots across the hex core
    gfx.fillStyle(accent, 0.8);
    for (const [gx, gy] of [[-0.1, -0.05], [0.02, 0.08], [0.12, -0.12]]) {
        const p = at(gx * r, gy * r);
        gfx.fillCircle(p.x, p.y, 1.5);
    }
    // the dock eye: on the hex core's top vertex — attached
    const eye = at(0, -0.34 * r);
    gfx.fillStyle(accent, 1);
    gfx.fillCircle(eye.x, eye.y, r * 0.1);
    ls(gfx, 1, accent, 0.5);
    gfx.strokeCircle(eye.x, eye.y, r * 0.16);
}

/** Draws the NUMERO station's distinct silhouette (lock = the capture blink). */
function drawNumeroStation(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, lock: number): void {
    const accent = colorNum(b.colors[1]);
    const r = b.r;
    // FOUR THICK DOUGHNUTS in a row receding OUTWARD (the front/left ring
    // brightest, each behind a clearly darker step, drawn back to front —
    // front ring on top). Each ring is ONE THICK STROKE (band weight without
    // ink punching, so nothing erases its neighbours) with counter-rotating
    // tick dots riding the band. NOTHING else — no central body: the rings
    // ARE the station. TIDAL LOCK: the whole row rotates with the orbit so
    // the front ring faces the parent planet.
    const N = 4;
    const ink = 0x050a10;
    gfx.save();
    gfx.translateCanvas(cx, cy);
    gfx.rotateCanvas(lock);
    for (let i = N - 1; i >= 0; i--) {
        const px = i * r * 0.34;
        // keep = 1 at the front (full accent, on top) falling to 0.22 at the
        // back — darken's second arg is a MULTIPLIER toward black, so 0 was
        // painting the front ring pure black (inverted ramp)
        const col = darken(accent, 1 - i * 0.26);
        const rot = (i % 2 ? -1 : 1) * lock * (0.4 + i * 0.1);
        const rMid = r * 0.85;                   // band centerline
        const band = r * 0.3;                    // band thickness
        ls(gfx, band, col, 1);
        gfx.strokeCircle(px, 0, rMid);
        // counter-rotating tick dots on the band's centerline
        gfx.fillStyle(ink, 0.9);
        for (let k = 0; k < 8; k++) {
            const a = rot + (k / 8) * Math.PI * 2;
            gfx.fillCircle(px + Math.cos(a) * rMid, Math.sin(a) * rMid, 1.6);
        }
        // crisp outer edge line
        ls(gfx, 1, col, 0.7);
        gfx.strokeCircle(px, 0, rMid + band * 0.5);
    }
    // the only marker: a small dock dot at the front ring's hub
    gfx.fillStyle(accent, 1);
    gfx.fillCircle(0, 0, 2.5);
    gfx.restore();
}

/** Draws a station by body (custom or NUMERO), with its beacon pulse. */
function drawStation(gfx: Phaser.GameObjects.Graphics, b: BodyDef, cx: number, cy: number, t: number): void {
    // the lock angle: theta0 + omega*t, plus the custom art's fixed 1.5 pi
    // face offset (numero's art has none — its row points radially)
    const rot = b.theta0 + b.omega * t + (b.id === 'numero' ? 0 : Math.PI * 1.5);
    if (b.id === 'numero') drawNumeroStation(gfx, b, cx, cy, rot);
    else drawCustomStation(gfx, b, cx, cy, rot);
}

// ------------------------------------------------------- baked bodies ---
// The potato's remaining render wall was Graphics tessellation: every body
// re-issued its full art — a 36-point silhouette, maria, craters with rim
// arcs, gas bands, the station lattice — EVERY frame (docs/
// hub_performance_plan.md §4.2.2). Rigid art is baked ONCE into a texture
// and placed as an Image: bodies only ever translate/rotate. The sun-lit
// rims bake with the sun at ROCKY_SUN_BAKE in texture space; per frame the
// Image rotates by sunAng - ROCKY_SUN_BAKE so the lit rims still face the
// real sun. Gas bands bake at t=0 — the 1-4 px band-wave drift and storm
 // wander go static (the one visual concession, recorded in the plan doc).

export interface BodyArt {
    img: Phaser.GameObjects.Image;
    station: boolean;
    rotOff: number;      // the art's fixed angle offset (custom station: 1.5 pi)
    originX: number;     // rotation pivot inside the texture (numero: front ring)
}

/** Bakes a body's vector art into a retained texture (drawn once, moved per frame). */
export function bakeBody(scene: Phaser.Scene, b: BodyDef, key: string): BodyArt {
    // STATIONS BAKE UNROTATED (rot = 0) and rotate per frame. The old bake
    // drew the art at its t=0 lock angle inside a box sized for the
    // unrotated design — whatever the rotation swung outside the box was
    // clipped (customization's wing tips, numero's rear rings). Extents
    // below are the UNROTATED art plus stroke bleed.
    let w: number, h: number, ox = 0.5, rotOff = 0;
    if (b.id === 'numero') {
        // doughnuts recede along local +x to 1.02r + band; the local origin
        // (front ring's center) is the pivot, so the Image origin shifts
        w = Math.ceil(b.r * 3.02 + 8);
        h = Math.ceil(b.r * 2 + 8);
        ox = (b.r + 4) / w;
    } else if (b.kind === 'station') {
        w = Math.ceil(b.r * 6.2 + 8);      // truss spans +-3.1r
        h = Math.ceil(b.r * 3.8 + 8);      // wing tips reach +-1.9r
        rotOff = Math.PI * 1.5;            // the art's fixed face offset
    } else {
        w = Math.ceil(b.r * 2 + 10);       // limb bumps (+1.5%) + stroke bleed
        h = w;
    }
    const g = scene.add.graphics();
    const cx = b.id === 'numero' ? b.r + 4 : w / 2;   // numero's local origin
    const cy = h / 2;
    if (b.kind === 'station') {
        if (b.id === 'numero') drawNumeroStation(g, b, cx, cy, 0);
        else drawCustomStation(g, b, cx, cy, 0);
    } else if (b.kind === 'gas') drawGas(g, b, w / 2, h / 2, 0, geomFor(b) as GasGeom);
    else drawRocky(g, b, w / 2, h / 2, 0, geomFor(b) as RockyGeom);
    if (scene.textures.exists(key)) scene.textures.remove(key);
    g.generateTexture(key, w, h);
    g.destroy();
    const img = scene.add.image(0, 0, key).setOrigin(ox, 0.5).setDepth(4).setVisible(false);
    return { img, station: b.kind === 'station', rotOff, originX: ox };
}

/** Draw one body at its UTC position; returns that position. The belt is a
 * place, not a drawable body — its rocks render separately (drawBelt).
 * `flash` is ping-shimmer seconds (PING_FLASH at the hit, decaying to 0) —
 * the body draws through the Graphics path so its own lines shimmer. */
/** The per-frame body pass: sprite placement plus the SOI/label overlays; returns the body's screen position. */
export function drawBody(gfx: Phaser.GameObjects.Graphics, b: BodyDef, t: number, flash = 0): { x: number; y: number } {
    const p = bodyPos(b, t);
    if (b.kind === 'belt') return p;
    SHIM = flash > 0 ? Math.min(1, flash / PING_FLASH) : 0;
    SHIM_ACCENT = colorNum(b.colors[1]);
    if (b.kind === 'station') drawStation(gfx, b, p.x, p.y, t);
    else if (b.kind === 'gas') drawGas(gfx, b, p.x, p.y, t, geomFor(b) as GasGeom);
    else drawRocky(gfx, b, p.x, p.y, t, geomFor(b) as RockyGeom);
    SHIM = 0;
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
/** The DOM body list in the corner of the map view (the fast-travel mirror). */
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
    // the belt: a faint annulus band between planets 4 and 5
    ctx.strokeStyle = 'rgba(0, 255, 204, 0.30)';
    ctx.lineWidth = Math.max(1, (BELT_R1 - BELT_R0) * scale);
    ctx.beginPath();
    ctx.arc(cx, cy, ((BELT_R0 + BELT_R1) / 2) * scale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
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
        if (b.kind === 'belt') continue;                 // drawn as the band above
        const p = bodyPos(b, t);
        const px = cx + p.x * scale, py = cy + p.y * scale;
        ctx.fillStyle = b.colors[1];
        ctx.beginPath();
        ctx.arc(px, py, b.kind === 'station' ? 2.5 : 3.5, 0, Math.PI * 2);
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
 * first in the world graphics so everything paints over it. Kept as per-star
 * Graphics on purpose: the total rasterized area is ~1000 px, and the baked
 * tile experiment (plan §4.2.3) moved 12 Mpx of transparent blend per frame
 * into the GPU process — a cost the phase timers never saw but the
 * presentation did.
 */
/** Bakes and draws the static starfield layer. */
export function drawStarfield(
    gfx: Phaser.GameObjects.Graphics,
    view: Phaser.Geom.Rectangle,
    t: number,
    zoom: number,
    vx: number,
    vy: number,
    dim = 0,
): void {
    const CELL = 900;
    const PER = 7;
    const z = Math.max(zoom, 0.15);
    const glow = 1 - 0.85 * dim;           // the sun swamps the stars
    const speed = Math.hypot(vx, vy);
    // streaks: screen-space length ~2.2% of the speed, applied in world
    // units (divided by zoom), zero below ~300 px/s where motion reads fine
    const streak = speed > 300 ? Math.min(speed, 2800) * 0.022 / z : 0;
    const dirX = speed > 1 ? vx / speed : 0;
    const dirY = speed > 1 ? vy / speed : 0;
    const x0 = Math.floor(view.x / CELL) - 1, x1 = Math.floor((view.x + view.width) / CELL) + 1;
    const y0 = Math.floor(view.y / CELL) - 1, y1 = Math.floor((view.y + view.height) / CELL) + 1;
    if (streak > 3) {
        // STREAK PASS AS ONE PATH: the wide zoomed-out view sees ~240 stars,
        // and a beginPath/strokePath PER STAR was ~240 tessellated commands
        // per frame — the autopilot scene's whole gate margin. One accumulated
        // path + ONE stroke = one command; the per-star twinkle alpha flattens
        // to a single value (streaks read fine uniform at speed).
        gfx.lineStyle(Math.max(1.2, 1.6 / z), 0xbfd8ff, Math.min(0.95, 0.75 * glow));
        gfx.beginPath();
        for (let cx = x0; cx <= x1; cx++) {
            for (let cy = y0; cy <= y1; cy++) {
                for (let i = 0; i < PER; i++) {
                    const hx = hash(cx * 13.37 + cy * 7.77 + i * 3.1);
                    const hy = hash(cx * 5.19 + cy * 17.3 + i * 9.7);
                    const sx = (cx + hx) * CELL;
                    const sy = (cy + hy) * CELL;
                    const len = streak * (0.45 + 0.55 * hx);
                    gfx.moveTo(sx, sy);
                    gfx.lineTo(sx - dirX * len, sy - dirY * len);
                }
            }
        }
        gfx.strokePath();
        return;
    }
    for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
            for (let i = 0; i < PER; i++) {
                const hx = hash(cx * 13.37 + cy * 7.77 + i * 3.1);
                const hy = hash(cx * 5.19 + cy * 17.3 + i * 9.7);
                const sx = (cx + hx) * CELL;
                const sy = (cy + hy) * CELL;
                const tw = 0.55 + 0.45 * Math.abs(Math.sin(t * (0.5 + hx * 1.6) + hy * 6.28));
                const rad = (1 + Math.round(hash(cx * 2.1 + cy * 3.3 + i * 4.2))) / z;
                // squares, not circles: at 1-2 px a dot is a dot, and a rect
                // is one quad where a circle tessellates to ~10 segments
                const r2 = rad * 2;
                gfx.fillStyle(0xbfd8ff, Math.min(0.9, tw * glow));
                gfx.fillRect(sx - rad, sy - rad, r2, r2);
            }
        }
    }
}

// --------------------------------------------------------- baked belt ---
// The belt drew ~260 jagged polygons + 500 alpha-pulsing motes as
// tessellated Graphics commands every frame (plan §4.2.4) — now shape
// sprites with their Kepler parameters precomputed; per frame they only
// rotate, cull and place. (Star tiles were tried and REVERTED: 12 fully
// tiled 1024 px quads pushed ~12 Mpx of transparent blend per frame into
// the GPU process — invisible to the phase timers but paid by the
// presentation — so the starfield stays per-star Graphics circles, whose
// total rasterized area is ~1000 px.)

const BELT_SHAPES = 6;
const BELT_ROCKS = 260;
const BELT_DUST = 500;

export interface BeltHandle {
    rocks: Phaser.GameObjects.Image[];
    motes: Phaser.GameObjects.Image[];
    rockDefs: Array<{ rr: number; om: number; ph: number; shape: number; sc: number }>;
    moteDefs: Array<{ rr: number; om: number; ph: number; rate: number; ph2: number; sc: number }>;
}

/** Bakes the asteroid belt's sprite atlas (seeded rocky chunks). */
export function bakeBelt(scene: Phaser.Scene): BeltHandle {
    // belt rock shapes: the original per-rock vertex jitter bucketed to 6
    // shared outlines (at 10-26 px and 0.55 alpha the sharing does not read),
    // baked at the max radius; per-rock scale sets the rest
    for (let v = 0; v < BELT_SHAPES; v++) {
        const key = `rock-${v}`;
        if (scene.textures.exists(key)) scene.textures.remove(key);
        const g = scene.add.graphics();
        const n = 7 + Math.floor(hash(v * 3.1) * 4);
        const pts: Phaser.Types.Math.Vector2Like[] = [];
        for (let k = 0; k < n; k++) {
            const ka = (k / n) * Math.PI * 2 + hash(v * 11.3 + k) * 0.5;
            const kr = 26 * (0.68 + hash(v * 17.9 + k * 2.3) * 0.45);
            pts.push({ x: 32 + Math.cos(ka) * kr, y: 32 + Math.sin(ka) * kr });
        }
        g.lineStyle(1.2, 0x9fb3c8, 0.55);
        g.strokePoints(pts as unknown as Phaser.Math.Vector2[], true, false);
        g.generateTexture(key, 64, 64);
        g.destroy();
    }
    const moteKey = 'mote';
    if (scene.textures.exists(moteKey)) scene.textures.remove(moteKey);
    {
        const g = scene.add.graphics();
        g.fillStyle(0xcfe8ff, 1);
        g.fillCircle(3, 3, 3);
        g.generateTexture(moteKey, 6, 6);
        g.destroy();
    }

    const rockDefs: BeltHandle['rockDefs'] = [];
    const rocks: Phaser.GameObjects.Image[] = [];
    for (let i = 0; i < BELT_ROCKS; i++) {
        const rr = BELT_R0 + 20 + hash(i * 13.37) * (BELT_R1 - BELT_R0 - 40);
        const def = { rr, om: Math.sqrt(MU_SUN / (rr * rr * rr)), ph: hash(i * 7.77) * Math.PI * 2, shape: Math.floor(hash(i * 3.1) * BELT_SHAPES) % BELT_SHAPES, sc: (10 + hash(i * 5.19) * 16) / 26 };
        rockDefs.push(def);
        rocks.push(scene.add.image(0, 0, `rock-${def.shape}`).setDepth(2).setVisible(false));
    }
    const moteDefs: BeltHandle['moteDefs'] = [];
    const motes: Phaser.GameObjects.Image[] = [];
    for (let i = 0; i < BELT_DUST; i++) {
        const rr = BELT_R0 + 8 + hash(i * 19.7) * (BELT_R1 - BELT_R0 - 16);
        moteDefs.push({ rr, om: Math.sqrt(MU_SUN / (rr * rr * rr)), ph: hash(i * 23.3) * Math.PI * 2, rate: 0.8 + hash(i * 3.7) * 1.4, ph2: i * 1.9, sc: 0.2 + hash(i * 9.1) * 0.3 });
        motes.push(scene.add.image(0, 0, moteKey).setDepth(2).setVisible(false));
    }
    return { rocks, motes, rockDefs, moteDefs };
}

/** Belt sprites on their Kepler orbits, view-culled. Per-mote alpha keeps
 * the original sparkle. */
/** Draws the belt sprites at their orbital positions within the view. */
export function drawBeltSprites(h: BeltHandle, view: Phaser.Geom.Rectangle, t: number): void {
    const pad = 60;
    const vx0 = view.x - pad, vy0 = view.y - pad;
    const vx1 = view.x + view.width + pad, vy1 = view.y + view.height + pad;
    for (let i = 0; i < h.rocks.length; i++) {
        const d = h.rockDefs[i];
        const ang = d.ph + d.om * t;
        const x = Math.cos(ang) * d.rr, y = Math.sin(ang) * d.rr;
        const img = h.rocks[i];
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) {
            img.setVisible(false);
            continue;
        }
        img.setVisible(true).setPosition(x, y).setScale(d.sc);
    }
    for (let i = 0; i < h.motes.length; i++) {
        const d = h.moteDefs[i];
        const ang = d.ph + d.om * t;
        const x = Math.cos(ang) * d.rr, y = Math.sin(ang) * d.rr;
        const img = h.motes[i];
        if (x < vx0 || x > vx1 || y < vy0 || y > vy1) {
            img.setVisible(false);
            continue;
        }
        const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * d.rate + d.ph2));
        img.setVisible(true).setPosition(x, y).setScale(d.sc).setAlpha(0.5 * tw);
    }
}

// ------------------------------------------------------ asteroid belt ---

// (the per-frame belt swarm moved to the baked sky/belt section above)

// -------------------------------------------------------------- comet ---
// (the comet moved to the hub scene as the baked comet kit — gradients +
// additive quads + drifting motes; cometPos here stays the pure ephemeris)

// -------------------------------------------- platinumbelt ship kit ---
// The hull, the barrel pips, the four RCS ports and the engine plume are
// platinumbelt's ship, verbatim (bodies.js SHIP_PTS is the canonical table)
// — same geometry, same discrete 80 ms flicker, same colors. The hub ship
// is a cola ship with nowhere to go but places.

const SHIP_PTS = [[12, 0], [-9, -7.5], [-6.75, -3.75], [-6.75, 3.75], [-9, 7.5]];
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
/** The RCS ports of the hull firing for a wanted thrust direction. */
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

/** Draw the hull exactly like cola: wireframe chevron + two barrel pips.
 * `flash` is ping-shimmer seconds — the phosphor lines light toward white. */
/** Draws the ship's phosphor wireframe hull, pips and the ghost flash. */
export function drawHull(gfx: Phaser.GameObjects.Graphics, x: number, y: number, angle: number, color: string, ghost: boolean, flash = 0): void {
    const c = Math.cos(angle), s = Math.sin(angle);
    const toWorld = (p: number[]): { x: number; y: number } => ({
        x: x + (p[0] * c - p[1] * s),
        y: y + (p[0] * s + p[1] * c),
    });
    if (flash > 0) {
        const k = Math.min(1, flash / PING_FLASH) * (0.78 + 0.22 * Math.sin(t0() * 26));
        gfx.lineStyle((ghost ? 1.5 : 2) + k * 1.6, lerpNumColor(colorNum(color), 0xffffff, k), Math.min(1, (ghost ? 0.55 : 1) + k * 0.45));
    } else {
        gfx.lineStyle(ghost ? 1.5 : 2, colorNum(color), ghost ? 0.55 : 1);
    }
    const pts = SHIP_PTS.map(toWorld);
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        gfx.lineBetween(a.x, a.y, b.x, b.y);
    }
}

/** The main engine plume: a stroked triangle snapped to discrete flicker
 * sizes, growing straight out of the hull's tail-notch corners. */
/** Draws the main engine flame, spool-scaled with the hard-snap flicker. */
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
/** Draws the RCS plumes for the ports firing this frame. */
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
 * reads as a closed ellipse riding along with the planet. Dots outside the
 * view (plus margin) are skipped — the chain can run thousands of pixels
 * past the frame edge. */
/** Draws the fast-travel prediction path and its closing ring, seam-wrapped. */
export function drawPrediction(gfx: Phaser.GameObjects.Graphics, pts: PredDot[], closed: boolean, t: number, view: Phaser.Geom.Rectangle): void {
    const n = pts.length;
    // KERBAL RULE: a path that lives entirely in ONE SOI renders in that
    // SOI's frame — riding the body — so a circular orbit draws as a circle
    // and the primary's own motion is ignored. A path crossing SOI
    // boundaries renders as its true future world line (per-dot frames
    // sliding with different moving bodies was the warp).
    const uniform = n > 0 && pts.every((p) => p.soi === pts[0].soi) && pts[0].soi !== null;
    const anchor = uniform ? bodyPos(bodyById(pts[0].soi!), t) : null;
    const at = (d: PredDot): { x: number; y: number } =>
        anchor ? { x: anchor.x + d.rx, y: anchor.y + d.ry } : { x: d.x, y: d.y };
    const pad = 100;
    const vx0 = view.x - pad, vy0 = view.y - pad;
    const vx1 = view.x + view.width + pad, vy1 = view.y + view.height + pad;
    let drawn = 0;
    for (let i = 0; i < n; i++) {
        const d = pts[i];
        const p = at(d);
        if (p.x < vx0 || p.x > vx1 || p.y < vy0 || p.y > vy1) continue;
        const fade = 0.9 - (i / n) * 0.55;
        const tw = 0.55 + 0.45 * Math.abs(Math.sin(t0() * 3 + i * 1.7));
        gfx.fillStyle(0xff8800, fade * tw);
        gfx.fillCircle(p.x, p.y, 1.5);
        drawn++;
    }
    if (closed && drawn) {
        const last = at(pts[n - 1]);
        gfx.lineStyle(1, 0x00ffcc, 0.5);
        gfx.strokeCircle(last.x, last.y, 8);
    }
    void t;
}

/** The animation clock in seconds (the render helpers' shared t). */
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

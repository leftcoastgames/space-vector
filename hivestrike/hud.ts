// HIVE STRIKE - HUD layer, M7: the Su-27 Flanker interior.
// The interface pass: cockpit framing copied from the researched Su-27
// view — bubble-canopy side rails that BANK with steer, the broad
// glareshield, the filled blue-grey instrument panel carrying the ADI
// attitude ball (two-tone, bank-following), flanking round gauges, the
// SPO-15 "Beryoza" RWR scope (armed enemies ring it with threat lamps),
// EKRAN warning-lamp clusters, and the stick boot. The ILS-31 combiner
// glass sits on the windshield centerline with phosphor-green symbology:
// aircraft datum + horizon line, right pitch ladder, left/right data
// columns (speed / distance / altitude), top heading tape, the gun cross
// (the reticle now LIVES here), and the gun-funnel brackets. The master
// caution lamp sits on the glareshield's right end.
// All screen-space (800x600), drawn onto the renderer's dynamic layer.

import { COCKPIT, COLORS } from './models.js';
import type { CockpitPt } from './models.js';
import type { HiveStrikeScene, Shooter } from './hivestrike.js';
import type { Vec2 } from './math3d.js';
import type { VectorRenderer } from './vector.js';

const CX = 400, CY = 300;

/** Draws one cockpit instrument centered at (cx, cy) with radius r. */
type InstrumentFn = (cx: number, cy: number, r: number) => void;

export class Hud {
    declare scene: HiveStrikeScene;
    declare vr: VectorRenderer;
    declare lampOn: boolean;
    declare lampTimer: number;
    // gun-barrel charge meters (M7): 1 = ready, 0 = empty; the scene
    // recharges them and the HUD draws the ammo quarters on the combiner
    declare barrelA: number;
    declare barrelB: number;

    constructor(scene: HiveStrikeScene, vr: VectorRenderer) {
        this.scene = scene;
        this.vr = vr;
        this.lampOn = false;
        this.lampTimer = 0;
        this.barrelA = 1; this.barrelB = 1;
    }

    warn(): void { this.lampOn = true; this.lampTimer = 0.9; }

    // bank: -1..1 steer x; cockpit frame tilts with it
    // invuln: >0 while respawn-blinking — draws the shield ring + blink
    draw(t: number, dt: number, steerX: number, steerY: number, reticle: Vec2, invuln = 0): void {
        const vr = this.vr;
        const scene = this.scene;
        const bank = steerX * 0.10;   // radians-ish tilt for the frame
        const cb = Math.cos(bank), sb = Math.sin(bank);
        const rot = (x: number, y: number): Vec2 => ({ x: CX + x * cb - y * sb, y: CY + y * cb + x * sb });

        // ---- panel band: filled silhouette (occludes the world) ----
        const poly = (pts: CockpitPt[], color: number, alpha: number, width = 1.5): void => {
            for (let i = 0; i < pts.length - 1; i++) {
                const a = rot(pts[i][0], pts[i][1]);
                const b = rot(pts[i + 1][0], pts[i + 1][1]);
                vr.line(a.x, a.y, b.x, b.y, color, alpha, width);
            }
        };
        // the panel polygon banks with the frame; fill it with the page ink
        // first (occlusion), then stroke its top edge as the glareshield
        const panelPts = COCKPIT.panel;
        const screenPanel = panelPts.map(p => rot(p[0], p[1]));
        vr.dyn.fillStyle(0x050a10, 1);
        // fillPoints() is declared with Phaser.Math.Vector2[] but only reads x/y;
        // the panel holds plain { x, y } points
        vr.dyn.fillPoints(screenPanel as Phaser.Math.Vector2[], true);
        // panel edge stroke (the dash silhouette)
        for (let i = 0; i < screenPanel.length - 1; i++) {
            vr.line(screenPanel[i].x, screenPanel[i].y,
                screenPanel[i + 1].x, screenPanel[i + 1].y, COLORS.panelTeal, 0.55, 2);
        }
        // canopy rails + glareshield lines (structure, dim)
        poly(COCKPIT.railL, COLORS.structure, 0.30);
        poly(COCKPIT.railR, COLORS.structure, 0.30);
        poly(COCKPIT.wingL, COLORS.panelTeal, 0.5);
        poly(COCKPIT.wingR, COLORS.panelTeal, 0.5);

        // ---- instruments ON the panel (they bank with the frame) ----
        const ins = (ix: number, iy: number, r: number, fn: InstrumentFn): void => {
            // instrument center in banked frame
            const c = rot(ix, iy);
            fn(c.x, c.y, r);
        };
        // ADI attitude ball: blue over brown halves, split follows bank
        ins(COCKPIT.adi.x, COCKPIT.adi.y, COCKPIT.adi.r, (cx, cy, r): void => {
            // two half-disks clipped to the circle (approx: two arcs + chord)
            // horizon split follows bank: the ball counter-rolls
            const hb = -bank * 1.6;
            const bcy = Math.sin(hb) * r, bcx = Math.cos(hb) * r;
            // blue half: fill above the horizon chord, brown below
            // (drawn as chord-split arcs — the vector idiom of a ball)
            const seg = 14;
            for (let i = 0; i < seg; i++) {
                const a0 = -Math.PI + (i / seg) * Math.PI;
                const a1 = -Math.PI + ((i + 1) / seg) * Math.PI;
                // blue (sky): upper semicircle above chord line
                vr.line(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r,
                    cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, COLORS.adBlue, 0.8, 1.5);
                vr.line(cx + Math.cos(a0) * r, cy - Math.sin(a0) * r,
                    cx + Math.cos(a1) * r, cy - Math.sin(a1) * r, COLORS.adBrown, 0.8, 1.5);
            }
            // horizon chord + the fixed miniature wings (the aircraft datum)
            vr.line(cx - bcx * r / Math.cos(0), cy + bcy, cx + bcx * r / Math.cos(0), cy + bcy, COLORS.white, 0.85, 1.5);
            vr.line(cx - r * 0.5, cy, cx - r * 0.15, cy, COLORS.white, 0.85, 1.5);
            vr.line(cx + r * 0.15, cy, cx + r * 0.5, cy, COLORS.white, 0.85, 1.5);
            vr.line(cx - r * 0.15, cy, cx - r * 0.15, cy + 4, COLORS.white, 0.85, 1.5);
            vr.line(cx + r * 0.15, cy, cx + r * 0.15, cy + 4, COLORS.white, 0.85, 1.5);
        });
        // flanking round gauges: bezel + needle (speed/Mach left, alt/VVI right)
        for (let gi = 0; gi < COCKPIT.gauges.length; gi++) {
            const G = COCKPIT.gauges[gi];
            ins(G.x, G.y, G.r, (cx, cy, r): void => {
                const seg = 10;
                for (let i = 0; i < seg; i++) {
                    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
                    vr.line(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r,
                        cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, COLORS.grey, 0.6, 1);
                }
                // needle: left pair read speed (rail speed), right pair read
                // altitude (distance) — live data, swept by steer for life
                const isLeft = gi < 2;
                const val = isLeft ? scene.railSpeed : Math.min(1, scene.distance / 50000);
                const sweep = -Math.PI / 2 + (isLeft ? Math.min(1, val / 200) * Math.PI : val * Math.PI);
                vr.line(cx, cy, cx + Math.cos(sweep) * r * 0.85, cy + Math.sin(sweep) * r * 0.85, COLORS.paleYellow, 0.7, 1);
                vr.dot(cx, cy, 1.5, COLORS.paleYellow, 0.7);
            });
        }
        // SPO-15 Beryoza RWR scope: center aircraft silhouette + threat lamps
        ins(COCKPIT.rwr.x, COCKPIT.rwr.y, COCKPIT.rwr.r, (cx, cy, r): void => {
            // scope bezel
            const seg = 12;
            for (let i = 0; i < seg; i++) {
                const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
                vr.line(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r,
                    cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, COLORS.grey, 0.7, 1);
            }
            // center aircraft silhouette (the "you" mark)
            vr.line(cx, cy - 5, cx, cy + 5, COLORS.green, 0.7, 1);
            vr.line(cx - 5, cy, cx + 5, cy, COLORS.green, 0.7, 1);
            vr.line(cx - 4, cy + 2, cx + 4, cy + 2, COLORS.green, 0.5, 1);
            // threat lamps: each ARMED enemy lights a lamp at its bearing
            if (scene.drones || scene.towers) {
                const armed: Shooter[] = [];
                for (const e of [...(scene.drones || []), ...(scene.towers || []),
                                  ...(scene.turrets || []), ...(scene.pylons || [])]) {
                    if (e.armed && !e.dead) armed.push(e);
                }
                for (let i = 0; i < armed.length && i < 8; i++) {
                    const e = armed[i];
                    const dx = e.p.x - scene.cam.x, dz = Math.max(60, e.p.z - scene.cam.z);
                    const bear = Math.atan2(dx, dz);        // 0 = dead ahead
                    const ax = cx + Math.sin(bear) * (r - 3);
                    const ay = cy - Math.cos(bear) * (r - 3) * 0.6;   // scope squash
                    vr.dot(ax, ay, 3, COLORS.paleYellow, 0.95);
                }
            }
        });
        // EKRAN warning lamps: blink red while the caution lamp is on
        if (this.lampTimer > 0) {
            this.lampTimer -= dt;
            const on = Math.floor(t * 3.5) % 2 === 0;
            if (on) {
                for (const [lx, ly] of COCKPIT.lampsL) {
                    const c = rot(lx, ly);
                    vr.dot(c.x, c.y, 4, COLORS.red, 0.9);
                }
                for (const [lx, ly] of COCKPIT.lampsR) {
                    const c = rot(lx, ly);
                    vr.dot(c.x, c.y, 4, COLORS.red, 0.9);
                }
                // master caution on the glareshield right end
                const mc = rot(150, 246);
                vr.dot(mc.x, mc.y, 5, COLORS.red, 0.95);
            }
            if (this.lampTimer <= 0) this.lampOn = false;
        }
        // the stick boot at the bottom center (the center stick's base)
        const sb2 = rot(0, 296);
        vr.line(sb2.x - 10, sb2.y, sb2.x + 10, sb2.y, COLORS.grey, 0.4, 1);
        vr.line(sb2.x - 7, sb2.y - 4, sb2.x - 10, sb2.y, COLORS.grey, 0.4, 1);
        vr.line(sb2.x + 7, sb2.y - 4, sb2.x + 10, sb2.y, COLORS.grey, 0.4, 1);

        // ---- ILS-31 combiner glass (does NOT bank — it is glass) ----
        const hud = COCKPIT.hud;
        const hx = CX + hud.x, hy = CY + hud.y;
        const hw = hud.w, hh = hud.h;
        // the housing base overlapping the dash top
        vr.line(hx + 14, hy + hh + 18, hx + hw - 14, hy + hh + 18, COLORS.grey, 0.6, 2);
        // combiner glass: bright green frame (the ILS-31's tilted combiner)
        vr.line(hx, hy, hx + hw, hy + 6, COLORS.green, 0.75, 2);
        vr.line(hx + hw, hy + 6, hx + hw, hy + hh, COLORS.green, 0.75, 2);
        vr.line(hx + hw, hy + hh, hx, hy + hh - 6, COLORS.green, 0.75, 2);
        vr.line(hx, hy + hh - 6, hx, hy, COLORS.green, 0.75, 2);
        // ---- symbology: phosphor green ----
        const G = COLORS.green;
        // aircraft datum + horizon line (center of the glass)
        const mx = hx + hw / 2, my = hy + hh * 0.44;
        vr.line(mx - 34, my, mx - 10, my, G, 0.8, 1.5);
        vr.line(mx + 10, my, mx + 34, my, G, 0.8, 1.5);
        vr.dot(mx, my, 2, G, 0.9);
        // pitch ladder (right side): rungs reading pitch via steer
        const py = steerY * 26;
        for (let i = 0; i < 4; i++) {
            const yy = my - 8 + (i - 1.5) * 22 + py;
            const w2 = i % 2 === 0 ? 16 : 9;
            vr.line(mx + 44, yy, mx + 44 + w2, yy, G, 0.5, 1);
            vr.line(mx + 44, yy, mx + 44, yy + (i % 2 === 0 ? 4 : 2), G, 0.5, 1);
        }
        // left data column: speed + distance (house numbers, digits as bars)
        vr.line(hx + 8, my - 4, hx + 8, my + 14, G, 0.6, 1);
        vr.dot(hx + 11, my, 2, G, 0.8);
        vr.dot(hx + 11, my + 8, 2, G, 0.8);
        // right data column: altitude (ships) + heat ticks when armed
        vr.line(hx + hw - 8, my - 4, hx + hw - 8, my + 14, G, 0.6, 1);
        for (let i = 0; i < Math.min(4, scene.ships); i++) {
            vr.dot(hx + hw - 12, my - 6 + i * 7, 2, G, 0.8);
        }
        // top heading tape: ticks + caret (scroll with steer x)
        const ty = hy + 14;
        const tapeOff = steerX * 30;
        for (let i = -2; i <= 2; i++) {
            const tx2 = mx + i * 26 + (tapeOff % 26);
            vr.line(tx2, ty, tx2, ty + (i === 0 ? 8 : 5), G, 0.6, 1);
        }
        vr.line(mx, ty - 4, mx - 4, ty + 2, G, 0.8, 1.5);
        vr.line(mx, ty - 4, mx + 4, ty + 2, G, 0.8, 1.5);
        // gun-funnel brackets (the aiming aid under the datum)
        const fy = my + 40;
        vr.line(mx - 18, fy, mx - 10, fy + 8, G, 0.6, 1.5);
        vr.line(mx + 18, fy, mx + 10, fy + 8, G, 0.6, 1.5);
        // ammo quarters (M7): the gun barrels' charge, quarters right side
        const quartersA = Math.round(this.barrelA * 4);
        const quartersB = Math.round(this.barrelB * 4);
        for (let i = 0; i < 4; i++) {
            const on = i < quartersA;
            vr.line(hx + hw - 18, hy + hh - 22 + i * 5, hx + hw - 10, hy + hh - 22 + i * 5,
                G, on ? 0.75 : 0.25, 1.5);
            const onB = i < quartersB;
            vr.line(hx + hw - 8, hy + hh - 22 + i * 5, hx + hw - 4, hy + hh - 22 + i * 5,
                G, onB ? 0.75 : 0.25, 1.5);
        }

        // ---- respawn shield: green ring around the reticle while invuln ----
        if (invuln > 0) {
            const on = Math.floor(t * 5) % 2 === 0;   // hard blink 5Hz (house rule)
            if (on) {
                const rr = 34, seg = 20;
                for (let i = 0; i < seg; i++) {
                    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
                    vr.line(CX + Math.cos(a0) * rr, CY + Math.sin(a0) * rr,
                        CX + Math.cos(a1) * rr, CY + Math.sin(a1) * rr, COLORS.green, 0.5, 1.5);
                }
            }
        }

        // ---- the gun cross (the reticle, now ON the combiner glass) ----
        const rx = reticle.x, ry = reticle.y;
        const tick = 7, gap = 4;
        vr.line(rx - gap - tick, ry, rx - gap, ry, G, 0.95, 2);
        vr.line(rx + gap, ry, rx + gap + tick, ry, G, 0.95, 2);
        vr.line(rx, ry - gap - tick, rx, ry - gap, G, 0.95, 2);
        vr.line(rx, ry + gap, rx, ry + gap + tick, G, 0.95, 2);
        vr.dot(rx, ry, 2, G, 0.95);

        // steer position pip: tiny orange dot showing where the stick is
        // relative to the reticle bounds (rail steer is absolute in M0)
        vr.dot(rx, ry - 14, 2, COLORS.orange, 0.6);
    }
}

// outline.js — cached per-body vector outlines for Platinum Belt.
//
// A body's silhouette only changes when its cells change (shapeVersion), so
// each rock's boundary loops are RECORDED ONCE into a dedicated Graphics and
// afterwards only moved: per-frame cost is a position/rotation write, never
// command recording, never per-frame allocation. The recorded look is the
// classic vector style — opaque dark fill per loop (occludes the starfield;
// drilled tunnels stay dark) with a pure-white outline stroked as explicit
// lineBetween segments (the one stroke API confirmed rendering in this
// Phaser build).
//
// Recording happens in the body-local frame — center of mass at the origin,
// cell centers at integer positions, contour corners at half-integers — the
// exact frame l2w() maps to world, so outlines track the sim rigidly through
// any rotation.
//
// Budget: shape rebuilds are staggered (default 2 per frame) so a blast that
// damages many bodies never records them all in one frame; a body's first
// paint and an active ping flash are always immediate. Bodies straddling a
// wrap seam get ghost Graphics translated by ±period, recorded together with
// the main one. Pure-platinum motes and the ship are skipped: the pgm
// overlay and the ship wireframe draw them.

import { PERF_ON, perfTime } from './perf.js';
import type { RigidBody, Vec } from './bodies.js';
import type { CollisteroidsScene } from './collisteroids.js';

const BG = 0x050a10;                        // same ink as the page background
const STROKE_W = 1.5, STROKE_RGB = 0xffffff, STROKE_A = 0.95;
const FLASH_W = 2, FLASH_RGB = 0x9ffcf0;    // fresh ping rim: cyan-bright, fades with b.flash
const DEPTH = 4;                            // above stars, below pgm/reveal/ship/fx layers

/** A body's recorded outlines: the main Graphics plus its wrap-seam ghosts. */
interface OutlineRec {
    scene: CollisteroidsScene;
    g: Phaser.GameObjects.Graphics;
    ghosts: Phaser.GameObjects.Graphics[];
    version: number;
    recorded: boolean;
    flashRestyle: boolean;
    stamp: number;
}

// body.id -> { scene, g, ghosts[], version, recorded, flashRestyle, stamp }
const registry = new Map<number, OutlineRec>();
let sweepStamp = 0;

export function syncOutlines(scene: CollisteroidsScene, rebuildBudget: number = 2): void {
    if (!PERF_ON) return _syncOutlines(scene, rebuildBudget);
    return perfTime('outlines', () => _syncOutlines(scene, rebuildBudget));
}

function _syncOutlines(scene: CollisteroidsScene, rebuildBudget: number): void {
    const stamp = ++sweepStamp;
    for (const b of scene.bodies) {
        if (b.destroyed || b.isShip) continue;
        if (b.rockCount === 0) { drop(b.id); continue; }   // platinum husk: drawPgms owns it
        const rec = ensure(scene, b);
        rec.stamp = stamp;
        place(rec, b);
        const flashing = b.flash > 0;
        if (rec.version !== b.shapeVersion || flashing || rec.flashRestyle) {
            const now = !rec.recorded || flashing;         // first paint + ping feedback never wait
            if (now || rebuildBudget > 0) {
                if (!now) rebuildBudget--;
                record(rec, b, flashing ? Math.min(1, b.flash * 1.6) : 0);
                rec.version = b.shapeVersion;
                rec.recorded = true;
                rec.flashRestyle = flashing;               // one white re-record when it ends
            }
            // else: rebuild deferred (budget spent) — retried next frame
        }
    }
    for (const [id, rec] of registry) {                    // sweep vanished bodies
        if (rec.stamp !== stamp) {
            rec.g.destroy();
            for (const gh of rec.ghosts) gh.destroy();
            registry.delete(id);
        }
    }
}

function ensure(scene: CollisteroidsScene, b: RigidBody): OutlineRec {
    let rec: OutlineRec | undefined = registry.get(b.id);
    if (!rec) {
        rec = { scene, g: scene.add.graphics().setDepth(DEPTH), ghosts: [],
                version: -1, recorded: false, flashRestyle: false, stamp: 0 };
        registry.set(b.id, rec);
    }
    return rec;
}

function drop(id: number): void {
    const rec = registry.get(id);
    if (!rec) return;
    rec.g.destroy();
    for (const gh of rec.ghosts) gh.destroy();
    registry.delete(id);
}

// transform-only sync: main outline plus any seam ghosts the bounding
// circle reaches (up to three copies at a corner, exactly like the old
// sprite ghosts made the wrap unobservable)
function place(rec: OutlineRec, b: RigidBody): void {
    const g = rec.g;
    g.x = b.x; g.y = b.y; g.rotation = b.angle;
    const ox = b.x < b.wrapMin + b.boundR ? b.period : (b.x > b.wrapMax - b.boundR ? -b.period : 0);
    const oy = b.y < b.wrapMinY + b.boundR ? b.periodY : (b.y > b.wrapMaxY - b.boundR ? -b.periodY : 0);
    const offs: [number, number][] = [];
    if (ox) offs.push([ox, 0]);
    if (oy) offs.push([0, oy]);
    if (ox && oy) offs.push([ox, oy]);
    while (rec.ghosts.length < offs.length) {
        rec.ghosts.push(rec.scene.add.graphics().setDepth(DEPTH).setVisible(false));
    }
    for (let i = 0; i < rec.ghosts.length; i++) {
        const gh = rec.ghosts[i];
        if (i < offs.length) {
            gh.setVisible(true);
            gh.x = b.x + offs[i][0]; gh.y = b.y + offs[i][1];
            gh.rotation = b.angle;
        } else gh.setVisible(false);
    }
}

// re-record the body-local geometry: dark fill per loop, then stroke rims
function record(rec: OutlineRec, b: RigidBody, flash: number): void {
    const cont = b.computeContours();
    if (!cont) return;
    const cx = b.comLocal.x, cy = b.comLocal.y;
    const targets = rec.ghosts.length ? [rec.g].concat(rec.ghosts) : [rec.g];
    for (const gfx of targets) {
        gfx.clear();
        gfx.fillStyle(BG, 1);
        fillLoops(gfx, cont.outers, cx, cy);
        fillLoops(gfx, cont.holes, cx, cy);
        if (flash > 0) gfx.lineStyle(FLASH_W, FLASH_RGB, 0.45 + 0.55 * flash);
        else gfx.lineStyle(STROKE_W, STROKE_RGB, STROKE_A);
        strokeLoops(gfx, cont.outers, cx, cy);
        strokeLoops(gfx, cont.holes, cx, cy);
    }
}

function fillLoops(gfx: Phaser.GameObjects.Graphics, loops: Vec[][], cx: number, cy: number): void {
    for (const loop of loops) {
        // fillPoints() is typed for Vector2 instances but only reads x/y off each point
        gfx.fillPoints(loop.map(p => ({ x: p.x - cx, y: p.y - cy })) as Phaser.Math.Vector2[], true);
    }
}

function strokeLoops(gfx: Phaser.GameObjects.Graphics, loops: Vec[][], cx: number, cy: number): void {
    for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i], b = loop[(i + 1) % loop.length];
            gfx.lineBetween(a.x - cx, a.y - cy, b.x - cx, b.y - cy);
        }
    }
}

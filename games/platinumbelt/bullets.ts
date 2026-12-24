/**
 * bullets — the mining rounds (dense fast particles in the same sim).
 * Produces: init/fire/update/draw for the bullets — they obliterate tiny bodies, tunnel through rock, embed, then detonate on a fuse.
 * Consumes: physics (explosions, gravel, fault stress), the body cells (PGM_VAL/WORLD constants), the ship's aim.
 */
// Rounds are dense fast particles in the same sim: they obliterate tiny
// bodies, tunnel through rock (crushing as they go), embed when they run
// out of momentum, then detonate after a short fuse.

import { applyExplosion, spawnGravel, impactFaultStress } from './physics.js';
// (makePgmMote was imported here but never used; noUnusedLocals forces its removal)
import { PGM_VAL, WORLD, WORLD_Y } from './bodies.js';
import type { RigidBody } from './bodies.js';
import type { CollisteroidsScene } from './collisteroids.js';

export const BULLET = {
    speed: 620,
    mass: 90,
    embedRel: 75,       // embed when relative speed drops below this
    fuse: 0.42,
    airburst: 1.8,      // detonate mid-flight if the round never embeds
    life: 3.5,
    dragPerMass: 0.065, // speed loss fraction per unit cell mass pierced
    cooldown: 0.28,
    maxLive: 2
};

/** Where an embedded round is parked: its host and the host-local position. */
interface Embed {
    body: RigidBody;
    lx: number;
    ly: number;
}

/** One round: in flight, or embedded in a body and waiting for its fuse. */
interface Bullet {
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    embedded: Embed | null;
    fuseT: number;
    /** Set when the round is embedded; absent for a round in flight. */
    beeped?: boolean;
}

export type { Embed, Bullet };

/** Resets the bullet state: the live list, the barrel alternator and the cooldown. */
export function initBullets(scene: CollisteroidsScene): void {
    scene.bullets = [];
    scene.barrelSide = 0;
    scene.bulletCooldown = 0;
}

/** Fires one round from the alternating barrel; honors the cooldown and the live cap. */
export function fireBullet(scene: CollisteroidsScene): boolean {
    if (scene.bulletCooldown > 0) return false;
    if (scene.bullets.length >= BULLET.maxLive) return false;
    // only called with a ship in play (PLAYING state); the title-screen debug
    // bridge dereferences a null ship here in the original (latent bug, kept)
    let ship = scene.ship!;
    let fx = Math.cos(ship.angle), fy = Math.sin(ship.angle);
    let px = -fy, py = fx;
    scene.barrelSide ^= 1;
    let side = scene.barrelSide ? 1 : -1;
    let bx = ship.x + fx * 14 + px * 4 * side;
    let by = ship.y + fy * 14 + py * 4 * side;
    scene.bullets.push({
        x: bx, y: by,
        vx: ship.vx + fx * BULLET.speed,
        vy: ship.vy + fy * BULLET.speed,
        age: 0,
        embedded: null,   // { body, lx, ly }
        fuseT: 0
    });
    scene.bulletCooldown = BULLET.cooldown;
    scene.shotsFired = (scene.shotsFired || 0) + 1;
    if (scene.snd) scene.snd.shot();
    return true;
}

/** Advances every round: embedded fuses, airbursts, substepped tunneling flight with drag/embed/obliterate rules. */
export function updateBullets(scene: CollisteroidsScene, dt: number): void {
    if (scene.bulletCooldown > 0) scene.bulletCooldown -= dt;
    let keep: Bullet[] = [];

    for (let b of scene.bullets) {
        b.age += dt;

        if (b.embedded) {
            let host = b.embedded.body;
            if (host.destroyed) {
                // host broke apart mid-fuse: detonate in place
                applyExplosion(scene, b.x, b.y, 1);
                continue;
            }
            let w = host.l2w(b.embedded.lx, b.embedded.ly);
            b.x = w.x; b.y = w.y;
            b.fuseT -= dt;
            if (b.fuseT <= 0) {
                applyExplosion(scene, b.x, b.y, 1);
                continue;
            }
            if (b.fuseT < 0.3 && !b.beeped && scene.snd) { scene.snd.fuseBeep(); b.beeped = true; }
            keep.push(b);
            continue;
        }

        if (b.age > BULLET.airburst) {
            // never found a home: detonate mid-flight
            applyExplosion(scene, b.x, b.y, 1);
            continue;
        }
        if (b.age > BULLET.life) continue;

        // substepped flight with tunneling (1.5px steps so drag sampling
        // catches nearly every crossed cell)
        let speed = Math.hypot(b.vx, b.vy);
        let dist = speed * dt;
        let steps = Math.max(1, Math.ceil(dist / 1.5));
        let sx = b.vx / speed, sy = b.vy / speed;
        let done = false;

        for (let i = 0; i < steps && !done; i++) {
            b.x += sx * (dist / steps);
            b.y += sy * (dist / steps);

            // rounds wrap on the field torus, same as everything else —
            // x period WORLD, y period WORLD_Y: the 4:3 field is not square
            // (the old `+= W` on y wrapped at 800 over a 600-tall field, so
            // the live sim and the solver's prediction diverged at the seam)
            if (b.x < 0) b.x += WORLD; else if (b.x >= WORLD) b.x -= WORLD;
            if (b.y < 0) b.y += WORLD_Y; else if (b.y >= WORLD_Y) b.y -= WORLD_Y;

            for (let body of scene.bodies) {
                if (body.destroyed) continue;
                if (body.isShip) continue;   // rounds ignore the ship entirely
                if (body.rockCount === 0 && body.hasPgm()) continue; // motes pass through
                // wrap-aware containment (on the body's own torus)
                let qx = b.x, qy = b.y;
                let P = body.period, PY = body.periodY;
                let ddx = body.x - qx, ddy = body.y - qy;
                if (ddx > P / 2) qx += P; else if (ddx < -P / 2) qx -= P;
                if (ddy > PY / 2) qy += PY; else if (ddy < -PY / 2) qy -= PY;
                if (Math.hypot(body.x - qx, body.y - qy) > body.boundR + 2) continue;

                let v = body.cellAtWorld(qx, qy);
                if (!v) continue;

                // tiny body: obliterated outright, bullet loses some pace
                if (!body.hasPgm() && body.rockCount > 0 && body.mass < BULLET.mass * 0.9) {
                    let emitted = 0;
                    body.forEachCell((gx: number, gy: number, cv: number): void => {
                        if (emitted < 20 && Math.random() < 0.35) {
                            let w = body.l2w(gx, gy);
                            spawnGravel(scene, w.x, w.y, b.vx * 0.15 + (Math.random() - 0.5) * 80,
                                b.vy * 0.15 + (Math.random() - 0.5) * 80, cv);
                            emitted++;
                        }
                    });
                    body.applyImpulse(b.vx * BULLET.mass * 0.4, b.vy * BULLET.mass * 0.4, qx, qy);
                    body.destroy();
                    let slow = Math.max(0.55, 1 - body.mass / (BULLET.mass * 2));
                    b.vx *= slow; b.vy *= slow;
                    speed *= slow; sx = b.vx / speed; sy = b.vy / speed;
                    if (scene.snd) scene.snd.crunch(120);
                    if (scene.fxSpark) scene.fxSpark(qx, qy, 0xccccdd, 8);
                    continue;
                }

                // tunnel: destroy the struck cell, crush its neighbors, bleed speed.
                // Platinum is drill-proof (platinum is never destroyed): the cell
                // survives, the round still bleeds speed on contact (drag of a
                // mass-4 cell) and embeds when slowed — its fuse blast then routes
                // through the properly-accounted paths. Without this guard the
                // round silently eats vein cells while the piece entry survives:
                // an invisible husk that availablePgm() counts forever (soft-lock).
                let l = body.w2l(qx, qy);
                let gx = Math.round(l.x), gy = Math.round(l.y);
                let cellMass = v === PGM_VAL ? 4 : v;
                if (v !== PGM_VAL) {
                    if (Math.random() < 0.2) spawnGravel(scene, qx, qy, b.vx * 0.1 + (Math.random() - 0.5) * 60,
                        b.vy * 0.1 + (Math.random() - 0.5) * 60, v);
                    body.setCell(gx, gy, 0);
                    for (let [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        let nv = body.cell(gx + ox, gy + oy);
                        if (nv && nv !== PGM_VAL && nv < 4) body.setCell(gx + ox, gy + oy, nv + 1);
                    }
                }
                body.applyImpulse(b.vx * 30, b.vy * 30, qx, qy);

                let drag = 1 - BULLET.dragPerMass * cellMass;
                b.vx *= drag; b.vy *= drag;
                speed *= drag;
                let hostV = body.velAt(qx, qy);
                let relVx = b.vx - hostV.x, relVy = b.vy - hostV.y;
                if (Math.hypot(relVx, relVy) < BULLET.embedRel) {
                    // embed: park in host-local coordinates, momentum dumps into the host
                    body.applyImpulse(b.vx * BULLET.mass, b.vy * BULLET.mass, qx, qy);
                    let wl = body.w2l(qx, qy);
                    b.embedded = { body, lx: wl.x, ly: wl.y };
                    b.fuseT = BULLET.fuse;
                    b.beeped = false;
                    b.x = qx; b.y = qy;
                    if (scene.snd) scene.snd.embed();
                    // the shot's momentum stresses faults along its line of fire
                    impactFaultStress(scene, body, b.vx * BULLET.mass, b.vy * BULLET.mass, qx, qy);
                    done = true;
                    break;
                }
                sx = b.vx / speed; sy = b.vy / speed;
            }
        }
        if (!done || b.embedded) keep.push(b);
        else if (b.age > BULLET.life) { /* dropped */ }
        else if (b.x > -40 && b.x < WORLD + 40 && b.y > -40 && b.y < WORLD_Y + 40) keep.push(b);
    }
    scene.bullets = keep;
}

/** Draws the rounds: blinking embedded fuses, or trail + bright head in flight. */
export function drawBullets(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics): void {
    gfx.clear();
    for (let b of scene.bullets) {
        if (b.embedded) {
            let blink = Math.floor(b.fuseT * 20) % 2 === 0;
            gfx.fillStyle(blink ? 0xffffff : 0xff8800, 1);
            gfx.fillRect(b.x - 1.5, b.y - 1.5, 3, 3);
            continue;
        }
        // trail
        gfx.lineStyle(1, 0xff8800, 0.5);
        gfx.lineBetween(b.x - b.vx * 0.018, b.y - b.vy * 0.018, b.x, b.y);
        gfx.fillStyle(0xffffff, 1);
        gfx.fillRect(b.x - 1.5, b.y - 1.5, 3, 3);
    }
}

/** Short heading indicator from the nose; brighter while slewing to a tap target. */
export function drawWhisker(scene: CollisteroidsScene, gfx: Phaser.GameObjects.Graphics): void {
    gfx.clear();
    let ship = scene.ship;
    if (!ship || ship.destroyed) return;
    let fx = Math.cos(ship.angle), fy = Math.sin(ship.angle);
    let bright = scene.aimTarget ? 0.55 : 0.22;
    for (let i = 1; i <= 6; i++) {
        let d = 14 + i * 9;   // starts just past the nose (SHIP_PTS[0][0] = 12)
        gfx.fillStyle(0x8dffb8, bright * (1 - i * 0.09));
        gfx.fillRect(ship.x + fx * d - 0.75, ship.y + fy * d - 0.75, 1.5, 1.5);
    }
}

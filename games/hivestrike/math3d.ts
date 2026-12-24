/**
 * math3d — the 3D vector core (the "math box").
 * Produces: Vec3/Vec2 types, vec3(), Camera3 (the rail camera with steer offsets), clipProjectEdge and the model-authoring ring helper.
 * Consumes: the sv-core seeded RNG (re-exported for the models and the scene).
 */
// Camera flies a fixed rail down +Z (into the screen); the player's steer
// offsets a camera yaw/pitch and banks the view, exactly like the 1983
// rail shooters. Right-handed, camera looks down +Z, world in game metres.
//
// Kept deliberately allocation-free in the hot paths: toView writes into
// caller-owned scratch vectors; the edge clipper projects both endpoints
// even when one is behind the near plane (the classic streak-bug guard).

/** A point or direction in world or view space (game metres). */
export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

/** A point on the 800x600 canvas (pixels). */
export interface Vec2 {
    x: number;
    y: number;
}

// seeded RNG shared arcade-wide (same seed, same belt layout every run);
// re-exported for models.ts / hivestrike.ts, which import it from here
export { mulberry32 } from './sv-core.js';
export type { Rng } from './sv-core.js';

export const NEAR = 0.25;     // metres in front of the lens
export const FOG = 2400;      // depth where the phosphor fades to floor

// ---- tiny Vec3 (plain math on numbers, no class ceremony) ----
/** A plain { x, y, z } point/direction (no class ceremony). */
export function vec3(x = 0, y = 0, z = 0): Vec3 {
    return { x, y, z };
}

// ---- the virtual camera ----
// yaw/pitch are small steering angles (radians); bank is cosmetic roll.
// focal is the projection distance in pixels (FOV ≈ 2*atan(H/2 / focal)).
/** The rail camera: fixed +Z flight, yaw/pitch steer, cosmetic bank, focal projection. */
export class Camera3 {
    declare w: number;
    declare h: number;
    declare focal: number;
    declare cx: number;
    declare cy: number;
    declare x: number;
    declare y: number;
    declare z: number;
    declare yaw: number;
    declare pitch: number;
    declare bank: number;
    declare _c: number;
    declare _s: number;
    declare _cb: number;
    declare _sb: number;

    constructor(w: number, h: number, focal: number) {
        this.w = w; this.h = h; this.focal = focal;
        this.cx = w / 2; this.cy = h / 2;
        this.x = 0; this.y = 0; this.z = 0;   // world position of the lens
        this.yaw = 0; this.pitch = 0; this.bank = 0;
        this._c = 1; this._s = 0;              // cached cos/sin of yaw+pitch blend
        this._cb = 1; this._sb = 0;
    }

    /** Camera orientation as a basis (right, up, fwd) for models that bank with the view. */
    basis(right: Vec3, up: Vec3, fwd: Vec3): void {
        const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
        const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
        right.x = cy; right.y = 0; right.z = -sy;
        up.x = -sy * sp; up.y = cp; up.z = -cy * sp;
        fwd.x = sy * cp; fwd.y = sp; fwd.z = cy * cp;
    }

    /** World -> view: the yaw-then-pitch rotation about the camera axes. */
    toView(p: Vec3, out: Vec3): Vec3 {
        let dx = p.x - this.x, dy = p.y - this.y, dz = p.z - this.z;
        // yaw (rotation about Y): x' = cy*x + sy*z ; z' = -sy*x + cy*z
        const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
        const x1 = cy * dx + sy * dz;
        const z1 = -sy * dx + cy * dz;
        // pitch (rotation about X): y' = cp*y - sp*z ; z' = sp*y + cp*z
        const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
        const y2 = cp * dy - sp * z1;
        const z2 = sp * dy + cp * z1;
        out.x = x1; out.y = y2; out.z = z2;
        return out;
    }

    /** View -> screen for a point in front of the near plane, clamped to the 4x canvas box. */
    project(v: Vec3, out: Vec2): Vec2 {
        const iz = this.focal / v.z;
        let sx = this.cx + v.x * iz;
        let sy = this.cy - v.y * iz;
        const lim = 4 * this.w;
        if (sx < -lim) sx = -lim; else if (sx > lim) sx = lim;
        if (sy < -lim) sy = -lim; else if (sy > lim) sy = lim;
        out.x = sx; out.y = sy;
        return out;
    }

    /** Depth cue: 1 at the lens, floored at 0.12 from FOG outward. */
    fade(z: number): number {
        let f = 1 - z / FOG;
        return f < 0.12 ? 0.12 : f;
    }
}

// ---- the one function that will betray you: near-plane edge clip ----
// va/vb are scratch view-space vectors owned by the caller.
// Returns fade (depth cue) or -1 if the whole edge is behind the camera.
/** Near-plane edge clip + projection; returns the depth fade or -1 when the edge is fully behind the camera. */
export function clipProjectEdge(cam: Camera3, a: Vec3, b: Vec3, va: Vec3, vb: Vec3, pa: Vec2, pb: Vec2): number {
    cam.toView(a, va);
    cam.toView(b, vb);
    const aIn = va.z > NEAR, bIn = vb.z > NEAR;
    if (!aIn && !bIn) return -1;
    if (aIn !== bIn) {
        const t = (NEAR - va.z) / (vb.z - va.z);
        const cl = aIn ? vb : va;                 // clip the BEHIND endpoint
        cl.x = va.x + (vb.x - va.x) * t;
        cl.y = va.y + (vb.y - va.y) * t;
        cl.z = NEAR;
    }
    cam.project(va, pa);
    cam.project(vb, pb);
    const z = (va.z + vb.z) * 0.5;
    return cam.fade(z);
}

// ---- axis helpers for authoring models by hand ----
/** Pushes a ring of verts around an axis; returns the first new vert's index. */
export function ringY(verts: Vec3[], cx: number, cy: number, cz: number, r: number, seg = 8, axis = 'z'): number {
    // a ring of verts around an axis; returns index of first new vert
    const start = verts.length;
    for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        if (axis === 'z') verts.push(vec3(cx + Math.cos(a) * r, cy + Math.sin(a) * r, cz));
        else if (axis === 'x') verts.push(vec3(cx, cy + Math.cos(a) * r, cz + Math.sin(a) * r));
        else verts.push(vec3(cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r));
    }
    return start;
}

// seeded RNG lives in sv-core (re-exported above)

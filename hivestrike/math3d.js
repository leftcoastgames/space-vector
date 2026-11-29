// HIVE STRIKE - 3D vector core (the "math box")
// Camera flies a fixed rail down +Z (into the screen); the player's steer
// offsets a camera yaw/pitch and banks the view, exactly like the 1983
// rail shooters. Right-handed, camera looks down +Z, world in game metres.
//
// Kept deliberately allocation-free in the hot paths: toView writes into
// caller-owned scratch vectors; the edge clipper projects both endpoints
// even when one is behind the near plane (the classic streak-bug guard).
export const NEAR = 0.25; // metres in front of the lens
export const FOG = 2400; // depth where the phosphor fades to floor
// ---- tiny Vec3 (plain math on numbers, no class ceremony) ----
export function vec3(x = 0, y = 0, z = 0) {
    return { x, y, z };
}
// ---- the virtual camera ----
// yaw/pitch are small steering angles (radians); bank is cosmetic roll.
// focal is the projection distance in pixels (FOV ≈ 2*atan(H/2 / focal)).
export class Camera3 {
    constructor(w, h, focal) {
        this.w = w;
        this.h = h;
        this.focal = focal;
        this.cx = w / 2;
        this.cy = h / 2;
        this.x = 0;
        this.y = 0;
        this.z = 0; // world position of the lens
        this.yaw = 0;
        this.pitch = 0;
        this.bank = 0;
        this._c = 1;
        this._s = 0; // cached cos/sin of yaw+pitch blend
        this._cb = 1;
        this._sb = 0;
    }
    // camera orientation as a basis (right, up, forward) — used by models
    // that want to bank with the view (canopy frame) or face the camera.
    basis(right, up, fwd) {
        const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
        const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
        right.x = cy;
        right.y = 0;
        right.z = -sy;
        up.x = -sy * sp;
        up.y = cp;
        up.z = -cy * sp;
        fwd.x = sy * cp;
        fwd.y = sp;
        fwd.z = cy * cp;
    }
    // world -> view (view = camera-relative). Small-angle rotation is
    // applied in the exact order yaw-then-pitch around the camera axes,
    // matching basis() so geometry and basis stay in the same convention.
    toView(p, out) {
        let dx = p.x - this.x, dy = p.y - this.y, dz = p.z - this.z;
        // yaw (rotation about Y): x' = cy*x + sy*z ; z' = -sy*x + cy*z
        const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
        const x1 = cy * dx + sy * dz;
        const z1 = -sy * dx + cy * dz;
        // pitch (rotation about X): y' = cp*y - sp*z ; z' = sp*y + cp*z
        const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
        const y2 = cp * dy - sp * z1;
        const z2 = sp * dy + cp * z1;
        out.x = x1;
        out.y = y2;
        out.z = z2;
        return out;
    }
    // view -> screen for a point already in front of the near plane.
    // Saturating guard: extremely close points can blow past the canvas;
    // clamp to the 4x canvas box so lines stay on the phosphor.
    project(v, out) {
        const iz = this.focal / v.z;
        let sx = this.cx + v.x * iz;
        let sy = this.cy - v.y * iz;
        const lim = 4 * this.w;
        if (sx < -lim)
            sx = -lim;
        else if (sx > lim)
            sx = lim;
        if (sy < -lim)
            sy = -lim;
        else if (sy > lim)
            sy = lim;
        out.x = sx;
        out.y = sy;
        return out;
    }
    // depth fade: 1 at the lens, FOG_METRES and beyond is the floor.
    fade(z) {
        let f = 1 - z / FOG;
        return f < 0.12 ? 0.12 : f;
    }
}
// ---- the one function that will betray you: near-plane edge clip ----
// va/vb are scratch view-space vectors owned by the caller.
// Returns fade (depth cue) or -1 if the whole edge is behind the camera.
export function clipProjectEdge(cam, a, b, va, vb, pa, pb) {
    cam.toView(a, va);
    cam.toView(b, vb);
    const aIn = va.z > NEAR, bIn = vb.z > NEAR;
    if (!aIn && !bIn)
        return -1;
    if (aIn !== bIn) {
        const t = (NEAR - va.z) / (vb.z - va.z);
        const cl = aIn ? vb : va; // clip the BEHIND endpoint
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
export function ringY(verts, cx, cy, cz, r, seg = 8, axis = 'z') {
    // a ring of verts around an axis; returns index of first new vert
    const start = verts.length;
    for (let i = 0; i < seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        if (axis === 'z')
            verts.push(vec3(cx + Math.cos(a) * r, cy + Math.sin(a) * r, cz));
        else if (axis === 'x')
            verts.push(vec3(cx, cy + Math.cos(a) * r, cz + Math.sin(a) * r));
        else
            verts.push(vec3(cx + Math.cos(a) * r, cy, cz + Math.sin(a) * r));
    }
    return start;
}
// seeded RNG (mulberry32) — same belt layout every run for a given wave
export function mulberry32(seed) {
    let t = seed >>> 0;
    return function () {
        t += 0x6D2B79F5;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}

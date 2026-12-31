/**
 * config — every Schuss tunable: the physics, the difficulty ramp, the mountain and the view.
 * Produces: CONFIG (the constants the sim and the view share) and difficulty() (the distance ramp D).
 * Consumes: nothing — pure data and arithmetic.
 */

/** The shared tunables: meters and seconds on the sim side, pixels on the view side. */
export const CONFIG = {
    corridorHalf: 120,     // m: the corridor is 240 m wide, soft-clamped by the fog wall
    cruise: 12,            // m/s: the grade-limited cruise at the drop-in
    maxSpeed: 30,          // m/s: the cruise deep in a run
    tuckBoost: 1.35,       // the tuck multiplies the reachable cap
    speedEase: 0.4,        // 1/s: how fast speed eases toward its cap
    steerRate: 42,         // m/s^2: lateral authority at full steer
    steerDamp: 3.2,        // 1/s: lateral velocity damping (the carve feel)
    steerBleed: 4.5,       // m/s of cap bled at full steer (carves cost, tucks pay)
    edgePush: 160,         // m/s^2: the fog wall's curve-back past the soft edge
    edgeSoft: 14,          // m: the soft band's width inside the wall
    bandMeters: 100,       // m: one generation band
    skierRadius: 0.45,     // m: the wipe test treats the skier as this radius
    wipeTime: 1.7,         // s: the tumble before the results card
    view: {
        ppm: 7,            // px per meter at boot zoom
        skierY: 0.32,      // the skier's screen line (the upper third, per spec)
    },
};

/** The difficulty ramp D(distance): 0 at the drop-in, 1 by 10 km — the mountain's only difficulty knob. */
export function difficulty(distance: number): number {
    return Math.min(1, distance / 10000);
}

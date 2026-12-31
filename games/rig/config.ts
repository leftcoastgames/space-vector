/**
 * rig/config — every RIG tunable: the gearbox, the sweet window, the heat rules, the strip and the palette.
 * Produces: CONFIG (the constants the pure sim and the view share), STYLE (the ledger values) and MPH (the mph-to-SI factor).
 * Consumes: nothing — pure data and arithmetic.
 */

/** Internal speed is SI (m/s); mph is the display unit, per drag-racing heritage. */
export const MPH = 0.44704;

/** The shared tunables: SI in the sim, pixels in the view. */
export const CONFIG = {
    // the gearbox: each gear's mph span (the spec's table), SI inside
    gears: [
        { low: 0, high: 28 },
        { low: 24, high: 54 },
        { low: 48, high: 84 },
        { low: 76, high: 118 },
        { low: 110, high: 160 },
    ],
    sweetLow: 0.88,        // rpm fraction: the perfect-shift window opens
    sweetHigh: 0.96,       // rpm fraction: the redline begins
    perfectSurge: 6,       // mph: the perfect-shift surge
    bogTime: 1.0,          // s: the dead-zone mush after a low shift
    bogRpm: 0.18,          // rpm: where a bog collapses to
    heatRate: 1 / 0.6,     // 1/s: redline seconds to a blown engine (0.6 s cumulative)
    coolRate: 0.35,        // 1/s: heat decay off the redline
    throttleRpm: 1.15,     // 1/s: rpm climb authority at full throttle
    dragRpm: 0.85,         // 1/s: rpm fall without throttle
    wheelspinTime: 0.4,    // s: the gear-1 holeshot wheelspin on a full-throttle slam
    gripMph: 9,            // mph: where the wheels finally bite after the spin
    // the strip
    quarter: 402,          // m: the quarter mile (the draft's one strip)
    laneCount: 3,          // near / mid / far (the spec's proposal, ruled)
    segment: 50,           // m: one generation segment
    padBoost: 12,          // mph: the boost pad
    bumpCost: 10,          // mph: the bump's speed cost
    bumpWobble: 0.4,       // s: the wobble after a bump
    // the ledger (the spec's section 9)
    style: {
        perfect: 100,      // the perfect shift
        pad: 25,           // per streak link, capped x10
        cap: 10,           // the streak cap
        finish: 50,        // the clean finish
    },
    // the view
    view: {
        laneGap: 62,       // px between lane centerlines
        carX: 0.30,        // the car's screen line (center-left, per spec)
    },
    palette: {
        night: '#14002E',  // the indigo night
        pink: '#FF2D95',
        cyan: '#00E5FF',
        grid: '#2a0a52',
    },
};

/** The style ledger values, flat for the sim's convenience. */
export const STYLE = { perfect: CONFIG.style.perfect, pad: CONFIG.style.pad, cap: CONFIG.style.cap, finish: CONFIG.style.finish };

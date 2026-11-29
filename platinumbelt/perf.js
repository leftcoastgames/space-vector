// Opt-in frame attribution for Platinum Belt. Active only with ?perf=1 in
// the URL; otherwise every instrumented section pays a single boolean check.
// The scene resets the accumulator at frame start and, when a frame exceeds
// the hitch threshold, snapshots it into window.__hitchLog (consumed by
// tools/perf.mjs --impact, or readable in devtools).
export const PERF_ON = typeof location !== 'undefined' && /[?&]perf=1/.test(location.search);
// null while PERF_ON is false; every access below is guarded by PERF_ON
const accum = PERF_ON ? {} : null;
export function perfAdd(name, ms) {
    // guarded by PERF_ON: accum is the accumulator object whenever it is true
    if (PERF_ON)
        accum[name] = (accum[name] || 0) + ms;
}
export function perfTime(name, fn) {
    if (!PERF_ON)
        return fn();
    const t0 = performance.now();
    try {
        return fn();
    }
    finally {
        // PERF_ON is false-checked above, so accum is the accumulator object here
        accum[name] = (accum[name] || 0) + performance.now() - t0;
    }
}
export function perfReset() {
    // guarded by PERF_ON: accum is the accumulator object whenever it is true
    if (PERF_ON)
        for (const k in accum)
            delete accum[k];
}
export function perfSnapshot() {
    return PERF_ON ? { ...accum } : null;
}

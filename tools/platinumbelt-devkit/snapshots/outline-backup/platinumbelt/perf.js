// Opt-in frame attribution for Platinum Belt. Active only with ?perf=1 in
// the URL; otherwise every instrumented section pays a single boolean check.
// The scene resets the accumulator at frame start and, when a frame exceeds
// the hitch threshold, snapshots it into window.__hitchLog (consumed by
// tools/perf.mjs --impact, or readable in devtools).
export const PERF_ON = typeof location !== 'undefined' && /[?&]perf=1/.test(location.search);
const accum = PERF_ON ? {} : null;

export function perfAdd(name, ms) {
    if (PERF_ON) accum[name] = (accum[name] || 0) + ms;
}

export function perfTime(name, fn) {
    if (!PERF_ON) return fn();
    const t0 = performance.now();
    try { return fn(); } finally { accum[name] = (accum[name] || 0) + performance.now() - t0; }
}

export function perfReset() {
    if (PERF_ON) for (const k in accum) delete accum[k];
}

export function perfSnapshot() {
    return PERF_ON ? { ...accum } : null;
}

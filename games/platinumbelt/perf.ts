/**
 * perf — the opt-in frame attribution (?perf=1).
 * Produces: PERF_ON, perfAdd/perfTime/perfReset (the per-frame section accumulator) and perfSnapshot for the hitch log.
 * Consumes: the URL query (the on/off switch), performance.now(), window.__hitchLog's consumer.
 */
// Active only with ?perf=1 in
// the URL; otherwise every instrumented section pays a single boolean check.
// The scene resets the accumulator at frame start and, when a frame exceeds
// the hitch threshold, snapshots it into window.__hitchLog (consumed by
// tools/perf.mjs --impact, or readable in devtools).
export const PERF_ON = typeof location !== 'undefined' && /[?&]perf=1/.test(location.search);
/** Frame section name -> milliseconds spent in it since the last perfReset(). */
type PerfAccum = Record<string, number>;
// null while PERF_ON is false; every access below is guarded by PERF_ON
const accum: PerfAccum | null = PERF_ON ? {} : null;

/** Adds ms to a named section (guarded by PERF_ON). */
export function perfAdd(name: string, ms: number): void {
    // guarded by PERF_ON: accum is the accumulator object whenever it is true
    if (PERF_ON) accum![name] = (accum![name] || 0) + ms;
}

// Overload + non-generic implementation: the token scan in tools/tsaudit.mjs
// skips a function body whose declaration carries a type parameter, so
// audit_crosscheck.mjs could not match perf.ts (AST 4 / audit 3). The generic
// overload keeps every caller's return type; none of this reaches the emit.
/** Times fn into the named section, preserving its return type. */
export function perfTime<T>(name: string, fn: () => T): T;
/** The non-generic implementation (see the comment below on why it exists). */
export function perfTime(name: string, fn: () => unknown): unknown {
    if (!PERF_ON) return fn();
    const t0 = performance.now();
    try {
        return fn();
    } finally {
        // PERF_ON is false-checked above, so accum is the accumulator object here
        accum![name] = (accum![name] || 0) + performance.now() - t0;
    }
}

/** Clears every section's accumulator (frame start). */
export function perfReset(): void {
    // guarded by PERF_ON: accum is the accumulator object whenever it is true
    if (PERF_ON) for (const k in accum!) delete accum[k];
}

/** A copy of the accumulator, or null while perf is off. */
export function perfSnapshot(): PerfAccum | null {
    return PERF_ON ? { ...accum } : null;
}

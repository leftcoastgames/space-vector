/**
 * sv-core — the helpers every game (and the hub) share.
 * Produces: the window-bridge types, the audio bootstrap, high-score persistence, the fatal path, the seeded RNG and the house twinkle.
 * Consumes: Web Audio, localStorage, the svPad/svVolume bridge, the embed contract's svAudioContexts registry.
 */
//
// One source of truth for code that used to be copy-pasted per game and
// drifted: the private AudioContext bootstrap (with the embed contract's
// svAudioContexts registration), high-score load/save, the fatal-path
// helpers, the seeded RNG and the house twinkle envelope. Each game folder
// carries `sv-core.ts` as a symlink to this file, so `tsc -p
// <game>/tsconfig.json` compiles it into that game's deploy folder as
// ./sv-core.js and imports stay relative (no bundler, per repo convention).
// The window-bridge types every page provides (gameLoaded / showFatalError /
// svAudioContexts / webkitAudioContext) are declared here once; a game's
// page.d.ts only declares what is unique to that page.

declare global {
    interface Window {
        /** Flipped by the page shell once the scene's create() has succeeded. */
        gameLoaded: boolean;
        /** Replaces the page's loading state with the fatal message. */
        showFatalError(message: string): void;
        /** The shared live-region announcer (sv-embed): state transitions for screen readers. */
        svAnnounce?(message: string, assertive?: boolean): void;
        /** Private AudioContexts the hub's pause must suspend (embed §11.1). */
        svAudioContexts?: AudioContext[];
        /** The legacy Safari constructor name (not in lib.dom). */
        webkitAudioContext?: typeof AudioContext;
        /** The shared pad (sv-embed.js v4): analog joystick, GENESIS buttons,
         *  aim, show/hide — plus the hosted-mode bridge (the hub drives an
         *  embedded game through declare/remote; forward mirrors local input). */
        svPad?: {
            state(): {
                x: number;
                y: number;
                held(id: string): boolean;
                aim(): { x: number; y: number };
            };
            setVisible(v: boolean): void;
            declare(spec: string): void;
            tip(text: string): void;
            /** Push a TOGGLE button's real state (sv-embed v7): lights .sv-on. */
            setToggle?(id: string, on: boolean): void;
            forward(fn: ((s: { x: number; y: number; held: Record<string, boolean> }) => void) | null): void;
            remote(s: { x: number; y: number; held?: Record<string, boolean> }): void;
        };
        /** The pause menu's volume knobs (sv-embed v7): the page registers
         * adapters; the knobs persist sv.vol.master / sv.vol.music and call
         * these on change and whenever a fresh scene registers. */
        svVolume?: {
            master(v: number): void;
            music?(v: number): void;
            /** set by the contract: the last applied volume signature */
            __svVol?: string;
        };
    }
}

/** A seeded random source: each call returns a number in [0, 1). */
export type Rng = () => number;

/** The Web Audio manager's context — `scene.sound.context` does not type-check; undefined without Web Audio. */
export function soundContext(scene: Phaser.Scene): AudioContext | undefined {
    const sound = scene.sound;
    return 'context' in sound ? sound.context : undefined;
}

/** What createAudioGraph() returns on success: a live context + master gain. */
export interface AudioGraph {
    ctx: AudioContext;
    master: GainNode;
}

/** The private AudioContext bootstrap: register for the hub's pause contract and hang the master gain; null (stay mute) without Web Audio. */
export function createAudioGraph(): AudioGraph | null {
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        const ctx = new AC();
        // embed contract (docs/solar_system.md 11.1): private contexts
        // register so the hub's pause suspends them too — Phaser's own
        // context (if any) is picked up automatically
        window.svAudioContexts = window.svAudioContexts || [];
        if (!window.svAudioContexts.includes(ctx)) window.svAudioContexts.push(ctx);
        const master = ctx.createGain();
        master.gain.value = 0.8;
        const comp = ctx.createDynamicsCompressor();
        master.connect(comp);
        comp.connect(ctx.destination);
        return { ctx, master };
    } catch (e) {
        return null;
    }
}

/** Resumes a context parked by the autoplay policy; the rejection is the normal "no gesture yet" path. */
export function resumeContext(ctx: AudioContext | null): void {
    if (ctx && ctx.state === 'suspended') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch((): void => { /* no gesture yet */ });
    }
}

/** Reads a game's stored high score; corrupt/blocked storage reads 0 and legacyKey rescues a pre-rename save. */
export function loadHighScore(key: string, legacyKey?: string): number {
    try {
        let raw = localStorage.getItem(key);
        if (raw === null && legacyKey !== undefined) raw = localStorage.getItem(legacyKey);
        return parseInt(raw || '0', 10) || 0;
    } catch (e) {
        return 0;   // storage blocked (sandboxed iframe / file://) — high score off
    }
}

/** Persists a high score and reports it to the hub (the sv:score handshake); storage failures stay silent. */
export function saveHighScore(key: string, score: number): void {
    try { localStorage.setItem(key, String(score)); } catch (e) { /* storage blocked */ }
    try { if (window.parent !== window) parent.postMessage({ type: 'sv:score', score }, location.origin); } catch (e) { /* not embedded */ }
}

/** A thrown value as a display string (thrown values may not be Errors). */
export function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** Routes a fatal message to the page shell's fatal overlay (if any). */
export function fatal(message: string): void {
    if (window.showFatalError) window.showFatalError(message);
}

/** A Phaser asset failed to load: log it and raise the fatal overlay. */
export function assetError(file: { src?: string }): void {
    console.error('Phaser asset failed to load:', file.src);
    fatal('Asset: ' + (file.src || 'unknown'));
}

/** Seeded PRNG (mulberry32): same seed, same sequence — deterministic layouts across runs. */
export function mulberry32(seed: number): Rng {
    let t = seed >>> 0;
    return function (): number {
        t += 0x6D2B79F5;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}

/** The house twinkle envelope: alpha swings min..max on a sine keyed by phase and speed — one formula for every sky. */
export function twinkle(t: number, phase: number, speed: number, min: number, max: number): number {
    return min + (max - min) * (0.5 + 0.5 * Math.sin(t * speed + phase));
}
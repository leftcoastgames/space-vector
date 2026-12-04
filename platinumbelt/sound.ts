// Collisteroids - Procedural Audio
// Two-note entropy heartbeat (the field's kinetic energy sets the tempo) plus
// engines, thrusters, shots, impacts scaled by impulse, splits, chimes, pings.

import type { CollisteroidsScene } from './collisteroids.js';

/**
 * The manager as seen once _ok() holds. resume() creates the master gain
 * right after the context, and every path that drops the context (destroy,
 * resume) is a path where _ok() is false, so a live context implies a live
 * master gain.
 */
interface LiveSoundManager extends SoundManager {
    ctx: AudioContext;
    master: GainNode;
}

export class SoundManager {
    declare scene: CollisteroidsScene;
    declare ctx: AudioContext | null;
    declare master: GainNode | null;
    declare heartSide: number;
    declare heartTimer: number;
    declare engineSrc: AudioBufferSourceNode | null;
    declare rcsSrc: AudioBufferSourceNode | null;
    declare rcsGain: GainNode | null;
    declare _dead: boolean;
    // Created together with engineSrc by engine(), and only read while it is live.
    declare engineLp: BiquadFilterNode;
    declare engineGain: GainNode;

    constructor(scene: CollisteroidsScene) {
        this.scene = scene;
        this.ctx = null;
        this.master = null;
        this.heartSide = 0;
        this.heartTimer = 0;
        this.engineSrc = null;
        this.rcsSrc = null;
        this.rcsGain = null;
        this._dead = false;
    }

    // The `this is` predicate lets the guards below narrow ctx/master; a
    // predicate must return a boolean, so the null it used to return for a
    // missing context is now false (every caller only negates the result)
    _ok(): this is LiveSoundManager {
        return !!this.ctx && !this._dead && this.ctx.state !== 'closed';
    }

    resume(): void {
        if (this._dead) return;
        if (this.ctx && this.ctx.state === 'closed') { this.ctx = null; this.engineSrc = null; }
        if (!this.ctx) {
            try {
                let AC = window.AudioContext || window.webkitAudioContext;
                if (!AC) return;
                this.ctx = new AC();
                // embed contract (docs/solar_system.md 11.1): private contexts
                // register so the hub's pause suspends them too — Phaser's own
                // context (if any) is picked up automatically
                const w = window as unknown as { svAudioContexts?: AudioContext[] };
                w.svAudioContexts = w.svAudioContexts || [];
                if (!w.svAudioContexts.includes(this.ctx)) w.svAudioContexts.push(this.ctx);
                this.master = this.ctx.createGain();
                this.master.gain.value = 0.8;
                let comp = this.ctx.createDynamicsCompressor();
                this.master.connect(comp);
                comp.connect(this.ctx.destination);
            } catch (e) { this.ctx = null; }
        }
        if (this.ctx && this.ctx.state === 'suspended') {
            let p = this.ctx.resume();
            if (p && p.catch) p.catch((): void => {});
        }
    }

    destroy(): void {
        this._dead = true;
        try { if (this.engineSrc) { this.engineSrc.stop(); this.engineSrc = null; } } catch (e) {}
        try { if (this.rcsSrc) { this.rcsSrc.stop(); this.rcsSrc = null; } } catch (e) {}
        try { if (this.ctx) this.ctx.close(); } catch (e) {}
        this.ctx = null;
    }

    _noiseBuf(len = 0.5): AudioBuffer {
        // every caller has already passed the _ok() guard, so the context is live
        let ctx = this.ctx!;
        let buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * len), ctx.sampleRate);
        let d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        return buf;
    }

    _env(node: GainNode, t0: number, a: number, peak: number, decay: number): void {
        let g = node.gain;
        g.setValueAtTime(0.0001, t0);
        g.linearRampToValueAtTime(peak, t0 + a);
        g.exponentialRampToValueAtTime(0.0001, t0 + a + decay);
    }

    _blip(freq0: number, freq1: number, dur: number, peak: number, type: OscillatorType = 'sine'): void {
        if (!this._ok()) return;
        let t = this.ctx.currentTime;
        let o = this.ctx.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(freq0, t);
        o.frequency.exponentialRampToValueAtTime(Math.max(1, freq1), t + dur);
        let g = this.ctx.createGain();
        this._env(g, t, 0.005, peak, dur);
        o.connect(g); g.connect(this.master);
        o.start(t); o.stop(t + dur + 0.05);
    }

    _noise(dur: number, peak: number, lp0: number, lp1: number, hp = 0): void {
        if (!this._ok()) return;
        let t = this.ctx.currentTime;
        let src = this.ctx.createBufferSource();
        src.buffer = this._noiseBuf(Math.max(0.1, dur));
        let lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(lp0, t);
        lp.frequency.exponentialRampToValueAtTime(Math.max(40, lp1), t + dur);
        let g = this.ctx.createGain();
        this._env(g, t, 0.004, peak, dur);
        src.connect(lp);
        if (hp > 0) {
            let hpf = this.ctx.createBiquadFilter();
            hpf.type = 'highpass'; hpf.frequency.value = hp;
            lp.connect(hpf); hpf.connect(g);
        } else {
            lp.connect(g);
        }
        g.connect(this.master);
        src.start(t); src.stop(t + dur + 0.1);
    }

    // heartbeat: tempo follows field entropy (0..1)
    updateHeartbeat(entropy01: number, dt: number): void {
        if (!this._ok()) return;
        this.heartTimer -= dt;
        if (this.heartTimer <= 0) {
            // 1.0s calm -> 0.1s frantic, linear in field entropy
            this.heartTimer = Math.min(1.0, Math.max(0.1, 1.0 - 0.9 * entropy01));
            let f = this.heartSide ? 164.81 : 174.61;   // E3 / F3, alternating
            this.heartSide ^= 1;
            this._blip(f, f, 0.13, 0.05 + entropy01 * 0.06, 'square');
        }
    }

    shot(): void {
        this._noise(0.09, 0.22, 5000, 800, 700);
        this._blip(240, 90, 0.10, 0.14, 'square');
    }

    embed(): void { this._blip(1400, 900, 0.05, 0.10, 'square'); }
    fuseBeep(): void { this._blip(1300, 1300, 0.06, 0.12, 'square'); }

    // (power was never read; noUnusedParameters forces the underscore)
    boom(_power: number): void {
        this._noise(0.55, 0.5, 900, 60);
        this._blip(110, 34, 0.5, 0.42, 'sine');
        this._noise(0.2, 0.25, 6000, 1000, 1500);
    }

    impact(J: number): void {
        let v = Math.min(1, J / 16000);
        if (v < 0.06) return;
        this._noise(0.08 + v * 0.15, 0.08 + v * 0.3, 500 + v * 900, 100);
    }

    crunch(speed: number): void {
        let v = Math.min(1, speed / 300);
        this._noise(0.12 + v * 0.1, 0.12 + v * 0.2, 700 + v * 800, 150);
    }

    scrape(): void {
        this._blip(1900, 700, 0.09, 0.10, 'square');
        this._noise(0.1, 0.10, 4000, 900, 1200);
    }

    tick(): void { this._blip(900, 700, 0.025, 0.05, 'square'); }

    split(): void {
        this._noise(0.08, 0.30, 6000, 2000, 900);       // snap
        this._blip(170, 110, 0.18, 0.22, 'triangle');   // knock
        this._blip(110, 75, 0.24, 0.16, 'sine');
    }

    chime(): void {
        this._blip(659, 659, 0.25, 0.16, 'sine');
        this._blip(988, 988, 0.30, 0.10, 'sine');
        this._blip(1319, 1319, 0.35, 0.05, 'sine');
    }

    vaporize(): void {
        this._blip(320, 70, 0.45, 0.18, 'sawtooth');
        this._noise(0.3, 0.12, 1200, 200);
    }

    ping(): void {
        if (!this._ok()) return;
        this._blip(880, 880, 0.25, 0.14, 'sine');
        let t = this.ctx.currentTime;
        // sonar echo
        let o = this.ctx.createOscillator();
        o.type = 'sine'; o.frequency.value = 880;
        let g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t + 0.28);
        g.gain.linearRampToValueAtTime(0.05, t + 0.3);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
        o.connect(g); g.connect(this.master);
        o.start(t + 0.28); o.stop(t + 0.8);
    }

    // steady static bed while any maneuvering thruster is firing
    setRcs(active: boolean): void {
        if (!this._ok()) return;
        if (!this.rcsSrc) {
            let src = this.ctx.createBufferSource();
            src.buffer = this._noiseBuf(1.0);
            src.loop = true;
            let bp = this.ctx.createBiquadFilter();
            bp.type = 'bandpass'; bp.frequency.value = 2000; bp.Q.value = 0.7;
            let g = this.ctx.createGain();
            g.gain.value = 0;
            src.connect(bp); bp.connect(g); g.connect(this.master);
            src.start();
            this.rcsSrc = src;
            this.rcsGain = g;
        }
        // fast attack on fire, slightly slower release: taps read as steady hiss
        // rcsGain is created together with rcsSrc in the block above
        this.rcsGain!.gain.setTargetAtTime(active ? 0.045 : 0, this.ctx.currentTime, active ? 0.03 : 0.1);
    }

    // (dt was never used here; noUnusedParameters forces the underscore)
    engine(spool: number, _dt: number): void {
        if (!this._ok()) return;
        if (!Number.isFinite(spool)) return;   // a NaN dt upstream can poison spool — never feed WebAudio a non-finite target
        if (!this.engineSrc) {
            let src = this.ctx.createBufferSource();
            src.buffer = this._noiseBuf(1.0);
            src.loop = true;
            let lp = this.ctx.createBiquadFilter();
            lp.type = 'lowpass'; lp.frequency.value = 120;
            let g = this.ctx.createGain(); g.gain.value = 0;
            src.connect(lp); lp.connect(g); g.connect(this.master);
            src.start();
            this.engineSrc = src;
            this.engineLp = lp;
            this.engineGain = g;
        }
        let target = spool > 0.02 ? 0.05 + spool * 0.16 : 0;
        this.engineGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.06);
        this.engineLp.frequency.setTargetAtTime(120 + spool * 950, this.ctx.currentTime, 0.08);
    }

    death(): void {
        this.boom(1.5);
        this._noise(0.9, 0.3, 1400, 60);
        this._blip(220, 30, 0.9, 0.3, 'sawtooth');
    }

    waveClear(): void {
        let notes = [523, 659, 784];
        notes.forEach((f, i) => setTimeout(() => this._blip(f, f, 0.3, 0.14, 'sine'), i * 130));
    }

    bonusShip(): void {
        let notes = [523, 784, 1047];
        notes.forEach((f, i) => setTimeout(() => this._blip(f, f, 0.22, 0.12, 'triangle'), i * 90));
    }
}

/**
 * sound — the hub's procedural audio.
 * Produces: HubSound — the ping/dock blips, the engine hum and RCS hiss loops, ducking and the overlay handoff.
 * Consumes: the sv-core audio graph (create/resume), the ship's spool/thruster telemetry.
 */
// The radar ping is platinumbelt's,
// note for note (sine 880 blip + delayed sonar echo, sound.ts ping()); the
// docked chime, engine hum and RCS hiss reuse the same WebAudio patterns.
import { createAudioGraph, resumeContext } from './sv-core.js';

/** The hub's audio: WebAudio blips and the continuous engine/RCS loop layers. */
export class HubSound {
    ctx: AudioContext | null = null;
    master: GainNode | null = null;
    engineSrc: AudioBufferSourceNode | null = null;
    engineGain: GainNode | null = null;
    rcsSrc: AudioBufferSourceNode | null = null;
    rcsGain: GainNode | null = null;
    dead = false;

    /** Ducks the master (a game overlay owns the listener's ear). */
    duck(on: boolean): void {
        if (!this.master) return;
        this.master.gain.value = on ? 0.12 : 0.8;
    }

    /** Builds or reuses the graph (registering it for the hub's pause contract) and resumes the context. */
    resume(): void {
        if (this.dead) return;
        if (this.ctx && this.ctx.state === 'closed') {
            this.ctx = null;
            this.engineSrc = null;
            this.rcsSrc = null;
        }
        if (!this.ctx) {
            // sv-core builds the graph AND registers the context for the
            // pause contract (window.svAudioContexts — embed §11.1)
            const g = createAudioGraph();
            if (!g) return;
            this.ctx = g.ctx;
            this.master = g.master;
        }
        resumeContext(this.ctx);
    }

    /** Marks the manager dead, stops the loops and closes the context. */
    destroy(): void {
        this.dead = true;
        try { if (this.engineSrc) this.engineSrc.stop(); } catch { /* already stopped */ }
        try { if (this.rcsSrc) this.rcsSrc.stop(); } catch { /* already stopped */ }
        try { if (this.ctx) this.ctx.close(); } catch { /* already closed */ }
        this.ctx = null;
    }

    /** The live-graph guard: true while a usable context and master exist. */
    private ok(): boolean {
        return !!this.ctx && !this.dead && this.ctx.state !== 'closed' && !!this.master;
    }

    /** A white-noise AudioBuffer of len seconds (callers have passed ok()). */
    private noiseBuf(len = 0.5): AudioBuffer {
        const ctx = this.ctx!;
        const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        return buf;
    }

    /** One oscillator blip with the attack/decay envelope. */
    private blip(f: number, dur: number, gain: number, type: OscillatorType): void {
        const ctx = this.ctx!;
        const t = ctx.currentTime;
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(gain, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g);
        g.connect(this.master!);
        o.start(t);
        o.stop(t + dur + 0.05);
    }

    /** The platinumbelt radar ping: 880 sine blip + sonar echo at +0.28 s. */
    ping(): void {
        if (!this.ok()) return;
        this.blip(880, 0.25, 0.14, 'sine');
        const ctx = this.ctx!;
        const t = ctx.currentTime;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = 880;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t + 0.28);
        g.gain.linearRampToValueAtTime(0.05, t + 0.3);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.75);
        o.connect(g);
        g.connect(this.master!);
        o.start(t + 0.28);
        o.stop(t + 0.8);
    }

    /** The docked chime: two ascending sine blips. */
    dock(): void {
        if (!this.ok()) return;
        this.blip(659, 0.18, 0.10, 'sine');
        const ctx = this.ctx!;
        const t = ctx.currentTime;
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = 988;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t + 0.12);
        g.gain.linearRampToValueAtTime(0.10, t + 0.14);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        o.connect(g);
        g.connect(this.master!);
        o.start(t + 0.12);
        o.stop(t + 0.5);
    }

    /** Zero the engine/RCS loops immediately — the game overlay owns the
     * audio from here (ducking alone leaves the hum looping faintly). */
    /** Zero the engine/RCS loops immediately — the game overlay owns the audio from here. */
    quiet(): void {
        if (!this.ok()) return;
        const t = this.ctx!.currentTime;
        if (this.engineGain) this.engineGain.gain.setTargetAtTime(0, t, 0.05);
        if (this.rcsGain) this.rcsGain.gain.setTargetAtTime(0, t, 0.05);
    }

    /** Steady engine bed, brightness rising with the spool. */
    setEngine(spool: number): void {
        if (!this.ok()) return;
        const ctx = this.ctx!;
        if (!this.engineSrc) {
            const src = ctx.createBufferSource();
            src.buffer = this.noiseBuf(1.0);
            src.loop = true;
            const lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 120;
            const g = ctx.createGain();
            g.gain.value = 0;
            src.connect(lp);
            lp.connect(g);
            g.connect(this.master!);
            src.start();
            this.engineSrc = src;
            this.engineGain = g;
            (this as { engineLp?: BiquadFilterNode }).engineLp = lp;
        }
        const on = spool > 0.02;
        this.engineGain!.gain.setTargetAtTime(on ? 0.05 + 0.06 * spool : 0, ctx.currentTime, on ? 0.06 : 0.12);
    }

    /** Steady RCS hiss while the thrusters fire. */
    setRcs(active: boolean): void {
        if (!this.ok()) return;
        const ctx = this.ctx!;
        if (!this.rcsSrc) {
            const src = ctx.createBufferSource();
            src.buffer = this.noiseBuf(1.0);
            src.loop = true;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = 2000;
            bp.Q.value = 0.7;
            const g = ctx.createGain();
            g.gain.value = 0;
            src.connect(bp);
            bp.connect(g);
            g.connect(this.master!);
            src.start();
            this.rcsSrc = src;
            this.rcsGain = g;
        }
        this.rcsGain!.gain.setTargetAtTime(active ? 0.045 : 0, ctx.currentTime, active ? 0.03 : 0.1);
    }
}

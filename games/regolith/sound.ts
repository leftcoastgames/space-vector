/**
 * sound — the procedural audio for Regolith (arcade priorities).
 * Produces: SoundManager — the throttle-tracking engine rumble, the drill/hiss/RCS loop layers, one-shot SFX through the priority gate and the synthesized buffers.
 * Consumes: the scene's Web Audio context (via sv-core), the throttle/spool telemetry, the pause-menu volume knob.
 */
// The engine is a persistent filtered-noise rumble whose cutoff and gain
// track throttle -- same idea as Phix tying rumble to enemy scale.
import { soundContext, resumeContext } from './sv-core.js';

/** A one-shot's name: its key into priorities / lastPlayTime. */
type SoundName = 'engine' | 'touchdown' | 'yield' | 'crash' | 'damage' | 'victory' | 'gameover' | 'click' | 'ping' | 'reveal';

/** The audio: persistent loop layers (engine/drill/hiss/RCS) plus one-shot SFX through the single-channel priority gate. */
export class SoundManager {
    declare scene: Phaser.Scene;
    declare disabled: boolean;
    // Invariant: ctx, the nodes and the buffers below are created by the
    // constructor's try block. When that block fails, `disabled` is set and
    // every method using them returns early (or touches only nodes that a
    // failed init never created).
    declare ctx: AudioContext;
    // null after destroy()
    declare masterGain: GainNode | null;
    /** The pause-menu VOLUME knob (sv-embed v7): scales the master gain. */
    private userVol = 1;
    /** Scales the master gain from the pause-menu knob (0..1). */
    setVolume(v: number): void {
        this.userVol = Math.min(1, Math.max(0, v));
        if (this.masterGain) this.masterGain.gain.value = 0.7 * this.userVol;
    }
    declare activeSFX: AudioBufferSourceNode | null;
    declare currentSound: SoundName | null;
    declare lastPlayTime: Partial<Record<SoundName, number>>;
    // only the one-shots have a priority row ('ping' and 'reveal' do not)
    declare priorities: Partial<Record<SoundName, number>>;

    declare engineBuffer: AudioBuffer;
    declare engineSrc: AudioBufferSourceNode | null;
    declare engineGain: GainNode;
    declare engineFilter: BiquadFilterNode;
    declare drillBuffer: AudioBuffer;
    declare drillSrc: AudioBufferSourceNode | null;
    declare drillGain: GainNode;
    declare drillFilter: BiquadFilterNode;
    declare hissBuffer: AudioBuffer;
    declare hissSrc: AudioBufferSourceNode | null;
    declare hissGain: GainNode;
    declare hissFilter: BiquadFilterNode;
    declare rcsBuffer: AudioBuffer;
    declare rcsSrc: AudioBufferSourceNode | null;
    declare rcsGain: GainNode;
    declare rcsFilter: BiquadFilterNode;
    declare touchdownBuffer: AudioBuffer;
    declare crashBuffer: AudioBuffer;
    declare clearBuffer: AudioBuffer;
    declare gameOverBuffer: AudioBuffer;
    declare warnBuffer: AudioBuffer;
    declare clickBuffer: AudioBuffer;
    declare pingBuffer: AudioBuffer;
    declare revealBuffer: AudioBuffer;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.disabled = false;

        try {
            const ctx = soundContext(scene);
            if (!ctx) throw new Error("No Audio Context");
            this.ctx = ctx;

            this.masterGain = this.ctx.createGain();
            // scaled by the pause menu's VOLUME knob (sv-embed v7)
            this.masterGain.gain.value = 0.7 * this.userVol;
            this.masterGain.connect(this.ctx.destination);

            this.activeSFX = null;
            this.currentSound = null;
            this.lastPlayTime = {};

            this.priorities = {
                engine: 0,      // lowest: always interruptible
                touchdown: 2,
                yield: 3,
                crash: 4,
                damage: 5,
                victory: 6,
                gameover: 7,
                click: 8
            };

            this.buildEngineRumble();
            this.buildRcsHiss();
            this.buildDrillLoop();
            this.buildHissLoop();
            this.touchdownBuffer = this.generateTouchdownBuffer();
            this.crashBuffer = this.generateCrashBuffer();
            this.clearBuffer = this.generateClearBuffer();
            this.gameOverBuffer = this.generateGameOverBuffer();
            this.warnBuffer = this.generateWarnBuffer();
            this.clickBuffer = this.generateClickBuffer();
            this.pingBuffer = this.generatePingBuffer();
            this.revealBuffer = this.generateRevealBuffer();
        } catch (err) {
            console.error("SoundManager failed to initialize. Running mute.", err);
            this.disabled = true;
        }
    }

    // ----- persistent engine loop -----
    /** Builds the persistent engine rumble buffer and its gain/filter chain. */
    buildEngineRumble(): void {
        let sr = this.ctx.sampleRate;
        let dur = 1.0;
        let n = Math.floor(sr * dur);
        this.engineBuffer = this.ctx.createBuffer(1, n, sr);
        let data = this.engineBuffer.getChannelData(0);
        // deep rocket rumble: brown-ish noise + sub harmonics
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            lp = lp * 0.985 + (Math.random() * 2 - 1) * 0.015;
            let sub = Math.sin(2 * Math.PI * 43 * t) * 0.4;
            let sub2 = Math.sin(2 * Math.PI * 87 * t) * 0.18;
            data[i] = Math.tanh((lp * 22 + sub + sub2) * 1.6) * 0.6;
        }

        this.engineSrc = null;
        this.engineGain = this.ctx.createGain();
        this.engineGain.gain.value = 0;
        this.engineFilter = this.ctx.createBiquadFilter();
        this.engineFilter.type = 'lowpass';
        this.engineFilter.frequency.value = 400;
        this.engineGain.connect(this.engineFilter);
        // created by the constructor just before it calls this builder
        this.engineFilter.connect(this.masterGain!);
    }

    /** Starts the looping engine source (once). */
    startEngine(): void {
        if (this.disabled || this.engineSrc) return;
        let src = this.ctx.createBufferSource();
        src.buffer = this.engineBuffer;
        src.loop = true;
        src.connect(this.engineGain);
        src.start();
        this.engineSrc = src;
    }

    /** Stops the engine source and silences its gain. */
    stopEngine(): void {
        if (!this.engineSrc) return;
        try { this.engineSrc.stop(); } catch (e) {}
        this.engineSrc.disconnect();
        this.engineSrc = null;
        this.engineGain.gain.value = 0;
    }

    // ----- drill loop (M3e / §6.6): a low grinding loop whose pitch tracks
    // siphon rate -- an experienced player hears throughput. One of the
    // concurrent loop layers (engine, drill, hiss; the swarm whine joins in
    // M4), not a slot in the one-shot priority path.
    /** Builds the drill grind loop (~58 Hz fundamental + grit). */
    buildDrillLoop(): void {
        let sr = this.ctx.sampleRate;
        let n = Math.floor(sr * 0.5);
        this.drillBuffer = this.ctx.createBuffer(1, n, sr);
        let data = this.drillBuffer.getChannelData(0);
        let phase = 0;
        for (let i = 0; i < n; i++) {
            phase += 58 / sr;                        // ~58 Hz grind fundamental
            let tooth = (phase % 1) < 0.5 ? 0.7 : -0.7;
            let grit = (Math.random() * 2 - 1) * ((i % 97) < 9 ? 0.55 : 0.12);
            data[i] = Math.tanh(tooth + grit) * 0.5;
        }
        this.drillSrc = null;
        this.drillGain = this.ctx.createGain();
        this.drillGain.gain.value = 0;
        this.drillFilter = this.ctx.createBiquadFilter();
        this.drillFilter.type = 'lowpass';
        this.drillFilter.frequency.value = 260;
        this.drillGain.connect(this.drillFilter);
        // created by the constructor just before it calls this builder
        this.drillFilter.connect(this.masterGain!);
    }

    /** Gates the drill loop; playback pitch tracks the siphon rate. */
    setDrill(rate: number): void {
        if (this.disabled) return;
        const active = rate > 0.05;
        if (active && !this.drillSrc) {
            let src = this.ctx.createBufferSource();
            src.buffer = this.drillBuffer;
            src.loop = true;
            src.connect(this.drillGain);
            src.start();
            this.drillSrc = src;
        }
        if (this.drillSrc) {
            this.drillSrc.playbackRate.value = 0.62 + 0.42 * Math.min(1, rate / 5);
            this.drillGain.gain.setTargetAtTime(active ? 0.22 : 0, this.ctx.currentTime, 0.08);
        }
        if (!active && this.drillSrc && this.drillGain.gain.value < 0.005) {
            try { this.drillSrc.stop(); } catch (e) {}
            this.drillSrc.disconnect();
            this.drillSrc = null;
        }
    }

    // ----- boil-off hiss (M3d's deferral lands here / §6.6): soft noise
    // scaled to how much of the visible strip is actively boiling off
    /** Builds the boil-off hiss loop (bandpassed noise). */
    buildHissLoop(): void {
        let sr = this.ctx.sampleRate;
        let n = Math.floor(sr * 1.2);
        this.hissBuffer = this.ctx.createBuffer(1, n, sr);
        let data = this.hissBuffer.getChannelData(0);
        for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1;
        this.hissSrc = null;
        this.hissGain = this.ctx.createGain();
        this.hissGain.gain.value = 0;
        this.hissFilter = this.ctx.createBiquadFilter();
        this.hissFilter.type = 'bandpass';
        this.hissFilter.frequency.value = 3200;
        this.hissFilter.Q.value = 0.7;
        this.hissGain.connect(this.hissFilter);
        // created by the constructor just before it calls this builder
        this.hissFilter.connect(this.masterGain!);
    }

    /** Scales the hiss to how much of the visible strip is boiling off. */
    setHiss(level: number): void {
        if (this.disabled) return;
        if (level > 0.01 && !this.hissSrc) {
            let src = this.ctx.createBufferSource();
            src.buffer = this.hissBuffer;
            src.loop = true;
            src.connect(this.hissGain);
            src.start();
            this.hissSrc = src;
        }
        this.hissGain.gain.setTargetAtTime(level * 0.12, this.ctx.currentTime, 0.25);
    }

    // RCS maneuvering thrusters: a thin band-passed gas hiss, gated on firing
    /** Builds the RCS gas hiss (thin band-passed noise). */
    buildRcsHiss(): void {
        let sr = this.ctx.sampleRate;
        let n = Math.floor(sr * 0.5);
        this.rcsBuffer = this.ctx.createBuffer(1, n, sr);
        let data = this.rcsBuffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let white = Math.random() * 2 - 1;
            lp = lp * 0.72 + white * 0.28;
            data[i] = white * 0.6 + lp * 0.4;
        }
        this.rcsSrc = null;
        this.rcsGain = this.ctx.createGain();
        this.rcsGain.gain.value = 0;
        this.rcsFilter = this.ctx.createBiquadFilter();
        this.rcsFilter.type = 'bandpass';
        this.rcsFilter.frequency.value = 2600;
        this.rcsFilter.Q.value = 0.8;
        this.rcsGain.connect(this.rcsFilter);
        // created by the constructor just before it calls this builder
        this.rcsFilter.connect(this.masterGain!);
    }

    // on = any RCS port firing this frame
    /** Gates the RCS hiss on any port firing this frame. */
    setRcs(on: boolean): void {
        if (this.disabled || !this.rcsGain) return;
        let now = this.ctx.currentTime;
        if (!on) {
            this.rcsGain.gain.setTargetAtTime(0, now, 0.06);
            return;
        }
        if (!this.rcsSrc) {
            let src = this.ctx.createBufferSource();
            src.buffer = this.rcsBuffer;
            src.loop = true;
            src.connect(this.rcsGain);
            src.start();
            this.rcsSrc = src;
        }
        this.rcsGain.gain.setTargetAtTime(0.05, now, 0.04);
    }

    // throttle 0..1, fuel-out silences
    /** Tracks the throttle into the engine bed's gain and cutoff; fuel-out silences. */
    updateEngine(throttle: number, alive: boolean): void {
        if (this.disabled) return;
        if (!alive || throttle <= 0.05) {
            if (this.engineGain) this.engineGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.12);
            return;
        }
        if (!this.engineSrc) this.startEngine();
        let g = 0.12 + 0.5 * throttle;
        this.engineGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.05);
        this.engineFilter.frequency.setTargetAtTime(240 + 900 * throttle, this.ctx.currentTime, 0.08);
    }

    /** Resumes a context the browser suspended; safe on a disabled manager. */
    resume(): void {
        if (!this.disabled) resumeContext(this.ctx);
    }

    /** Cuts the current one-shot without handing the channel back. */
    hardStopCurrent(): void {
        if (this.activeSFX) {
            this.activeSFX.onended = null;
            try { this.activeSFX.stop(); } catch (e) {}
            this.activeSFX.disconnect();
            this.activeSFX = null;
        }
        this.currentSound = null;
    }

    /** Plays a one-shot if `name` outranks the channel playing, debounced 80ms. */
    playSFX(buffer: AudioBuffer, name: SoundName, rate: number = 1): void {
        if (this.disabled) return;
        // priorities is a Partial record: a lookup yields a number or undefined, compared exactly as in the JS
        if (this.currentSound && (this.priorities[name] as number) < (this.priorities[this.currentSound] as number)) return;

        let now = this.ctx.currentTime;
        if (this.lastPlayTime[name] && now - this.lastPlayTime[name] < 0.08) return;
        this.lastPlayTime[name] = now;

        this.hardStopCurrent();

        let src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = rate;
        // non-null (latent, kept): destroy() nulls masterGain without setting `disabled`,
        // so a one-shot requested after scene shutdown throws here exactly as the original does
        src.connect(this.masterGain!);

        this.activeSFX = src;
        this.currentSound = name;

        src.onended = (): void => {
            if (this.activeSFX === src) { this.activeSFX = null; this.currentSound = null; }
        };
        src.start();
    }

    playTouchdown(): void { this.playSFX(this.touchdownBuffer, "touchdown", 1); }
    playCrash(): void { this.playSFX(this.crashBuffer, "crash", 1); }
    playLegYield(): void { this.playSFX(this.warnBuffer, "yield", 0.8); }
    playDamage(): void { this.playSFX(this.crashBuffer, "damage", 0.7); }
    playLevelClear(): void { this.playSFX(this.clearBuffer, "victory"); }
    playGameOver(): void { this.playSFX(this.gameOverBuffer, "gameover"); }
    playWarn(): void { this.playSFX(this.warnBuffer, "click", 1.2); }
    playClick(): void { this.playSFX(this.clickBuffer, "click", 1); }

    /** Stops everything: the one-shot, the engine and the RCS bed. */
    stopAll(): void {
        if (this.disabled) return;
        this.hardStopCurrent();
        this.stopEngine();
        this.setRcs(false);
        if (this.rcsSrc) {
            try { this.rcsSrc.stop(); } catch (e) {}
            this.rcsSrc.disconnect();
            this.rcsSrc = null;
        }
    }

    /** Stops everything and drops the master gain (scene shutdown). */
    destroy(): void {
        this.stopAll();
        if (this.masterGain) {
            try { this.masterGain.disconnect(); } catch (e) {}
            this.masterGain = null;
        }
    }

    // ----- buffers -----
    // radar ping (M3c): a downward chirp -- the search phase's voice.
    /** The radar ping (M3c): a downward chirp — the search phase's voice. */
    generatePingBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.35;
        let n = Math.floor(sr * dur);
        let buf = this.ctx.createBuffer(1, n, sr);
        let data = buf.getChannelData(0);
        let phase = 0;
        for (let i = 0; i < n; i++) {
            const t = i / n;
            phase += (2 * Math.PI * (1200 - 850 * t)) / sr;
            data[i] = Math.sin(phase) * 0.45 * (1 - t * 0.55);
        }
        return buf;
    }

    // claim reveal: a short clean blip; playSFX rate scales pitch with the
    // claim's mass (bigger pocket = lower voice -- size is audible, §4.2)
    /** The claim-reveal blip; playSFX rate scales pitch with the claim's mass (size is audible). */
    generateRevealBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.14;
        let n = Math.floor(sr * dur);
        let buf = this.ctx.createBuffer(1, n, sr);
        let data = buf.getChannelData(0);
        for (let i = 0; i < n; i++) {
            const t = i / n;
            data[i] = Math.sin(2 * Math.PI * 900 * t) * 0.4 * (1 - t);
        }
        return buf;
    }

    playPing(): void { this.playSFX(this.pingBuffer, 'ping', 1); }
    playReveal(rate: number): void { this.playSFX(this.revealBuffer, 'reveal', rate); }

    /** The touchdown thump: sub impact + leg creak. */
    generateTouchdownBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.5;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.min(1, t * 600) * Math.exp(-t * 12);
            lp = lp * 0.9 + (Math.random() * 2 - 1) * 0.1;
            let thump = Math.sin(2 * Math.PI * 70 * t) * Math.exp(-t * 16) * 0.8;
            let creak = Math.sin(2 * Math.PI * 900 * t * (1 + 0.02 * Math.sin(t * 60))) * Math.exp(-t * 9) * 0.12;
            data[i] = Math.tanh((lp * 2.4 * env + thump + creak) * 1.8) * 0.55;
        }
        return buffer;
    }

    /** The crash: crack + boom + sparse debris ticks. */
    generateCrashBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 1.1;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.min(1, t * 500) * Math.exp(-t * 4);
            let white = Math.random() * 2 - 1;
            lp = lp * 0.93 + white * 0.07;
            let crack = white * Math.exp(-t * 30) * 0.7;
            let boom = Math.sin(2 * Math.PI * 46 * t) * Math.exp(-t * 4.5) * 1.0;
            let debris = (Math.random() < 0.004) ? (Math.random() * 2 - 1) * 0.5 : 0;
            data[i] = Math.tanh((lp * 2.4 * env + crack + boom) * 1.9 + debris) * 0.65;
        }
        return buffer;
    }

    /** The sortie-clear fanfare (six ascending notes). */
    generateClearBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let n = sr;
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let notes = [262, 330, 392, 523, 659, 784];
        let noteLen = Math.floor(n / notes.length);
        for (let i = 0; i < n; i++) {
            let noteIdx = Math.floor(i / noteLen);
            let freq = notes[noteIdx];
            let tn = i % noteLen;
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = phase < 0.5 ? 1 : -1;
            let env = Math.min(1, tn / 200) * Math.max(0, Math.min(1, (noteLen - tn) / 300));
            data[i] = Math.tanh(sample * 3) * env * 0.35;
        }
        return buffer;
    }

    /** The game-over descent (four falling notes). */
    generateGameOverBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 2.0;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let notes = [330, 262, 220, 165];
        let noteLen = Math.floor(n / notes.length);
        for (let i = 0; i < n; i++) {
            let noteIdx = Math.min(Math.floor(i / noteLen), notes.length - 1);
            let freq = notes[noteIdx];
            let tn = i % noteLen;
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = phase < 0.5 ? 1 : -1;
            let env = Math.min(1, tn / 400) * Math.max(0, Math.min(1, (noteLen - tn) / 600));
            data[i] = sample * env * 0.4;
        }
        return buffer;
    }

    /** The leg-yield warn beep. */
    generateWarnBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.22;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let beep = Math.sin(2 * Math.PI * 880 * t) * 0.4;
            let env = Math.min(1, t * 800) * Math.exp(-t * 14);
            data[i] = beep * env;
        }
        return buffer;
    }

    /** The 50ms UI click. */
    generateClickBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.05;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.exp(-t * 80);
            data[i] = (Math.random() * 2 - 1) * env * 0.3;
        }
        return buffer;
    }
}

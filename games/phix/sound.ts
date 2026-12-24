/**
 * sound — the procedural audio for Phix.
 * Produces: SoundManager — buffer-synthesized SFX, the reactive rumble bed and the single-voice priority system.
 * Consumes: the scene's Web Audio context (via sv-core), the pause-menu volume knob.
 */
import type { PhixScene } from './phix.js';
import { soundContext, resumeContext } from './sv-core.js';

/** Channels of the single-voice priority system. */
type SoundName = 'rumble' | 'enemySpawn' | 'playerSpawn' | 'capture' | 'death' | 'victory';

/** Square-wave segment of the capture sound: samples in [start, end) at freq Hz. */
interface Beep {
    start: number;
    end: number;
    freq: number;
}

/** Synthesizes every effect into AudioBuffers played through one voice: lower priority never interrupts higher; init failure leaves the manager mute. */
export class SoundManager {
    declare scene: PhixScene;
    /** True when initialization failed; every playback method becomes a no-op. */
    declare disabled: boolean;
    // ctx, masterGain and the buffers exist whenever `disabled` is false: the
    // constructor sets them all, or throws and disables the manager.
    declare ctx: AudioContext;
    declare masterGain: GainNode;
    /** The pause-menu VOLUME knob (sv-embed v7): scales the master gain. */
    private userVol = 1;
    /** Scales the master gain from the pause-menu knob (0..1). */
    setVolume(v: number): void {
        this.userVol = Math.min(1, Math.max(0, v));
        if (this.masterGain) this.masterGain.gain.value = 0.8 * this.userVol;
    }
    declare rumbleSource: AudioBufferSourceNode | null;
    declare rumbleFilter: BiquadFilterNode | null;
    declare rumbleGain: GainNode | null;
    declare lfo: OscillatorNode | null;
    declare subBass: OscillatorNode | null;
    declare activeSFX: AudioBufferSourceNode | null;
    // Created together with rumbleSource by initRumble(), and only read while it is live.
    declare lfoGain: GainNode;
    declare subBassGain: GainNode;
    /** Channel priorities: a sound only plays when it outranks the current one. */
    declare priorities: Record<SoundName, number>;
    declare currentSound: SoundName;
    declare captureBuffer: AudioBuffer;
    declare clearBuffer: AudioBuffer;
    declare startBuffer: AudioBuffer;
    declare enemySpawnBuffer: AudioBuffer;
    declare deathBuffer: AudioBuffer;

    constructor(scene: PhixScene) {
        this.scene = scene;
        this.disabled = false;

        try {
            const ctx = soundContext(scene);
            if (!ctx) throw new Error("No Audio Context");
            this.ctx = ctx;

            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.value = 0.8 * this.userVol;
            this.masterGain.connect(this.ctx.destination);

            this.rumbleSource = null;
            this.rumbleFilter = null;
            this.rumbleGain = null;
            this.lfo = null;
            this.subBass = null;
            this.activeSFX = null;

            // Single Channel Arcade Priority System
            this.priorities = {
                rumble: 0,
                enemySpawn: 1,
                playerSpawn: 2,
                capture: 3,
                death: 4,
                victory: 5
            };
            this.currentSound = "rumble";

            this.captureBuffer = this.generateCaptureBuffer();
            this.clearBuffer = this.generateClearBuffer();
            this.startBuffer = this.generateStartBuffer();
            this.enemySpawnBuffer = this.generateEnemySpawnBuffer();
            this.deathBuffer = this.generateDeathBuffer();
        } catch (err) {
            console.error("SoundManager failed to initialize. Running mute.", err);
            this.disabled = true;
        }
    }

    /** Resumes a context the browser suspended; safe on a disabled manager. */
    resume(): void {
        if (!this.disabled) resumeContext(this.ctx);
    }

    /** Cuts the current one-shot (it will not hand back to the rumble) and the rumble. */
    hardStopCurrent(): void {
        if (this.activeSFX) {
            this.activeSFX.onended = null; // Prevent auto-resume
            try { this.activeSFX.stop(); } catch(e){}
            this.activeSFX.disconnect();
            this.activeSFX = null;
        }
        if (this.rumbleSource) {
            this.stopRumble();
        }
    }

    /** Starts the looping rumble bed unless something louder owns the voice. */
    initRumble(): void {
        if (this.disabled || !this.ctx) return;
        if (this.priorities["rumble"] < this.priorities[this.currentSound]) return;
        if (this.rumbleSource) return;

        let bufferSize = 2 * this.ctx.sampleRate;
        let noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
        let output = noiseBuffer.getChannelData(0);
        for (let i = 0; i < bufferSize; i++) output[i] = Math.random() * 2 - 1;

        this.rumbleSource = this.ctx.createBufferSource();
        this.rumbleSource.buffer = noiseBuffer;
        this.rumbleSource.loop = true;

        this.rumbleFilter = this.ctx.createBiquadFilter();
        this.rumbleFilter.type = 'lowpass';
        this.rumbleFilter.frequency.value = 300;
        this.rumbleFilter.Q.value = 5;

        this.rumbleGain = this.ctx.createGain();
        this.rumbleGain.gain.value = 0.6;

        this.lfo = this.ctx.createOscillator();
        this.lfo.frequency.value = 6.0;
        this.lfoGain = this.ctx.createGain();
        this.lfoGain.gain.value = 150;
        this.lfo.connect(this.lfoGain);
        this.lfoGain.connect(this.rumbleFilter.frequency);

        this.subBass = this.ctx.createOscillator();
        this.subBass.type = 'sine';
        this.subBass.frequency.value = 45;
        this.subBassGain = this.ctx.createGain();
        this.subBassGain.gain.value = 0.5;
        this.subBass.connect(this.subBassGain);
        this.subBassGain.connect(this.masterGain);

        this.rumbleSource.connect(this.rumbleFilter);
        this.rumbleFilter.connect(this.rumbleGain);
        this.rumbleGain.connect(this.masterGain);

        this.rumbleSource.start();
        this.lfo.start();
        this.subBass.start();

        this.currentSound = "rumble";
    }

    /** Follows the lead Phix: a bigger Phix means a higher, louder rumble. */
    updateRumble(scale: number): void {
        if (this.disabled || !this.rumbleGain || !this.rumbleFilter || !this.subBass) return;
        let norm = (scale - 1.0) / 6.0;
        let freq = 150 + norm * 400;
        let vol = 0.4 + norm * 0.5;

        this.rumbleFilter.frequency.value = freq;
        this.rumbleGain.gain.value = vol;
        this.lfoGain.gain.value = 50 + norm * 250;
        this.subBass.frequency.value = 35 + norm * 25;
        this.subBassGain.gain.value = 0.3 + norm * 0.5;
    }

    /** Stops and disconnects the rumble bed (source, LFO and sub-bass). */
    stopRumble(): void {
        if (this.disabled || !this.rumbleSource) return;
        try { this.rumbleSource.stop(); } catch(e){}
        this.rumbleSource.disconnect();
        this.rumbleSource = null;
        if (this.lfo) {
            try { this.lfo.stop(); } catch(e){}
            this.lfo.disconnect();
            this.lfo = null;
        }
        if (this.subBass) {
            try { this.subBass.stop(); } catch(e){}
            this.subBass.disconnect();
            this.subBass = null;
        }
    }

    /** Plays a one-shot if `name` outranks (or equals) the channel currently playing. */
    playSFX(buffer: AudioBuffer, name: SoundName, useFilter = false): void {
        if (this.disabled) return;
        if (this.priorities[name] < this.priorities[this.currentSound]) return;

        this.hardStopCurrent();

        let src = this.ctx.createBufferSource();
        src.buffer = buffer;

        if (useFilter) {
            let filter = this.ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = 800;
            src.connect(filter);
            filter.connect(this.masterGain);
        } else {
            src.connect(this.masterGain);
        }

        this.activeSFX = src;
        this.currentSound = name;

        src.onended = (): void => {
            if (this.activeSFX === src) {
                this.activeSFX = null;
                this.currentSound = "rumble";
                this.initRumble();
            }
        };
        src.start();
    }

    /** The territory-capture jingle. */
    playCapture(): void {
        this.playSFX(this.captureBuffer, "capture");
    }

    /** Stage-clear fanfare: the clear buffer looped four times. */
    playStageClear(): void {
        if (this.disabled) return;
        if (this.priorities["victory"] < this.priorities[this.currentSound]) return;

        this.hardStopCurrent();

        let src = this.ctx.createBufferSource();
        src.buffer = this.clearBuffer;
        src.loop = true;
        src.loopEnd = this.clearBuffer.duration;

        let loops = 4;
        let stopTime = this.ctx.currentTime + (this.clearBuffer.duration * loops);

        src.connect(this.masterGain);
        src.start();
        src.stop(stopTime);

        this.activeSFX = src;
        this.currentSound = "victory";

        src.onended = (): void => {
            if (this.activeSFX === src) {
                this.activeSFX = null;
                this.currentSound = "rumble";
                this.initRumble();
            }
        };
    }

    /** The player-spawn sound at game start. */
    playStartSound(): void {
        this.playSFX(this.startBuffer, "playerSpawn");
    }

    /** The filtered low spawn thud for a new enemy. */
    playEnemySpawnSound(): void {
        this.playSFX(this.enemySpawnBuffer, "enemySpawn", true);
    }

    /** The falling death sweep. */
    playDeathSound(): void {
        this.playSFX(this.deathBuffer, "death");
    }

    /** Kills every voice and returns the channel to the rumble state. */
    stopAll(): void {
        if (this.disabled) return;
        this.hardStopCurrent();
        this.stopRumble();
        this.currentSound = "rumble";
    }

    /** Synthesizes the capture jingle: five square-wave beeps with envelopes. */
    generateCaptureBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let buffer = this.ctx.createBuffer(1, sr, sr);
        let data = buffer.getChannelData(0);
        let x = sr / 7;
        let beeps: Beep[] = [
            { start: 0, end: x, freq: 110 },
            { start: x, end: 2*x, freq: 110 },
            { start: 2*x, end: 5*x, freq: 82 },
            { start: 5*x, end: 6*x, freq: 110 },
            { start: 6*x, end: 7*x, freq: 146 }
        ];
        for (let i = 0; i < sr; i++) {
            let sample = 0;
            for (let b of beeps) {
                if (i >= b.start && i < b.end) {
                    let phase = (i % (sr / b.freq)) / (sr / b.freq);
                    sample = phase < 0.5 ? 1 : -1;
                    let t = i - b.start;
                    let len = b.end - b.start;
                    let env = 1;
                    if (t < 200) env = t / 200;
                    if (t > len - 200) env = Math.max(0, (len - t) / 200);
                    sample *= env * 0.8;
                }
            }
            sample = Math.tanh(sample * 5);
            data[i] = sample * 0.5;
        }
        return buffer;
    }

    /** Synthesizes the stage-clear arpeggio (two passes of four notes). */
    generateClearBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let buffer = this.ctx.createBuffer(1, sr, sr);
        let data = buffer.getChannelData(0);
        let notes = [220, 261, 293, 329, 220, 261, 293, 329];
        let noteLen = sr / notes.length;
        for (let i = 0; i < sr; i++) {
            let noteIdx = Math.floor(i / noteLen);
            let freq = notes[noteIdx];
            let t = i % noteLen;
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = (phase * 2) - 1;
            let env = 1;
            if (t < 300) env = t / 300;
            if (t > noteLen - 300) env = Math.max(0, (noteLen - t) / 300);
            sample *= env * 0.6;
            sample = Math.tanh(sample * 4);
            data[i] = sample * 0.5;
        }
        return buffer;
    }

    /** Synthesizes the rising start sweep. */
    generateStartBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let buffer = this.ctx.createBuffer(1, sr, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < sr; i++) {
            let t = i / sr;
            let freq = 100 + (Math.pow(t, 2) * 700);
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = phase < 0.5 ? 1 : -1;
            let env = t < 0.1 ? t / 0.1 : 1;
            if (t > 0.9) env = (1 - t) / 0.1;
            data[i] = sample * env * 0.4;
        }
        return buffer;
    }

    /** Synthesizes the low rumbling enemy-spawn thud. */
    generateEnemySpawnBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let buffer = this.ctx.createBuffer(1, sr, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < sr; i++) {
            let t = i / sr;
            let freq = 50 + (Math.pow(t, 2) * 150);
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = (phase * 2) - 1;
            let env = t < 0.1 ? t / 0.1 : 1;
            if (t > 0.9) env = (1 - t) / 0.1;
            sample = Math.tanh(sample * 10) * 0.4;
            data[i] = sample * env;
        }
        return buffer;
    }

    /** Synthesizes the 1.5s falling death sweep. */
    generateDeathBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let buffer = this.ctx.createBuffer(1, sr * 1.5, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < sr * 1.5; i++) {
            let t = i / (sr * 1.5);
            let freq = 400 - (t * 360);
            let phase = (i % (sr / freq)) / (sr / freq);
            let sample = (phase * 2) - 1;
            let env = 1;
            if (t < 0.05) env = t / 0.05;
            if (t > 0.8) env = Math.max(0, (1 - t) / 0.2);
            data[i] = sample * env * 0.5;
        }
        return buffer;
    }
}

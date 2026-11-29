// Sound Module - Web Audio API direct buffer writing, single-channel arcade priority system

/** Channels of the single-voice priority system. */
type SoundName = 'launch' | 'explosion' | 'batteryHit' | 'cityHit' | 'victory' | 'gameover' | 'click';

/**
 * Phaser types scene.sound as a union of its three sound managers and only the
 * Web Audio one has a context, so `scene.sound.context` does not type-check.
 * Returns exactly what that expression reads (undefined without Web Audio).
 */
function soundContext(scene: Phaser.Scene): AudioContext | undefined {
    const sound = scene.sound;
    return 'context' in sound ? sound.context : undefined;
}

/**
 * Synthesizes every effect straight into AudioBuffers and plays them through a
 * single voice: a lower-priority sound never interrupts a higher one playing.
 * When initialization fails the manager stays in place, mute (`disabled`).
 */
export class SoundManager {
    declare scene: Phaser.Scene;
    /** True when initialization failed; every playback method becomes a no-op. */
    declare disabled: boolean;
    // ctx and the buffers exist whenever `disabled` is false: the constructor
    // sets them all, or throws and disables the manager. ctx is never reset.
    declare ctx: AudioContext;
    /** null after destroy(). */
    declare masterGain: GainNode | null;
    declare slider: HTMLInputElement | null;
    declare sliderListener: ((e: Event) => void) | null;
    declare activeSFX: AudioBufferSourceNode | null;
    declare currentSound: SoundName | null;
    /** Last start time per channel; a channel is absent until it first plays. */
    declare lastPlayTime: Partial<Record<SoundName, number>>;
    /** Channel priorities: a sound only plays when it outranks the current one. */
    declare priorities: Record<SoundName, number>;
    declare launchBuffer: AudioBuffer;
    declare explosionBuffer: AudioBuffer;
    declare cityHitBuffer: AudioBuffer;
    declare clearBuffer: AudioBuffer;
    declare gameOverBuffer: AudioBuffer;
    declare clickBuffer: AudioBuffer;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.disabled = false;

        try {
            const ctx = soundContext(scene);
            if (!ctx) throw new Error("No Audio Context");
            this.ctx = ctx;

            this.masterGain = this.ctx.createGain();
            // index.html declares <input type="range" id="vol-slider">: the one element, typed
            let slider = document.getElementById('vol-slider') as HTMLInputElement | null;
            // .value is typed string; the original relies on JS numeric coercion in `/`
            this.masterGain.gain.value = slider ? ((slider.value as unknown as number) / 100) : 0.7;
            this.masterGain.connect(this.ctx.destination);
            
            // Hook up HTML volume slider; keep handles so destroy() can unhook it
            this.slider = slider;
            this.sliderListener = null;
            if (slider) {
                this.sliderListener = (e: Event): void => {
                    if (this.masterGain) {
                        // the 'input' event's target is the slider; .value is typed string (JS coerces it in `/`)
                        this.masterGain.gain.value = ((e.target as HTMLInputElement).value as unknown as number) / 100;
                    }
                };
                slider.addEventListener('input', this.sliderListener);
            }

            this.activeSFX = null;
            this.currentSound = null;
            this.lastPlayTime = {};

            this.priorities = {
                launch: 1,
                explosion: 2,
                batteryHit: 3,
                cityHit: 4,
                victory: 5,
                gameover: 6,
                click: 7 // Highest priority to interrupt anything
            };

            this.launchBuffer = this.generateLaunchBuffer();
            this.explosionBuffer = this.generateExplosionBuffer();
            this.cityHitBuffer = this.generateCityHitBuffer();
            this.clearBuffer = this.generateClearBuffer();
            this.gameOverBuffer = this.generateGameOverBuffer();
            this.clickBuffer = this.generateClickBuffer(); // New click sound
        } catch (err) {
            console.error("SoundManager failed to initialize. Running mute.", err);
            this.disabled = true;
        }
    }

    resume(): void {
        if (!this.disabled && this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    }

    hardStopCurrent(): void {
        if (this.activeSFX) {
            this.activeSFX.onended = null;
            try { this.activeSFX.stop(); } catch (e) {}
            this.activeSFX.disconnect();
            this.activeSFX = null;
        }
        this.currentSound = null;
    }

    playSFX(buffer: AudioBuffer, name: SoundName, rate = 1): void {
        if (this.disabled) return;
        if (this.currentSound && this.priorities[name] < this.priorities[this.currentSound]) return;

        // Debounce identical rapid retriggers (explosion spam protection)
        let now = this.ctx.currentTime;
        if (this.lastPlayTime[name] && now - this.lastPlayTime[name] < 0.08) return;
        this.lastPlayTime[name] = now;

        this.hardStopCurrent();

        let src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = rate;
        // set by the constructor whenever `disabled` is false; only destroy() nulls it, and it
        // runs from the scene's 'shutdown' event, after which nothing can play a sound
        src.connect(this.masterGain!);

        this.activeSFX = src;
        this.currentSound = name;

        src.onended = (): void => {
            if (this.activeSFX === src) {
                this.activeSFX = null;
                this.currentSound = null;
            }
        };
        src.start();
    }

    playLaunch(): void {
        this.playSFX(this.launchBuffer, "launch", 1 + (Math.random() * 0.1 - 0.05));
    }

    playExplosion(): void {
        this.playSFX(this.explosionBuffer, "explosion", 1 + (Math.random() * 0.25 - 0.125));
    }

    playBatteryHit(): void {
        this.playSFX(this.cityHitBuffer, "batteryHit", 0.7);
    }

    playCityHit(): void {
        this.playSFX(this.cityHitBuffer, "cityHit", 1);
    }

    playLevelClear(): void {
        this.playSFX(this.clearBuffer, "victory");
    }

    playGameOver(): void {
        this.playSFX(this.gameOverBuffer, "gameover");
    }

    playClick(): void {
        this.playSFX(this.clickBuffer, "click", 1);
    }

    stopAll(): void {
        if (this.disabled) return;
        this.hardStopCurrent();
    }

    // Scene shutdown: unhook the slider listener and drop the gain node so a
    // scene.restart() can never stack listeners or leak connected gains.
    destroy(): void {
        this.stopAll();
        if (this.slider && this.sliderListener) {
            this.slider.removeEventListener('input', this.sliderListener);
            this.sliderListener = null;
        }
        if (this.masterGain) {
            try { this.masterGain.disconnect(); } catch (e) {}
            this.masterGain = null;
        }
    }

    generateLaunchBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.35;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.min(1, t * 400) * Math.exp(-t * 9);
            lp = lp * 0.75 + (Math.random() * 2 - 1) * 0.25;
            let freq = 950 - 650 * (t / dur);          // descending whistle
            let phase = (i % (sr / freq)) / (sr / freq);
            let whistle = (phase * 2 - 1) * 0.35;
            data[i] = Math.tanh((lp * 1.4 + whistle) * env * 2.5) * 0.5;
        }
        return buffer;
    }

    generateExplosionBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.7;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.min(1, t * 600) * Math.exp(-t * 5);
            let white = Math.random() * 2 - 1;
            lp = lp * 0.92 + white * 0.08;             // rumble body (one-pole lowpass)
            let crack = white * Math.exp(-t * 45) * 0.6; // initial snap
            let thump = Math.sin(2 * Math.PI * 52 * t) * Math.exp(-t * 7) * 0.9;
            data[i] = Math.tanh((lp * 2.2 * env + crack + thump) * 1.8) * 0.6;
        }
        return buffer;
    }

    generateCityHitBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 1.3;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let lp = 0;
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.min(1, t * 300) * Math.exp(-t * 2.2);
            lp = lp * 0.96 + (Math.random() * 2 - 1) * 0.04;
            let freq = 210 - 170 * (t / dur);          // falling detonation tone
            let phase = (i % (sr / freq)) / (sr / freq);
            let square = (phase < 0.5 ? 1 : -1) * 0.25 * Math.exp(-t * 3);
            let sub = Math.sin(2 * Math.PI * 38 * t) * Math.exp(-t * 2.5) * 0.9;
            data[i] = Math.tanh((lp * 2.5 * env + square + sub) * 2) * 0.6;
        }
        return buffer;
    }

    generateClearBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let n = sr;
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        let notes = [262, 330, 392, 523, 392, 523, 659, 784];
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

    generateClickBuffer(): AudioBuffer {
        let sr = this.ctx.sampleRate;
        let dur = 0.05;
        let n = Math.floor(sr * dur);
        let buffer = this.ctx.createBuffer(1, n, sr);
        let data = buffer.getChannelData(0);
        for (let i = 0; i < n; i++) {
            let t = i / sr;
            let env = Math.exp(-t * 80);
            let click = (Math.random() * 2 - 1) * env;
            data[i] = click * 0.3;
        }
        return buffer;
    }
}

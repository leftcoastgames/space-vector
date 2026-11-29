/**
 * Phaser types scene.sound as a union of its three sound managers and only the
 * Web Audio one has a context, so `scene.sound.context` does not type-check.
 * Returns exactly what that expression reads (undefined without Web Audio).
 */
function soundContext(scene) {
    const sound = scene.sound;
    return 'context' in sound ? sound.context : undefined;
}
/**
 * Three continuous voices (engine saw, suspension creak, regolith hiss) plus
 * one-shot tones and noise bursts that share a single channel under a priority
 * scheme. When initialization fails the manager stays in place, mute (`disabled`).
 */
export class SoundManager {
    constructor(scene) {
        this.scene = scene;
        this.disabled = false;
        try {
            // May be undefined without Web Audio; the next statement throws then, and every
            // other method relies on ctx being an AudioContext whenever the manager is enabled.
            this.ctx = soundContext(scene);
            if (!this.ctx)
                throw new Error("No Audio Context");
            this.masterGain = this.ctx.createGain();
            this.masterGain.gain.value = 0.8;
            this.masterGain.connect(this.ctx.destination);
            this.priorities = {
                launch: 1, warn: 2, clank: 3, thump: 3, chain: 4, boom: 5,
                beam: 6, capture: 7, death: 8, clear: 9, gameover: 10, cannon: 2
            };
            this.current = null;
            this.currentUntil = 0;
            // Continuous engine voice
            this.engOsc = this.ctx.createOscillator();
            this.engOsc.type = 'sawtooth';
            this.engOsc.frequency.value = 40;
            this.engFilter = this.ctx.createBiquadFilter();
            this.engFilter.type = 'lowpass';
            this.engFilter.frequency.value = 140;
            this.engGain = this.ctx.createGain();
            this.engGain.gain.value = 0;
            this.engOsc.connect(this.engFilter);
            this.engFilter.connect(this.engGain);
            this.engGain.connect(this.masterGain);
            this.engOsc.start();
            // Continuous suspension-flex voice (low creak driven by travel rate)
            this.flexOsc = this.ctx.createOscillator();
            this.flexOsc.type = 'triangle';
            this.flexOsc.frequency.value = 60;
            this.flexFilter = this.ctx.createBiquadFilter();
            this.flexFilter.type = 'lowpass';
            this.flexFilter.frequency.value = 200;
            this.flexGain = this.ctx.createGain();
            this.flexGain.gain.value = 0;
            this.flexOsc.connect(this.flexFilter);
            this.flexFilter.connect(this.flexGain);
            this.flexGain.connect(this.masterGain);
            this.flexOsc.start();
            // Continuous regolith hiss (looped noise, bandpassed, driven by the
            // tire-mill rate)
            this.hissBuf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * 0.5), this.ctx.sampleRate);
            const hd = this.hissBuf.getChannelData(0);
            for (let i = 0; i < hd.length; i++)
                hd[i] = Math.random() * 2 - 1;
            this.hissSrc = this.ctx.createBufferSource();
            this.hissSrc.buffer = this.hissBuf;
            this.hissSrc.loop = true;
            this.hissFilter = this.ctx.createBiquadFilter();
            this.hissFilter.type = 'bandpass';
            this.hissFilter.frequency.value = 900;
            this.hissFilter.Q.value = 0.8;
            this.hissGain = this.ctx.createGain();
            this.hissGain.gain.value = 0;
            this.hissSrc.connect(this.hissFilter);
            this.hissFilter.connect(this.hissGain);
            this.hissGain.connect(this.masterGain);
            this.hissSrc.start();
        }
        catch (err) {
            console.error("SoundManager failed to initialize. Running mute.", err);
            this.disabled = true;
        }
    }
    /** Resumes a context the browser suspended; called from a user gesture. */
    resume() {
        if (!this.disabled && this.ctx && this.ctx.state === 'suspended')
            this.ctx.resume();
    }
    /** True when `name` outranks (or equals) the channel currently playing. */
    canPlay(name) {
        if (this.disabled)
            return false;
        let now = this.ctx.currentTime;
        if (!this.current || now >= this.currentUntil)
            return true;
        return this.priorities[name] >= this.priorities[this.current];
    }
    /** Gives the voice to `name` for `dur` seconds plus a short tail. */
    occupy(name, dur) {
        this.current = name;
        this.currentUntil = this.ctx.currentTime + dur + 0.04;
    }
    /** One oscillator sweeping f0 -> f1 with an exponential decay. */
    tone(type, f0, f1, dur, gain) {
        let ctx = this.ctx;
        let o = ctx.createOscillator();
        let g = ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, ctx.currentTime);
        o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), ctx.currentTime + dur);
        g.gain.setValueAtTime(gain, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
        o.connect(g);
        g.connect(this.masterGain);
        o.start();
        o.stop(ctx.currentTime + dur + 0.02);
    }
    /** One low-passed white-noise burst sweeping f0 -> f1. */
    noise(dur, gain, f0, f1) {
        let ctx = this.ctx;
        let len = Math.max(1, Math.floor(ctx.sampleRate * dur));
        let buf = ctx.createBuffer(1, len, ctx.sampleRate);
        let data = buf.getChannelData(0);
        for (let i = 0; i < len; i++)
            data[i] = Math.random() * 2 - 1;
        let src = ctx.createBufferSource();
        src.buffer = buf;
        let filt = ctx.createBiquadFilter();
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(f0, ctx.currentTime);
        filt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), ctx.currentTime + dur);
        let g = ctx.createGain();
        g.gain.setValueAtTime(gain, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
        src.connect(filt);
        filt.connect(g);
        g.connect(this.masterGain);
        src.start();
        src.stop(ctx.currentTime + dur + 0.02);
    }
    playLaunch() {
        if (!this.canPlay('launch'))
            return;
        this.occupy('launch', 0.3);
        this.noise(0.28, 0.3, 2600, 300);
        this.tone('square', 700, 140, 0.25, 0.12);
    }
    playBoom(big) {
        if (!this.canPlay('boom'))
            return;
        this.occupy('boom', big ? 0.6 : 0.4);
        this.noise(big ? 0.6 : 0.4, big ? 0.55 : 0.4, big ? 1100 : 900, 80);
        this.tone('sine', big ? 150 : 120, 32, big ? 0.55 : 0.38, big ? 0.5 : 0.35);
    }
    /** Two square blips: a wheel sheared off, a chassis bounce. */
    playChain() {
        if (!this.canPlay('chain'))
            return;
        this.occupy('chain', 0.3);
        this.tone('square', 660, 660, 0.09, 0.14);
        setTimeout(() => { if (!this.disabled)
            this.tone('square', 990, 990, 0.12, 0.14); }, 90);
    }
    /** Two falling triangle blips: a bird's dive telegraph. */
    playWarn() {
        if (!this.canPlay('warn'))
            return;
        this.occupy('warn', 0.25);
        this.tone('triangle', 880, 880, 0.07, 0.1);
        setTimeout(() => { if (!this.disabled)
            this.tone('triangle', 700, 700, 0.07, 0.1); }, 110);
    }
    playClank() {
        if (!this.canPlay('clank'))
            return;
        this.occupy('clank', 0.15);
        this.tone('square', 220, 60, 0.13, 0.25);
        this.noise(0.06, 0.2, 3000, 800);
    }
    playCapture() {
        if (!this.canPlay('capture'))
            return;
        this.occupy('capture', 0.9);
        this.tone('sine', 200, 820, 0.85, 0.3);
    }
    playDeath() {
        if (!this.canPlay('death'))
            return;
        this.occupy('death', 1.0);
        this.noise(0.9, 0.6, 1200, 60);
        this.tone('sawtooth', 300, 38, 0.95, 0.35);
    }
    /** Rising three-note arpeggio: wave cleared. */
    playClear() {
        if (!this.canPlay('clear'))
            return;
        this.occupy('clear', 0.55);
        let notes = [440, 587, 880];
        notes.forEach((f, i) => setTimeout(() => {
            if (!this.disabled)
                this.tone('square', f, f, 0.12, 0.16);
        }, i * 110));
    }
    /** Falling four-note line: game over. */
    playGameOver() {
        if (!this.canPlay('gameover'))
            return;
        this.occupy('gameover', 1.4);
        let notes = [392, 330, 262, 196];
        notes.forEach((f, i) => setTimeout(() => {
            if (!this.disabled)
                this.tone('square', f, f, 0.22, 0.2);
        }, i * 200));
    }
    playClick() {
        if (this.disabled)
            return;
        this.tone('square', 300, 220, 0.05, 0.08);
    }
    /**
     * Engine voice. On the ground the pitch follows the throttle spool; in the
     * air the motor free-revs (`on` false) so the spool stays audible.
     */
    updateEngine(spool, on) {
        if (this.disabled || !this.engGain)
            return;
        let ctx = this.ctx, f, filt, target;
        if (on) {
            f = 40 + spool * 74;
            filt = 140 + spool * 420;
            target = 0.035 + spool * 0.12;
        }
        else {
            // Free-revving in the air: higher pitch, brighter filter, still audible
            f = 90 + spool * 130;
            filt = 500 + spool * 900;
            target = 0.03 + spool * 0.14;
        }
        this.engOsc.frequency.setTargetAtTime(f, ctx.currentTime, 0.08);
        this.engFilter.frequency.setTargetAtTime(filt, ctx.currentTime, 0.08);
        this.engGain.gain.setTargetAtTime(target, ctx.currentTime, 0.1);
    }
    // Volume sliders: FX scales the shared sfx master; music scales itself
    setMaster(v) {
        if (this.disabled || !this.masterGain)
            return;
        this.masterGain.gain.value = v * 0.8;
    }
    // Suspension flex: creak gain/pitch track how fast the suspension travels
    // (rate = compression-units per second, smoothed by the caller)
    updateSuspension(rate) {
        if (this.disabled || !this.flexGain)
            return;
        let ctx = this.ctx;
        let r = Math.min(1, rate / 6);
        this.flexOsc.frequency.setTargetAtTime(55 + r * 46, ctx.currentTime, 0.06);
        this.flexFilter.frequency.setTargetAtTime(180 + r * 220, ctx.currentTime, 0.06);
        this.flexGain.gain.setTargetAtTime(r * 0.05, ctx.currentTime, 0.07);
    }
    // Regolith hiss: gain tracks the tire-mill destruction rate (px/s)
    updateHiss(rate) {
        if (this.disabled || !this.hissGain)
            return;
        let ctx = this.ctx;
        let r = Math.min(1, rate / 20);
        this.hissGain.gain.setTargetAtTime(r * 0.06, ctx.currentTime, 0.06);
    }
    // Suspension bottoms out: a low, heavy thump
    playThump() {
        if (!this.canPlay('thump'))
            return;
        this.occupy('thump', 0.16);
        this.tone('sine', 110, 38, 0.14, 0.3);
        this.noise(0.06, 0.16, 500, 120);
    }
    // Autocannon: bass body + crack + noise — punchy, with the camera shake
    // handled by the scene
    playCannon() {
        if (!this.canPlay('cannon'))
            return;
        this.occupy('cannon', 0.18);
        this.tone('sine', 150, 40, 0.16, 0.5);
        this.tone('square', 400, 120, 0.06, 0.12);
        this.noise(0.12, 0.3, 800, 150);
    }
    /** Fades the three continuous voices to silence and frees the channel. */
    stopAll() {
        if (this.disabled)
            return;
        if (this.engGain)
            this.engGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
        if (this.flexGain)
            this.flexGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
        if (this.hissGain)
            this.hissGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
        this.current = null;
    }
    /** Stops the continuous voices for good (scene shutdown). */
    destroy() {
        this.stopAll();
        if (!this.disabled) {
            try {
                if (this.engOsc)
                    this.engOsc.stop();
            }
            catch (e) { }
            try {
                if (this.flexOsc)
                    this.flexOsc.stop();
            }
            catch (e) { }
            try {
                if (this.hissSrc)
                    this.hissSrc.stop();
            }
            catch (e) { }
        }
    }
}

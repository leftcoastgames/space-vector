// HIVE STRIKE - procedural audio (Platinum Belt's live-graph architecture)
// Event-only sound: nothing plays until something happens. The engine bed
// that M0 shipped (detuned saw drone + airflow hiss + 45Hz sub) was pulled
// after playtest feedback — it droned on with nothing to say. Lasers and
// pings are one-shot verbs with tanh saturation for the arcade-amp crunch;
// M1 parameterizes them by gameplay like PB's impact(J).
// Zero assets; everything is oscillator + noise math.
import { createAudioGraph, resumeContext } from './sv-core.js';

/** What a truthy _ok() guarantees about the manager: its context and master gain both exist. */
interface LiveGraph {
    ctx: AudioContext;
    master: GainNode;
}

/** One detuned triangle pair of an engine voice: the howl oscillator and its vibrato. */
interface EngineOsc {
    o: OscillatorNode;
    vib: OscillatorNode;
}

/** A managed engine voice (at most three live at once). */
interface EngineVoice {
    pan: StereoPannerNode;
    g: GainNode;
    lp: BiquadFilterNode;
    os: EngineOsc[];
    i: number;
    live: boolean;
}

/** What engineSync() reads off each threat of the frame. */
export interface EngineCue {
    x: number;
    dist: number;
    closure: number;
}

export class SoundManager {
    declare scene: Phaser.Scene;
    declare ctx: AudioContext | null;
    declare master: GainNode | null;
    /** The pause-menu VOLUME knob (sv-embed v7): scales the master gain. */
    private userVol = 1;
    setVolume(v: number): void {
        this.userVol = Math.min(1, Math.max(0, v));
        if (this.master) this.master.gain.value = 0.8 * this.userVol;
    }
    declare _dead: boolean;
    // Created by the first _satCurve() call and reused from then on.
    declare _curve: Float32Array<ArrayBuffer> | undefined;
    // Created by the first engineSync() call; emptied by engineStop().
    declare _engines: EngineVoice[] | undefined;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.ctx = null;
        this.master = null;
        this._dead = false;
        this.resume();
    }

    /**
     * Truthy while a usable context exists (null when there is none). The
     * overload only states what the body implies, so callers can drop the
     * null half of ctx / master after their guard: resume() is the only place
     * that stores a context and it stores the master gain on the very next
     * line — any failure in that block resets ctx to null — so a truthy
     * result always means this carries both. Overloads emit nothing; the
     * guards in this file are the original ones.
     */
    _ok(): this is LiveGraph;
    _ok(): boolean | null {
        return this.ctx && !this._dead && this.ctx.state !== 'closed';
    }

    resume(): void {
        if (this._dead) return;
        if (this.ctx && this.ctx.state === 'closed') this.ctx = null;
        if (!this.ctx) {
            // sv-core builds the graph AND registers the context for the hub's
            // pause contract (window.svAudioContexts — embed §11.1; this game
            // never used to register, so its sound kept playing while paused)
            const g = createAudioGraph();
            if (!g) return;
            this.ctx = g.ctx;
            this.master = g.master;
            this.master.gain.value = 0.8 * this.userVol;
        }
        resumeContext(this.ctx);
    }

    destroy(): void {
        this._dead = true;
        try { if (this.ctx) this.ctx.close(); } catch (e) {}
        this.ctx = null;
    }

    _noiseBuf(len = 0.5): AudioBuffer {
        // only called from _noise()/_blip(), after their _ok() guard: the context exists
        const ctx = this.ctx!;
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * len), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        return buf;
    }

    // one-shot filtered noise (PB's _noise whole): the texture half of every
    // layered verb — sweeps a lowpass from lp0 down to lp1, optional highpass
    _noise(dur: number, peak: number, lp0: number, lp1: number, hp = 0): void {
        if (!this._ok()) return;
        const t = this.ctx.currentTime;
        const src = this.ctx.createBufferSource();
        src.buffer = this._noiseBuf(Math.max(0.1, dur));
        const lp = this.ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(lp0, t);
        lp.frequency.exponentialRampToValueAtTime(Math.max(40, lp1), t + dur);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak, t + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(lp);
        if (hp > 0) {
            const hpf = this.ctx.createBiquadFilter();
            hpf.type = 'highpass'; hpf.frequency.value = hp;
            lp.connect(hpf); hpf.connect(g);
        } else {
            lp.connect(g);
        }
        g.connect(this.master);
        src.start(t); src.stop(t + dur + 0.1);
    }

    // silence by design: no engine bed, no ambient layer

    // ---- one-shot verbs (all parameterized by gameplay, PB impact(J) style) ----
    _blip(freq0: number, freq1: number, dur: number, peak: number, type: OscillatorType = 'square'): void {
        if (!this._ok()) return;
        const t = this.ctx.currentTime;
        const o = this.ctx.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(freq0, t);
        o.frequency.exponentialRampToValueAtTime(Math.max(1, freq1), t + dur);
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(peak, t + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        // tanh saturation for crunch
        const sat = this.ctx.createWaveShaper();
        sat.curve = this._satCurve();
        o.connect(g); g.connect(sat); sat.connect(this.master);
        o.start(t); o.stop(t + dur + 0.05);
    }

    _satCurve(): Float32Array<ArrayBuffer> {
        if (!this._curve) {
            const n = 1024, curve = new Float32Array(n);
            for (let i = 0; i < n; i++) {
                const x = (i / (n - 1)) * 2 - 1;
                curve[i] = Math.tanh(x * 1.8);
            }
            this._curve = curve;
        }
        return this._curve;
    }

    // player shot (M7): the cannon THUMP — a low body-felt punch (the
    // gun firing under your seat) + a short crack. The old zap sweep is
    // gone; the verb is weight, not laser.
    laser(): void {
        this.thump();
    }

    // the thump itself: 30Hz-class sine drop + band-limited crack
    thump(): void {
        this._blip(150, 36, 0.22, 0.34, 'sine');
        this._blip(96, 40, 0.16, 0.20, 'triangle');
        this._noise(0.12, 0.16, 2600, 220, 300);
    }

    // the PLAYER-HIT thump (M8): the biggest verb in the game — a shield
    // slam under your seat. Long, deep, with a metal-crack top: you must
    // FEEL the hit, not just see it. Pairs with shake 1.0 in _playerHit.
    playerThump(): void {
        this._blip(95, 24, 0.55, 0.55, 'sine');       // the body slam
        this._blip(70, 30, 0.40, 0.32, 'triangle');
        this._noise(0.30, 0.40, 1600, 90, 90);        // the long crunch
        this._noise(0.10, 0.30, 7000, 1500, 2500);    // the initial crack
    }

    // proximity charge detonation: a mid-air blast — sharper and brighter
    // than the thump (it happens AWAY from you), still punchy
    chargeBoom(): void {
        this._noise(0.30, 0.30, 3200, 90, 250);
        this._blip(220, 55, 0.30, 0.30, 'sawtooth');
    }

    // rock split: snap + knock + low knock (PB split)
    split(): void {
        this._noise(0.08, 0.30, 6000, 2000, 900);
        this._blip(170, 110, 0.18, 0.22, 'triangle');
        this._blip(110, 75, 0.24, 0.16, 'sine');
    }

    // final vaporization of a small rock
    vaporize(): void {
        this._blip(320, 70, 0.45, 0.18, 'sawtooth');
        this._noise(0.3, 0.12, 1200, 200);
    }

    // drone destroyed: bigger boom, sized by the drone mass
    boom(power = 1): void {
        this._noise(0.55 * Math.max(0.6, power), 0.5, 900, 60);
        this._blip(110, 34, 0.5, 0.42 * Math.max(0.6, power), 'sine');
        this._noise(0.2, 0.25, 6000, 1000, 1500);
    }

    // player takes a hit: dull thud + harsh scrape (sized by damage)
    hit(v = 1): void {
        this._noise(0.12 + v * 0.1, 0.12 + v * 0.25, 700 + v * 800, 150);
        this._blip(200, 60, 0.16, 0.20, 'triangle');
    }

    // enemy plasma bolt (distinct timbre so the player can hear it coming)
    droneShot(): void {
        this._blip(600, 180, 0.18, 0.10, 'sawtooth');
        this._noise(0.08, 0.08, 3000, 500, 1200);
    }

    // ping: sweep + delayed sonar echo (PB ping, shorter)
    ping(): void {
        this._blip(300, 1200, 0.4, 0.12, 'sine');
        if (!this._ok()) return;
        const t = this.ctx.currentTime;
        const o = this.ctx.createOscillator();
        o.type = 'sine'; o.frequency.value = 880;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t + 0.22);
        g.gain.linearRampToValueAtTime(0.05, t + 0.24);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.62);
        o.connect(g); g.connect(this.master);
        o.start(t + 0.22); o.stop(t + 0.7);
    }

    // wave start chime (PB chime, minor triad in house style)
    waveChime(): void {
        this._blip(659, 659, 0.22, 0.14, 'sine');
        this._blip(988, 988, 0.28, 0.10, 'sine');
        this._blip(1319, 1319, 0.32, 0.05, 'sine');
    }

    // dive ("the throat"): descending whistle + rising wind — the warp
    // transition. One-shot event, never a loop (post-engine-bed rule).
    dive(): void {
        this._blip(900, 180, 1.4, 0.16, 'sine');
        this._noise(1.3, 0.22, 400, 2600, 300);   // wind: LP opens as you fall
        this._blip(70, 55, 1.2, 0.14, 'sine');
    }

    // extra ship earned: rising major figure, brighter than the chime
    extraShip(): void {
        this._blip(523, 523, 0.12, 0.12, 'sine');
        this._blip(659, 659, 0.12, 0.12, 'sine');
        this._blip(784, 784, 0.30, 0.12, 'sine');
        this._blip(1047, 1047, 0.4, 0.08, 'sine');
    }

    // hull-yard tower destroyed: metallic shriek + heavy collapse knock
    towerBoom(): void {
        this._noise(0.7, 0.5, 5000, 120);
        this._blip(1800, 90, 0.5, 0.30, 'sawtooth');
        this._blip(120, 38, 0.8, 0.40, 'sine');
    }

    // tower gun firing from the surface: flat hard crack, no pitch
    // animation — a threat marker you learn to hear
    towerGun(): void {
        this._noise(0.06, 0.30, 7000, 1500, 2000);
        this._blip(220, 150, 0.08, 0.22, 'square');
    }

    // game over: descending minor figure + sub thud
    gameOver(): void {
        this._blip(440, 392, 0.35, 0.18, 'sine');
        this._blip(392, 311, 0.55, 0.16, 'sine');
        this._blip(311, 155, 1.1, 0.20, 'sine');
        this._noise(0.9, 0.20, 500, 40);
    }

    // ---- cooling canyon (M4) ----
    // baffle scrape: metal-on-metal grind + a hard thump when you clip one
    baffleScrape(): void {
        this._noise(0.3, 0.35, 3000, 300, 900);
        this._blip(95, 60, 0.25, 0.30, 'sawtooth');
    }

    // baffle destroyed: lighter cousin of the tower boom — sheet metal
    // tearing, no heavy collapse (it is a gate, not a building)
    baffleBoom(): void {
        this._noise(0.35, 0.32, 6000, 400, 500);
        this._blip(2400, 200, 0.25, 0.22, 'square');
    }

    // wall turret destroyed: sharp snap + short metallic ring-off
    turretBoom(): void {
        this._noise(0.25, 0.35, 4500, 250, 400);
        this._blip(1600, 700, 0.18, 0.25, 'square');
    }

    // discrete proximity beeper for canyon walls/baffles: the scene calls
    // this per-beep as closing speed rises. Pitch climbs with urgency (the
    // radar-altimeter lineage); volume modest — it warns, never masks combat
    // audio. Discrete events, never a loop (post-engine-bed rule).
    proxBeep(urgency: number): void {
        const f = 700 + urgency * 1600;       // 0..1 -> 700-2300 Hz
        this._blip(f, f, 0.045, 0.10 + urgency * 0.10, 'square');
    }

    // ---- RWR (M5 rework): "mark the shooter, not the shot" ----
    // arm warning: soft double-beep the moment an enemy locks on — the
    // radar-warning-receiver verb. Quiet enough to layer, urgent enough
    // to pull the eye to the diamond marker.
    rwrArm(): void {
        this._blip(1150, 1150, 0.05, 0.09, 'square');
        this._blip(1550, 1550, 0.05, 0.07, 'square');
    }

    // interrupt: you killed an armed enemy before it fired — a bright
    // affirmative snap (the "save" — the RWR's whole reward verb)
    interruptKill(): void {
        this._blip(1800, 2600, 0.09, 0.16, 'square');
        this._noise(0.12, 0.18, 4000, 600, 800);
    }

    // ---- M5 chamber ----
    // shield down: the ring collapses — a descending grind
    shieldDown(): void {
        this._noise(0.7, 0.30, 2500, 120, 200);
        this._blip(700, 120, 0.7, 0.18, 'sawtooth');
    }

    // core hit: deep metallic knock — the chamber answers
    coreHit(): void {
        this._blip(180, 90, 0.22, 0.28, 'sawtooth');
        this._noise(0.18, 0.25, 900, 120);
    }

    // the run's WIN: rising major figure + long release
    win(): void {
        this._blip(392, 392, 0.16, 0.16, 'sine');
        this._blip(523, 523, 0.16, 0.16, 'sine');
        this._blip(659, 659, 0.16, 0.16, 'sine');
        this._blip(784, 784, 0.45, 0.20, 'sine');
        this._noise(1.4, 0.16, 6000, 300, 400);
    }

    // ---- M6: enemy engine voices — the howl (M8 rework) ----
    // Each nearby hostile fighter carries a detuned TRIANGLE pair (M8: the
    // saws read as "buzzy" — triangles through a lowpass are a horn howl,
    // round instead of rasping) whose pitch bends with closure. A managed
    // voice pool (max 3): the scene calls engineSync() every frame with the
    // nearest threats; voices are created/retuned/killed on the fly.
    engineVoiceStart(i: number): EngineVoice | null {
        if (!this._ok() || !this.master) return null;
        try {
            const t = this.ctx.currentTime;
            const pan = this.ctx.createStereoPanner();
            const g = this.ctx.createGain();
            // the lowpass: triangles through it read as a distant horn —
            // muffled far, opening up as the fighter closes
            const lp = this.ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 900;
            lp.Q.value = 0.5;
            g.gain.value = 0;
            pan.connect(lp); lp.connect(g); g.connect(this.master);
            // the howl: two detuned triangles + slow vibrato
            const os: EngineOsc[] = [];
            for (let k = 0; k < 2; k++) {
                const o = this.ctx.createOscillator();
                o.type = 'triangle';
                o.frequency.value = 66 + k * 2.4;
                const vib = this.ctx.createOscillator();
                vib.frequency.value = 4.2 + k * 0.6;
                const vibG = this.ctx.createGain();
                vibG.gain.value = 3.5 + k * 1.5;   // gentle wobble, not a siren
                vib.connect(vibG); vibG.connect(o.frequency);
                vib.start(t);
                o.connect(pan);
                o.start(t);
                os.push({ o, vib });
            }
            return { pan, g, lp, os, i, live: true };
        } catch (e) { return null; }
    }

    // retune one voice: x = screen pan -1..1, dist m, closure m/s
    // M8 loudness law: STEEPER than M7 — quiet when distant, loud when
    // close, with a power curve so the howl effectively switches on inside
    // ~350m: 0.17*(1-d/600)^2.1 near (0.115 at 100m, 0.040 at 300m,
    // ~0.004 at 500m), a whisper floor beyond 600m, gone by 1600m.
    engineVoiceSet(v: EngineVoice | null, x: number, dist: number, closure: number): void {
        if (!v || !v.live || !this._ok()) return;
        try {
            const t = this.ctx.currentTime;
            const vol = dist >= 600
                ? 0.018 * Math.max(0, 1 - (dist - 600) / 1000)
                : 0.17 * Math.pow(Math.max(0, 1 - dist / 600), 2.1);
            v.g.gain.setTargetAtTime(Math.max(0, Math.min(0.17, vol)), t, 0.08);
            v.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, x)), t, 0.1);
            // the filter tracks distance too: muffled far away, open up close
            if (v.lp) {
                const cut = 300 + 1500 * Math.max(0, 1 - dist / 600);
                v.lp.frequency.setTargetAtTime(cut, t, 0.15);
            }
            // the howl's pitch bend: base 62Hz, closure drives it up to ~130
            const f = 62 + Math.max(0, Math.min(1, closure / 300)) * 68;
            for (let k = 0; k < 2; k++) {
                v.os[k].o.frequency.setTargetAtTime(f + k * 2.4, t, 0.12);
            }
        } catch (e) { /* voice died mid-set: kill it */ v.live = false; }
    }

    engineVoiceKill(v: EngineVoice | null): void {
        if (!v || !v.live) return;
        v.live = false;
        try {
            // ctx may really be null here (destroy() already ran): that throw is what the catch swallows
            const t = this.ctx!.currentTime;
            v.g.gain.setTargetAtTime(0, t, 0.05);
            for (const pair of v.os) { pair.o.stop(t + 0.3); pair.vib.stop(t + 0.3); }
        } catch (e) { /* already gone */ }
    }

    // scene-facing sync: takes [{x, dist, closure}] (already sorted near-first),
    // keeps at most 3 voices alive, retunes them to this frame's threats
    engineSync(list: EngineCue[]): void {
        if (!this._ok()) return;
        if (!this._engines) this._engines = [];
        this._engines = this._engines.filter(v => v && v.live);
        while (this._engines.length < Math.min(3, list.length)) {
            const v = this.engineVoiceStart(this._engines.length);
            if (!v) break;
            this._engines.push(v);
        }
        for (let i = 0; i < this._engines.length; i++) {
            if (i < list.length) this.engineVoiceSet(this._engines[i], list[i].x, list[i].dist, list[i].closure);
            else this.engineVoiceKill(this._engines[i]);
        }
        this._engines = this._engines.filter(v => v.live);
    }

    engineStop(): void {
        if (!this._engines) return;
        for (const v of this._engines) this.engineVoiceKill(v);
        this._engines = [];
    }
}

// Solar System hub — input. Desktop: platinumbelt's keyboard model (WASD
// RCS, Q/E rotate, SHIFT main engine, SPACE fire, R ping, T match speed,
// ESC menu, arrows+Enter navigate the fast-travel menu). Touch: the shared
// contract pad (sv-embed v3) — analog joystick + ROT L/ROT R + ENG/FIRE/
// MATCH/PING in the GENESIS grid; the hub consumes svPad state only
// (data-sv-keys="off" — no synthetic keys here, the fast-travel menu arrows
// stay keyboard-only). A tap (short, still) on the canvas targets whatever
// it lands on. Only modal surfaces (the station panel, the game overlay)
// lock flight input — the fast-travel menu deliberately does not.

import type { InputFrame } from './system.js';

type KeyRecord = Record<string, Phaser.Input.Keyboard.Key>;

/** The slice of the contract pad the hub reads (window.svPad.state()). */
interface PadState {
    x: number;
    y: number;
    held(id: string): boolean;
}

const TAP_MS = 250;
const TAP_PX = 9;
const CAPTURE = 'W,A,S,D,Q,E,SHIFT,SPACE,R,T,ESC';

export class HubInput {
    keys: KeyRecord | null = null;
    coarse: boolean;
    /** True only while a modal surface (station panel, game overlay) owns
     * input. The fast-travel menu deliberately does NOT lock flight. */
    inputLocked = false;
    onMenu: () => void = (): void => {};

    private kb: Phaser.Input.Keyboard.KeyboardPlugin | null = null;
    private tapQueued: { x: number; y: number } | null = null;
    private tapDown: { x: number; y: number; t: number } | null = null;
    private spLatched = false;
    private pLatched = false;
    private tLatched = false;
    private upLatched = false;
    private downLatched = false;
    private okLatched = false;
    private padFireLatched = false;
    private padPingLatched = false;
    private padMatchLatched = false;

    constructor(scene: Phaser.Scene) {
        this.coarse = window.matchMedia('(pointer: coarse)').matches;
        this.kb = scene.input.keyboard ?? null;
        const kb = this.kb;
        if (kb) {
            this.keys = kb.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,UP,DOWN,ENTER,R,T,ESC') as KeyRecord;
            kb.addCapture(CAPTURE);
            kb.on('keydown-ESC', (): void => this.onMenu());
        }

        // a short still press = targeting tap. The pad zones are DOM overlays,
        // so their presses never reach the canvas — no accidental targets.
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (this.inputLocked) return;
            this.tapDown = { x: p.x, y: p.y, t: performance.now() };
        });
        const endTap = (p: Phaser.Input.Pointer): void => {
            if (!this.tapDown) return;
            const held = performance.now() - this.tapDown.t;
            const moved = Math.hypot(p.x - this.tapDown.x, p.y - this.tapDown.y);
            if (held < TAP_MS && moved < TAP_PX) this.tapQueued = { x: p.x, y: p.y };
            this.tapDown = null;
        };
        scene.input.on('pointerup', endTap);
        scene.input.on('pointerupoutside', endTap);
    }

    /** The contract pad's state slice (null before sv-embed boots). */
    private padState(): PadState | null {
        const w = window as unknown as { svPad?: { state(): PadState } };
        try { return w.svPad ? w.svPad.state() : null; } catch (e) { return null; }
    }

    /** While a modal surface owns input, drop Phaser's preventDefault
     * captures so text fields (the station callsign) receive every letter. */
    setInputLocked(locked: boolean): void {
        this.inputLocked = locked;
        if (locked) {
            this.kb?.removeCapture(CAPTURE);
        } else {
            this.kb?.addCapture(CAPTURE);
        }
    }

    /** Consume one frame of input plus the fire / ping / match / tap edges
     * and the fast-travel menu navigation edges (up / down / ok). */
    poll(): {
        frame: InputFrame;
        fire: boolean;
        ping: boolean;
        match: boolean;
        tap: { x: number; y: number } | null;
        menu: { up: boolean; down: boolean; ok: boolean };
    } {
        const k = this.keys;
        let rx = 0, ry = 0, rot = 0;
        let main = false;

        if (k && !this.inputLocked) {
            if (k.W.isDown) ry -= 1;
            if (k.S.isDown) ry += 1;
            if (k.A.isDown) rx -= 1;
            if (k.D.isDown) rx += 1;
            if (k.Q.isDown) rot -= 1;
            if (k.E.isDown) rot += 1;
            if (k.SHIFT.isDown) main = true;
        }

        // the contract pad: analog joystick overrides the keys on touch;
        // ENG is a hold, FIRE/PING/MATCH are edges — all through svPad state
        const pad = this.padState();
        if (pad && !this.inputLocked) {
            const m = Math.hypot(pad.x, pad.y);
            if (m > 0.15) {
                rx = pad.x / Math.max(1, m);
                ry = pad.y / Math.max(1, m);
            }
            if (pad.held('eng')) main = true;
            if (pad.held('rotl')) rot -= 1;
            if (pad.held('rotr')) rot += 1;
        }

        // match speed (T), edge-latched like platinumbelt's key edges
        const tDown = !!k && k.T.isDown;
        const padMatch = !!pad && pad.held('match');
        const match = (tDown && !this.tLatched) || (padMatch && !this.padMatchLatched);
        this.tLatched = tDown;
        this.padMatchLatched = padMatch;

        // fire / ping edges: key latches OR pad holds
        const spDown = !!k && k.SPACE.isDown;
        const padFire = !!pad && pad.held('fire');
        const fire = (spDown && !this.spLatched) || (padFire && !this.padFireLatched);
        this.spLatched = spDown;
        this.padFireLatched = padFire;
        const rDown = !!k && k.R.isDown;
        const padPing = !!pad && pad.held('ping');
        const ping = (rDown && !this.pLatched) || (padPing && !this.padPingLatched);
        this.pLatched = rDown;
        this.padPingLatched = padPing;

        // fast-travel menu edges: arrows move the row, Enter launches — the
        // flight keys stay live while the menu is open
        const upDown = !!k && k.UP.isDown;
        const menuUp = upDown && !this.upLatched;
        this.upLatched = upDown;
        const downDown = !!k && k.DOWN.isDown;
        const menuDown = downDown && !this.downLatched;
        this.downLatched = downDown;
        const okDown = !!k && k.ENTER.isDown;
        const menuOk = okDown && !this.okLatched;
        this.okLatched = okDown;

        const tap = this.inputLocked ? null : this.tapQueued;
        this.tapQueued = null;

        const frame: InputFrame = this.inputLocked
            ? { rcs: { x: 0, y: 0 }, rotIn: 0, main: false }
            : { rcs: { x: rx, y: ry }, rotIn: rot, main };
        return {
            frame,
            fire: this.inputLocked ? false : fire,
            ping: this.inputLocked ? false : ping,
            match: this.inputLocked ? false : match,
            tap,
            menu: { up: menuUp, down: menuDown, ok: menuOk },
        };
    }
}

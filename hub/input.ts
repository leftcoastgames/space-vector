// Solar System hub — input. Desktop: platinumbelt's keyboard model (WASD
// RCS, Q/E rotate, SHIFT main engine, SPACE fire, R ping, T match speed,
// ESC menu, arrows+Enter navigate the fast-travel menu). Touch: drag
// anywhere = virtual joystick, ENG/FIRE/MATCH/PING pad buttons; a tap
// (short, still) targets whatever it lands on. Only modal surfaces (the
// station panel, later the game viewports) lock flight input — the
// fast-travel menu deliberately does not.

import type { InputFrame } from './system.js';

type KeyRecord = Record<string, Phaser.Input.Keyboard.Key>;

/** Active virtual joystick pointer state. */
interface JoyState {
    id: number;
    ox: number;
    oy: number;
    x: number;
    y: number;
    downT: number;
}

const JOY_RANGE = 70;   // px from origin to full deflection (platinumbelt)
const DEADZONE = 14;
const TAP_MS = 250;
const TAP_PX = 9;
const CAPTURE = 'W,A,S,D,Q,E,SHIFT,SPACE,R,T,ESC';

export class HubInput {
    keys: KeyRecord | null = null;
    coarse: boolean;
    joy: JoyState | null = null;
    /** True only while a modal surface (station panel, game overlay) owns
     * input. The fast-travel menu deliberately does NOT lock flight. */
    inputLocked = false;
    onMenu: () => void = (): void => {};

    private kb: Phaser.Input.Keyboard.KeyboardPlugin | null = null;
    private mainHeld = false;
    private fireQueued = false;
    private pingQueued = false;
    private matchQueued = false;
    private tapQueued: { x: number; y: number } | null = null;
    private spLatched = false;
    private pLatched = false;
    private tLatched = false;
    private upLatched = false;
    private downLatched = false;
    private okLatched = false;

    constructor(scene: Phaser.Scene) {
        this.coarse = window.matchMedia('(pointer: coarse)').matches;
        this.kb = scene.input.keyboard ?? null;
        const kb = this.kb;
        if (kb) {
            this.keys = kb.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,UP,DOWN,ENTER,R,T,ESC') as KeyRecord;
            kb.addCapture(CAPTURE);
            kb.on('keydown-ESC', (): void => this.onMenu());
        }

        // drag anywhere = joystick; a short still press = targeting tap
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (this.inputLocked) return;
            this.joy = { id: p.id, ox: p.x, oy: p.y, x: p.x, y: p.y, downT: performance.now() };
        });
        scene.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
            if (!this.joy || p.id !== this.joy.id) return;
            this.joy.x = p.x;
            this.joy.y = p.y;
        });
        const endJoy = (p: Phaser.Input.Pointer): void => {
            if (!this.joy || p.id !== this.joy.id) return;
            const held = performance.now() - this.joy.downT;
            const moved = Math.hypot(p.x - this.joy.ox, p.y - this.joy.oy);
            if (held < TAP_MS && moved < TAP_PX) this.tapQueued = { x: p.x, y: p.y };
            this.joy = null;
        };
        scene.input.on('pointerup', endJoy);
        scene.input.on('pointerupoutside', endJoy);

        // pad buttons (DOM, outside the canvas)
        this.hold('btn-eng', (v) => { this.mainHeld = v; });
        this.tap('btn-fire', () => { this.fireQueued = true; });
        this.tap('btn-ping', () => { this.pingQueued = true; });
        this.tap('btn-match', () => { this.matchQueued = true; });
    }

    /** While a modal surface owns input, drop Phaser's preventDefault
     * captures so text fields (the station callsign) receive every letter,
     * and clear any held pad state. */
    setInputLocked(locked: boolean): void {
        this.inputLocked = locked;
        if (locked) {
            this.mainHeld = false;
            this.kb?.removeCapture(CAPTURE);
        } else {
            this.kb?.addCapture(CAPTURE);
        }
    }

    private hold(id: string, cb: (v: boolean) => void): void {
        const el = document.getElementById(id);
        if (!el) return;
        const down = (e: Event): void => {
            e.preventDefault();
            if (this.inputLocked) { el.classList.remove('held'); cb(false); return; }
            cb(true);
            el.classList.add('held');
        };
        const up = (e: Event): void => { e.preventDefault(); cb(false); el.classList.remove('held'); };
        el.addEventListener('pointerdown', down);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointerleave', up);
        el.addEventListener('pointercancel', up);
    }

    private tap(id: string, cb: () => void): void {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('pointerdown', (e: Event): void => {
            e.preventDefault();
            if (!this.inputLocked) cb();
        });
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
        let main = this.mainHeld;

        if (k && !this.inputLocked) {
            if (k.W.isDown) ry -= 1;
            if (k.S.isDown) ry += 1;
            if (k.A.isDown) rx -= 1;
            if (k.D.isDown) rx += 1;
            if (k.Q.isDown) rot -= 1;
            if (k.E.isDown) rot += 1;
            if (k.SHIFT.isDown) main = true;
        }

        // joystick overrides the keys on touch
        if (this.joy && !this.inputLocked) {
            const dx = this.joy.x - this.joy.ox;
            const dy = this.joy.y - this.joy.oy;
            const d = Math.hypot(dx, dy);
            if (d > DEADZONE) {
                const m = Math.min(1, (d - DEADZONE) / JOY_RANGE);
                rx = (dx / d) * m;
                ry = (dy / d) * m;
            }
        }

        // match speed (T), edge-latched like platinumbelt's key edges
        const tDown = !!k && k.T.isDown;
        const match = (tDown && !this.tLatched) || this.matchQueued;
        this.tLatched = tDown;
        this.matchQueued = false;

        // fire / ping edges: key latches OR pad taps
        const spDown = !!k && k.SPACE.isDown;
        const fire = (spDown && !this.spLatched) || this.fireQueued;
        this.spLatched = spDown;
        this.fireQueued = false;
        const rDown = !!k && k.R.isDown;
        const ping = (rDown && !this.pLatched) || this.pingQueued;
        this.pLatched = rDown;
        this.pingQueued = false;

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

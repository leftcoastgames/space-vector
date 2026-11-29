// Solar System hub — input. Desktop: platinumbelt's keyboard model (WASD
// RCS, Q/E rotate, SHIFT main engine, SPACE fire, P ping, T friction, ESC
// menu). Touch: drag anywhere = virtual joystick, ENG/FIRE/PING pad buttons
// (the shared pad's hub half; games get the same pad in phase 2).

import type { InputFrame } from './system.js';

type KeyRecord = Record<string, Phaser.Input.Keyboard.Key>;

/** Active virtual joystick pointer state. */
interface JoyState {
    id: number;
    ox: number;
    oy: number;
    x: number;
    y: number;
}

const JOY_RANGE = 70;   // px from origin to full deflection (platinumbelt)
const DEADZONE = 14;

export class HubInput {
    keys: KeyRecord | null = null;
    friction = true;
    coarse: boolean;
    joy: JoyState | null = null;
    menuMode = false;
    onMenu: () => void = (): void => {};

    private mainHeld = false;
    private fireQueued = false;
    private pingQueued = false;
    private spLatched = false;
    private pLatched = false;
    private tLatched = false;

    constructor(scene: Phaser.Scene) {
        this.coarse = window.matchMedia('(pointer: coarse)').matches;
        const kb = scene.input.keyboard;
        if (kb) {
            this.keys = kb.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,P,T,ESC') as KeyRecord;
            kb.addCapture('W,A,S,D,Q,E,SHIFT,SPACE,P,T,ESC');
            kb.on('keydown-ESC', (): void => this.onMenu());
        }

        // virtual joystick: drag anywhere on the canvas (touch devices only)
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (!this.coarse || this.menuMode) return;
            this.joy = { id: p.id, ox: p.x, oy: p.y, x: p.x, y: p.y };
        });
        scene.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
            if (!this.joy || p.id !== this.joy.id) return;
            this.joy.x = p.x;
            this.joy.y = p.y;
        });
        const endJoy = (p: Phaser.Input.Pointer): void => {
            if (this.joy && p.id === this.joy.id) this.joy = null;
        };
        scene.input.on('pointerup', endJoy);
        scene.input.on('pointerupoutside', endJoy);

        // pad buttons (DOM, outside the canvas)
        this.hold('btn-eng', (v) => { this.mainHeld = v; });
        this.tap('btn-fire', () => { this.fireQueued = true; });
        this.tap('btn-ping', () => { this.pingQueued = true; });
    }

    private hold(id: string, cb: (v: boolean) => void): void {
        const el = document.getElementById(id);
        if (!el) return;
        const down = (e: Event): void => { e.preventDefault(); cb(true); el.classList.add('held'); };
        const up = (e: Event): void => { e.preventDefault(); cb(false); el.classList.remove('held'); };
        el.addEventListener('pointerdown', down);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointerleave', up);
        el.addEventListener('pointercancel', up);
    }

    private tap(id: string, cb: () => void): void {
        const el = document.getElementById(id);
        if (!el) return;
        el.addEventListener('pointerdown', (e: Event): void => { e.preventDefault(); cb(); });
    }

    /** Consume one frame of input plus the fire/ping edges. */
    poll(): { frame: InputFrame; fire: boolean; ping: boolean } {
        const k = this.keys;
        let rx = 0, ry = 0, rot = 0;
        let main = this.mainHeld;

        if (k && !this.menuMode) {
            if (k.W.isDown) ry -= 1;
            if (k.S.isDown) ry += 1;
            if (k.A.isDown) rx -= 1;
            if (k.D.isDown) rx += 1;
            if (k.Q.isDown) rot -= 1;
            if (k.E.isDown) rot += 1;
            if (k.SHIFT.isDown) main = true;
        }

        // joystick overrides the keys on touch
        if (this.joy && !this.menuMode) {
            const dx = this.joy.x - this.joy.ox;
            const dy = this.joy.y - this.joy.oy;
            const d = Math.hypot(dx, dy);
            if (d > DEADZONE) {
                const m = Math.min(1, (d - DEADZONE) / JOY_RANGE);
                rx = (dx / d) * m;
                ry = (dy / d) * m;
            }
        }

        // friction toggle (T), edge-latched like platinumbelt's
        if (k && k.T.isDown && !this.tLatched) {
            this.friction = !this.friction;
            this.tLatched = true;
        }
        if (k && !k.T.isDown) this.tLatched = false;

        // fire / ping edges: key latches OR pad taps
        const spDown = !!k && k.SPACE.isDown;
        const fire = (spDown && !this.spLatched) || this.fireQueued;
        this.spLatched = spDown;
        this.fireQueued = false;
        const pDown = !!k && k.P.isDown;
        const ping = (pDown && !this.pLatched) || this.pingQueued;
        this.pLatched = pDown;
        this.pingQueued = false;

        return {
            frame: { rcs: { x: rx, y: ry }, rotIn: rot, main, friction: this.friction },
            fire,
            ping,
        };
    }
}

// Solar System hub — input. Desktop: platinumbelt's keyboard model (WASD
// RCS, Q/E rotate, SHIFT main engine, SPACE fire, P ping, T match speed,
// ESC menu). Touch: drag anywhere = virtual joystick, ENG/FIRE/PING pad
// buttons; a tap (short, still) targets whatever it lands on.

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

export class HubInput {
    keys: KeyRecord | null = null;
    coarse: boolean;
    joy: JoyState | null = null;
    menuMode = false;
    onMenu: () => void = (): void => {};

    private mainHeld = false;
    private fireQueued = false;
    private pingQueued = false;
    private matchQueued = false;
    private tapQueued: { x: number; y: number } | null = null;
    private spLatched = false;
    private pLatched = false;
    private tLatched = false;

    constructor(scene: Phaser.Scene) {
        this.coarse = window.matchMedia('(pointer: coarse)').matches;
        const kb = scene.input.keyboard;
        if (kb) {
            this.keys = kb.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,R,T,ESC') as KeyRecord;
            kb.addCapture('W,A,S,D,Q,E,SHIFT,SPACE,R,T,ESC');
            kb.on('keydown-ESC', (): void => this.onMenu());
        }

        // drag anywhere = joystick; a short still press = targeting tap
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (this.menuMode) return;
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

    /** Consume one frame of input plus the fire / ping / match / tap edges. */
    poll(): { frame: InputFrame; fire: boolean; ping: boolean; match: boolean; tap: { x: number; y: number } | null } {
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

        const tap = this.tapQueued;
        this.tapQueued = null;

        return {
            frame: { rcs: { x: rx, y: ry }, rotIn: rot, main },
            fire,
            ping,
            match,
            tap,
        };
    }
}

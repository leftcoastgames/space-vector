// Regolith - Controls Module
// Desktop: WASD = screen-relative RCS maneuvering thrusters (W is always
// screen-up), Q/E rotate, SHIFT main engine, R restart, SPACE advance menus.
// No mouse in gameplay: pointer taps only advance menus (launch / continue).
// Touch: drag anywhere on the canvas = virtual joystick driving screen-space
// RCS; ENG button = main engine; rotate buttons = Q/E. Same affordances as
// Platinum Belt.
import { VIEW_W } from './terrain.js';
import type { RegolithScene } from './regolith.js';

const TUNE_CTRL = {
    deadzone: 14,   // px of joystick travel before it engages
    joyRange: 70    // px of travel for full deflection
};

// The scene as the controls see it: tryPing is optional here so the original's
// `if (this.scene.tryPing)` probe below stays a probe (the scene always has it)
type ControlsScene = Pick<RegolithScene, 'gameState'> & { tryPing?: RegolithScene['tryPing'] };

/** The keys addKeys() created, by name. */
type KeySet = Record<string, Phaser.Input.Keyboard.Key>;

/** The active joystick pointer state (Controls.joy). */
interface Joystick {
    id: number;
    baseX: number;
    baseY: number;
    x: number;
    y: number;
    moved: boolean;
    t: number;
}

/** One frame of read input (Controls.sample). */
interface Sample {
    /** -1|0|1 */
    rot: number;
    /** 0|1 */
    thrust: number;
    /** normalized screen-space direction */
    rcsX: number;
    rcsY: number;
    jet: boolean;
}

export class Controls {
    declare scene: ControlsScene;
    declare keys: KeySet | null;
    declare joy: Joystick | null;          // active joystick pointer state
    declare onAdvance: (() => void) | null;    // menu tap-through (set by the scene)
    declare drillLongTimer: number | null | undefined;   // DRILL long-press timer (created on pointerdown)

    declare engHeld: boolean;       // ENG touch button
    declare rotLeftHeld: boolean;   // rotate-left touch button
    declare rotRightHeld: boolean;  // rotate-right touch button
    declare jetTouch: boolean;      // DRILL long-press holds jettison (§6.5)
    declare _padStab: boolean;      // shared-pad STAB edge tracker
    declare drillEnabled: boolean;  // DRILL tap toggles auto-drill
    // rotation auto-stabilization (PB's "simulated friction", rotation
    // half only): brakes angular velocity with attitude authority once
    // the rotate keys are released. Defaults on, persisted, T toggles.
    declare stab: boolean;

    constructor(scene: RegolithScene) {
        this.scene = scene;
        this.keys = null;
        this.joy = null;          // active joystick pointer state
        this.onAdvance = null;    // menu tap-through (set by the scene)

        this.engHeld = false;       // ENG touch button
        this.rotLeftHeld = false;   // rotate-left touch button
        this.rotRightHeld = false;  // rotate-right touch button
        this.jetTouch = false;      // DRILL long-press holds jettison (§6.5)
        this._padStab = false;
        this.drillEnabled = true;   // DRILL tap toggles auto-drill

        // rotation auto-stabilization (PB's "simulated friction", rotation
        // half only): brakes angular velocity with attitude authority once
        // the rotate keys are released. Defaults on, persisted, T toggles.
        this.stab = true;
        try { this.stab = (localStorage.getItem('regolithStab') || 'on') === 'on'; } catch (e) {}

        let K = scene.input.keyboard;
        if (K) {
            // as KeySet: addKeys() is typed to return `object`; every name of the string becomes a Key
            this.keys = K.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,T,J') as KeySet;
            K.addCapture('W,A,S,D,Q,E,SHIFT,SPACE,T,J');
            K.on('keydown-T', () => this.toggleStab());
            K.on('keydown-R', (): void => { if (this.scene.tryPing) this.scene.tryPing(); });
        }

        scene.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onDown(p));
        scene.input.on('pointermove', (p: Phaser.Input.Pointer) => this.onMove(p));
        scene.input.on('pointerup', (p: Phaser.Input.Pointer) => this.onUp(p));

        this.wireDom();
    }

    wireDom(): void {
        let hold = (btn: HTMLElement | null, set: (v: boolean) => void): void => {
            if (!btn) return;
            let on = (e: Event): void => { e.preventDefault(); e.stopPropagation(); set(true); btn.classList.add('held'); };
            let off = (e: Event): void => { e.preventDefault(); e.stopPropagation(); set(false); btn.classList.remove('held'); };
            btn.addEventListener('pointerdown', on);
            btn.addEventListener('pointerup', off);
            btn.addEventListener('pointercancel', off);
            btn.addEventListener('pointerleave', off);
        };
        hold(document.getElementById('btn-engine'), (v) => this.engHeld = v);
        hold(document.getElementById('btn-rot-left'), (v) => this.rotLeftHeld = v);
        hold(document.getElementById('btn-rot-right'), (v) => this.rotRightHeld = v);
        let stabBtn = document.getElementById('btn-stab');
        if (stabBtn) stabBtn.addEventListener('pointerdown', (e: Event): void => {
            e.preventDefault(); e.stopPropagation(); this.toggleStab();
        });
        this.syncStabButton();

        // DRILL button (§6.5): tap toggles auto-drill, long-press (>=600ms)
        // holds jettison -- "jettison on long-press of DRILL". Keyboard
        // players need neither: the drill engages on its own and J jettisons.
        const drillBtn = document.getElementById('btn-drill');
        if (drillBtn) {
            let t0 = 0, longFired = false;
            drillBtn.addEventListener('pointerdown', (e: Event): void => {
                e.preventDefault(); e.stopPropagation();
                t0 = performance.now(); longFired = false;
                this.drillLongTimer = setTimeout((): void => { longFired = true; this.jetTouch = true; }, 600);
            });
            const drillUp = (): void => {
                if (this.drillLongTimer) { clearTimeout(this.drillLongTimer); this.drillLongTimer = null; }
                if (t0 && !longFired) { this.drillEnabled = !this.drillEnabled; this.syncDrillButton(); }
                this.jetTouch = false;
                t0 = 0;
            };
            drillBtn.addEventListener('pointerup', drillUp);
            drillBtn.addEventListener('pointerleave', drillUp);
        }
        this.syncDrillButton();
    }

    toggleStab(): void {
        this.stab = !this.stab;
        try { localStorage.setItem('regolithStab', this.stab ? 'on' : 'off'); } catch (e) {}
        this.syncStabButton();
    }

    syncStabButton(): void {
        let btn = document.getElementById('btn-stab');
        if (btn) {
            btn.textContent = 'STAB: ' + (this.stab ? 'ON' : 'OFF');
            btn.classList.toggle('off', !this.stab);
        }
    }

    syncDrillButton(): void {
        const btn = document.getElementById('btn-drill');
        if (btn) {
            btn.textContent = 'DRILL: ' + (this.drillEnabled ? 'ON' : 'OFF');
            btn.classList.toggle('off', !this.drillEnabled);
        }
    }

    onDown(p: Phaser.Input.Pointer): void {
        if (this.scene.gameState !== 'PLAYING') return;
        // the virtual joystick is a touch affordance
        if (!this.joy && p.wasTouch) {
            this.joy = {
                id: p.id, baseX: p.x, baseY: p.y, x: p.x, y: p.y,
                moved: false, t: performance.now()
            };
        }
    }

    onMove(p: Phaser.Input.Pointer): void {
        if (!this.joy || p.id !== this.joy.id) return;
        this.joy.x = p.x; this.joy.y = p.y;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        if (Math.hypot(dx, dy) > TUNE_CTRL.deadzone) this.joy.moved = true;
    }

    onUp(p: Phaser.Input.Pointer): void {
        let scene = this.scene;
        // menu advance happens on pointer-up and consumes the event, so the
        // tap that launches a sortie can never also flick the joystick
        if (scene.gameState !== 'PLAYING') {
            if (this.onAdvance) this.onAdvance();
            return;
        }
        if (this.joy && p.id === this.joy.id) {
            this.joy = null;
            this.hideJoystick();
        }
    }

    // Read inputs. Called once per frame by the lander.
    // rot: -1|0|1, thrust: 0|1, rcsX/rcsY: normalized screen-space direction.
    sample(): Sample {
        // shared pad (docs/solar_system.md 11.1): joystick + declared buttons
        const padW = window as unknown as { svPad?: { state(): { x: number; y: number; held(id: string): boolean } } };
        const pad = padW.svPad?.state?.() ?? null;
        const padHeld = (id: string): boolean => !!pad?.held(id);
        let rot = 0;
        if (this.keys) {
            if (this.keys.Q.isDown) rot -= 1;
            if (this.keys.E.isDown) rot += 1;
        }
        if (this.rotLeftHeld) rot -= 1;
        if (this.rotRightHeld) rot += 1;
        if (padHeld('rotl')) rot -= 1;
        if (padHeld('rotr')) rot += 1;

        // STAB pad button: press-edge toggles auto-stabilization (as the old
        // bespoke button did), persisted like the keyboard-era toggle
        const stabNow = padHeld('stab');
        if (stabNow && !this._padStab) {
            this.stab = !this.stab;
            try { localStorage.setItem('regolithStab', this.stab ? 'on' : 'off'); } catch (e) { /* ignore */ }
        }
        this._padStab = stabNow;

        let thrust = ((this.keys && this.keys.SHIFT.isDown) || this.engHeld || padHeld('eng')) ? 1 : 0;

        let rcsX = 0, rcsY = 0; // screen space -1..1
        if (this.keys) {
            let kx = 0, ky = 0;
            if (this.keys.W.isDown) ky -= 1;
            if (this.keys.S.isDown) ky += 1;
            if (this.keys.A.isDown) kx -= 1;
            if (this.keys.D.isDown) kx += 1;
            if (kx || ky) {
                // keys are screen-relative: W is always screen-up
                let len = Math.hypot(kx, ky);
                rcsX = kx / len;
                rcsY = ky / len;
            }
        }
        if (this.joy && this.joy.moved) {
            let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
            let len = Math.hypot(dx, dy);
            if (len > TUNE_CTRL.deadzone) {
                let mag = Math.min(1, (len - TUNE_CTRL.deadzone) / TUNE_CTRL.joyRange);
                rcsX = dx / len * mag;
                rcsY = dy / len * mag;
            }
            this.showJoystick();
        }
        if (pad && (Math.abs(pad.x) > 0.15 || Math.abs(pad.y) > 0.15)) {
            const pl = Math.hypot(pad.x, pad.y) || 1;
            rcsX = pad.x / pl; rcsY = pad.y / pl;
        }
        return { rot, thrust, rcsX, rcsY, jet: !!(this.jetTouch || (this.keys && this.keys.J && this.keys.J.isDown)) };
    }

    showJoystick(): void {
        if (!this.joy || !this.joy.moved) { this.hideJoystick(); return; }
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        let outer = document.getElementById('game-outer');
        if (!base || !knob || !outer) return;
        let scale = outer.clientWidth / VIEW_W;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        let len = Math.hypot(dx, dy);
        if (len > TUNE_CTRL.joyRange) { dx = dx / len * TUNE_CTRL.joyRange; dy = dy / len * TUNE_CTRL.joyRange; }
        base.style.display = 'block';
        knob.style.display = 'block';
        base.style.left = (this.joy.baseX * scale - 52) + 'px';
        base.style.top = (this.joy.baseY * scale - 52) + 'px';
        knob.style.left = (this.joy.baseX * scale + dx * scale - 21) + 'px';
        knob.style.top = (this.joy.baseY * scale + dy * scale - 21) + 'px';
    }

    hideJoystick(): void {
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        if (base) base.style.display = 'none';
        if (knob) knob.style.display = 'none';
    }
}

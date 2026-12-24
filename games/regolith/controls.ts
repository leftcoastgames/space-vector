/**
 * controls — RCS/rotate/engine input for the probe, on desktop, touch and the shared pad.
 * Produces: Controls — the per-frame sample() (rot/thrust/rcs/jet), the STAB and DRILL toggles and the DOM joystick widgets.
 * Consumes: keyboard and touch input, the svPad bridge, localStorage's stab preference, the DRILL long-press threshold.
 */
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

// DRILL long-press threshold (§6.5): holding the pad button at least this
// long is a jettison hold; a shorter press toggles auto-drill
const DRILL_LONG_PRESS_MS = 600;

// The scene as the controls see it: tryPing is optional here so the original's
// `if (this.scene.tryPing)` probe below stays a probe (the scene always has it)
type ControlsScene = Pick<RegolithScene, 'gameState' | 'drillEnabled'> & { tryPing?: RegolithScene['tryPing'] };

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

/** The input aggregator: RCS/rotate/thrust sampling, the STAB and DRILL toggles, menu tap-through. */
export class Controls {
    declare scene: ControlsScene;
    declare keys: KeySet | null;
    declare joy: Joystick | null;          // active joystick pointer state
    declare onAdvance: (() => void) | null;    // menu tap-through (set by the scene)
    declare _padStab: boolean;             // shared-pad STAB edge tracker
    // DRILL pad button press state, frame-polled in sample() (§6.5):
    declare _padDrill: boolean;            // held right now
    declare _padDrillDownAt: number;       // performance.now() at press; 0 = up
    declare _padDrillLong: boolean;        // true once the hold crossed DRILL_LONG_PRESS_MS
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

        this._padStab = false;
        this._padDrill = false;
        this._padDrillDownAt = 0;
        this._padDrillLong = false;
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

        // the shared contract pad owns the buttons (docs/solar_system.md §12)
        // — sv-embed builds them from data-sv-buttons; these keep their labels
        // showing live state
        this.syncStabButton();
        this.syncDrillButton();
    }

    /** Flips rotation auto-stabilization, persists the choice and syncs the button. */
    toggleStab(): void {
        this.stab = !this.stab;
        try { localStorage.setItem('regolithStab', this.stab ? 'on' : 'off'); } catch (e) {}
        this.syncStabButton();
    }

    // The pad buttons (built by sv-embed.js from data-sv-buttons) show their
    // toggle state as a LIT style (.sv-on) — labels stay ≤4 characters.
    /** Lights the STAB pad toggle to the real state. */
    syncStabButton(): void {
        let btn = document.querySelector('.sv-tbtn[data-id="stab"]');
        if (btn) btn.classList.toggle('sv-on', this.stab);
    }

    /** Lights the DRILL pad toggle to the scene's auto-drill state. */
    syncDrillButton(): void {
        let btn = document.querySelector('.sv-tbtn[data-id="drill"]');
        if (btn) btn.classList.toggle('sv-on', this.scene.drillEnabled);
    }

    /** A touch down claims the virtual joystick. */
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

    /** The joystick pointer tracks its drag. */
    onMove(p: Phaser.Input.Pointer): void {
        if (!this.joy || p.id !== this.joy.id) return;
        this.joy.x = p.x; this.joy.y = p.y;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        if (Math.hypot(dx, dy) > TUNE_CTRL.deadzone) this.joy.moved = true;
    }

    /** Menu advance happens on release (consuming the tap); the joystick releases. */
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

    /** The frame's input: rot (-1|0|1), thrust (0|1), the normalized RCS direction and the jet flag. */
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
        if (padHeld('rotl')) rot -= 1;
        if (padHeld('rotr')) rot += 1;

        // STAB pad button: press-edge toggles auto-stabilization (as the old
        // bespoke button did), persisted like the keyboard-era toggle
        const stabNow = padHeld('stab');
        if (stabNow && !this._padStab) {
            this.stab = !this.stab;
            try { localStorage.setItem('regolithStab', this.stab ? 'on' : 'off'); } catch (e) { /* ignore */ }
            this.syncStabButton();
        }
        this._padStab = stabNow;

        // DRILL pad button (§6.5): press-edge toggles auto-drill; a hold of
        // >= DRILL_LONG_PRESS_MS jettisons for as long as it is held. Keyboard
        // players need neither: the drill engages on its own and J jettisons.
        const drillNow = padHeld('drill');
        if (drillNow && !this._padDrill) {
            this._padDrillDownAt = performance.now();
            this._padDrillLong = false;
        } else if (!drillNow && this._padDrill) {
            if (!this._padDrillLong) { this.scene.drillEnabled = !this.scene.drillEnabled; this.syncDrillButton(); }
            this._padDrillDownAt = 0;
            this._padDrillLong = false;
        } else if (drillNow && !this._padDrillLong && performance.now() - this._padDrillDownAt >= DRILL_LONG_PRESS_MS) {
            this._padDrillLong = true;
        }
        this._padDrill = drillNow;

        let thrust = ((this.keys && this.keys.SHIFT.isDown) || padHeld('eng')) ? 1 : 0;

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
        return { rot, thrust, rcsX, rcsY, jet: !!(this._padDrillLong || (this.keys && this.keys.J && this.keys.J.isDown)) };
    }

    /** Positions the on-screen joystick base and knob. */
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

    /** Hides the on-screen joystick. */
    hideJoystick(): void {
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        if (base) base.style.display = 'none';
        if (knob) knob.style.display = 'none';
    }
}

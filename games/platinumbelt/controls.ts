/**
 * controls — desktop + touch + shared-pad input for the ship.
 * Produces: Controls — the crosshair/slew aim, RCS and main-engine intent, the fire/ping/friction edges and the DOM widgets.
 * Consumes: pointer/keyboard input, the DOM buttons and joystick, the svPad bridge, localStorage's friction preference, TUNE_CTRL.
 */
// Desktop: mouse = crosshair (ship nose tracks it, click fires), WASD
// screen-relative RCS, Q/E rotate, SHIFT main engine (with spool jerk), SPACE
// fire, P ping, T friction toggle.
// Touch: tap = slew to target + auto-fire on alignment; drag anywhere spawns
// a virtual joystick driving screen-space RCS; ENG / PING buttons in the DOM.
// "Simulated friction" (default on) auto-fires thrusters to brake when idle.

import type { CollisteroidsScene } from './collisteroids.js';

export const TUNE_CTRL = {
    rcsAccel: 115,       // maneuvering thrusters: halved
    rotAccel: 5.0,
    maxRot: 3.4,
    mainAccel: 253,      // main engine: cut by one third
    spoolUp: 2.2,
    spoolDown: 5.0,
    deadzone: 14,
    joyRange: 70
};

/** The keyboard's Key objects, by name. */
type KeyRecord = Record<string, Phaser.Input.Keyboard.Key>;

/** Active virtual joystick pointer state. */
interface JoyState {
    id: number;
    baseX: number;
    baseY: number;
    x: number;
    y: number;
    moved: boolean;
    t: number;
}

/** A tap's target point (canvas pixels), used to slew the nose. */
interface AimPoint {
    x: number;
    y: number;
}

/** The input aggregator: aim slewing, RCS, the main engine spool and the fire/ping/friction edges. */
export class Controls {
    declare scene: CollisteroidsScene;
    declare keys: KeyRecord | null;
    declare joy: JoyState | null;          // active joystick pointer state
    declare aimRequest: AimPoint | null;   // {x, y} world point from tap
    declare mainHeld: boolean;
    declare fireQueued: boolean;
    declare pingQueued: boolean;
    declare friction: boolean;
    declare _padPingLatch: boolean;   // shared-pad PING edge tracker
    declare spool: number;
    // Edge latches. The first read of each one happens before its first write
    // (it reads as undefined, i.e. "not latched", exactly as in the original)
    // and every later read follows a write in the same block.
    declare _spLatched: boolean;
    declare _pLatched: boolean;
    declare _tLatched: boolean;

    constructor(scene: CollisteroidsScene) {
        this.scene = scene;
        this.keys = null;
        this.joy = null;          // active joystick pointer state
        this.aimRequest = null;   // {x, y} world point from tap
        this.mainHeld = false;
        this.fireQueued = false;
        this.pingQueued = false;
        this.friction = true;
        this._padPingLatch = false;
        this.spool = 0;
        try {
            let v = localStorage.getItem('collisteroidsFriction');
            if (v === null) v = localStorage.getItem('veinFriction'); // pre-rename save
            this.friction = (v || 'on') === 'on';
        } catch (e) {}

        let K = scene.input.keyboard;
        if (K) {
            this.keys = K.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,R,T') as Record<string, Phaser.Input.Keyboard.Key>;   // addKeys() builds exactly one Key per name in the string; the declaration only says `object`
            K.addCapture('W,A,S,D,Q,E,SHIFT,SPACE,P,T');
            // starting with SPACE held must not also queue a shot
            this._spLatched = this.keys.SPACE.isDown;
        }
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer) => this.onDown(p));
        scene.input.on('pointermove', (p: Phaser.Input.Pointer) => this.onMove(p));
        scene.input.on('pointerup', (p: Phaser.Input.Pointer) => this.onUp(p));

        this.wireDom();
        this.syncFrictionButton();
    }

    /** Wires the DOM engine/ping/friction buttons. */
    wireDom(): void {
        let engBtn = document.getElementById('btn-engine');
        let pingBtn = document.getElementById('btn-ping');
        let fricBtn = document.getElementById('btn-friction');
        let hold = (btn: HTMLElement | null, set: (v: boolean) => void): void => {
            if (!btn) return;
            let on = (e: Event): void => { e.preventDefault(); e.stopPropagation(); set(true); btn.classList.add('held'); };
            let off = (e: Event): void => { e.preventDefault(); e.stopPropagation(); set(false); btn.classList.remove('held'); };
            btn.addEventListener('pointerdown', on);
            btn.addEventListener('pointerup', off);
            btn.addEventListener('pointercancel', off);
            btn.addEventListener('pointerleave', off);
        };
        hold(engBtn, (v) => this.mainHeld = v);
        if (pingBtn) pingBtn.addEventListener('pointerdown', (e: Event): void => {
            e.preventDefault(); e.stopPropagation(); this.pingQueued = true;
        });
        if (fricBtn) fricBtn.addEventListener('pointerdown', (e: Event): void => {
            e.preventDefault(); e.stopPropagation();
            this.toggleFriction();
        });
    }

    /** Flips simulated friction, persists the choice and syncs the button. */
    toggleFriction(): void {
        this.friction = !this.friction;
        try { localStorage.setItem('collisteroidsFriction', this.friction ? 'on' : 'off'); } catch (e) {}
        this.syncFrictionButton();
    }

    /** Pushes the real friction state to the GRIP toggle (sv-embed v7). */
    syncFrictionButton(): void {
        // GRIP is a contract TOGGLE (sv-embed v7): push the real state so the
        // lit flag survives physical-keyboard T flips and the saved preference
        window.svPad?.setToggle?.('friction', this.friction);
    }

    /** A touch down claims the virtual joystick. */
    onDown(p: Phaser.Input.Pointer): void {
        let scene = this.scene;
        if (scene.gameState !== 'PLAYING') return;
        // the virtual joystick is a touch affordance; the mouse aims and fires
        if (!this.joy && p.wasTouch) {
            this.joy = {
                id: p.id, baseX: p.x, baseY: p.y, x: p.x, y: p.y,
                moved: false, t: performance.now()
            };
        }
    }

    /** The mouse is the crosshair; the joystick pointer tracks its drag. */
    onMove(p: Phaser.Input.Pointer): void {
        if (!p.wasTouch) {
            // the mouse IS the crosshair
            let scene = this.scene;
            scene.hasMouse = true;
            scene.crossX = p.x;
            scene.crossY = p.y;
        }
        if (!this.joy || p.id !== this.joy.id) return;
        this.joy.x = p.x; this.joy.y = p.y;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        if (Math.hypot(dx, dy) > TUNE_CTRL.deadzone) this.joy.moved = true;
    }

    /** Start/restart on release; a joystick tap becomes an aim request. */
    onUp(p: Phaser.Input.Pointer): void {
        let scene = this.scene;
        // start / restart happen on pointer-up, and consume the event, so the
        // click that begins a game can never also fire the gun
        if (scene.gameState === 'READY') { scene.startGame(); return; }
        if (scene.gameState === 'GAMEOVER') { scene.scene.restart({ wave: 1, score: 0, lives: 3, started: true }); return; }
        if (scene.gameState !== 'PLAYING') return;
        if (this.joy && p.id === this.joy.id) {
            let dt = performance.now() - this.joy.t;
            if (!this.joy.moved && dt < 250) this.aimRequest = { x: p.x, y: p.y };
            this.joy = null;
            this.hideJoystick();
            return;
        }
        this.maybeTapFire(p);
    }

    /** A mouse click queues fire; a touch tap slews to the target and auto-fires on alignment. */
    maybeTapFire(p: Phaser.Input.Pointer): void {
        let scene = this.scene;
        if (scene.gameState !== 'PLAYING') return;
        if (!p.wasTouch) {
            // mouse: the nose already tracks the crosshair, so a click fires
            this.fireQueued = true;
        } else {
            // touch tap: slew to the target and auto-fire on alignment
            this.aimRequest = { x: p.x, y: p.y };
        }
    }

    /** Positions the on-screen joystick base and knob. */
    showJoystick(): void {
        if (!this.joy || !this.joy.moved) { this.hideJoystick(); return; }
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        let outer = document.getElementById('game-outer');
        if (!base || !knob || !outer) return;
        let scale = outer.clientWidth / this.scene.W;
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

    /** The frame's input: keyboard edges, rotation slew, RCS, the main engine spool and the friction brake. */
    update(dt: number): void {
        let scene = this.scene;
        let ship = scene.ship;
        if (!ship || ship.destroyed) { this.hideJoystick(); return; }

        // keyboard edge events (fire / ping / friction toggle)
        if (this.keys) {
            if (this.keys.SPACE.isDown && !this._spLatched) { this.fireQueued = true; this._spLatched = true; }
            if (!this.keys.SPACE.isDown) this._spLatched = false;
            if (this.keys.R.isDown && !this._pLatched) { this.pingQueued = true; this._pLatched = true; }
            if (!this.keys.R.isDown) this._pLatched = false;
            if (this.keys.T.isDown && !this._tLatched) { this.toggleFriction(); this._tLatched = true; }
            if (!this.keys.T.isDown) this._tLatched = false;
        }

        // --- rotation ---
        let rotIn = 0;
        if (this.keys) {
            if (this.keys.Q.isDown) rotIn -= 1;
            if (this.keys.E.isDown) rotIn += 1;
        }
        // slew toward the crosshair / tap target (Q/E manual rotate overrides).
        // velocity servo: pick the angular velocity that can still stop inside
        // the remaining angle (av = sqrt(2·a·θ)), then accelerate/decelerate
        // toward it — converges without overshoot or oscillation
        let slewTarget = this.aimRequest;
        if (!slewTarget && !rotIn && !this.joy && scene.hasMouse) {
            slewTarget = { x: scene.crossX, y: scene.crossY }; // continuous mouse aim
        }
        let slewing = false;
        if (slewTarget && !rotIn) {
            let want = Math.atan2(slewTarget.y - ship.y, slewTarget.x - ship.x);
            let diff = want - ship.angle;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            if (this.aimRequest && Math.abs(diff) < 0.055) {
                this.fireQueued = true;      // touch tap: auto-fire on alignment
                this.aimRequest = null;
                slewTarget = null;
            } else if (Math.abs(diff) > 0.005) {
                const brakeA = TUNE_CTRL.rotAccel * 0.9;
                const avTarget = Math.sign(diff) * Math.min(TUNE_CTRL.maxRot, Math.sqrt(2 * brakeA * Math.abs(diff)));
                ship.av += Phaser.Math.Clamp(avTarget - ship.av, -TUNE_CTRL.rotAccel * dt, TUNE_CTRL.rotAccel * dt);
                slewing = true;
            } else {
                ship.av = 0;                 // aligned: hold heading
            }
        }
        if (!slewing) {
            if (rotIn) {
                if (this.aimRequest) this.aimRequest = null;
                ship.av += rotIn * TUNE_CTRL.rotAccel * dt;
                ship.av = Phaser.Math.Clamp(ship.av, -TUNE_CTRL.maxRot, TUNE_CTRL.maxRot);
            } else if (this.friction) {
                let brake = TUNE_CTRL.rotAccel * 0.7 * dt;
                if (Math.abs(ship.av) <= brake) ship.av = 0;
                else ship.av -= Math.sign(ship.av) * brake;
            }
        }
        scene.aimTarget = slewTarget;

        // --- translation: RCS ---
        let rcsX = 0, rcsY = 0; // screen space -1..1
        if (this.keys) {
            let kx = 0, ky = 0;
            if (this.keys.W.isDown) ky -= 1;
            if (this.keys.S.isDown) ky += 1;
            if (this.keys.A.isDown) kx -= 1;
            if (this.keys.D.isDown) kx += 1;
            if (kx || ky) {
                let len = Math.hypot(kx, ky);
                // keys are screen-relative: W is always screen-up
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
        // shared pad (docs/solar_system.md 11.1): joystick steers RCS
        const padW = window as unknown as { svPad?: { state(): { x: number; y: number; held(id: string): boolean } } };
        const pad = padW.svPad?.state?.() ?? null;
        if (pad && (Math.abs(pad.x) > 0.15 || Math.abs(pad.y) > 0.15)) {
            const pl = Math.hypot(pad.x, pad.y) || 1;
            rcsX = pad.x / pl; rcsY = pad.y / pl;
            this.showJoystick();
        }
        if (rcsX || rcsY) {
            ship.vx += rcsX * TUNE_CTRL.rcsAccel * dt;
            ship.vy += rcsY * TUNE_CTRL.rcsAccel * dt;
            if (Math.random() < 0.5 && scene.thrusterPuff) {
                scene.thrusterPuff(rcsX, rcsY);
            }
        } else if (this.friction && !this.mainThrusting()) {
            let sp = Math.hypot(ship.vx, ship.vy);
            if (sp > 2) {
                let brake = TUNE_CTRL.rcsAccel * dt;
                let f = Math.max(0, sp - brake) / sp;
                ship.vx *= f; ship.vy *= f;
            } else { ship.vx = 0; ship.vy = 0; }
        }

        // --- main engine with spool jerk ---
        const padHeld = (id: string): boolean => !!(pad && pad.held(id));
        let wantMain = this.mainHeld || (this.keys && this.keys.SHIFT.isDown) || padHeld('eng');
        const padPing = padHeld('ping');
        if (padPing && !this._padPingLatch) this.pingQueued = true;
        this._padPingLatch = padPing;
        // GRIP is the contract's TOGGLE button: its tap pulses the synthetic
        // T key exactly once (the keyboard edge above consumes it) — reading
        // padHeld('friction') here too used to toggle TWICE per tap (a no-op)
        let target = wantMain ? 1 : 0;
        let rate = target > this.spool ? TUNE_CTRL.spoolUp : TUNE_CTRL.spoolDown;
        this.spool += (target - this.spool) * Math.min(1, rate * dt);
        if (!Number.isFinite(this.spool)) this.spool = 0;   // NaN dt must not latch the spool (and the engine audio) open
        if (this.spool > 0.02) {
            let fx = Math.cos(ship.angle), fy = Math.sin(ship.angle);
            ship.vx += fx * TUNE_CTRL.mainAccel * this.spool * dt;
            ship.vy += fy * TUNE_CTRL.mainAccel * this.spool * dt;
            if (scene.mainFlame) scene.mainFlame(this.spool);
        }
    }

    /** True while the main engine is meaningfully lit. */
    mainThrusting(): boolean {
        return this.spool > 0.15;
    }

    consumeFire(): boolean { let f = this.fireQueued; this.fireQueued = false; return f; }
    consumePing(): boolean { let p = this.pingQueued; this.pingQueued = false; return p; }
}

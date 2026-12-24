/**
 * controls — rail steer + fire + ping on desktop, touch and the shared pad.
 * Produces: Controls — the per-frame steer/fire/ping/restart intent (sx, sy, the edge queues) and the DOM touch widgets.
 * Consumes: pointer/keyboard input, the DOM pad buttons and joystick, the svPad bridge, the STEER constants.
 */
// Desktop: pointer steers (reticle follows cursor), LMB fires; WASD/arrows
// steer with spring-return to center; SPACE fires.
// Touch: left virtual stick steers, FIRE button right (DOM, house style);
// portrait puts the canvas top and controls below (PD/Phix layout),
// landscape centers the canvas with controls on either side.
// Latching discipline lifted from Platinum Belt: the click that starts
// the game never also fires the gun.

/** Key map built from 'W,A,S,D,UP,DOWN,LEFT,RIGHT,SPACE,R'. */
type KeyMap = Record<string, Phaser.Input.Keyboard.Key>;

/** State of the virtual stick while one touch pointer owns it. */
interface Joy {
    id: number;
    ox: number;
    oy: number;
}

/** Wraps addKeys(): exactly one Key per name in the string (the declaration only says `object`). */
function addKeys(keyboard: Phaser.Input.Keyboard.KeyboardPlugin, keys: string): KeyMap {
    // the declaration returns `object`; one Key exists per name in the string
    return keyboard.addKeys(keys) as KeyMap;
}

export const STEER = {
    maxAngle: 0.14,      // max yaw/pitch (radians) — the rail's steer bounds
    rate: 2.6,           // keyboard steer speed (units/s)
    spring: 3.4,         // spring-return stiffness when no key held
    damp: 6.0            // steer velocity damping (feel: slightly heavy)
};

/** The input aggregator: pointer/touch/keyboard/pad steer, fire and ping edges. */
export class Controls {
    declare scene: Phaser.Scene;
    declare sx: number;
    declare sy: number;
    declare vx: number;
    declare vy: number;
    declare pointerActive: boolean;
    declare fireQueued: boolean;
    declare fireHeld: boolean;
    declare pingQueued: boolean;
    declare pingTapped: boolean;
    declare started: boolean;
    // Only created when the scene has a keyboard plugin; update() checks for it.
    declare keys: KeyMap | undefined;
    // Set by the constructor together with `keys`, so they exist whenever it does.
    declare _spLatch: boolean;
    declare _pLatch: boolean;
    // Undefined until the first key press / first R press: read as falsy until then.
    declare _kbActive: boolean | undefined;
    declare _rLatch: boolean | undefined;
    declare _joy: Joy | null;
    declare _padPingLatch: boolean;   // shared-pad PING edge tracker
    // Written at the end of every update(); the scene reads it right after.
    declare restartQueued: boolean;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.sx = 0; this.sy = 0;          // steer -1..1 (x = yaw, y = pitch)
        this.vx = 0; this.vy = 0;          // steer velocity (keyboard)
        this.pointerActive = false;
        this.fireQueued = false;
        this.fireHeld = false;
        this.pingQueued = false;
        this.pingTapped = false;
        this.started = false;

        // keyboard
        const K = scene.input.keyboard;
        if (K) {
            this.keys = addKeys(K, 'W,A,S,D,UP,DOWN,LEFT,RIGHT,SPACE,R');
            K.addCapture('W,A,S,D,UP,DOWN,LEFT,RIGHT,SPACE,R');
            this._spLatch = this.keys.SPACE.isDown;   // starting SPACE must not fire
            this._pLatch = this.keys.R.isDown;         // starting R must not ping (M8: ping is R)
        }

        // pointer steer (mouse): hover steers, click fires (PB house model)
        scene.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
            if (p.wasTouch) return;                   // touch goes through the stick
            this._updatePointer(p);
        });
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (p.wasTouch) return;
            this.fireHeld = true;
        });
        scene.input.on('pointerup', (): void => { this.fireHeld = false; });

        // DOM touch buttons
        this._wireDom();
    }

    /** Wires the DOM fire/ping buttons and the virtual stick to the input state. */
    _wireDom(): void {
        const fireBtn = document.getElementById('btn-fire');
        if (fireBtn) {
            const on = (e: PointerEvent): void => { e.preventDefault(); e.stopPropagation(); this.fireHeld = true; fireBtn.classList.add('held'); };
            const off = (e: PointerEvent): void => { e.preventDefault(); e.stopPropagation(); this.fireHeld = false; fireBtn.classList.remove('held'); };
            fireBtn.addEventListener('pointerdown', on);
            fireBtn.addEventListener('pointerup', off);
            fireBtn.addEventListener('pointercancel', off);
            fireBtn.addEventListener('pointerleave', off);
        }
        // ping button: edge-latched tap (a hold must not machine-gun pings)
        const pingBtn = document.getElementById('btn-ping');
        if (pingBtn) {
            pingBtn.addEventListener('pointerdown', (e: PointerEvent): void => {
                e.preventDefault(); e.stopPropagation();
                this.pingTapped = true;
            });
        }
        // virtual stick: left half of the canvas
        const scene = this.scene;
        this._joy = null;
        this._padPingLatch = false;
        const base = document.getElementById('joy-base');
        const knob = document.getElementById('joy-knob');
        scene.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
            if (!p.wasTouch || this._joy) return;
            this._joy = { id: p.id, ox: p.x, oy: p.y };
            if (base && knob) {
                base.style.display = 'block';
                knob.style.display = 'block';
                base.style.left = (p.x - 52) + 'px';
                base.style.top = (p.y - 52) + 'px';
                knob.style.left = (p.x - 21) + 'px';
                knob.style.top = (p.y - 21) + 'px';
            }
        });
        scene.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
            if (!this._joy || p.id !== this._joy.id || !p.wasTouch) return;
            let dx = p.x - this._joy.ox, dy = p.y - this._joy.oy;
            const R = 70;
            const d = Math.hypot(dx, dy);
            if (d > R) { dx = dx / d * R; dy = dy / d * R; }
            this.sx = dx / R;
            this.sy = -dy / R;                     // up on screen = pitch up
            if (knob) {
                knob.style.left = (this._joy.ox + dx - 21) + 'px';
                knob.style.top = (this._joy.oy + dy - 21) + 'px';
            }
        });
        const joyEnd = (p: Phaser.Input.Pointer | undefined): void => {
            if (!this._joy || (p && p.id !== this._joy.id)) return;
            this._joy = null;
        this._padPingLatch = false;
            this.sx = 0; this.sy = 0;
            if (base) base.style.display = 'none';
            if (knob) knob.style.display = 'none';
        };
        scene.input.on('pointerup', joyEnd);
        scene.input.on('pointercancel', joyEnd);
    }

    /** Maps the pointer to steer -1..1 with a small deadzone. */
    _updatePointer(p: Phaser.Input.Pointer): void {
        // map canvas 0..800 x 0..600 to steer -1..1 with a small deadzone
        const dz = 0.06;
        let nx = (p.x / 800) * 2 - 1;
        let ny = (p.y / 600) * 2 - 1;
        if (Math.abs(nx) < dz) nx = 0;
        if (Math.abs(ny) < dz) ny = 0;
        this.sx = nx;
        this.sy = -ny;
    }

    /** The frame's input: steer (pad/pointer/keyboard) and the fire/ping/restart edges. Returns this. */
    update(dt: number): Controls {
        // shared pad (docs/solar_system.md 11.1): joystick steers, buttons fire/ping
        const padW = window as unknown as { svPad?: { state(): { x: number; y: number; held(id: string): boolean } } };
        const pad = padW.svPad?.state?.() ?? null;
        const k = this.keys;
        if (k && !this._joy && (this.sx === 0 && this.sy === 0 || this._kbActive)) {
            // keyboard only takes over when keys have been used this session
            // (otherwise hovering mouse steering wins, PB-style)
            let ix = 0, iy = 0;
            if (k.A.isDown || k.LEFT.isDown) ix -= 1;
            if (k.D.isDown || k.RIGHT.isDown) ix += 1;
            if (k.W.isDown || k.UP.isDown) iy += 1;
            if (k.S.isDown || k.DOWN.isDown) iy -= 1;
            if (ix || iy) this._kbActive = true;     // keys grabbed the stick
            if (ix || iy) this._kbActive = true;     // keys grabbed the stick
            // spring-damper toward the input target (guarded by _kbActive)
            if (this._kbActive) {
                const tx = ix, ty = iy;
                this.vx += (tx - this.sx) * STEER.rate * 8 * dt;
                this.vy += (ty - this.sy) * STEER.rate * 8 * dt;
                this.vx *= Math.max(0, 1 - STEER.damp * dt);
                this.vy *= Math.max(0, 1 - STEER.damp * dt);
                this.sx += this.vx * dt;
                this.sy += this.vy * dt;
                if (Math.abs(this.sx) > 1) { this.sx = Math.sign(this.sx); this.vx = 0; }
                if (Math.abs(this.sy) > 1) { this.sy = Math.sign(this.sy); this.vy = 0; }
                // when no key held, spring back to center
                if (ix === 0) this.sx -= this.sx * Math.min(1, STEER.spring * dt);
                if (iy === 0) this.sy -= this.sy * Math.min(1, STEER.spring * dt);
            }
        }

        // shared-pad joystick steers while deflected (pointer-style)
        if (pad && (Math.abs(pad.x) > 0.12 || Math.abs(pad.y) > 0.12)) {
            this.sx = pad.x; this.sy = -pad.y;
        }

        // fire: SPACE (latched so the start press never fires) or held button
        let fire = false;
        if (k) {
            const sp = k.SPACE.isDown;
            if (sp && !this._spLatch) fire = true;
            this._spLatch = sp;
        }
        if (this.fireHeld) fire = true;
        if (pad && pad.held('fire')) fire = true;
        this.fireQueued = fire;

        // ping: R key edge or PING button tap (consumed by the scene each frame)
        // (M8: ping moved from P to R — R restarts only on WON/DEAD overlays,
        // where the ping gate never runs, so the two never collide)
        let ping = false;
        if (k) {
            const pd = k.R.isDown;
            if (pd && !this._pLatch) ping = true;
            this._pLatch = pd;
        }
        if (this.pingTapped) { ping = true; this.pingTapped = false; }
        const padPing = !!pad && pad.held('ping');
        if (padPing && !this._padPingLatch) ping = true;
        this._padPingLatch = padPing;
        this.pingQueued = ping;

        // restart (game over only): R edge
        let restart = false;
        if (k) {
            const rd = k.R.isDown;
            if (rd && !this._rLatch) restart = true;
            this._rLatch = rd;
        }
        this.restartQueued = restart;
        return this;
    }
}

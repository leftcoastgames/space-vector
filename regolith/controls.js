// Regolith - Controls Module
// Desktop: WASD = screen-relative RCS maneuvering thrusters (W is always
// screen-up), Q/E rotate, SHIFT main engine, R restart, SPACE advance menus.
// No mouse in gameplay: pointer taps only advance menus (launch / continue).
// Touch: drag anywhere on the canvas = virtual joystick driving screen-space
// RCS; ENG button = main engine; rotate buttons = Q/E. Same affordances as
// Platinum Belt.
import { VIEW_W } from './terrain.js';
const TUNE_CTRL = {
    deadzone: 14, // px of joystick travel before it engages
    joyRange: 70 // px of travel for full deflection
};
export class Controls {
    constructor(scene) {
        this.scene = scene;
        this.keys = null;
        this.joy = null; // active joystick pointer state
        this.onAdvance = null; // menu tap-through (set by the scene)
        this.engHeld = false; // ENG touch button
        this.rotLeftHeld = false; // rotate-left touch button
        this.rotRightHeld = false; // rotate-right touch button
        this.jetTouch = false; // DRILL long-press holds jettison (§6.5)
        this.drillEnabled = true; // DRILL tap toggles auto-drill
        // rotation auto-stabilization (PB's "simulated friction", rotation
        // half only): brakes angular velocity with attitude authority once
        // the rotate keys are released. Defaults on, persisted, T toggles.
        this.stab = true;
        try {
            this.stab = (localStorage.getItem('regolithStab') || 'on') === 'on';
        }
        catch (e) { }
        let K = scene.input.keyboard;
        if (K) {
            // as KeySet: addKeys() is typed to return `object`; every name of the string becomes a Key
            this.keys = K.addKeys('W,A,S,D,Q,E,SHIFT,SPACE,T,J');
            K.addCapture('W,A,S,D,Q,E,SHIFT,SPACE,T,J');
            K.on('keydown-T', () => this.toggleStab());
            K.on('keydown-R', () => { if (this.scene.tryPing)
                this.scene.tryPing(); });
        }
        scene.input.on('pointerdown', (p) => this.onDown(p));
        scene.input.on('pointermove', (p) => this.onMove(p));
        scene.input.on('pointerup', (p) => this.onUp(p));
        this.wireDom();
    }
    wireDom() {
        let hold = (btn, set) => {
            if (!btn)
                return;
            let on = (e) => { e.preventDefault(); e.stopPropagation(); set(true); btn.classList.add('held'); };
            let off = (e) => { e.preventDefault(); e.stopPropagation(); set(false); btn.classList.remove('held'); };
            btn.addEventListener('pointerdown', on);
            btn.addEventListener('pointerup', off);
            btn.addEventListener('pointercancel', off);
            btn.addEventListener('pointerleave', off);
        };
        hold(document.getElementById('btn-engine'), (v) => this.engHeld = v);
        hold(document.getElementById('btn-rot-left'), (v) => this.rotLeftHeld = v);
        hold(document.getElementById('btn-rot-right'), (v) => this.rotRightHeld = v);
        let stabBtn = document.getElementById('btn-stab');
        if (stabBtn)
            stabBtn.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.toggleStab();
            });
        this.syncStabButton();
        // DRILL button (§6.5): tap toggles auto-drill, long-press (>=600ms)
        // holds jettison -- "jettison on long-press of DRILL". Keyboard
        // players need neither: the drill engages on its own and J jettisons.
        const drillBtn = document.getElementById('btn-drill');
        if (drillBtn) {
            let t0 = 0, longFired = false;
            drillBtn.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                t0 = performance.now();
                longFired = false;
                this.drillLongTimer = setTimeout(() => { longFired = true; this.jetTouch = true; }, 600);
            });
            const drillUp = () => {
                if (this.drillLongTimer) {
                    clearTimeout(this.drillLongTimer);
                    this.drillLongTimer = null;
                }
                if (t0 && !longFired) {
                    this.drillEnabled = !this.drillEnabled;
                    this.syncDrillButton();
                }
                this.jetTouch = false;
                t0 = 0;
            };
            drillBtn.addEventListener('pointerup', drillUp);
            drillBtn.addEventListener('pointerleave', drillUp);
        }
        this.syncDrillButton();
    }
    toggleStab() {
        this.stab = !this.stab;
        try {
            localStorage.setItem('regolithStab', this.stab ? 'on' : 'off');
        }
        catch (e) { }
        this.syncStabButton();
    }
    syncStabButton() {
        let btn = document.getElementById('btn-stab');
        if (btn) {
            btn.textContent = 'STAB: ' + (this.stab ? 'ON' : 'OFF');
            btn.classList.toggle('off', !this.stab);
        }
    }
    syncDrillButton() {
        const btn = document.getElementById('btn-drill');
        if (btn) {
            btn.textContent = 'DRILL: ' + (this.drillEnabled ? 'ON' : 'OFF');
            btn.classList.toggle('off', !this.drillEnabled);
        }
    }
    onDown(p) {
        if (this.scene.gameState !== 'PLAYING')
            return;
        // the virtual joystick is a touch affordance
        if (!this.joy && p.wasTouch) {
            this.joy = {
                id: p.id, baseX: p.x, baseY: p.y, x: p.x, y: p.y,
                moved: false, t: performance.now()
            };
        }
    }
    onMove(p) {
        if (!this.joy || p.id !== this.joy.id)
            return;
        this.joy.x = p.x;
        this.joy.y = p.y;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        if (Math.hypot(dx, dy) > TUNE_CTRL.deadzone)
            this.joy.moved = true;
    }
    onUp(p) {
        let scene = this.scene;
        // menu advance happens on pointer-up and consumes the event, so the
        // tap that launches a sortie can never also flick the joystick
        if (scene.gameState !== 'PLAYING') {
            if (this.onAdvance)
                this.onAdvance();
            return;
        }
        if (this.joy && p.id === this.joy.id) {
            this.joy = null;
            this.hideJoystick();
        }
    }
    // Read inputs. Called once per frame by the lander.
    // rot: -1|0|1, thrust: 0|1, rcsX/rcsY: normalized screen-space direction.
    sample() {
        let rot = 0;
        if (this.keys) {
            if (this.keys.Q.isDown)
                rot -= 1;
            if (this.keys.E.isDown)
                rot += 1;
        }
        if (this.rotLeftHeld)
            rot -= 1;
        if (this.rotRightHeld)
            rot += 1;
        let thrust = ((this.keys && this.keys.SHIFT.isDown) || this.engHeld) ? 1 : 0;
        let rcsX = 0, rcsY = 0; // screen space -1..1
        if (this.keys) {
            let kx = 0, ky = 0;
            if (this.keys.W.isDown)
                ky -= 1;
            if (this.keys.S.isDown)
                ky += 1;
            if (this.keys.A.isDown)
                kx -= 1;
            if (this.keys.D.isDown)
                kx += 1;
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
        return { rot, thrust, rcsX, rcsY, jet: !!(this.jetTouch || (this.keys && this.keys.J && this.keys.J.isDown)) };
    }
    showJoystick() {
        if (!this.joy || !this.joy.moved) {
            this.hideJoystick();
            return;
        }
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        let outer = document.getElementById('game-outer');
        if (!base || !knob || !outer)
            return;
        let scale = outer.clientWidth / VIEW_W;
        let dx = this.joy.x - this.joy.baseX, dy = this.joy.y - this.joy.baseY;
        let len = Math.hypot(dx, dy);
        if (len > TUNE_CTRL.joyRange) {
            dx = dx / len * TUNE_CTRL.joyRange;
            dy = dy / len * TUNE_CTRL.joyRange;
        }
        base.style.display = 'block';
        knob.style.display = 'block';
        base.style.left = (this.joy.baseX * scale - 52) + 'px';
        base.style.top = (this.joy.baseY * scale - 52) + 'px';
        knob.style.left = (this.joy.baseX * scale + dx * scale - 21) + 'px';
        knob.style.top = (this.joy.baseY * scale + dy * scale - 21) + 'px';
    }
    hideJoystick() {
        let base = document.getElementById('joy-base');
        let knob = document.getElementById('joy-knob');
        if (base)
            base.style.display = 'none';
        if (knob)
            knob.style.display = 'none';
    }
}

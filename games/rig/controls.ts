/**
 * controls — throttle, lanes and shifts from the keyboard (the shared pad dispatches the same keys).
 * Produces: Controls — the per-frame run input (the throttle hold, the shift direction, the lane edges, the restart), with the boot keys latched.
 * Consumes: the scene's keyboard plugin — sv-embed's buttons and joystick dispatch real keydown/keyup pairs into it.
 */

/** The keys RIG reads: SPACE throttle, W/S/A/D + UP/DOWN lanes, LEFT/RIGHT shifts, R restart. */
const KEYSET = 'W,S,A,D,UP,DOWN,LEFT,RIGHT,SPACE,R';

/** One keyboard state per name (addKeys returns `object`; the cast restores the Key shape). */
type KeyMap = Record<string, Phaser.Input.Keyboard.Key>;

/** Wraps addKeys(): exactly one Key exists per name in the string. */
function addKeys(keyboard: Phaser.Input.Keyboard.KeyboardPlugin, keys: string): KeyMap {
    // the declaration returns `object`; the cast restores the one-Key-per-name shape
    return keyboard.addKeys(keys) as KeyMap;
}

/** The input aggregator: the throttle hold, the lane edges, the shift direction and the restart edge. */
export class Controls {
    declare scene: Phaser.Scene;
    declare keys: KeyMap | undefined;
    declare _spaceLatch: boolean;
    declare _prev: { up: boolean; down: boolean; left: boolean; right: boolean };

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        const K = scene.input.keyboard;
        if (K) {
            this.keys = addKeys(K, KEYSET);
            K.addCapture(KEYSET);
            this._spaceLatch = this.keys.SPACE.isDown;   // the starting key must not slam the throttle
            this._prev = { up: false, down: false, left: false, right: false };
        }
    }

    /** Reads one run input: the throttle hold (latched at boot), the lane and shift edges, R as the restart edge. */
    update(): { throttle: boolean; shift: number; laneUp: boolean; laneDown: boolean; restart: boolean } {
        let throttle = false;
        let shift = 0;
        let laneUp = false;
        let laneDown = false;
        let restart = false;
        const k = this.keys;
        if (k) {
            throttle = k.SPACE.isDown;
            if (this._spaceLatch && !throttle) this._spaceLatch = false;
            if (this._spaceLatch) throttle = false;
            const up = k.UP.isDown || k.W.isDown;
            const down = k.DOWN.isDown || k.S.isDown;
            const left = k.LEFT.isDown || k.A.isDown;
            const right = k.RIGHT.isDown || k.D.isDown;
            laneUp = up && !this._prev.up;
            laneDown = down && !this._prev.down;
            if (left && !this._prev.left) shift -= 1;
            if (right && !this._prev.right) shift += 1;
            restart = k.R.isDown;
            this._prev = { up, down, left, right };
        }
        return { throttle, shift, laneUp, laneDown, restart };
    }
}

/**
 * controls — steer and tuck from the keyboard (the shared pad dispatches the same keys).
 * Produces: Controls — the per-frame InputFrame plus the restart edge, with the boot keys latched off (the house discipline).
 * Consumes: the scene's keyboard plugin — sv-embed's buttons and joystick dispatch real keydown/keyup pairs into it.
 */

/** The keys Schuss reads: A/LEFT and D/RIGHT steer, S/DOWN tucks, R restarts. */
const KEYSET = 'A,D,S,LEFT,RIGHT,DOWN,R';

/** One keyboard state per name (addKeys returns `object`; the cast restores the Key shape). */
type KeyMap = Record<string, Phaser.Input.Keyboard.Key>;

/** Wraps addKeys(): exactly one Key exists per name in the string. */
function addKeys(keyboard: Phaser.Input.Keyboard.KeyboardPlugin, keys: string): KeyMap {
    // the declaration returns `object`; the cast restores the one-Key-per-name shape
    return keyboard.addKeys(keys) as KeyMap;
}

/** The input aggregator: the steer/tuck frame and the restart edge, keyboard-shaped. */
export class Controls {
    declare scene: Phaser.Scene;
    declare keys: KeyMap | undefined;
    declare _downLatch: boolean;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        const K = scene.input.keyboard;
        if (K) {
            this.keys = addKeys(K, KEYSET);
            K.addCapture(KEYSET);
            this._downLatch = this.keys.DOWN.isDown;   // the starting key must not tuck
        }
    }

    /** Reads one input frame: steer from the arrows and A/D, tuck from DOWN/S (latched at boot), R as the restart edge. */
    update(): { steer: number; tuck: boolean; restart: boolean } {
        let steer = 0;
        let tuck = false;
        let restart = false;
        const k = this.keys;
        if (k) {
            if (k.LEFT.isDown || k.A.isDown) steer -= 1;
            if (k.RIGHT.isDown || k.D.isDown) steer += 1;
            tuck = k.DOWN.isDown || k.S.isDown;
            if (this._downLatch && !tuck) this._downLatch = false;
            if (this._downLatch) tuck = false;
            restart = k.R.isDown;
        }
        return { steer, tuck, restart };
    }
}

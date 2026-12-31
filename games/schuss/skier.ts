/**
 * skier — the paper-doll: the skier's stick figure, posed by the sim.
 * Produces: drawSkier() — the only renderer of the one living thing on the mountain (carve lean, tuck crouch, wipe scatter).
 * Consumes: a Phaser Graphics canvas and the pose inputs (steer, tuck, wipe progress) — the doll reads no game state.
 */

const INK = 0x1c2733;   // the doll's line color: dark ink on the white slope

/** Draws the skier at screen (px, py): lean by the steer, crouch by the tuck, a line scatter when wiping. */
export function drawSkier(
    g: Phaser.GameObjects.Graphics, px: number, py: number, ppm: number,
    steer: number, tuck: boolean, wiping: boolean, wipeT: number,
): void {
    g.lineStyle(3, INK, 1);
    if (wiping) {
        drawWipe(g, px, py, Math.min(1, wipeT * 1.4));
        return;
    }
    const lean = steer * 7 * (ppm / 7);      // px: the carve leans the whole doll
    const crouch = tuck ? 4 : 0;             // px: the tuck folds the body
    const legSpan = 5;
    // the skis: two short parallels, angled with the lean
    g.lineStyle(3, INK, 1);
    g.lineBetween(px - legSpan + lean * 0.4, py + 10, px + legSpan + lean * 0.4, py + 10);
    g.lineBetween(px - legSpan - lean * 0.2, py + 8, px + legSpan - lean * 0.2, py + 8);
    // the legs: from the skis up to the hips
    g.lineBetween(px - legSpan + lean * 0.4, py + 10, px - 1 + lean * 0.5, py + 4 - crouch);
    g.lineBetween(px + legSpan + lean * 0.4, py + 10, px + 1 + lean * 0.5, py + 4 - crouch);
    // the body: hips to shoulders, leaning
    const shoulderY = py - 8 - crouch;
    g.lineBetween(px + lean * 0.5, py + 4 - crouch, px + lean, shoulderY);
    // the arms: one pole line trailing, one forward
    g.lineBetween(px + lean, shoulderY + 2, px + lean + 7, shoulderY + 7);
    g.lineBetween(px + lean, shoulderY + 2, px + lean - 6, shoulderY + 6);
    // the head
    g.strokeCircle(px + lean * 1.1, shoulderY - 4, 3.4);
}

/** The wipe pose: the doll's lines scattered by the tumble progress (t 0..1). */
function drawWipe(g: Phaser.GameObjects.Graphics, px: number, py: number, t: number): void {
    const scatter = 4 + t * 26;
    const spin = t * 5;
    // skis flung wide
    g.lineBetween(px - scatter, py + 8 - t * 6, px - scatter + 12, py + 12 - t * 6);
    g.lineBetween(px + scatter, py + 10, px + scatter - 12, py + 14);
    // the body, tumbling: one rotated segment plus the head flying off
    const bx = px + Math.cos(spin) * scatter * 0.5;
    const by = py + 2 - t * 14;
    g.lineBetween(bx - 5, by + 4, bx + 5, by - 4);
    g.strokeCircle(px + Math.sin(spin * 1.3) * scatter * 0.7, py - 6 - t * 10, 3.4);
    // the pole
    g.lineBetween(px + scatter * 0.8, py - 2, px + scatter * 0.8 + 8, py + 4);
}

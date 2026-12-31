/**
 * car — the chrome wireframe dragster and its paper-doll driver, posed by the run.
 * Produces: drawCar() — the side-on render (body, wheels, the driver silhouette) with the wobble and the lane tween.
 * Consumes: a Phaser Graphics canvas and the pose inputs — the car reads no game state.
 */

const CHROME = 0x00e5ff;   // the wireframe: cyan chrome on the indigo night
const DOLL = 0xff2d95;     // the driver: the one living thing, hot pink

/** Draws the car at screen (px, py): lane position baked into py by the caller, wobble shakes it, lean lifts the nose with mph. */
export function drawCar(
    g: Phaser.GameObjects.Graphics, px: number, py: number,
    throttle: boolean, wobbleT: number, blown: boolean,
): void {
    const shake = wobbleT > 0 ? Math.sin(wobbleT * 60) * 3 : 0;
    const x = px + shake;
    const y = py;
    const nose = throttle ? -2 : 0;                       // the nose lifts under power
    g.lineStyle(2, blown ? 0x552244 : CHROME, 1);
    // the body: a long wedge — nose at the right (the car runs right)
    const bodyQ = [
        { x: x - 46, y: y + 6 },
        { x: x - 46, y: y - 4 },
        { x: x + 10, y: y - 12 + nose },
        { x: x + 44, y: y - 8 + nose },
        { x: x + 44, y: y + 4 },
    ] as unknown as Phaser.Math.Vector2[];   // strokePoints wants Vector2s; the plain points are shape-compatible
    g.strokePoints(bodyQ, true);
    // the roll cage and the canopy
    g.lineBetween(x - 22, y - 4, x - 14, y - 20 + nose);
    g.lineBetween(x - 14, y - 20 + nose, x + 2, y - 18 + nose);
    g.lineBetween(x + 2, y - 18 + nose, x + 10, y - 12 + nose);
    // the driver: the paper-doll silhouette in the canopy (head + shoulder line)
    g.lineStyle(2, DOLL, 1);
    g.strokeCircle(x - 10, y - 15 + nose, 3.2);
    g.lineBetween(x - 10, y - 12 + nose, x - 4, y - 6 + nose);
    // the wheels: two big slicks
    g.lineStyle(3, CHROME, 1);
    g.strokeCircle(x - 34, y + 10, 9);
    g.strokeCircle(x + 30, y + 8, 7);
    g.lineStyle(1, CHROME, 0.6);
    g.strokeCircle(x - 34, y + 10, 4);
    g.strokeCircle(x + 30, y + 8, 3);
    // the wing
    g.lineBetween(x - 44, y - 14, x - 28, y - 14);
    g.lineBetween(x - 36, y - 14, x - 36, y - 6);
}

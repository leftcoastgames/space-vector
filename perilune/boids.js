// PeriLune - Boids Flock Module (screen space)
// Birds seek formation slots with real acceleration and drag, so the classic
// Galaga "breathing" emerges for free: overshoot out (exhale), overshoot in
// (inhale). The whole formation anchor also sways slowly.
import { Bird } from './enemies.js';
/** The bird formation: fixed slots, a swaying anchor and a packing factor that follows the terrain. */
export class Flock {
    constructor(scene, n) {
        this.scene = scene;
        this.birds = [];
        this.n = n;
        // V formations across the top: leader front-center, arms staggering
        // back-left and back-right; deeper ranks stack another V behind.
        // Slots store their V origin + offset so the formation can compress.
        this.slots = [];
        const ARM = 5; // slots per arm per V
        const vs = Math.ceil(n / (ARM * 2));
        this.vs = vs;
        for (let v = 0; v < vs; v++) {
            const vx = scene.W / 2 + (v % 2 ? 70 : -70);
            const vy = 60 + v * 170;
            const count = Math.min(ARM * 2, n - v * ARM * 2);
            for (let j = 0; j < count; j++) {
                let dx = 0, dy = 0;
                if (j !== 0) {
                    const k = Math.ceil(j / 2);
                    const side = j % 2 === 1 ? 1 : -1;
                    dx = side * k * 42;
                    dy = (k - 1) * 26;
                }
                this.slots.push({ vx, vy, dx, dy });
            }
        }
    }
    /** Slow sway of the whole formation. */
    anchor(t) {
        return { x: Math.sin(t * 0.45) * 16, y: Math.sin(t * 0.3 + 2) * 7 };
    }
    slotFor(i, t) {
        let s = this.slots[i % this.slots.length];
        let a = this.anchor(t);
        const c = this.compress || 1; // formation packing factor
        const xs = 0.6 + 0.4 * c; // arms pull in as we pack
        return {
            x: s.vx + s.dx * xs + a.x,
            y: 60 + (s.vy + s.dy - 60) * c // whole span scales about the leader row
        };
    }
    addBird(slotIndex, side) {
        this.birds.push(new Bird(this.scene, this, slotIndex, side));
    }
    update(dt, t) {
        // Minimum ground clearance: find the highest visible terrain; if the
        // sky can't fit the formation's natural depth, compress the boids'
        // distances from each other (smoothly) so they fit above it
        const scene = this.scene;
        let crestY = 470;
        for (let sx = 0; sx <= scene.W; sx += 32) {
            const wx = scene.camX + sx;
            if (scene.road.valid(wx)) {
                const y = scene.road.surfaceY(wx);
                if (y < crestY)
                    crestY = y;
            }
        }
        const avail = Math.max(40, (crestY - 55) - 60); // usable sky depth below the leader row
        const extent = (this.vs - 1) * 170 + 104; // natural formation span from the leader row
        const want = extent <= avail ? 1 : Math.min(1, avail / extent);
        this.compress = (this.compress || 1) + (want - (this.compress || 1)) * Math.min(1, 3 * dt);
        for (let b of this.birds)
            b.update(dt, t);
        this.birds = this.birds.filter(b => !b.dead && !b.gone);
    }
    /** Birds currently holding a formation slot (the ones allowed to start a dive). */
    stationed() {
        return this.birds.filter(b => b.state === 'station');
    }
    render(g, t) {
        for (let b of this.birds)
            b.render(g, t);
    }
}

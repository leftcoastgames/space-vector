/**
 * effects — the visual dressing around the core loop.
 * Produces: PhixSwarm (the particle cloud trailing a Phix) and Shockwave (the expanding ring + burst).
 * Consumes: the Phaser scene's graphics, tweens and particle emitters.
 */

/** One point of the cloud that trails a Phix. */
interface SwarmParticle {
    x: number;
    y: number;
    vx: number;
    vy: number;
}

/** The particle cloud that trails a Phix, kept inside its pulsing circle. */
export class PhixSwarm {
    declare scene: Phaser.Scene;
    declare graphics: Phaser.GameObjects.Graphics;
    declare particles: SwarmParticle[];
    declare count: number;

    constructor(scene: Phaser.Scene, count: number) {
        this.scene = scene;
        this.graphics = scene.add.graphics();
        this.graphics.setDepth(10);
        this.graphics.setBlendMode(Phaser.BlendModes.ADD);
        this.particles = [];
        this.count = count;

        for (let i = 0; i < count; i++) {
            this.particles.push({
                x: 400, y: 300,
                vx: Math.random() * 2 - 1,
                vy: Math.random() * 2 - 1
            });
        }
    }

    /** Keeps the particles inside the circle at (cx, cy) and drags them with the Phix. */
    update(cx: number, cy: number, r: number, boxVx: number, boxVy: number, dt: number): void {
        this.graphics.clear();
        this.graphics.fillStyle(0xff4400, 0.6);

        let p = this.particles;
        let n = p.length;
        let frame = Math.min(dt * 60, 2);

        let moveX = boxVx * dt;
        let moveY = boxVy * dt;
        let r2 = r * r;

        for (let i = 0; i < n; i++) {
            let b = p[i];
            b.x += moveX;
            b.y += moveY;

            b.vx += (Math.random() - 0.5) * 1.0 * frame;
            b.vy += (Math.random() - 0.5) * 1.0 * frame;

            b.vx *= Math.pow(0.92, frame);
            b.vy *= Math.pow(0.92, frame);

            let sp2 = b.vx * b.vx + b.vy * b.vy;
            if (sp2 > 16) {
                let scale = 4 / Math.sqrt(sp2);
                b.vx *= scale;
                b.vy *= scale;
            }

            b.x += b.vx * frame;
            b.y += b.vy * frame;

            let dx = b.x - cx;
            let dy = b.y - cy;
            let dist2 = dx * dx + dy * dy;

            if (dist2 > r2) {
                let dist = Math.sqrt(dist2) || 0.1;
                b.x = cx + (dx / dist) * r;
                b.y = cy + (dy / dist) * r;

                let nx = dx / dist;
                let ny = dy / dist;
                let dot = b.vx * nx + b.vy * ny;
                b.vx -= 2 * dot * nx;
                b.vy -= 2 * dot * ny;
                b.vx *= 0.8;
                b.vy *= 0.8;
            }

            this.graphics.fillPoint(Math.floor(b.x), Math.floor(b.y), 2);
        }
    }
}

/** A one-shot impact: an expanding ring tween plus an additive particle burst. */
export class Shockwave {
    declare graphics: Phaser.GameObjects.Graphics;

    constructor(scene: Phaser.Scene, x: number, y: number, color: number) {
        this.graphics = scene.add.graphics();
        this.graphics.lineStyle(4, color, 1);
        this.graphics.strokeCircle(0, 0, 10);
        this.graphics.setPosition(x, y);
        this.graphics.setBlendMode(Phaser.BlendModes.ADD);

        scene.tweens.add({
            targets: this.graphics,
            scale: 15,
            alpha: 0,
            duration: 800,
            ease: 'Quad.out',
            onComplete: () => this.graphics.destroy()
        });

        let emitter = scene.add.particles(x, y, 'particle', {
            speed: { min: 200, max: 500 },
            angle: { min: 0, max: 360 },
            lifespan: 800,
            scale: { start: 1.5, end: 0 },
            tint: [color, 0xffffff],
            blendMode: 'ADD',
            quantity: 50,
            emitting: false
        });
        emitter.explode(50);
        scene.time.delayedCall(1000, () => emitter.destroy());
    }
}

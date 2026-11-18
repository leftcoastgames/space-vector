// Point Defense - Twinkle Effects Module
const W = 800;
const GROUND_Y = 560;
const SKY_H = 200;
const LANE = GROUND_Y - 4;

function mkTwinkle(min, max) {
    return {
        phase: Math.random() * Math.PI * 2,
        speed: 1.5 + Math.random() * 3.5,
        min: min,
        max: max
    };
}

export class TwinkleFX {
    constructor(scene) {
        this.scene = scene;
        this.stars = [];
        this.buildings = [];
        this.vehicles = [];
        this.markers = [];

        this.starG = scene.add.graphics().setDepth(-10);
        this.trafficG = scene.add.graphics().setDepth(1);
        this.windowG = scene.add.graphics().setDepth(3);
        this.markerG = scene.add.graphics().setDepth(50);

        this.trafficTimer = 0.4 + Math.random();
    }

    twinkle(t, p) {
        return p.min + (p.max - p.min) * (0.5 + 0.5 * Math.sin(t * p.speed + p.phase));
    }

    createStars(count) {
        this.stars = [];
        let colors = [0xffffff, 0xffffff, 0xffffff, 0xaaffff, 0xffffcc];
        for (let i = 0; i < count; i++) {
            this.stars.push({
                x: Math.floor(4 + Math.random() * (W - 8)),
                y: Math.floor(4 + Math.random() * (SKY_H - 8)),
                size: Math.random() < 0.15 ? 2 : 1,
                color: colors[Math.floor(Math.random() * colors.length)],
                tp: mkTwinkle(0.15, 1.0)
            });
        }
    }

    createWindows(buildings) {
        this.buildings = buildings;
    }

    spawnTraffic() {
        let spots = this.scene.buildings.filter(b => b.alive).map(b => b.x);
        spots.push(0, 1);
        let resolve = (i) => spots[i] === 0 ? -12 : (spots[i] === 1 ? W + 12 : spots[i]);

        let oi = Math.floor(Math.random() * spots.length);
        let di = Math.floor(Math.random() * spots.length);
        if (di === oi) di = (di + 1) % spots.length;

        let ox = resolve(oi);
        let dx = resolve(di);
        let dir = dx > ox ? 1 : -1;

        this.vehicles.push({
            x: ox, y: LANE, dir: dir,
            speed: 35 + Math.random() * 45,
            destX: dx,
            color: Math.random() < 0.6 ? 0xffffff : 0x66ffff,
            tp: mkTwinkle(0.5, 1.0)
        });
    }

    spawnTargetMarker(x, y, missile) {
        this.markers.push({ x: x, y: y, missile: missile, tp: mkTwinkle(0.5, 1.0) });
    }

    update(time, dt) {
        let t = time / 1000;

        this.starG.clear();
        for (let s of this.stars) {
            this.starG.fillStyle(s.color, this.twinkle(t, s.tp));
            this.starG.fillRect(s.x, s.y, s.size, s.size);
        }

        this.windowG.clear();
        for (let b of this.scene.buildings) {
            if (!b.alive) continue;
            for (let w of b.windows) {
                if (!w.lit) continue;
                this.windowG.fillStyle(0xffee88, this.twinkle(t, w.tp));
                this.windowG.fillRect(w.x, w.y, 2, 2);
            }
        }

        if (this.scene.gameState === 'PLAYING') {
            this.trafficTimer -= dt;
            if (this.trafficTimer <= 0) {
                this.spawnTraffic();
                this.trafficTimer = 0.75 + Math.random() * 1.25;
            }
        }
        
        // Clean up traffic caught in explosions
        for (let ex of this.scene.explosions) {
            let r = ex.radius();
            if (r < 1) continue;
            this.vehicles = this.vehicles.filter(v => Math.hypot(v.x - ex.x, v.y - ex.y) > r);
        }
        
        for (let v of this.vehicles) v.x += v.dir * v.speed * dt;
        this.vehicles = this.vehicles.filter(v => v.dir > 0 ? v.x < v.destX : v.x > v.destX);

        this.trafficG.clear();
        for (let v of this.vehicles) {
            this.trafficG.fillStyle(v.color, this.twinkle(t, v.tp));
            this.trafficG.fillRect(Math.floor(v.x) - 2, v.y, 4, 3);
        }

        this.markers = this.markers.filter(m => !m.missile.dead);
        this.markerG.clear();
        for (let m of this.markers) {
            let a = this.twinkle(t, m.tp);
            this.markerG.fillStyle(0x00ffff, a);
            this.markerG.fillRect(m.x - 9, m.y - 1, 5, 2);
            this.markerG.fillRect(m.x + 4, m.y - 1, 5, 2);
            this.markerG.fillRect(m.x - 1, m.y - 9, 2, 5);
            this.markerG.fillRect(m.x - 1, m.y + 4, 2, 5);
            this.markerG.fillRect(m.x - 1, m.y - 1, 2, 2);
        }
    }
}

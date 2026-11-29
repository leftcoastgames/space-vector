// Solar System hub — the Phaser scene that runs the world: flight, docking,
// the fast-travel autopilot, the radar ping, the ESC menu, ghosts, the
// minimap and the simple-list fallback. All physics lives in system.ts
// (pure); this file is orchestration + DOM glue.

import {
    BODIES, TUNE, type Autopilot, type BodyDef, bodyById, bodyPos, bodyVel,
    dockAssist, spawnPoint, soiAt, stepShip, autopilotStep, type InputFrame, type ShipState,
} from './system.js';
import {
    drawBody, drawGravityWell, drawMinimapDOM, drawOrbits, drawPing, drawShip,
    drawStarfield, drawSun, drawTrail, makeLabels,
} from './render.js';
import { HubInput } from './input.js';
import { HubSound } from './sound.js';
import { SHIP_COLORS, nameAt } from './names.js';
import type { DebugState } from './page.js';

/** A synthetic ship (?ghosts=N): flies the same autopilot code path. */
interface Ghost {
    ship: ShipState;
    ap: Autopilot;
    name: string;
    color: string;
    idleT: number;
    trail: Array<{ x: number; y: number }>;
    trailT: number;
}

/** The radar ping sweep. */
interface Ping {
    active: boolean;
    x: number;
    y: number;
    r: number;
}

function makeGhost(i: number, t: number): Ghost {
    const b = BODIES[i % BODIES.length];
    const p = bodyPos(b, t);
    const v = bodyVel(b, t);
    const off = 260 + (i % 5) * 120;
    const ship: ShipState = {
        x: p.x + off, y: p.y + (i % 3 - 1) * 180,
        vx: v.x, vy: v.y, angle: 0, av: 0, spool: 0, idleT: 0,
    };
    const target = BODIES[(i + 3) % BODIES.length];
    return {
        ship,
        ap: { targetId: target.id, active: true, replanT: 0, dist: 0, eta: 1 },
        name: nameAt(i),
        color: SHIP_COLORS[i % SHIP_COLORS.length],
        idleT: 0,
        trail: [],
        trailT: 0,
    };
}

class HubScene extends Phaser.Scene {
    declare input2: HubInput;
    declare snd: HubSound;
    declare ship: ShipState;
    declare ap: Autopilot | null;
    declare friction: boolean;
    declare dockedTo: string | null;
    declare dockOffset: { x: number; y: number };
    declare dockT: number;
    declare dockedFlashT: number;
    declare ping: Ping;
    declare bodyHighlight: Map<string, number>;
    declare ghosts: Ghost[];
    declare menuOpen: boolean;
    declare menuSel: number;
    declare selectedId: string | null;
    declare worldGfx: Phaser.GameObjects.Graphics;
    declare orbitGfx: Phaser.GameObjects.Graphics;
    declare labels: Array<{ name: Phaser.GameObjects.Text; sub: Phaser.GameObjects.Text }>;
    declare promptBody: BodyDef | null;
    declare menuItems: HTMLElement[];
    declare fpsSmooth: number;

    constructor() {
        super('hub');
    }

    create(): void {
        this.ship = (() => {
            const s = spawnPoint();
            return { x: s.x, y: s.y, vx: s.vx, vy: s.vy, angle: s.angle, av: 0, spool: 0, idleT: 0 };
        })();
        this.ap = null;
        this.friction = true;
        this.dockedTo = null;
        this.dockOffset = { x: 0, y: 0 };
        this.dockT = 0;
        this.dockedFlashT = 0;
        this.ping = { active: false, x: 0, y: 0, r: 0 };
        this.bodyHighlight = new Map();
        this.menuOpen = false;
        this.menuSel = 0;
        this.selectedId = null;
        this.promptBody = null;
        this.fpsSmooth = 60;

        // layers, back to front
        this.orbitGfx = this.add.graphics().setDepth(1);
        drawOrbits(this.orbitGfx);
        this.worldGfx = this.add.graphics().setDepth(5);
        this.labels = makeLabels(this);

        this.snd = new HubSound();
        this.input2 = new HubInput(this);
        this.input2.onMenu = (): void => this.toggleMenu();

        // ghosts: ?ghosts=N synthetic ships through the real flight code
        const q = new URLSearchParams(location.search).get('ghosts');
        const n = q ? Math.max(0, Math.min(30, parseInt(q, 10) || 0)) : 0;
        const t0 = Date.now() / 1000;
        this.ghosts = [];
        for (let i = 0; i < n; i++) this.ghosts.push(makeGhost(i, t0));

        this.buildMenu();
        this.cameras.main.setZoom(0.5);
        this.cameras.main.centerOn(this.ship.x, this.ship.y);

        // debug handle for the smoke test + harnesses
        const scene = this;
        window.solarDebug = {
            scene(): unknown {
                return scene;
            },
            ship(): ShipState {
                return scene.ship;
            },
            state(): DebugState {
                return {
                    x: scene.ship.x,
                    y: scene.ship.y,
                    speed: Math.hypot(scene.ship.vx, scene.ship.vy),
                    soi: (soiAt(scene.ship.x, scene.ship.y, Date.now() / 1000) || { id: null }).id,
                    dockedTo: scene.dockedTo,
                    fps: Math.round(scene.fpsSmooth),
                };
            },
        };
        window.solarBooted = true;
    }

    // ------------------------------------------------------ DOM menu ---

    private buildMenu(): void {
        const list = document.getElementById('menu-items');
        if (!list) return;
        this.menuItems = [];
        BODIES.forEach((b, i) => {
            const row = document.createElement('div');
            row.className = 'hub-row';
            row.innerHTML =
                `<span class="hub-dot" style="background:${b.colors[1]}"></span>` +
                `<span class="hub-name">${b.name}</span>` +
                `<span class="hub-meta" id="hub-meta-${b.id}"></span>`;
            row.addEventListener('click', (): void => {
                this.menuSel = i;
                this.selectBody();
            });
            list.appendChild(row);
            this.menuItems.push(row);
        });
        document.getElementById('menu-fast')?.addEventListener('click', (): void => this.startFastTravel());
        document.getElementById('menu-close')?.addEventListener('click', (): void => this.toggleMenu());
    }

    private toggleMenu(): void {
        this.menuOpen = !this.menuOpen;
        this.input2.menuMode = this.menuOpen;
        const el = document.getElementById('hub-menu');
        if (el) el.classList.toggle('open', this.menuOpen);
        if (this.menuOpen) this.refreshMenu();
    }

    private refreshMenu(): void {
        const t = Date.now() / 1000;
        this.menuItems.forEach((row, i) => {
            const b = BODIES[i];
            const meta = document.getElementById(`hub-meta-${b.id}`);
            const p = bodyPos(b, t);
            let dx = p.x - this.ship.x, dy = p.y - this.ship.y;
            if (dx > 21000) dx -= 42000; else if (dx < -21000) dx += 42000;
            if (dy > 21000) dy -= 42000; else if (dy < -21000) dy += 42000;
            const distKm = Math.hypot(dx, dy);
            const eta = 2 * Math.sqrt(Math.max(distKm, 1) / TUNE.A_EFF);
            if (meta) meta.textContent = `${(distKm / 1000).toFixed(1)}k · ~${Math.round(eta)}s`;
            row.classList.toggle('sel', i === this.menuSel);
            row.classList.toggle('here', this.dockedTo === b.id);
        });
    }

    private selectBody(): void {
        const b = BODIES[this.menuSel];
        this.selectedId = b.id;
        const btn = document.getElementById('menu-fast');
        if (btn) btn.classList.add('ready');
        this.refreshMenu();
    }

    private startFastTravel(): void {
        const b = BODIES[this.menuSel];
        this.ap = { targetId: b.id, active: true, replanT: 0, dist: 0, eta: 1 };
        this.dockedTo = null;
        this.dockT = 0;
        this.toast(`FAST TRAVEL — ${b.name}`);
        if (this.menuOpen) this.toggleMenu();
    }

    private toast(msg: string): void {
        const el = document.getElementById('hub-toast');
        if (!el) return;
        el.textContent = msg;
        el.classList.add('show');
        window.clearTimeout((this as { toastTimer?: number }).toastTimer);
        (this as { toastTimer?: number }).toastTimer = window.setTimeout((): void => el.classList.remove('show'), 2600);
    }

    private dockedFloat(name: string): void {
        const txt = this.add.text(this.ship.x, this.ship.y - 30, `DOCKED — ${name}`, {
            fontFamily: 'Courier New', fontSize: '16px', color: '#7dffb0', fontStyle: 'bold',
        }).setOrigin(0.5, 1).setDepth(30);
        this.tweens.add({
            targets: txt,
            y: txt.y - 46,
            alpha: 0,
            duration: 1600,
            ease: 'Cubic.easeOut',
            onComplete: (): void => txt.destroy(),
        });
    }

    private interact(): void {
        if (this.menuOpen) return;   // SPACE in the menu is fast travel
        const b = this.dockedTo ? bodyById(this.dockedTo) : this.promptBody;
        if (!b) return;
        if (b.url) {
            window.open(b.url, '_blank');
            this.toast(`${b.name} — opening Numero`);
        } else {
            // game viewport + the shared touch pad arrive in phase 2
            this.toast(`${b.name} — game view arrives in phase 2`);
        }
    }

    // ------------------------------------------------------- update ---

    override update(_time: number, delta: number): void {
        const dt = Math.min(delta / 1000, TUNE.DT_MAX);
        const t = Date.now() / 1000;
        this.fpsSmooth += ((1000 / Math.max(delta, 1)) - this.fpsSmooth) * 0.05;

        const poll = this.input2.poll();
        let frame: InputFrame = poll.frame;

        // menu keyboard navigation
        if (this.menuOpen) {
            const k = this.input2.keys;
            if (k) {
                if (k.W.isDown || k.A.isDown) { this.menuSel = (this.menuSel + BODIES.length - 1) % BODIES.length; this.selectBody(); }
                if (k.S.isDown || k.D.isDown) { this.menuSel = (this.menuSel + 1) % BODIES.length; this.selectBody(); }
                if (k.SPACE.isDown) this.startFastTravel();
            }
            this.refreshMenu();
        }

        // docked: ride the body at the dock offset; thrust undocks
        if (this.dockedTo) {
            const b = bodyById(this.dockedTo);
            const p = bodyPos(b, t);
            const v = bodyVel(b, t);
            this.ship.x = p.x + this.dockOffset.x;
            this.ship.y = p.y + this.dockOffset.y;
            this.ship.vx = v.x;
            this.ship.vy = v.y;
            this.ship.spool = Math.max(0, this.ship.spool - TUNE.SPOOL_DOWN * dt);
            if (frame.main || Math.hypot(frame.rcs.x, frame.rcs.y) > 0.3) {
                this.dockedTo = null;
                this.dockT = 0;
                this.toast('UNDOCKED');
            }
        } else if (this.ap && this.ap.active) {
            // fast travel: the autopilot flies the ship
            frame = autopilotStep(this.ship, this.ap, t, dt);
            stepShip(this.ship, frame, dt, t);
            if (!this.ap.active) this.toast('ARRIVED');
        } else {
            stepShip(this.ship, frame, dt, t);
        }

        // fire / ping edges
        if (poll.ping) {
            this.ping = { active: true, x: this.ship.x, y: this.ship.y, r: 0 };
            this.snd.resume();
            this.snd.ping();
        }
        if (poll.fire) this.interact();

        // docking state machine (skip while docked or fast-traveling): find
        // the one dock candidate, then accumulate its hold timer once — not
        // per body (five non-candidates would drain one candidate's timer)
        this.promptBody = null;
        if (!this.dockedTo && !(this.ap && this.ap.active)) {
            let candidate: BodyDef | null = null;
            for (const b of BODIES) {
                const p = bodyPos(b, t);
                const v = bodyVel(b, t);
                const d = Math.hypot(this.ship.x - p.x, this.ship.y - p.y);
                const relv = Math.hypot(this.ship.vx - v.x, this.ship.vy - v.y);
                const band = b.r * TUNE.PROMPT_DIST + 12;
                if (d < band && relv < TUNE.PROMPT_SPEED) this.promptBody = b;
                if (d < b.r + TUNE.DOCK_DIST && relv < TUNE.DOCK_SPEED) candidate = b;
            }
            if (candidate) {
                dockAssist(this.ship, candidate, t, dt);
                this.dockT += dt;
                if (this.dockT >= TUNE.DOCK_TIME) {
                    const p = bodyPos(candidate, t);
                    this.dockedTo = candidate.id;
                    this.dockOffset = { x: this.ship.x - p.x, y: this.ship.y - p.y };
                    this.dockT = 0;
                    this.ap = null;
                    this.snd.resume();
                    this.snd.dock();
                    this.dockedFloat(candidate.name);
                }
            } else {
                this.dockT = Math.max(0, this.dockT - 2 * dt);
            }
        }

        // ping sweep + highlights
        if (this.ping.active) {
            this.ping.r += 900 * dt;
            if (this.ping.r > 2600) this.ping.active = false;
            for (const b of BODIES) {
                const p = bodyPos(b, t);
                const d = Math.hypot(p.x - this.ping.x, p.y - this.ping.y);
                if (Math.abs(d - this.ping.r) < 60) this.bodyHighlight.set(b.id, 1);
            }
            for (const g of this.ghosts) {
                const d = Math.hypot(g.ship.x - this.ping.x, g.ship.y - this.ping.y);
                if (Math.abs(d - this.ping.r) < 60) (g as { hl?: number }).hl = 1;
            }
        }
        for (const [id, v] of this.bodyHighlight) {
            const nv = v - 1.1 * dt;
            if (nv <= 0) this.bodyHighlight.delete(id);
            else this.bodyHighlight.set(id, nv);
        }

        // ghosts fly the same code path
        for (const g of this.ghosts) {
            if (!g.ap.active) {
                g.idleT += dt;
                if (g.idleT > 3 + (g.name.length % 5)) {
                    g.idleT = 0;
                    const next = BODIES[Math.floor(Math.random() * BODIES.length)];
                    g.ap = { targetId: next.id, active: true, replanT: 0, dist: 0, eta: 1 };
                }
            }
            const gi = autopilotStep(g.ship, g.ap, t, dt);
            stepShip(g.ship, gi, dt, t);
            g.trailT += dt;
            if (g.trailT > 0.4) {
                g.trailT = 0;
                g.trail.push({ x: g.ship.x, y: g.ship.y });
                if (g.trail.length > 36) g.trail.shift();
            }
            const hl = (g as { hl?: number }).hl || 0;
            if (hl > 0) (g as { hl?: number }).hl = hl - 1.1 * dt;
        }

        this.render(t, frame);
    }

    private render(t: number, frame: InputFrame): void {
        const g = this.worldGfx;
        g.clear();

        // camera: follow + speed zoom
        const cam = this.cameras.main;
        cam.centerOn(this.ship.x, this.ship.y);
        const speed = Math.hypot(this.ship.vx, this.ship.vy);
        const wantZoom = Math.max(0.3, Math.min(0.9, 0.9 - speed / 2600));
        cam.setZoom(cam.zoom + (wantZoom - cam.zoom) * 0.04);

        drawStarfield(g, cam.worldView, t);
        drawSun(g, t);
        const soi = soiAt(this.ship.x, this.ship.y, t);
        if (soi) drawGravityWell(g, soi, t);

        let promptName = '';
        BODIES.forEach((b, i) => {
            const hl = this.bodyHighlight.get(b.id) || 0;
            const p = drawBody(g, b, t, hl);
            // labels: constant screen size, details fade with zoom
            const z = cam.zoom;
            const far = Math.hypot(p.x - this.ship.x, p.y - this.ship.y);
            const vis = far < 9000;
            const lab = this.labels[i];
            lab.name.setPosition(p.x, p.y + b.r + 12).setScale(1 / z).setVisible(vis);
            const detail = far < 4 * b.soi;
            const daily = detail ? (this.dockedTo === b.id ? 'DOCKED' : '') : '';
            lab.sub.setPosition(p.x, p.y + b.r + 12 + 15 / z).setScale(1 / z).setVisible(vis && detail);
            lab.sub.setText(daily);
            if (this.promptBody === b || this.dockedTo === b.id) {
                promptName = b.name;
                g.lineStyle(1.5, 0xffffff, 0.5 + 0.3 * Math.sin(t * 5));
                g.strokeCircle(p.x, p.y, b.r + 14 + 3 * Math.sin(t * 5));
            }
        });

        for (const gh of this.ghosts) {
            drawTrail(g, gh.trail, gh.color);
            drawShip(g, gh.ship.x, gh.ship.y, gh.ship.angle, 0, gh.color, true, t);
            const hl = (gh as { hl?: number }).hl || 0;
            if (hl > 0) {
                g.lineStyle(2, 0x00ffcc, hl * 0.8);
                g.strokeCircle(gh.ship.x, gh.ship.y, 22);
            }
        }

        if (this.ping.active) drawPing(g, this.ping.x, this.ping.y, this.ping.r, Math.max(0, 0.8 - this.ping.r / 2600));
        drawShip(g, this.ship.x, this.ship.y, this.ship.angle, this.ship.spool, '#7dff5a', false, t);

        // DOM overlays
        const prompt = document.getElementById('hub-prompt');
        if (prompt) {
            const show = (this.promptBody || this.dockedTo) && !(this.ap && this.ap.active);
            prompt.classList.toggle('show', !!show);
            if (show) prompt.textContent = `SPACE / TAP — ${promptName || ''}`;
        }
        const hud = document.getElementById('hub-hud-speed');
        if (hud) hud.textContent = `${Math.round(speed)} px/s`;
        const sunAlert = document.getElementById('hub-sunalert');
        if (sunAlert) sunAlert.classList.toggle('show', Math.hypot(this.ship.x, this.ship.y) < TUNE.SUN_ALERT_R);

        const mm = document.getElementById('minimap') as HTMLCanvasElement | null;
        if (mm) {
            const gd = this.ghosts.map((gg) => ({ x: gg.ship.x, y: gg.ship.y, color: gg.color }));
            drawMinimapDOM(mm, this.ship, gd, t, this.selectedId);
        }

        this.snd.setEngine(this.ship.spool, frame.friction ? 0 : 1);
        this.snd.setRcs(Math.hypot(frame.rcs.x, frame.rcs.y) > 0.2);
    }
}

// ------------------------------------------------------------ boot ---

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    backgroundColor: '#050a10',
    scene: HubScene,
    scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
    input: { windowEvents: true },
};

try {
    new Phaser.Game(config);
} catch (e) {
    window.showFatalError(String(e));
}

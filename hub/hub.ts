// Solar System hub — the Phaser scene that runs the world: flight, targeting
// and match speed, docking, the fast-travel autopilot, the radar ping, the
// ESC menu, the station panel (ship customization + Numero), ghosts, the
// minimap and the simple-list fallback. All physics lives in system.ts
// (pure); this file is orchestration + DOM glue.

import {
    BODIES, TUNE, wrapDelta, type Autopilot, type BodyDef, bodyById, bodyPos, bodyVel,
    predictPath, spawnPoint, soiAt, stepShip, autopilotStep,
    velocityServo, type InputFrame, type PredPath, type ShipState,
} from './system.js';
import {
    drawBody, drawEngineFlame, drawGravityWell, drawHull, drawMinimapDOM,
    drawOrbits, drawPing, drawPrediction, drawRcsPlumes, drawSoiDash,
    drawStarfield, drawSun, drawTargetBrackets, drawTrail, makeLabels,
    rcsPortsFor, type RcsRecord,
} from './render.js';
import { HubInput } from './input.js';
import { HubSound } from './sound.js';
import { SHIP_COLORS, nameAt, randomName } from './names.js';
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

/** The selected target: a body or a ghost ship. */
type Target = { kind: 'body'; id: string } | { kind: 'ghost'; index: number };

function makeAp(targetId: string): Autopilot {
    return { targetId, active: true, phase: 'burn', replanT: 0, dist: 0, eta: 1, orbitSense: 1 };
}

function makeGhost(i: number, t: number): Ghost {
    const b = BODIES[i % BODIES.length];
    const p = bodyPos(b, t);
    const v = bodyVel(b, t);
    const off = 260 + (i % 5) * 120;
    const ship: ShipState = {
        x: p.x + off, y: p.y + (i % 3 - 1) * 180,
        vx: v.x, vy: v.y, angle: 0, av: 0, spool: 0,
    };
    const target = BODIES[(i + 3) % BODIES.length];
    return {
        ship,
        ap: makeAp(target.id),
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
    declare shipName: string;
    declare shipColor: string;
    declare ap: Autopilot | null;
    declare matching: { kind: 'body' | 'ghost'; id: string; index: number } | null;
    declare target: Target | null;
    declare dockedTo: string | null;
    declare dockOffset: { x: number; y: number };
    declare ping: Ping;
    declare bodyHighlight: Map<string, number>;
    declare ghosts: Ghost[];
    declare menuOpen: boolean;
    declare menuSel: number;
    declare selectedId: string | null;
    declare stationOpen: boolean;
    declare worldGfx: Phaser.GameObjects.Graphics;
    declare orbitGfx: Phaser.GameObjects.Graphics;
    declare labels: Array<{ name: Phaser.GameObjects.Text; sub: Phaser.GameObjects.Text }>;
    declare promptBody: BodyDef | null;
    declare menuItems: HTMLElement[];
    declare fpsSmooth: number;
    declare rcsFired: RcsRecord[];
    declare pred: PredPath & { replanT: number };
    declare menuUsed: boolean;
    declare bootFrame: boolean;      // boot framing active until first input
    declare ctlGlyphs: Array<{ id: string; ox: number; oy: number; done: boolean; txt: Phaser.GameObjects.Text }>;
    declare _glyphFire: boolean;
    declare _glyphPing: boolean;
    declare _glyphTarget: boolean;
    declare _glyphMatch: boolean;
    declare _glyphT: number;

    constructor() {
        super('hub');
    }

    create(): void {
        const sp = spawnPoint(Date.now() / 1000);
        this.ship = { x: sp.x, y: sp.y, vx: sp.vx, vy: sp.vy, angle: sp.angle, av: 0, spool: 0 };
        this.shipName = localStorage.getItem('solar.name') || randomName(new Set());
        this.shipColor = localStorage.getItem('solar.color') || SHIP_COLORS[0];
        this.ap = null;
        this.matching = null;
        this.target = null;
        this.dockedTo = null;
        this.dockOffset = { x: 0, y: 0 };
        this.ping = { active: false, x: 0, y: 0, r: 0 };
        this.bodyHighlight = new Map();
        this.menuOpen = false;
        this.menuSel = 0;
        this.selectedId = null;
        this.stationOpen = false;
        this.promptBody = null;
        this.fpsSmooth = 60;
        this.rcsFired = [];
        this.pred = { pts: [], closed: false, escape: false, replanT: 0 };
        this.menuUsed = false;
        this.bootFrame = true;
        this.ctlGlyphs = [];
        this._glyphFire = false;
        this._glyphPing = false;
        this._glyphTarget = false;
        this._glyphMatch = false;
        this._glyphT = 20;
        this.showCtlGlyphs();

        // layers, back to front
        this.orbitGfx = this.add.graphics().setDepth(1);
        drawOrbits(this.orbitGfx);
        this.worldGfx = this.add.graphics().setDepth(5);
        this.labels = makeLabels(this);

        this.snd = new HubSound();
        this.input2 = new HubInput(this);
        this.input2.onMenu = (): void => { if (!this.stationOpen) this.toggleMenu(); };

        // ghosts: ?ghosts=N synthetic ships through the real flight code
        const q = new URLSearchParams(location.search).get('ghosts');
        const n = q ? Math.max(0, Math.min(30, parseInt(q, 10) || 0)) : 0;
        const t0 = Date.now() / 1000;
        this.ghosts = [];
        for (let i = 0; i < n; i++) this.ghosts.push(makeGhost(i, t0));

        this.buildMenu();
        this.buildStationPanel();
        // boot framing: frame ship + station from the very first frame
        const stp0 = bodyPos(bodyById('station'), Date.now() / 1000);
        const d0 = Math.hypot(this.ship.x - stp0.x, this.ship.y - stp0.y);
        const half0 = Math.min(this.scale.width, this.scale.height) / 2;
        this.cameras.main.setZoom(Math.max(0.18, Math.min(0.6, (half0 - 90) / Math.max(d0, 1))));
        this.cameras.main.centerOn((this.ship.x + stp0.x) / 2, (this.ship.y + stp0.y) / 2);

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
                const t = Date.now() / 1000;
                const soi = soiAt(scene.ship.x, scene.ship.y, t);
                let orbiting: string | null = null;
                if (soi) {
                    const p = bodyPos(soi, t);
                    const rad = Math.hypot(scene.ship.x - p.x, scene.ship.y - p.y);
                    const vc = Math.sqrt(soi.mu / rad);
                    const speed = Math.hypot(scene.ship.vx, scene.ship.vy);
                    if (Math.abs(speed - vc) < vc * 0.25) orbiting = soi.id;
                }
                const station = scene.stationHintData(t);
                return {
                    x: scene.ship.x,
                    y: scene.ship.y,
                    speed: Math.hypot(scene.ship.vx, scene.ship.vy),
                    soi: (soi || { id: null }).id,
                    dockedTo: scene.dockedTo,
                    fps: Math.round(scene.fpsSmooth),
                    target: scene.target ? `${scene.target.kind}:${scene.target.kind === 'ghost' ? scene.target.index : scene.target.id}` : null,
                    matching: !!scene.matching,
                    orbiting,
                    stationOpen: scene.stationOpen,
                    stationHint: station.hint,
                    glyphs: station.glyphs,
                    stationDist: Math.round(station.dist),
                    autopilot: !!(scene.ap && scene.ap.active),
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
        document.getElementById('menu-match')?.addEventListener('click', (): void => this.startMatch());
        document.getElementById('menu-close')?.addEventListener('click', (): void => this.toggleMenu());
    }

    private toggleMenu(): void {
        this.menuOpen = !this.menuOpen;
        this.input2.menuMode = this.menuOpen;
        if (this.menuOpen) this.menuUsed = true;   // the station hint's job is done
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
            const d = wrapDelta(this.ship.x, this.ship.y, p.x, p.y);
            const distKm = Math.hypot(d.x, d.y);
            const eta = 2 * Math.sqrt(Math.max(distKm, 1) / TUNE.A_EFF);
            if (meta) meta.textContent = `${(distKm / 1000).toFixed(1)}k · ~${Math.round(eta)}s`;
            row.classList.toggle('sel', i === this.menuSel);
            row.classList.toggle('here', this.dockedTo === b.id);
        });
    }

    private selectBody(): void {
        const b = BODIES[this.menuSel];
        this.selectedId = b.id;
        this.target = { kind: 'body', id: b.id };
        this._glyphTarget = true;
        const btn = document.getElementById('menu-fast');
        if (btn) btn.classList.add('ready');
        const mb = document.getElementById('menu-match');
        if (mb) mb.classList.add('ready');
        this.refreshMenu();
    }

    private startFastTravel(): void {
        const b = BODIES[this.menuSel];
        this.ap = makeAp(b.id);
        this.matching = null;
        this.dockedTo = null;
        this.selectedId = b.id;
        this.toast(`FAST TRAVEL — ${b.name}`);
        if (this.menuOpen) this.toggleMenu();
    }

    private startMatch(): void {
        if (this.target) {
            this.matching = this.target.kind === 'body'
                ? { kind: 'body', id: this.target.id, index: -1 }
                : { kind: 'ghost', id: '', index: this.target.index };
            this.ap = null;
            this.dockedTo = null;
                this.toast(`MATCH SPEED — ${this.targetName()}`);
        } else {
            this.toast('NO TARGET — CLICK A PLANET OR SHIP');
        }
        if (this.menuOpen) this.toggleMenu();
    }

    private targetName(): string {
        const tgt = this.target;
        if (!tgt) return '';
        if (tgt.kind === 'body') return bodyById(tgt.id).name;
        return this.ghosts[tgt.index]?.name || 'SHIP';
    }

    private targetVel(): { x: number; y: number } {
        const tgt = this.target;
        if (!tgt) return { x: 0, y: 0 };
        const t = Date.now() / 1000;
        if (tgt.kind === 'body') return bodyVel(bodyById(tgt.id), t);
        const g = this.ghosts[tgt.index];
        return { x: g.ship.vx, y: g.ship.vy };
    }

    private toast(msg: string): void {
        const el = document.getElementById('hub-toast');
        if (!el) return;
        el.textContent = msg;
        el.classList.add('show');
        window.clearTimeout((this as { toastTimer?: number }).toastTimer);
        (this as { toastTimer?: number }).toastTimer = window.setTimeout((): void => el.classList.remove('show'), 2600);
    }

    private dockedFloat(msg: string, color: string): void {
        const txt = this.add.text(this.ship.x, this.ship.y - 30, msg, {
            fontFamily: 'Courier New', fontSize: '16px', color, fontStyle: 'bold',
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

    // ------------------------------------------------- control glyphs ---

    // platinumbelt's level-1 tutorial, verbatim: small labels fanned around
    // the ship that dismiss themselves as each control is actually used
    // (20 s safety cap). Text is 2x the original size per the owner.
    showCtlGlyphs(): void {
        const coarse = window.matchMedia('(pointer: coarse)').matches;
        const defs = coarse ? [
            { id: 'wasd', txt: 'DRAG = MANEUVER', ox: 0, oy: -72 },
            { id: 'shift', txt: 'ENG = MAIN ENGINE', ox: -92, oy: 48 },
            { id: 'target', txt: 'TAP = TARGET', ox: 92, oy: 48 },
            { id: 'ping', txt: 'PING = RADAR', ox: -108, oy: -28 },
            { id: 'match', txt: 'MATCH = MATCH SPEED', ox: 0, oy: 72 },
        ] : [
            { id: 'wasd', txt: 'WASD MANEUVER', ox: 0, oy: -72 },
            { id: 'shift', txt: 'SHIFT = MAIN ENGINE', ox: -100, oy: 48 },
            { id: 'fire', txt: 'CLICK = TARGET · SPACE = PLAY', ox: 100, oy: 48 },
            { id: 'ping', txt: 'R = RADAR PING', ox: -116, oy: -28 },
            { id: 'match', txt: 'T = MATCH SPEED', ox: 116, oy: -28 },
        ];
        this.hideCtlGlyphs();
        this.ctlGlyphs = defs.map((d) => ({
            id: d.id, ox: d.ox, oy: d.oy, done: false,
            txt: this.add.text(this.ship.x + d.ox, this.ship.y + d.oy, d.txt, {
                fontFamily: 'monospace', fontSize: '20px', color: '#9fe8b0', fontStyle: 'bold',
            }).setOrigin(0.5, 0.5).setAlpha(0.85).setDepth(13),
        }));
        // measured de-overlap: real text bounds + padding, nudge overlapping
        // labels apart so the glyphs can never collide regardless of wording
        const pad = 6;
        const shipX = this.ship.x, shipY = this.ship.y;
        const boxes = this.ctlGlyphs.map((g) => ({
            g,
            hw: (g.txt.width + pad * 2) / 2,
            hh: (g.txt.height + pad * 2) / 2,
            x: shipX + g.ox,
            y: shipY + g.oy,
        }));
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                    const A = boxes[i], B = boxes[j];
                    const px = A.hw + B.hw - Math.abs(A.x - B.x);
                    const py = A.hh + B.hh - Math.abs(A.y - B.y);
                    if (px > 0 && py > 0) {
                        if (px <= py) {
                            const push = px / 2 + pad / 2;
                            if (A.x <= B.x) { A.x -= push; B.x += push; } else { A.x += push; B.x -= push; }
                        } else {
                            const push = py / 2 + pad / 2;
                            if (A.y <= B.y) { A.y -= push; B.y += push; } else { A.y += push; B.y -= push; }
                        }
                    }
                }
            }
        }
        for (const bx of boxes) {
            bx.g.ox = Math.max(bx.hw, Math.min(this.scale.width - bx.hw, bx.x)) - shipX;
            bx.g.oy = bx.y - shipY;
        }
        this._glyphFire = false;
        this._glyphPing = false;
        this._glyphTarget = false;
        this._glyphMatch = false;
        this._glyphT = 20;   // safety cap: unused glyphs fade after 20s
    }

    updateCtlGlyphs(dt: number, used: { wasd: boolean; shift: boolean; fire: boolean; ping: boolean; target: boolean; match: boolean }): void {
        if (!this.ctlGlyphs || !this.ctlGlyphs.length) return;
        const done: Record<string, boolean> = {
            wasd: used.wasd,
            shift: used.shift,
            fire: used.fire,
            ping: used.ping,
            target: used.target,
            match: used.match,
        };
        let left = 0;
        const z = (this.cameras.main as Phaser.Cameras.Scene2D.Camera).zoom;
        for (const g of this.ctlGlyphs) {
            if (g.done) continue;
            if (done[g.id] || this._glyphT <= 0) {
                g.done = true;
                this.tweens.add({ targets: g.txt, alpha: 0, duration: 400, onComplete: () => g.txt.destroy() });
                continue;
            }
            left++;
            g.txt.setPosition(this.ship.x + g.ox, this.ship.y + g.oy);
            g.txt.setScale(1 / z);   // constant screen size like the body labels
        }
        this._glyphT -= dt;
        if (!left) this.ctlGlyphs = [];
    }

    hideCtlGlyphs(): void {
        if (!this.ctlGlyphs) return;
        for (const g of this.ctlGlyphs) {
            if (!g.done) {
                g.done = true;
                this.tweens.add({ targets: g.txt, alpha: 0, duration: 300, onComplete: () => g.txt.destroy() });
            }
        }
        this.ctlGlyphs = [];
    }

    // ------------------------------------------------ station panel ---

    private buildStationPanel(): void {
        const sw = document.getElementById('st-swatches');
        if (sw) {
            SHIP_COLORS.forEach((c) => {
                const d = document.createElement('button');
                d.className = 'swatch';
                d.style.background = c;
                d.addEventListener('click', (): void => {
                    this.shipColor = c;
                    localStorage.setItem('solar.color', c);
                    sw.querySelectorAll('.swatch').forEach((x) => x.classList.remove('sel'));
                    d.classList.add('sel');
                    this.toast('SHIP REPAINTED');
                });
                if (c === this.shipColor) d.classList.add('sel');
                sw.appendChild(d);
            });
        }
        const nameEl = document.getElementById('st-name') as HTMLInputElement | null;
        if (nameEl) {
            nameEl.value = this.shipName;
            nameEl.addEventListener('input', (): void => {
                this.shipName = nameEl.value.trim() || this.shipName;
                localStorage.setItem('solar.name', this.shipName);
            });
        }
        document.getElementById('st-numero')?.addEventListener('click', (): void => {
            window.open('https://bj21.dunaway.io', '_blank');
        });
        document.getElementById('st-close')?.addEventListener('click', (): void => this.closeStation());
    }

    private openStation(): void {
        this.stationOpen = true;
        const el = document.getElementById('hub-station');
        if (el) el.classList.add('open');
    }

    private closeStation(): void {
        this.stationOpen = false;
        const el = document.getElementById('hub-station');
        if (el) el.classList.remove('open');
    }

    private interact(): void {
        if (this.stationOpen) { this.closeStation(); return; }
        const b = this.dockedTo ? bodyById(this.dockedTo) : this.promptBody;
        if (!b) return;
        if (b.id === 'station') {
            this.openStation();
            return;
        }
        if (b.url) {
            window.open(b.url, '_blank');
            this.toast(`${b.name} — opening Numero`);
        } else {
            // game viewport + the shared touch pad arrive in phase 2
            this.toast(`${b.name} — game view arrives in phase 2`);
        }
    }

    /** Station tutorial hint state: shows near the station until the player
     * has opened the fast-travel menu once (session flag). */
    stationHintData(t: number): { hint: boolean; glyphs: number; dist: number } {
        const st = bodyById('station');
        const p = bodyPos(st, t);
        const dist = Math.hypot(this.ship.x - p.x, this.ship.y - p.y);
        return {
            hint: !this.menuUsed && dist < 1200,
            glyphs: this.ctlGlyphs.filter((g) => !g.done).length,
            dist,
        };
    }

    // ------------------------------------------------------- update ---

    override update(_time: number, delta: number): void {
        const dt = Math.min(delta / 1000, TUNE.DT_MAX);
        const t = Date.now() / 1000;
        this.fpsSmooth += ((1000 / Math.max(delta, 1)) - this.fpsSmooth) * 0.05;

        const poll = this.input2.poll();
        let frame: InputFrame = poll.frame;
        const handsOff = Math.hypot(frame.rcs.x, frame.rcs.y) < 0.2 && !frame.main && frame.rotIn === 0;

        // boot framing ends on the first movement input or menu open
        if (this.bootFrame && (!handsOff || this.menuOpen)) this.bootFrame = false;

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

        // targeting taps (screen coords -> world, nearest pick)
        if (poll.tap && !this.menuOpen && !this.stationOpen) {
            const w = this.cameras.main.getWorldPoint(poll.tap.x, poll.tap.y);
            const tol = 30 / (this.cameras.main as Phaser.Cameras.Scene2D.Camera).zoom;
            let best: Target | null = null;
            let bestD = Infinity;
            for (const b of BODIES) {
                const p = bodyPos(b, t);
                const d = Math.hypot(w.x - p.x, w.y - p.y);
                if (d < b.r + tol && d < bestD) { best = { kind: 'body', id: b.id }; bestD = d; }
            }
            this.ghosts.forEach((gh, i) => {
                const d = Math.hypot(w.x - gh.ship.x, w.y - gh.ship.y);
                if (d < 30 / (this.cameras.main as Phaser.Cameras.Scene2D.Camera).zoom && d < bestD) { best = { kind: 'ghost', index: i }; bestD = d; }
            });
            this.target = best;
            if (this.target) {
                this._glyphTarget = true;
                this.toast(`TARGET — ${this.targetName()}`);
            }
        }

        // MATCH SPEED (T) / DOCK (T inside a dock band). The candidate scan
        // doubles as the prompt check. The dock is explicit: no auto-stick.
        this.promptBody = null;
        let dockCandidate: BodyDef | null = null;
        for (const b of BODIES) {
            const p = bodyPos(b, t);
            const v = bodyVel(b, t);
            const d = Math.hypot(this.ship.x - p.x, this.ship.y - p.y);
            const relv = Math.hypot(this.ship.vx - v.x, this.ship.vy - v.y);
            if (d < b.r * TUNE.PROMPT_DIST + 12 && relv < TUNE.PROMPT_SPEED) this.promptBody = b;
            if (d < b.r + TUNE.DOCK_DIST && relv < TUNE.DOCK_SPEED) dockCandidate = b;
        }

        if (poll.match) {
            this._glyphMatch = true;                 // the T glyph's dismissal
            if (dockCandidate && !this.dockedTo) {
                // in the band at matched speed: T is the explicit dock
                const p = bodyPos(dockCandidate, t);
                this.dockedTo = dockCandidate.id;
                this.dockOffset = { x: this.ship.x - p.x, y: this.ship.y - p.y };
                this.ap = null;
                this.matching = null;
                this.snd.resume();
                this.snd.dock();
                this.dockedFloat(`DOCKED — ${dockCandidate.name}`, '#7dffb0');
            } else if (!this.dockedTo) {
                this.startMatch();       // toasts NO TARGET / MATCH SPEED
            }
        }
        if (this.matching) {
            if (!handsOff) {
                this.matching = null;                    // pilot took over
            } else {
                const tv = this.targetVel();
                frame = velocityServo(this.ship, tv.x, tv.y);
                const rel = Math.hypot(this.ship.vx - tv.x, this.ship.vy - tv.y);
                if (rel < TUNE.MATCH_TOL) {
                    this.matching = null;
                    this.snd.resume();
                    this.snd.dock();
                    this.dockedFloat(`MATCHED — ${this.targetName()}`, '#7dffb0');
                }
            }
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
                this.toast('UNDOCKED');
            }
        } else if (this.matching) {
            stepShip(this.ship, frame, dt, t);   // fly the match servo
        } else if (this.ap && this.ap.active) {
            // any movement input hands control back to the pilot, instantly
            if (!handsOff) {
                this.ap = null;
                this.toast('AUTOPILOT OFF');
                stepShip(this.ship, frame, dt, t);
            } else {
                // fast travel: the autopilot flies the ship
                frame = autopilotStep(this.ship, this.ap, t, dt);
                stepShip(this.ship, frame, dt, t);
                if (!this.ap.active) {
                    const b = bodyById(this.ap.targetId);
                    this.toast(b.kind === 'station' ? 'ARRIVED — STATION' : `ORBIT — ${b.name}`);
                }
            }
        } else {
            stepShip(this.ship, frame, dt, t);
        }

        // fire / ping edges
        if (poll.ping) {
            this.ping = { active: true, x: this.ship.x, y: this.ship.y, r: 0 };
            this.snd.resume();
            this.snd.ping();
            this._glyphPing = true;
        }
        if (poll.fire) {
            this._glyphFire = true;
            this.interact();
        }

        // control glyph tutorial: each label fades when its control is used
        this.updateCtlGlyphs(dt, {
            wasd: Math.hypot(frame.rcs.x, frame.rcs.y) > 0.2,
            shift: this.ship.spool > 0.05,
            fire: this._glyphFire,
            ping: this._glyphPing,
            target: this._glyphTarget,
            match: this._glyphMatch,
        });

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
                    g.ap = makeAp(next.id);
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

        // trajectory prediction cache (recomputed ~7 Hz)
        this.pred.replanT -= dt;
        if (this.pred.replanT <= 0) {
            this.pred.replanT = 0.15;
            const pred: PredPath = predictPath(this.ship, t);
            this.pred.pts = pred.pts;
            this.pred.closed = pred.closed;
        }

        this.render(t, frame);
    }

    private render(t: number, frame: InputFrame): void {
        const g = this.worldGfx;
        g.clear();

        // camera: boot framing keeps the station on screen until the player
        // first moves; then follow + speed zoom (ceiling 0.7 so a parked
        // ship 600 px from the station still frames it)
        const cam = this.cameras.main as Phaser.Cameras.Scene2D.Camera;
        const speed = Math.hypot(this.ship.vx, this.ship.vy);
        if (this.bootFrame) {
            const stp = bodyPos(bodyById('station'), t);
            const d = Math.hypot(this.ship.x - stp.x, this.ship.y - stp.y);
            const half = Math.min(this.scale.width, this.scale.height) / 2;
            const fit = Math.max(0.18, Math.min(0.6, (half - 90) / Math.max(d, 1)));
            cam.setZoom(cam.zoom + (fit - cam.zoom) * 0.06);
            cam.centerOn((this.ship.x + stp.x) / 2, (this.ship.y + stp.y) / 2);
        } else {
            cam.centerOn(this.ship.x, this.ship.y);
            const wantZoom = Math.max(0.3, Math.min(0.7, 0.7 - speed / 2600));
            cam.setZoom(cam.zoom + (wantZoom - cam.zoom) * 0.04);
        }

        drawStarfield(g, cam.worldView, t);
        drawSun(g, t);

        // SOI boundaries near the ship or its predicted path
        const soiNear = new Set<string>();
        const soiCheck = (x: number, y: number): void => {
            for (const b of BODIES) {
                const p = bodyPos(b, t);
                if (Math.hypot(x - p.x, y - p.y) < b.soi * 1.25) soiNear.add(b.id);
            }
        };
        soiCheck(this.ship.x, this.ship.y);
        for (const d of this.pred.pts) soiCheck(d.x, d.y);
        for (const id of soiNear) drawSoiDash(g, bodyById(id), t);

        const soi = soiAt(this.ship.x, this.ship.y, t);
        if (soi) drawGravityWell(g, soi, t);

        // trajectory prediction (aim assist): orange twinkling dots, drawn in
        // the frame each dot was generated in (solar vs the SOI it crossed)
        drawPrediction(g, this.pred.pts, this.pred.closed, t);

        let promptName = '';
        BODIES.forEach((b, i) => {
            const hl = this.bodyHighlight.get(b.id) || 0;
            const p = drawBody(g, b, t, hl);
            const z = cam.zoom;
            const far = Math.hypot(p.x - this.ship.x, p.y - this.ship.y);
            const vis = far < 12000;
            const lab = this.labels[i];
            lab.name.setPosition(p.x, p.y + b.r + 12).setScale(1 / z).setVisible(vis);
            const detail = far < 4 * b.soi;
            let sub = this.dockedTo === b.id ? 'DOCKED' : '';
            if (b.id === 'station' && !this.menuUsed && far < 1200) {
                sub = 'PRESS ESC — FAST TRAVEL MENU';
            }
            lab.sub.setPosition(p.x, p.y + b.r + 12 + 15 / z).setScale(1 / z).setVisible(vis && detail || (b.id === 'station' && sub !== ''));
            lab.sub.setText(sub);
            if (this.promptBody === b || this.dockedTo === b.id) {
                promptName = b.name;
                g.lineStyle(1.5, 0xffffff, 0.5 + 0.3 * Math.sin(t * 5));
                g.strokeCircle(p.x, p.y, b.r + 14 + 3 * Math.sin(t * 5));
            }
        });

        // the selected target: brackets around bodies and ghosts
        if (this.target) {
            if (this.target.kind === 'body') {
                const b = bodyById(this.target.id);
                const p = bodyPos(b, t);
                drawTargetBrackets(g, p.x, p.y, b.r, b.colors[1], t);
            } else {
                const gh = this.ghosts[this.target.index];
                if (gh) drawTargetBrackets(g, gh.ship.x, gh.ship.y, 14, gh.color, t);
            }
        }

        for (const gh of this.ghosts) {
            drawTrail(g, gh.trail, gh.color);
            drawHull(g, gh.ship.x, gh.ship.y, gh.ship.angle, gh.color, true);
            const hl = (gh as { hl?: number }).hl || 0;
            if (hl > 0) {
                g.lineStyle(2, 0x00ffcc, hl * 0.8);
                g.strokeCircle(gh.ship.x, gh.ship.y, 26);
            }
        }

        if (this.ping.active) drawPing(g, this.ping.x, this.ping.y, this.ping.r, Math.max(0, 0.8 - this.ping.r / 2600));

        // the player: cola hull + flickering plume triangles + RCS puffs
        const rl = Math.hypot(frame.rcs.x, frame.rcs.y);
        this.rcsFired = rl > 0.01
            ? rcsPortsFor(this.ship.x, this.ship.y, this.ship.angle, frame.rcs.x / rl, frame.rcs.y / rl)
            : [];
        drawRcsPlumes(g, this.rcsFired, t);
        drawEngineFlame(g, this.ship.x, this.ship.y, this.ship.angle, this.ship.spool, t);
        drawHull(g, this.ship.x, this.ship.y, this.ship.angle, this.shipColor, false);

        // DOM overlays
        const prompt = document.getElementById('hub-prompt');
        if (prompt) {
            const show = (this.promptBody || this.dockedTo) && !this.stationOpen;
            prompt.classList.toggle('show', !!show);
            if (show) prompt.textContent = `SPACE / TAP — ${promptName || ''}`;
        }
        const hud = document.getElementById('hub-hud-speed');
        if (hud) {
            const nm = this.dockedTo ? bodyById(this.dockedTo).name : (soiAt(this.ship.x, this.ship.y, t) || { name: 'DEEP SPACE' }).name;
            hud.textContent = `${nm} · ${Math.round(speed)} px/s`;
        }
        const sunAlert = document.getElementById('hub-sunalert');
        if (sunAlert) sunAlert.classList.toggle('show', Math.hypot(this.ship.x, this.ship.y) < TUNE.SUN_ALERT_R);

        const mm = document.getElementById('minimap') as HTMLCanvasElement | null;
        if (mm) {
            const gd = this.ghosts.map((gg) => ({ x: gg.ship.x, y: gg.ship.y, color: gg.color }));
            drawMinimapDOM(mm, this.ship, gd, t, this.selectedId);
        }

        this.snd.setEngine(this.ship.spool);
        this.snd.setRcs(this.rcsFired.length > 0);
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

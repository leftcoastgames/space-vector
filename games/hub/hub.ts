/**
 * hub — the Phaser scene that runs the world.
 * Produces: SolarSystemScene — flight orchestration, targeting/match speed, docking, the fast-travel autopilot, the ping, the menu/station panels, ghosts, the HUD mirror and the svGame handle.
 * Consumes: system.ts (pure physics), render.ts, input.ts/sound.ts/names.ts, sv-core helpers, the svPad bridge and the DOM overlays.
 */
// Solar System hub — the Phaser scene that runs the world: flight, targeting
// and match speed, docking, the fast-travel autopilot, the radar ping, the
// ESC menu, the station panel (ship customization + Numero), ghosts, the
// minimap and the simple-list fallback. All physics lives in system.ts
// (pure); this file is orchestration + DOM glue.

import {
    BODIES, TUNE, TORUS, wrapDelta, type Autopilot, type BodyDef, bodyById, bodyPos, bodyVel,
    isCaptured, isCapturedTable, predictPath, spawnPoint, soiAt, soiAtTable, stepShip, autopilotStep, tidalRate, angDiff,
    parkSnapshot, parkState, type Park,
    velocityServo, type InputFrame, type PredPath, type ShipState,
    inBelt, beltSpeed, beltTarget, cometPos,
    buildEphem, ephPos, ephVel, type EphemTable,
} from './system.js';
import {
    bakeBody, bakeBelt, drawBody, drawEngineFlame, drawGravityWell, drawHull, drawMinimapDOM,
    drawOrbits, drawPing, drawPrediction, drawRcsPlumes, drawBeltSprites, drawSoiDash,
    drawStarfield, drawTargetBrackets, drawTrail, makeLabels,
    rcsPortsFor, sunSwamp, type BeltHandle, type BodyArt, type RcsRecord,
} from './render.js';
import { HubInput } from './input.js';
import { HubSound } from './sound.js';
import { SHIP_COLORS, SHIP_COLOR_NAMES, nameAt, randomName } from './names.js';
import type { DebugState, PerfSummary } from './page.js';

/** One frame of forwarded pad state (hub pad → hosted game's svPad.remote). */
type SvPadMirror = { x: number; y: number; held: Record<string, boolean> };

/** Temporary ESC-chain diagnostics (phase-2 overlay debugging). */
function escLog(msg: string): void {
    const w = window as unknown as { __escLog?: string[] };
    (w.__escLog = w.__escLog ?? []).push(`${Math.round(performance.now())}ms ${msg}`);
}


/** PROFILING: one phase's ring buffer + the count of pushes since reset.
 * perf() reads only the first min(n, PERF_SLOTS) slots — REAL samples only.
 * The old zero-filled ring diluted every percentile at low FPS: at 22 fps a
 * 10 s window fills ~220 of 600 slots, and the 380 zeros dragged p95 down to
 * the ~86th real percentile while p50 read as 0. */
interface PerfPhase {
    buf: Float32Array;
    n: number;
}
const PERF_SLOTS = 600;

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

/** A fresh autopilot bound to a target body (phases start at burn). */
function makeAp(targetId: string): Autopilot {
    return { targetId, active: true, phase: 'burn', eta: 0, hdg: null, tPhase: 0, hold: false, goAround: false, virtual: null };
}

/** A synthetic ghost ship drifting a canned orbit (the world is never empty). */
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

// ping shimmer seconds (set at the hit; matches render.ts's PING_FLASH)
const PING_FLASH_S = 1.25;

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
    declare dockLocal: { x: number; y: number };
    declare dockRelAngle: number;
    declare park: Park | null;
    declare lastT: number;
    declare perf: Record<string, PerfPhase>;
    declare _renderStart: number;
    declare ping: Ping;
    declare bodyHighlight: Map<string, number>;
    declare bodyArt: Map<string, BodyArt>;
    declare belt: BeltHandle;
    declare el: { soiName: HTMLElement | null; soiSpeed: HTMLElement | null; sunAlert: HTMLElement | null; minimap: HTMLCanvasElement | null };
    declare banner: Phaser.GameObjects.Text;
    declare mmT: number;
    declare menuT: number;
    declare hudText: string;
    declare ghosts: Ghost[];
    declare menuOpen: boolean;
    declare menuSel: number;
    declare selectedId: string | null;
    declare stationOpen: boolean;
    declare aboutOpen: boolean;
    declare worldGfx: Phaser.GameObjects.Graphics;
    declare orbitGfx: Phaser.GameObjects.Graphics;
    declare labels: Array<{ name: Phaser.GameObjects.Text; sub: Phaser.GameObjects.Text }>;
    declare promptBody: BodyDef | null;
    declare menuItems: HTMLElement[];
    declare fpsSmooth: number;
    declare rcsFired: RcsRecord[];
    declare pred: PredPath & { replanT: number; soiNear: string[] };
    declare menuUsed: boolean;
    declare ctlLines: Array<{ id: string; el: HTMLElement; gone: boolean }>;
    /** coarse-pointer hints: ONE line at a time, centered (the chip mode). */
    declare ctlChip: boolean;
    declare _glyphFire: boolean;
    declare _glyphPing: boolean;
    declare _glyphTarget: boolean;
    declare _glyphMatch: boolean;
    declare _ctlT: number;
    declare ctlHintsGone: boolean;

    constructor() {
        super('hub');
    }

    /** Builds the world, subsystems, the DOM HUD, the overlays and the debug handle. */
    create(): void {
        const sp = spawnPoint(Date.now() / 1000);
        this.ship = { x: sp.x, y: sp.y, vx: sp.vx, vy: sp.vy, angle: sp.angle, av: 0, spool: 0 };
        this.shipName = localStorage.getItem('solar.name') || randomName(new Set());
        this.shipColor = localStorage.getItem('solar.color') || SHIP_COLORS[0];
        this.ap = null;
        this.matching = null;
        this.target = null;
        this.dockedTo = null;
        this.dockLocal = { x: 0, y: 0 };
        this.dockRelAngle = 0;
        this.park = null;
        this.lastT = Date.now() / 1000;
        this.ping = { active: false, x: 0, y: 0, r: 0 };
        this.bodyHighlight = new Map();
        this.menuOpen = false;
        this.menuSel = 0;
        this.selectedId = null;
        this.stationOpen = false;
        this.aboutOpen = false;
        this.promptBody = null;
        this.fpsSmooth = 60;
        this.perf = {};
        this._renderStart = 0;
        for (const k of ['sim', 'predict', 'stars', 'belt', 'sun', 'pred', 'planets', 'labels', 'ships', 'dom', 'flare', 'render', 'frame']) {
            this.perf[k] = { buf: new Float32Array(PERF_SLOTS), n: 0 };
        }
        // RENDER PHASE: everything Phaser spends turning this frame's Graphics
        // commands into pixels (tessellation + GL draws) lands AFTER update()
        // returns — without this hook the JS timers understate a software-GL
        // frame by the whole render pass. In Phaser 4 the SCENE bus emits only
        // prerender/render per frame; postrender fires on the GAME bus (one
        // scene here, so game postrender == this scene's render is done).
        this.game.events.on('postrender', (): void => {
            this.perfPush('render', performance.now() - this._renderStart);
        });
        this.rcsFired = [];
        // DOM refs cached once (plan §4.5): the per-frame getElementById
        // walk went away with them; text writes below are on-change only
        this.el = {
            soiName: document.getElementById('hub-soi-name'),
            soiSpeed: document.getElementById('hub-soi-speed'),
            sunAlert: document.getElementById('hub-sunalert'),
            minimap: document.getElementById('minimap') as HTMLCanvasElement | null,
        };
        this.mmT = 0;
        this.menuT = 0;
        this.hudText = '';
        this.pred = { pts: [], closed: false, escape: false, replanT: 0, soiNear: [] };
        this.menuUsed = false;
        this.ctlLines = [];
        this.ctlChip = false;
        this.ctlHintsGone = false;
        this._glyphFire = false;
        this._glyphPing = false;
        this._glyphTarget = false;
        this._glyphMatch = false;
        this._ctlT = TUNE.CTL_SEC;
        this.showCtlHints();

        // layers, back to front
        this.orbitGfx = this.add.graphics().setDepth(1);
        drawOrbits(this.orbitGfx);
        // BAKED BELT (plan §4.2.4): rock/mote sprites, Kepler params
        // precomputed; deepest sprite layer above the orbit lines
        this.belt = bakeBelt(this);
        // BAKED BODIES (plan §4.2.2): rigid art as textures on Images at
        // depth 4: over the orbit lines (1), under the per-frame vector
        // layer (5, which still draws dots/rings/the ship over them)
        this.bodyArt = new Map(BODIES.filter((b) => b.kind !== 'belt').map((b) => [b.id, bakeBody(this, b, 'body-' + b.id)]));
        this.worldGfx = this.add.graphics().setDepth(5);
        this.labels = makeLabels(this);
        // the planet banner (docs §11): FIRE to PLAY X / X COMING SOON / ???? —
        // sits ON the planet (tracks its body), constant screen size via 1/zoom
        this.banner = this.add.text(0, 0, '', {
            fontFamily: 'Courier New', fontSize: '13px', color: '#7dffb0',
            backgroundColor: 'rgba(5, 10, 16, 0.7)', padding: { x: 10, y: 6 },
        }).setOrigin(0.5, 1).setDepth(6).setVisible(false);

        this.snd = new HubSound();
        this.input2 = new HubInput(this);
        this.input2.onMenu = (): void => { if (this.aboutOpen) { this.closeAbout(); return; } if (!this.stationOpen) this.toggleMenu(); };

        // ghosts: ?ghosts=N synthetic ships through the real flight code
        const q = new URLSearchParams(location.search).get('ghosts');
        const n = q ? Math.max(0, Math.min(30, parseInt(q, 10) || 0)) : 0;
        const t0 = Date.now() / 1000;
        this.ghosts = [];
        for (let i = 0; i < n; i++) this.ghosts.push(makeGhost(i, t0));

        this.buildMenu();
        // the contract builds #sv-info (the tabbed info block), #sv-set-frame
        // (the letterbox top row / SYSTEM tab) with its #sv-frame-extra slot,
        // and #sv-slot (the game widget): create() runs after the contract's
        // DOMContentLoaded init, so all of them exist. The hub's frame chrome
        // moves into the frame-extra slot once and stays put; the minimap
        // lives in the widget permanently.
        const toFrame = (id: string): void => {
            const el = document.getElementById(id);
            const host = document.getElementById('sv-frame-extra');
            if (el && host) host.appendChild(el);
        };
        ['hub-session', 'hub-soi-line'].forEach(toFrame);
        // the hub's system BUTTONS ride the contract's system grid (#sv-sysbtns)
        const toGrid = (id: string): void => {
            const el = document.getElementById(id);
            const host = document.getElementById('sv-sysbtn-extra');
            if (el && host) host.appendChild(el);
        };
        ['hub-fast', 'hub-list', 'hub-about'].forEach(toGrid);
        // PAUS: the contract builds it (hidden until a game is open, this CSS);
        // a tap forwards into the hosted frame: it never pauses the hub itself
        document.getElementById('sv-pause-btn')?.addEventListener('click', (): void => {
            if (!this.overlayGame) return;
            this.postToGame(this.gamePaused ? 'sv:resume' : 'sv:pausemenu');
            this.focusGame();
        });
        // any system-button tap moves focus to the hub document; give it
        // straight back so the game's keyboard never goes dark
        ['hub-fast', 'hub-list', 'hub-about', 'sv-fs', 'sv-pad-toggle'].forEach((id): void => {
            document.getElementById(id)?.addEventListener('click', (): void => {
                if (this.overlayGame) this.focusGame();
            });
        });
        const mm = document.getElementById('minimap');
        const slot = document.getElementById('sv-slot');
        if (mm && slot) slot.appendChild(mm);
        // the FAST TRAVEL button is the touch path into the menu (rows and the
        // FAST TRAVEL button are ordinary tappable elements)
        document.getElementById('hub-fast')?.addEventListener('click', (): void => {
            if (!this.stationOpen) this.toggleMenu();
        });
        document.getElementById('hub-about')?.addEventListener('click', (): void => {
            if (!this.stationOpen) this.openAbout();
        });
        document.getElementById('hub-about-close')?.addEventListener('click', (): void => this.closeAbout());
        this.buildStationPanel();
        // a11y #28: name the canvas from the page's own label, then announce
        // the hub is ready (the boot skeleton lifts on the first frame)
        const root = document.getElementById('game-container');
        const canvasLabel = root?.getAttribute('data-sv-canvas-label');
        if (root && canvasLabel) {
            root.setAttribute('role', 'img');
            root.setAttribute('aria-label', canvasLabel);
        }
        window.svAnnounce?.("You've arrived in the Solar System.  Fly to a planet and \"shoot\" to play its game.  Press escape for the fast travel menu.");
        // normal camera from frame one: the spawn sits 300 px behind the
        // station, so the station is already in frame at rest zoom (the old
        // boot framing zoomed out and snapped back on the first input)
        this.cameras.main.setZoom(0.7);

        // audio wakes on focus or the first gesture — browsers suspend the
        // context until then; after that the engine hum follows the spool
        const wake = (): void => this.snd.resume();
        window.addEventListener('focus', wake);
        document.addEventListener('visibilitychange', (): void => { if (!document.hidden) wake(); });
        window.addEventListener('pointerdown', wake, true);
        window.addEventListener('keydown', wake, true);

        // clickable minimap: select the body nearest the click (canvas
        // coords -> world, torus-wrapped)
        document.getElementById('minimap')?.addEventListener('pointerdown', (e: PointerEvent): void => {
            const mm = e.currentTarget as HTMLCanvasElement;
            const rect = mm.getBoundingClientRect();
            const px = (e.clientX - rect.left) * (mm.width / rect.width);
            const py = (e.clientY - rect.top) * (mm.height / rect.height);
            const scale = (Math.min(mm.width, mm.height) / 2 - 6) / TORUS;
            const wx = (px - mm.width / 2) / scale;
            const wy = (py - mm.height / 2) / scale;
            let best = -1;
            let bestD = Infinity;
            BODIES.forEach((b, i) => {
                const bp = bodyPos(b, Date.now() / 1000);
                const dd = wrapDelta(wx, wy, bp.x, bp.y);
                const dist = Math.hypot(dd.x, dd.y);
                if (dist < 12 / scale && dist < bestD) { best = i; bestD = dist; }
            });
            if (best >= 0) {
                const body = BODIES[best];
                this.menuSel = this.menuBodies.findIndex((x) => x.id === body.id);
                this.selectBody();
                this.toast(`TARGET: ${body.name}`);
            }
        });

        // debug handle for the smoke test + harnesses
        const scene = this;
        window.solarDebug = {
            scene(): unknown {
                return scene;
            },
            ship(): ShipState {
                return scene.ship;
            },
            audio(): string {
                return scene.snd.ctx ? scene.snd.ctx.state : 'none';
            },
            renderer(): string {
                const r = (scene.game as unknown as { renderer?: { type?: number; gl?: WebGLRenderingContext | null } }).renderer;
                let kind = !r ? 'unknown' : r.type === Phaser.CANVAS ? 'CANVAS' : 'WEBGL';
                try {
                    if (r && r.gl) {
                        const dbg = r.gl.getExtension('WEBGL_debug_renderer_info');
                        if (dbg) kind += `/${r.gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)}`;
                    }
                } catch (e) { /* the GL string is best-effort */ }
                return kind;
            },
            perf(): Record<string, PerfSummary> {
                const out: Record<string, PerfSummary> = {};
                for (const [k, ph] of Object.entries(scene.perf)) {
                    const m = Math.min(ph.n, PERF_SLOTS);
                    const arr = Array.from(ph.buf.subarray(0, m));
                    arr.sort((a, b) => a - b);
                    const q = (p: number): number => (m ? arr[Math.min(m - 1, Math.floor(p * m))] : 0);
                    let sum = 0;
                    for (const v of arr) sum += v;
                    out[k] = { n: ph.n, mean: m ? sum / m : 0, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: m ? arr[m - 1] : 0 };
                }
                return out;
            },
            perfReset(): void {
                for (const ph of Object.values(scene.perf)) ph.n = 0;
            },
            board(id: string): string {
                const b = scene.boards.get(id);
                if (!b) return '';
                return [b.daily.visible ? b.daily.text : '', b.you.visible ? b.you.text : ''].filter(Boolean).join('\n');
            },
            state(): DebugState {
                const t = Date.now() / 1000;
                const soi = soiAt(scene.ship.x, scene.ship.y, t);
                const orbiting = soi
                    && isCaptured(soi, scene.ship.x, scene.ship.y, scene.ship.vx, scene.ship.vy, t)
                    ? soi.id
                    : null;
                const station = scene.stationHintData(t);
                const cam = scene.cameras.main as Phaser.Cameras.Scene2D.Camera;
                const stp = bodyPos(bodyById('customization'), t);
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
                    stationOnScreen: cam.worldView.contains(stp.x, stp.y),
                    autopilot: !!(scene.ap && scene.ap.active),
                    apPhase: scene.ap ? scene.ap.phase : null,
                    overlayGame: scene.overlayGame ? scene.overlayGame.id : null,
                    overlayPaused: scene.gamePaused,
                };
            },
        };
        // game overlay: ESC captured on BOTH windows (a focused iframe
        // swallows the parent's keydown) toggles the frame's own pause menu —
        // the game never sees ESC, and there is no parked-in-hub state to arm
        const overlayEsc = (e: KeyboardEvent): void => {
            if (this.aboutOpen && e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                this.closeAbout();
                return;
            }
            if (this.overlayGame && e.key === 'Escape') {
                e.preventDefault();
                e.stopImmediatePropagation();
                this.postToGame(this.gamePaused ? 'sv:resume' : 'sv:pausemenu');
            }
        };
        window.addEventListener('keydown', overlayEsc, true);
        const frame = this.overlayFrame();
        frame?.addEventListener('load', (): void => {
            try {
                frame.contentWindow?.removeEventListener('keydown', overlayEsc, true);
                frame.contentWindow?.addEventListener('keydown', overlayEsc, true);
            } catch (e) { /* same-origin always fine */ }
        });
        frame?.contentWindow?.addEventListener('keydown', overlayEsc, true);
        window.addEventListener('message', (e: MessageEvent): void => {
            if (e.origin !== location.origin || !e.data || typeof e.data.type !== 'string') return;
            const f = this.overlayFrame();
            if (f && e.source && e.source !== f.contentWindow) return;   // our game frame only
            const type = e.data.type as string;
            if (type === 'sv:ready') { this.onGameReady(); return; }
            if (type === 'sv:fatal') { this.onGameFatal(String(e.data.message || 'unknown error')); return; }
            if (type === 'sv:paused') {
                this.gamePaused = !!e.data.on;
                this.setOverlayState(this.gamePaused ? 'paused' : (this.overlayBooted === this.overlayGame?.id ? 'running' : 'loading'));
                const pb = document.getElementById('sv-pause-btn');
                if (pb) pb.classList.toggle('sv-on', this.gamePaused);
                return;
            }
            if (type === 'sv:toggle') {
                // a hosted game pushed its toggle state (e.g. Platinum Belt's
                // GRIP after a physical-keyboard T): correct THIS pad's
                // sticky state (the next tap must compute its flip from the
                // game's truth) and light the button
                const id = String(e.data.id || '');
                const on = !!e.data.on;
                const w = window as unknown as { svPad?: { setToggle?(id: string, on: boolean): void } };
                try { w.svPad?.setToggle?.(id, on); } catch { /* contract older than the page */ }
                const btn = document.querySelector('#sv-btns .sv-tbtn[data-id="' + id + '"], #sv-sysbtns [data-id="' + id + '"]');
                if (btn) btn.classList.toggle('sv-on', on);
                return;
            }
            if (type === 'sv:quit') { this.endGame(); return; }
            if (type !== 'sv:score') return;
            const g = this.overlayGame;
            if (!g || !g.bestKey || typeof e.data.score !== 'number' || !Number.isFinite(e.data.score)) return;
            const score = Math.round(e.data.score);
            // a post may never LOWER the stored best. Games persist their own
            // key first (same origin): by the time the post arrives the key
            // already equals the score, so equality is the normal case; only
            // a strictly-lower post is rejected (docs §11).
            if (score < this.bestFor(g)) return;
            try { localStorage.setItem(g.bestKey, String(score)); } catch (err) { /* storage off */ }
            this.recordScore(g, score);
            this.refreshMenu();
            this.toast(`SCORE POSTED: ${g.name}`);
        });
        this.buildFlare();                     // the lens-flare ghost kit (screen space)
        this.bakeCometKit();                   // the comet kit (plan item 5): gradients + motes
        window.solarBooted = true;
        // the boot skeleton (#hub-boot) comes down at the first RENDERED frame
        //: create() runs before the canvas has drawn anything, so removing it
        // here would flash one blank frame. The timer is the safety net (if the
        // render event ever fails to fire, the skeleton must still go).
        this.events.once('render', (): void => { document.getElementById('hub-boot')?.remove(); });
        window.setTimeout((): void => document.getElementById('hub-boot')?.remove(), 2500);
    }

    // ------------------------------------------------------ DOM menu ---

    private menuBodies: BodyDef[] = [];

    /** Builds the fast-travel menu DOM (one row per destination). */
    private buildMenu(): void {
        const list = document.getElementById('menu-items');
        if (!list) return;
        this.menuItems = [];
        // SUBWAY-MAP ORDER: planets inner to outer, each planet's satellites
        // branching directly beneath it, the belt slotted between planets 4
        // and 5 — the menu reads like the system map.
        this.menuBodies = [];
        let beltPlaced = false;
        for (const b of BODIES) {
            if (b.parent !== 'sun' || b.kind === 'belt') continue;   // placed with their parent
            this.menuBodies.push(b);
            for (const s of BODIES) {
                if (s.parent === b.id) this.menuBodies.push(s);      // the moon + this planet's station
            }
            if (b.id === 'regolith' && !beltPlaced) {                // the belt: between planets 4 and 5
                this.menuBodies.push(BODIES.find((x) => x.kind === 'belt')!);
                beltPlaced = true;
            }
        }
        this.menuBodies.forEach((b, i) => {
            const row = document.createElement('button');   // a11y #28: real buttons, not divs
            row.type = 'button';
            row.className = 'hub-row'
                + (b.parent !== 'sun' ? ' sat' : '')      // satellites branch off their planet
                + (b.kind === 'belt' ? ' belt' : '')      // the belt: a dashed stop
                + (b.soon ? ' soon' : '');                // coming soon
            row.innerHTML =
                `<span class="hub-dot" style="background:${b.colors[1]}"></span>` +
                `<span class="hub-name">${b.name}</span>`;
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

    /** Opens/closes the fast-travel menu (refreshes it on open). */
    private toggleMenu(): void {
        (window as unknown as { __escLog?: string[] }).__escLog = (window as unknown as { __escLog?: string[] }).__escLog || [];
        escLog(`toggle menuOpen=${this.menuOpen}`);
        this.menuOpen = !this.menuOpen;
        if (this.menuOpen) this.menuUsed = true;   // the station hint's job is done
        const el = document.getElementById('hub-menu');
        if (el) el.classList.toggle('open', this.menuOpen);
        if (this.menuOpen) this.refreshMenu();
        window.svAnnounce?.(this.menuOpen                       // a11y #27
            ? 'Select a planet to fast travel to.'
            : 'Fast travel menu closed.');
    }

    /** Re-renders the menu rows from the live body positions/distances. */
    private refreshMenu(): void {
        // distance/ETA estimates removed — the menu is a map, not a planner
        this.menuItems.forEach((row, i) => {
            row.classList.toggle('sel', i === this.menuSel);
            row.classList.toggle('here', this.dockedTo === this.menuBodies[i].id);
            if (i === this.menuSel) row.setAttribute('aria-current', 'true');   // a11y #28
            else row.removeAttribute('aria-current');
        });
    }

    /** Launches the autopilot at the menu's selected body. */
    private selectBody(): void {
        const b = this.menuBodies[this.menuSel];
        this.selectedId = b.id;
        this.target = { kind: 'body', id: b.id };
        this._glyphTarget = true;
        const btn = document.getElementById('menu-fast');
        if (btn) btn.classList.add('ready');
        this.refreshMenu();
        window.svAnnounce?.(b.soon ? `${b.name} coming soon.` : `${b.name}.`);   // a11y #27
    }

    private overlayGame: BodyDef | null = null;
    private gamePaused = false;          // the FRAME's pause menu state (sv:paused)
    private bootTimer = 0;               // 15 s game-boot watchdog
    private overlayBooted: string | null = null;
    private boards = new Map<string, { daily: Phaser.GameObjects.Text; you: Phaser.GameObjects.Text }>(); // flank boards
    private wakeLock: { release(): Promise<void>; addEventListener(t: string, f: () => void): void } | null = null;

    /** The embedded game's iframe, or null when none is open. */
    private overlayFrame(): HTMLIFrameElement | null {
        return document.getElementById('hub-frame') as HTMLIFrameElement | null;
    }

    /** postMessage into the embedded game's frame (silently ignored before it listens). */
    private postToGame(type: string, extra: Record<string, unknown> = {}): void {
        const f = this.overlayFrame();
        if (!f || !this.overlayGame) return;
        try { f.contentWindow?.postMessage(Object.assign({ type }, extra), location.origin); } catch (e) { /* cross-origin guard */ }
    }

    /** Screen Wake Lock while a game is open: an automatic screen off must
     * not cost the session (the frame keeps its own lock too; the top-level
     * document's is the one browsers honor most readily). */
    /** Holds/clears the screen wake lock while a game overlay is up. */
    private async setWakeLock(on: boolean): Promise<void> {
        const nav = navigator as unknown as { wakeLock?: { request(kind: string): Promise<{ release(): Promise<void>; addEventListener(t: string, f: () => void): void }> } };
        if (!nav.wakeLock) return;
        if (on && !this.wakeLock && !document.hidden) {
            try {
                this.wakeLock = await nav.wakeLock.request('screen');
                this.wakeLock.addEventListener('release', (): void => { this.wakeLock = null; });
            } catch { /* unsupported / denied */ }
        } else if (!on && this.wakeLock) {
            try { await this.wakeLock.release(); } catch { /* already gone */ }
            this.wakeLock = null;
        }
    }

    // ---- pad hand-off: while a game is open, the hub's pad BECOMES that
    // game's pad. The frame runs the same contract with ?svframe=1 (bare: no
    // pad and NO chrome of its own); its declared buttons are adopted into
    // the hub's GENESIS grid, and every local joystick/button change is
    // forwarded into the frame through svPad.remote(). Its HUD rows are
    // MIRRORED into the hub's own GAME set (right column pad-on, letterbox
    // bottom row pad-off): see mirrorHud. On end the flight pad is restored.
    private readonly hubPadSpec: string = document.body.dataset.svButtons || '';
    private readonly padForward = (s: SvPadMirror): void => {
        const g = this.overlayFrame()?.contentWindow as unknown as { svPad?: { remote(s: SvPadMirror): void } } | null;
        try { g?.svPad?.remote(s); } catch (e) { /* frame navigated away */ }
    };

    // ---- the hosted HUD mirror ----------------------------------------------
    // The game updates its rows in ITS document; the hub renders clones in its
    // own GAME set. Sync: one MutationObserver per row, rAF-coalesced: each
    // flush rewrites the clone's markup (which carries the frame's live inline
    // styles, e.g. the progress-bar width) and re-freezes the frame's computed
    // VISUAL + LAYOUT styles (the game's stylesheet lives in the frame, so the
    // clone keeps the frame's look AND proportions while the contract's own
    // !important rules govern placement). Volume inputs are gone: the future
    // Settings contract owns audio preferences: so the mirror is read-only.
    private hudMirror: { obs: MutationObserver[]; root: HTMLElement } | null = null;
    private hudPairs: { src: HTMLElement; dst: HTMLElement }[] = [];
    private hudScheduled = false;
    private static readonly HUD_VISUAL = [
        'color', 'background-color', 'background-image', 'opacity', 'box-shadow', 'text-shadow',
        'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
        'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
        'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
        'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
        'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'line-height',
        'text-align', 'text-transform', 'text-decoration-color',
        'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    ];
    // LAYOUT must be frozen too: a row's children are arranged by the GAME's
    // stylesheet (e.g. phix stacks stat lines until its flex rule applies) —
    // without these the clone renders stacked/tall in the hub document and
    // reads as "multiple rows". Computed values are absolute px, so the clone
    // keeps the frame's exact proportions; the contract's !important letterbox
    // rules still govern the row's width/flex inside the hub panels.
    private static readonly HUD_LAYOUT = [
        'display', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'gap',
        'width', 'height', 'min-width', 'max-width', 'flex', 'box-sizing', 'vertical-align',
        'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'overflow',
    ];

    /** Clones the hub HUD's live readouts into the game overlay's mirror strip. */
    private mirrorHud(): void {
        const f = this.overlayFrame();
        const doc = f?.contentDocument;
        const win = f?.contentWindow;
        const set = document.getElementById('sv-set-game');
        if (!doc || !win || !set) return;
        this.unmirrorHud();
        // self-heal: drop mirror content that a contract re-parent may have
        // hoisted out of the wrapper — never stack a second copy on top of it
        set.querySelectorAll('[data-mh-row]').forEach((n) => n.remove());
        document.getElementById('sv-hudmirror')?.remove();
        const root = document.createElement('div');
        root.id = 'sv-hudmirror';
        root.dataset.svHudmirror = '1';
        const obs: MutationObserver[] = [];
        const hud = this;
        const freeze = (src: Element, dst: HTMLElement): void => {
            const cs = win.getComputedStyle(src);
            let css = '';
            for (const p of HubScene.HUD_VISUAL) {
                const v = cs.getPropertyValue(p);
                if (v) css += p + ':' + v + ';';
            }
            for (const p of HubScene.HUD_LAYOUT) {
                const v = cs.getPropertyValue(p);
                if (v) css += p + ':' + v + ';';
            }
            dst.style.cssText = css;
        };
        const deep = (src: Element, dst: HTMLElement): void => {
            freeze(src, dst);
            const ks = Array.from(src.children);
            const kd = Array.from(dst.children);
            for (let i = 0; i < ks.length && i < kd.length; i++) deep(ks[i], kd[i] as HTMLElement);
        };
        const flush = (): void => {
            hud.hudScheduled = false;
            hud.hudPairs.forEach((pr) => {
                pr.dst.innerHTML = pr.src.innerHTML;
                deep(pr.src, pr.dst);
            });
        };
        const schedule = (): void => {
            if (hud.hudScheduled) return;
            hud.hudScheduled = true;
            win.requestAnimationFrame(() => { flush(); });
        };
        Array.from(doc.querySelectorAll<HTMLElement>('[data-sv-hud]')).forEach((row) => {
            const clone = row.cloneNode(true) as HTMLElement;
            clone.removeAttribute('id');
            clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
            clone.dataset.mhRow = String(hud.hudPairs.length);
            freeze(row, clone);
            hud.hudPairs.push({ src: row, dst: clone });
            root.appendChild(clone);
            const o = new MutationObserver(schedule);
            o.observe(row, { subtree: true, childList: true, characterData: true, attributes: true });
            obs.push(o);
        });
        set.appendChild(root);
        this.hudMirror = { obs, root };
    }
    /** Stops the HUD mirroring and clears the mirror strip. */
    private unmirrorHud(): void {
        this.hudMirror?.obs.forEach((o) => o.disconnect());
        this.hudMirror?.root.remove();
        // orphans: clones the contract may have hoisted out of the wrapper —
        // they must not outlive the game (the stuck-HUD bug)
        document.querySelectorAll('#sv-set-game [data-mh-row]').forEach((n) => n.remove());
        document.getElementById('sv-hudmirror')?.remove();
        this.hudMirror = null;
        this.hudPairs = [];
        this.hudScheduled = false;   // a pending rAF flush must not block the next mirror
    }

    /** Hands the shared pad's buttons to the embedded game's needs. */
    private adoptGamePad(): void {
        const f = this.overlayFrame();
        const doc = f?.contentDocument;
        const pad = window.svPad;
        if (!doc || !pad) return;
        pad.declare(doc.body?.dataset.svButtons || '');
        pad.tip(doc.body?.dataset.svTouchHint || '');
        pad.forward(this.padForward);
        this.mirrorHud();                     // the game's HUD rides the hub's GAME set
        document.body.classList.add('sv-playing');
    }

    /** Restores the hub's own pad button layout. */
    private restoreHubPad(): void {
        const pad = window.svPad;
        pad?.declare(this.hubPadSpec);
        pad?.tip('');
        pad?.forward(null);
        this.unmirrorHud();
        document.body.classList.remove('sv-playing');
    }

    /** The session badge: LOADING / RUNNING / PAUSED / FAILED, driven by the
     * frame's handshake and sv:paused. (The pause state itself lives in the
     * frame's pause menu: there is no parked-game chip anymore.) */
    /** Drives the overlay's loading/running/paused/failed visual state. */
    private setOverlayState(state: 'loading' | 'running' | 'paused' | 'failed'): void {
        const badge = document.getElementById('hub-overlay-state');
        const text = { loading: 'LOADING…', running: 'RUNNING', paused: 'PAUSED', failed: 'FAILED TO LOAD' }[state];
        if (badge) {
            badge.textContent = text;
            badge.classList.toggle('loading', state === 'loading');
            badge.classList.toggle('running', state === 'running');
            badge.classList.toggle('paused', state === 'paused');
            badge.classList.toggle('failed', state === 'failed');
        }
    }

    /** Keyboard focus into the game frame (contract: no click needed after open/resume). */
    private focusGame(): void {
        const f = this.overlayFrame();
        if (!f) return;
        try { f.contentWindow?.focus(); } catch (e) { /* same-origin always fine */ }
        f.focus();
    }

    /** The embedded game's gameLoaded message: flip the overlay to running. */
    private onGameReady(): void {
        if (!this.overlayGame) return;
        this.overlayBooted = this.overlayGame.id;
        window.clearTimeout(this.bootTimer);
        if (!this.gamePaused) this.setOverlayState('running');
    }

    /** The embedded game's fatal message: show the failed state with the cause. */
    private onGameFatal(message: string): void {
        if (!this.overlayGame) return;
        window.clearTimeout(this.bootTimer);
        this.setOverlayState('failed');
        this.toast(`GAME ERROR: ${message.slice(0, 48)}`);
    }

    /** Top-10 personal history per game (DAILY/YOU board's YOU column). */
    private scoreList(b: BodyDef): number[] {
        if (!b.bestKey) return [];
        try {
            const raw = localStorage.getItem('solar.scores.' + b.id);
            if (raw) {
                const arr = JSON.parse(raw) as unknown;
                if (Array.isArray(arr)) return arr.map(Number).filter((n) => Number.isFinite(n)).slice(0, 10);
            }
        } catch (e) { /* storage off */ }
        const best = this.bestFor(b);
        return best > 0 ? [best] : [];
    }

    /** Records a score from the game: best-per-body and the station board. */
    private recordScore(b: BodyDef, score: number): void {
        try {
            const list = this.scoreList(b);
            list.push(score);
            list.sort((a, c) => c - a);
            localStorage.setItem('solar.scores.' + b.id, JSON.stringify(list.slice(0, 10)));
        } catch (e) { /* storage off */ }
    }

    /** Daily bests: served by hubd in phase 3: empty until then. */
    private dailyLines(_b: BodyDef): string[] {
        return [];
    }

    /** Personal bests: existing scores only: no ranks, no placeholders. */
    private personalLines(b: BodyDef): string[] {
        return this.scoreList(b).map((n) => n.toLocaleString('en-US'));
    }

    /** PARK THE LOOP while a game overlay fully covers the scene: the potato
     * profile measured the hub burning a whole frame budget (~50 ms/frame,
     * 20.8 fps) for a hidden canvas: the old 60 fps overlay reading was a
     * stale fpsSmooth, not a pause. The DOM layer (ESC chain, paused chip,
     * toasts, focus reclaim) is window-level and keeps working; the POSITION
     * SAVER reconciles the frame gap on wake: the same path as a
     * backgrounded tab. (docs/hub_performance_plan.md §4.3) */
    /** The paused-flight tick while a game overlay is up (the world idles cheaply). */
    private parkLoop(): void {
        try {
            this.scene.pause();
            this.game.loop.sleep();
        } catch (e) { /* loop not started */ }
    }

    /** Restores the live loop after an overlay closes. */
    private unparkLoop(): void {
        try {
            this.scene.resume();
            this.game.loop.wake();
        } catch (e) { /* not parked */ }
    }

    /** Opens a game in the overlay at a body: pad adoption, park, wake lock, launch. */
    private openGame(b: BodyDef): void {
        if (!b.hubPath) return;
        this.ap = null;                       // opening a game ends any autopilot
        this.overlayGame = b;
        // POSITION SAVER: the ship parks for the whole game session: derived
        // from a snapshot (a circular ride around its current frame) instead
        // of integrating, so it is exactly where its orbit says when the
        // player comes back. Stations keep the rigid dock instead.
        this.park = parkSnapshot(this.ship, Date.now() / 1000);
        this.input2.setInputLocked(true);     // the hub's own flight idles underneath
        this.snd.duck(true);
        this.snd.quiet();                     // the loops must not hum under the game
        const f = this.overlayFrame();
        if (!f) return;
        const title = document.getElementById('hub-overlay-title');
        if (title) title.textContent = b.name;
        this.gamePaused = false;              // a fresh open is never paused
        this.setOverlayState('running');
        const url = new URL(f.src, location.origin);
        if (url.pathname !== b.hubPath) {     // fresh boot: LOADING until sv:ready
            f.src = b.hubPath + '?svframe=1';  // hosted: the frame renders bare
            this.overlayBooted = null;
            this.setOverlayState('loading');
            window.clearTimeout(this.bootTimer);
            this.bootTimer = window.setTimeout((): void => {
                if (this.overlayGame === b && this.overlayBooted !== b.id) {
                    this.setOverlayState('failed');
                }
            }, 15000);
        } else {
            this.setOverlayState('running');  // same game resumes in place
        }
        // the hub's pad becomes the game's pad — adopted now (resume in place)
        // and again after a fresh boot's load (the frame document is new)
        this.adoptGamePad();
        f.addEventListener('load', (): void => this.adoptGamePad(), { once: true });
        f.addEventListener('load', (): void => {
            try { f.contentWindow?.focus(); } catch (e) { /* same-origin always fine */ }
            f.focus();
        }, { once: true });
        document.getElementById('hub-overlay')?.classList.add('open');
        this.postToGame('sv:resume');         // no-op on a fresh boot
        this.toast(`PLAYING: ${b.name}`);
        this.parkLoop();                      // the game owns the frame budget now
        void this.setWakeLock(true);          // an auto screen-off must not end the session
    }

    /** Closes the overlay: restore pad/HUD/loop and re-center the camera. */
    private endGame(): void {
        if (!this.overlayGame) return;
        this.postToGame('sv:pause');
        this.gamePaused = false;
        this.overlayGame = null;
        this.overlayBooted = null;
        this.park = null;                     // unpark: resume on the derived state
        window.clearTimeout(this.bootTimer);
        this.setOverlayState('loading');      // badge cleared until the next game
        this.snd.duck(false);
        this.restoreHubPad();                 // the flight pad back
        this.input2.setInputLocked(false);
        const f = this.overlayFrame();
        if (f) f.src = 'about:blank';         // teardown: a later FIRE boots fresh
        document.getElementById('hub-overlay')?.classList.remove('open');
        window.focus();
        this.toast('GAME ENDED');
        this.unparkLoop();
        void this.setWakeLock(false);
    }

    /** The player's best recorded score at a body (0 when none). */
    private bestFor(b: BodyDef): number {
        if (!b.bestKey) return 0;
        try { return parseInt(localStorage.getItem(b.bestKey) || '0', 10) || 0; } catch (e) { return 0; }
    }

    /** Opens the fast-travel menu and targets the selection. */
    private startFastTravel(): void {
        const b = this.menuBodies[this.menuSel];
        const t = Date.now() / 1000;
        this.ap = makeAp(b.id);
        if (b.kind === 'belt') this.ap.virtual = beltTarget(this.ship.x, this.ship.y, t);
        this.matching = null;
        this.dockedTo = null;
        this.selectedId = b.id;
        this.toast(`FAST TRAVEL: ${b.name}`);
        if (this.menuOpen) this.toggleMenu();
    }

    /** Starts a match-speed approach at the current target. */
    private startMatch(): void {
        if (!this.target) { this.toast('NO TARGET: CLICK A PLANET OR SHIP'); return; }
        // MATCH SPEED is a LOCAL rendezvous tool: the target must share your
        // SOI, and the SOI's origin body itself is excluded (killing your own
        // orbit's frame is not a maneuver).
        const t = Date.now() / 1000;
        const soi = soiAt(this.ship.x, this.ship.y, t);
        if (this.target.kind === 'body') {
            const b = bodyById(this.target.id);
            const op = soi ? bodyPos(soi, t) : null;
            const inSoi = (x: BodyDef): boolean => {
                if (!soi || !op) return false;
                const p = bodyPos(x, t);
                return Math.hypot(p.x - op.x, p.y - op.y) < soi.soi;
            };
            if (b.kind === 'belt' || b.id === (soi ? soi.id : '') || !inSoi(b)) {
                this.toast(soi ? `MATCH SPEED: ${b.name} IS NOT IN THIS SOI` : 'MATCH SPEED: NO SHARED SOI');
                return;
            }
        }
        this.matching = this.target.kind === 'body'
            ? { kind: 'body', id: this.target.id, index: -1 }
            : { kind: 'ghost', id: '', index: this.target.index };
        this.ap = null;
        this.dockedTo = null;
        this.toast(`MATCH SPEED: ${this.targetName()}`);
    }

    /** The current target's display name (or the fallback label). */
    private targetName(): string {
        const tgt = this.target;
        if (!tgt) return '';
        if (tgt.kind === 'body') return bodyById(tgt.id).name;
        return this.ghosts[tgt.index]?.name || 'SHIP';
    }

    /** The current target's velocity (zero without a target). */
    private targetVel(): { x: number; y: number } {
        const tgt = this.target;
        if (!tgt) return { x: 0, y: 0 };
        const t = Date.now() / 1000;
        if (tgt.kind === 'body') return bodyVel(bodyById(tgt.id), t);
        const g = this.ghosts[tgt.index];
        return { x: g.ship.vx, y: g.ship.vy };
    }

    /** Shows a toast line for a few seconds. */
    private toast(msg: string): void {
        window.svAnnounce?.(msg);                    // a11y #27: toasts are announcements
        const el = document.getElementById('hub-toast');
        if (!el) return;
        el.textContent = msg;
        el.classList.add('show');
        window.clearTimeout((this as { toastTimer?: number }).toastTimer);
        (this as { toastTimer?: number }).toastTimer = window.setTimeout((): void => el.classList.remove('show'), 2600);
    }

    /** A docked-mode float text in the station's palette. */
    private dockedFloat(msg: string, color: string): void {
        window.svAnnounce?.(msg);                    // a11y #27: dock floats are announcements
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

    // ------------------------------------------------- control hints ---

    // the control tutorial: a right-side DOM list, one line per control,
    // each line fading when its control is first used; the whole list fades
    // after CTL_SEC seconds (docs/solar_system.md, the nit pass)
    /** Shows the level-1 control hint glyphs around the ship. */
    showCtlHints(): void {
        const host = document.getElementById('hub-controls');
        if (!host) return;
        host.classList.remove('hide');
        host.innerHTML = '';
        const coarse = window.matchMedia('(pointer: coarse)').matches;
        this.ctlChip = coarse;
        host.classList.toggle('chip', coarse);
        const defs = coarse
            ? [['DRAG', 'MANEUVER'], ['ROT L / ROT R', 'ROTATE'], ['ENG', 'MAIN ENGINE'], ['FIRE', 'TARGET / PLAY'], ['PING', 'RADAR'], ['MATCH', 'MATCH SPEED']]
            : [['W A S D', 'MANEUVER'], ['Q E', 'ROTATE'], ['SHIFT', 'MAIN ENGINE'], ['SPACE', 'FIRE / DOCK MENU'], ['R', 'RADAR PING'], ['T', 'MATCH SPEED / DOCK'], ['ESC', 'FAST TRAVEL MENU']];
        const ids = coarse
            ? ['wasd', 'qe', 'shift', 'fire', 'ping', 'match']
            : ['wasd', 'qe', 'shift', 'fire', 'ping', 'match', 'esc'];
        this.ctlLines = defs.map(([key, act], i) => {
            const el = document.createElement('div');
            el.innerHTML = `<b>${key}</b>: ${act}`;
            host.appendChild(el);
            return { id: ids[i], el, gone: false };
        });
        if (coarse) this.refreshChip();
        this.ctlHintsGone = false;
        this._ctlT = TUNE.CTL_SEC;
    }

    // chip mode: the pad buttons already carry their own labels, so six lines
    // stacked beside the planet banner was visual noise on a phone (and it
    // collided with the banner). ONE hint shows at a time, centered above the
    // game view on a dark chip; each fades to the next as it is first used.
    /** Refreshes the target info chip (name, distance, relative speed). */
    private refreshChip(): void {
        let shown = 0;
        for (const line of this.ctlLines) {
            const on = !line.gone && shown === 0;
            line.el.classList.toggle('on', on);
            if (on) shown++;
        }
    }

    /** Dismisses each control hint as its key is actually used. */
    updateCtlHints(dt: number, used: { wasd: boolean; qe: boolean; shift: boolean; fire: boolean; ping: boolean; target: boolean; match: boolean; esc: boolean }): void {
        const host = document.getElementById('hub-controls');
        if (!host) return;
        let left = 0;
        for (const line of this.ctlLines) {
            if (line.gone) continue;
            if (used[line.id as keyof typeof used] || this._ctlT <= 0) {
                line.gone = true;
                line.el.classList.add('gone');
                continue;
            }
            left++;
        }
        if (this.ctlChip) this.refreshChip();
        this._ctlT -= dt;
        if (!left || this._ctlT <= 0) {
            this.ctlHintsGone = true;
            host.classList.add('hide');
        }
    }

    /** Fades and drops every control hint. */
    hideCtlHints(): void {
        const host = document.getElementById('hub-controls');
        if (host) host.classList.add('hide');
        this.ctlHintsGone = true;
    }

    // ------------------------------------------------ station panel ---

    /** Builds the station panel DOM (customization + the Numero board). */
    private buildStationPanel(): void {
        const sw = document.getElementById('st-swatches');
        if (sw) {
            const colors = SHIP_COLORS.map((c, i) => [c, SHIP_COLOR_NAMES[i] ?? `color ${i + 1}`] as const);
            colors.forEach(([c, label]) => {
                const d = document.createElement('button');
                d.type = 'button';
                d.className = 'swatch';
                d.style.background = c;
                d.title = 'Ship color: ' + label;
                d.setAttribute('aria-label', 'Ship color: ' + label);
                d.setAttribute('aria-pressed', String(c === this.shipColor));
                d.addEventListener('click', (): void => {
                    this.shipColor = c;
                    localStorage.setItem('solar.color', c);
                    sw.querySelectorAll('.swatch').forEach((x) => {
                        x.classList.remove('sel');
                        x.setAttribute('aria-pressed', 'false');
                    });
                    d.classList.add('sel');
                    d.setAttribute('aria-pressed', 'true');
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
        document.getElementById('st-close')?.addEventListener('click', (): void => this.closeStation());
    }

    /** Opens the station modal (locks flight input, ducks the audio). */
    private openStation(): void {
        this.stationOpen = true;
        this.input2.setInputLocked(true);
        const el = document.getElementById('hub-station');
        if (el) el.classList.add('open');
        const title = document.getElementById('st-title');
        if (title) title.textContent = 'CUSTOMIZATION';
        (document.getElementById('st-name') as HTMLInputElement | null)?.focus();   // a11y #28
        window.svAnnounce?.('Pick a callsign and a color for your spaceship.');
    }

    /** Closes the station modal and restores input. */
    private closeStation(): void {
        this.stationOpen = false;
        this.input2.setInputLocked(false);
        const el = document.getElementById('hub-station');
        if (el) el.classList.remove('open');
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();   // a11y #28
        window.svAnnounce?.('Back to flight.');
    }

    /** Opens the About dialog: the list site's about page, framed. */
    private openAbout(): void {
        if (this.aboutOpen) return;
        this.aboutOpen = true;
        document.getElementById('hub-about-panel')?.classList.add('open');
        const frame = document.getElementById('hub-about-frame') as HTMLIFrameElement | null;
        if (frame && !frame.src) frame.src = '/list/about.html';
    }

    /** Closes the About dialog. */
    private closeAbout(): void {
        if (!this.aboutOpen) return;
        this.aboutOpen = false;
        document.getElementById('hub-about-panel')?.classList.remove('open');
        window.svAnnounce?.('Back to flight.');
    }

    /** Dock at `b` in place: record the dock in the STATION'S LOCAL FRAME —
     * pixel + relative nose angle: drop every controller, chime. While
     * docked the ship rides that pixel and rotates with the station (the
     * update loop replays the local dock through the station's tidal-lock
     * angle). Shared by the T dock and opening the customization panel. */
    /** Docks at a body: capture the ship into the station's park state. */
    private dockAt(b: BodyDef): void {
        if (this.dockedTo === b.id) return;
        const t = Date.now() / 1000;
        const p = bodyPos(b, t);
        const A = b.theta0 + b.omega * t;        // the station's tidal-lock angle
        const ca = Math.cos(-A), sa = Math.sin(-A);
        const wx = this.ship.x - p.x, wy = this.ship.y - p.y;
        this.dockLocal = { x: wx * ca - wy * sa, y: wx * sa + wy * ca };
        this.dockRelAngle = angDiff(this.ship.angle, A);
        this.dockedTo = b.id;
        this.ap = null;
        this.matching = null;
        this.snd.resume();
        this.snd.dock();
        this.dockedFloat(`DOCKED: ${b.name}`, '#7dffb0');
        window.svAnnounce?.('Docked.');   // a11y #27
    }

    /** The interact action: dock when in range, else explain what's missing. */
    private interact(): void {
        if (this.aboutOpen) { this.closeAbout(); return; }
        if (this.stationOpen) { this.closeStation(); return; }
        const b = this.dockedTo ? bodyById(this.dockedTo) : this.promptBody;
        if (!b) return;
        if (b.soon) {
            // coming soon beats everything: no docking, no panels, no launch
            this.toast(`${b.name}: COMING SOON`);
            return;
        }
        if (b.kind === 'station') {
            this.dockAt(b);                      // interacting docks you
            if (b.id === 'numero') {
                // numero has no customization: the interaction IS the game
                // link: dock and launch the window in the same gesture
                this.toast('NUMERO: OPENING');
                if (b.url) window.open(b.url, '_blank', 'noopener');
                return;
            }
            this.openStation();
            return;
        }
        if (b.hubPath) {
            // a game that is merely PAUSED stays parked under its overlay —
            // the pause menu (ESC / PAUS) is the only way back into it, and
            // QUIT is the only way out. Firing at the planet boots it fresh.
            this.openGame(b);
            return;
        }
    }

    /** Station tutorial hint state: shows near the customization station until
     * the player has opened the fast-travel menu once (session flag). */
    /** The station approach hint's live data (shown/glyphs/distance). */
    stationHintData(t: number): { hint: boolean; glyphs: number; dist: number } {
        const st = bodyById('customization');
        const p = bodyPos(st, t);
        const dist = Math.hypot(this.ship.x - p.x, this.ship.y - p.y);
        return {
            hint: !this.menuUsed && dist < 1200,
            glyphs: this.ctlLines.filter((l) => !l.gone).length,
            dist,
        };
    }

    private flareGhosts: Phaser.GameObjects.Image[] = [];
    private flareStreak: Phaser.GameObjects.Image | null = null;
    private sunLayers: Phaser.GameObjects.Image[] = [];
    declare comet: {
        core: Phaser.GameObjects.Image;
        coma: Phaser.GameObjects.Image;
        tail: Phaser.GameObjects.Image[];
        motes: Phaser.GameObjects.Image[];
    };

    /** Canvas-texture factory shared by the flare kit and the comet kit. */
    private mkTex(key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): void {
        if (this.textures.exists(key)) this.textures.remove(key);
        const tex = this.textures.createCanvas(key, w, h);
        if (!tex) return;
        paint(tex.getContext());
        tex.refresh();
    }

    /** The lens-flare asset kit: soft radial glow, ring ghost, anamorphic
     * streak — real gradient textures, drawn additively in screen space. */
    /** Bakes the sun flare's sprite kit (beams + halo). */
    private buildFlare(): void {
        const mk = (key: string, w: number, h: number, paint: (ctx: CanvasRenderingContext2D) => void): void => this.mkTex(key, w, h, paint);
        mk('flare-soft', 256, 256, (ctx) => {
            const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
            g.addColorStop(0, 'rgba(255,255,255,1)');
            g.addColorStop(0.22, 'rgba(255,246,220,0.6)');
            g.addColorStop(0.55, 'rgba(255,216,150,0.2)');
            g.addColorStop(1, 'rgba(255,216,150,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 256, 256);
        });
        mk('flare-ring', 256, 256, (ctx) => {
            const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
            g.addColorStop(0.58, 'rgba(255,255,255,0)');
            g.addColorStop(0.72, 'rgba(255,255,255,0.9)');
            g.addColorStop(0.84, 'rgba(255,255,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 256, 256);
        });
        mk('flare-streak', 512, 96, (ctx) => {
            const h = ctx.createLinearGradient(0, 0, 512, 0);
            h.addColorStop(0, 'rgba(255,240,200,0)');
            h.addColorStop(0.5, 'rgba(255,240,200,0.95)');
            h.addColorStop(1, 'rgba(255,240,200,0)');
            ctx.fillStyle = h;
            ctx.fillRect(0, 0, 512, 96);
            ctx.globalCompositeOperation = 'destination-in';
            const v = ctx.createLinearGradient(0, 0, 0, 96);
            v.addColorStop(0, 'rgba(0,0,0,0)');
            v.addColorStop(0.5, 'rgba(0,0,0,1)');
            v.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = v;
            ctx.fillRect(0, 0, 512, 96);
        });
        // the sun's own kit: boiling plasma, blinding point, coronal tongue
        mk('sun-hot', 256, 256, (ctx) => {
            const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
            g.addColorStop(0, 'rgba(255,255,255,1)');
            g.addColorStop(0.16, 'rgba(255,255,240,0.95)');
            g.addColorStop(0.3, 'rgba(255,220,150,0.4)');
            g.addColorStop(0.5, 'rgba(255,180,80,0.1)');
            g.addColorStop(1, 'rgba(255,180,80,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 256, 256);
        });
        mk('sun-plasma', 256, 256, (ctx) => {
            const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
            g.addColorStop(0, 'rgba(255,244,204,0.95)');
            g.addColorStop(0.45, 'rgba(255,184,96,0.55)');
            g.addColorStop(1, 'rgba(255,140,60,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 256, 256);
        });
        mk('sun-tongue', 128, 384, (ctx) => {
            // teardrop flame: bright base at the bottom edge, fading tip
            const g = ctx.createRadialGradient(64, 384, 0, 64, 384, 372);
            g.addColorStop(0, 'rgba(255,250,224,0.95)');
            g.addColorStop(0.35, 'rgba(255,196,110,0.5)');
            g.addColorStop(0.7, 'rgba(255,150,70,0.16)');
            g.addColorStop(1, 'rgba(255,150,70,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 128, 384);
            ctx.globalCompositeOperation = 'destination-in';
            const v = ctx.createLinearGradient(0, 0, 0, 384);
            v.addColorStop(0, 'rgba(0,0,0,0)');
            v.addColorStop(0.35, 'rgba(0,0,0,0.5)');
            v.addColorStop(1, 'rgba(0,0,0,1)');
            ctx.fillStyle = v;
            ctx.fillRect(0, 0, 128, 384);
            const hh = ctx.createLinearGradient(0, 0, 128, 0);
            hh.addColorStop(0, 'rgba(0,0,0,0)');
            hh.addColorStop(0.5, 'rgba(0,0,0,1)');
            hh.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = hh;
            ctx.fillRect(0, 0, 128, 384);
        });
        for (let i = 0; i < 7; i++) {
            this.flareGhosts.push(this.add.image(0, 0, 'flare-soft')
                .setBlendMode(Phaser.BlendModes.ADD).setScrollFactor(0)
                .setDepth(950).setVisible(false));
        }
        this.flareStreak = this.add.image(0, 0, 'flare-streak')
            .setBlendMode(Phaser.BlendModes.ADD).setScrollFactor(0)
            .setDepth(951).setVisible(false);
        // the sun: 6 boiling plasma blobs, 1 blinding point, 1 hard rim,
        // 6 coronal tongues, 2 chromatic fringes, 1 full-frame sensor wash
        const addSun = (key: string): Phaser.GameObjects.Image =>
            this.add.image(0, 0, key).setBlendMode(Phaser.BlendModes.ADD)
                .setScrollFactor(0).setDepth(945).setVisible(false);
        for (let i = 0; i < 6; i++) this.sunLayers.push(addSun('sun-plasma'));
        this.sunLayers.push(addSun('sun-hot'));
        const rim = addSun('flare-ring');
        rim.setDepth(944);
        this.sunLayers.push(rim);
        for (let i = 0; i < 6; i++) {
            const img = addSun('sun-tongue');
            img.setOrigin(0.5, 1);
            this.sunLayers.push(img);
        }
        const chromaR = addSun('sun-hot'); chromaR.setTint(0xff7070); this.sunLayers.push(chromaR);
        const chromaC = addSun('sun-hot'); chromaC.setTint(0x70e0ff); this.sunLayers.push(chromaC);
        const wash = addSun('flare-soft'); wash.setDepth(940); this.sunLayers.push(wash);
    }

    /** The sun: a roiling mass of additive gradient sprites — boiling plasma
     * blobs, coronal tongues licking outward, a blinding point, a hard rim,
     * chromatic fringing and the full-frame sensor wash. No vector lines.
     * scrollFactor 0 removes camera SCROLL but not camera ZOOM — every
     * position and scale here is mapped through the inverse zoom transform
     * (about the screen center, the zoom pivot) so the composition lands in
     * true screen space at any zoom. */
    /** The sun's screen pass: the core disc and the rotating flare, if visible. */
    private drawSunPass(t: number, cam: Phaser.Cameras.Scene2D.Camera): void {
        const z = cam.zoom;
        const W = this.scale.width, H = this.scale.height;
        const sx = -cam.scrollX * z, sy = -cam.scrollY * z;   // world origin -> screen
        const comp = (x: number, y: number): { x: number; y: number } => ({
            x: x / z,
            y: y / z,
        });
        const on = sx > -W && sx < W * 2 && sy > -H && sy < H * 2;
        const vis = sunSwamp(cam.worldView);
        const R = 88 * z;                              // world radius -> screen
        const L = this.sunLayers;
        const n = (i: number, sp: number, ph: number): number =>
            Math.sin(t * sp + i * 2.4 + ph) * Math.sin(t * sp * 0.53 + i * 1.71);
        const set = (i: number, fn: (img: Phaser.GameObjects.Image) => void): void => {
            const img = L[i];
            if (!img) return;
            if (!on || vis < 0.02) { img.setVisible(false); return; }
            img.setVisible(true);
            fn(img);
        };
        // 0-5: boiling plasma blobs, each on its own noise channel
        for (let i = 0; i < 6; i++) {
            set(i, (img) => {
                const p = comp(sx + n(i, 2.2, i * 1.3) * R * 0.3, sy + n(i, 1.9, i * 2.7) * R * 0.3);
                img.setTint(i % 2 ? 0xffd890 : 0xfff0c8)
                    .setPosition(p.x, p.y)
                    .setScale(R * (0.9 + 0.35 * n(i, 3.1, i * 5)) / 256 / z)
                    .setAlpha(0.55 + 0.2 * n(i, 4.3, i * 7));
            });
        }
        // 6: the blinding point
        set(6, (img) => {
            const p = comp(sx, sy);
            img.setTint(0xffffff).setPosition(p.x, p.y)
                .setScale(R * (2.1 + 0.5 * n(6, 3.7, 0)) / 256 / z)
                .setAlpha(0.95);
        });
        // 7: the hard rim
        set(7, (img) => {
            const p = comp(sx, sy);
            img.setTint(0xffd76e).setPosition(p.x, p.y)
                .setScale(R * 2.6 / 256 / z)
                .setAlpha(0.5 + 0.25 * n(7, 2.9, 1));
        });
        // 8-13: coronal tongues: base at the rim, flickering outward
        for (let i = 0; i < 6; i++) {
            set(8 + i, (img) => {
                const a = (i / 6) * Math.PI * 2 + t * 0.06;
                const len = R * (0.9 + 1.3 * (0.5 + 0.5 * Math.sin(t * (1.1 + i * 0.31) + i * 2.2)));
                const p = comp(sx + Math.cos(a) * R * 0.92, sy + Math.sin(a) * R * 0.92);
                img.setTint(i % 2 ? 0xffc068 : 0xffe6a8)
                    .setRotation(a + Math.PI / 2)
                    .setPosition(p.x, p.y)
                    .setScale(R * (0.34 + 0.2 * Math.sin(t * 0.8 + i)) / 128 / z, len / 384 / z)
                    .setAlpha(0.34 + 0.22 * Math.sin(t * (2.2 + i * 0.4) + i));
            });
        }
        // 14-15: chromatic fringing: the optics can't keep the colors together
        set(14, (img) => {
            const p = comp(sx + 3 + 2 * n(14, 5.3, 2), sy + n(14, 4.1, 5));
            img.setTint(0xff7070).setPosition(p.x, p.y)
                .setScale(R * 1.9 / 256 / z).setAlpha(0.3 * Math.min(1, vis * 1.4));
        });
        set(15, (img) => {
            const p = comp(sx - 3 - 2 * n(15, 4.7, 3), sy - n(15, 5.1, 1));
            img.setTint(0x70e0ff).setPosition(p.x, p.y)
                .setScale(R * 1.9 / 256 / z).setAlpha(0.3 * Math.min(1, vis * 1.4));
        });
        // 16: the full-frame sensor wash
        set(16, (img) => {
            const p = comp(W / 2, H / 2);
            img.setTint(0xfff3cf)
                .setPosition(p.x, p.y).setScale(Math.max(W, H) * 2 / 256 / z)
                .setAlpha(0.34 * vis);
        });
    }

    /** The flare pass: project the sun to screen space and run a ghost chain
     * along the sun-center axis — soft discs and chromatic rings at fixed
     * fractions, an anamorphic streak across the sun, all breathing on the
     * same noise channels as the vector sun, alpha driven by how much the
     * sun swamps the camera. */
    /** Draws the sun flare sprites (screen-space, additive). */
    private drawFlare(t: number): void {
        const cam = this.cameras.main as Phaser.Cameras.Scene2D.Camera;
        const z = cam.zoom;
        const W = this.scale.width, H = this.scale.height;
        const sx = -cam.scrollX * z, sy = -cam.scrollY * z;   // world origin on screen
        const comp = (x: number, y: number): { x: number; y: number } => ({
            x: x / z,
            y: y / z,
        });
        const on = sx > -W * 0.9 && sx < W * 1.9 && sy > -H * 0.9 && sy < H * 1.9;
        const vis = sunSwamp(cam.worldView);
        const ax = sx - W / 2, ay = sy - H / 2;
        const GHOSTS: Array<{ k: number; key: string; scale: number; tint: number; alpha: number }> = [
            { k: 0, key: 'flare-soft', scale: 2.6, tint: 0xffffff, alpha: 0.9 },
            { k: -0.35, key: 'flare-ring', scale: 0.55, tint: 0x9fe8ff, alpha: 0.3 },
            { k: 0.3, key: 'flare-soft', scale: 0.35, tint: 0xffd2a0, alpha: 0.35 },
            { k: 0.55, key: 'flare-ring', scale: 0.95, tint: 0xcdb4ff, alpha: 0.28 },
            { k: 0.85, key: 'flare-soft', scale: 0.62, tint: 0xa0ffe0, alpha: 0.26 },
            { k: 1.2, key: 'flare-ring', scale: 1.5, tint: 0xffe0b0, alpha: 0.22 },
            { k: 1.5, key: 'flare-soft', scale: 1.15, tint: 0xfff2c8, alpha: 0.2 },
        ];
        this.flareGhosts.forEach((img, i) => {
            const gh = GHOSTS[i];
            if (!gh || !on || vis < 0.02) { img.setVisible(false); return; }
            const wob = Math.sin(t * (1.3 + i * 0.53) + i * 2.1);
            // the chain runs FROM THE SUN through the screen center: k=0 sits
            // exactly on the sun, k=1 on the center, beyond = past it
            const p = comp(sx - ax * gh.k, sy - ay * gh.k);
            img.setTexture(gh.key).setTint(gh.tint).setVisible(true)
                .setPosition(p.x, p.y)
                .setScale(gh.scale * (1 + 0.06 * wob) / z)
                .setAlpha(gh.alpha * Math.min(1, vis * 1.2) * (0.8 + 0.2 * wob));
        });
        const st = this.flareStreak;
        if (st) {
            if (!on || vis < 0.02) st.setVisible(false);
            else {
                const p = comp(sx, sy);
                st.setVisible(true).setPosition(p.x, p.y)
                    .setScale((0.9 + 0.5 * Math.sin(t * 1.7)) * Math.min(2.2, 0.6 + vis * 2) / z, 1 / z)
                    .setAlpha(0.22 + 0.2 * Math.sin(t * 2.9) * Math.sin(t * 1.31));
            }
        }
    }

    /** COMET KIT (plan item 5): baked gradients — a hot core, a soft icy
     * coma, three teardrop tail streaks — plus a dozen drifting motes for
     * the particle read. All additive quads (<= 18), culled with the tail in
     * mind; potato cost is a rounding error next to the sun's 25 sprites. */
    /** Bakes the comet's kit (nucleus + tail sprites). */
    private bakeCometKit(): void {
        this.mkTex('comet-core', 32, 32, (ctx) => {
            const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
            g.addColorStop(0, 'rgba(255,255,255,1)');
            g.addColorStop(0.35, 'rgba(223,238,255,0.65)');
            g.addColorStop(1, 'rgba(159,220,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 32, 32);
        });
        this.mkTex('comet-coma', 128, 128, (ctx) => {
            const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
            g.addColorStop(0, 'rgba(223,238,255,0.55)');
            g.addColorStop(0.45, 'rgba(159,220,255,0.22)');
            g.addColorStop(1, 'rgba(159,220,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, 128, 128);
        });
        this.mkTex('comet-tail', 256, 64, (ctx) => {
            // a true taper: the streak's half-height shrinks head→tip
            // ((1-u)^1.25), brightness falls off faster ((1-u)^1.6), and the
            // leading ~6px fade in so the head is ROUND: the old texture was
            // a straight-edged rectangle (hard vertical cut at the head). The
            // palette lerps head-blue toward tip-cyan like before.
            for (let x = 0; x < 256; x++) {
                const u = x / 255;
                const half = 30 * Math.pow(1 - u, 1.25);
                const a = 0.85 * Math.pow(1 - u, 1.6) * Math.min(1, (x + 2) / 6);
                const r = Math.round(223 - 64 * u), g2 = Math.round(238 - 18 * u);
                ctx.fillStyle = 'rgba(' + r + ',' + g2 + ',255,' + a.toFixed(3) + ')';
                ctx.fillRect(x, 32 - half, 1, half * 2);
            }
            ctx.globalCompositeOperation = 'destination-in';
            const v = ctx.createLinearGradient(0, 0, 0, 64);
            v.addColorStop(0, 'rgba(0,0,0,0)');
            v.addColorStop(0.5, 'rgba(0,0,0,1)');
            v.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = v;
            ctx.fillRect(0, 0, 256, 64);
        });
        this.comet = {
            core: this.add.image(0, 0, 'comet-core').setBlendMode(Phaser.BlendModes.ADD).setDepth(3).setVisible(false),
            coma: this.add.image(0, 0, 'comet-coma').setBlendMode(Phaser.BlendModes.ADD).setDepth(3).setVisible(false),
            tail: [0, 1, 2].map(() => this.add.image(0, 0, 'comet-tail').setBlendMode(Phaser.BlendModes.ADD).setDepth(3).setVisible(false)),
            motes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => this.add.image(0, 0, 'mote').setBlendMode(Phaser.BlendModes.ADD).setDepth(3).setVisible(false).setName(`comet-mote-${i}`)),
        };
    }

    /** The comet: anti-sun axis, tail fans slightly, everything scales with
     * cometPos's tail length (40 -> 700 px as it nears the sun), gentle
     * flicker on the coma, motes drift down the tail and fade. Culls with an
     * 800 px margin so the tail never pops at the frame edge. */
    /** Draws the comet and its sunward tail, fading with distance. */
    private drawCometKit(t: number, cam: Phaser.Cameras.Scene2D.Camera): void {
        const c = cometPos(t);
        const d = Math.hypot(c.x, c.y) || 1;
        const ux = c.x / d, uy = c.y / d;          // anti-sunward unit
        const ang = Math.atan2(uy, ux);
        const view = cam.worldView;
        const on = c.x > view.x - 900 && c.x < view.x + view.width + 900
            && c.y > view.y - 900 && c.y < view.y + view.height + 900;
        const kit = this.comet;
        if (!on) {
            kit.core.setVisible(false);
            kit.coma.setVisible(false);
            kit.tail.forEach((img) => img.setVisible(false));
            kit.motes.forEach((img) => img.setVisible(false));
            return;
        }
        const flick = 0.8 + 0.2 * Math.sin(t * 2.3) * Math.sin(t * 1.7 + 1);
        kit.core.setVisible(true).setPosition(c.x, c.y).setScale(0.8 + c.tail / 500).setAlpha(0.95);
        kit.coma.setVisible(true).setPosition(c.x, c.y).setScale(1.4 + c.tail / 300).setAlpha(0.45 * flick);
        const fan = [-0.18, 0, 0.18];
        kit.tail.forEach((img, i) => {
            const a = ang + fan[i];
            const len = c.tail * (1 - Math.abs(fan[i]) * 2);
            img.setVisible(true)
                .setPosition(c.x + Math.cos(a) * len * 0.5, c.y + Math.sin(a) * len * 0.5)
                .setRotation(a)
                .setScale(Math.max(0.05, len / 256), Math.max(0.1, (1 - Math.abs(fan[i]) * 1.6) * (1 + 0.15 * Math.sin(t * 3.1 + i * 2.1))))
                .setAlpha((0.3 + 0.22 * flick) * (1 - Math.abs(fan[i]) * 1.4));
        });
        kit.motes.forEach((img, i) => {
            const ph = (t * (0.22 + (i % 5) * 0.05) + i * 0.137) % 1;   // 0..1 down the tail
            const spread = (0.1 + 0.55 * ph) * (i % 2 ? 1 : -1) * (12 + (i % 7) * 5);
            const along = ph * c.tail;
            const mx = c.x + Math.cos(ang) * along - Math.sin(ang) * spread;
            const my = c.y + Math.sin(ang) * along + Math.cos(ang) * spread;
            img.setVisible(true).setPosition(mx, my).setScale(0.35 + ph * 0.5).setAlpha(0.65 * (1 - ph) * flick);
        });
    }

    // ------------------------------------------------------- update ---

    /** The frame: input, autopilot, the sim step, dock/game handoffs, the camera and the render. */
    override update(_time: number, delta: number): void {
        this.perfPush('frame', delta);           // the raw rAF frame interval
        const dt = Math.min(delta / 1000, TUNE.DT_MAX);
        const t = Date.now() / 1000;
        const eph = buildEphem(t);               // one ephemeris build per frame
        const pSim = performance.now();
        this.fpsSmooth += ((1000 / Math.max(delta, 1)) - this.fpsSmooth) * 0.05;

        // POSITION SAVER: while a game scene is open the ship is DERIVED from
        // its park snapshot (a circular ride around its frame), never
        // integrated. And any frame GAP — a backgrounded tab freezes rAF
        // while the ephemerides run on wall clock — reconciles the stale
        // state through the same saver, so the integrated ship can never
        // fall out of sync with the moving sky.
        if (this.park) {
            const st = parkState(this.park, t - dt);
            this.ship.x = st.x;
            this.ship.y = st.y;
            this.ship.vx = st.vx;
            this.ship.vy = st.vy;
            this.ship.angle += st.dAng * dt;
            this.ship.spool = Math.max(0, this.ship.spool - TUNE.SPOOL_DOWN * dt);
        } else if (!this.dockedTo && t - this.lastT > 0.12) {
            const st = parkState(parkSnapshot(this.ship, this.lastT), t - dt);
            this.ship.x = st.x;
            this.ship.y = st.y;
            this.ship.vx = st.vx;
            this.ship.vy = st.vy;
            this.ship.angle += st.dAng * (t - dt - this.lastT);
        }
        this.lastT = t;

        const poll = this.input2.poll();
        let frame: InputFrame = poll.frame;
        const handsOff = Math.hypot(frame.rcs.x, frame.rcs.y) < 0.2 && !frame.main && frame.rotIn === 0;

        // fast-travel menu navigation: arrows + Enter — flight keys stay
        // live while the menu is open (the menu never locks flight)
        if (this.menuOpen) {
            if (poll.menu.up) { this.menuSel = (this.menuSel + BODIES.length - 1) % BODIES.length; this.selectBody(); }
            if (poll.menu.down) { this.menuSel = (this.menuSel + 1) % BODIES.length; this.selectBody(); }
            if (poll.menu.ok) this.startFastTravel();
            if (t - this.menuT > 0.1) { this.menuT = t; this.refreshMenu(); }   // 10 Hz (plan §4.5)
        }

        // targeting taps (screen coords -> world, nearest pick)
        if (poll.tap && !this.stationOpen) {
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
                this.toast(`TARGET: ${this.targetName()}`);
            }
        }

        // MATCH SPEED (T) / DOCK (T inside a dock state). Two rules: planets
        // prompt and dock on CAPTURE — inside their SOI on a bound orbit; a
        // fast flyby does not count, so the flow is T (match) -> captured ->
        // T (dock). The station is kinetic: speed-matched and close, its
        // prompt band enclosing the dock band. The dock is explicit: no
        // auto-stick.
        this.promptBody = null;
        let dockCandidate: BodyDef | null = null;
        for (const b of BODIES) {
            const p = ephPos(eph, b);
            const v = ephVel(eph, b);
            const d = Math.hypot(this.ship.x - p.x, this.ship.y - p.y);
            const relv = Math.hypot(this.ship.vx - v.x, this.ship.vy - v.y);
            if (b.kind === 'station') {
                if (d < b.r + TUNE.ST_PROMPT_ALT && relv < TUNE.ST_PROMPT_SPEED) this.promptBody = b;
                if (d < b.r + TUNE.ST_DOCK_DIST && relv < TUNE.ST_DOCK_SPEED) dockCandidate = b;
            } else if (b.kind === 'belt') {
                // the belt prompt: inside the annulus at low relative velocity
                // to the local rocks' Kepler drift
                if (inBelt(this.ship.x, this.ship.y)) {
                    const r = Math.hypot(this.ship.x, this.ship.y) || 1;
                    const w = beltSpeed(r);
                    const wx = (-this.ship.y / r) * w, wy = (this.ship.x / r) * w;
                    if (Math.hypot(this.ship.vx - wx, this.ship.vy - wy) < 40) this.promptBody = b;
                }
            } else if (isCapturedTable(eph, b, this.ship.x, this.ship.y, this.ship.vx, this.ship.vy)) {
                this.promptBody = b;               // capture = the play prompt;
                                                   // planets and moons no longer dock
            }
        }

        if (poll.match) {
            this._glyphMatch = true;                 // the T hint's dismissal
            if (dockCandidate && !this.dockedTo) {
                this.dockAt(dockCandidate);          // in the band at matched speed: T is the explicit dock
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
                    this.dockedFloat(`MATCHED: ${this.targetName()}`, '#7dffb0');
                }
            }
        }

        // docked: RIGID lock — ride the recorded pixel in the station's local
        // frame and rotate with the station; thrust undocks
        if (this.dockedTo) {
            const b = bodyById(this.dockedTo);
            const p = bodyPos(b, t);
            const v = bodyVel(b, t);
            const A = b.theta0 + b.omega * t;    // the station's tidal-lock angle
            const ca = Math.cos(A), sa = Math.sin(A);
            this.ship.x = p.x + this.dockLocal.x * ca - this.dockLocal.y * sa;
            this.ship.y = p.y + this.dockLocal.x * sa + this.dockLocal.y * ca;
            this.ship.angle = A + this.dockRelAngle;
            // Station-keeping: the docked ship's velocity is the LOCAL
            // CIRCULAR orbit at its own radius around the parent body (same
            // orbital sense as the docked body), not the body's linear
            // velocity. A dock is a parking orbit, not a rigid weld — the
            // docked ship sits at a different radius than the body, so the
            // body's speed is the wrong circular speed for it and the
            // predicted path pumps straight out of the parent's SOI. Undock
            // continues on the clean circle.
            const par = bodyById(b.parent);
            if (par && par.mu > 0) {
                const pp = bodyPos(par, t);
                const dx = this.ship.x - pp.x, dy = this.ship.y - pp.y;
                const dd = Math.hypot(dx, dy) || 1;
                const vc = Math.sqrt(par.mu / dd);
                const sgn = b.omega >= 0 ? 1 : -1;
                this.ship.vx = (-dy / dd) * vc * sgn;
                this.ship.vy = (dx / dd) * vc * sgn;
            } else {
                this.ship.vx = v.x;
                this.ship.vy = v.y;
            }
            this.ship.spool = Math.max(0, this.ship.spool - TUNE.SPOOL_DOWN * dt);
            if (frame.main || Math.hypot(frame.rcs.x, frame.rcs.y) > 0.3) {
                this.dockedTo = null;
                this.toast('UNDOCKED');
            }
        } else if (this.matching) {
            stepShip(this.ship, frame, dt, t, TUNE.DT_MAX, eph);   // fly the match servo
        } else if (this.ap && this.ap.active) {
            // any movement input hands control back to the pilot, instantly
            if (!handsOff) {
                this.ap = null;
                this.toast('AUTOPILOT OFF');
                stepShip(this.ship, frame, dt, t, TUNE.DT_MAX, eph);
            } else {
                // fast travel: the autopilot flies the ship
                frame = autopilotStep(this.ship, this.ap, t, dt);
                stepShip(this.ship, frame, dt, t, TUNE.DT_MAX, eph);
                if (!this.ap.active) {
                    const b = bodyById(this.ap.targetId);
                    this.toast(b.kind === 'belt' ? 'ARRIVED: PLATINUM BELT'
                        : b.kind === 'station' ? 'ARRIVED: STATION' : `ORBIT: ${b.name}`);
                }
            }
        } else {
            stepShip(this.ship, frame, dt, t, TUNE.DT_MAX, eph);
            // TIDAL LOCK: captured and completely hands-off — the nose
            // advances with the orbit, so its orientation stays fixed
            // RELATIVE TO THE ORBIT (prograde stays prograde all the way
            // around; the same lock the stations render with). Any input
            // resumes normal control instantly.
            if (handsOff) {
                const soi = soiAtTable(eph, this.ship.x, this.ship.y);
                if (soi) this.ship.angle += tidalRate(this.ship, soi, t) * dt;
            }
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

        // control hint list: each line fades when its control is first used
        const rotUsed = Math.abs(poll.frame.rotIn) > 0;
        this.updateCtlHints(dt, {
            wasd: Math.hypot(frame.rcs.x, frame.rcs.y) > 0.2,
            qe: rotUsed,
            shift: this.ship.spool > 0.05,
            fire: this._glyphFire,
            ping: this._glyphPing,
            target: this._glyphTarget,
            match: this._glyphMatch,
            esc: this.menuUsed,
        });

        // ping sweep + highlights
        if (this.ping.active) {
            this.ping.r += 900 * dt;
            if (this.ping.r > 2600) this.ping.active = false;
            for (const b of BODIES) {
                const p = bodyPos(b, t);
                const d = Math.hypot(p.x - this.ping.x, p.y - this.ping.y);
                if (Math.abs(d - this.ping.r) < 60) this.bodyHighlight.set(b.id, PING_FLASH_S);
            }
            for (const g of this.ghosts) {
                const d = Math.hypot(g.ship.x - this.ping.x, g.ship.y - this.ping.y);
                if (Math.abs(d - this.ping.r) < 60) (g as { hl?: number }).hl = PING_FLASH_S;
            }
        }
        for (const [id, v] of this.bodyHighlight) {
            const nv = v - dt;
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
                    if (next.kind === 'belt') g.ap.virtual = beltTarget(g.ship.x, g.ship.y, t);
                }
            }
            const gi = autopilotStep(g.ship, g.ap, t, dt);
            stepShip(g.ship, gi, dt, t, TUNE.DT_MAX, eph);
            g.trailT += dt;
            if (g.trailT > 0.4) {
                g.trailT = 0;
                g.trail.push({ x: g.ship.x, y: g.ship.y });
                if (g.trail.length > 36) g.trail.shift();
            }
            const hl = (g as { hl?: number }).hl || 0;
            if (hl > 0) (g as { hl?: number }).hl = hl - dt;
        }

        // trajectory prediction cache (recomputed ~7 Hz)
        this.pred.replanT -= dt;
        if (this.pred.replanT <= 0) {
            this.pred.replanT = 0.15;
            const pPred = performance.now();
            const pred: PredPath = predictPath(this.ship, t);
            this.pred.pts = pred.pts;
            this.pred.closed = pred.closed;
            this.perfPush('predict', performance.now() - pPred);
            // SOI-DASH SET: which SOI boundaries sit near the ship or its
            // predicted path. The chain only changes at replan, so the walk
            // over every dot happens HERE — the old per-frame walk re-scanned
            // all 12 bodies for every dot, every frame (plan §4.4).
            const near = new Set<string>();
            const check = (x: number, y: number): void => {
                for (const b of BODIES) {
                    const p = ephPos(eph, b);
                    if (Math.hypot(x - p.x, y - p.y) < b.soi * 1.25) near.add(b.id);
                }
            };
            check(this.ship.x, this.ship.y);
            for (const d of this.pred.pts) check(d.x, d.y);
            this.pred.soiNear = [...near];
        }

        this.perfPush('sim', performance.now() - pSim);
        this.render(t, frame, eph);
        this._renderStart = performance.now();   // the postrender hook closes the 'render' phase
    }

    /** PROFILING: per-frame phase cost (ms) into a 600-slot ring + a count.
     * Observational only — ~2 performance.now() calls per phase per frame. */
    /** Pushes a duration into a named perf section (real samples only). */
    private perfPush(name: string, ms: number): void {
        const ph = this.perf[name];
        if (!ph) return;
        ph.buf[ph.n % PERF_SLOTS] = ms;
        ph.n++;
    }

    /** The render pass: starfield, bodies, belt, stations, ship, prediction, minimap and HUD. */
    private render(t: number, frame: InputFrame, eph: EphemTable): void {
        const g = this.worldGfx;
        g.clear();
        let pm = performance.now();

        // camera: follow + speed zoom (ceiling 0.7 so a parked ship still
        // frames the station 300 px ahead)
        const cam = this.cameras.main as Phaser.Cameras.Scene2D.Camera;
        const speed = Math.hypot(this.ship.vx, this.ship.vy);
        cam.centerOn(this.ship.x, this.ship.y);
        const wantZoom = Math.max(0.3, Math.min(0.7, 0.7 - speed / 2600));
        cam.setZoom(cam.zoom + (wantZoom - cam.zoom) * 0.04);

        drawStarfield(g, cam.worldView, t, cam.zoom, this.ship.vx, this.ship.vy, sunSwamp(cam.worldView));
        this.perfPush('stars', performance.now() - pm);
        pm = performance.now();
        drawBeltSprites(this.belt, cam.worldView, t);
        this.drawCometKit(t, cam);
        this.perfPush('belt', performance.now() - pm);
        pm = performance.now();
        this.drawSunPass(t, cam);
        this.perfPush('sun', performance.now() - pm);
        pm = performance.now();

        // SOI boundaries near the ship or its predicted path — computed at
        // replan (this.pred.soiNear), not per frame
        for (const id of this.pred.soiNear) drawSoiDash(g, bodyById(id), t);

        const soi = soiAtTable(eph, this.ship.x, this.ship.y);
        if (soi) drawGravityWell(g, soi, t);

        // trajectory prediction (aim assist): orange twinkling dots, drawn in
        // the frame each dot was generated in (solar vs the SOI it crossed)
        drawPrediction(g, this.pred.pts, this.pred.closed, t, cam.worldView);
        this.perfPush('pred', performance.now() - pm);
        pm = performance.now();

        const banner: { txt: string; at: { x: number; y: number } | null } = { txt: '', at: null };
        let planetMs = 0;
        let labelMs = 0;
        const view = cam.worldView;
        BODIES.forEach((b, i) => {
            let pmB = performance.now();
            const p = bodyPos(b, t);
            const z = cam.zoom;
            // OFF-SCREEN CULL: a body outside the inflated view skips its
            // ~40-70 Graphics commands entirely (plan §4.2.1) — at any zoom
            // most of the system is off-screen, and every rocky planet is a
            // 36-point silhouette + craters the GPU never needed to see
            const rPad = b.r + 140 + 80 / z;    // body radius + art overhang + margin
            const onScreen = p.x > view.x - rPad && p.x < view.x + view.width + rPad
                && p.y > view.y - rPad && p.y < view.y + view.height + rPad;
            const hl = this.bodyHighlight.get(b.id) || 0;
            const art = this.bodyArt.get(b.id);
            if (onScreen && hl > 0) {
                // ping highlight rides the Graphics path (drawBody's ring);
                // hide the bake for this frame so nothing double-draws
                drawBody(g, b, t, hl);
                if (art) art.img.setVisible(false);
            } else if (art) {
                if (onScreen) {
                    art.img.setVisible(true).setPosition(p.x, p.y);
                    art.img.setRotation(art.station
                        ? b.theta0 + b.omega * t + art.rotOff                    // full lock angle (bake was unrotated)
                        : Math.atan2(-p.y, -p.x) + Math.PI * 3 / 4);             // rims face the real sun
                } else {
                    art.img.setVisible(false);
                }
            } else if (onScreen) {
                drawBody(g, b, t, hl);       // the belt lands here (no art, draws nothing)
            }
            const far = Math.hypot(p.x - this.ship.x, p.y - this.ship.y);
            planetMs += performance.now() - pmB;
            pmB = performance.now();
            const vis = far < 12000;
            const lab = this.labels[i];
            lab.name.setPosition(p.x, p.y + b.r + 12).setScale(1 / z).setVisible(vis);
            const detail = far < 4 * b.soi;
            const sub = this.dockedTo === b.id ? 'DOCKED' : '';
            lab.sub.setPosition(p.x, p.y + b.r + 12 + 15 / z).setScale(1 / z).setVisible(vis && detail || (b.kind === 'station' && sub !== ''));
            lab.sub.setText(sub);
            if (this.promptBody === b || this.dockedTo === b.id) {
                banner.txt = bannerCopy(b);
                banner.at = { x: p.x, y: p.y - b.r };
                g.lineStyle(1.5, 0xffffff, 0.5 + 0.3 * Math.sin(t * 5));
                g.strokeCircle(p.x, p.y, b.r + 14 + 3 * Math.sin(t * 5));
            }
            // score boards FLANK the SELECTED planet: daily bests left, personal
            // bests right. Depth -1: drawn UNDER the ship and every object.
            if (b.hubPath && this.selectedId === b.id) {
                let pair = this.boards.get(b.id);
                if (!pair) {
                    const mk = (align: number): Phaser.GameObjects.Text => this.add.text(0, 0, '', {
                        fontFamily: 'Courier New', fontSize: '12px', color: '#c9d1d9',
                        backgroundColor: 'rgba(5, 10, 16, 0.78)', padding: { x: 10, y: 8 }, lineSpacing: 3,
                    }).setOrigin(align, 0.5).setDepth(-1);
                    pair = { daily: mk(1), you: mk(0) };
                    this.boards.set(b.id, pair);
                }
                const off = (b.r / z) + 34 / z;   // constant screen gap from the rim
                const daily = this.dailyLines(b);
                const you = this.personalLines(b);
                pair.daily.setText(daily.length ? ['DAILY', ...daily].join('\n') : '');
                pair.daily.setPosition(p.x - off, p.y - (b.r * 0.2) / z);
                pair.daily.setScale(1 / z);
                pair.daily.setVisible(vis && daily.length > 0);
                pair.you.setText(you.length ? ['YOU', ...you].join('\n') : '');
                pair.you.setPosition(p.x + off, p.y - (b.r * 0.2) / z);
                pair.you.setScale(1 / z);
                pair.you.setVisible(vis && you.length > 0);
            } else {
                const gone = this.boards.get(b.id);
                if (gone) { gone.daily.setVisible(false); gone.you.setVisible(false); }
            }
            labelMs += performance.now() - pmB;
        });
        this.perfPush('planets', planetMs);
        this.perfPush('labels', labelMs);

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
            drawHull(g, gh.ship.x, gh.ship.y, gh.ship.angle, gh.color, true, (gh as { hl?: number }).hl || 0);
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
        this.perfPush('ships', performance.now() - pm);
        pm = performance.now();

        // DOM overlays: cached refs, write-on-change text, 10 Hz minimap
        // the planet banner: constant screen size, riding its body: the old
        // full-screen SPACE / TAP overlay is gone (docs §11)
        if (this.banner) {
            const showBanner = !!(this.promptBody || this.dockedTo) && !this.stationOpen && !this.overlayGame;
            // the belt is an annulus with no single anchor: its banner is a
            // TOP-CENTER SCREEN-SPACE banner instead of a body rider
            const beltBanner = this.promptBody?.kind === 'belt';
            this.banner.setText(banner.txt);
            this.banner.setScrollFactor(beltBanner ? 0 : 1);
            if (beltBanner) {
                this.banner.setPosition(cam.width / 2, 78);
                this.banner.setScale(1);
            } else if (banner.at) {
                this.banner.setPosition(banner.at.x, banner.at.y - 14);
                this.banner.setScale(1 / cam.zoom);
            }
            this.banner.setVisible(showBanner && (beltBanner || !!banner.at));
        }
        const soiName = this.el.soiName;
        const soiSpeed = this.el.soiSpeed;
        if (soiName) {
            const nm = this.dockedTo ? bodyById(this.dockedTo).name : (soiAtTable(eph, this.ship.x, this.ship.y) || { name: 'DEEP SPACE' }).name;
            if (soiName.textContent !== nm) soiName.textContent = nm;
        }
        if (soiSpeed) {
            const spdText = `${Math.round(speed)} px/s`;
            if (soiSpeed.textContent !== spdText) soiSpeed.textContent = spdText;
        }
        const sunAlert = this.el.sunAlert;
        if (sunAlert) sunAlert.classList.toggle('show', Math.hypot(this.ship.x, this.ship.y) < TUNE.SUN_ALERT_R);

        if (t - this.mmT > 0.1) {                 // 10 Hz (plan §4.5): bodies crawl
            this.mmT = t;                          // on this scale, 10 Hz reads live
            const mm = this.el.minimap;
            if (mm) {
                const gd = this.ghosts.map((gg) => ({ x: gg.ship.x, y: gg.ship.y, color: gg.color }));
                drawMinimapDOM(mm, this.ship, gd, t, this.selectedId);
            }
        }

        this.snd.setEngine(this.ship.spool);
        this.snd.setRcs(this.rcsFired.length > 0);
        this.perfPush('dom', performance.now() - pm);
        pm = performance.now();
        this.drawFlare(t);
        this.perfPush('flare', performance.now() - pm);
    }
}

// planet-banner copy (docs §11): the exact construction for every body
/** The menu row's one-line copy for a body (distance, best, status). */
function bannerCopy(b: BodyDef): string {
    if (b.soon) return b.name === '????' ? '????' : `${b.name} COMING SOON`;
    // a station WITH a url is an external game (Numero) — it plays; only the
    // url-less customization station customizes
    if (b.kind === 'station' && !b.url) return 'Fire to customize your ship';
    return `FIRE to PLAY ${b.name}`;
}

// ------------------------------------------------------------ boot ---

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    backgroundColor: '#050a10',
    antialias: false,     // measured (plan §4.2.6): belt render p95 20.8 -> 8.7 ms
                          // on potato, idle 24.1 -> 17.1; the dark low-line-density
                          // art shows no visible aliasing at 1280x800. ONE truth
                          // for every machine — no quality tiers.
    scene: HubScene,
    scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
    input: { windowEvents: true },
};

try {
    // FALLBACK GATE (§17 as built): reduced motion and missing WebGL skip the
    // hub entirely — the catch below shows the reason and index.html returns
    // to the CSS list. Normal boots never see either branch.
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const trial = document.createElement('canvas');
    const webglOk = !!(trial.getContext('webgl2') || trial.getContext('webgl'));
    if (reducedMotion) throw new Error('prefers-reduced-motion: taking the calm path (the list)');
    if (!webglOk) throw new Error('WebGL unavailable in this browser');
    const game = new Phaser.Game(config);
    // the contract's scale.refresh() hook (window.svGame) — the hub plays by
    // the same embed rules now that it owns a 4:3 root of its own
    (window as unknown as { svGame?: unknown }).svGame = game;
} catch (e) {
    window.showFatalError(String(e));
}

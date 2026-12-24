/**
 * collisteroids — the core scene of Platinum Belt.
 * Produces: CollisteroidsScene — the wave/sector loop, ship lifecycle, ore collection and scoring, the FX/particles and the svGame handle.
 * Consumes: bodies/physics/bullets/ping/controls/sound/solver/outline, the sv-core helpers, pointer/keyboard/pad input.
 */
// Sticky asteroids as granular rigid bodies, fault-line mining, entropy that
// the player manufactures. Classic loop: split, expose, graze, collect.

import { makeAsteroid, makeShip, seedPgm, drawPgms, SHIP_PTS, SHIP_PIPS, RCS_PORTS, WORLD, WORLD_Y } from './bodies.js';
import { stepBodies, collideBodies, updateGravel, drawGravel, applyExplosion, spawnGravel, applyMagnetism, TUNE } from './physics.js';
import { initBullets, updateBullets, drawBullets, drawWhisker, fireBullet } from './bullets.js';
// (PING was imported here but never used; noUnusedLocals forces its removal)
import { PingSystem, drawReveals } from './ping.js';
import { Controls } from './controls.js';
import { SoundManager } from './sound.js';
import { ShotSolver } from './solver.js';
// (perfTime was imported here but never used; noUnusedLocals forces its removal)
import { PERF_ON, perfReset, perfSnapshot } from './perf.js';
import { syncOutlines } from './outline.js';
import { loadHighScore, saveHighScore, assetError, fatal, errorMessage } from './sv-core.js';
import type { RigidBody, Vec, PgmPiece } from './bodies.js';
import type { Gravel } from './physics.js';
import type { Bullet } from './bullets.js';
import type { HitchEntry } from './page.js';

// extra ships: first at BONUS_AT score, then every BONUS_STEP after, capped
const BONUS_AT = 300;
const BONUS_STEP = 300;
const MAX_LIVES = 4;

// SHIP_PTS / SHIP_PIPS / RCS_PORTS live in bodies.js — the one geometry
// table shared by the physics raster and every ship visual.

/** Scene data passed on restart: the next wave's score, lives and start flag. */
interface SceneData {
    wave?: number;
    score?: number;
    lives?: number;
    started?: boolean;
}

/** A star or beacon image that carries a twinkle phase (set after creation). */
interface PhasedImage extends Phaser.GameObjects.Image {
    phase: number;
}

/** One spark / puff / flame mote dart. */
interface Spark {
    img: Phaser.GameObjects.Image;
    vx: number;
    vy: number;
    life: number;
    maxLife: number;
    baseScale: number;
    phase?: number;
    /** Never set by this game; read with a fallback of 1. */
    alphaScale?: number;
}

/** An exposed platinum piece's flare beacon plus its wrap-seam ghosts. */
interface Flare {
    img: PhasedImage;
    ghosts: Phaser.GameObjects.Image[];
}

/** A maneuvering port recorded as firing this frame. */
interface RcsFired {
    nx: number;
    ny: number;
    ex: number;
    ey: number;
}

/** One RCS port projected against the wanted thrust direction. */
interface RcsPort {
    px: number;
    py: number;
    exx: number;
    exy: number;
    dot: number;
}

/** The main engine burn recorded this frame. */
interface EngineState {
    spool: number;
}

/** One level-1 control glyph label. */
interface CtlGlyph {
    id: string;
    ox: number;
    oy: number;
    done: boolean;
    txt: Phaser.GameObjects.Text;
}

class CollisteroidsScene extends Phaser.Scene {
    declare W: number;
    declare gameState: string;
    declare level: number;
    declare score: number;
    declare lives: number;
    declare oreCollected: number;
    declare oreDestroyed: number;
    declare oreTotal: number;
    declare shotsFired: number;
    declare shotSplits: number;
    declare nextBonusAt: number;
    declare highScore: number;
    declare bodies: RigidBody[];
    declare gravel: Gravel[];
    declare sparks: Spark[];
    declare flareMap: Map<PgmPiece, Flare>;
    declare shipInvuln: number;
    declare aimTarget: Vec | null;
    // written by initBullets() and the bullet update
    declare bullets: Bullet[];
    declare barrelSide: number;
    declare bulletCooldown: number;
    declare fxGfx: Phaser.GameObjects.Graphics;
    declare engineGfx: Phaser.GameObjects.Graphics;
    declare bulletGfx: Phaser.GameObjects.Graphics;
    declare whiskerGfx: Phaser.GameObjects.Graphics;
    declare revealGfx: Phaser.GameObjects.Graphics;
    declare pgmGfx: Phaser.GameObjects.Graphics;
    declare gravelGfx: Phaser.GameObjects.Graphics;
    declare shipGfx: Phaser.GameObjects.Graphics;
    declare rcsFired: RcsFired[];
    declare engineActive: EngineState | null;
    declare solverGfx: Phaser.GameObjects.Graphics;
    declare warnGfx: Phaser.GameObjects.Graphics;
    declare ctlGlyphs: CtlGlyph[];
    declare crosshairGfx: Phaser.GameObjects.Graphics;
    declare solverText: Phaser.GameObjects.Text;
    declare shotSolver: ShotSolver;
    // Created in create() and never dropped; the `if (this.snd)` checks below
    // are kept from the original
    declare snd: SoundManager;
    declare pingSys: PingSystem;
    declare controls: Controls;
    // written by Controls.onMove()
    declare hasMouse: boolean;
    declare crossX: number;
    declare crossY: number;
    declare ship: RigidBody | null;
    declare entropyBase: number;
    declare titleText: Phaser.GameObjects.Text;
    declare promptText: Phaser.GameObjects.Text;
    declare waveText: Phaser.GameObjects.Text;
    declare resultsText: Phaser.GameObjects.Text;
    declare infoText: Phaser.GameObjects.Text;
    declare gameOverText: Phaser.GameObjects.Text;
    declare restartText: Phaser.GameObjects.Text;
    declare twinkles: PhasedImage[];
    // Latches and timers first read in update()/updateCtlGlyphs() before their
    // first write: they read as undefined (falsy), as in the original, and are
    // written on every pass that reads them afterwards
    declare _startLatch: boolean;
    declare _glyphFire: boolean;
    declare _glyphPing: boolean;
    declare _glyphT: number;
    declare _lastUpdateNow: number;

    constructor() {
        super('collisteroids');
    }

    /** Registers the asset-load error handler (any failure raises the fatal overlay). */
    preload(): void {
        this.load.on('loaderror', (file: Phaser.Loader.File): void => {
            assetError(file);
        });
    }

    /** Builds textures, stars, the field, subsystems, texts and the debug bridge; SceneData carries the wave across restarts. */
    create(data: SceneData = {}): void {
        try {
            this.W = 800;
            this.gameState = 'READY';
            this.level = data.wave || 1;
            this.score = data.score || 0;
            this.lives = data.lives || 3;
            this.oreCollected = 0;
            this.oreDestroyed = 0;
            this.oreTotal = 0;
            this.shotsFired = 0;
            this.shotSplits = 0;
            this.nextBonusAt = BONUS_AT;
            // 'veinHighScore' rescues the pre-rename save (read-only)
            this.highScore = loadHighScore('collisteroidsHighScore', 'veinHighScore');

            this.makeTextures();
            this.makeStars();

            this.bodies = [];
            this.gravel = [];
            this.sparks = [];
            this.flareMap = new Map();
            this.shipInvuln = 999;
            this.aimTarget = null;

            initBullets(this);

            this.fxGfx = this.add.graphics().setDepth(8);
            this.engineGfx = this.add.graphics().setDepth(8);   // vector exhaust plumes
            this.bulletGfx = this.add.graphics().setDepth(8);
            this.whiskerGfx = this.add.graphics().setDepth(7);
            this.revealGfx = this.add.graphics().setDepth(6);   // above body vectors: scans paint ON the rock
            this.pgmGfx = this.add.graphics().setDepth(6);      // chunky 4x4 platinum squares (exposed + motes)
            this.gravelGfx = this.add.graphics().setDepth(2).setBlendMode(Phaser.BlendModes.ADD);
            this.shipGfx = this.add.graphics().setDepth(5);     // phosphor wireframe ship (no raster)
            this.rcsFired = [];                                 // rcs ports firing this frame
            this.engineActive = null;                           // main engine state this frame
            this.solverGfx = this.add.graphics().setDepth(11);  // shot prediction (under crosshair)
            this.warnGfx = this.add.graphics().setDepth(9);     // fast-rock trajectory warnings
            this.ctlGlyphs = [];                                // level-1 control glyph labels
            this.crosshairGfx = this.add.graphics().setDepth(12);
            this.solverText = this.add.text(0, 0, '', { fontFamily: 'Courier New', fontSize: '11px', color: '#ff8800' })
                .setOrigin(0, 1).setDepth(14).setVisible(false);
            this.shotSolver = new ShotSolver(this);             // time-marched shot prediction

            this.snd = new SoundManager(this);
            // the pause menu's VOLUME knob (sv-embed v7)
            window.svVolume = { master: (v: number): void => this.snd.setVolume(v) };
            this.events.once('shutdown', () => this.snd.destroy());

            this.pingSys = new PingSystem(this);
            this.controls = new Controls(this);

            // the mouse is the crosshair (Point Defense style); the OS cursor
            // is hidden via CSS on #game-container (version-proof, no Phaser
            // cursor API — some builds lack input.mouse.disableCursor())
            this.hasMouse = false;
            this.crossX = 400;
            this.crossY = 400;

            this.spawnField(this.level);
            this.ship = null;   // no player on the title screen — rocks float, collision damage off
            this.entropyBase = this.entropy01();   // heartbeat tempo re-bases to each level's opening calm

            this.titleText = this.add.text(400, 330, 'PLATINUM BELT', { fontFamily: 'Courier New', fontSize: '64px', color: '#00ffcc' }).setOrigin(0.5).setDepth(12);
            this.promptText = this.add.text(400, 400,
                'SPLIT ROCKS ALONG FAULT LINES - LIBERATE THE PLATINUM - GRAZE IT TO COLLECT\n\n' +
                'MOUSE AIM   CLICK FIRE   WASD THRUST   Q/E ROTATE   SHIFT ENGINE   SPACE FIRE\n' +
                'R PING   T FRICTION   HOVER A ROCK TO PREVIEW THE SHOT\n' +
                'TOUCH: TAP TO AIM+FIRE   DRAG FOR THRUSTERS',
                { fontFamily: 'Courier New', fontSize: '15px', color: '#ffffff', align: 'center', lineSpacing: 6 }).setOrigin(0.5).setDepth(12);
            this.waveText = this.add.text(400, 250, '', { fontFamily: 'Courier New', fontSize: '36px', color: '#ffff66' }).setOrigin(0.5).setVisible(false).setDepth(12);
            this.resultsText = this.add.text(400, 350, '', { fontFamily: 'Courier New', fontSize: '17px', color: '#7dffb0', align: 'center', lineSpacing: 10 }).setOrigin(0.5).setVisible(false).setDepth(13);
            this.infoText = this.add.text(400, 330, '', { fontFamily: 'Courier New', fontSize: '18px', color: '#ff8800' }).setOrigin(0.5).setDepth(12);
            this.gameOverText = this.add.text(400, 350, 'GAME OVER', { fontFamily: 'Courier New', fontSize: '52px', color: '#ff3333' }).setOrigin(0.5).setVisible(false).setDepth(13);
            this.restartText = this.add.text(400, 410, 'CLICK OR TAP TO RESTART', { fontFamily: 'Courier New', fontSize: '20px', color: '#ffffff' }).setOrigin(0.5).setVisible(false).setDepth(13);

            if (data.started) this.startGame();

            this.refreshHUD();
            window.gameLoaded = true;

            window.collisteroidsDebug = {
                scene: () => this,
                state: () => ({ state: this.gameState, bodies: this.bodies.length, gravel: this.gravel.length, score: this.score, ore: this.oreCollected, fps: Math.round(this.game.loop.actualFps) }),
                boom: (x, y, p) => applyExplosion(this, x, y, p || 1),
                stress: (n) => this.debugStress(n || 12),
                fire: () => fireBullet(this)
            };
        } catch (err) {
            console.error('Scene create() failed:', err);
            fatal(errorMessage(err));
        }
    }

    /** Generates the particle/dart/flare/flash textures at boot. */
    makeTextures(): void {
        let g = this.add.graphics();
        g.fillStyle(0xffffff, 1);
        g.fillCircle(4, 4, 3.4);
        g.generateTexture('particle', 8, 8);
        g.clear();
        // little vector dart, pointing +x (sparks / puffs / flame motes)
        g.fillStyle(0xffffff, 1);
        g.fillTriangle(7, 3, 0, 1, 0, 5);
        g.generateTexture('tri', 8, 6);
        g.clear();
        // four-point star flare
        g.fillStyle(0xffffff, 0.9);
        g.fillTriangle(16, 1, 14, 16, 18, 16);
        g.fillTriangle(16, 31, 14, 16, 18, 16);
        g.fillTriangle(1, 16, 16, 14, 16, 18);
        g.fillTriangle(31, 16, 16, 14, 16, 18);
        g.fillCircle(16, 16, 3.2);
        g.generateTexture('flare', 32, 32);
        g.destroy();
        if (this.textures.exists('flashTex')) this.textures.remove('flashTex');
        // the key was just removed above, so createCanvas() always returns a texture here
        let tex = this.textures.createCanvas('flashTex', 64, 64)!;
        let ctx = tex.getContext();
        let grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(0.35, 'rgba(255,240,210,0.75)');
        grad.addColorStop(1, 'rgba(255,220,160,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 64, 64);
        tex.refresh();
    }

    /** Bakes the starfield texture and the twinkling stars. */
    makeStars(): void {
        let g = this.add.graphics();
        for (let i = 0; i < 90; i++) {
            let a = 0.12 + Math.random() * 0.3;
            g.fillStyle(0xffffff, a);
            g.fillRect(Math.random() * 800, Math.random() * 600, 1.3, 1.3);
        }
        g.generateTexture('starfield', 800, 600);
        g.destroy();
        this.add.image(0, 0, 'starfield').setOrigin(0).setDepth(0);
        this.twinkles = [];
        for (let i = 0; i < 10; i++) {
            let s = this.add.image(Math.random() * 800, Math.random() * 600, 'particle')
                .setScale(0.4).setDepth(0).setAlpha(0.4) as PhasedImage;   // plain Image + the twinkle `phase` set on the next line
            s.phase = Math.random() * Math.PI * 2;
            this.twinkles.push(s);
        }
    }

    // ---- wave construction: a laminar field drifting one way, spinning one way ----
    /** Builds the wave's laminar asteroid field (one shared drift + spin) and seeds the platinum clusters. */
    spawnField(wave: number): void {
        let dirAng = (Math.random() < 0.5 ? 1 : -1) * (0.12 + Math.random() * 0.2);
        let dx = Math.cos(dirAng), dy = -Math.sin(dirAng);
        let spinSign = Math.random() < 0.5 ? 1 : -1;
        const drift = 11 + Math.random() * 3;   // ONE shared velocity: rigid laminar field

        // fixed level composition: asteroids + pgm clusters, no rescue veins.
        // the sector is cleared when every cluster is retrieved or destroyed.
        this.oreTotal = 0;
        this.oreCollected = 0;
        this.oreDestroyed = 0;
        this.shotsFired = 0;
        this.shotSplits = 0;

        let nLarge = 4 + Math.min(5, wave - 1);
        let nMed = 2 + Math.min(4, Math.floor((wave - 1) / 2));
        let specs: number[] = [];
        for (let i = 0; i < nLarge; i++) specs.push(35 + Math.random() * 11);    // 1.5x the 4:3 standard (ship at quarter size)
        for (let i = 0; i < nMed; i++) specs.push(22 + Math.random() * 9);

        let placed = 0, guard = 0;
        let positions: Vec[] = [];
        while (placed < specs.length && guard++ < 400) {
            // field margins (the torus is 800x600: y must stay inside WORLD_Y
            // or a spawn lands below the playable band, wrapped out of view)
            let x = 80 + Math.random() * (WORLD - 160), y = 80 + Math.random() * (WORLD_Y - 160);
            if (Math.hypot(x - WORLD / 2, y - WORLD_Y / 2) < 200) continue;
            let ok = true;
            for (let p of positions) if (Math.hypot(x - p.x, y - p.y) < 200) { ok = false; break; }
            if (!ok) continue;
            positions.push({ x, y });
            let R = specs[placed];
            let body = makeAsteroid(this, x, y, R, dx * drift, dy * drift,
                spinSign * (0.05 + Math.random() * 0.22));
            this.bodies.push(body);
            placed++;
        }
        // distribute pgm clusters — target-terminated, oreTotal is what actually seeded
        const oreTarget = Math.min(10, 4 + Math.floor(wave / 2));
        let seeded = 0, i = 0;
        while (seeded < oreTarget && i < 200 && this.bodies.length > 0) {
            let body = this.bodies[i % this.bodies.length];
            let n = Math.min(oreTarget - seeded, 1 + Math.floor(Math.random() * 2));
            seeded += seedPgm(body, n);
            i++;
        }
        this.oreTotal = seeded;
    }

    /** The grams of platinum still available in the sector. */
    availablePgm(): number {
        let g = 0;
        for (let b of this.bodies) if (!b.destroyed && !b.isShip) g += b.pgmGrams();
        return g;
    }

    // ---- ship ----
    /** The calmest 30-sample pocket of the field (distance minus kinetic threat) for the ship spawn. */
    calmestPocket(): Vec {
        let best: Vec | null = null, bestScore = -1e9;
        for (let i = 0; i < 30; i++) {
            let x = 70 + Math.random() * (WORLD - 140), y = 70 + Math.random() * (WORLD_Y - 140);
            let score = 1e9;
            for (let b of this.bodies) {
                if (b.destroyed || b.isShip) continue;
                let d = Math.hypot(b.x - x, b.y - y) - b.boundR;
                let threat = Math.hypot(b.vx, b.vy) * Math.sqrt(b.mass) * 0.03;
                score = Math.min(score, d - threat);
            }
            if (score > bestScore) { bestScore = score; best = { x, y }; }
        }
        return best || { x: WORLD / 2, y: WORLD_Y / 2 };
    }

    // (initial was never read; noUnusedParameters forces the underscore)
    /** Spawns the ship at the calmest pocket with a 3.5s shield. */
    respawnShip(_initial: boolean): void {
        let p = this.calmestPocket();
        this.ship = makeShip(this, p.x, p.y);
        this.bodies.push(this.ship);
        this.shipInvuln = 3.5;
    }

    /** Leaves the title screen: the title field IS the fresh field — spawn in and play. */
    startGame(): void {
        if (this.gameState !== 'READY') return;
        // the title field IS the fresh field: rocks floated on the title screen
        // with collision damage off, so nothing has degraded — spawn in and play
        initBullets(this);
        this.gravel = [];
        for (let [, f] of this.flareMap) {
            f.img.destroy();
            for (let g of f.ghosts) g.destroy();
        }
        this.flareMap.clear();
        this.respawnShip(true);
        this.gameState = 'PLAYING';
        this.titleText.setVisible(false);
        this.promptText.setVisible(false);
        this.shipInvuln = 3.5;
        this.snd.resume();
        this.banner('WAVE ' + this.level);
        window.svAnnounce?.(`Sector ${this.level} — split rocks along the fault lines, liberate the platinum.`);   // a11y #27
        if (this.level === 1) this.showCtlGlyphs();
    }

    /** Shows the wave banner for 1.5s. */
    banner(text: string): void {
        this.waveText.setText(text).setVisible(true);
        this.time.delayedCall(1500, () => this.waveText.setVisible(false));
    }

    /** Shows an info line for 2.2s. */
    showInfo(text: string): void {
        this.infoText.setText(text).setVisible(true);
        this.time.delayedCall(2200, () => this.infoText.setVisible(false));
    }

    /** Ship death: white-hot gravel scatter, then the lives/game-over judgment on the delay. */
    onShipDeath(): void {
        if (this.gameState !== 'PLAYING' || this.shipInvuln > 0 || !this.ship || this.ship.destroyed) return;
        this.gameState = 'DYING';
        this.aimTarget = null;
        let ship = this.ship;
        // ship becomes white-hot gravel
        // (v was never read here; noUnusedParameters forces the underscore)
        ship.forEachCell((gx: number, gy: number, _v: number): void => {
            if (Math.random() < 0.55) {
                let w = ship.l2w(gx, gy);
                spawnGravel(this, w.x, w.y, ship.vx + (Math.random() - 0.5) * 160,
                    ship.vy + (Math.random() - 0.5) * 160, 4);
            }
        });
        this.fxSpark(ship.x, ship.y, 0xffffff, 26);
        this.flashAt(ship.x, ship.y, 70);
        this.shake(0.012);
        ship.destroy();
        this.bodies = this.bodies.filter(b => !b.destroyed);
        this.snd.resume();
        this.snd.death();
        window.svAnnounce?.('Ship destroyed.');   // a11y #27

        this.time.delayedCall(1600, (): void => {
            this.lives--;
            this.refreshHUD();
            if (this.lives > 0) {
                this.respawnShip(false);
                this.gameState = 'PLAYING';
            } else {
                this.gameState = 'GAMEOVER';
                this.hideCtlGlyphs();
                if (this.score > this.highScore) {
                    this.highScore = this.score;
                    saveHighScore('collisteroidsHighScore', this.highScore);
                }
                this.refreshHUD();
                this.gameOverText.setVisible(true);
                this.restartText.setVisible(true);
                window.svAnnounce?.(`Game over — final score ${this.score}.`);   // a11y #27
            }
        });
    }

    /** Counts vaporized ore (score-neutral) and re-checks the sector. */
    onPgmLost(count: number, wx?: number, wy?: number): void {
        if (this.snd) this.snd.vaporize();
        this.oreDestroyed += count;
        if (wx !== undefined && wx !== null && count > 0) {
            // the guard tests wx only; physics.js applyExplosion() (the only caller)
            // passes its own numeric wx/wy parameters together, so wy is always set here
            let t = this.add.text(wx, wy! - 12, 'VAPORIZED', { fontFamily: 'Courier New', fontSize: '13px', color: '#ffd24a' }).setOrigin(0.5).setDepth(11);
            this.tweens.add({ targets: t, y: t.y - 26, alpha: 0, duration: 1100, onComplete: () => t.destroy() });
        }
        this.checkWaveClear();
    }

    /** The graze: scoops one exposed piece near the hull on a slow pass (+4). */
    collectPgm(): void {
        let ship = this.ship;
        if (!ship || ship.destroyed) return;
        for (let body of this.bodies) {
            if (body.destroyed || body === ship || body.pgms.length === 0) continue;
            let dx = body.x - ship.x, dy = body.y - ship.y;
            if (dx * dx + dy * dy > Math.pow(body.boundR + ship.boundR + 6, 2)) continue;
            for (let piece of [...body.pgms]) {
                if (!piece.exposed) continue;
                let sx = 0, sy = 0;
                for (let c of piece.cells) {
                    let w = body.l2w(c.x, c.y);
                    sx += w.x; sy += w.y;
                }
                sx /= piece.cells.length; sy /= piece.cells.length;
                let d = Math.hypot(sx - ship.x, sy - ship.y);
                let relV = Math.hypot(ship.vx - body.vx, ship.vy - body.vy);
                if (d < ship.boundR + 5 && relV < 150) {
                    body.removePgm(piece);
                    this.score += 4;
                    this.oreCollected++;
                    this.snd.chime();
                    this.fxSpark(sx, sy, 0xff8800, 10);
                    this.refreshHUD();
                    this.checkWaveClear();
                    return; // one piece per frame is plenty
                }
            }
        }
    }

    /** Bonus ships at the score thresholds; then the sector-clear verdict (efficiency/precision/accuracy) and the next wave. */
    checkWaveClear(): void {
        if (this.gameState !== 'PLAYING') return;
        let earned = false;
        while (this.score >= this.nextBonusAt) {       // catch up across big score jumps
            this.nextBonusAt += BONUS_STEP;
            earned = true;
        }
        if (earned && this.lives < MAX_LIVES) {
            this.lives++;
            this.snd.bonusShip();
            this.showInfo('+1 SHIP');
            window.svAnnounce?.('Bonus ship earned.');   // a11y #27
            this.refreshHUD();
        }
        // sector clear: every pgm cluster retrieved or destroyed
        if (this.availablePgm() > 0) return;
        this.gameState = 'LEVELCLEAR';
        this.snd.waveClear();
        this.banner('SECTOR CLEAR');
        this.hideCtlGlyphs();
        const eff = this.oreDestroyed === 0 ? this.oreTotal * 10 : 0;
        const prec = Math.round(100 * (1 - this.entropy01()));
        const acc = this.shotsFired > 0 ? Math.round(100 * Math.min(1, this.shotSplits / this.shotsFired)) : 0;
        const total = eff + prec + acc;
        this.score += total;
        this.refreshHUD();
        window.svAnnounce?.(`Sector clear. Efficiency +${eff}, precision +${prec}, accuracy +${acc}.`);   // a11y #27
        this.resultsText.setText(
            `EFFICIENCY +${eff}\nPRECISION +${prec}\nACCURACY +${acc}\nTOTAL +${total}`
        ).setVisible(true);
        this.time.delayedCall(3600, (): void => {
            this.resultsText.setVisible(false);
            this.scene.restart({ wave: this.level + 1, score: this.score, lives: this.lives, started: true });
        });
    }

    // ---- FX helpers ----
    /** Spawns a burst of additive dart sparks. */
    fxSpark(x: number, y: number, tint: number, count: number): void {
        for (let i = 0; i < count; i++) {
            let img = this.add.image(x, y, 'tri').setTint(tint).setBlendMode(Phaser.BlendModes.ADD).setDepth(8);
            let a = Math.random() * Math.PI * 2;
            let sp = 30 + Math.random() * 120;
            img.rotation = a;
            this.sparks.push({ img, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.5 + Math.random() * 0.4, maxLife: 0.9, baseScale: 0.7 + Math.random() * 0.5, phase: Math.random() * 6.28 });
        }
    }

    /** A radial white-hot flash that tweens out. */
    flashAt(x: number, y: number, r: number): void {
        let img = this.add.image(x, y, 'flashTex').setBlendMode(Phaser.BlendModes.ADD).setDepth(9);
        img.setScale(r / 32);
        this.tweens.add({
            targets: img, alpha: 0, scale: r / 14, duration: 420,
            onComplete: () => img.destroy()
        });
    }

    /** Kicks the main camera. */
    shake(mag: number): void {
        this.cameras.main.shake(140, mag);
    }

    // four RCS ports on the hull: fire the 1-2 ports whose thrust axis best
    // matches the desired acceleration direction given the current facing.
    // Records the firing nozzles; the vector plume is drawn from the record.
    /** Fires the 1-2 RCS ports whose thrust axis best matches the wanted direction; the plume draws from the record. */
    thrusterPuff(dirX: number, dirY: number): void {
        let ship = this.ship;
        if (!ship) return;
        const c = Math.cos(ship.angle), s = Math.sin(ship.angle);
        const ports = RCS_PORTS
            .map(([px, py, exx, exy]): RcsPort => {
                const tx = -(exx * c - exy * s), ty = -(exx * s + exy * c); // thrust axis
                return { px, py, exx, exy, dot: tx * dirX + ty * dirY };
            })
            .filter(p => p.dot >= 0.45)
            .sort((a, b) => b.dot - a.dot)
            .slice(0, 2);
        for (const p of ports) {
            const nx = ship.x + (p.px * c - p.py * s);
            const ny = ship.y + (p.px * s + p.py * c);
            const ex = p.exx * c - p.exy * s, ey = p.exx * s + p.exy * c;
            this.rcsFired.push({ nx, ny, ex, ey });
        }
    }

    // records the main engine burn; the flickering vector plume is drawn
    // from the recorded state
    /** Records the main engine burn; the flickering plume draws from the state. */
    mainFlame(spool: number): void {
        this.engineActive = { spool };
    }

    /** Ages, moves, fades and breathes a spark array; destroys the dead. */
    updateParticles(arr: Spark[], dt: number, t: number): Spark[] {
        let keep: Spark[] = [];
        for (let p of arr) {
            p.life -= dt;
            if (p.life <= 0) { p.img.destroy(); continue; }
            p.img.x += p.vx * dt;
            p.img.y += p.vy * dt;
            p.img.setAlpha((p.alphaScale || 1) * Math.max(0, p.life / p.maxLife));
            // vector darts breathe: oscillate between sizes
            const osc = 0.75 + 0.25 * Math.sin(t * 20 + (p.phase || 0));
            p.img.setScale((p.baseScale || 0.6) * osc);
            keep.push(p);
        }
        return keep;
    }

    // ---- exposed platinum flares ----
    /** Keeps the exposed-platinum flare beacons (with seam ghosts) alive, positioned and culled. */
    updateFlares(t: number): void {
        let seen = new Set<PgmPiece>();
        for (let body of this.bodies) {
            if (body.destroyed || body.isShip) continue;
            for (let piece of body.pgms) {
                if (!piece.exposed) continue;
                seen.add(piece);
                let f = this.flareMap.get(piece);
                if (!f) {
                    f = {
                        img: this.add.image(0, 0, 'flare').setTint(0xffd76e).setBlendMode(Phaser.BlendModes.ADD).setDepth(6) as PhasedImage,   // plain Image + the pulse `phase` set two lines below
                        ghosts: []
                    };
                    f.img.phase = Math.random() * Math.PI * 2;
                    this.flareMap.set(piece, f);
                }
                let sx = 0, sy = 0;
                for (let c of piece.cells) {
                    let w = body.l2w(c.x, c.y);
                    sx += w.x; sy += w.y;
                }
                sx /= piece.cells.length; sy /= piece.cells.length;
                let pulse = 0.8 + 0.35 * Math.sin(t * 2 * Math.PI + f.img.phase);
                // wrap-ghost beacons: a piece straddling its body's torus seam
                // shows on both sides (motes wrap at the screen edge)
                let need: number[][] = body.seamGhosts().map(([gx, gy]) => [sx + gx, sy + gy]);
                while (f.ghosts.length < need.length) {
                    f.ghosts.push(this.add.image(0, 0, 'flare').setTint(0xffd76e).setBlendMode(Phaser.BlendModes.ADD).setDepth(6));
                }
                f.img.setPosition(sx, sy);
                f.img.setScale(0.42 * pulse);
                f.img.setAlpha(0.30 + 0.45 * pulse);
                for (let i = 0; i < f.ghosts.length; i++) {
                    let g = f.ghosts[i];
                    if (i < need.length) {
                        g.setVisible(true).setPosition(need[i][0], need[i][1]).setScale(0.42 * pulse).setAlpha(0.30 + 0.45 * pulse);
                    } else g.setVisible(false);
                }
            }
        }
        for (let [piece, f] of this.flareMap) {
            if (!seen.has(piece)) {
                f.img.destroy();
                for (let g of f.ghosts) g.destroy();
                this.flareMap.delete(piece);
            }
        }
    }

    /** The field's kinetic energy, log-scaled to 0..1 (the heartbeat's entropy). */
    entropy01(): number {
        let ke = 0;
        for (let b of this.bodies) {
            if (b.destroyed || b.isShip) continue;
            ke += b.mass * (b.vx * b.vx + b.vy * b.vy);
        }
        ke += this.gravel.length * 8000;
        return Phaser.Math.Clamp(Math.log10(1 + ke / 1e6) / 2.3, 0, 1);
    }

    /** Mirrors score/best/wave/lives/ore to the page HUD. */
    refreshHUD(): void {
        if (window.updateStats) {
            window.updateStats(this.score, Math.max(this.highScore, this.score), this.level,
                this.lives, this.oreCollected, this.oreTotal);
        }
    }

    /** The debug bridge's stress tool: n fresh asteroids into the field. */
    debugStress(n: number): number {
        for (let i = 0; i < n; i++) {
            let x = 100 + Math.random() * (WORLD - 200), y = 100 + Math.random() * (WORLD_Y - 200);
            let body = makeAsteroid(this, x, y, 26 + Math.random() * 30,
                (Math.random() - 0.5) * 160, (Math.random() - 0.5) * 160,
                (Math.random() - 0.5) * 2);
            if (this.bodies.length < 40) this.bodies.push(body);
        }
        return this.bodies.length;
    }

    // vector exhaust: stroked triangles snapped to discrete flicker sizes,
    // growing straight out of the hull's wireframe edges. No fill, no glow,
    // no drift.
    /** Vector exhaust: stroked triangles snapped to discrete flicker sizes for the main plume and the RCS ports. */
    drawEngineFx(t: number): void {
        let g = this.engineGfx;
        g.clear();
        if (!this.ship || this.ship.destroyed) return;
        const c = Math.cos(this.ship.angle), s = Math.sin(this.ship.angle);
        const toWorld = (p: number[]): Vec => ({
            // this.ship is null-checked at the top of drawEngineFx(); the
            // narrowing does not reach into this arrow
            x: this.ship!.x + (p[0] * c - p[1] * s),
            y: this.ship!.y + (p[0] * s + p[1] * c)   // same ship invariant as the comment above
        });
        // a new discrete size every ~80ms: hard snap, vector flicker
        const flick = (phase: number): number => [0.55, 0.8, 1.0][Math.floor(t / 0.08 + phase) % 3];

        // main engine plume: base spans the tail notch of the hull wireframe
        // (shared corners = connected), apex snaps backward — max ~2/3 hull
        g.lineStyle(1.5, 0xff8800, 0.95);
        if (this.engineActive) {
            const size = flick(0);
            const apex = toWorld([SHIP_PTS[2][0] - 14 * size, 0]);   // max ~2/3 hull length behind the tail notch
            const a = toWorld(SHIP_PTS[2]);
            const b = toWorld(SHIP_PTS[3]);
            g.lineBetween(a.x, a.y, apex.x, apex.y);
            g.lineBetween(apex.x, apex.y, b.x, b.y);
        }

        // rcs plumes: stroked triangle per firing port, apex out at ~1/3 hull
        g.lineStyle(1.5, 0xbfffd0, 0.9);
        this.rcsFired.forEach((p, idx): void => {
            const size = flick(1 + idx * 0.33);
            const len = 4 + 3 * size;
            const bx = -p.ey * 2, by = p.ex * 2;   // base half-width, ⟂ exhaust
            g.lineBetween(p.nx + bx, p.ny + by, p.nx + p.ex * len, p.ny + p.ey * len);
            g.lineBetween(p.nx + p.ex * len, p.ny + p.ey * len, p.nx - bx, p.ny - by);
        });
    }

    // vector ship: phosphor wireframe chevron, no fill; wrap-ghost copies at
    // the screen seam; alpha dips while the respawn shield is up
    /** The phosphor wireframe chevron with seam-ghost copies and the respawn-shield blink. */
    drawShip(): void {
        let g = this.shipGfx;
        g.clear();
        if (!this.ship || this.ship.destroyed) return;
        const blink = this.gameState === 'PLAYING' && this.shipInvuln > 0
            ? (Math.floor(this.time.now / 90) % 2 === 0 ? 0.3 : 0.95)
            : 1;
        const c = Math.cos(this.ship.angle), s = Math.sin(this.ship.angle);
        const toWorld = (p: number[], ox: number, oy: number): Vec => ({
            // this.ship is null-checked at the top of drawShip(); the
            // narrowing does not reach into this arrow
            x: this.ship!.x + ox + (p[0] * c - p[1] * s),
            y: this.ship!.y + oy + (p[0] * s + p[1] * c)   // same ship invariant as the comment above
        });
        const offs: number[][] = this.ship.seamGhosts();
        for (const [ox, oy] of offs) {
            g.lineStyle(2, 0x5fff8a, blink);
            const pts = SHIP_PTS.map(p => toWorld(p, ox, oy));
            // closed 5-edge outline via explicit segments (lineBetween is the
            // one stroke API confirmed rendering in this Phaser build)
            for (let i = 0; i < pts.length; i++) {
                const a = pts[i], b = pts[(i + 1) % pts.length];
                g.lineBetween(a.x, a.y, b.x, b.y);
            }
            g.fillStyle(0xaaffcc, blink);
            for (const p of SHIP_PIPS) {
                const w = toWorld(p, ox, oy);
                g.fillRect(w.x - 1, w.y - 1, 2, 2);
            }
        }
    }

    // Point Defense-style crosshair: cyan tick marks + center dot
    /** The Point Defense-style crosshair: cyan ticks + center dot. */
    drawCrosshair(): void {
        let g = this.crosshairGfx;
        g.clear();
        if (!this.hasMouse) return;
        let x = Math.round(this.crossX), y = Math.round(this.crossY);
        g.lineStyle(1, 0x00ffff, 0.9);
        g.lineBetween(x - 12, y, x - 5, y);
        g.lineBetween(x + 5, y, x + 12, y);
        g.lineBetween(x, y - 12, x, y - 5);
        g.lineBetween(x, y + 5, x, y + 12);
        g.fillStyle(0x00ffff, 1);
        g.fillRect(x - 1, y - 1, 2, 2);
    }

    // shot solver: always on — a Point Defense-style forward sim. The candidate
    // round is marched through TIME against the whole field stepped forward
    // (every rock at its future pose), so occlusion resolves in time,
    // overpenetration chains into the next rock, airbursts are predicted
    // events, and rupture predictions use the live sim's exact selectRupture.
    /** The always-on shot solver preview (time-marched, rupture-exact). */
    updateSolver(t: number): void {
        this.solverGfx.clear();
        this.solverText.setVisible(false);
        // touch players get the solver too: the prediction returns null unless
        // the nose ray actually hits a rock, so it shows exactly when the ship
        // is oriented towards an asteroid — mouse or not
        if (this.gameState !== 'PLAYING') return;
        if (!this.ship || this.ship.destroyed) return;
        const fx = Math.cos(this.ship.angle), fy = Math.sin(this.ship.angle);
        this.shotSolver.update(fx, fy, t, this.solverGfx, this.solverText);
    }

    // red dotted trajectory + warning chevrons for any rock moving fast
    // enough to be a hazard; the path runs 1.25 screens ahead, wrapping the torus
    /** Red dotted trajectories + chevrons for rocks fast enough to be hazards. */
    drawWarnings(t: number): void {
        const g = this.warnGfx;
        g.clear();
        if (this.gameState !== 'PLAYING') return;
        for (const b of this.bodies) {
            if (b.destroyed || b.isShip || b.rockCount === 0) continue;
            const spd = Math.hypot(b.vx, b.vy);
            if (spd < TUNE.WARN_SPEED) continue;
            const dx = b.vx / spd, dy = b.vy / spd;
            const a = Math.floor(t * 3.5 + b.id * 0.37) % 2 === 0 ? 0.85 : 0.2;   // hard blink, vector-monitor style
            g.fillStyle(0xff3020, a);
            for (let d = 12; d <= 1000; d += 12) {
                // the torus periods: x wraps at WORLD, y at WORLD_Y (the field
                // is 4:3 — the old `% W` on y marched chevrons off the map)
                let px = (b.x + dx * d) % WORLD, py = (b.y + dy * d) % WORLD_Y;
                if (px < 0) px += WORLD;
                if (py < 0) py += WORLD_Y;
                g.fillRect(Math.round(px) - 1, Math.round(py) - 1, 2, 2);
                if (d % 160 === 0) {
                    // flanking chevron pairs, pointing along the direction of travel
                    const nx = -dy, ny = dx;
                    for (const sgn of [1, -1]) {
                        const bx = px + nx * 8 * sgn, by = py + ny * 8 * sgn;
                        g.fillTriangle(
                            bx + dx * 5, by + dy * 5,
                            bx - dx * 3 + nx * 3 * sgn, by - dy * 3 + ny * 3 * sgn,
                            bx - dx * 3 - nx * 3 * sgn, by - dy * 3 - ny * 3 * sgn
                        );
                    }
                }
            }
        }
    }

    // level-1 control glyphs: small labels fanned around the ship that
    // dismiss themselves as each control is actually used
    /** The level-1 control glyphs fanned around the ship, de-overlapped by measured text bounds. */
    showCtlGlyphs(): void {
        const coarse = window.matchMedia('(pointer: coarse)').matches;
        const defs = coarse ? [
            { id: 'wasd', txt: 'DRAG = MANEUVER', ox: 0, oy: -36 },
            { id: 'shift', txt: 'ENG = MAIN ENGINE', ox: -46, oy: 24 },
            { id: 'fire', txt: 'TAP = AIM + FIRE', ox: 46, oy: 24 },
            { id: 'ping', txt: 'PING = RADAR', ox: -54, oy: -14 }
        ] : [
            { id: 'wasd', txt: 'WASD MANEUVER', ox: 0, oy: -36 },
            { id: 'shift', txt: 'SHIFT = MAIN ENGINE', ox: -50, oy: 24 },
            { id: 'fire', txt: 'SPACE / CLICK = FIRE', ox: 50, oy: 24 },
            { id: 'ping', txt: 'R = RADAR PING', ox: -58, oy: -14 }
        ];
        this.hideCtlGlyphs();
        this.ctlGlyphs = defs.map(d => ({
            id: d.id, ox: d.ox, oy: d.oy, done: false,
            // only reachable from startGame(), right after respawnShip() created the ship
            txt: this.add.text(this.ship!.x + d.ox, this.ship!.y + d.oy, d.txt, {
                fontFamily: 'monospace', fontSize: '10px', color: '#9fe8b0', fontStyle: 'bold'
            }).setOrigin(0.5, 0.5).setAlpha(0.85).setDepth(13)
        }));
        // measured de-overlap: real text bounds + padding, nudge overlapping
        // labels apart so the glyphs can never collide regardless of wording
        const pad = 6, shipX = this.ship!.x, shipY = this.ship!.y;   // same ship invariant as the comment above
        const boxes = this.ctlGlyphs.map(g => ({
            g,
            hw: (g.txt.width + pad * 2) / 2,
            hh: (g.txt.height + pad * 2) / 2,
            x: shipX + g.ox,
            y: shipY + g.oy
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
            bx.g.ox = Math.max(bx.hw, Math.min(this.W - bx.hw, bx.x)) - shipX;   // keep on screen
            bx.g.oy = bx.y - shipY;
        }
        this._glyphFire = false;
        this._glyphPing = false;
        this._glyphT = 20;   // safety cap: unused glyphs fade after 20s
    }

    /** Dismisses each glyph as its control is actually used (20s safety cap). */
    updateCtlGlyphs(dt: number): void {
        if (!this.ctlGlyphs || !this.ctlGlyphs.length) return;
        const c = this.controls, k = c && c.keys;
        const done: Record<string, boolean> = {
            wasd: !!(k && (k.W.isDown || k.A.isDown || k.S.isDown || k.D.isDown)) || !!c.joy,
            shift: !!(c && c.spool > 0.05),
            fire: !!this._glyphFire,
            ping: !!this._glyphPing
        };
        const ship = this.ship;
        let left = 0;
        for (const g of this.ctlGlyphs) {
            if (g.done) continue;
            if (done[g.id] || this.gameState !== 'PLAYING' || this._glyphT <= 0) {
                g.done = true;
                this.tweens.add({ targets: g.txt, alpha: 0, duration: 400, onComplete: () => g.txt.destroy() });
                continue;
            }
            left++;
            if (ship && !ship.destroyed) g.txt.setPosition(ship.x + g.ox, ship.y + g.oy);
        }
        this._glyphT -= dt;
        if (!left) this.ctlGlyphs = [];
    }

    /** Fades and drops every glyph. */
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

    /** The frame tick: input, sim sections, particles, the full draw pass, the audio bed and the ?perf=1 hitch log. */
    override update(time: number, delta: number): void {
        let dt = Math.min(delta / 1000, 0.05);
        if (PERF_ON) perfReset();

        // start / restart via keyboard
        if (this.controls && this.controls.keys) {
            let sp = this.controls.keys.SPACE.isDown;
            if (sp && !this._startLatch) {
                if (this.gameState === 'READY') {
                    this.startGame();
                    this.controls._spLatched = true;   // starting must not fire
                }
                else if (this.gameState === 'GAMEOVER') this.scene.restart({ wave: 1, score: 0, lives: 3, started: true });
            }
            this._startLatch = sp;
        }

        if (this.gameState === 'PLAYING') {
            // exhaust records are strictly per-frame: cleared before the
            // frame's inputs run, so plumes can never leave stale trails
            this.rcsFired = [];
            this.engineActive = null;
            this.controls.update(dt);
            const fired = this.controls.consumeFire();
            if (fired) { fireBullet(this); this._glyphFire = true; }
            if (this.controls.consumePing()) { this.pingSys.tryPing(); this._glyphPing = true; }
            this.updateCtlGlyphs(dt);
            if (this.snd) this.snd.setRcs(this.rcsFired.length > 0);
        } else {
            this.controls.spool *= Math.max(0, 1 - 6 * dt);
            this.controls.hideJoystick();
            this.engineActive = null;
            this.rcsFired = [];
            if (this.snd) this.snd.setRcs(false);
        }

        if (this.gameState === 'PLAYING') {
            updateBullets(this, dt);
            applyMagnetism(this, dt);
            stepBodies(this, dt);
            collideBodies(this, dt);
            updateGravel(this, dt);
            this.pingSys.update(dt);
            this.collectPgm();
            // sector clear must not depend on a collect/vaporize event firing:
            // availablePgm() can hit zero silently (e.g. a husk host dying), so
            // re-check every frame while playing
            this.checkWaveClear();
        } else if (this.gameState !== 'GAMEOVER') {
            // title screen: rocks just float — collisions and damage are off
            stepBodies(this, dt);
            updateGravel(this, dt);
        }

        // invulnerability blink: alpha of the wireframe outline in drawShip
        if (this.ship && !this.ship.destroyed && this.gameState === 'PLAYING' && this.shipInvuln > 0) {
            this.shipInvuln -= dt;
        }

        // particles + drawing
        this.sparks = this.updateParticles(this.sparks, dt, time / 1000);
        for (let tw of this.twinkles) tw.setAlpha(0.25 + 0.3 * Math.abs(Math.sin(time / 700 + tw.phase)));
        syncOutlines(this);
        drawGravel(this, this.gravelGfx, time / 1000);
        drawBullets(this, this.bulletGfx);
        drawWhisker(this, this.whiskerGfx);
        drawReveals(this, this.revealGfx);
        drawPgms(this, this.pgmGfx, time / 1000);
        this.updateFlares(time / 1000);
        // (the original passed `time` to the zero-argument drawShip(); the
        //  extra argument was ignored, and the typings reject it)
        this.drawShip();
        this.drawEngineFx(time / 1000);
        this.drawCrosshair();
        this.drawWarnings(time / 1000);
        this.updateSolver(time / 1000);

        // audio bed
        // heartbeat tempo is relative to the level's opening entropy: every
        // level opens at the slow pulse and ramps as the player stirs the field
        const e = this.entropy01();
        const rel = Math.max(0, Math.min(1, (e - this.entropyBase) / Math.max(0.001, 1 - this.entropyBase)));
        this.snd.updateHeartbeat(rel, dt);
        this.snd.engine(this.controls ? this.controls.spool : 0, dt);

        // hitch log (?perf=1): frames whose TOP-LEVEL sim sections exceed
        // ~15ms, or whose REAL frame gap exceeds 30ms (Phaser's smoothed
        // delta under-reports true frame gaps). Entries also carry every
        // nested section (bake/contours/exposure/recompute/erodeThin/...)
        // so stepBodies fully decomposes in the log.
        if (PERF_ON) {
            const now = performance.now();
            const gap = now - (this._lastUpdateNow || now);
            this._lastUpdateNow = now;
            // perfSnapshot() only returns null when PERF_ON is false
            const snap = perfSnapshot()!;
            const TOPS = ['updateBullets', 'applyMagnetism', 'stepBodies', 'collideBodies', 'updateGravel', 'solver'];
            let sim = 0;
            for (const k of TOPS) sim += snap[k] || 0;
            if (sim > 15 || gap > 30) {
                const entry: HitchEntry = { t: Math.round(now), gap: Math.round(gap), sim: +sim.toFixed(1) };
                for (const k in snap) if (snap[k] > 0.3) entry[k] = +snap[k].toFixed(1);
                (window.__hitchLog ||= []).push(entry);
                if (window.__hitchLog.length > 200) window.__hitchLog.shift();
                console.log('[perf] hitch ' + JSON.stringify(entry));
            }
        }
    }
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: 800,
    height: 600,
    backgroundColor: '#050a10',
    scene: CollisteroidsScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// (the original kept an unused `game` binding; noUnusedLocals forces its removal)
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

export type { CollisteroidsScene };

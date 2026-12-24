/**
 * pointdefense — the core scene: Missile Command with destructible terrain.
 * Produces: PointDefenseScene (waves, batteries, scoring, combos), Building and PlayerMissile bodies, the Phaser game boot and the svGame handle.
 * Consumes: the enemy spawn picker, Sand, SoundManager, TwinkleFX, TargetPrediction, the sv-core helpers, pointer/pad input.
 */
import { spawnRandomEnemy } from './enemies.js';
import { SoundManager } from './sound.js';
import { TwinkleFX } from './twinklefx.js';
import { TargetPrediction, MISSILE_SPEED, BLAST, SW_MULT, SW_TIME, SW_LIFE_DIV, SW_ALPHA, SW_FADE_AT } from './targetprediction.js';
import { Sand, MOUNTAIN_H } from './sand.js';
import { loadHighScore, saveHighScore, assetError, fatal, errorMessage, twinkle } from './sv-core.js';
import type { Enemy } from './enemies.js';
import type { BlastType } from './targetprediction.js';
import type { Twinkle } from './twinklefx.js';

/** READY waits for the first click; PLAYING spawns enemies; LEVELCLEAR and GAMEOVER wait for the next one. */
type GameState = 'READY' | 'PLAYING' | 'GAMEOVER' | 'LEVELCLEAR';

/** Axis-aligned box in scene pixels. */
interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** One window of a building. */
interface BuildingWindow {
    x: number;
    y: number;
    lit: boolean;
    tp: Twinkle;
}

/** One explosion: grows along a sine to maxR, optionally leading with a shockwave. */
interface Explosion {
    x: number;
    y: number;
    t: number;
    life: number;
    maxR: number;
    ri: number;
    color: number;
    hasShockwave: boolean;
    /** The player missile this blast is credited to; null for ground impacts. */
    owner: PlayerMissile | null;
    radiusAt(tt: number): number;
    radius(): number;
    swRadiusAt(tt: number): number;
    swRadius(): number;
}

/** One launcher: its art, its ammo and the sand that was heaped under it. */
interface Battery {
    x: number;
    rect: Rect;
    muzzleY: number;
    missiles: number;
    alive: boolean;
    gfx: Phaser.GameObjects.Graphics;
    /** Written by create() for every battery, right after the world is built. */
    startSand: number;
}

/** Kill chain credited to one player missile. */
interface Combo {
    count: number;
    x: number;
    y: number;
    direct: boolean;
}

/** One chain handed to the finalization pass: the missile and its chain. */
type ComboEntry = [PlayerMissile, Combo];

/** One dot of the floor line that lights up under the crosshair. */
interface FloorDot {
    phase: number;
    speed: number;
    level: number;
}

/** Scene data passed by scene.restart() after a game over. */
interface SceneData {
    level?: number;
    score?: number;
}

const W = 800;
const H = 600;
const GROUND_Y = 560;
const GROUND_BAND = 20;
const SHOT_FLOOR_Y = GROUND_Y - MOUNTAIN_H;   // mountain-tip height

const BATT_W = 28, BATT_H = 14, BATT_TOP_OFF = 14;

const COLOR = {
    ground: 0x00aaaa,
    horizon: 0x66ffff,
    trail: 0xff8800,
    missileHead: 0xffffff,
    pip: 0xffffff,
    buildingShades: [0x00ffff, 0x33d6d6, 0x5cbfbf, 0x88e8e8],
    rubble: 0x1f5b5b
};

const AMMO_PER_BATTERY = 10;
const BUILDING_BONUS = 25;
const AMMO_BONUS = 10;
const POINTS_PER_KILL = 25;

// CA Constants
const BORDER = 4, RED = 5, FUEL = 8;

/** Smoothstep clamp of v into [0, 1]. */
function smooth01(v: number): number {
    let t = Math.min(1, Math.max(0, v));
    return t * t * (3 - 2 * t);
}

/** True when a circle hits an axis-aligned rect. */
function circleRectHit(cx: number, cy: number, r: number, rect: Rect): boolean {
    let nx = Math.max(rect.x, Math.min(cx, rect.x + rect.w));
    let ny = Math.max(rect.y, Math.min(cy, rect.y + rect.h));
    return Math.hypot(cx - nx, cy - ny) <= r;
}

class Building {
    declare scene: PointDefenseScene;
    declare x: number;
    declare y: number;
    declare w: number;
    declare h: number;
    declare color: number;
    declare alive: boolean;
    declare gfx: Phaser.GameObjects.Graphics;
    // Created by generateWindows(), which the constructor calls (hit() empties it again).
    declare windows: BuildingWindow[];

    constructor(scene: PointDefenseScene, x: number, w: number, h: number, color: number) {
        this.scene = scene;
        this.x = x;
        this.y = GROUND_Y - h;
        this.w = w;
        this.h = h;
        this.color = color;
        this.alive = true;
        this.gfx = scene.add.graphics().setDepth(2);
        this.generateWindows();
        this.redraw();
    }

    /** The building's box as a Rect. */
    get rect(): Rect {
        return { x: this.x, y: this.y, w: this.w, h: this.h };
    }

    /** Seeds the lit/unlit window grid across the facade. */
    generateWindows(): void {
        this.windows = [];
        let pitch = 4, size = 2, margin = 1;
        let cols = Math.floor((this.w - 2 * margin + (pitch - size)) / pitch);
        let rows = Math.floor((this.h - 2 * margin + (pitch - size)) / pitch);
        if (cols < 1 || rows < 1) return;
        let ox = this.x + Math.floor((this.w - (cols * pitch - (pitch - size))) / 2);
        let oy = this.y + this.h - margin - (rows * pitch - (pitch - size));
        
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                this.windows.push({
                    x: ox + c * pitch,
                    y: oy + r * pitch,
                    lit: Math.random() < 0.85,
                    tp: {
                        phase: Math.random() * Math.PI * 2,
                        speed: 1.5 + Math.random() * 3.5,
                        min: 0.45, max: 1.0
                    }
                });
            }
        }
    }

    /** Redraws the solid block; destroyed buildings leave the CA to draw the ruin. */
    redraw(): void {
        this.gfx.clear();
        if (!this.alive) return; // Let the CA handle the visuals for destroyed buildings
        this.gfx.fillStyle(this.color, 1);
        this.gfx.fillRect(this.x, this.y, this.w, this.h);
    }

    /** Destroys the building: converts its cells to burning fuel. */
    hit(_explosion: Explosion): void {
        if (!this.alive) return;
        this.alive = false;
        this.windows = [];
        this.gfx.clear(); // Hide the solid building graphic

        // Convert remaining building cells to FUEL and ignite
        for (let y = this.y; y < this.y + this.h; y++) {
            for (let x = this.x; x < this.x + this.w; x++) {
                if (this.scene.sand.get(x, y) === BORDER) {
                    this.scene.sand.set(x, y, FUEL);
                }
            }
        }
        
        // Drop a spark of RED at the base to start the fire
        this.scene.sand.set(this.x + Math.floor(this.w / 2), this.y + this.h - 2, RED);
        
        this.scene.soundManager.playCityHit();
    }

    /** Per-frame collapse logic (removed — buildings burn, they do not crumble). */
    update(_dt: number): void {
        // Collapse logic fully removed
    }
}

class PlayerMissile {
    declare scene: PointDefenseScene;
    declare ox: number;
    declare oy: number;
    declare x: number;
    declare y: number;
    declare tx: number;
    declare ty: number;
    declare speed: number;
    declare total: number;
    declare traveled: number;
    declare vx: number;
    declare vy: number;
    declare dead: boolean;

    constructor(scene: PointDefenseScene, sx: number, sy: number, tx: number, ty: number) {
        this.scene = scene;
        this.ox = sx; this.oy = sy;
        this.x = sx; this.y = sy;
        this.tx = tx; this.ty = ty;
        this.speed = MISSILE_SPEED;
        let dx = tx - sx, dy = ty - sy;
        let d = Math.hypot(dx, dy) || 1;
        this.total = d;
        this.traveled = 0;
        this.vx = dx / d * this.speed;
        this.vy = dy / d * this.speed;
        this.dead = false;
    }

    /** Flies one frame; detonates on arrival or on hitting solid terrain. */
    update(dt: number): void {
        this.traveled += this.speed * dt;
        if (this.traveled >= this.total) { this.detonate(); return; }
        this.x += this.vx * dt;
        this.y += this.vy * dt;
        if (this.scene.sand.isSolid(this.x, this.y)) this.detonate();
    }

    /** Lays the flight trail into the sand and spawns the player blast. */
    detonate(): void {
        if (this.dead) return;
        this.dead = true;
        this.scene.sand.convertTrailToSand(this);
        this.scene.spawnExplosion(this.x, this.y, 'player', this);
        this.scene.soundManager.playExplosion();
    }
}

class PointDefenseScene extends Phaser.Scene {
    // Every field is assigned in create(); `declare` keeps the compiled class
    // free of field initializers, so property order matches the original.
    declare level: number;
    declare score: number;
    declare highScore: number;
    declare gameState: GameState;
    declare groundY: number;
    declare shotFloorY: number;
    declare playerMissiles: PlayerMissile[];
    declare enemies: Enemy[];
    declare explosions: Explosion[];
    /** Kills credited to each player missile, finalized once its blasts are over. */
    declare combos: Map<PlayerMissile, Combo>;
    declare pendingEnemies: number;
    declare spawnTimer: number;
    /** By 8 px slot; a slot stays empty until the cursor pass first reaches it. */
    declare floorDots: (FloorDot | undefined)[];
    declare trailG: Phaser.GameObjects.Graphics;
    declare enemyTrailG: Phaser.GameObjects.Graphics;
    declare explG: Phaser.GameObjects.Graphics;
    declare uiG: Phaser.GameObjects.Graphics;
    declare buildings: Building[];
    declare batteries: Battery[];
    // Created in create(), after the batteries and before the input handlers; never reset to null.
    declare sand: Sand;
    declare twinkle: TwinkleFX;
    declare predictor: TargetPrediction;
    declare hasMouse: boolean;
    declare crossX: number;
    /** START/FIRE edges from the shared pad (docs §12 — no keyboard here). */
    declare startLatch: boolean;
    declare fireLatch: boolean;
    declare crossY: number;
    declare titleText: Phaser.GameObjects.Text;
    declare promptText: Phaser.GameObjects.Text;
    declare waveText: Phaser.GameObjects.Text;
    declare bonusText: Phaser.GameObjects.Text;
    declare gameOverText: Phaser.GameObjects.Text;
    // Created near the end of create(); never reset to null.
    declare soundManager: SoundManager;

    constructor() {
        super('pointdefense');
    }

    /** Registers the asset-load error handler (any failure raises the fatal overlay). */
    preload(): void {
        this.load.on('loaderror', (file: Phaser.Loader.File): void => {
            assetError(file);
        });
    }

    /** Builds the city, batteries, terrain, effects, input and menus; SceneData carries level/score across restarts. */
    create(data: SceneData = {}): void {
        try {
            this.level = data.level || 1;
            this.score = data.score || 0;
            this.highScore = loadHighScore('pdHighScore');

            this.gameState = 'READY';
            this.groundY = GROUND_Y;
            this.shotFloorY = SHOT_FLOOR_Y;
            this.playerMissiles = [];
            this.enemies = [];
            this.explosions = [];
            this.combos = new Map();
            this.pendingEnemies = 0;
            this.spawnTimer = 0;
            this.floorDots = [];

            this.trailG = this.add.graphics();
            this.enemyTrailG = this.add.graphics();
            this.explG = this.add.graphics();
            this.explG.setDepth(10);
            this.uiG = this.add.graphics();
            this.uiG.setDepth(60);

            let ground = this.add.graphics();
            ground.fillGradientStyle(COLOR.ground, COLOR.ground, COLOR.ground, COLOR.ground, 1, 1, 0, 0);
            ground.fillRect(0, GROUND_Y, W, GROUND_BAND);
            ground.lineStyle(2, COLOR.horizon, 1);
            ground.lineBetween(0, GROUND_Y, W, GROUND_Y);

            this.buildings = [];
            let cityXs = [150, 230, 310, 490, 570, 650];
            let cityShapes = [
                { off: -20, w: 9, h: 14 },
                { off: -9,  w: 10, h: 22 },
                { off: 3,   w: 8, h: 12 },
                { off: 14,  w: 9, h: 18 }
            ];
            for (let cx of cityXs) {
                for (let shape of cityShapes) {
                    let x = cx + shape.off;
                    let h = shape.h + Math.floor(Math.random() * 6); 
                    let color = COLOR.buildingShades[Math.floor(Math.random() * COLOR.buildingShades.length)];
                    this.buildings.push(new Building(this, x, shape.w, h, color));
                }
            }

            this.batteries = [];
            for (let bx of [60, 400, 740]) this.batteries.push(this.makeBattery(bx));

            this.sand = new Sand(this);
            this.sand.buildWorld(this.batteries, this.buildings.map(b => b.rect));
            for (let b of this.batteries) {
                b.startSand = this.sand.countSandInBatteryFootprint(b);
            }

            this.twinkle = new TwinkleFX(this);
            this.twinkle.createStars(50);
            this.twinkle.createWindows(this.buildings);

            this.predictor = new TargetPrediction(this);

            this.hasMouse = false;
            this.crossX = W / 2;
            this.crossY = H / 2;
            this.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
                this.crossX = Phaser.Math.Clamp(p.x, 0, W);
                this.crossY = Phaser.Math.Clamp(p.y, 0, SHOT_FLOOR_Y);
                if (!p.wasTouch) this.setMousePresent(true);
            });
            this.input.on('gameout', () => this.setMousePresent(false));
            this.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
                if (!p.wasTouch) this.setMousePresent(true);
                this.onPointerDown(p.x, p.y);
            });

            this.titleText = this.add.text(W / 2, 210, 'POINT DEFENSE', { fontFamily: 'Courier New', fontSize: '48px', color: '#00ffcc' }).setOrigin(0.5);
            this.promptText = this.add.text(W / 2, 270, 'CLICK OR TAP TO START', { fontFamily: 'Courier New', fontSize: '20px', color: '#ffffff' }).setOrigin(0.5);
            this.waveText = this.add.text(W / 2, 140, '', { fontFamily: 'Courier New', fontSize: '32px', color: '#ffff66' }).setOrigin(0.5).setVisible(false);
            this.bonusText = this.add.text(W / 2, 180, '', { fontFamily: 'Courier New', fontSize: '28px', color: '#66ff66', align: 'center' }).setOrigin(0.5).setVisible(false);
            this.gameOverText = this.add.text(W / 2, 240, 'GAME OVER', { fontFamily: 'Courier New', fontSize: '48px', color: '#ff3333' }).setOrigin(0.5).setVisible(false);

            this.soundManager = new SoundManager(this);
            // the pause menu's VOLUME knob (sv-embed v7)
            window.svVolume = { master: (v: number): void => this.soundManager.setVolume(v) };
            this.events.once('shutdown', () => this.soundManager.destroy());

            this.refreshHUD();
            window.gameLoaded = true;
        } catch (err) {
            console.error('Scene create() failed:', err);
            // what this block throws is Error objects (SoundManager's `new Error`, Phaser, browser APIs), all with .message as the original assumes
            fatal(errorMessage(err));
        }
    }

    /** Hides the OS cursor while the custom crosshair is live. */
    setMousePresent(present: boolean): void {
        if (this.hasMouse === present) return;
        this.hasMouse = present;
        if (this.game.canvas) this.game.canvas.style.cursor = present ? 'none' : 'default';
    }

    /** Builds one launcher at bx with its art and full ammo. */
    makeBattery(bx: number): Battery {
        let g = this.add.graphics().setDepth(2);
        // startSand is not in the literal: create() adds it to every battery right after buildWorld()
        let b = {
            x: bx,
            rect: { x: bx - BATT_W / 2, y: GROUND_Y - BATT_TOP_OFF, w: BATT_W, h: BATT_H },
            muzzleY: GROUND_Y - MOUNTAIN_H - 3,
            missiles: AMMO_PER_BATTERY,
            alive: true,
            gfx: g
        } as Battery;
        this.drawBatteryArt(b);
        return b;
    }

    /** Draws the battery block, ammo pips or the rubble. */
    drawBatteryArt(b: Battery): void {
        let g = b.gfx;
        g.clear();
        if (!b.alive) {
            g.fillStyle(COLOR.rubble, 1);
            g.fillRect(b.x - 14, GROUND_Y - 8, 12, 8);
            g.fillRect(b.x + 2, GROUND_Y - 6, 12, 6);
            return;
        }
        let r = b.rect;
        g.fillStyle(0xffffff, 1);
        g.fillRect(r.x, r.y, r.w, r.h);
        g.fillStyle(0x000000, 1);
        g.fillRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
        g.fillStyle(COLOR.pip, 1);
        for (let i = 0; i < b.missiles; i++) {
            let px = r.x + 3 + (i % 5) * 5;
            let py = (i < 5) ? r.y + 9 : r.y + 4;
            g.fillRect(px, py, 3, 2);
        }
    }

    spawnInterval(): number { return Math.max(0.5, 1.5 - (this.level - 1) * 0.1); }
    maxConcurrentEnemies(): number { return Math.min(8, 4 + Math.floor((this.level - 1) / 2)); }

    /** Routes a click: start, restart or fire at (x, y). */
    onPointerDown(x: number, y: number): void {
        if (this.gameState === 'READY') { this.startGame(); return; }
        if (this.gameState === 'GAMEOVER') { this.scene.restart({ level: 1, score: 0 }); return; }
        if (this.gameState === 'PLAYING') this.fireAt(x, y);
    }

    /** Hides the title and begins the first wave. */
    startGame(): void {
        this.titleText.setVisible(false);
        this.promptText.setVisible(false);
        this.soundManager.resume();
        this.beginWave();
    }

    /** Opens a wave: the enemy budget, the spawn timer and the banner. */
    beginWave(): void {
        this.gameState = 'PLAYING';
        this.pendingEnemies = Phaser.Math.Clamp(this.level, 10, 30);
        this.spawnTimer = 0.8;
        this.waveText.setText('WAVE ' + this.level).setVisible(true);
        this.time.delayedCall(1500, () => this.waveText.setVisible(false));
        window.svAnnounce?.(`Wave ${this.level} — enemies inbound.`);   // a11y #27
    }

    /** Pays the building/ammo bonuses and shows the wave-clear text. */
    triggerWaveClear(): void {
        this.gameState = 'LEVELCLEAR';
        let buildingsAlive = this.buildings.filter(b => b.alive).length;
        let buildingBonus = buildingsAlive * BUILDING_BONUS;
        let ammoLeft = 0;
        for (let b of this.batteries) if (b.alive) ammoLeft += b.missiles;
        let missileBonus = ammoLeft * AMMO_BONUS;
        this.score += buildingBonus + missileBonus;
        this.refreshHUD();
        this.bonusText.setText('WAVE ' + this.level + ' CLEAR\nBUILDING BONUS +' + buildingBonus + '\nMISSILE BONUS +' + missileBonus).setVisible(true);
        this.soundManager.playLevelClear();
        window.svAnnounce?.(`Wave ${this.level} clear. Building bonus ${buildingBonus}, missile bonus ${missileBonus}.`);   // a11y #27
        this.time.delayedCall(2600, () => this.nextWave());
    }

    /** Finalizes combos, refits the batteries and opens the next wave. */
    nextWave(): void {
        // pending combo chains finalize at the wave they were earned in, then
        // the map clears: a leftover entry must never finalize against the
        // NEXT wave's score multiplier (the old inflation bug)
        this.finalizeCombos();
        this.combos.clear();
        this.level++;
        this.bonusText.setVisible(false);
        
        for (let b of this.batteries) {
            if (b.alive) {
                b.missiles = AMMO_PER_BATTERY;
                this.drawBatteryArt(b);
            }
        }
        
        this.playerMissiles = [];
        this.refreshHUD();
        this.beginWave();
    }

    /** Flips to GAMEOVER: the one high-score checkpoint of the run. */
    triggerGameOver(): void {
        this.gameState = 'GAMEOVER';
        // the ONLY high-score checkpoint (docs §11): once per run, at game
        // over — wave clears must not save or post (that logged the best over
        // and over mid-play on a record run)
        this.saveHighScore();
        this.refreshHUD();
        this.gameOverText.setVisible(true);
        this.promptText.setText('CLICK OR TAP TO RESTART').setVisible(true);
        this.soundManager.playGameOver();
        window.svAnnounce?.(`Game over — final score ${this.score}.`);   // a11y #27
    }

    /** Persists the score when it beats the stored best. */
    saveHighScore(): void {
        if (this.score > this.highScore) {
            this.highScore = this.score;
            saveHighScore('pdHighScore', this.highScore);
        }
    }

    /** Fires from the safest battery, refusing shots that would blast the battery itself. */
    fireAt(x: number, y: number): void {
        let tx = Phaser.Math.Clamp(x, 10, W - 10);
        let ty = Phaser.Math.Clamp(y, 20, SHOT_FLOOR_Y);
        let sel = this.predictor.selectBattery(tx, ty, true);
        if (!sel) return;
        
        let best = sel.battery;
        
        let detonationX = sel.result.safe ? tx : sel.result.x;
        let detonationY = sel.result.safe ? ty : sel.result.y;
        
        let nx = Math.max(best.rect.x, Math.min(detonationX, best.rect.x + best.rect.w));
        let ny = Math.max(best.rect.y, Math.min(detonationY, best.rect.y + best.rect.h));
        let distToBatt = Math.hypot(detonationX - nx, detonationY - ny);
        
        if (distToBatt <= BLAST.player.ri) {
            this.showSafetyStopText(best.x, best.muzzleY);
            this.soundManager.playClick();
            return;
        }
        
        best.missiles--;
        this.drawBatteryArt(best);
        let m = new PlayerMissile(this, best.x, best.muzzleY, tx, ty);
        this.playerMissiles.push(m);
        this.twinkle.spawnTargetMarker(tx, ty, m);
        this.soundManager.playLaunch();
    }

    /** Floats a SAFETY STOP note above a refused shot. */
    showSafetyStopText(x: number, y: number): void {
        let t = this.add.text(x, y - 20, 'SAFETY STOP', { fontFamily: 'Courier New', fontSize: '14px', color: '#ffff00' }).setOrigin(0.5).setDepth(70);
        this.tweens.add({ targets: t, y: y - 40, alpha: 0, duration: 800, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    /** Spawns one weighted-random enemy against the wave budget. */
    spawnEnemy(): void {
        this.pendingEnemies--;
        let e = spawnRandomEnemy(this, this.level);
        if (e) this.enemies.push(e);
    }

    /** Lays an enemy's trail into the sand and detonates it on the ground. */
    enemyImpact(e: Enemy): void {
        this.sand.convertTrailToSand(e);
        this.spawnExplosion(e.x, e.y, 'ground', null);
        this.soundManager.playExplosion();
    }

    /** Kills a battery: clears its footprint and redraws it as rubble. */
    destroyBattery(b: Battery): void {
        b.alive = false;
        b.missiles = 0;
        this.sand.clearRect(b.rect);
        this.drawBatteryArt(b);
        this.soundManager.playBatteryHit();
    }

    /** Scores a kill (direct hits double), chains combos and detonates the wreck. */
    killEnemy(e: Enemy, srcExplosion: Explosion | null, srcMissile?: PlayerMissile): void {
        if (e.dead) return;
        e.dead = true;
        this.sand.convertTrailToSand(e);
        let direct = !srcExplosion && !!srcMissile;
        let base = POINTS_PER_KILL * this.level * (direct ? 2 : 1);
        this.score += base;
        let owner = srcExplosion ? srcExplosion.owner : (srcMissile || null);
        this.spawnExplosion(e.x, e.y, 'enemy', owner);
        if (owner) {
            let c = this.combos.get(owner);
            if (c) { c.count++; c.x = e.x; c.y = e.y; }
            else this.combos.set(owner, { count: 1, x: e.x, y: e.y, direct: direct });
        }
        if (direct) this.showDirectHitText(e.x, e.y);
        this.soundManager.playExplosion();
        this.refreshHUD();
    }

    /** Pays combo bonuses for missiles whose blasts have all ended. */
    finalizeCombos(): void {
        if (this.combos.size === 0) return;
        let done: ComboEntry[] = [];
        for (let [m, c] of this.combos) {
            if (!m.dead) continue;
            if (this.explosions.some(ex => ex.owner === m)) continue;
            done.push([m, c]);
        }
        for (let [m, c] of done) {
            this.combos.delete(m);
            if (c.count < 2) continue;
            let extra = POINTS_PER_KILL * this.level * c.count * (c.count - 1);
            if (c.direct) extra *= 2;
            this.score += extra;
            this.showComboText(c.count, c.x, c.y);
            this.refreshHUD();
        }
    }

    /** Floats the combo label above the last kill. */
    showComboText(n: number, x: number, y: number): void {
        let label = n === 2 ? 'DOUBLE x2' : n === 3 ? 'TRIPLE x3' : 'COMBO x' + n;
        let t = this.add.text(x, y, label, { fontFamily: 'Courier New', fontSize: '18px', color: '#ffff66' }).setOrigin(0.5).setDepth(70);
        this.tweens.add({ targets: t, y: y - 34, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    /** Floats the DIRECT HIT label above a body kill. */
    showDirectHitText(x: number, y: number): void {
        let t = this.add.text(x, y, 'DIRECT HIT x2', { fontFamily: 'Courier New', fontSize: '18px', color: '#ffff66' }).setOrigin(0.5).setDepth(70);
        this.tweens.add({ targets: t, y: y - 34, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    /** Registers an explosion of the given blast type, credited to a missile when known. */
    spawnExplosion(x: number, y: number, type: BlastType, owner: PlayerMissile | null): Explosion {
        let cfg = BLAST[type];
        let ex: Explosion = {
            x: x, y: y, t: 0, life: cfg.life, maxR: cfg.maxR, ri: cfg.ri, color: cfg.color,
            hasShockwave: cfg.hasShockwave,
            owner: owner || null,
            radiusAt: function (tt: number): number { return Math.sin(Math.PI * Math.min(1, Math.max(0, tt / this.life))) * this.maxR; },
            radius: function (): number { return this.radiusAt(this.t); },
            swRadiusAt: function (tt: number): number { return Math.min(1, Math.max(0, tt / SW_TIME)) * this.maxR * SW_MULT; },
            swRadius: function (): number { return this.swRadiusAt(this.t); }
        };
        this.explosions.push(ex);
        return ex;
    }

    /** The frame tick: pad input, cursor/scenery updates, spawning, flight, detonations, damage and the wave/game-over checks. */
    override update(time: number, delta: number): void {
        let dt = Math.min(delta / 1000, 0.05);
        // shared pad (docs §12): START/confirm, FIRE at the crosshair, and the
        // gamepad right stick walks the crosshair (svPad.aim) — this game has
        // no keyboard at all, so the pad is its only button path
        const pad = window.svPad?.state?.() ?? null;
        if (pad) {
            const aim = pad.aim();
            if (Math.abs(aim.x) > 0.15 || Math.abs(aim.y) > 0.15) {
                this.crossX = Phaser.Math.Clamp(this.crossX + aim.x * 420 * dt, 0, W);
                this.crossY = Phaser.Math.Clamp(this.crossY + aim.y * 420 * dt, 0, SHOT_FLOOR_Y);
            }
            const startHeld = pad.held('start');
            if (startHeld && !this.startLatch) {
                if (this.gameState === 'READY') this.startGame();
                else if (this.gameState === 'GAMEOVER') this.scene.restart({ level: 1, score: 0 });
            }
            this.startLatch = startHeld;
            const fireHeld = pad.held('fire');
            if (fireHeld && !this.fireLatch && this.gameState === 'PLAYING') this.onPointerDown(this.crossX, this.crossY);
            this.fireLatch = fireHeld;
        }
        this.drawCursor(time, dt);
        this.twinkle.update(time, dt);
        this.sand.update(time, dt);

        for (let b of this.batteries) {
            if (b.alive) b.muzzleY = this.sand.surfaceY(b.x) - 3;
        }
        this.predictor.update(time, dt);

        for (let b of this.buildings) b.update(dt);

        if (this.gameState !== 'PLAYING') return;

        if (this.pendingEnemies > 0) {
            this.spawnTimer -= dt;
            if (this.spawnTimer <= 0 && this.enemies.length < this.maxConcurrentEnemies()) {
                this.spawnEnemy();
                this.spawnTimer = this.spawnInterval();
            }
        }

        for (let m of this.playerMissiles) m.update(dt);
        for (let e of this.enemies) e.update(dt);

        for (let m of this.playerMissiles) {
            if (m.dead) continue;
            for (let e of this.enemies) {
                if (e.dead) continue;
                if (e.x < 0 || e.x >= W) continue;
                if (Math.abs(m.x - e.x) < 4 && Math.abs(m.y - e.y) < 4) {
                    this.killEnemy(e, null, m);
                    m.detonate();
                    break;
                }
            }
        }

        for (let ex of this.explosions) {
            ex.t += dt;
            this.sand.carveCircle(ex.x, ex.y, ex.ri);

            for (let b of this.batteries) {
                if (b.alive && circleRectHit(ex.x, ex.y, ex.ri, b.rect)) this.destroyBattery(b);
            }
            for (let b of this.buildings) {
                if (b.alive && circleRectHit(ex.x, ex.y, ex.ri, b.rect)) b.hit(ex);
            }

            let r = ex.radius() + 2;
            if (ex.hasShockwave && ex.t < ex.life / SW_LIFE_DIV) r = Math.max(r, ex.swRadius());
            for (let e of this.enemies) {
                if (e.dead) continue;
                if (e.x < 0 || e.x >= W) continue;
                if (Math.hypot(e.x - ex.x, e.y - ex.y) <= r) this.killEnemy(e, ex);
            }
            for (let m of this.playerMissiles) {
                if (m.dead) continue;
                if (Math.hypot(m.x - ex.x, m.y - ex.y) <= r) m.detonate();
            }
        }

        this.explosions = this.explosions.filter(ex => ex.t < ex.life);
        this.playerMissiles = this.playerMissiles.filter(m => !m.dead);
        this.enemies = this.enemies.filter(e => !e.dead);

        this.finalizeCombos();
        this.renderTrails(time);
        this.renderExplosions(time);

        if (this.pendingEnemies === 0 && this.enemies.length === 0 &&
            this.explosions.length === 0 && this.playerMissiles.length === 0) {
            if (this.buildings.some(b => b.alive)) this.triggerWaveClear();
            else this.triggerGameOver();
        }
    }

    /** Draws the floor light show and the crosshair. */
    drawCursor(time: number, dt: number): void {
        this.uiG.clear();
        let fy = this.shotFloorY;
        let t = time / 1000;
        let ease = Math.min(1, dt * 10);

        for (let slot = 0; slot < Math.floor(W / 8); slot++) {
            let d = this.floorDots[slot];
            if (!d) {
                d = this.floorDots[slot] = {
                    phase: Math.random() * Math.PI * 2,
                    speed: 1.5 + Math.random() * 3.5,
                    level: 0
                };
            }
            let dx = slot * 8;
            let target = 0;
            if (this.hasMouse) {
                let v = smooth01(1 - Math.abs(this.crossY - fy) / 60);
                let h = smooth01(1 - Math.abs(dx - this.crossX) / 100);
                target = v * h;
            }
            d.level += (target - d.level) * ease;
            let flicker = twinkle(t, d.phase, d.speed, 0.3, 1.0);
            let a = d.level * flicker;
            if (a < 0.01) continue;
            this.uiG.fillStyle(0x00ffff, a);
            this.uiG.fillRect(dx, fy - 1, 3, 2);
        }

        if (!this.hasMouse) return;
        let x = Math.round(this.crossX), y = Math.round(this.crossY);
        this.uiG.lineStyle(1, 0x00ffff, 0.9);
        this.uiG.lineBetween(x - 12, y, x - 5, y);
        this.uiG.lineBetween(x + 5, y, x + 12, y);
        this.uiG.lineBetween(x, y - 12, x, y - 5);
        this.uiG.lineBetween(x, y + 5, x, y + 12);
        this.uiG.fillStyle(0x00ffff, 1);
        this.uiG.fillRect(x - 1, y - 1, 2, 2);
    }

    /** Draws the missile trails and the enemy trails/heads. */
    renderTrails(time: number): void {
        this.trailG.clear();
        this.trailG.lineStyle(2, COLOR.trail, 0.9);
        for (let m of this.playerMissiles) {
            this.trailG.lineBetween(m.ox, m.oy, m.x, m.y);
            this.trailG.fillStyle(COLOR.missileHead, 1);
            this.trailG.fillRect(m.x - 1, m.y - 1, 3, 3);
        }

        this.enemyTrailG.clear();
        for (let e of this.enemies) {
            if (e.trail && e.trail.length > 1) {
                this.enemyTrailG.lineStyle(2, COLOR.trail, 0.9);
                for (let i = 1; i < e.trail.length; i++) {
                    this.enemyTrailG.lineBetween(e.trail[i-1].x, e.trail[i-1].y, e.trail[i].x, e.trail[i].y);
                }
                let last = e.trail[e.trail.length - 1];
                this.enemyTrailG.lineBetween(last.x, last.y, e.x, e.y);
            } else if (e.dotted) {
                let dx = e.x - e.ox, dy = e.y - e.oy;
                let dist = Math.hypot(dx, dy) || 1;
                let n = Math.floor(dist);
                for (let s = 0; s <= n; s += 8) {
                    let px = Math.round(e.ox + dx * s / n);
                    let py = Math.round(e.oy + dy * s / n);
                    this.enemyTrailG.fillStyle(COLOR.trail, 1);
                    this.enemyTrailG.fillRect(px - 1, py - 1, 2, 2);
                }
            } else {
                this.enemyTrailG.lineStyle(2, COLOR.trail, 0.9);
                this.enemyTrailG.lineBetween(e.ox, e.oy, e.x, e.y);
            }
            let hs = e.headSize || 3;
            let hc = COLOR.missileHead;
            if (e.blink && Math.floor(time / 100) % 2 === 0) hc = 0xff4444;
            this.enemyTrailG.fillStyle(hc, 1);
            this.enemyTrailG.fillRect(Math.round(e.x) - Math.floor(hs / 2), Math.round(e.y) - Math.floor(hs / 2), hs, hs);
        }
    }

    /** Draws the blast circles and the shockwave rings. */
    renderExplosions(time: number): void {
        this.explG.clear();
        let flicker = Math.floor(time / 40) % 2 === 0;
        for (let ex of this.explosions) {
            let r = ex.radius();
            if (r >= 1) {
                this.explG.fillStyle(flicker ? ex.color : 0xffffff, 0.85);
                this.explG.fillCircle(ex.x, ex.y, r);
            }
            if (ex.hasShockwave) {
                let swFade = SW_TIME * SW_FADE_AT;
                if (ex.t < swFade) {
                    let a = SW_ALPHA * (1 - ex.t / swFade);
                    this.explG.lineStyle(2, 0xffffff, a);
                    this.explG.strokeCircle(ex.x, ex.y, ex.swRadius());
                }
            }
        }
    }

    /** Mirrors score/high/level/buildings to the page HUD. */
    refreshHUD(): void {
        if (window.updateStats) {
            window.updateStats(this.score, this.highScore, this.level, this.buildings.filter(b => b.alive).length);
        }
    }
}

export type { PointDefenseScene, Rect, Building, Battery, PlayerMissile };

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: 800, height: 600,
    backgroundColor: '#000000',
    scene: PointDefenseScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// the contract's game handle (window.svGame): the hub's overlay drives
// scale.refresh() through it and embedtest reads it headlessly
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

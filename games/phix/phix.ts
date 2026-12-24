/**
 * phix — the core scene: Qix-style territory claiming.
 * Produces: the PhixScene (grid, trail drawing, capture reveal, lives/levels) plus the Phaser game boot and the svGame handle.
 * Consumes: TerritoryManager, SoundManager, the enemies (Spark/Phix/Fuse), Shockwave, the sv-core helpers, keyboard/pad input.
 */
import { TerritoryManager } from './territory.js';
import { SoundManager } from './sound.js';
import { Spark, Phix, Fuse } from './enemies.js';
import { Shockwave } from './effects.js';
import { loadHighScore, saveHighScore, assetError, fatal, errorMessage } from './sv-core.js';

/** READY waits for START; RESPAWNING is the hit-stop after losing a life. */
type GameState = 'READY' | 'PLAYING' | 'DYING' | 'RESPAWNING' | 'GAMEOVER' | 'LEVELCLEAR';

/** A cell of the trail being drawn, in grid coordinates. */
interface TrailPixel {
    x: number;
    y: number;
}

/** One 1px-high run of captured cells, revealed block by block. */
interface PendingBlock {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Scene data passed by scene.restart() between levels and after a game over. */
interface SceneData {
    level?: number;
    score?: number;
    lives?: number;
}

/** Unit step on the grid (-1, 0 or 1 per axis). */
interface GridDir {
    x: number;
    y: number;
}

class PhixScene extends Phaser.Scene {
    // Every field is assigned in create(); `declare` keeps the compiled class
    // free of field initializers, so property order matches the original.
    /** Grid is 801 x 601 cells, 1:1 with the 800 x 600 canvas plus a border. */
    declare gridWidth: number;
    declare gridHeight: number;
    /** 0 = open, 1 = wall, 2 = trail being drawn, 3 = captured territory. */
    declare grid: Uint8Array;
    declare territoryGraphics: Phaser.GameObjects.Graphics;
    declare borderGraphics: Phaser.GameObjects.Graphics;
    declare trailGraphics: Phaser.GameObjects.Graphics;
    declare player: Phaser.GameObjects.Rectangle;
    declare playerEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
    declare level: number;
    declare score: number;
    declare lives: number;
    declare highScore: number;
    /** Player position in grid coordinates. */
    declare px: number;
    declare py: number;
    declare moveAccumulator: number;
    declare currentDir: GridDir;
    declare isDrawing: boolean;
    declare isFastDrawing: boolean;
    /** True while captured blocks are being revealed (gameplay is paused). */
    declare isProcessing: boolean;
    declare hitstopTimer: number;
    declare activeTrailPixels: TrailPixel[];
    declare gameState: GameState;
    declare claimedArea: number;
    declare drawTime: number;
    declare sparkSpawnTimer: number;
    declare fuse: Fuse | null;
    declare fuseVFX: Phaser.GameObjects.Particles.ParticleEmitter | null;
    declare pendingBlocks: PendingBlock[];
    declare lastRevealedIndex: number;
    declare currentFillColor: number;

    // Rebalanced Speeds
    declare maxSpeed: number;
    declare fastDrawSpeed: number;
    declare slowDrawSpeed: number;

    declare cursors: Phaser.Types.Input.Keyboard.CursorKeys;
    /** SPACE/ENTER — the confirm keys (pad START synthesizes SPACE, docs §12). */
    declare menuKeys: Record<string, Phaser.Input.Keyboard.Key>;
    declare menuLatch: boolean;
    declare sparks: Spark[];
    declare phixes: Phix[];
    declare soundManager: SoundManager;
    declare startButton: Phaser.GameObjects.Text;
    declare gameOverText: Phaser.GameObjects.Text;
    declare restartButton: Phaser.GameObjects.Text;
    declare stageClearText: Phaser.GameObjects.Text;
    declare nextLevelButton: Phaser.GameObjects.Text;

    constructor() {
        super('phix');
    }

    /** Registers the asset-load error handler (any failure raises the fatal overlay). */
    preload(): void {
        this.load.on('loaderror', (file: Phaser.Loader.File): void => {
            assetError(file);
        });
    }

    /** Builds the grid, graphics layers, player, enemies, sound and the menu texts; SceneData carries level/score/lives across restarts. */
    create(data: SceneData = {}): void {
        try {
            let g = this.add.graphics();
            g.fillStyle(0xffffff, 1);
            g.fillCircle(4, 4, 4);
            g.generateTexture('particle', 8, 8);
            g.destroy();

            this.gridWidth = 801;
            this.gridHeight = 601;
            this.grid = new Uint8Array(this.gridWidth * this.gridHeight);

            this.territoryGraphics = this.add.graphics();
            this.borderGraphics = this.add.graphics();
            this.borderGraphics.lineStyle(2, 0x00ffff, 1);
            this.borderGraphics.strokeRect(0, 0, 800, 600);
            this.trailGraphics = this.add.graphics();

            for (let x = 0; x < this.gridWidth; x++) {
                this.grid[x] = 1;
                this.grid[(this.gridHeight - 1) * this.gridWidth + x] = 1;
            }
            for (let y = 0; y < this.gridHeight; y++) {
                this.grid[y * this.gridWidth] = 1;
                this.grid[y * this.gridWidth + this.gridWidth - 1] = 1;
            }

            this.player = this.add.rectangle(400, 600, 8, 8, 0xffff00);

            this.playerEmitter = this.add.particles(400, 600, 'particle', {
                angle: { min: 0, max: 360 },
                speed: { min: 60, max: 140 },
                lifespan: 600,
                scale: { start: 0.6, end: 0 },
                tint: [0x00ffff, 0x0000ff, 0x00ffcc, 0xffffff],
                blendMode: 'ADD',
                frequency: 10
            });

            this.level = data.level || 1;
            this.score = data.score || 0;
            this.lives = data.lives || 3;
            this.highScore = loadHighScore('phixHighScore');

            this.px = 400;
            this.py = 600;
            this.moveAccumulator = 0;

            this.currentDir = { x: 0, y: 0 };
            this.isDrawing = false;
            this.isFastDrawing = true; // Defaults to true now
            this.isProcessing = false;
            this.hitstopTimer = 0;
            this.activeTrailPixels = [];

            this.gameState = 'READY';
            this.claimedArea = 0;

            this.drawTime = 0;
            this.sparkSpawnTimer = 0;
            this.fuse = null;
            this.fuseVFX = null;

            this.pendingBlocks = [];
            this.lastRevealedIndex = 0;
            this.currentFillColor = 0x00ffff;

            // Rebalanced Speeds
            this.maxSpeed = 200;
            this.fastDrawSpeed = 100;
            this.slowDrawSpeed = 50;

            // The keyboard plugin always exists unless the game config disables it.
            this.cursors = this.input.keyboard!.createCursorKeys();
            // as KeySet: addKeys() is typed to return `object`; every name of the string becomes a Key
            this.menuKeys = this.input.keyboard!.addKeys('SPACE,ENTER') as Record<string, Phaser.Input.Keyboard.Key>;
            this.menuLatch = false;

            this.sparks = [];
            this.phixes = [];
            this.spawnPhixes();

            this.soundManager = new SoundManager(this);
            // the pause menu's VOLUME knob (sv-embed v7)
            window.svVolume = { master: (v: number): void => this.soundManager.setVolume(v) };

            this.events.once('shutdown', (): void => {
                this.soundManager.stopAll();
            });

            this.updateUI();

            this.startButton = this.add.text(400, 300, 'START GAME', { fontFamily: 'Courier New', fontSize: '32px', color: '#00ffcc', backgroundColor: '#111', padding: { x: 20, y: 10 } }).setOrigin(0.5).setInteractive();
            this.startButton.on('pointerdown', (): void => {
                this.gameState = 'PLAYING';
                this.startButton.setVisible(false);
                window.svAnnounce?.('Phix started.');   // a11y #27
                // resume() (not this.ctx.resume()): a manager whose init
                // failed has no ctx at all — the old unguarded call threw a
                // TypeError out of START, outside create()'s try/catch
                this.soundManager.resume();
                this.soundManager.playStartSound();
                this.playSpawnEffect(this.px, this.py, 0x00ffff, null);
                this.spawnInitialSparks();

                this.isProcessing = true;
                this.hitstopTimer = 1000;
            });

            this.gameOverText = this.add.text(400, 250, 'GAME OVER', { fontFamily: 'Courier New', fontSize: '48px', color: '#ff0000' }).setOrigin(0.5).setVisible(false);
            this.restartButton = this.add.text(400, 320, 'RESTART', { fontFamily: 'Courier New', fontSize: '32px', color: '#00ffcc', backgroundColor: '#111', padding: { x: 20, y: 10 } }).setOrigin(0.5).setVisible(false).setInteractive();

            // FIXED: Explicitly pass level 1, score 0, and lives 3 to guarantee a full reset
            this.restartButton.on('pointerdown', () => this.scene.restart({ level: 1, score: 0, lives: 3 }));

            this.stageClearText = this.add.text(400, 250, 'STAGE CLEAR!', { fontFamily: 'Courier New', fontSize: '48px', color: '#00ff00' }).setOrigin(0.5).setVisible(false);
            this.nextLevelButton = this.add.text(400, 320, 'NEXT LEVEL', { fontFamily: 'Courier New', fontSize: '32px', color: '#00ffcc', backgroundColor: '#111', padding: { x: 20, y: 10 } }).setOrigin(0.5).setVisible(false).setInteractive();
            this.nextLevelButton.on('pointerdown', () => this.scene.restart({ level: this.level + 1, score: this.score, lives: this.lives }));

            window.updateProgress(0);
            window.gameLoaded = true;
        } catch (err) {
            console.error('Scene create() failed:', err);
            fatal(errorMessage(err));
        }
    }

    /** Two roaming Phix from level 3 on, one before. */
    spawnPhixes(): void {
        let count = this.level >= 3 ? 2 : 1;
        for (let i = 0; i < count; i++) {
            let x = 200 + (i * 400);
            this.phixes.push(new Phix(this, this.grid, x, 300, 0xff3300));
        }
    }

    /** One spark from each side of the top edge. */
    spawnInitialSparks(): void {
        this.playSpawnEffect(400, 0, 0xff5500, (): void => {
            if (this.gameState === 'PLAYING' || this.gameState === 'RESPAWNING') this.sparks.push(new Spark(this, this.grid, 400, 0, 0xff5500, { x: -1, y: 0 }));
        });
        this.playSpawnEffect(400, 0, 0xff8800, (): void => {
            if (this.gameState === 'PLAYING' || this.gameState === 'RESPAWNING') this.sparks.push(new Spark(this, this.grid, 400, 0, 0xff8800, { x: 1, y: 0 }));
        });
        this.soundManager.playEnemySpawnSound();
    }

    /** Mirrors score/high score/lives/level to the page HUD via the window bridge. */
    updateUI(): void {
        if (window.updateStats) window.updateStats(this.score, this.highScore, this.lives, this.level);
    }

    /** Converging particle burst at (x, y); onComplete fires when it has gathered. */
    playSpawnEffect(x: number, y: number, tint: number, onComplete: (() => void) | null): void {
        for(let i=0; i<60; i++) {
            let angle = Math.random() * Math.PI * 2;
            let dist = 200 + Math.random() * 300;
            let startX = x + Math.cos(angle) * dist;
            let startY = y + Math.sin(angle) * dist;

            startX = Phaser.Math.Clamp(startX, 0, 800);
            startY = Phaser.Math.Clamp(startY, 0, 600);

            let p = this.add.image(startX, startY, 'particle');
            p.setScale(0.5 + Math.random() * 0.5);
            p.setTint(tint);
            p.setBlendMode(Phaser.BlendModes.ADD);

            this.tweens.add({
                targets: p,
                x: x, y: y,
                duration: 1000,
                ease: 'Quad.in',
                onComplete: () => p.destroy()
            });
        }
        if (onComplete) this.time.delayedCall(1000, onComplete);
    }

    /** Hides the player and bursts its particles outward at the death spot. */
    playDeathAnimation(): void {
        this.player.setVisible(false);
        this.playerEmitter.stop();

        let emitter = this.add.particles(this.px, this.py, 'particle', {
            speed: { min: 100, max: 400 },
            angle: { min: 0, max: 360 },
            lifespan: 1500,
            scale: { start: 1.2, end: 0 },
            tint: [0xffff00, 0xff0000, 0xff8800],
            blendMode: 'ADD',
            quantity: 100,
            emitting: false
        });
        emitter.explode(100);
    }

    /** Loses a life (respawn after a pause) or ends the run when it was the last one. */
    triggerGameOver(): void {
        if (this.gameState !== 'PLAYING') return;

        if (this.lives > 1) {
            this.lives--;
            this.updateUI();

            this.gameState = 'DYING';
            this.currentDir = { x: 0, y: 0 };

            if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
            if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }

            this.soundManager.stopAll();
            this.soundManager.playDeathSound();
            window.svAnnounce?.(`Life lost — ${this.lives} remaining.`);   // a11y #27
            this.playDeathAnimation();

            this.time.delayedCall(1500, (): void => {
                this.respawn();
            });
        } else {
            this.lives = 0;
            this.updateUI();
            this.gameState = 'GAMEOVER';
            this.currentDir = { x: 0, y: 0 };
            if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
            if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }

            if (this.score > this.highScore) {
                this.highScore = this.score;
                saveHighScore('phixHighScore', this.highScore);
                this.updateUI();
            }

            this.gameOverText.setVisible(true);
            this.restartButton.setVisible(true);
            this.soundManager.stopAll();
            this.soundManager.playDeathSound();
            this.playDeathAnimation();
            window.svAnnounce?.(`Game over — final score ${this.score}.`);   // a11y #27
        }
    }

    /** Puts the player back at the bottom edge and clears the unfinished trail. */
    respawn(): void {
        this.gameState = 'RESPAWNING';
        this.currentDir = { x: 0, y: 0 };
        this.isDrawing = false;

        for (let p of this.activeTrailPixels) {
            if (this.grid[p.y * 801 + p.x] === 2) this.grid[p.y * 801 + p.x] = 0;
        }
        this.activeTrailPixels = [];
        this.trailGraphics.clear();

        if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
        if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }
        this.drawTime = 0;

        for (let s of this.sparks) { s.rect.destroy(); s.emitter.destroy(); }
        this.sparks = [];

        this.px = 400;
        this.py = 600;
        this.player.setVisible(true);
        this.playerEmitter.start();

        this.playSpawnEffect(this.px, this.py, 0x00ffff, null);
        this.spawnInitialSparks();

        this.isProcessing = true;
        this.hitstopTimer = 1000;
    }

    /** Flips to LEVELCLEAR: stops the enemies and shows the STAGE CLEAR / NEXT LEVEL texts. */
    triggerStageClear(): void {
        if (this.gameState !== 'PLAYING') return;
        this.gameState = 'LEVELCLEAR';
        this.isProcessing = true;
        if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
        if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }
        this.stageClearText.setVisible(true);
        this.nextLevelButton.setVisible(true);
        this.soundManager.playStageClear();
        window.svAnnounce?.('Stage clear.');   // a11y #27
    }

    /** Desired direction from the arrow keys or the on-screen D-pad (-1, 0 or 1 per axis). */
    getInputDir(): GridDir {
        let inputDir = { x: 0, y: 0 };
        // shared pad (docs/solar_system.md 11.1): joystick → cardinals, SLOW held
        const pad = window.svPad?.state?.() ?? null;
        const padX = pad ? pad.x : 0, padY = pad ? pad.y : 0;
        let touch = {
            up: padY < -0.35, down: padY > 0.35,
            left: padX < -0.35, right: padX > 0.35,
            slow: !!pad?.held('slow'),
        };
        if (this.cursors.left.isDown || touch.left) inputDir.x = -1;
        else if (this.cursors.right.isDown || touch.right) inputDir.x = 1;

        if (this.cursors.up.isDown || touch.up) inputDir.y = -1;
        else if (this.cursors.down.isDown || touch.down) inputDir.y = 1;

        return inputDir;
    }

    /** A spark enters from the top edge at a random horizontal direction. */
    spawnSpark(): void {
        if (this.sparks.length >= 255) return;

        let colors = [0xff5500, 0xff8800, 0xffaa00];
        let color = colors[Math.floor(Math.random() * colors.length)];

        let x = 400, y = 0;
        let startDir = { x: Math.random() > 0.5 ? 1 : -1, y: 0 };

        this.playSpawnEffect(x, y, color, (): void => {
            if (this.gameState === 'PLAYING') this.sparks.push(new Spark(this, this.grid, x, y, color, startDir));
        });
        this.soundManager.playEnemySpawnSound();
    }

    /** The frame tick: menu confirms, capture reveal, then movement, trail drawing and enemy updates. */
    override update(time: number, delta: number): void {
        // confirm path (docs §12): the pad's START button synthesizes SPACE —
        // one confirm for keyboard, pad and gamepad on every screen
        const sp = this.menuKeys.SPACE.isDown;
        const en = this.menuKeys.ENTER.isDown;
        if ((sp || en) && !this.menuLatch) {
            this.menuLatch = true;
            if (this.gameState === 'READY') this.startButton.emit('pointerdown');
            else if (this.gameState === 'GAMEOVER') this.restartButton.emit('pointerdown');
            else if (this.gameState === 'LEVELCLEAR') this.nextLevelButton.emit('pointerdown');
        }
        if (!sp && !en) this.menuLatch = false;

        if (this.gameState === 'DYING' || this.gameState === 'GAMEOVER' || this.gameState === 'LEVELCLEAR') return;

        if (this.gameState === 'RESPAWNING') {
            this.hitstopTimer -= delta;
            if (this.hitstopTimer <= 0) {
                this.gameState = 'PLAYING';
                this.isProcessing = false;
            }
            return;
        }

        if (this.gameState !== 'PLAYING') return;

        if (this.phixes.length > 0 && this.soundManager.rumbleSource) {
            this.soundManager.updateRumble(this.phixes[0].currentScale);
        }

        if (this.isProcessing) {
            this.hitstopTimer -= delta;
            let progress = 1 - Math.max(0, this.hitstopTimer / 1000);
            let targetIndex = Math.floor(this.pendingBlocks.length * progress);
            for (let i = this.lastRevealedIndex; i < targetIndex; i++) {
                let block = this.pendingBlocks[i];
                this.territoryGraphics.fillStyle(this.currentFillColor, 0.7);
                this.territoryGraphics.fillRect(block.x, block.y, block.w, block.h);
            }
            this.lastRevealedIndex = targetIndex;

            if (this.hitstopTimer <= 0) {
                for (let i = this.lastRevealedIndex; i < this.pendingBlocks.length; i++) {
                    let block = this.pendingBlocks[i];
                    this.territoryGraphics.fillStyle(this.currentFillColor, 0.7);
                    this.territoryGraphics.fillRect(block.x, block.y, block.w, block.h);
                }
                this.isProcessing = false;
                this.trailGraphics.clear();
                this.pendingBlocks = [];
                this.lastRevealedIndex = 0;

                if (this.claimedArea >= 360000) {
                    this.triggerStageClear();
                }
            }
            return;
        }

        let dt = Math.min(delta / 1000, 0.05);
        let rawInput = this.getInputDir();

        let intent = { x: rawInput.x, y: rawInput.y };
        let dir = this.currentDir;

        if (intent.x !== 0 && intent.y !== 0) {
            if (this.isDrawing) {
                if (intent.x === dir.x) intent.y = 0;
                else if (intent.y === dir.y) intent.x = 0;
                else {
                    if (dir.x !== 0) intent.x = 0;
                    else if (dir.y !== 0) intent.y = 0;
                    else intent.y = 0;
                }
            } else {
                if (intent.x === dir.x) intent.x = 0;
                else if (intent.y === dir.y) intent.y = 0;
                else {
                    if (dir.x !== 0) intent.x = 0;
                    else if (dir.y !== 0) intent.y = 0;
                    else intent.y = 0;
                }
            }
        }

        if (this.isDrawing) {
            this.drawTime += dt;

            if (this.fuseVFX && this.activeTrailPixels.length > 0) {
                this.fuseVFX.setPosition(this.activeTrailPixels[0].x, this.activeTrailPixels[0].y);
            }

            if (this.drawTime <= 2.0 && !this.fuseVFX && this.activeTrailPixels.length > 0) {
                let p0 = this.activeTrailPixels[0];
                this.fuseVFX = this.add.particles(p0.x, p0.y, 'particle', {
                    speed: { min: 10, max: 30 },
                    angle: { min: 0, max: 360 },
                    lifespan: 300,
                    scale: { start: 0.4, end: 0 },
                    tint: [0xff00ff, 0xaa00aa, 0xffffff],
                    blendMode: 'ADD',
                    frequency: 10
                });
                this.fuseVFX.setScale(0.1);
                this.tweens.add({
                    targets: this.fuseVFX,
                    scaleX: 2.0, scaleY: 2.0,
                    duration: 2000,
                    ease: 'Quad.inOut'
                });
            }

            if (this.drawTime > 2.0 && !this.fuse) {
                if (this.activeTrailPixels.length > 0) {
                    this.fuse = new Fuse(this, 0xff00ff);
                    this.fuse.x = this.activeTrailPixels[0].x;
                    this.fuse.y = this.activeTrailPixels[0].y;
                    if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }
                }
            }
            if (this.fuse) this.fuse.update(dt, this);
        } else {
            if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
            if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }
            this.drawTime = 0;
        }

        this.sparkSpawnTimer += dt;
        if (this.sparkSpawnTimer >= 10) {
            this.sparkSpawnTimer = 0;
            this.spawnSpark();
        }

        let speed = this.maxSpeed;
        if (this.isDrawing) {
            speed = this.isFastDrawing ? this.fastDrawSpeed : this.slowDrawSpeed;
        }

        this.moveAccumulator += speed * dt;
        let steps = Math.floor(this.moveAccumulator);
        this.moveAccumulator -= steps;
        if (steps > 15) steps = 15;

        for (let i = 0; i < steps; i++) {
            if (this.currentDir.x === 0 && this.currentDir.y === 0 && intent.x === 0 && intent.y === 0) break;

            if (intent.x !== 0 || intent.y !== 0) {
                if (!(intent.x === this.currentDir.x && intent.y === this.currentDir.y)) {
                    if (this.canTurn(intent.x, intent.y)) {
                        this.currentDir = { x: intent.x, y: intent.y };
                    }
                }
            }

            if (this.currentDir.x === 0 && this.currentDir.y === 0) break;

            let nextX = this.px + this.currentDir.x;
            let nextY = this.py + this.currentDir.y;

            if (nextX < 0 || nextX >= 801 || nextY < 0 || nextY >= 601) {
                this.currentDir = { x: 0, y: 0 };
                break;
            }

            let nextCell = this.grid[nextY * 801 + nextX];

            if (nextCell === 3) {
                this.currentDir = { x: 0, y: 0 };
                break;
            }

            if (this.isDrawing) {
                if (nextCell === 1) {
                    this.px = nextX; this.py = nextY;
                    this.activeTrailPixels.push({ x: nextX, y: nextY });
                    this.completeTrail();
                    this.isDrawing = false;
                    this.currentDir = { x: 0, y: 0 };
                    break;
                } else if (nextCell === 2) {
                    this.currentDir = { x: 0, y: 0 };
                    break;
                } else if (nextCell === 0) {
                    this.trailGraphics.lineBetween(this.px, this.py, nextX, nextY);
                    this.grid[nextY * 801 + nextX] = 2;
                    this.activeTrailPixels.push({ x: nextX, y: nextY });
                    this.px = nextX; this.py = nextY;
                }
            } else {
                if (nextCell === 1 || nextCell === 2) {
                    this.px = nextX; this.py = nextY;
                } else if (nextCell === 0) {
                    let isSlowModifier = (window.svPad?.state?.().held('slow') ?? false) || (this.cursors.shift && this.cursors.shift.isDown);
                    this.isFastDrawing = !isSlowModifier;

                    if (this.isFastDrawing) {
                        this.trailGraphics.lineStyle(2, 0x00ffff, 1);
                    } else {
                        this.trailGraphics.lineStyle(2, 0xff8800, 1);
                    }

                    this.isDrawing = true;
                    this.activeTrailPixels = [{ x: this.px, y: this.py }];
                    this.trailGraphics.lineBetween(this.px, this.py, nextX, nextY);
                    this.grid[nextY * 801 + nextX] = 2;
                    this.activeTrailPixels.push({ x: nextX, y: nextY });
                    this.px = nextX; this.py = nextY;
                } else {
                    this.currentDir = { x: 0, y: 0 };
                    break;
                }
            }
        }

        this.player.x = this.px;
        this.player.y = this.py;
        this.playerEmitter.setPosition(this.px, this.py);

        this.updateEnemies(time, dt);
    }

    /** Whether the player may turn towards (dx, dy) from the current cell. */
    canTurn(dx: number, dy: number): boolean {
        if (dx === 0 && dy === 0) return false;
        let nx = this.px + dx;
        let ny = this.py + dy;
        if (nx < 0 || nx >= 801 || ny < 0 || ny >= 601) return false;
        let v = this.grid[ny * 801 + nx];

        if (this.isDrawing) {
            return v === 0 || v === 1;
        } else {
            if (v === 1 || v === 2) return true;
            if (v === 0) {
                let currentV = this.grid[this.py * 801 + this.px];
                return currentV === 1 || currentV === 2;
            }
            return false;
        }
    }

    /** Advances the roaming Phix and the sparks one frame. */
    updateEnemies(time: number, dt: number): void {
        for (let p of this.phixes) p.update(time, dt, this);
        for (let spark of this.sparks) spark.update(dt, this);
    }

    /** Turns the finished trail into walls, captures what it sealed off and reveals the result. */
    completeTrail(): void {
        this.isProcessing = true;
        this.hitstopTimer = 1000;

        if (this.isFastDrawing) {
            let g = 200 + Math.floor(Math.random() * 55);
            let b = 200 + Math.floor(Math.random() * 55);
            this.currentFillColor = (0 << 16) | (g << 8) | b;
        } else {
            let r = 200 + Math.floor(Math.random() * 55);
            let gg = 100 + Math.floor(Math.random() * 100);
            this.currentFillColor = (r << 16) | (gg << 8) | 0;
        }

        this.borderGraphics.lineStyle(2, 0xffffff, 1);
        for (let i = 0; i < this.activeTrailPixels.length - 1; i++) {
            let p1 = this.activeTrailPixels[i];
            let p2 = this.activeTrailPixels[i + 1];
            this.borderGraphics.lineBetween(p1.x, p1.y, p2.x, p2.y);
        }

        for (let p of this.activeTrailPixels) {
            this.grid[p.y * 801 + p.x] = 1;
        }

        let result = TerritoryManager.capture(this.grid, this.phixes);
        let capturedCells = result.capturedCells;
        let capturedPhixes = result.capturedPhixes;

        this.pendingBlocks = [];
        this.lastRevealedIndex = 0;

        if (capturedCells.length > 0) {
            // Row number -> captured x values. A plain object keeps the numeric
            // keys in ascending order, which is the reveal order.
            let rows: Record<number, number[]> = {};
            for (let val of capturedCells) {
                let cx = val % this.gridWidth;
                let cy = Math.floor(val / this.gridWidth);
                if (!rows[cy]) rows[cy] = [];
                rows[cy].push(cx);
            }

            for (let y in rows) {
                let xs = rows[y].sort((a, b) => a - b);
                let runStart = xs[0];
                let prevX = xs[0];
                for (let i = 1; i < xs.length; i++) {
                    if (xs[i] !== prevX + 1) {
                        this.pendingBlocks.push({ x: runStart, y: parseInt(y, 10), w: prevX - runStart + 1, h: 1 });
                        runStart = xs[i];
                    }
                    prevX = xs[i];
                }
                this.pendingBlocks.push({ x: runStart, y: parseInt(y, 10), w: prevX - runStart + 1, h: 1 });
            }

            this.claimedArea += capturedCells.length;
            let pct = (this.claimedArea / 360000) * 100;
            if (window.updateProgress) window.updateProgress(pct);

            let pointDivisor = this.isFastDrawing ? 1000 : 500;
            let points = Math.floor(capturedCells.length / pointDivisor);

            if (capturedPhixes.length > 0) {
                let bonus = this.isFastDrawing ? 200 : 400;
                points += capturedPhixes.length * bonus;

                for (let p of capturedPhixes) {
                    new Shockwave(this, p.x, p.y, 0xff4400);
                    p.destroy();
                    this.phixes.splice(this.phixes.indexOf(p), 1);
                }

                if (this.phixes.length === 1) {
                    this.phixes[0].speedMultiplier = 2.0;
                }
            }

            this.score += points;
            this.updateUI();

            this.soundManager.playCapture();
        }

        this.activeTrailPixels = [];
        if (this.fuse) { this.fuse.destroy(); this.fuse = null; }
        if (this.fuseVFX) { this.fuseVFX.destroy(); this.fuseVFX = null; }
        this.drawTime = 0;
    }
}

export type { PhixScene };

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: 800, height: 600,
    backgroundColor: '#000000',
    scene: PhixScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// the contract's game handle (window.svGame): the hub's overlay drives
// scale.refresh() through it and embedtest reads it headlessly
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

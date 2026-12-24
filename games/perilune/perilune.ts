/**
 * perilune — the core scene: the endless moon-runner.
 * Produces: PeriluneScene — waves, the capture/rescue loop, weapon fire (missiles/cannon), damage and scoring, plus the svGame handle.
 * Consumes: Road, Flock, Lander/Escort, the enemy cast, missiles/effects/sound, the sv-core helpers, pointer/keyboard/pad input.
 */
// Endless moon-runner: boid flocks overhead, lock-on missiles on cooldown,
// a road that remembers every explosion. Final score = combat + max distance.

import { Road } from './road.js';
import { Flock } from './boids.js';
import { Lander, Escort, drawBuggy, WHEEL_XS, WHEEL_Y } from './lander.js';
import { Captor, Debris, Drone, Bomb, DRONE_SCORE } from './enemies.js';
import { Missile, Explosion, BLAST_R, Shell, simulateMissilePath, LOCK_RADIUS } from './missiles.js';
import { Rock } from './rocks.js';
import { Starfield, Ridges, FloatText, WheelProp } from './effects.js';
import { SoundManager } from './sound.js';
import { loadHighScore, saveHighScore, assetError, fatal, errorMessage } from './sv-core.js';
import type { DriveInput } from './lander.js';
import type { Bird } from './enemies.js';
import type { MissileTarget } from './missiles.js';

const W = 960;
const H = 720;   // 4:3 arcade standard — the extra band is high sky (bombers own it)
const PX_PER_M = 12;
const BASE_SCROLL = 165;
const COOLDOWN = 0.75;
const MIN_SX = 130;
const MAX_SX = W - 220;
const ENEMIES_ENABLED = true;    // birds, captor, debris — ON (sandbox tuning done)
const CAPTOR_ENABLED = false;    // UFO kept but benched — drones own the sky for now
const SHOT_FLOOR_H = 107;         // missiles work only above surfaceY - this
const CANNON_CD = 0.22;           // autocannon refire
const CANNON_SPEED = 900;         // flat, straight, honest

/** A pressed pointer: where and when it went down, whether the touch dragged, and whether it was a touch. */
interface PointerDown {
    x: number;
    y: number;
    t: number;
    moved: boolean;
    touch: boolean;
}

/** Ghost of the captured rover, drawn sliding up toward the saucer. */
interface CaptureGhost {
    wx: number;
    wy: number;
}

/** The freed captive falling back to the ground (screen space). */
interface RescueFall {
    sx: number;
    sy: number;
    vy: number;
}

/** A shell buried in a rock: its fuse counts down, then the rock detonates. */
interface PendingBlast {
    rock: Rock;
    x: number;
    y: number;
    t: number;
    done: boolean;
}

/** Options of spawnExplosion(); every key is only read through a truthiness check. */
interface ExplosionOpts {
    blastR?: number;
    direct?: boolean;
    noLanderDamage?: boolean;
    fromCaptor?: boolean;
    fromDebris?: boolean;
}

/** Options of killBird() and killDrone(); every key is only read through a truthiness check. */
interface KillOpts {
    direct?: boolean;
    explosive?: boolean;
    blastDist?: number;
    explosion?: Explosion;
    quiet?: boolean;
}

/** The background music, whichever of Phaser's sound managers this browser ends up using. */
type Music = Phaser.Sound.NoAudioSound | Phaser.Sound.HTML5AudioSound | Phaser.Sound.WebAudioSound;

/** READY = title screen, DYING = waiting for the respawn timer, CAPTURED = rover abducted. */
type GameState = 'READY' | 'PLAYING' | 'DYING' | 'CAPTURED' | 'GAMEOVER';

/** Wraps addKeys(): exactly one Key per name in the string (the declaration only says `object`). */
function addKeys(keyboard: Phaser.Input.Keyboard.KeyboardPlugin, keys: string): Record<string, Phaser.Input.Keyboard.Key> {
    // addKeys() builds exactly one Key per name in the string; the declaration only says `object`
    return keyboard.addKeys(keys) as Record<string, Phaser.Input.Keyboard.Key>;
}

/** The PeriLune scene: the runner loop, the wave/capture state machine and every subsystem's owner. */
export class PeriluneScene extends Phaser.Scene {
    // Canvas size (the module constants W / H), the scene clock in seconds and the HUD refresh timer.
    declare W: number;
    declare H: number;
    declare t: number;
    declare hudTimer: number;
    /** Left edge of the view in world coordinates. */
    declare camX: number;
    declare baseScroll: number;
    declare maxWX: number;
    declare score: number;
    declare lives: number;
    declare wave: number;
    declare squadCount: number;
    declare hi: number;
    declare road: Road;
    declare starfield: Starfield;
    declare ridges: Ridges;
    declare escortG: Phaser.GameObjects.Graphics;
    declare landerG: Phaser.GameObjects.Graphics;
    declare enemyG: Phaser.GameObjects.Graphics;
    declare missileG: Phaser.GameObjects.Graphics;
    declare explG: Phaser.GameObjects.Graphics;
    declare uiG: Phaser.GameObjects.Graphics;
    // Manual emitters (screen space)
    declare dustEmitter: Phaser.GameObjects.Particles.ParticleEmitter;
    declare orangeSpark: Phaser.GameObjects.Particles.ParticleEmitter;
    declare cyanSpark: Phaser.GameObjects.Particles.ParticleEmitter;
    declare regolithEmit: Phaser.GameObjects.Particles.ParticleEmitter;
    declare rockBurst: Phaser.GameObjects.Particles.ParticleEmitter;
    /** The lead rover; null while no rover exists (wrecked and not yet respawned, or captured). */
    declare lander: Lander | null;
    declare rockGenX: number;
    declare rocks: Rock[];
    declare drones: Drone[];
    declare bombs: Bomb[];
    declare droneTimer: number;
    declare rocksG: Phaser.GameObjects.Graphics;
    declare cannonCd: number;
    declare shells: Shell[];
    declare pendingBlasts: PendingBlast[];
    declare aimDots: number[];
    /** The rear rover of a doubled convoy; null whenever the convoy is single. */
    declare escort: Escort | null;
    declare captureGhost: CaptureGhost | null;
    declare rescueFall: RescueFall | null;
    /** The bird formation; null until startWave() builds the first one. */
    declare flock: Flock | null;
    /** The tractor-beam saucer; null while none is in play. */
    declare captor: Captor | null;
    declare captorTimer: number;
    declare spawnQueue: number[];
    declare squadTimer: number;
    declare diveTimer: number;
    declare waveClearPending: boolean;
    declare missiles: Missile[];
    declare explosions: Explosion[];
    declare debris: Debris[];
    declare wheelProps: WheelProp[];
    declare cooldowns: number[];
    declare gameState: GameState;
    // --- Input ---
    declare cursors: Phaser.Types.Input.Keyboard.CursorKeys;
    /** One Key per name of 'W,A,S,D,SPACE,ENTER' (see addKeys above). */
    declare keys: Record<string, Phaser.Input.Keyboard.Key>;
    declare crossX: number;
    /** START/confirm + FIRE edges from the shared pad (docs §12). */
    declare confirmLatch: boolean;
    declare fireLatch: boolean;
    declare crossY: number;
    declare hasMouse: boolean;
    /** A touch landed on the canvas: the reticle shows at the aim point. */
    declare touchAim: boolean;
    /** Per-finger touch state, keyed by Phaser pointer id: every finger owns
     *  its own record, so a second finger's tap can never clobber the first
     *  finger's drive gesture (or fire from its stale record). */
    declare touches: Map<number, PointerDown>;
    /** The pointer that claimed the drive gesture (first touch to drag). */
    declare driverId: number | null;
    // --- Texts ---
    declare titleText: Phaser.GameObjects.Text;
    declare subtitleText: Phaser.GameObjects.Text;
    declare promptText: Phaser.GameObjects.Text;
    declare creditText: Phaser.GameObjects.Text;
    declare waveText: Phaser.GameObjects.Text;
    declare gameOverText: Phaser.GameObjects.Text;
    declare finalText: Phaser.GameObjects.Text;
    declare soundManager: SoundManager;
    declare musicVol: number;
    // Created by startGame() and never cleared; every reader guards with `if (this.music)`.
    declare music?: Music;
    // The music is fetched on the FIRST START, not preloaded: the track is
    // ~1.6-2 MB and preloading it held gameLoaded (and the loading screen)
    // until the whole file landed — 75% of the page's bytes (the web audit).
    declare musicRequested: boolean;

    constructor() {
        super('perilune');
    }

    /** Registers the loader errors (the optional music plays silent on failure, everything else is fatal). */
    preload(): void {
        this.load.on('loaderror', (file: Phaser.Loader.File): void => {
            // the music is lazy (loadMusic) and OPTIONAL: a failed track must
            // play silent, never raise the fatal overlay
            if (file.key === 'music') {
                console.error('PeriLune music failed to load — playing silent:', file.src);
                return;
            }
            assetError(file);
        });
        // nothing to preload (the zero-asset discipline) — the music fetches
        // on the first start gesture (loadMusic)
    }

    /** Builds the world, emitters, input handlers, texts and audio wiring; nothing is preloaded (zero-asset discipline). */
    create(_data: object = {}): void {
        try {
            this.W = W;
            this.H = H;
            this.t = 0;
            this.hudTimer = 0;
            this.musicRequested = false;

            let g = this.add.graphics();
            g.fillStyle(0xffffff, 1);
            g.fillCircle(4, 4, 4);
            g.generateTexture('particle', 8, 8);
            g.destroy();

            this.camX = 0;
            this.baseScroll = BASE_SCROLL;
            this.maxWX = 0;

            this.score = 0;
            this.lives = 3;
            this.wave = 0;
            this.squadCount = 0;
            this.hi = loadHighScore('lpHighScore');

            this.road = new Road(this);
            this.starfield = new Starfield(this);
            this.ridges = new Ridges(this);

            this.escortG = this.add.graphics().setDepth(4);
            this.landerG = this.add.graphics().setDepth(5);
            this.enemyG = this.add.graphics().setDepth(6);
            this.missileG = this.add.graphics().setDepth(7);
            this.explG = this.add.graphics().setDepth(10);
            this.uiG = this.add.graphics().setDepth(60);

            // Manual emitters (screen space)
            this.dustEmitter = this.add.particles(0, 0, 'particle', {
                speed: { min: 20, max: 90 }, angle: { min: 200, max: 340 },
                lifespan: 500, scale: { start: 0.5, end: 0 },
                tint: 0xffffff, alpha: { start: 0.6, end: 0 }, frequency: -1
            });
            this.orangeSpark = this.add.particles(0, 0, 'particle', {
                speed: { min: 60, max: 220 }, angle: { min: 0, max: 360 },
                lifespan: 450, scale: { start: 0.6, end: 0 },
                tint: [0xff8800, 0xffaa33, 0xffffff], blendMode: 'ADD', frequency: -1
            });
            this.cyanSpark = this.add.particles(0, 0, 'particle', {
                speed: { min: 60, max: 200 }, angle: { min: 0, max: 360 },
                lifespan: 450, scale: { start: 0.6, end: 0 },
                tint: [0x00ffff, 0x66ffff, 0xffffff], blendMode: 'ADD', frequency: -1
            });
            // Regolith motes kicked up by the tires (4 per px milled) —
            // PB fxSpark style: ADD-blend earth tones in a back-arc
            this.regolithEmit = this.add.particles(0, 0, 'particle', {
                speed: { min: 30, max: 150 }, angle: { min: 160, max: 230 },
                gravityY: 50, lifespan: { min: 500, max: 900 },
                scale: { start: 1.1, end: 0 },
                tint: [0xd2b48c, 0xb8926a, 0xead9c2, 0xffffff], blendMode: 'ADD', frequency: -1
            });
            // Rock-burst dust: omnidirectional gray blast (PB-style rock pop)
            this.rockBurst = this.add.particles(0, 0, 'particle', {
                speed: { min: 60, max: 220 }, angle: { min: 0, max: 360 },
                gravityY: 160, lifespan: { min: 500, max: 1000 },
                scale: { start: 0.8, end: 0 },
                tint: [0x4d5766, 0x8b95a5, 0xcfd6e0], frequency: -1
            });

            let spawnX = this.road.findFlatSpot(260);
            this.camX = spawnX - W * 0.25;             // frame the pad at 1/4 screen
            this.lander = new Lander(this, spawnX, { drop: true });
            this.rockGenX = this.lander.wx + 450;   // rocks begin past the start pad
            this.rocks = [];
            this.drones = [];
            this.bombs = [];
            this.droneTimer = 4;
            this.rocksG = this.add.graphics().setDepth(2.5);
            this.cannonCd = 0;
            this.shells = [];
            this.pendingBlasts = [];
            this.aimDots = [];
            this.escort = null;
            this.captureGhost = null;
            this.rescueFall = null;

            this.flock = null;
            this.captor = null;
            this.captorTimer = 22;
            this.spawnQueue = [];
            this.squadTimer = 0;
            this.diveTimer = 5;
            this.waveClearPending = false;

            this.missiles = [];
            this.explosions = [];
            this.debris = [];
            this.wheelProps = [];
            this.cooldowns = [0];

            this.gameState = 'READY';

            // --- Input ---
            // The keyboard plugin always exists unless the game config disables it.
            this.cursors = this.input.keyboard!.createCursorKeys();
            // Same plugin, same reason as the line above.
            this.keys = addKeys(this.input.keyboard!, 'W,A,S,D,SPACE,ENTER');
            this.crossX = W / 2;
            this.crossY = H / 2;
            this.hasMouse = false;
            this.touchAim = false;
            this.touches = new Map<number, PointerDown>();
            this.driverId = null;

            this.input.on('pointermove', (p: Phaser.Input.Pointer): void => {
                this.crossX = Phaser.Math.Clamp(p.x, 0, W);
                this.crossY = Phaser.Math.Clamp(p.y, 0, H);
                if (!p.wasTouch) this.setMouse(true);
                const rec = this.touches.get(p.id);
                if (!rec || !rec.touch) return;
                const dx = p.x - rec.x;
                if (Math.abs(dx) > 18) rec.moved = true;
                // the first touch that becomes a drag claims the drive; other
                // fingers (aim taps) never write the drive gesture
                if (rec.moved && this.driverId === null) this.driverId = p.id;
                if (this.driverId === p.id) {
                    window.touchInput.left = rec.moved && dx < -8;
                    window.touchInput.right = rec.moved && dx > 8;
                }
            });
            this.input.on('gameout', () => this.setMouse(false));
            this.input.on('pointerdown', (p: Phaser.Input.Pointer): void => {
                if (this.gameState === 'READY') { this.startGame(); return; }
                if (this.gameState === 'GAMEOVER') { this.scene.restart(); return; }
                this.touches.set(p.id, { x: p.x, y: p.y, t: this.time.now, moved: false, touch: !!p.wasTouch });
                if (p.wasTouch) {
                    // a tap aims the gun where it landed and shows the reticle
                    // (the mouse cursor never appears on a touch device)
                    this.crossX = Phaser.Math.Clamp(p.x, 0, W);
                    this.crossY = Phaser.Math.Clamp(p.y, 0, H);
                    this.touchAim = true;
                }
            });
            this.input.on('pointerup', (p: Phaser.Input.Pointer): void => {
                // Phaser routes touchcancel through here with wasCanceled — a
                // cancelled finger cleans up but never fires
                const rec = this.touches.get(p.id);
                this.touches.delete(p.id);
                if (rec && !p.wasCanceled) {
                    const dur = this.time.now - rec.t;
                    if (!rec.moved && dur < 350 && this.gameState === 'PLAYING') {
                        // weapon select by reticle: below the ground-relative
                        // shot floor the autocannon takes over from the tubes
                        if (p.y > this.shotFloorY(p.x)) this.fireCannon(p.x, p.y);
                        else this.fireMissile(p.x, p.y);
                    }
                }
                // only the DRIVER's release clears the drive gesture: a second
                // finger's tap must not kill finger one's drag
                if (this.driverId === p.id) {
                    this.driverId = null;
                    window.touchInput.left = false;
                    window.touchInput.right = false;
                }
            });

            // --- Texts ---
            this.titleText = this.add.text(W / 2, 190, 'PeriLune', {
                fontFamily: 'Courier New', fontSize: '52px', color: '#00ffcc'
            }).setOrigin(0.5).setDepth(20);
            this.subtitleText = this.add.text(W / 2, 248,
                'ARROWS / A,D: DRIVE · W,S: ROTATE (IN AIR)\nCLICK: MISSILE (ABOVE) / CANNON (BELOW)', {
                fontFamily: 'Courier New', fontSize: '14px', color: '#4d7a7a', align: 'center', lineSpacing: 10
            }).setOrigin(0.5).setDepth(20);
            this.promptText = this.add.text(W / 2, 300, 'CLICK OR TAP TO START', {
                fontFamily: 'Courier New', fontSize: '20px', color: '#ffffff'
            }).setOrigin(0.5).setDepth(20);
            this.tweens.add({ targets: this.promptText, alpha: 0.3, duration: 700, yoyo: true, repeat: -1 });
            this.creditText = this.add.text(W / 2, H - 14,
                'MUSIC: LUNAR JOYRIDE — FOXSYNERGY · CC-BY 3.0 · OPENGAMEART.ORG/CONTENT/LUNAR-JOYRIDE-8-BIT', {
                fontFamily: 'Courier New', fontSize: '9px', color: '#3a5a5a'
            }).setOrigin(0.5).setDepth(20);
            this.waveText = this.add.text(W / 2, 120, '', {
                fontFamily: 'Courier New', fontSize: '32px', color: '#ffff66'
            }).setOrigin(0.5).setDepth(20).setVisible(false);
            this.gameOverText = this.add.text(W / 2, 210, 'GAME OVER', {
                fontFamily: 'Courier New', fontSize: '48px', color: '#ff3333'
            }).setOrigin(0.5).setDepth(20).setVisible(false);
            this.finalText = this.add.text(W / 2, 268, '', {
                fontFamily: 'Courier New', fontSize: '19px', color: '#ffffff', align: 'center'
            }).setOrigin(0.5).setDepth(20).setVisible(false);

            this.soundManager = new SoundManager(this);
            window.lpScene = this;             // dev hook for tools/framecheck.mjs
            // The pause menu's knobs (sv-embed v7) persist sv.vol.music /
            // sv.vol.master site-wide; the music knob's first-run default keeps
            // this game's historical 0.3.
            try {
                const mv = parseFloat(localStorage.getItem('sv.vol.music') || '');
                this.musicVol = isNaN(mv) ? 0.3 : Phaser.Math.Clamp(mv, 0, 1);
                if (isNaN(mv)) localStorage.setItem('sv.vol.music', String(this.musicVol));
            } catch (e) { this.musicVol = 0.3; }
            let savedFx = 1;
            try {
                savedFx = parseFloat(localStorage.getItem('sv.vol.master') || '');
                if (isNaN(savedFx)) savedFx = 1;
            } catch (e) {}
            this.soundManager.setMaster(Phaser.Math.Clamp(savedFx, 0, 1));
            const setMusicVol2 = (p: number): void => {
                this.musicVol = Phaser.Math.Clamp(p, 0, 1);
                if (this.music) this.music.setVolume(this.musicVol);
            };
            const setFxVol2 = (p: number): void => {
                this.soundManager.setMaster(Phaser.Math.Clamp(p, 0, 1));
            };
            window.setMusicVol = setMusicVol2;
            window.setFxVol = setFxVol2;
            // the pause menu's knobs (sv-embed v7): VOLUME + MUSIC
            window.svVolume = {
                master: setFxVol2,
                music: setMusicVol2,
            };
            this.events.once('shutdown', () => this.soundManager.destroy());

            window.updateStats(0, this.hi, this.lives, 1, 0);
            window.gameLoaded = true;
        } catch (err) {
            console.error('Scene create() failed:', err);
            fatal(errorMessage(err));
        }
    }

    /** Hides the OS cursor while the custom crosshair is live. */
    setMouse(present: boolean): void {
        if (this.hasMouse === present) return;
        this.hasMouse = present;
        if (this.game.canvas) this.game.canvas.style.cursor = present ? 'none' : 'default';
    }

    /** Leaves the title screen: resume audio, lazily fetch the music, open wave 1. */
    startGame(): void {
        if (this.gameState !== 'READY') return;
        this.gameState = 'PLAYING';
        this.titleText.setVisible(false);
        this.subtitleText.setVisible(false);
        this.promptText.setVisible(false);
        this.soundManager.resume();
        this.loadMusic();
        this.soundManager.playClear();
        if (ENEMIES_ENABLED) this.startWave(1);
    }

    /**
     * Fetches the looped music on the first start gesture (the START tap or
     * the SPACE key). Music: "Lunar Joyride v0.8" — FoxSynergy, CC-BY 3.0
     * (https://opengameart.org/content/lunar-joyride-8-bit). Opus first, MP3
     * fallback — Phaser picks whichever this browser can play. A failed or
     * late load plays silent: the game never waits on the track (the old
     * preload held the loading screen until ~2 MB landed — the audit's
     * biggest single win).
     */
    /** Fetches the looped music on the first start gesture (Opus first, MP3 fallback); a late/failed load plays silent. */
    private loadMusic(): void {
        if (this.musicRequested || this.music) return;
        this.musicRequested = true;
        this.load.audio('music', ['lunar-joyride.ogg', 'lunar-joyride.mp3']);
        this.load.once(Phaser.Loader.Events.COMPLETE, (): void => {
            // the wave may already be over (or the scene shut down) while the
            // track fetched — only a live session gets music
            if (this.gameState !== 'PLAYING' || this.music) return;
            try {
                this.music = this.sound.add('music', { loop: true, volume: this.musicVol || 0.3 });
                if (!this.music.isPlaying) this.music.play();
            } catch (e) { /* audio unavailable — play silent */ }
        });
        this.load.start();
    }

    /** Builds the wave's flock and its spawn queue, and resets the wave clocks. */
    startWave(n: number): void {
        this.wave = n;
        this.showWaveText('WAVE ' + n);
        window.svAnnounce?.(`Wave ${n}.`);   // a11y #27
        let size = Math.min(20, 2 + n);
        this.flock = new Flock(this, size);
        this.spawnQueue = [];
        for (let i = 0; i < size; i++) this.spawnQueue.push(i);
        this.squadTimer = 2.2;
        this.diveTimer = 6;
        this.waveClearPending = false;
    }

    /** Shows the wave banner for 1.5s. */
    showWaveText(str: string): void {
        this.waveText.setText(str).setVisible(true).setAlpha(1);
        this.time.delayedCall(1500, () => this.waveText.setVisible(false));
    }

    /** Spawns squads from the queue, pays the wave-clear bonus and orders stationed birds to dive. */
    waveLogic(dt: number): void {
        if (this.spawnQueue.length > 0) {
            this.squadTimer -= dt;
            if (this.squadTimer <= 0) {
                let side = (this.squadCount++ % 2 === 0) ? 1 : -1;
                let n = Math.min(3, this.spawnQueue.length);
                // flock: spawnQueue is only ever filled by startWave(), which assigns the flock two
                // statements earlier (create() empties both together and nothing else nulls it).
                // shift(): n is at most the queue length and each shift removes one entry.
                for (let k = 0; k < n; k++) this.flock!.addBird(this.spawnQueue.shift()!, side);
                this.squadTimer = 2.5;
            }
        } else if (!this.waveClearPending && this.flock && this.flock.birds.length === 0) {
            this.waveClearPending = true;
            let bonus = 100 * this.wave;
            this.addScore(bonus);
            this.floatText('WAVE ' + this.wave + ' CLEAR  +' + bonus, W / 2, 200, '#66ff66', 24);
            this.soundManager.playClear();
            this.time.delayedCall(2000, () => this.startWave(this.wave + 1));
        }

        this.diveTimer -= dt;
        if (this.diveTimer <= 0 && this.flock) {
            let stationed = this.flock.stationed();
            if (stationed.length > 0) {
                let count = Math.min(stationed.length,
                    1 + (this.wave > 3 ? 1 : 0) + (this.wave > 7 ? 1 : 0) + (Math.random() < 0.3 ? 1 : 0));
                for (let i = 0; i < count; i++) stationed[i].beginDive();
                this.diveTimer = Math.max(1.6, 3.2 - this.wave * 0.12);
            } else {
                this.diveTimer = 0.8;
            }
        }
    }

    /** Benched captor scheduler (the UFO waits while the drones own the sky). */
    captorLogic(dt: number): void {
        if (!ENEMIES_ENABLED || !CAPTOR_ENABLED) return;
        if (this.captor && this.captor.dead) this.captor = null;
        if (!this.captor && !this.escort && this.wave >= 2) {
            this.captorTimer -= dt;
            if (this.captorTimer <= 0) {
                this.captorTimer = 34;
                this.captor = new Captor(this);
                this.floatText('TRACTOR SHIP INBOUND', W / 2, 60, '#00ffff', 16);
                this.soundManager.playWarn();
            }
        }
    }

    /** The frame's drive intent: arrows / WASD / the touch drag gesture. */
    getInput(): DriveInput {
        // the tap-and-drag gesture (pointermove below) drives too — the
        // shared-pad commit dropped these two ORs and touch driving went dead
        return {
            left: this.cursors.left.isDown || this.keys.A.isDown || window.touchInput.left,
            right: this.cursors.right.isDown || this.keys.D.isDown || window.touchInput.right,
            up: this.cursors.up.isDown || this.keys.W.isDown,
            down: this.cursors.down.isDown || this.keys.S.isDown
        };
    }

    /** The floor missiles may not fire below (surface-relative), per screen x. */
    shotFloorY(sx: number): number {
        return this.road.surfaceY(this.camX + sx) - SHOT_FLOOR_H;
    }

    /** Fires the autocannon: aims the gun at the reticle and launches a shell from the live muzzle. */
    fireCannon(sx: number, sy: number): void {
        if (this.gameState !== 'PLAYING' || this.cannonCd > 0 || !this.lander) return;
        // Shot solver: drive the gun toward the reticle (clamped to barrel
        // travel), then let the shell fly along the barrel's live aim from
        // the actual tip — slew lag is real, lead your shots
        this.lander.aimGunAt(sx + this.camX, sy);
        const m = this.lander.gunMuzzle();
        this.shells.push(new Shell(this, m.x, m.y, m.a, CANNON_SPEED));
        this.cannonCd = CANNON_CD;
        this.orangeSpark.explode(3, m.x - this.camX, m.y);
        this.cameras.main.shake(90, 0.004);
        this.soundManager.playCannon();
    }

    // A shell has buried itself in a rock: arm the fuse; when it pops the
    // rock detonates — terrain chunk, omnidirectional dust, boom, shake
    /** Arms a shell buried in a rock: when the fuse pops, the rock detonates. */
    embedShellBlast(rock: Rock, x: number, y: number): void {
        this.pendingBlasts.push({ rock, x, y, t: 0.42, done: false });
    }

    // Unified fuzzy lock: nearest enemy within LOCK_RADIUS of the cursor
    // (floor-gated), rock on its tighter radius, spot fallback. Used by
    // fireMissile AND the shot-solver preview so what you see is what fires.
    /** The unified fuzzy lock: nearest enemy/rock within LOCK_RADIUS, spot fallback — the same answer the preview shows. */
    pickMissileTarget(sx: number, sy: number): MissileTarget {
        let target: MissileTarget | null = null, best: number = LOCK_RADIUS;
        if (this.flock) {
            for (let b of this.flock.birds) {
                if (b.dead || b.y > this.shotFloorY(b.x)) continue;
                let d = Math.hypot(b.x - sx, b.y - sy);
                if (d < best) { best = d; target = { type: 'bird', bird: b }; }
            }
        }
        for (let dr of this.drones) {
            if (dr.dead || dr.state === 'offscreen') continue;
            let d = Math.hypot(dr.wx - this.camX - sx, dr.wy - sy);
            if (d < best) { best = d; target = { type: 'drone', drone: dr }; }
        }
        if (this.captor && !this.captor.dead && this.captor.y <= this.shotFloorY(this.captor.x)) {
            let d = Math.hypot(this.captor.x - sx, this.captor.y - sy);
            if (d < best) { best = d; target = { type: 'captor', captor: this.captor }; }
        }
        if (!target) {
            for (let rock of this.rocks) {
                if (rock.dead) continue;
                let d = Math.hypot((rock.wx - this.camX) - sx, rock.cy - sy);
                if (d < Math.max(28, rock.r + 10)) target = { type: 'rock', rock };
            }
        }
        return target || { type: 'spot', sx: sx, sy: sy };
    }

    /** Launches a lock-on missile from the pod onto a free cooldown tube. */
    fireMissile(sx: number, sy: number): void {
        if (this.gameState !== 'PLAYING' || !this.lander) return;
        let idx = -1;
        for (let i = 0; i < this.cooldowns.length; i++) {
            if (this.cooldowns[i] <= 0) { idx = i; break; }
        }
        if (idx < 0) { this.soundManager.playClick(); return; }
        if (sy > this.shotFloorY(sx)) { this.soundManager.playClick(); return; }   // below the floor: cannon country

        sy = Phaser.Math.Clamp(sy, 30, H - 50);
        sx = Phaser.Math.Clamp(sx, 8, W - 8);

        const target = this.pickMissileTarget(sx, sy);

        let pod = this.lander.missilePod();
        let ox = pod.x;
        let oy = pod.y;
        this.cooldowns[idx] = COOLDOWN;
        this.missiles.push(new Missile(this, ox, oy, target));
        this.orangeSpark.explode(4, this.lander.screenX() - 26, oy);
        this.soundManager.playLaunch();
    }


    /** Spawns an explosion: carves the road bowl, booms, and damages a nearby lander unless told not to. */
    spawnExplosion(wx: number, wy: number, opts: ExplosionOpts = {}): void {
        let blastR = opts.blastR || BLAST_R;
        this.explosions.push(new Explosion(this, wx, wy, blastR, !!opts.direct));
        this.road.carve(wx, wy, blastR, true);        // the explosion carves the bowl
        this.soundManager.playBoom(blastR >= 26);
        let lander = this.lander;
        if (lander && !lander.dead && !opts.noLanderDamage) {
            if (Math.hypot(lander.wx - wx, lander.wy - wy) < blastR + 25) {
                this.damageLander('caught a blast');
            }
        }
    }

    /** Kills a bird: score, maybe debris (shockwave kills shed more), sparks, explosive divebombers detonate. */
    killBird(bird: Bird, opts: KillOpts = {}): void {
        if (bird.dead) return;
        bird.dead = true;
        this.addScore(opts.direct ? 100 : 50);
        // Debris: 1/4 from a core kill, 3/4 from a shockwave-ring kill
        let chance = 0.25;
        if (opts.explosion && opts.blastDist != null && opts.blastDist > opts.explosion.blastR) chance = 0.75;
        if (Math.random() < chance) this.debris.push(new Debris(this, this.camX + bird.x, bird.y));
        this.cyanSpark.explode(6, bird.x, bird.y);
        // Divebombers (and any bird flagged explosive) die like a missile:
        // core blast + shockwave that can chain into flockmates for combos
        if (opts.explosive) this.spawnExplosion(this.camX + bird.x, bird.y, { blastR: 52 });
    }

    // Loitering munitions: keep 1-3 in the sky depending on the wave
    /** Keeps 1-3 loitering munitions in the sky depending on the wave. */
    droneLogic(dt: number): void {
        if (!ENEMIES_ENABLED) return;
        const want = this.wave < 2 ? 0 : Math.min(3, 1 + Math.floor((this.wave - 1) / 2));
        if (this.drones.length < want) {
            this.droneTimer -= dt;
            if (this.droneTimer <= 0) {
                this.droneTimer = 6 + Math.random() * 4;
                const side = Math.random() < 0.5 ? 1 : -1;
                this.drones.push(new Drone(this, side, 85 + Math.random() * 50));
            }
        }
    }

    /** Kills a drone: score (direct pays full), sparks, and a blast unless it was a clean ram. */
    killDrone(drone: Drone, opts: KillOpts = {}): void {
        if (drone.dead) return;
        drone.dead = true;
        this.addScore(opts.direct ? DRONE_SCORE : Math.round(DRONE_SCORE * 0.6));
        this.orangeSpark.explode(10, drone.wx - this.camX, drone.wy);
        this.soundManager.playWarn();
        if (opts.quiet) return;   // rammed: clean kill, no blast to bite back
        this.spawnExplosion(drone.wx, drone.wy, { blastR: 52 });
    }

    /** One damage event: a wheel flies off (or the hull cracks), invuln blink, rate-limited by the hit log. */
    damageLander(reason: string): void {
        let lander = this.lander;
        if (!lander || lander.dead || lander.invuln > 0 || this.gameState !== 'PLAYING') return;
        // Multi-hit log gate: at most one logged hit every 250ms no matter what
        // — pileup frames (chain blasts, ram + bomb on the same tick) can
        // never stack damage, even if the invuln timer were somehow cleared
        const now = this.time.now;
        if (now - (lander.lastHitAt || 0) < 250) return;
        lander.lastHitAt = now;
        lander.hp -= 2;
        lander.invuln = 2.0;
        let lostIdx = lander.loseWheel();
        this.soundManager.playClank();
        this.floatText(lostIdx >= 0 ? '-1 WHEEL  (' + reason + ')' : 'HULL DAMAGE  (' + reason + ')',
            lander.screenX(), lander.wy - 90, '#ff8800', 13);
        if (lostIdx >= 0) {
            this.wheelProps.push(new WheelProp(this, lander.wx + WHEEL_XS[lostIdx], lander.wy + WHEEL_Y, lander.wvx));
        }
        this.orangeSpark.explode(10, lander.screenX(), lander.wy);
        if (lander.hp <= 2) this.wreckLander(reason);
    }

    // Flip reward (called the moment a full rotation completes mid-air): put
    // a lost wheel back, or bank points when the set is complete.
    /** Flip reward: restores a lost wheel (healing the hull) or banks points when the set is complete. */
    onFlip(_dir: number): void {
        let lander = this.lander;
        if (!lander || lander.dead || this.gameState !== 'PLAYING') return;
        let sx = lander.screenX(), sy = lander.wy - 40;
        let idx = lander.restoreWheel();
        if (idx >= 0) {
            // Heal with the wheel (capped at the 1-hit pool): hp stays
            // pinned full while the rover is visibly whole
            lander.hp = Math.min(2, lander.hp + 2);
            this.floatText('+1 WHEEL', sx, sy, '#66ff66', 14);
            this.cyanSpark.explode(16, sx, sy - 10);
            this.soundManager.playClear();
        } else {
            this.addScore(50);
            this.floatText('FLIP +50', sx, sy, '#ffff66', 14);
            this.orangeSpark.explode(12, sx, sy - 10);
            this.soundManager.playChain();
        }
    }

    /** Wrecks the rover: wheels fly, the convoy promotes the escort, or the DYING timer starts. */
    wreckLander(_reason: string): void {
        if (this.gameState !== 'PLAYING') return;
        let l = this.lander;
        this.lives--;
        this.soundManager.playDeath();
        window.svAnnounce?.('Rover wrecked.');   // a11y #27
        this.cameras.main.shake(150, 0.006);
        if (l) {
            for (let i = 0; i < 4; i++) {
                if (l.wheels[i]) {
                    this.wheelProps.push(new WheelProp(this, l.wx + WHEEL_XS[i], l.wy + WHEEL_Y, l.wvx));
                }
            }
            this.spawnExplosion(l.wx, l.wy, { blastR: 30, noLanderDamage: true });
        }
        this.lander = null;

        if (this.escort) {
            // Seamless promotion: the rear lander takes the lead
            let e = this.escort;
            this.lander = new Lander(this, e.wx, { keepVx: l ? l.wvx : 0 });
            this.lander.wy = e.wy;
            this.lander.angle = e.ang;
            this.lander.landedOnce = true;
            this.escort = null;
            this.cooldowns = [this.cooldowns[0]];
            this.floatText('REAR LANDER PROMOTED', this.lander.screenX(), this.lander.wy - 105, '#00ffcc', 14);
            window.svAnnounce?.('Rear lander promoted.');   // a11y #27
            return;
        }

        this.gameState = 'DYING';
        this.captureGhost = null;
        this.time.delayedCall(1800, () => this.respawn());
    }

    /** Drops a fresh rover on a flat spot ahead (or ends the run). */
    respawn(): void {
        if (this.lives <= 0) { this.gameOver(); return; }
        let wx = this.road.findFlatSpot(this.camX + W * 0.25);
        this.lander = new Lander(this, wx, { drop: true });
        this.gameState = 'PLAYING';
    }

    /** The tractor beam wins: the rover is carried off; a replacement drops after the delay. */
    beginCapture(captor: Captor): void {
        if (this.gameState !== 'PLAYING' || !this.lander) return;
        this.gameState = 'CAPTURED';
        this.lives--;
        let l = this.lander;
        this.soundManager.playCapture();
        this.floatText('CAPTURED!', l.screenX(), l.wy - 105, '#ff4444', 26);
        window.svAnnounce?.('Captured.');   // a11y #27
        this.captureGhost = { wx: l.wx, wy: l.wy };
        this.lander = null;
        captor.captive = { hp: 3 };
        captor.state = 'rise';
        captor.passes = 2;
        captor.beamOn = false;
        captor.timer = 0;
        this.time.delayedCall(1500, (): void => {
            if (this.lives <= 0) { this.gameOver(); return; }
            let wx = this.road.findFlatSpot(this.camX + W * 0.25 + 60);
            this.lander = new Lander(this, wx, { drop: true });
            this.gameState = 'PLAYING';
        });
    }

    /** The captive is freed: it falls back to the ground as the rescue ghost. */
    beginRescue(screenX: number, screenY: number): void {
        this.rescueFall = { sx: screenX, sy: screenY, vy: -40 };
        this.floatText('CAPTIVE FREED!', screenX, screenY + 30, '#00ffcc', 20);
        window.svAnnounce?.('Captive freed.');   // a11y #27
    }

    /** Lands the freed captive: it becomes the escort of a doubled convoy. */
    updateRescueFall(dt: number): void {
        // The only caller (update()) calls this under `if (this.rescueFall)`, and nothing runs in between.
        let rf = this.rescueFall!;
        rf.vy += 300 * dt;
        rf.sy += rf.vy * dt;
        let wx = this.camX + rf.sx;
        let groundY = this.road.surfaceY(wx);
        if (rf.sy >= groundY - 34) {
            this.rescueFall = null;
            this.dustAt(wx, groundY, 8);
            if (this.lander && !this.escort) {
                this.escort = new Escort(this, this.lander);
                this.cooldowns = [this.cooldowns[0], 0];
                this.floatText('DOUBLE LANDER!', rf.sx, groundY - 150, '#00ffcc', 24);
                window.svAnnounce?.('Double lander — escort joined.');   // a11y #27
                this.soundManager.playChain();
            }
        }
    }

    /** Game over: final score = combat + max distance; the best is saved once. */
    gameOver(): void {
        this.gameState = 'GAMEOVER';
        this.soundManager.stopAll();
        if (this.music) this.music.stop();   // music only lives while gameplay does
        this.soundManager.playGameOver();
        let dist = this.distanceM();
        let final = this.score + dist;
        if (final > this.hi) {
            this.hi = final;
            saveHighScore('lpHighScore', this.hi);
        }
        this.gameOverText.setVisible(true);
        this.finalText.setText('FINAL SCORE ' + final + '  =  ' + this.score + ' + ' + dist + 'm')
            .setVisible(true);
        this.promptText.setText('CLICK OR TAP TO RESTART').setVisible(true);
        window.svAnnounce?.(`Game over — final score ${final}: ${this.score} plus ${dist} metres.`);   // a11y #27
        window.updateStats(final, this.hi, Math.max(0, this.lives), Math.max(1, this.wave), dist);
    }

    distanceM(): number { return Math.floor(this.maxWX / PX_PER_M); }
    addScore(n: number): void { this.score += n; }

    /** Spawns a rising, fading float text. */
    floatText(str: string, sx: number, sy: number, color: string, size?: number): void {
        FloatText.show(this, str, sx, sy, color, size);
    }

    dustAt(wx: number, wy: number, n: number): void { this.dustEmitter.explode(n, wx - this.camX, wy); }
    /** One spark of the given color at a world point. */
    sparkAt(wx: number, wy: number, color: number): void {
        let e = color === 0x00ffff ? this.cyanSpark : this.orangeSpark;
        e.emitParticleAt(wx - this.camX, wy);
    }

    /** Draws the crosshair (orange below the shot floor) and the true-ballistics aim-dot solver with lock brackets. */
    drawCursor(): void {
        this.uiG.clear();
        if ((!this.hasMouse && !this.touchAim) || this.gameState !== 'PLAYING') return;
        let x = Math.round(this.crossX), y = Math.round(this.crossY);
        let col = y > this.shotFloorY(x) ? 0xff8800 : 0x00ffff;   // orange = cannon armed
        this.uiG.lineStyle(1, col, 0.9);
        this.uiG.lineBetween(x - 12, y, x - 5, y);
        this.uiG.lineBetween(x + 5, y, x + 12, y);
        this.uiG.lineBetween(x, y - 12, x, y - 5);
        this.uiG.lineBetween(x, y + 5, x, y + 12);
        this.uiG.fillStyle(col, 1);
        this.uiG.fillRect(x - 1, y - 1, 2, 2);
        // PDEF-styled shot indicator, now with true ballistics: simulate the
        // missile's actual curved flight (same physics as the live missile)
        // toward the fuzzy-locked target and lay the twinkling dots along it
        const p = this.lander ? this.lander.missilePod() : null;
        if (p && y <= this.shotFloorY(x)) {
            const target = this.pickMissileTarget(x, y);
            if (target.type === 'spot') return;   // no lock: crosshair only, no solver
            const sim = simulateMissilePath(this, p.x, p.y, target);
            const t = this.time.now / 1000;
            // Dots every ~14px of arc length along the curve
            let acc = 0, dot = 0;
            let px2 = p.x, py2 = p.y;
            for (let i = 0; i < sim.pts.length && dot < 60; i++) {
                const pt = sim.pts[i];
                acc += Math.hypot(pt.x - px2, pt.y - py2);
                px2 = pt.x; py2 = pt.y;
                if (acc < 14) continue;
                acc = 0;
                while (this.aimDots.length <= dot) this.aimDots.push(Math.random() * Math.PI * 2);
                const a = 0.3 + 0.5 * (0.5 + 0.5 * Math.sin(t * 5 + this.aimDots[dot]));
                this.uiG.fillStyle(0x00ffff, a);
                this.uiG.fillRect(Math.round(pt.x - this.camX) - 1, Math.round(pt.y) - 1, 2, 2);
                dot++;
            }
            // Predicted detonation marker
            const ex = sim.end.x - this.camX, ey = sim.end.y;
            this.uiG.lineStyle(1, 0x00ffff, 0.5);
            this.uiG.strokeCircle(ex, ey, 6);
            this.uiG.fillStyle(0x00ffff, 0.8);
            this.uiG.fillRect(Math.round(ex) - 1, Math.round(ey) - 1, 2, 2);
            // Lock brackets on the previewed target (what the click will lock)
            // `as string`: this guard is always true (the 'spot' case returned above); the
            // narrowed literal union no longer contains 'spot', so the compiler rejects the
            // comparison without widening — the original guard is kept as written.
            if ((target.type as string) !== 'spot') {
                let tx: number, ty: number;
                if (target.type === 'bird') { tx = target.bird.x; ty = target.bird.y; }
                else if (target.type === 'captor') { tx = target.captor.x; ty = target.captor.y; }
                else if (target.type === 'drone') { tx = target.drone.wx - this.camX; ty = target.drone.wy; }
                else if (target.type === 'rock') { tx = target.rock.wx - this.camX; ty = target.rock.cy; }
                else return;   // unknown future type: crosshair only, never crash
                const r = 12, c = 5, la = 0.6 + 0.3 * Math.sin(t * 6);
                this.uiG.lineStyle(1.5, 0x00ffff, la);
                this.uiG.lineBetween(tx - r, ty - r + c, tx - r, ty - r);
                this.uiG.lineBetween(tx - r, ty - r, tx - r + c, ty - r);
                this.uiG.lineBetween(tx + r - c, ty - r, tx + r, ty - r);
                this.uiG.lineBetween(tx + r, ty - r, tx + r, ty - r + c);
                this.uiG.lineBetween(tx + r, ty + r - c, tx + r, ty + r);
                this.uiG.lineBetween(tx + r, ty + r, tx + r - c, ty + r);
                this.uiG.lineBetween(tx - r + c, ty + r, tx - r, ty + r);
                this.uiG.lineBetween(tx - r, ty + r, tx - r, ty + r - c);
            }
        }
    }

    /** The frame tick: pad input, camera scroll, the lander, world updates, then the full render pass and the HUD. */
    override update(time: number, delta: number): void {
        let dt = Math.min(delta / 1000, 0.05);
        this.t = time / 1000;

        // shared pad (docs §12): START synthesizes SPACE; FIRE fires at the
        // reticle; the gamepad right stick walks the reticle (svPad.aim)
        const pad = window.svPad?.state?.() ?? null;
        const confirmDown = this.keys.SPACE.isDown || this.keys.ENTER.isDown;
        if (this.gameState === 'READY' && confirmDown) {
            this.startGame();
        } else if (this.gameState === 'GAMEOVER' && confirmDown && !this.confirmLatch) {
            this.scene.restart();
        }
        this.confirmLatch = confirmDown;
        if (pad) {
            const aim = pad.aim();
            if (Math.abs(aim.x) > 0.15 || Math.abs(aim.y) > 0.15) {
                this.crossX = Phaser.Math.Clamp(this.crossX + aim.x * 420 * dt, 0, W);
                this.crossY = Phaser.Math.Clamp(this.crossY + aim.y * 420 * dt, 0, H);
            }
            const fireHeld = pad.held('fire');
            if (fireHeld && !this.fireLatch && this.gameState === 'PLAYING') {
                if (this.crossY > this.shotFloorY(this.crossX)) this.fireCannon(this.crossX, this.crossY);
                else this.fireMissile(this.crossX, this.crossY);
            }
            this.fireLatch = fireHeld;
        }

        // The camera never waits
        if (this.gameState !== 'READY' && this.gameState !== 'GAMEOVER') {
            this.camX += this.baseScroll * dt;
        }

        let input: DriveInput = this.getInput();
        if (this.lander && (this.gameState === 'PLAYING' || this.gameState === 'READY')) {
            if (this.gameState === 'READY') input = { left: false, right: false };
            let l = this.lander;
            l.update(dt, input);
            // The lander may have wrecked (or been promoted) during its own update
            if (this.lander === l) this.maxWX = Math.max(this.maxWX, l.wx);
        }
        if (this.gameState === 'PLAYING' && this.lander) {
            if (this.lander.wx - this.camX > MAX_SX) this.camX = this.lander.wx - MAX_SX;
            if (this.lander.wx - this.camX < MIN_SX) {
                this.lander.wx = this.camX + MIN_SX;
                if (this.lander.wvx < this.baseScroll) this.lander.wvx = this.baseScroll;
            }
        }

        this.road.update(this.camX, W);

        // --- Rocks: seeded obstacles ahead of the camera ---
        if (this.gameState === 'PLAYING') {
            while (this.rockGenX < this.camX + W + 350) {
                const zoneL = this.rockGenX;
                this.rockGenX += 195 + 285;
                for (let tries = 0; tries < 10; tries++) {
                    const wx = zoneL + Math.random() * (this.rockGenX - zoneL);
                    if (this.road.valid(wx) && this.road.mat[this.road.idx(wx)] === 0) {
                        this.rocks.push(new Rock(this, wx));
                        break;
                    }
                }
            }
            if (this.lander) {
                for (let rock of this.rocks) {
                    if (!this.lander || rock.dead || Math.abs(rock.wx - this.lander.wx) > rock.r + 70) continue;
                    let hit = rock.hitTest(this.lander.wx, this.lander.wy, 26);
                    for (let i = 0; i < 4 && !hit; i++) {
                        if (this.lander.wheels[i] && rock.hitTest(this.lander.wx + WHEEL_XS[i], this.lander.wy + WHEEL_Y, 7)) hit = true;
                    }
                    if (hit) {
                        rock.shatter();            // the rover still destroys it
                        this.lander.wvx *= 0.55;   // momentum thud
                        this.damageLander('hit a rock');
                        if (!this.lander) break;   // died on this rock: stop checking collisions
                    }
                }
            }
            this.rocks = this.rocks.filter(rock => !rock.dead && rock.wx > this.camX - 120);
        }

        if (this.gameState !== 'READY') {
            if (this.flock) this.flock.update(dt, this.t);
            if (this.gameState === 'PLAYING') {
                this.waveLogic(dt);
                this.captorLogic(dt);
                this.droneLogic(dt);
            }
            if (this.captor && (this.gameState === 'PLAYING' || this.gameState === 'CAPTURED')) {
                this.captor.update(dt, this.t);
                if (this.captor.dead) this.captor = null;
            }
            if (this.captureGhost && this.captor) {
                let cg = this.captureGhost;
                let cx = this.camX + this.captor.x, cy = this.captor.y + 64;
                cg.wx += (cx - cg.wx) * Math.min(1, 2.5 * dt);
                cg.wy += (cy - cg.wy) * Math.min(1, 2.5 * dt);
                if (Math.hypot(cx - cg.wx, cy - cg.wy) < 30 || this.captor.y < 0) this.captureGhost = null;
            }
            if (this.rescueFall) this.updateRescueFall(dt);
            if (this.escort && this.lander) this.escort.update(dt);

            for (let m of this.missiles) m.update(dt);
            this.missiles = this.missiles.filter(m => !m.dead);
            this.cannonCd = Math.max(0, this.cannonCd - dt);
            for (let s of this.shells) s.update(dt);
            this.shells = this.shells.filter(s => !s.dead);
            // armed rock blasts: fuse, then the rock detonates
            for (let pb of this.pendingBlasts) pb.t -= dt;
            for (let pb of this.pendingBlasts) {
                if (pb.t <= 0 && !pb.done) {
                    pb.done = true;
                    pb.rock.explode();
                }
            }
            this.pendingBlasts = this.pendingBlasts.filter(pb => !pb.done);
            for (let d of this.debris) d.update(dt);
            this.debris = this.debris.filter(d => !d.dead);
            for (let dr of this.drones) dr.update(dt);
            this.drones = this.drones.filter(d => !d.dead);
            for (let b of this.bombs) b.update(dt);
            this.bombs = this.bombs.filter(b => !b.dead);
            for (let e of this.explosions) e.update(dt);
            this.explosions = this.explosions.filter(e => !e.dead);
            for (let wp of this.wheelProps) wp.update(dt);
            this.wheelProps = this.wheelProps.filter(wp => !wp.dead);

            for (let i = 0; i < this.cooldowns.length; i++) {
                this.cooldowns[i] = Math.max(0, this.cooldowns[i] - dt);
            }
        }

        // ===== Render =====
        this.starfield.render(this.t);
        this.ridges.render();
        this.road.render(this.camX, W, H);
        this.rocksG.clear();
        for (let rock of this.rocks) rock.render(this.rocksG);

        this.escortG.clear();
        if (this.escort) this.escort.render(this.escortG);

        this.landerG.clear();
        if (this.captureGhost) {
            drawBuggy(this.landerG, this.captureGhost.wx - this.camX, this.captureGhost.wy, 0, 0.85,
                [true, true, true, true], true);
        }
        if (this.rescueFall) {
            drawBuggy(this.landerG, this.rescueFall.sx, this.rescueFall.sy, 0, 0.8,
                [true, true, true, true], true);
        }
        if (this.lander && this.gameState !== 'GAMEOVER') this.lander.render(this.landerG, this.t);

        this.enemyG.clear();
        if (this.flock) this.flock.render(this.enemyG, this.t);
        if (this.captor) this.captor.render(this.enemyG, this.t);
        for (let dr of this.drones) dr.render(this.enemyG, this.t);
        for (let b of this.bombs) b.render(this.enemyG);
        for (let d of this.debris) d.render(this.enemyG, this.t);

        this.missileG.clear();
        for (let m of this.missiles) m.render(this.missileG);
        for (let s of this.shells) s.render(this.missileG);
        for (let pb of this.pendingBlasts) {          // embedded shell, armed
            this.missileG.fillStyle(0xff8800, 1);
            this.missileG.fillRect(pb.x - this.camX - 1.5, pb.y - 1.5, 3, 3);
        }
        for (let wp of this.wheelProps) wp.render(this.missileG);

        this.explG.clear();
        for (let e of this.explosions) e.render(this.explG, time);

        this.drawCursor();

        // HUD
        this.hudTimer -= dt;
        if (this.hudTimer <= 0) {
            this.hudTimer = 0.15;
            const dist = this.distanceM();
            window.updateStats(this.score + dist, Math.max(this.hi, this.score + dist),
                Math.max(0, this.lives), Math.max(1, this.wave), dist);
        }
    }
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: 960, height: 720,
    backgroundColor: '#000000',
    scene: PeriluneScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// the contract's game handle (window.svGame): the hub's overlay drives
// scale.refresh() through it and embedtest reads it headlessly
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

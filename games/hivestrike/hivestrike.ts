/**
 * hivestrike — the core scene: the rail run into the Hive (M8 "weak points").
 * Produces: HiveStrikeScene — the space/yard/canyon/reactor phase machine, the RWR arm-window combat loop, the renderer and the svGame handle.
 * Consumes: math3d (Camera3), VectorRenderer, the authored models, Starfield, Controls, SoundManager, Hud, the sv-core helpers.
 */
// The armoring pass: the hull yard reads now. Deck cannons die in ONE hit
// (a beat, then a proper explosion) and finally RENDER — M7 shipped them
// invisible with no direct-kill path, and the proximity charge consumed
// bolts on armor without damaging it: the "guns do nothing" round. Towers
// are invulnerable everywhere EXCEPT one circular weak spot per tower,
// revealed by the radar ping (now on R) — hit it and the tower cooks off
// like a cannon. Hits on the player THUMP (big shake + the deepest verb
// in the game), shields replaced ships in every readout, and the enemy
// engine howl dropped its buzz (triangles through a lowpass) with a
// steeper distance law: whispers far, screams near.

// (clipProjectEdge was imported here but never used in this module: removed,
// noUnusedLocals rejects an unused import)
import { Camera3, vec3, NEAR, FOG, mulberry32 } from './math3d.js';
import { VectorRenderer } from './vector.js';
import { makeRock, makeHive, makeDrone, makeTower, makeBaffle, makeTurret, makeCore, makeGunship, COLORS } from './models.js';
import { Starfield } from './starfield.js';
import { Controls } from './controls.js';
import { SoundManager } from './sound.js';
import { Hud } from './hud.js';
import { loadHighScore, saveHighScore, fatal, errorMessage } from './sv-core.js';
import type { Vec2, Vec3 } from './math3d.js';
import type { Model, RockModel } from './models.js';

type Rng = () => number;

/** Release callback stored by _rwrArm(): fires the shooter's committed shot. */
type FireFn = (e: Shooter, ax: number, ay: number) => void;

/** Anything the RWR can arm: every hostile carries the arm-window state. */
export interface Shooter {
    p: Vec3;
    // Set when the thing dies; towers / turrets / pylons are born with it (false), drones only get it then.
    dead?: boolean;
    armed?: boolean;
    // _rwrArm() writes `armed` and these four together; _rwrStep() and _render() read them only under `armed`.
    armT?: number;
    fireFn?: FireFn | null;
    aimX?: number;
    aimY?: number;
    // wall side (±1): only turrets and pylons carry it
    side?: number;
}

/** A shooter after _rwrArm(): `armed` and armT are written together, so every armed shooter has armT. */
interface ArmedShooter extends Shooter {
    armT: number;
}

interface Drone extends Shooter {
    model: Model;
    vx: number;
    vy: number;
    vz: number;
    fireCool: number;
    bob: number;
    kind?: string;
    hp?: number;
    flared?: boolean;
    // Absent until the first ping lights this drone (undefined reads as 0).
    flareT?: number;
}

/** A drone that carries hp: the gunship (2) and the interceptor (1). */
interface Gunship extends Drone {
    hp: number;
}

/** A drone after the first ping: flareT's only writer is the ping (`d.flared = true; d.flareT = FLARE_TIME`). */
interface FlaredDrone extends Drone {
    flareT: number;
}

interface Weak { ox: number; oy: number; }

interface Tower extends Shooter {
    kind: string;
    model: Model;
    fireCool: number;
    launcher?: boolean;
    weak: Weak;
    weakLit: number;
    dying: number;
    dead: boolean;
}

interface Turret extends Shooter {
    model: Model;
    side: number;
    fireCool: number;
    dying: number;
    dead: boolean;
}

type Pylon = Turret;

interface Rock { model: RockModel; x: number; y: number; z: number; r: number; spin: number; spinA: number; drift: number; dead?: boolean; }

/** A canyon hazard (spikes / fence / pinch): geometry only, never shot. */
interface Hazard {
    kind: string;
    model: null;
    p: Vec3;
    hzLo: number;
    hzHi: number;
    gapLo: number;
    gapHi: number;
    slotX: number;
    pinchX: number;
    dead: boolean;
}

/** A vent gate: a shootable frame with one open band. */
interface Gate {
    kind?: undefined;
    model: Model;
    p: Vec3;
    gapLo: number;
    gapHi: number;
    dead: boolean;
}

type Baffle = Hazard | Gate;

// prox is set by the only creation site (_fire(): every bolt is a proximity charge); prev is
// written by the flight loop of the same update before _collideBolts() reads it; dead on a hit.
interface Bolt { p: Vec3; dir: Vec3; v: number; prox: boolean; prev?: Vec3; dead?: boolean; }
interface EBolt { p: Vec3; tx: number; ty: number; dead?: boolean; }
interface Debris { p: Vec3; vx: number; vy: number; vz: number; a: number; spin: number; size: number; life: number; }
interface Flash { p: Vec3; t: number; scale: number; }
interface Ping { r: number; }
interface Core { model: Model; p: Vec3; hits: number; spin1: number; spin2: number; }
interface CoreWeak { a: number; p: Vec3; lit: number; }
interface SubLevels { yard: boolean; canyon: boolean; reactor: boolean; }
interface Hints { FLYING: string[]; SURFACE: string[]; CANYON: string[]; REACTOR: string[]; }
type GameState = 'FLYING' | 'DIVING' | 'SURFACE' | 'CANYON' | 'REACTOR' | 'DEAD' | 'WON';
type DivePhase = 'none' | 'yard' | 'canyon' | 'reactor';
/** A display object as the scene's display list holds it: depth lives on the component, not the base class. */
interface DepthChild extends Phaser.GameObjects.GameObject { depth: number; }

const W = 800, H = 600;

// M1 combat constants
const PING_SPEED = 2000;      // m/s the sensor ring sweeps down the rail
const PING_MAXR = 3000;       // metres of rail the ring covers
const PING_COOLDOWN = 3.5;    // seconds between sweeps
const FLARE_TIME = 4.0;       // seconds a pinged hostile flares bright

// M2 dive constants (M7: the throat is longer — phases need room to breathe)
const DIVE_TIME = 4.0;        // seconds in "the throat" (was 2.6)
const DIVE_SPEED = 420;        // rail speed during the dive (m/s)
const DIVE_FOCAL = 560;       // tighter lens = FOV punch-in during the dive
const WAVE_CLEAR_BONUS = 250; // flat bonus for clearing a wave's drones

// M3 hull-yard constants
const DECK_Y = -110;          // surface plane height (camera flies at y=0)
const YARD_LEN = 2600;        // legacy: terrain now repeats, exit is launcher-quota
const TOWER_SCALE = 26;      // world metres per tower model unit
const TOWER_R = 30;          // tower hitbox radius (world)
const TOWER_GUN_CD = [2.2, 1.6, 1.2];  // laser fire cooldown by yard difficulty
const CATAPULT_DRONE_CD = [5.0, 4.2, 3.4];
const SURF_RAIL_SPEED = 130; // cruise over the hull (a touch faster than space)
const YARD_CHUNK = 700;      // metres per generated terrain chunk (repeats forever)
const GUNSHIP_EVERY = 9;     // terrain chunks between gunship patrols (repeating)
const GUNSHIP_CD = [5.5, 4.5, 3.6];  // gunship plasma cooldown by difficulty
// M7: the yard sieges LONGER before it runs out of fresh launchers (the
// hull grows them further apart once the initial set is past)
const LAUNCHER_TOTAL = [6, 7, 8];   // launchers to kill, by difficulty
// M8 armor rules: towers are invulnerable except ONE circular weak spot
// (ping-revealed); cannons and weak-struck towers take a beat to cook off
const TOWER_WEAK_R = 12;     // weak-spot radius (world m) — a tight circle, you must AIM
const TOWER_WEAK_T = 6.0;    // seconds the ping keeps a tower's weak spot lit
const DEATH_DELAY = 0.45;    // hit -> detonation (the beat before the blast)

// M4 cooling-canyon constants
const CANYON_LEN = 5400;      // metres of trench the canyon run lasts (M7: 3600 -> 5400)
const CANYON_HALF_W = 260;    // half-width between the walls
const CANYON_TOP = 170;      // trench ceiling height
const CANYON_FLOOR = -170;   // trench floor
const CANYON_SPEED = 150;    // cruise down the canyon (fastest phase)
// (BAFFLE_SCALE was declared here but never used: removed, noUnusedLocals)
const BAFFLE_R = 26;         // baffle hitbox half-thickness (z window)
const BAFFLE_CD = [260, 220, 190];  // metres between baffles by difficulty
const TURRET_SCALE = 30;      // world metres per turret model unit
const TURRET_R = 24;         // turret hitbox radius
const TURRET_CD = [2.4, 1.8, 1.4];   // turret fire cooldown by difficulty
const PROX_MAX = 600;        // metres of wall proximity that drives the beeper
const INTERCEPT_EVERY = 900; // metres of trench between head-on interceptors (M7: rarer but longer run)
const INTERCEPT_VZ = -260;   // interceptor closing speed (they fly AT you)

// M5 reactor-chamber constants (M7: the run's climax takes longer)
const REACTOR_SPEED = 120;   // cruise inside the chamber (slow, precise)
const PYLON_COUNT = 6;      // shield pylons ringing the core (was 4)
const PYLON_R = 26;          // pylon hitbox radius
// (PYLON_SCALE was declared here but never used: removed, noUnusedLocals)
const PYLON_CD = [2.6, 2.0, 1.6];  // pylon fire cooldown by difficulty
const CORE_HITS = 10;        // hits the naked core takes to die (was 8)
const CORE_R = 60;           // core hitbox radius (world)
const HEAT_MAX = 70;         // seconds before the chamber cooks you (was 46)
const HEAT_RATE = [0, 4, 8];      // heat gained per second by difficulty
const CORE_KILL_BONUS = 2000;     // the run's win bonus
const WEAK_T = 4.5;          // seconds the ping-revealed weak point stays lit
const WEAK_R = 16;          // weak-point hitbox radius (the exposed node)

// dodgeability package (playtest: "impossible to dodge incoming fire").
// M7: slimmer still + the inbound cue delivers a HIT/MISS verdict.
const PLAYER_HITBOX = { x: 11, y: 8 };   // was 14x10 — near needle-profile
const INBOUND_CUE = true;    // red mirror-pip grows as plasma closes

// off-rail steer (M7): the player may fly further from the rail center —
// a wider world to dodge in. The old damped-drift integrator capped at a
// ~12m equilibrium; the new target-seek spans the whole box.
const STEER_X_MAX = 190;     // world metres the camera may reach laterally
const STEER_Y_MAX = 130;     // world metres vertically
const STEER_RATE = 0.9;      // approach rate to the commanded offset (per s)

// the cannon (M7 rework): two barrels, center-bottom muzzles, per-barrel
// recharge (fire two quickly, then each recharges alone), shots carry
// proximity charges that detonate near enemies with a generous kill radius.
const BOLT_V = 900;          // bolt flight speed (unchanged)
const BARREL_CD = 1.25;      // seconds a barrel takes to recharge (per barrel)
const PROX_R = 48;           // proximity-charge kill radius around a bolt (m)

// RWR (playtest: "dodging lasers doesn't work — mark the SHOOTER instead").
// Every enemy that wants to shoot first ARMS: a visible window where the
// shot is committed (aim locked at arm start) and the enemy can be killed
// before it fires. Kill-while-armed pays the interrupt bonus. The in-flight
// chevron survives only as the last-resort cue.
const RWR_ARM = 0.9;         // seconds of visible arming before the shot
const RWR_INTERRUPT = 50;    // charge for killing an armed enemy
const RWR_STROBE = 6;        // Hz the diamond strobes (danger never fades)

// pacing: PB's extra-ship cadence, capped at 4 (score thresholds)
const EXTRA_SHIP_AT = [5000, 15000];
const SHIP_CAP = 4;

// ---- perf logger (Platinum Belt's pattern: ?perf=1 to arm) ----
const PERF_ON = typeof location !== 'undefined' && /[?&]perf=1/.test(location.search);
window.__hitchLog = [];
// (a module-level `_fps` was declared here once and never read: removed,
// noUnusedLocals. The HUD fps lives on the scene — see update().)
let _lastNow = 0;

/** The ?perf=1 hitch logger: records frames that gap over 30ms or sim over 15ms. */
function perfFrame(now: number, simMs: number): void {
    if (!PERF_ON) return;
    const gap = now - (_lastNow || now);
    if (gap > 30 || simMs > 15) {
        window.__hitchLog.push({ t: Math.round(now), gap: Math.round(gap), sim: +simMs.toFixed(1) });
        if (window.__hitchLog.length > 200) window.__hitchLog.shift();
        console.log('[perf] hitch ' + JSON.stringify(window.__hitchLog[window.__hitchLog.length - 1]));
    }
    _lastNow = now;
}

class HiveStrikeScene extends Phaser.Scene {
    declare cam: Camera3;
    declare vr: VectorRenderer;
    declare stars: Starfield;
    declare controls: Controls;
    declare snd: SoundManager;
    declare hud: Hud;
    declare score: number;
    declare wave: number;
    declare ships: number;
    declare highScore: number;
    declare railSpeed: number;
    declare distance: number;
    declare reticle: Vec2;
    declare reticleLag: Vec2;
    declare rocks: Rock[];
    declare _rng: Rng;
    declare _spawnT: number;
    declare hive: Model;
    declare hivePos: Vec3;
    declare hiveBaseScale: number;
    declare hiveScale: number;
    declare hiveSpin: number;
    declare bolts: Bolt[];
    declare ebolts: EBolt[];
    declare debris: Debris[];
    declare flashes: Flash[];
    declare barrel: number[];
    declare nextBarrel: number;
    declare boltCool: number;
    declare invuln: number;
    declare shake: number;
    declare droneCool: number;
    declare ping: Ping | null;
    declare pingCd: number;
    declare diveT: number;
    declare warp: number;
    declare _extraIdx: number;
    declare _extraGiven: number;
    declare _divePhase: DivePhase;
    // '' at start, a phase name after the first surface dive, null after a lap
    declare _lastSurf: string | null;
    declare towers: Tower[];
    declare gridPhase: number;
    declare yardT: number;
    declare yardMax: number;
    declare catCool: number;
    declare baffles: Baffle[];
    declare turrets: Turret[];
    declare canyonT: number;
    declare canyonMax: number;
    declare _baffleZ: number;
    declare _proxT: number;
    declare pylons: Pylon[];
    declare core: Core | null;
    declare reactorT: number;
    declare heat: number;
    declare _won: boolean;
    declare gameState: GameState;
    declare banner: Phaser.GameObjects.Text;
    declare bannerSub: Phaser.GameObjects.Text;
    declare hintText: Phaser.GameObjects.Text;
    declare titleText: Phaser.GameObjects.Text;
    declare subText: Phaser.GameObjects.Text;
    declare _hints: Hints;
    declare _hintIdx: number;
    declare _hintT: number;
    // Created by _startWave() (first call: create()) and never reset.
    declare drones: Drone[];
    declare waveDroneCount: number;
    declare droneBoltSpeed: number;
    // Read before the first write in _subLevelDone() (`if (!this._subLevels)`).
    declare _subLevels: SubLevels | undefined;
    declare _subShipGiven: boolean | undefined;
    // Set on phase entry, before the phase's own code reads them.
    declare yardDiff: number;
    declare _towerTotal: number;
    declare _towerKills: number;
    declare _launcherTotal: number;
    declare _launcherKills: number;
    declare _chunkZ: number;
    declare _chunkN: number;
    declare canyonDiff: number;
    declare _hazardZ: number;
    declare _turretTotal: number;
    // undefined until _enterCanyon(): _turretExplode() reads it early with `|| 0`.
    declare _turretKills: number;
    declare _interceptZ: number;
    declare coreWeak: CoreWeak;
    declare reactorDiff: number;
    declare _pylonTotal: number;
    declare _pylonKills: number;
    // undefined (falsy) until the first chamber entry or _nextLap().
    declare _shieldDown: boolean | undefined;
    // Assigned by _win() before the only arithmetic/string read of it.
    declare _laps: number;
    // Assigned in _gameOver() and never read back.
    declare goText: Phaser.GameObjects.Text;
    // Set at the top of every update(); _frameLines by _render(); _fps from
    // the loop's measured rate for the HUD readout.
    declare _lastDt: number;
    declare _frameLines: number | undefined;
    declare _fps: number | undefined;

    constructor() {
        super('hivestrike');
    }

        /** Boots every subsystem, the phase state, the banner/hint texts and wave 1; the title card fades over it. */
        create(): void {
            try {
                window.gameLoaded = true;
                window.__hive = this;   // debug/telemetry handle (house window.* bridge)
                this.cam = new Camera3(W, H, 700);
                this.vr = new VectorRenderer(this);
                this.stars = new Starfield(this);
                this.controls = new Controls(this);
                this.snd = new SoundManager(this);
                // the pause menu's VOLUME knob (sv-embed v7)
                window.svVolume = { master: (v: number): void => this.snd.setVolume(v) };
                this.hud = new Hud(this, this.vr);

                // player state
                this.score = 0;
                this.wave = 1;
                this.ships = 3;
                this.highScore = loadHighScore('hiveStrikeHighScore');

                // rail: the camera flies forward at a base speed; spool rises
                // slightly with steer for feel. World scrolls TOWARD camera.
                this.railSpeed = 90;         // metres/s along +Z
                this.distance = 0;

                // reticle = steer made visible: it wanders in a center box
                this.reticle = { x: W / 2, y: H / 2 };
                this.reticleLag = { x: W / 2, y: H / 2 };

                // ---- the belt: seeded rocks streaming past on both sides ----
                this.rocks = [];
                this._rng = mulberry32(20261117);
                this._spawnT = 0;
                for (let i = 0; i < 6; i++) this._spawnRock(true);

                // ---- the Hive: pinned to the horizon (M2 fix — it used to
                // sit at a fixed world z, so the rail flew past it ~24s in;
                // it now rides ahead of the camera forever, growing slowly
                // each wave as you close on it)
                this.hive = makeHive(777);
                this.hivePos = vec3(0, 0, 0);
                this.hiveBaseScale = 260 + 6;   // grows per wave (below)
                this.hiveScale = this.hiveBaseScale;
                this.hiveSpin = 0;

                // ---- combat state ----
                this.bolts = [];            // player bolts
                this.ebolts = [];           // enemy plasma
                this.debris = [];           // rock shatter particles
                this.flashes = [];          // M8 explosion flash rings
                // the cannon (M7): two barrels, each with its own recharge
                // clock. boltCool stays as the ALTERNATOR timing between the
                // two quick shots (each press fires the next ready barrel).
                this.bolts = [];            // player bolts
                this.barrel = [0, 0];       // per-barrel recharge countdowns
                this.nextBarrel = 0;        // which barrel fires next
                this.boltCool = 0;          // small gap between the twin shots
                this.invuln = 0;            // respawn blink timer
                this.shake = 0;             // camera shake on hits/booms
                this.droneCool = 0;         // global enemy fire throttle
                this.ping = null;           // active sweep {r}
                this.pingCd = 0;            // ping cooldown clock

                // ---- M2 dive state ----
                this.diveT = 0;             // countdown while DIVING
                this.warp = 0;              // starfield streak factor 0..1
                this._extraIdx = 0;        // next extra-ship milestone index
                this._extraGiven = 0;       // ships granted (debug-visible)
                this._divePhase = 'none'; // M3/M4: pending dive destination
                this._lastSurf = '';      // rotation memory: last surface phase

                // ---- M3 hull-yard state ----
                this.towers = [];           // defense pylons on the deck
                this.gridPhase = 0;         // deck grid scroll phase
                this.yardT = 0;             // seconds spent in the yard
                this.yardMax = YARD_LEN / SURF_RAIL_SPEED;
                this.catCool = 0;          // global catapult throttle

                // ---- M4 cooling-canyon state ----
                this.baffles = [];          // vent gates across the trench
                this.turrets = [];          // wall guns
                this.canyonT = 0;           // seconds in the canyon
                this.canyonMax = CANYON_LEN / CANYON_SPEED;   // set on canyon entry too
                this._baffleZ = 0;          // next baffle spawn rail mark
                this._proxT = 0;            // proximity beeper accumulator

                // ---- M5 reactor-chamber state ----
                this.pylons = [];           // shield pylons ringing the core
                this.core = null;           // the reactor core (set on entry)
                this.reactorT = 0;          // seconds in the chamber
                this.heat = 0;              // 0..HEAT_MAX — the chamber cooks you
                this._won = false;          // WIN latched (overlay once)

                this.gameState = 'FLYING';

                // wave banner + game-over text (reused across waves)
                this.banner = this.add.text(W / 2, 200, '', { fontFamily: 'Courier New', fontSize: '40px', color: '#00ffcc' })
                    .setOrigin(0.5).setDepth(12).setAlpha(0);
                this.bannerSub = this.add.text(W / 2, 250, '', { fontFamily: 'Courier New', fontSize: '14px', color: '#7dffb0', letterSpacing: 2 })
                    .setOrigin(0.5).setDepth(12).setAlpha(0);
                // hint line: the third banner row — each phase teaches itself
                this.hintText = this.add.text(W / 2, 285, '', { fontFamily: 'Courier New', fontSize: '12px', color: '#ffffff', letterSpacing: 1 })
                    .setOrigin(0.5).setDepth(12).setAlpha(0);

                // the phase-hint engine: dive banners carry the phase goal;
                // once landed, a rotating hint line under the banner teaches
                // the mechanics (RWR, chevron, ping) while you fight
                this._hints = {
                    FLYING: [
                        'RED DIAMOND = ENEMY LOCKING ON — SHOOT IT BEFORE IT FIRES (+50)',
                        'ARROW AT CENTER = SHOT ALREADY FLYING — DODGE THE WAY IT POINTS',
                        'R PINGS THE RADAR — HOSTILES FLARE BRIGHT THROUGH THE RING'
                    ],
                    SURFACE: [
                        'DESTROY EVERY DRONE LAUNCHER — THE HULL REPEATS UNTIL YOU DO',
                        'CANNONS DIE IN ONE HIT — A BEAT, THEN THE BLAST',
                        'TOWERS BREAK ONLY AT THE WEAK SPOT — PING (R) TO LIGHT IT',
                        'RED DIAMOND = ARMING — KILL THE SHOOTER, INTERRUPT +50',
                        'GUNSHIPS FLY HEAVY PATROLS — THEIR HOWL GIVES THEM AWAY'
                    ],
                    CANYON: [
                        'SLIDE THE GATES: ALIGN WITH THE OPEN BAND BEFORE IT ARRIVES',
                        'INTERCEPTORS FLY AT YOU HEAD-ON — HEAR THEM COMING',
                        'WALL CANNONS DIE IN ONE HIT — A BEAT, THEN THE BLAST',
                        'RED DIAMOND = ARMING — KILL THE TURRET BEFORE IT FIRES'
                    ],
                    REACTOR: [
                        'PING (R) TO FIND THE CORE WEAK POINT — ONLY IT TAKES DAMAGE',
                        'DROP THE 6 PYLONS TO COLLAPSE THE SHIELD — INTERRUPT +50',
                        'THE CHAMBER HEATS UP — KILL THE CORE FAST OR BURN'
                    ]
                };
                this._hintIdx = 0;
                this._hintT = 0;

                this._startWave(1);

                this.updateUI();
                this.events.once('shutdown', () => this.snd.destroy());

            // title card, house style
            this.titleText = this.add.text(W / 2, 240, 'HIVE STRIKE',
                { fontFamily: 'Courier New', fontSize: '56px', color: '#00ffcc' })
                .setOrigin(0.5).setDepth(12).setAlpha(0);
            this.subText = this.add.text(W / 2, 290, 'M8 — WEAK POINTS',
                { fontFamily: 'Courier New', fontSize: '14px', color: '#7dffb0', letterSpacing: 2 })
                .setOrigin(0.5).setDepth(12).setAlpha(0);
            this.tweens.add({ targets: [this.titleText, this.subText], alpha: 1, duration: 600, ease: 'Quad.out' });
            this.tweens.add({
                targets: [this.titleText, this.subText], alpha: 0, delay: 2600, duration: 800,
                onComplete: (): void => { this.titleText.destroy(); this.subText.destroy(); }
            });
            } catch (err) {
                console.error('create() failed:', err);
                // thrown values are read Error-like: a non-object throw has no .message (undefined), as in the JS
                if (window.showFatalError) window.showFatalError(String(err && (err as Error).message || err));
            }
        }

        // wave setup: hostile drones now come at the player (wave 1 = 4,
        // +1 per wave, cap 8), faster bolts each wave — but wave 1 plasma
        // is slow (260 m/s: dodgeable at distance) and the per-drone fire
        // cadence looser, so the first 30 seconds teach instead of punish.
        // M7: +1 drone per wave and a higher cap — phases last longer.
    /** Spawns a wave's closing drones (3+n, cap 8) with wave-scaled plasma speed and shows the banner. */
    _startWave(n: number): void {
            this.wave = n;
            this.drones = [];
            const count = Math.min(8, 3 + n);
            for (let i = 0; i < count; i++) {
                const side = i % 2 === 0 ? -1 : 1;
                this.drones.push({
                    model: makeDrone(100 + i + n * 7),
                    p: vec3(side * (110 + (i % 3) * 60), (i - 1) * 70, this.cam.z + 1200 + i * 260),
                    vx: -side * (30 + n * 6),
                    vy: (i % 2 === 0 ? 1 : -1) * (8 + n * 2),
                    vz: -(60 + n * 12),          // closing toward the player
                    fireCool: 2 + i * 0.7 + Math.random() * 1.5,
                    bob: Math.random() * Math.PI * 2
                });
            }
            this.waveDroneCount = this.drones.length;
            this.droneBoltSpeed = n === 1 ? 260 : 340 + (n - 1) * 24;
            this._showBanner('WAVE ' + n, n > 1 ? 'HOSTILE Drones: ' + this.drones.length : 'PROTECT THE RAIL');
            window.svAnnounce?.(`Wave ${n} — ${this.drones.length} hostile drones.`);   // a11y #27
            this.snd.waveChime();
            // the Hive looms larger as you cut through waves (approach fiction)
            this.hiveScale = this.hiveBaseScale + (n - 1) * 14;
        }

    // the dive ("the throat"): warp streaks + speed ramp + focal punch,
    // then the next wave spawns at a fresh engagement distance. All one-shot
    // events; no looped audio anywhere (post-engine-bed rule).
    // M3/M4: dive destinations rotate space -> yard -> space -> canyon ->
    // space... The PENDING destination (_divePhase) and the rotation MEMORY
    // (_lastSurf) are separate: 'none' transitions (surface -> space) must
    // not clobber the memory, or every space-wave dive re-picks 'yard' and
    // the canyon never appears.
    // ---- sub-level bookkeeping (M6): beat all 3 → extra ship ----
    // yard / canyon / reactor each count once per RUN. All three in one
    // run pays a bonus ship (banner + chime), once per run.
    /** Records a cleared sub-level; all three in one run pays the extra shield once. */
    _subLevelDone(which: keyof SubLevels): void {
        if (!this._subLevels) this._subLevels = { yard: false, canyon: false, reactor: false };
        if (this._subLevels[which]) return;
        this._subLevels[which] = true;
        if (this._subLevels.yard && this._subLevels.canyon && this._subLevels.reactor && !this._subShipGiven) {
            this._subShipGiven = true;
            if (this.ships < SHIP_CAP) {
                this.ships++;
                this.snd.extraShip();
                this._showBanner('EXTRA SHIELD', 'ALL 3 SUB-LEVELS CLEARED — SHIELDS: ' + this.ships);
                window.svAnnounce?.('Extra shield — all three sub-levels cleared.');   // a11y #27
            }
        }
    }

    /** Enters the throat: picks the destination (reactor every 5th wave, else alternating yard/canyon, else space). */
    _startDive(): void {
        const from = this.gameState;        // caller's state BEFORE we DIVING
        this.gameState = 'DIVING';
        this.diveT = DIVE_TIME;
        this.ebolts.length = 0;         // plasma can't chase you into the dive
        this.snd.dive();
        window.svAnnounce?.('Dive — next engagement ahead.');   // a11y #27
        // wave 5, 10, 15... (every 5th) = the reactor: the run's climax.
        // Lap-aware: after a lap the wave keeps climbing, so wave%5 does
        // the right thing forever (lap 2: waves 6-9 = space+surface mix,
        // wave 10 = the reactor again, harder).
        const climax = this.wave > 0 && this.wave % 5 === 0;
        if (climax && from !== 'SURFACE' && from !== 'CANYON' && from !== 'REACTOR') {
            this._divePhase = 'reactor';
            this._showBanner('DIVE', 'THE REACTOR CHAMBER AWAITS', 'PING (R) INSIDE — THE CORE HAS ONE WEAK POINT');
        } else if (this.wave >= 2 && from !== 'SURFACE' && from !== 'CANYON') {
            // coming FROM a space wave: alternate the next surface phase
            this._divePhase = this._lastSurf === 'yard' ? 'canyon' : 'yard';
            this._lastSurf = this._divePhase;
            if (this._divePhase === 'yard') this._showBanner('DIVE', 'THE HULL YARD AHEAD', 'PING (R) LIGHTS EACH TOWER\'S WEAK SPOT');
            else this._showBanner('DIVE', 'THE COOLING CANYON AHEAD', 'GATES + SPIKES + HEAD-ON FIGHTERS — LISTEN');
        } else {
            this._divePhase = 'none';   // leaving a surface phase -> space
            this._showBanner('DIVE', 'THE HIVE GROWS AHEAD', 'CLEAR ALL 3 SUB-LEVELS = EXTRA SHIELD');
        }
    }

    // ---- the hull yard (M6 rework): an endless generated hull ----
    // The terrain now REPEATS: chunks of deck roll past forever, each
    // spawning fresh defenders, until every DRONE LAUNCHER is dead. A
    // launcher is a catapult tower — kill them all and the yard ends
    // (cleared). Mix per chunk: laser pylons, deck turrets (wall-gun
    // model on the surface), and the occasional gunship patrol flying
    // heavy cover. No more length escape: the only way out is through.
    /** Enters the endless generated hull: the launcher quota, chunk streaming and the difficulty taper. */
    _enterYard(): void {
        this.gameState = 'SURFACE';
        this.towers = [];
        this.turrets = [];
        this.yardT = 0;
        this._towerTotal = 0;
        this._towerKills = 0;
        this.rocks.length = 0;          // no asteroid scatter on the hull
        this.drones.length = 0;
        this.ebolts.length = 0;
        this.ping = null;
        this.cam.x = 0; this.cam.y = 0;
        // yard difficulty tapers with the wave: faster guns, heavier mixes
        const diff = Math.min(2, Math.floor((this.wave - 2) / 2));
        this.yardDiff = diff;
        // the launchers: 6-8 of them (M7: longer siege), seeded down the
        // (infinite) rail; each also anchors a terrain chunk. Killing ALL
        // of them is the exit.
        this._launcherTotal = LAUNCHER_TOTAL[diff];
        this._launcherKills = 0;
        this._chunkZ = this.cam.z + 500;
        this._chunkN = 0;
        // pre-generate the first chunks (the launchers live at the anchors)
        while (this._chunkZ < this.cam.z + 2600) this._spawnYardChunk();
        this._showBanner('HULL YARD', 'LAUNCHERS: ' + this._launcherTotal + ' — DESTROY THEM ALL',
            'RED DIAMOND = ARMING — KILL THE SHOOTER BEFORE IT FIRES');
        this.snd.waveChime();
    }

    // one chunk of generated hull (700m): a launcher every 2nd chunk, plus
    // a mix of laser pylons, a deck turret, and (every GUNSHIP_EVERY) a
    // gunship patrol. The hull literally repeats under you — the yard
    // doesn't end until the launchers do.
    /** Generates one 700m hull chunk: a launcher every 2nd, two laser pylons, a deck turret, gunship patrols. */
    _spawnYardChunk(): number {
        const rng = mulberry32((this._chunkZ | 0) * 17 + this.wave * 97);
        const n = this._chunkN++;
        const z = this._chunkZ;
        const diff = this.yardDiff;
        // every tower carries ONE circular weak spot (M8): a randomized
        // point on its face, revealed by the ping, the only place the
        // armor breaks. Unrevealed = you're shooting blind (a 12m circle
        // somewhere on a 60m face — the ping is not optional).
        const mkWeak = (): Weak => ({ ox: (rng() - 0.5) * 36, oy: TOWER_SCALE * 0.55 + (rng() - 0.5) * 12 });
        let launchers = 0;
        if (n % 2 === 1 || n === 0) {
            // launcher (catapult): fires scaling drones — the quota target
            this.towers.push({
                kind: 'cat',
                model: makeTower('cat', 500 + n * 31 + this.wave * 97),
                p: vec3((n % 4 < 2 ? -1 : 1) * (120 + rng() * 60), DECK_Y, z + 150 + rng() * 200),
                fireCool: 1.2 + rng() * 0.8,
                launcher: true,
                weak: mkWeak(), weakLit: 0, dying: 0,
                dead: false
            });
            this._towerTotal++;
            launchers++;
        }
        // laser pylons: 2 per chunk at the flanks
        for (let k = 0; k < 2; k++) {
            this.towers.push({
                kind: 'laser',
                model: makeTower('laser', 700 + n * 13 + k * 7),
                p: vec3((k ? -1 : 1) * (95 + rng() * 50), DECK_Y, z + 80 + rng() * 380),
                fireCool: 1.0 + rng() * 0.8,
                weak: mkWeak(), weakLit: 0, dying: 0,
                dead: false
            });
            this._towerTotal++;
        }
        // one deck turret per chunk (skips chunk 0: let them read first).
        // Cannons (M8): one hit -> DEATH_DELAY -> explosion
        if (n > 0) {
            this.turrets.push({
                model: makeTurret(300 + n * 37 + this.wave * 61),
                p: vec3((rng() < 0.5 ? -1 : 1) * (140 + rng() * 70), DECK_Y + 4, z + 100 + rng() * 350),
                side: rng() < 0.5 ? -1 : 1,
                fireCool: 1.4 + rng() * 0.5,
                dying: 0,
                dead: false
            });
        }
        // gunship patrol every GUNSHIP_EVERY chunks (and never chunk 0)
        if (n > 0 && n % GUNSHIP_EVERY === 0) {
            this.drones.push({
                model: makeGunship(900 + n * 53),
                kind: 'gunship',
                p: vec3((rng() < 0.5 ? -1 : 1) * 180, 60 + rng() * 60, z + 400),
                vx: 0, vy: 0, vz: 0,
                fireCool: GUNSHIP_CD[diff],
                bob: rng() * 6,
                hp: 2
            });
        }
        this._chunkZ += YARD_CHUNK;
        return launchers;
    }

    // yard exit (M6): there is no length escape anymore — the terrain
    // repeats forever. The ONLY way out is destroying every launcher
    // (passed = still alive; the hull just makes more of them).
    /** Pays the yard score, records the sub-level and dives out. */
    _exitYard(cleared: boolean): void {
        if (cleared) {
            this.score += 400;
            this._showBanner('YARD CLEARED', '+' + 400 + '  LAUNCHERS ' + this._launcherKills + '/' + this._launcherTotal,
                'ONE SUB-LEVEL DOWN');
        } else {
            // defensive path: can't happen anymore (kept for safety)
            this.score += 150;
            this._showBanner('YARD ESCAPED', '+' + 150 + '  LAUNCHERS ' + this._launcherKills + '/' + this._launcherTotal);
        }
        this.towers.length = 0;
        this.turrets.length = 0;
        this.drones.length = 0;
        this._subLevelDone('yard');
        this._startDive();
    }

    // ---- the cooling canyon (M6/M7): the deep run ----
    // 5400m of trench (M7: +50%). The trench demands dodging: vent gates
    // AND roof/floor spike rows AND cross-fences with narrow slots AND pinch
    // narrows. Wall turrets doubled (6+). Head-on interceptors fly down the
    // trench AT you — evil howl, big silhouette, arm the RWR, fire from the
    // front. Length still ends it (the trench is a passage, not a siege) —
    // turrets cleared pays the big bonus.
    /** Enters the trench: pre-places baffles, hazards and 6+ wall turrets, sets the interceptor marks. */
    _enterCanyon(): void {
        this.gameState = 'CANYON';
        this.baffles = [];
        this.turrets = [];
        this.canyonT = 0;
        this.rocks.length = 0;
        this.drones.length = 0;
        this.ebolts.length = 0;
        this.ping = null;
        this.cam.x = 0; this.cam.y = 0;
        const diff = Math.min(2, Math.floor((this.wave - 3) / 2));
        this.canyonDiff = Math.max(0, diff);
        // baffles + hazards: pre-place down the trench at fixed intervals
        this._baffleZ = this.cam.z + 600;
        while (this._baffleZ < this.cam.z + CANYON_LEN) {
            this._spawnBaffle();
        }
        // hazards (spikes / fences / pinches) interleaved between baffles
        this._hazardZ = this.cam.z + 800;
        while (this._hazardZ < this.cam.z + CANYON_LEN) {
            this._spawnHazard();
        }
        // turrets: staggered on alternating walls (6 + diff)
        const tn = 6 + this.canyonDiff;
        for (let i = 0; i < tn; i++) {
            const side = i % 2 ? 1 : -1;
            this.turrets.push({
                model: makeTurret(300 + i * 37 + this.wave * 61),
                p: vec3(side * (CANYON_HALF_W - 18), (i % 3 - 1) * 70, this.cam.z + 400 + i * (CANYON_LEN / (tn + 1))),
                side: side,
                fireCool: 1.4 + i * 0.4,
                dying: 0,
                dead: false
            });
        }
        this._turretTotal = tn;
        this._turretKills = 0;
        this._proxT = 0;
        // interceptors: spawned on the fly at fixed rail marks, flying at you
        this._interceptZ = this.cam.z + 1500;
        this.canyonMax = CANYON_LEN / CANYON_SPEED;
        this._showBanner('COOLING CANYON', 'TURRETS: ' + tn + ' — SLIDE THE GATES',
            'SPIKES + FENCES + PINCHES — AND LISTEN FOR THE HOWL');
        this.snd.waveChime();
    }

    // one hazard between the baffles: a spike row (roof/floor, dodge
    // sideways), a cross-fence (narrow slot), or a pinch (the walls come
    // in — you take the middle). Pure geometry threats: no shooting, no
    // collision damage — they wall you into the turrets' fire lanes.
    /** Places one geometry hazard (spikes/fence/pinch) at the next rail mark. */
    _spawnHazard(): void {
        const rng = mulberry32((this._hazardZ | 0) * 47 + this.wave * 13);
        const kind = ['spikes', 'fence', 'pinch'][Math.floor(rng() * 3)];
        this.baffles.push({
            kind: kind,
            model: null,
            p: vec3(0, 0, this._hazardZ),
            // spikes: a roof/floor band pair (hazard band = DON'T be there);
            // fence: vertical rails with one slot; pinch: both walls in
            hzLo: -170 + rng() * 90, hzHi: 100 + rng() * 60,
            gapLo: 0, gapHi: 0,
            slotX: (rng() < 0.5 ? -1 : 1) * (60 + rng() * 100),   // fence slot x
            pinchX: 150 + rng() * 40,                              // pinch half-width
            dead: false
        });
        this._hazardZ += INTERCEPT_EVERY * 0.5 + rng() * 200;
    }

    // one interceptor: a drone flying DOWN the trench at you (vz negative
    // = toward the camera). It arms the RWR like any shooter — kill it
    // inside the window (+50) or take the shot head-on.
    /** Spawns one head-on interceptor at the next rail mark. */
    _spawnInterceptor(): void {
        const rng = mulberry32((this._interceptZ | 0) * 83 + this.wave * 29);
        this.drones.push({
            model: makeGunship(900 + (this._interceptZ | 0) % 500),
            kind: 'interceptor',
            p: vec3((rng() < 0.5 ? -1 : 1) * (80 + rng() * 120), (rng() - 0.5) * 180, this._interceptZ),
            vx: 0, vy: 0, vz: INTERCEPT_VZ,
            fireCool: 0.8 + rng() * 0.6,
            bob: rng() * 6,
            hp: 1
        });
    }

    // one baffle at the next rail mark: gap = which vertical band is open
    /** Places one vent gate (random gap band) at the next rail mark. */
    _spawnBaffle(): void {
        const rng = mulberry32((this._baffleZ | 0) * 31 + this.wave * 97);
        const gapLo = -110 + rng() * 200;                       // gap band bottom
        const gapH = 60 + rng() * 50;                           // gap band height
        this.baffles.push({
            model: makeBaffle((this._baffleZ | 0) + this.wave),
            p: vec3(0, 0, this._baffleZ),
            gapLo: gapLo, gapHi: gapLo + gapH,
            dead: false
        });
        this._baffleZ += BAFFLE_CD[this.canyonDiff];
    }

    // turret plasma: from the wall, released along the RWR-committed aim
    // point (identical rules to tower fire — one learned system)
    /** Releases a wall turret's plasma along the RWR-committed aim. */
    _turretFire(tu: Shooter, ax: number, ay: number): void {
        // only turrets are released through this function, and every turret literal sets `side`
        this.ebolts.push({ p: vec3(tu.p.x - tu.side! * 8, tu.p.y, tu.p.z + 6), tx: ax, ty: ay });
        this.snd.towerGun();
    }

    /** Pays the canyon score (big when all turrets die), records the sub-level and dives out. */
    _exitCanyon(cleared: boolean): void {
        if (cleared && this._turretKills >= this._turretTotal) {
            this.score += 500;
            this._showBanner('CANYON CLEARED', '+' + 500 + '  TURRETS ' + this._turretKills + '/' + this._turretTotal,
                'ONE SUB-LEVEL DOWN');
        } else {
            this.score += 200;
            this._showBanner('CANYON RUN', '+' + 200 + '  TURRETS ' + this._turretKills + '/' + this._turretTotal);
        }
        this.baffles.length = 0;
        this.turrets.length = 0;
        this.drones.length = 0;
        if (cleared) this._subLevelDone('canyon');
        this._startDive();
    }

    // engine voices: the nearest three FIGHTERS (drones/gunships/interceptors)
    // drive the howl pool. Directional: pan = their screen x offset; the
    // pitch bends with closure — an interceptor screaming in climbs to the
    // top of its range. Synced every frame; phases with no fighters fall
    // silent (the pool kills idle voices).
    /** Feeds the nearest three fighters' distance/pan/closure to the engine-howl pool. */
    _syncEngines(_dt: number): void {
        const cam = this.cam;
        const list = [];
        for (const d of this.drones) {
            if (d.dead) continue;
            const rel = d.p.z - cam.z;
            if (rel <= 30 || rel > 1600) continue;
            const dist = Math.hypot(d.p.x - cam.x, d.p.y - cam.y, rel);
            // closure: how fast the range is shrinking (vz is their world
            // velocity; interceptors fly at you, loitering drones barely)
            const closure = -(d.vz || 0);
            list.push({ x: (d.p.x - cam.x) / Math.max(200, rel), dist, closure });
        }
        if (!list.length) { this.snd.engineSync(list); return; }
        list.sort((a, b) => a.dist - b.dist);
        this.snd.engineSync(list.slice(0, 3));
    }

    // ---- the reactor chamber (M5): the run's final phase ----
    // After wave 5's dive the camera drops INTO the Hive: a spherical
    // chamber (drawn as a wireframe cage), the reactor core floating in
    // its center behind a ring of shield pylons. Pylons fire with the RWR
    // (arm window + committed aim); drop all four and the shield falls
    // (core becomes hittable, +SHIELD DOWN); the core takes CORE_HITS
    // hits to die. A heat clock punishes dawdling — the chamber is the
    // Hive's furnace. Killing the core is the WIN.
    /** Enters the reactor chamber: the core, its orbiting weak point and the six-shield-pylon ring. */
    _enterChamber(): void {
        this.gameState = 'REACTOR';
        this.pylons = [];
        this.rocks.length = 0;
        this.drones.length = 0;
        this.ebolts.length = 0;
        this.ping = null;
        this.cam.x = 0; this.cam.y = 0;
        this.reactorT = 0;
        this.heat = 0;
        this._shieldDown = false;
        // the weak point (M6): one spot on the core, revealed by the radar
        // ping — a strobing bracket. Bolts anywhere else bounce off.
        this.coreWeak = {
            a: Math.random() * Math.PI * 2,       // orbit angle on the core
            p: vec3(0, 0, 0),                    // world position (set each frame)
            lit: 0                               // seconds left revealed
        };
        const diff = Math.min(2, Math.floor((this.wave - 5) / 2));
        this.reactorDiff = Math.max(0, diff);
        // the core: parked ahead, slowly orbiting the chamber axis
        this.core = {
            model: makeCore(4242),
            p: vec3(0, 0, this.cam.z + 900),
            hits: 0,
            spin1: 0, spin2: 0
        };
        // pylons: 6 around the core (M7: was 4), staggered in z so they
        // don't overlap — drop them all and the shield falls
        this._pylonTotal = PYLON_COUNT;
        this._pylonKills = 0;
        for (let i = 0; i < PYLON_COUNT; i++) {
            const a = (i / PYLON_COUNT) * Math.PI * 2;
            this.pylons.push({
                model: makeTurret(500 + i * 53),
                p: vec3(Math.cos(a) * 260, Math.sin(a) * 150, this.cam.z + 700 + i * 120),
                side: i % 2 ? 1 : -1,
                fireCool: 1.5 + i * 0.6,
                dying: 0,
                dead: false
            });
        }
        this._showBanner('REACTOR CHAMBER', 'DROP THE PYLONS — KILL THE CORE',
            'PING (P) TO REVEAL THE WEAK POINT — ONLY IT TAKES DAMAGE');
        this.snd.waveChime();
    }

    /** Releases a pylon's plasma along the RWR-committed aim. */
    _pylonFire(pn: Shooter, ax: number, ay: number): void {
        this.ebolts.push({ p: vec3(pn.p.x, pn.p.y, pn.p.z + 6), tx: ax, ty: ay });
        this.snd.towerGun();
    }

    /** Pays the core kill on victory and hands off to the win lap. */
    _exitChamber(won: boolean): void {
        if (won) {
            this.score += CORE_KILL_BONUS;
            this._subLevelDone('reactor');   // the third sub-level
            this._win();
        }
    }

    // the core is down (M6): the victory lap + THE LOOP. The run doesn't
    // end — the Hive rebuilds itself harder. Stats overlay for the lap,
    // then R (or ENTER) pushes straight into the next lap with everything
    // scaled up: wave +1, difficulty recalcs, sub-level flags reset (the
    // extra ship is per-run/lap — earn it again), heat clock warmer.
    /** The WON freeze: the lap stats overlay; the high score is never touched mid-run. */
    _win(): void {
        if (this._won) return;
        this._won = true;
        this.gameState = 'WON';
        this.snd.win();
        this.snd.engineStop();
        this.shake = 1.2;
        // core death bloom
        for (let i = 0; i < 26; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(this.core!.p.x, this.core!.p.y, this.core!.p.z),   // only _exitChamber() calls this, after _enterChamber() set the core (_nextLap() clears both state and core together)
                vx: Math.cos(a) * 90, vy: Math.sin(a) * 90, vz: (Math.random() - 0.5) * 110,
                a: 0, spin: (Math.random() - 0.5) * 10, size: 2 + Math.random() * 3,
                life: 1.6 + Math.random() * 0.8
            });
        }
        this._laps = (this._laps || 0) + 1;
        window.svAnnounce?.(`Hive core down — lap ${this._laps}. Press R for the next lap.`);   // a11y #27
        const stats = [
            'SCORE ' + this.score + (this.score >= this.highScore ? '  — NEW BEST' : ''),
            'DISTANCE ' + Math.round(this.distance / 1000) + ' KM',
            'WAVE ' + this.wave + '   LAP ' + this._laps,
            'SHIELDS ' + this.ships
        ];
        this.add.text(W / 2, 170, 'HIVE CORE DOWN',
            { fontFamily: 'Courier New', fontSize: '44px', color: '#7dffb0' })
            .setOrigin(0.5).setDepth(13);
        this.add.text(W / 2, 225, 'THE HIVE REBUILDS — HARDER',
            { fontFamily: 'Courier New', fontSize: '16px', color: '#ffffff', letterSpacing: 3 })
            .setOrigin(0.5).setDepth(13);
        stats.forEach((s, i): void => {
            this.add.text(W / 2, 290 + i * 24, s,
                { fontFamily: 'Courier New', fontSize: '14px', color: '#7dffb0', letterSpacing: 2 })
                .setOrigin(0.5).setDepth(13);
        });
        this.add.text(W / 2, 420, 'PRESS R FOR THE NEXT LAP',
            { fontFamily: 'Courier New', fontSize: '14px', color: '#ffffff', letterSpacing: 2 })
            .setOrigin(0.5).setDepth(13);
        // the WON screen is MID-RUN (R: the next lap — score, ships, distance
        // all carry), so it never touches the high score: the best is checked
        // exactly once per run, on the end-of-play path (_gameOver)
    }

    // R on the WON screen: NOT a full restart — the next lap. Everything
    // carries (score, ships, distance); difficulty re-derives from the
    // new wave; the sub-level flags reset so the extra ship is earnable
    // again; dive rotation re-runs from a fresh yard/canyon alternation.
    /** R on the WON screen: the next lap — everything carries, difficulty re-derives, the sub-level flags reset. */
    _nextLap(): void {
        this._won = false;
        this._laps = this._laps || 1;
        this.wave += 1;
        this._subLevels = { yard: false, canyon: false, reactor: false };
        this._subShipGiven = false;
        this._lastSurf = null;
        this._shieldDown = false;
        this.core = null;
        this.pylons.length = 0;
        this.bolts.length = 0;
        this.ebolts.length = 0;
        this.debris.length = 0;
        this.gameState = 'FLYING';
        this.railSpeed = 110;
        // wipe the WON overlay texts: they were added raw; destroy all
        // depth-13 texts above the HUD (the banner/hud live at depth 12)
        for (const child of this.children.list.slice()) {
            // every child here is a Text the scene added (setDepth), but the base GameObject type has no depth
            if ((child as DepthChild).depth === 13) child.destroy();
        }
        this._showBanner('LAP ' + (this._laps + 1), 'THE HIVE REBUILDS', 'EVERYTHING IS WORSE NOW');
        this._startDive();
    }

    // tower plasma: released along the RWR-committed aim point
    /** Releases a laser pylon's plasma along the RWR-committed aim. */
    _towerFire(tw: Shooter, ax: number, ay: number): void {
        this.ebolts.push({
            p: vec3(tw.p.x, tw.p.y + TOWER_SCALE * 1.1, tw.p.z + TOWER_SCALE * 0.4),
            tx: ax, ty: ay
        });
        this.snd.towerGun();
    }

    // catapult: spits a drone that scales up as it closes (the PD loitering
    // model's "grow on approach" read, vertical dodge geometry included)
    /** Lobs a scaling drone from a catapult launcher. */
    _catapultFire(tw: Tower): void {
        const cam = this.cam;
        void cam;   // never read in the original either; kept because its initializer reads a property
        this.drones.push({
            model: makeDrone(900 + this.towers.indexOf(tw)),
            p: vec3(tw.p.x, DECK_Y + 30, tw.p.z + TOWER_SCALE * 0.5),
            vx: -Math.sign(tw.p.x || 1) * 40,
            vy: 26,
            vz: -90,
            fireCool: 2.4,
            bob: 0
        });
        this.snd.droneShot();
    }

    // extra shield at score milestones (PB cadence: 5000 / 15000, cap 4)
    /** Grants extra shields at the score milestones (5000/15000, cap 4). */
    _checkExtraShip(): void {
        while (this._extraIdx < EXTRA_SHIP_AT.length &&
               this.score >= EXTRA_SHIP_AT[this._extraIdx] && this.ships < SHIP_CAP) {
            this.ships++;
            this._extraIdx++;
            this._extraGiven++;
            this.snd.extraShip();
            this._showBanner('EXTRA SHIELD', 'SHIELDS: ' + this.ships);
        }
        // keep advancing the index even when capped so a later threshold
        // fires when a ship is lost below the cap
        while (this._extraIdx < EXTRA_SHIP_AT.length && this.score >= EXTRA_SHIP_AT[this._extraIdx]) {
            this._extraIdx++;
        }
    }

    /** Shows the banner + sub line (and an optional one-shot hint), fading on their own clocks. */
    _showBanner(main: string, sub: string, hint?: string): void {
        this.banner.setText(main);
        this.bannerSub.setText(sub);
        this.banner.setAlpha(1); this.bannerSub.setAlpha(1);
        this.tweens.add({
            targets: [this.banner, this.bannerSub], alpha: 0, delay: 2200, duration: 600
        });
        // the hint row: shown during dives (the teaching moment) or when the
        // phase explicitly hands one over; then the rotating per-phase hints
        // take over on the same line.
        if (hint !== undefined) {
            this.hintText.setText(hint);
            this.hintText.setAlpha(1);
            this.tweens.add({ targets: this.hintText, alpha: 0, delay: 3200, duration: 600 });
        }
    }

    // rotating hint: one line per phase, cycling every 5s at 40% alpha —
    // quiet teaching while the fight runs (never blocks the view; it sits
    // under the banner slot)
    /** Cycles the phase's rotating hint line every 5s while the fight runs. */
    _stepHints(dt: number): void {
        const st = this.gameState;
        if (st === 'DIVING' || st === 'DEAD' || st === 'WON') return;
        const list = this._hints[st];
        if (!list) { this.hintText.setAlpha(0); return; }
        this._hintT -= dt;
        if (this._hintT <= 0) {
            this._hintT = 5;
            this._hintIdx = (this._hintIdx + 1) % list.length;
            this.hintText.setText(list[this._hintIdx]);
            this.hintText.setAlpha(0.45);
        }
    }

    // game over: freeze the fight, show the panel, R restarts the run
    /** Freezes the fight, shows the panel and saves the high score (the run's one checkpoint). */
    _gameOver(): void {
        this.gameState = 'DEAD';
        this.snd.gameOver();
        window.svAnnounce?.(`Game over — final score ${this.score}. Press R to restart.`);   // a11y #27
        this.goText = this.add.text(W / 2, 240, 'HIVE DOWN',
            { fontFamily: 'Courier New', fontSize: '52px', color: '#ff4422' })
            .setOrigin(0.5).setDepth(13);
        this.add.text(W / 2, 300, 'FINAL SCORE ' + this.score,
            { fontFamily: 'Courier New', fontSize: '18px', color: '#ffffff' })
            .setOrigin(0.5).setDepth(13);
        this.add.text(W / 2, 340, 'PRESS R TO RESTART',
            { fontFamily: 'Courier New', fontSize: '14px', color: '#7dffb0', letterSpacing: 2 })
            .setOrigin(0.5).setDepth(13);
        if (this.score > this.highScore) this.highScore = this.score;
        saveHighScore('hiveStrikeHighScore', this.highScore);
    }

    // hit the player: a shield breaks — the biggest thump + shake in the
    // game (M8: you must FEEL it), blink invulnerable, respawn at rail center
    /** Breaks a shield: the biggest thump + shake in the game, blink invulnerable, respawn at rail center. */
    _playerHit(): void {
        if (this.invuln > 0 || this.gameState === 'DEAD') return;
        this.ships--;
        this.snd.playerThump();     // the shield-slam verb
        window.svAnnounce?.(`Shield lost — ${Math.max(0, this.ships)} remaining.`);   // a11y #27
        this.shake = 1.0;           // the screen KICKS
        this.hud.warn();
        if (this.ships <= 0) {
            this._gameOver();
        } else {
            this.invuln = 2.5;
            this.cam.x = 0; this.cam.y = 0;
            this.ebolts.length = 0;
        }
    }

    // ---- RWR: the arm window ("mark the shooter, not the shot") ----
    // An enemy that wants to fire first ARMS for RWR_ARM seconds: the aim
    // point is locked at arm start (the shot is committed), the marker
    // strobes on it, and the release helper fires it on schedule. Kill the
    // enemy mid-window and the shot never happens (+interrupt bonus).
    // Arming is blocked while the player is invulnerable (respawn blink) —
    // the RWR never arms at a ghost.
    /** Arms a shooter: locks the committed aim for RWR_ARM seconds and strobes the marker. */
    _rwrArm(e: Shooter, fireFn: FireFn): void {
        const cam = this.cam;
        // every enemy bolt flies at droneBoltSpeed (the flight loop advances
        // them all with it), so the committed aim must be computed for exactly
        // that speed — the old per-shooter rwrSpeed=300 lied about the
        // intercept the shot could actually deliver
        const speed = this.droneBoltSpeed;
        const lead = (e.p.z - cam.z) / speed;
        e.armed = true;
        e.armT = RWR_ARM;
        e.fireFn = fireFn;                 // stored, released on armT expiry
        // committed aim: where the player will be when the bolt lands,
        // under the M7 target-seek off-rail model (full deflection reaches
        // the bound in ~1/STEER_RATE s; partial deflection scales it)
        const k = Math.min(1, lead * STEER_RATE);
        e.aimX = cam.x + (this.controls.sx * STEER_X_MAX - cam.x) * k;
        e.aimY = cam.y + (this.controls.sy * STEER_Y_MAX - cam.y) * k;
        this.snd.rwrArm();
    }


    /** Ages an armed window; on expiry releases the committed shot. True while armed. */
    _rwrStep(e: Shooter, dt: number): boolean {
        if (!e.armed) return false;
        // armed shooters always carry armT: _rwrArm(), the only writer of `armed`, sets it
        (e as ArmedShooter).armT -= dt;
        if ((e as ArmedShooter).armT <= 0) {   // as above
            e.armed = false;
            // same invariant: fireFn and the aim point are written together with `armed`
            e.fireFn!.call(this, e, e.aimX!, e.aimY!);   // committed release
            e.fireFn = null;
        }
        return true;   // caller: armed (skip normal cooldown ticking)
    }

    // interrupt: the RWR's payoff — you killed an armed shooter inside its
    // window, so its committed shot never flies. Bonus + sound + a bright
    // marker flash (the "save" verb).
    /** Pays the interrupt bonus for a shooter killed inside its window. */
    _rwrInterrupt(e: Shooter): void {
        e.armed = false;
        e.fireFn = null;       // the stored release dies with it
        this.score += RWR_INTERRUPT;
        this.snd.interruptKill();
    }

    /** Spawns one belt rock ahead, off to the sides of the corridor (seeded). */
    _spawnRock(initial = false): void {
        const rng = this._rng;
        // rocks spawn ahead (far Z), off to the sides of the corridor
        const side = rng() < 0.5 ? -1 : 1;
        const r = 18 + rng() * 60;
        this.rocks.push({
            model: makeRock(Math.floor(rng() * 1e9)),
            x: side * (90 + rng() * 260) + (rng() - 0.5) * 60,
            y: (rng() - 0.5) * 240,
            z: initial ? 200 + rng() * 1600 : FOG + rng() * 200,
            r: r,
            spin: (rng() - 0.5) * 0.6,
            spinA: rng() * Math.PI * 2,
            drift: (rng() - 0.5) * 8
        });
    }

    /** The Phaser frame: measures dt/fps, then runs the sim step and the render. */
    override update(time: number, delta: number): void {
        const simT0 = performance.now();
        const dt = Math.min(delta / 1000, 0.05);
        const t = time / 1000;
        this._lastDt = dt;
        // the HUD's FPS readout (the field was read with `|| 0` but never
        // assigned — a dead display)
        this._fps = Math.round(this.game.loop.actualFps);
        try {
            this._step(dt, t);
            this._render(t);
        } catch (err) {
            console.error('update() failed:', err);
            fatal(errorMessage(err));
        }
        if (PERF_ON) perfFrame(performance.now(), performance.now() - simT0);
    }

    /** The whole simulation: the phase branches (dive/reactor/canyon/surface/space), shared flight, bolts, collisions, waves, the ping and the hints. */
    _step(dt: number, t: number): void {
        const c = this.controls.update(dt);
        const sx = c.sx, sy = c.sy;

        // game-over: R restarts the whole run (fresh wave 1)
        if (this.gameState === 'DEAD') {
            if (c.restartQueued) this._restart();
            this.hud.draw(t, this._lastDt || 0.016, sx, sy, this.reticleLag);
            return;
        }

        // WIN freeze: R starts the NEXT LAP (the Hive rebuilds harder)
        if (this.gameState === 'WON') {
            if (c.restartQueued) this._nextLap();
            this.hud.draw(t, this._lastDt || 0.016, sx, sy, this.reticleLag);
            return;
        }

        // ---- the dive: pure flight, no combat. Speed ramps to DIVE_SPEED,
        // the lens punches in (focal 700 -> DIVE_FOCAL), stars streak into
        // warp lines, the belt goes silent (no rocks spawn, none collide).
        if (this.gameState === 'DIVING') {
            this.diveT -= dt;
            const ph = Math.max(0, Math.min(1, 1 - this.diveT / DIVE_TIME));   // 0..1 progress
            // ease in fast, ease out at the far end (throat swallows you,
            // then spits you into the next engagement)
            const w = ph < 0.75 ? ph / 0.75 : 1 - (ph - 0.75) / 0.25;
            this.warp = Math.max(0, Math.min(1, w));
            const ramp = ph < 0.75 ? (0.55 + ph / 0.75 * 0.45) : 1;
            this.railSpeed += (DIVE_SPEED * ramp - this.railSpeed) * Math.min(1, dt * 3);
            this.cam.focal += (DIVE_FOCAL - this.cam.focal) * Math.min(1, dt * 3);
            this.cam.z += this.railSpeed * dt;
            this.distance += this.railSpeed * dt;
            // steer stays live (small sliver) — the throat has walls to feel
            this._stepOffRail(sx, sy, dt, 0.6);
            this.cam.yaw = -sx * 0.17; this.cam.pitch = sy * 0.11; this.cam.bank = sx * 0.22;
            // reticle tracks steer through the dive (aiming never sleeps)
            const M = 60;
            this.reticle.x = Math.max(M, Math.min(W - M, W / 2 + sx * (W / 2 - M)));
            this.reticle.y = Math.max(M, Math.min(H - M, H / 2 - sy * (H / 2 - M)));
            this.reticleLag.x += (this.reticle.x - this.reticleLag.x) * Math.min(1, dt * 14);
            this.reticleLag.y += (this.reticle.y - this.reticleLag.y) * Math.min(1, dt * 14);
            // decay debris + shake so nothing pops when the next wave lands
            if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 1.4);
            for (const s of this.debris) { s.life -= dt; }
            this.debris = this.debris.filter(s => s.life > 0);
            // barrels recharge through the dive too (the cannon never sleeps)
            this._stepBarrels(dt);
            if (this.diveT <= 0) {
                // exit: restore cruise, restore the lens. M3/M4: a dive with
                // a surface phase queued lands there; otherwise next space wave.
                this.gameState = 'FLYING';
                this.warp = 0;
                this.cam.focal = 700;
                this.railSpeed = 110;
                if (this._divePhase === 'yard') {
                    this.railSpeed = SURF_RAIL_SPEED;
                    this._enterYard();
                } else if (this._divePhase === 'canyon') {
                    this.railSpeed = CANYON_SPEED;
                    this._enterCanyon();
                } else if (this._divePhase === 'reactor') {
                    this.railSpeed = REACTOR_SPEED;
                    this._enterChamber();
                } else {
                    this._startWave(this.wave + 1);
                }
            }
            this.hiveSpin += dt * 0.05;
            this.updateUI();
            return;
        }

        // ---- the reactor chamber (M5): the final phase. Slow cruise, wide
        // steer, pylons ring the core and fire with the RWR; drop them all
        // and the shield falls; the naked core takes CORE_HITS hits. A heat
        // clock runs the whole time — the chamber is the Hive's furnace.
        if (this.gameState === 'REACTOR') {
            this.reactorT += dt;
            this.cam.z += this.railSpeed * dt;
            this.distance += this.railSpeed * dt;
            this._stepOffRail(sx, sy, dt);
            // the chamber is a sphere ~±300m: soft clamp at its skin
            const rr = Math.hypot(this.cam.x, this.cam.y);
            if (rr > 300) { this.cam.x *= 300 / rr; this.cam.y *= 300 / rr; }

            // ---- pylons: fire when in range; despawn behind ----
            for (const pn of this.pylons) {
                if (pn.dead) continue;
                if (pn.dying > 0) continue;              // cooking off: silent
                const rel = pn.p.z - this.cam.z;
                if (rel < -80) { pn.dead = true; continue; }
                pn.fireCool -= dt;
                if (pn.armed) { this._rwrStep(pn, dt); continue; }
                if (rel > 240 && rel < 1700 && pn.fireCool <= 0) {
                    this._rwrArm(pn, (pp, ax, ay) => this._pylonFire(pp, ax, ay));
                    pn.fireCool = PYLON_CD[this.reactorDiff] + Math.random() * 0.5;
                }
            }
            this.pylons = this.pylons.filter(pn => !pn.dead);

            // ---- the core: orbits the chamber axis, spins on two axes ----
            // REACTOR state only: _enterChamber() sets the state and the core in one call (_nextLap() clears both together)
            const c = this.core!;
            c.spin1 += dt * 0.7; c.spin2 += dt * 1.1;
            c.p.x = Math.cos(this.reactorT * 0.25) * 120;
            c.p.y = Math.sin(this.reactorT * 0.25) * 60;
            c.p.z = this.cam.z + 900;

            // ---- the weak point: rides the core's equator, orbiting slowly ----
            // PING reveals it for WEAK_T seconds (a bright strobing bracket);
            // between pings you're shooting blind — bolts bounce off the shell
            const wk = this.coreWeak;
            wk.a += dt * 1.2;
            wk.p.x = c.p.x + Math.cos(wk.a) * CORE_R;
            wk.p.y = c.p.y + Math.sin(wk.a) * CORE_R;
            wk.p.z = c.p.z;
            if (wk.lit > 0) wk.lit -= dt;

            // ---- shield down when the last pylon drops ----
            if (this._pylonKills >= this._pylonTotal && this.pylons.length === 0 && !this._shieldDown) {
                this._shieldDown = true;
                this.score += 500;
                this.snd.shieldDown();
                this.shake = Math.max(this.shake, 0.8);
                this._showBanner('SHIELD DOWN', '+500  KILL THE CORE');
            }

            // ---- the heat clock: the chamber cooks a slow player ----
            // same chamber invariant as `c` above
            if (!this._shieldDown || this.core!.hits < CORE_HITS) {
                this.heat += HEAT_RATE[this.reactorDiff] * dt * 0.5;
                // pylons alive add pressure: the shield radiates
                if (this.pylons.length > 0) this.heat += dt * 0.8;
                if (this.heat >= HEAT_MAX) {
                    this.heat = 0;
                    this._playerHit();      // the chamber bites
                }
            }

            // ---- core death -> WIN ----
            if (c.hits >= CORE_HITS) this._exitChamber(true);
        } else if (this.gameState === 'CANYON') {
            this.canyonT += dt;
            this.cam.z += this.railSpeed * dt;
            this.distance += this.railSpeed * dt;
            this._stepOffRail(sx, sy, dt);
            // the trench boxes you in (walls, floor, ceiling) — but the
            // off-rail range widened (M7): within the trench you can use
            // the full width the walls allow
            if (this.cam.x > CANYON_HALF_W - 30) this.cam.x = CANYON_HALF_W - 30;
            if (this.cam.x < -(CANYON_HALF_W - 30)) this.cam.x = -(CANYON_HALF_W - 30);
            if (this.cam.y > CANYON_TOP - 30) this.cam.y = CANYON_TOP - 30;
            if (this.cam.y < CANYON_FLOOR + 30) this.cam.y = CANYON_FLOOR + 30;

            // ---- gates + hazards: cross clean, clip otherwise ----
            for (const bf of this.baffles) {
                if (bf.dead) continue;
                const rel = bf.p.z - this.cam.z;
                if (rel < -BAFFLE_R) { bf.dead = true; continue; }   // passed clean
                if (rel < BAFFLE_R) {
                    if (bf.kind) {
                        // ---- hazard geometry (M6): soft-block + scrape ----
                        // spikes: roof + floor bands — be BETWEEN them
                        // fence: vertical rails — be in the slot
                        // pinch: walls in — be inside the pinch width
                        let clean: boolean;
                        if (bf.kind === 'spikes') {
                            clean = this.cam.y > bf.hzLo + 26 && this.cam.y < bf.hzHi - 26;
                        } else if (bf.kind === 'fence') {
                            clean = Math.abs(this.cam.x - bf.slotX) < 70;
                        } else {
                            clean = Math.abs(this.cam.x) < bf.pinchX - 40;
                        }
                        if (clean) {
                            this.score += 25;
                            bf.dead = true;
                            this.snd.baffleScrape();
                        } else if (this.invuln <= 0) {
                            bf.dead = true;
                            this.snd.baffleScrape();
                            this._playerHit();
                        } else {
                            bf.dead = true;   // invulnerable crossing: free pass
                        }
                        continue;
                    }
                    // ---- vent gate: gap band = the open window ----
                    if (this.cam.y > bf.gapLo + 10 && this.cam.y < bf.gapHi - 10) {
                        // slid the gate — small live bonus per gate
                        this.score += 25;
                        bf.dead = true;
                        this.snd.baffleScrape();
                    } else if (this.invuln <= 0) {
                        // clipped the gate: scrape + damage, same package as
                        // a plasma hit but with the canyon's own verb
                        bf.dead = true;
                        this.snd.baffleScrape();
                        this._playerHit();
                    } else {
                        bf.dead = true;   // invulnerable crossing: free pass
                    }
                }
            }
            this.baffles = this.baffles.filter(bf => !bf.dead);

            // ---- turrets: fire when in range; despawn behind ----
            for (const tu of this.turrets) {
                if (tu.dead) continue;
                if (tu.dying > 0) continue;              // cooking off: silent
                const rel = tu.p.z - this.cam.z;
                if (rel < -80) { tu.dead = true; continue; }
                tu.fireCool -= dt;
                // RWR: wall guns arm before firing (same marker, same window)
                if (tu.armed) { this._rwrStep(tu, dt); continue; }
                if (rel > 240 && rel < 1600 && tu.fireCool <= 0) {
                    this._rwrArm(tu, (tt, ax, ay) => this._turretFire(tt, ax, ay));
                    tu.fireCool = TURRET_CD[this.canyonDiff] + Math.random() * 0.5;
                }
            }
            this.turrets = this.turrets.filter(tu => !tu.dead);

            // ---- proximity beeper: walls + nearest baffle drive urgency ----
            const wallU = 1 - Math.min(1, (CANYON_HALF_W - 30 - Math.abs(this.cam.x)) / PROX_MAX);
            const bafRel = this.baffles.length ? this.baffles[0].p.z - this.cam.z : 9999;
            const bafU = Math.max(0, 1 - bafRel / 900);
            const urgency = Math.max(wallU, bafU);
            this._proxT += dt * (0.6 + urgency * 3.6);   // beeps accelerate
            if (this._proxT > 1) {
                this._proxT = 0;
                this.snd.proxBeep(urgency);
            }

            // ---- interceptors: spawn at fixed rail marks, fly AT you ----
            if (this._interceptZ < this.cam.z + CANYON_LEN - 400) {
                this._spawnInterceptor();
                this._interceptZ += INTERCEPT_EVERY;
            }

            // canyon exit: turrets all down (player-shot) or length spent
            if (this.turrets.length === 0 && this._turretKills >= this._turretTotal) this._exitCanyon(true);
            else if (this.turrets.length === 0 || this.canyonT >= this.canyonMax) this._exitCanyon(false);
        } else if (this.gameState === 'SURFACE') {
            this.yardT += dt;
            this.gridPhase += dt * SURF_RAIL_SPEED;
            // rail + steer (slightly heavier over the deck — the ground
            // effect: you feel lower, so the stick feels a touch slower)
            this.cam.z += this.railSpeed * dt;
            this.distance += this.railSpeed * dt;
            this._stepOffRail(sx, sy, dt);
            // deck clamp: the hull is 40m below the lens — never steer
            // through it (the ground exists on the surface phase)
            if (this.cam.y < DECK_Y + 40) this.cam.y = DECK_Y + 40;

            // ---- towers + deck turrets: fire when in range; stream chunks ----
            this.catCool -= dt;
            for (const tw of this.towers) {
                if (tw.dead) continue;
                if (tw.weakLit > 0) tw.weakLit -= dt;   // the ping mark fades
                if (tw.dying > 0) continue;              // cooking off: silent
                const rel = tw.p.z - this.cam.z;
                if (rel < -80) { tw.dead = true; continue; }   // passed: gone
                tw.fireCool -= dt;
                // RWR: laser pylons arm before firing; the release carries
                // the committed aim. Catapults stay instant (they lob a
                // drone, not a shot — the RWR marks shooters, not launches)
                if (tw.armed) { this._rwrStep(tw, dt); continue; }
                if (rel > 240 && rel < 1500 && tw.fireCool <= 0) {
                    if (tw.kind === 'laser') {
                        this._rwrArm(tw, (tt, ax, ay) => this._towerFire(tt, ax, ay));
                        tw.fireCool = TOWER_GUN_CD[this.yardDiff] + Math.random() * 0.5;
                    } else if (this.catCool <= 0) {
                        this._catapultFire(tw);
                        tw.fireCool = CATAPULT_DRONE_CD[this.yardDiff];
                        this.catCool = 1.2;
                    } else {
                        tw.fireCool = 0.4;
                    }
                }
            }
            this.towers = this.towers.filter(tw => !tw.dead);
            // deck turrets (the wall-gun model, surface-mounted): same RWR
            for (const tu of this.turrets) {
                if (tu.dead) continue;
                if (tu.dying > 0) continue;              // cooking off: silent
                const rel = tu.p.z - this.cam.z;
                if (rel < -80) { tu.dead = true; continue; }
                tu.fireCool -= dt;
                if (tu.armed) { this._rwrStep(tu, dt); continue; }
                if (rel > 240 && rel < 1600 && tu.fireCool <= 0) {
                    this._rwrArm(tu, (tt, ax, ay) => this._turretFire(tt, ax, ay));
                    tu.fireCool = TURRET_CD[this.yardDiff] + Math.random() * 0.5;
                }
            }
            this.turrets = this.turrets.filter(tu => !tu.dead);
            // terrain streaming: the hull repeats — spawn the next chunk as
            // the rail eats the last one (the yard is endless by design)
            if (this._chunkZ < this.cam.z + 2600) this._spawnYardChunk();
            // exit check: the ONLY way out is the quota — all launchers dead
            // (launchers never despawn-pass into the kill count: only shots
            // fill it. The hull keeps making more of everything else forever.)
            if (this._launcherKills >= this._launcherTotal) this._exitYard(true);
            // drones in the yard: the same weave/clamp/fire loop handles them
        } else if ((this.gameState as GameState) !== 'DIVING') {   // the SURFACE branch may just have called _exitYard(): 'DIVING' is live here
            // ---- space flight (M0/M1/M2 unchanged; the view angles live in
            // the shared flight block below) ----
            const spoolTarget = 0.55 + Math.hypot(sx, sy) * 0.25;
            this.railSpeed += (110 * spoolTarget - this.railSpeed) * Math.min(1, dt * 2);
            this.cam.z += this.railSpeed * dt;
            this.distance += this.railSpeed * dt;
            this._stepOffRail(sx, sy, dt);
        }

        // ---- shared flight (every non-DIVING state): reticle, yaw/pitch/bank,
        // shake, invuln, barrels. ONE copy — the phase branches above used to
        // repeat all of it, so invuln decayed up to 3x per frame and the
        // barrels recharged twice in REACTOR/CANYON/SURFACE.
        const M = 60;
        this.reticle.x = Math.max(M, Math.min(W - M, W / 2 + sx * (W / 2 - M)));
        this.reticle.y = Math.max(M, Math.min(H - M, H / 2 - sy * (H / 2 - M)));
        this.reticleLag.x += (this.reticle.x - this.reticleLag.x) * Math.min(1, dt * 14);
        this.reticleLag.y += (this.reticle.y - this.reticleLag.y) * Math.min(1, dt * 14);
        this.cam.yaw = -sx * 0.17;
        this.cam.pitch = sy * 0.11;
        this.cam.bank = sx * 0.22;
        if (this.shake > 0) {
            this.shake = Math.max(0, this.shake - dt * 1.4);
            const s = this.shake * this.shake;
            this.cam.yaw += (Math.random() - 0.5) * 0.06 * s;
            this.cam.pitch += (Math.random() - 0.5) * 0.06 * s;
        }
        // invulnerability blink after a respawn — one decay per frame
        if (this.invuln > 0) this.invuln -= dt;

        // the cannon's barrels recharge every non-DIVING frame (DIVING steps
        // them itself)
        this._stepBarrels(dt);

        // ---- rocks: stream, then collide with bolts (space only — the hull
        // yard swaps them for towers) ----
        if (this.gameState === 'FLYING') {
            for (const rk of this.rocks) {
                rk.spinA += rk.spin * dt;
                rk.y += rk.drift * dt;
            }
            this.rocks = this.rocks.filter(rk => rk.z > this.cam.z - 60);   // passed BEHIND the lens: culled (the old `-this.cam.z` test could never fire — it starved the belt once the first seven rocks scrolled past)
            this._spawnT -= dt;
            if (this.rocks.length < 7 && this._spawnT <= 0) {
                this._spawnRock(false);
                this._spawnT = 0.3;
            }
        }

        // ---- hostile drones: weave, close in, fire plasma down the rail ----
        // (runs in space AND on the hull — catapult drones on the surface)
        this.droneCool -= dt;
        for (const d of this.drones) {
            const surf = this.gameState === 'SURFACE';
            d.bob += dt * 2.2;
            d.p.x += d.vx * dt;
            d.p.y += d.vy * dt + Math.sin(d.bob) * 14 * dt;
            d.p.z += d.vz * dt;
            // weave bounds: stay inside the aimable volume (the screen at
            // engagement range — tightened from ±300/±180 after playtest).
            // M7: widened to match the wider off-rail steer range so drones
            // cover the whole fight volume the player can dodge in.
            // Flip only when heading OUT, so spawns outside the bound glide
            // in instead of jittering on the boundary. On the hull the
            // vertical band shifts up: the deck is below, so catapult drones
            // climb from DECK_Y into the fight instead of bouncing under it.
            if ((d.p.x > 300 && d.vx > 0) || (d.p.x < -300 && d.vx < 0)) d.vx = -d.vx;
            const yLo = surf ? -30 : -190, yHi = surf ? 240 : 190;
            if ((d.p.y > yHi && d.vy > 0) || (d.p.y < yLo && d.vy < 0)) d.vy = -d.vy;
            // hard clamp for anything still outside (spawn positions)
            if (d.p.x < -300) d.p.x = -300; else if (d.p.x > 300) d.p.x = 300;
            if (d.p.y < yLo) d.p.y = yLo; else if (d.p.y > yHi) d.p.y = yHi;
            // never fall too far behind; hold engagement range — EXCEPT the
            // interceptors: they fly THROUGH you (head-on), dying behind
            if (d.kind !== 'interceptor') {
                if (d.p.z < this.cam.z + 140) d.p.z = this.cam.z + 140;
                else if (d.p.z > this.cam.z + 1600) d.p.z = this.cam.z + 1600;
            } else if (d.p.z < this.cam.z - 100) {
                d.dead = true;   // screamed past: gone
            }
            // fire when roughly ahead and cooled down — but the RWR comes
            // first: the drone ARMS (marker + locked aim) and only releases
            // RWR_ARM later. Kill it mid-window and the shot never fires.
            d.fireCool -= dt;
            if (!d.armed && d.fireCool <= 0 && this.droneCool <= 0 && d.p.z > this.cam.z + 240) {
                this._rwrArm(d, (dd, ax, ay) => this._droneFire(dd, ax, ay));
                d.fireCool = 1.6 + Math.random() * 1.4 - Math.min(0.8, this.wave * 0.08);
                this.droneCool = 0.55;
            }
            this._rwrStep(d, dt);
        }

        // ---- player bolts: fly, collide with rocks and drones ----
        // M7 cannon: each press fires ONE barrel — whichever barrel is
        // recharged fires next (alternating when both are ready: two quick
        // shots, one from each barrel, then each recharges on its own clock).
        if (this.controls.fireQueued && this.boltCool <= 0) {
            const b0 = this.barrel[0] <= 0, b1 = this.barrel[1] <= 0;
            if (b0 || b1) {
                this._fire(b0 && (this.nextBarrel === 0 || !b1) ? 0 : 1);
            }
        }
        for (const b of this.bolts) {
            b.prev = { x: b.p.x, y: b.p.y, z: b.p.z };   // swept-collision tail
            b.p.x += b.dir.x * b.v * dt;
            b.p.y += b.dir.y * b.v * dt;
            b.p.z += b.dir.z * b.v * dt;
        }
        // ---- M8: cook-offs age out — the beat between hit and blast ----
        for (const tw of this.towers) {
            if (tw.dying > 0) { tw.dying -= dt; if (tw.dying <= 0) this._towerExplode(tw); }
        }
        for (const tu of this.turrets) {
            if (tu.dying > 0) { tu.dying -= dt; if (tu.dying <= 0) this._turretExplode(tu); }
        }
        for (const pn of this.pylons) {
            if (pn.dying > 0) { pn.dying -= dt; if (pn.dying <= 0) this._pylonExplode(pn); }
        }
        for (const f of this.flashes) f.t += dt;
        this.flashes = this.flashes.filter(f => f.t < 0.45);

        this._collideBolts();
        this.bolts = this.bolts.filter(b => b.p.z < this.cam.z + 1600);

        // ---- enemy plasma: fly at the player, collide with the cockpit ----
        for (const eb of this.ebolts) {
            eb.p.x += (eb.tx - eb.p.x) * Math.min(1, dt * 2.2);
            eb.p.y += (eb.ty - eb.p.y) * Math.min(1, dt * 2.2);
            eb.p.z -= this.droneBoltSpeed * dt;
            // hit test: slim fighter profile (playtest fix: 26x20 was wider
            // than the cockpit graphic — a seen dodge wasn't a made dodge)
            if (this.invuln <= 0 && eb.p.z < this.cam.z + 30 &&
                Math.abs(eb.p.x - this.cam.x) < PLAYER_HITBOX.x && Math.abs(eb.p.y - this.cam.y) < PLAYER_HITBOX.y) {
                eb.dead = true;
                this._playerHit();
            }
        }
        this.ebolts = this.ebolts.filter(eb => !eb.dead && eb.p.z > this.cam.z - 40);

        // ---- debris: shatter shards tumble and fade ----
        for (const s of this.debris) {
            s.p.x += s.vx * dt;
            s.p.y += s.vy * dt;
            s.p.z += s.vz * dt;
            s.a += s.spin * dt;
            s.life -= dt;
        }
        this.debris = this.debris.filter(s => s.life > 0 && s.p.z > this.cam.z - 40);

        // ---- wave advance: all drones down -> bonus, then the dive ----
        // (space waves only — the yard ends by towers-cleared/length)
        if (this.drones.length === 0 && this.gameState === 'FLYING') {
            this.score += WAVE_CLEAR_BONUS;
            this._checkExtraShip();
            this._startDive();
        }

        // extra-ship milestones fire the moment the score crosses them
        this._checkExtraShip();

        // ---- ping: edge-triggered sensor sweep ----
        if (this.controls.pingQueued) this._tryPing();
        if (this.ping) {
            this.ping.r += PING_SPEED * dt;
            if (this.ping.r > PING_MAXR) { this.ping = null; }
            else {
                for (const d of this.drones) {
                    if (!d.flared && Math.abs(d.p.z - this.cam.z) < this.ping.r) {
                        d.flared = true; d.flareT = FLARE_TIME;
                    }
                }
                // on the hull (M8): the sweep lights every tower's WEAK
                // SPOT — the armor read. Towers are invulnerable except
                // there, so the ping is the yard's key.
                if (this.gameState === 'SURFACE') {
                    for (const tw of this.towers) {
                        if (tw.dead || tw.dying > 0 || !tw.weak) continue;
                        if (Math.abs(tw.p.z - this.cam.z) < this.ping.r && tw.weakLit <= 0) {
                            tw.weakLit = TOWER_WEAK_T;
                        }
                    }
                }
                // in the chamber: the sweep passing the core reveals the weak
                // point — the M6 read ("use your radar ping!")
                if (this.gameState === 'REACTOR' && this.core) {
                    const cRel = Math.abs(this.core.p.z - this.cam.z);
                    if (cRel < this.ping.r && this.coreWeak.lit <= 0) {
                        this.coreWeak.lit = WEAK_T;
                        this.snd.rwrArm();   // the reveal chirp
                        this._showBanner('WEAK POINT', 'SHOOT THE STROBING BRACKET');
                    }
                }
            }
        }
        for (const d of this.drones) {
            // flareT is absent until the first ping writes FLARE_TIME; `> 0` reads absence as false
            if ((d as FlaredDrone).flareT > 0) (d as FlaredDrone).flareT -= dt;   // as above
        }
        if (this.pingCd > 0) this.pingCd -= dt;

        // hive slow rotation (set dressing on the horizon)
        this.hiveSpin += dt * 0.05;

        // enemy engine voices: the TIE howl follows the nearest fighters
        this._syncEngines(dt);

        // rotating phase hints (the quiet teacher under the banner)
        this._stepHints(dt);

        this.updateUI();
    }

    // the cannon (M7 rework): shots rise from CENTER BOTTOM — the cockpit's
    // chin, where the gun actually sits — and the whole camera THUMPS: a
    // short screen shake + the low body-felt punch (the shot's weight).
    // Ray math unchanged: the reticle is a screen point, so the world ray
    // through it is the inverse camera rotation applied to the screen
    // direction (playtest fix — the old code ignored yaw/pitch).
    // Each barrel recharges separately (BARREL_CD): two quick shots are
    // always available, the third must wait.
    /** Fires the next ready barrel down the reticle's world ray, with the thump package. */
    _fire(barrelIdx: number): void {
        const cam = this.cam;
        const side = barrelIdx === 0 ? -1 : 1;   // twin barrels, L and R of center
        const off = side * 3.2;
        // screen dir -> view dir: x = (px - cx)/focal, y = (cy - py)/focal, z = 1
        const vx = (this.reticleLag.x - W / 2) / cam.focal;
        const vy = (H / 2 - this.reticleLag.y) / cam.focal;
        // un-rotate: view = R_yaw * R_pitch * world => world = R_pitch^-1 * R_yaw^-1 * view
        const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
        const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
        // yaw inverse: x' = cy*x - sy*z ; z' = sy*x + cy*z  (rotation transpose)
        const x1 = cy * vx - sy * 1;
        const z1 = sy * vx + cy * 1;
        // pitch inverse: y' = cp*y + sp*z ; z' = -sp*y + cp*z
        const y1 = cp * vy + sp * z1;
        const z2 = -sp * vy + cp * z1;
        // muzzle: CENTER BOTTOM — below the cockpit, chin gun. The bolt
        // flies the exact reticle ray, so aim stays true.
        const p = vec3(cam.x + off + x1 * 8, cam.y - 2.6 + y1 * 8, cam.z + z2 * 8);
        this.bolts.push({
            p, dir: vec3(x1, y1, z2), v: BOLT_V,
            prox: true          // M8: proximity-charge bolt
        });
        // the barrel starts recharging NOW (its own clock)
        this.barrel[barrelIdx] = BARREL_CD;
        this.nextBarrel = 1 - barrelIdx;
        this.boltCool = 0.12;   // small gap between the twin shots
        // the THUMP package: screen shake + the low punch
        this.shake = Math.max(this.shake, 0.30);
        this.snd.thump();
        this.hud.warn();   // caution lamp flickers with each shot (gun flash cue)
    }

    // per-barrel recharge step (called every frame the cannon isn't frozen)
    /** Ages the twin barrels' recharge clocks and mirrors them to the HUD meters. */
    _stepBarrels(dt: number): void {
        if (this.boltCool > 0) this.boltCool -= dt;
        for (let i = 0; i < 2; i++) {
            if (this.barrel[i] > 0) this.barrel[i] = Math.max(0, this.barrel[i] - dt);
        }
        // HUD charge meters mirror the barrels
        if (this.hud) {
            this.hud.barrelA = 1 - this.barrel[0] / BARREL_CD;
            this.hud.barrelB = 1 - this.barrel[1] / BARREL_CD;
        }
    }

    // off-rail steer (M7): the player may fly further from the rail center —
    // a wider world to dodge in. The camera SEEKS the steer-commanded offset
    // instead of the old damped drift (which capped at a ~12m equilibrium no
    // matter how long you held the stick — the rail was a rubber band).
    // Target-seek: full deflection reaches STEER_*_MAX in ~1.1s, releasing
    // the stick springs you back to the rail center at the same rate.
    // `scale` throttles authority (the dive's throat).
    /** Seeks the steer-commanded camera offset (`scale` throttles authority in the dive). */
    _stepOffRail(sx: number, sy: number, dt: number, scale = 1): void {
        const k = Math.min(1, dt * STEER_RATE * scale);
        this.cam.x += (sx * STEER_X_MAX * scale - this.cam.x) * k;
        this.cam.y += (sy * STEER_Y_MAX * scale - this.cam.y) * k;
        this._clampOffRail();
    }

    // off-rail hard bounds (the clamp the seek integrator also enforces;
    // phase geometry applies its own clamps AFTER this one)
    /** Hard bounds on the off-rail offset. */
    _clampOffRail(): void {
        if (this.cam.x > STEER_X_MAX) this.cam.x = STEER_X_MAX;
        else if (this.cam.x < -STEER_X_MAX) this.cam.x = -STEER_X_MAX;
        if (this.cam.y > STEER_Y_MAX) this.cam.y = STEER_Y_MAX;
        else if (this.cam.y < -STEER_Y_MAX) this.cam.y = -STEER_Y_MAX;
    }

    // drone plasma: released along the RWR-committed aim point (locked at
    // arm start — what the marker promised is what flies)
    /** Releases a drone's plasma along the RWR-committed aim. */
    _droneFire(d: Shooter, ax: number, ay: number): void {
        this.ebolts.push({ p: vec3(d.p.x, d.p.y, d.p.z - 4), tx: ax, ty: ay });
        this.snd.droneShot();
    }

    // drone death (shared by direct hits and proximity-charge splash): pop
    // with debris, pay the score, interrupt any armed window
    /** Drone death (direct or proximity splash): debris pop, score, and an armed window dies with it. */
    _droneKill(d: Drone): void {
        if (d.dead) return;
        d.dead = true;
        this.score += d.kind === 'gunship' ? 400 : 200;
        if (d.armed) this._rwrInterrupt(d);   // killed mid-window: +save
        this.snd.boom(d.kind === 'gunship' ? 1.4 : 1);
        this.shake = Math.max(this.shake, d.kind === 'gunship' ? 0.5 : 0.35);
        for (let i = 0; i < 10; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(d.p.x, d.p.y, d.p.z),
                vx: Math.cos(a) * 60, vy: Math.sin(a) * 60, vz: (Math.random() - 0.5) * 80,
                a: 0, spin: (Math.random() - 0.5) * 8, size: 2 + Math.random() * 2.5,
                life: 1.1 + Math.random() * 0.5
            });
        }
    }

    // ---- M8: the armor rules ----
    // A tower's weak spot: one circular point on its face (world-space).
    // Towers without a weak (test-crafted) fall back to a center point.
    /** A tower's weak-spot world point (center fallback for test-crafted towers). */
    _towerWeakP(tw: Tower): Vec3 {
        if (!tw.weak) return { x: tw.p.x, y: tw.p.y + TOWER_SCALE * 0.6, z: tw.p.z };
        return { x: tw.p.x + tw.weak.ox, y: tw.p.y + tw.weak.oy, z: tw.p.z };
    }

    // a weak-spot hit: the tower COOKS OFF — a beat of flicker, then the
    // blast (same read as the cannons: hit, breath, explosion)
    /** A weak-spot hit: the tower cooks off after DEATH_DELAY. */
    _towerHitWeak(tw: Tower): void {
        if (tw.dead || tw.dying > 0) return;
        tw.dying = DEATH_DELAY;
        tw.armed = false;          // a dying tower never releases its shot
        this.snd.hit(0.6);
        this.shake = Math.max(this.shake, 0.2);
        for (let i = 0; i < 5; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(tw.p.x + tw.weak.ox, tw.p.y + tw.weak.oy, tw.p.z),
                vx: Math.cos(a) * 35, vy: Math.sin(a) * 35, vz: (Math.random() - 0.5) * 40,
                a: 0, spin: (Math.random() - 0.5) * 8, size: 1.5 + Math.random() * 1.5,
                life: 0.5 + Math.random() * 0.3
            });
        }
    }

    // the tower blast (after the beat): score, banner, boom, flash ring
    /** The tower blast: score (launchers pay extra + banner), boom, flash ring and debris. */
    _towerExplode(tw: Tower): void {
        if (tw.dead) return;
        tw.dead = true;
        this._towerKills++;
        this.score += 300;
        if (tw.launcher) {
            // the quota target: launchers pay extra + a banner read
            this._launcherKills++;
            this.score += 100;
            this._showBanner('LAUNCHER DOWN', this._launcherKills + '/' + this._launcherTotal + '  +' + 400);
        }
        if (tw.armed) this._rwrInterrupt(tw);
        this.snd.towerBoom();
        this.shake = Math.max(this.shake, 0.5);
        this._flash(tw.p.x, tw.p.y + TOWER_SCALE * 0.8, tw.p.z, 1.2);
        for (let i = 0; i < 14; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(tw.p.x, tw.p.y + TOWER_SCALE * 0.8, tw.p.z),
                vx: Math.cos(a) * 55, vy: Math.sin(a) * 55 + 30, vz: (Math.random() - 0.5) * 70,
                a: 0, spin: (Math.random() - 0.5) * 9, size: 1.6 + Math.random() * 2.4,
                life: 1.2 + Math.random() * 0.6
            });
        }
    }

    // cannons (deck + wall turrets): ONE hit starts the cook-off
    /** One hit anywhere on a cannon starts its cook-off. */
    _turretHit(tu: Turret): void {
        if (tu.dead || tu.dying > 0) return;
        tu.dying = DEATH_DELAY;
        tu.armed = false;
        this.snd.hit(0.5);
        this.shake = Math.max(this.shake, 0.15);
        for (let i = 0; i < 4; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(tu.p.x, tu.p.y, tu.p.z),
                vx: Math.cos(a) * 30, vy: Math.sin(a) * 30, vz: (Math.random() - 0.5) * 40,
                a: 0, spin: (Math.random() - 0.5) * 8, size: 1.3 + Math.random() * 1.4,
                life: 0.4 + Math.random() * 0.3
            });
        }
    }

    /** The cannon blast: score, boom, flash ring and debris. */
    _turretExplode(tu: Turret): void {
        if (tu.dead) return;
        tu.dead = true;
        this._turretKills = (this._turretKills || 0) + 1;
        this.score += 350;
        if (tu.armed) this._rwrInterrupt(tu);
        this.snd.turretBoom();
        this.shake = Math.max(this.shake, 0.4);
        this._flash(tu.p.x, tu.p.y, tu.p.z, 1);
        for (let i = 0; i < 10; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(tu.p.x, tu.p.y, tu.p.z),
                vx: Math.cos(a) * 50, vy: Math.sin(a) * 50, vz: (Math.random() - 0.5) * 70,
                a: 0, spin: (Math.random() - 0.5) * 9, size: 1.4 + Math.random() * 2,
                life: 1.0 + Math.random() * 0.5
            });
        }
    }

    // chamber pylons cook off the same way (M8 consistency)
    /** One hit starts a pylon's cook-off. */
    _pylonHit(pn: Pylon): void {
        if (pn.dead || pn.dying > 0) return;
        pn.dying = DEATH_DELAY;
        pn.armed = false;
        this.snd.hit(0.5);
    }

    /** The pylon blast: score, boom, flash ring and debris. */
    _pylonExplode(pn: Pylon): void {
        if (pn.dead) return;
        pn.dead = true;
        this._pylonKills++;
        this.score += 350;
        if (pn.armed) this._rwrInterrupt(pn);
        this.snd.turretBoom();
        this.shake = Math.max(this.shake, 0.4);
        this._flash(pn.p.x, pn.p.y, pn.p.z, 1);
        for (let i = 0; i < 10; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(pn.p.x, pn.p.y, pn.p.z),
                vx: Math.cos(a) * 50, vy: Math.sin(a) * 50, vz: (Math.random() - 0.5) * 70,
                a: 0, spin: (Math.random() - 0.5) * 9, size: 1.4 + Math.random() * 2,
                life: 1.0 + Math.random() * 0.5
            });
        }
    }

    // explosion flash ring (M8): an expanding circle at the blast — the
    // "show an explosion" read. Lives 0.45s, drawn screen-space over the
    // world at a distance-scaled radius.
    /** Queues an explosion flash ring at a world point. */
    _flash(x: number, y: number, z: number, scale = 1): void {
        this.flashes.push({ p: vec3(x, y, z), t: 0, scale });
    }

    // bolt vs rocks + drones. Rocks split in two (big) or vaporize (small);
    // drones pop with debris. Score: rock 20, split child 30, drone 200.
    // Bolts move up to ~45m/frame: swept z-windows (prev..p) prevent
    // tunneling through the ±16/±r z-boxes on frame hitches.
    // M7: bolts carry PROXIMITY CHARGES — the kill radius is generous. A
    // bolt detonates the moment it passes within PROX_R of an enemy — no
    // more pixel-precision aiming: "close-but-not-touching" IS a kill.
    // The detonation damages EVERY enemy inside the blast (splash), so a
    // well-placed shot can clear a pair.
    /** Bolt collisions: the proximity-charge pre-pass (splash), then direct hits on drones/towers/turrets/baffles/pylons/core/rocks. */
    _collideBolts(): void {
        // ---- proximity detonation pre-pass: charge finds the target ----
        for (const b of this.bolts) {
            if (b.dead || !b.prox) continue;
            // prev is written for every bolt by the flight loop in _step() before this runs
            const zMid = (b.prev!.z + b.p.z) / 2;
            // the detonation trigger: any enemy inside the generous radius
            // (checked on the bolt's swept mid-frame position)
            let trig: Drone | Tower | Turret | Pylon | Core | null = null;
            for (const d of this.drones) {
                if (d.dead) continue;
                if (Math.hypot(d.p.x - b.p.x, d.p.y - b.p.y, d.p.z - zMid) < PROX_R) { trig = d; break; }
            }
            if (!trig) {
                // towers (M8): the charge only seeks a LIT weak spot — the
                // ping marks the target, the charge homes the mark. The
                // tower body is armor: bolts pass it by (or knock, below).
                for (const tw of this.towers) {
                    if (tw.dead || tw.dying > 0 || !tw.weak || tw.weakLit <= 0) continue;
                    const wp = this._towerWeakP(tw);
                    if (Math.hypot(wp.x - b.p.x, wp.y - b.p.y, wp.z - zMid) < PROX_R) { trig = tw; break; }
                }
            }
            if (!trig) {
                // cannons + pylons: unarmored machines — a near miss still
                // cooks them (the M7 bug: the charge triggered on them but
                // the splash only hurt drones, so bolts died for nothing)
                for (const tu of this.turrets) {
                    if (tu.dead || tu.dying > 0) continue;
                    if (Math.hypot(tu.p.x - b.p.x, tu.p.y - b.p.y, tu.p.z - zMid) < PROX_R * 1.2) { trig = tu; break; }
                }
            }
            if (!trig) {
                for (const pn of this.pylons) {
                    if (pn.dead || pn.dying > 0) continue;
                    if (Math.hypot(pn.p.x - b.p.x, pn.p.y - b.p.y, pn.p.z - zMid) < PROX_R * 1.2) { trig = pn; break; }
                }
            }
            if (!trig && this._shieldDown && this.core &&
                Math.hypot(this.core.p.x - b.p.x, this.core.p.y - b.p.y, this.core.p.z - zMid) < PROX_R + CORE_R * 0.55) {
                trig = this.core;
            }
            if (!trig) continue;
            // DETONATE: the bolt dies in a blast that hits everything inside
            // the generous radius — drones pop, cannons and pylons cook off,
            // and any LIT tower weak spot inside the blast breaks (M8).
            b.dead = true;
            this.snd.chargeBoom();
            this.shake = Math.max(this.shake, 0.22);
            // blast debris: the detonation's own flash ring
            for (let i = 0; i < 8; i++) {
                const a = Math.random() * Math.PI * 2;
                this.debris.push({
                    p: vec3(b.p.x, b.p.y, b.p.z),
                    vx: Math.cos(a) * 70, vy: Math.sin(a) * 70, vz: (Math.random() - 0.5) * 90,
                    a: 0, spin: (Math.random() - 0.5) * 10, size: 1.5 + Math.random() * 2,
                    life: 0.5 + Math.random() * 0.3
                });
            }
            this._flash(b.p.x, b.p.y, zMid, 0.8);
            // splash: everything inside the blast radius takes the hit
            for (const d of this.drones) {
                if (d.dead) continue;
                const dd = Math.hypot(d.p.x - b.p.x, d.p.y - b.p.y, d.p.z - zMid);
                if (dd < PROX_R) this._droneKill(d);
            }
            for (const tu of this.turrets) {
                if (tu.dead || tu.dying > 0) continue;
                const du = Math.hypot(tu.p.x - b.p.x, tu.p.y - b.p.y, tu.p.z - zMid);
                if (du < PROX_R) this._turretHit(tu);
            }
            for (const pn of this.pylons) {
                if (pn.dead || pn.dying > 0) continue;
                const dp = Math.hypot(pn.p.x - b.p.x, pn.p.y - b.p.y, pn.p.z - zMid);
                if (dp < PROX_R) this._pylonHit(pn);
            }
            for (const tw of this.towers) {
                if (tw.dead || tw.dying > 0 || !tw.weak || tw.weakLit <= 0) continue;
                const wp = this._towerWeakP(tw);
                if (Math.hypot(wp.x - b.p.x, wp.y - b.p.y, wp.z - zMid) < PROX_R) this._towerHitWeak(tw);
            }
        }
        // classic per-type collision pass (bolts that survived the pre-pass
        // — direct hits on armor and rocks still work exactly as before)
        for (const b of this.bolts) {
            if (b.dead) continue;
            // prev: same flight-loop invariant as in the pre-pass above
            const zLo = Math.min(b.prev!.z, b.p.z), zHi = Math.max(b.prev!.z, b.p.z);
            // ---- drones first (they fly in front of the rocks) ----
            for (const d of this.drones) {
                if (d.dead) continue;
                const hitR = d.kind === 'gunship' ? 26 : 20;
                const dz = d.p.z - b.p.z;
                void dz;   // never read in the original either; kept because its initializer reads properties
                if (d.p.z > zLo - hitR && d.p.z < zHi + hitR &&
                    Math.abs(d.p.x - b.p.x) < hitR && Math.abs(d.p.y - b.p.y) < hitR) {
                    // gunships are heavies: 2 hits, first one just staggers
                    if (d.kind === 'gunship' && (d.hp || 1) > 1) {
                        // only the 'gunship' kind reaches this branch and every gunship literal sets hp
                        (d as Gunship).hp--;
                        b.dead = true;
                        this.snd.hit(0.5);
                        this.shake = Math.max(this.shake, 0.2);
                        for (let i = 0; i < 4; i++) {
                            const a = Math.random() * Math.PI * 2;
                            this.debris.push({
                                p: vec3(d.p.x, d.p.y, d.p.z),
                                vx: Math.cos(a) * 40, vy: Math.sin(a) * 40, vz: (Math.random() - 0.5) * 50,
                                a: 0, spin: (Math.random() - 0.5) * 8, size: 1.5 + Math.random() * 1.5,
                                life: 0.7 + Math.random() * 0.3
                            });
                        }
                        break;
                    }
                    this._droneKill(d);
                    b.dead = true;
                    break;
                }
            }
            if (b.dead) continue;
            // ---- hull-yard towers (surface only; they stand on the deck) ----
            // M8: invulnerable ARMOR except the weak spot. A bolt on the
            // body shatters with a dull knock (the "not the spot" read,
            // same as the core shell); a bolt inside the weak circle
            // starts the cook-off.
            if (this.gameState === 'SURFACE') {
                for (const tw of this.towers) {
                    if (tw.dead || tw.dying > 0) continue;
                if (tw.p.z > zLo - TOWER_R && tw.p.z < zHi + TOWER_R &&
                    Math.abs(tw.p.x - b.p.x) < TOWER_R &&
                    Math.abs(tw.p.y + TOWER_SCALE * 0.6 - b.p.y) < TOWER_SCALE * 0.9) {
                    b.dead = true;
                    const wp = this._towerWeakP(tw);
                    const hitWeak = !tw.weak || Math.hypot(wp.x - b.p.x, wp.y - b.p.y) < TOWER_WEAK_R;
                    if (hitWeak) {
                        this._towerHitWeak(tw);
                    } else {
                        // armor: the bolt stops, the tower doesn't care
                        this.snd.hit(0.3);
                        for (let i = 0; i < 4; i++) {
                            const a = Math.random() * Math.PI * 2;
                            this.debris.push({
                                p: vec3(b.p.x, b.p.y, b.p.z),
                                vx: Math.cos(a) * 25, vy: Math.sin(a) * 25, vz: -20 - Math.random() * 30,
                                a: 0, spin: (Math.random() - 0.5) * 8, size: 1 + Math.random(),
                                life: 0.35 + Math.random() * 0.2
                            });
                        }
                    }
                        break;
                    }
                }
            }
            if (b.dead) continue;
            // ---- cannons (deck + wall turrets): one hit, anywhere on the
            // body, starts the cook-off (M8 — the old code only let CANYON
            // turrets die and never drew the deck ones) ----
            if (this.gameState === 'CANYON' || this.gameState === 'SURFACE') {
                for (const tu of this.turrets) {
                    if (tu.dead || tu.dying > 0) continue;
                    if (tu.p.z > zLo - TURRET_R && tu.p.z < zHi + TURRET_R &&
                        Math.abs(tu.p.x - b.p.x) < TURRET_R &&
                        Math.abs(tu.p.y - b.p.y) < TURRET_R) {
                        this._turretHit(tu);
                        b.dead = true;
                        break;
                    }
                }
            }
            if (b.dead) continue;
            // ---- canyon baffles: shootable gates (small score, no debris
            // spray — they're sheet metal, they tear) ----
            if (this.gameState === 'CANYON') {
                for (const bf of this.baffles) {
                    if (bf.dead) continue;
                    if (bf.p.z > zLo - BAFFLE_R && bf.p.z < zHi + BAFFLE_R &&
                        (b.p.y < bf.gapLo || b.p.y > bf.gapHi)) {   // hit solid band
                        bf.dead = true; b.dead = true;
                        this.score += 100;
                        this.snd.baffleBoom();
                        break;
                    }
                }
            }
            if (b.dead) continue;
            // ---- reactor pylons (REACTOR only) ----
            if (this.gameState === 'REACTOR') {
                for (const pn of this.pylons) {
                    if (pn.dead || pn.dying > 0) continue;
                    if (pn.p.z > zLo - PYLON_R && pn.p.z < zHi + PYLON_R &&
                        Math.abs(pn.p.x - b.p.x) < PYLON_R &&
                        Math.abs(pn.p.y - b.p.y) < PYLON_R) {
                        this._pylonHit(pn);
                        b.dead = true;
                        break;
                    }
                }
                // the core: hittable once the shield is down — BUT only at
                // the weak point (M6). Ping reveals it; bolts on the shell
                // bounce with a dull knock and no damage.
                if (!b.dead && this._shieldDown && this.core) {
                    const c = this.core;
                    if (c.p.z > zLo - CORE_R && c.p.z < zHi + CORE_R &&
                        Math.abs(c.p.x - b.p.x) < CORE_R && Math.abs(c.p.y - b.p.y) < CORE_R) {
                        const wk = this.coreWeak;
                        const hitWeak = this.coreWeak &&
                            wk.p.z > zLo - WEAK_R && wk.p.z < zHi + WEAK_R &&
                            Math.abs(wk.p.x - b.p.x) < WEAK_R + 6 &&
                            Math.abs(wk.p.y - b.p.y) < WEAK_R + 6;
                        b.dead = true;
                        if (hitWeak) {
                            c.hits++;
                            this.score += 100;
                            this.snd.coreHit();
                            this.shake = Math.max(this.shake, 0.5);
                            for (let i = 0; i < 6; i++) {
                                const a = Math.random() * Math.PI * 2;
                                this.debris.push({
                                    p: vec3(c.p.x, c.p.y, c.p.z),
                                    vx: Math.cos(a) * 70, vy: Math.sin(a) * 70, vz: (Math.random() - 0.5) * 60,
                                    a: 0, spin: (Math.random() - 0.5) * 12, size: 1.5 + Math.random() * 2,
                                    life: 0.7 + Math.random() * 0.4
                                });
                            }
                        } else {
                            // shell bounce: no damage, a dull knock — the read
                            // is "that's not the spot" (and the ping hint)
                            this.snd.hit(0.3);
                        }
                    }
                }
            }
            if (b.dead) continue;
            // ---- rocks ----
            for (const rk of this.rocks) {
                if (rk.dead) continue;
                if (rk.z > zLo - rk.r && rk.z < zHi + rk.r &&
                    Math.hypot(rk.x - b.p.x, rk.y - b.p.y) < rk.r * 0.9) {
                    b.dead = true; rk.dead = true;
                    this._breakRock(rk);
                    break;
                }
            }
        }
        this.rocks = this.rocks.filter(rk => !rk.dead);
        this.towers = this.towers.filter(tw => !tw.dead);
        this.turrets = this.turrets.filter(tu => !tu.dead);
        this.baffles = this.baffles.filter(bf => !bf.dead);
        this.pylons = this.pylons.filter(pn => !pn.dead);
        this.drones = this.drones.filter(d => !d.dead);
        this.bolts = this.bolts.filter(b => !b.dead);
    }

    // rock destruction: split in two if big, vaporize if small; always shrapnel
    /** Rock destruction: split in two if big, vaporize if small; always shrapnel. */
    _breakRock(rk: Rock): void {
        this.shake = Math.max(this.shake, 0.18);
        const shards = 5 + Math.floor(rk.r / 12);
        for (let i = 0; i < shards; i++) {
            const a = Math.random() * Math.PI * 2;
            this.debris.push({
                p: vec3(rk.x, rk.y, rk.z),
                vx: Math.cos(a) * 40, vy: Math.sin(a) * 40, vz: (Math.random() - 0.5) * 60,
                a: 0, spin: (Math.random() - 0.5) * 9, size: 1.2 + rk.r * 0.05,
                life: 0.8 + Math.random() * 0.6
            });
        }
        if (rk.r > 42) {
            // split: two children fly apart, each ~55% radius
            this.snd.split();
            this.score += 20;
            for (let i = 0; i < 2; i++) {
                const a = Math.random() * Math.PI * 2;
                this.rocks.push({
                    model: makeRock(Math.floor(Math.random() * 1e9)),
                    x: rk.x + Math.cos(a) * rk.r * 0.4,
                    y: rk.y + Math.sin(a) * rk.r * 0.4,
                    z: rk.z,
                    r: rk.r * 0.55,
                    spin: (Math.random() - 0.5) * 0.8,
                    spinA: Math.random() * Math.PI * 2,
                    drift: (Math.random() - 0.5) * 12 + Math.cos(a) * 10
                });
            }
        } else {
            this.snd.vaporize();
            this.score += 30;
        }
    }

    // ping sweep: cooldown-gated, flares hostiles through the ring plane
    /** Starts the radar sweep when cooled down, re-arming the flare states. */
    _tryPing(): void {
        if (this.ping) return;               // a sweep is already running
        if (this.pingCd > 0) return;
        this.ping = { r: 0 };
        this.pingCd = PING_COOLDOWN;
        this.snd.ping();
        for (const d of this.drones) d.flared = false;
    }

    // restart after game over: full scene restart (fresh wave 1)
    /** Full scene restart after game over (fresh wave 1). */
    _restart(): void {
        this.scene.restart();
    }

    /** Draws everything: the phase geometry (chamber/canyon/deck/hive), hostiles, RWR diamonds, bolts, debris, flash rings, the ping ring and the HUD. */
    _render(t: number): void {
        const cam = this.cam;
        const vr = this.vr;
        vr.beginFrame();
        const surf = this.gameState === 'SURFACE';
        const cany = this.gameState === 'CANYON';
        const cham = this.gameState === 'REACTOR';

        // stars (parallax by steer; warp streaks during the dive). On the
        // hull they dim to a sliver — you're under the hive's shadow now.
        this.stars.update(t, this.cam.x / 40, this.cam.y / 40, this.warp);

        if (cham) {
            // ---- the chamber: a wireframe sphere cage holding the core ----
            // Latitude/longitude arcs at a fixed distance around the flight
            // axis — the "inside a machine" read without heavy geometry.
            const CH_R = 1200, CH_Z = 900;   // cage radius / core distance ahead
            for (let k = 0; k < 4; k++) {
                const lat = (k - 1.5) * 0.5;            // -0.75..0.75 rad-ish
                const y = Math.sin(lat) * CH_R, ringR = Math.cos(lat) * CH_R;
                for (let i = 0; i < 8; i++) {
                    const a0 = (i / 8) * Math.PI * 2, a1 = ((i + 1) / 8) * Math.PI * 2;
                    vr.worldEdge(cam,
                        vec3(Math.cos(a0) * ringR, y, cam.z + CH_Z + Math.sin(a0) * ringR),
                        vec3(Math.cos(a1) * ringR, y, cam.z + CH_Z + Math.sin(a1) * ringR),
                        COLORS.structure);
                }
            }
            for (let i = 0; i < 6; i++) {
                const a0 = (i / 6) * Math.PI * 2, a1 = ((i + 1) / 6) * Math.PI * 2;
                for (let k = 0; k < 3; k++) {
                    const lat0 = (k - 1) * 0.55, lat1 = (k - 0) * 0.55;
                    vr.worldEdge(cam,
                        vec3(Math.cos(a0) * Math.cos(lat0) * CH_R, Math.sin(lat0) * CH_R, cam.z + CH_Z + Math.sin(a0) * Math.cos(lat0) * CH_R),
                        vec3(Math.cos(a1) * Math.cos(lat1) * CH_R, Math.sin(lat1) * CH_R, cam.z + CH_Z + Math.sin(a1) * Math.cos(lat1) * CH_R),
                        COLORS.grey);
                }
            }
            // ---- the shield: a ring around the core while pylons stand ----
            if (this.pylons.length > 0) {
                const sr = 200 + Math.sin(t * 3) * 10;
                for (let i = 0; i < 10; i++) {
                    const a0 = (i / 10) * Math.PI * 2, a1 = ((i + 1) / 10) * Math.PI * 2;
                    vr.worldEdge(cam,
                        // cham: only _enterChamber() sets 'REACTOR' and it assigns core in the
                        // same call; _nextLap() clears both together, so core is never null here
                        vec3(this.core!.p.x + Math.cos(a0) * sr, this.core!.p.y + Math.sin(a0) * sr, this.core!.p.z),
                        vec3(this.core!.p.x + Math.cos(a1) * sr, this.core!.p.y + Math.sin(a1) * sr, this.core!.p.z),   // this.core! as above
                        COLORS.cyan || COLORS.structure);
                }
            }
        } else if (cany) {
            // ---- the trench: wall + floor + ceiling grids boxing you in ----
            // Same streaming-grid read as the deck, but wrapped all around:
            // the constraint IS the level. Ties march down the walls; ribs
            // span floor and ceiling; heat shimmer ribs near the floor glow
            // warm (cooling-canyon fiction).
            const gp = (this.cam.z * 1.0) % 200;
            for (let k = 0; k < 9; k++) {
                const z = cam.z + 60 + k * 200 + gp - 100;
                // wall ties: vertical edges on both walls (floor to ceiling)
                vr.worldEdge(cam, vec3(-CANYON_HALF_W, CANYON_FLOOR, z), vec3(-CANYON_HALF_W, CANYON_TOP, z), COLORS.structure);
                vr.worldEdge(cam, vec3(CANYON_HALF_W, CANYON_FLOOR, z), vec3(CANYON_HALF_W, CANYON_TOP, z), COLORS.structure);
                // floor + ceiling ribs span the trench
                vr.worldEdge(cam, vec3(-CANYON_HALF_W, CANYON_FLOOR, z), vec3(CANYON_HALF_W, CANYON_FLOOR, z), COLORS.structure);
                vr.worldEdge(cam, vec3(-CANYON_HALF_W, CANYON_TOP, z), vec3(CANYON_HALF_W, CANYON_TOP, z), COLORS.structure);
            }
            // longitudinal rails: a few down each surface for speed feel
            for (let i = -3; i <= 3; i++) {
                const x = i * 70;
                vr.worldEdge(cam, vec3(x, CANYON_FLOOR, cam.z + 40), vec3(x, CANYON_FLOOR, cam.z + 1400), COLORS.grey);
                vr.worldEdge(cam, vec3(x, CANYON_TOP, cam.z + 40), vec3(x, CANYON_TOP, cam.z + 1400), COLORS.grey);
            }
            // ---- hazards (M6): the geometry that demands dodging ----
            // spikes: roof + floor spike rows (be between); fence: vertical
            // rails with one slot (be in it); pinch: both walls close in.
            // Drawn bright orange-red — they read as DANGER, not structure.
            for (const bf of this.baffles) {
                if (bf.dead || !bf.kind) continue;
                const rel = bf.p.z - cam.z;
                if (rel < 20 || rel > 1500) continue;
                const z = bf.p.z;
                if (bf.kind === 'spikes') {
                    // roof band + floor band: 5 spikes each, tips pointing in
                    for (let s = -2; s <= 2; s++) {
                        const x = s * 100;
                        vr.worldEdge(cam, vec3(x, bf.hzHi, z), vec3(x, bf.hzHi - 55, z), COLORS.red);
                        vr.worldEdge(cam, vec3(x, bf.hzLo, z), vec3(x, bf.hzLo + 55, z), COLORS.red);
                        // small crossbar at the tip (the "row" read)
                        vr.worldEdge(cam, vec3(x - 30, bf.hzHi - 55, z), vec3(x + 30, bf.hzHi - 55, z), COLORS.red);
                        vr.worldEdge(cam, vec3(x - 30, bf.hzLo + 55, z), vec3(x + 30, bf.hzLo + 55, z), COLORS.red);
                    }
                } else if (bf.kind === 'fence') {
                    // vertical rails across the trench, except the slot
                    for (let s = -3; s <= 3; s++) {
                        const x = s * 75;
                        if (Math.abs(x - bf.slotX) < 70) continue;   // the slot
                        vr.worldEdge(cam, vec3(x, CANYON_FLOOR + 20, z), vec3(x, CANYON_TOP - 20, z), COLORS.red);
                    }
                    // slot markers: short bright ticks at the opening
                    vr.worldEdge(cam, vec3(bf.slotX - 68, CANYON_FLOOR + 20, z), vec3(bf.slotX - 68, CANYON_TOP - 20, z), COLORS.orange);
                    vr.worldEdge(cam, vec3(bf.slotX + 68, CANYON_FLOOR + 20, z), vec3(bf.slotX + 68, CANYON_TOP - 20, z), COLORS.orange);
                } else {
                    // pinch: both walls drawn in at the pinch width
                    vr.worldEdge(cam, vec3(-bf.pinchX, CANYON_FLOOR, z), vec3(-bf.pinchX, CANYON_TOP, z), COLORS.red);
                    vr.worldEdge(cam, vec3(bf.pinchX, CANYON_FLOOR, z), vec3(bf.pinchX, CANYON_TOP, z), COLORS.red);
                }
            }
        } else if (surf) {
            // ---- the deck: a streaming grid surface under the camera ----
            // Longitudinal lines rush past (tied to gridPhase so they track
            // the rail), cross ties march down them. Depth-faded per edge.
            const gp = this.gridPhase % 200;
            for (let i = -4; i <= 4; i++) {
                const x = i * 110;
                // longitudinal: one long edge from near to far, clipped
                vr.worldEdge(cam, vec3(x, DECK_Y, cam.z + 40), vec3(x, DECK_Y, cam.z + 1400), COLORS.structure);
            }
            for (let k = 0; k < 9; k++) {
                const z = cam.z + 60 + k * 200 + gp * 1.0 - 100;
                vr.worldEdge(cam, vec3(-440, DECK_Y, z), vec3(440, DECK_Y, z), COLORS.structure);
            }
            // hull greebles: a few dim cross-ribs off to the sides
            for (let k = 0; k < 4; k++) {
                const z = cam.z + 300 + k * 500 + gp * 0.6;
                vr.worldEdge(cam, vec3(-620, DECK_Y, z), vec3(-460, DECK_Y, z), COLORS.grey);
                vr.worldEdge(cam, vec3(460, DECK_Y, z), vec3(620, DECK_Y, z), COLORS.grey);
            }
        } else {
            // ---- the Hive: pinned to the horizon (rides ahead of the camera,
            // grows with waves — the approach fiction) ----
            this.hivePos.z = this.cam.z + FOG * 0.92;
            this._renderModel(this.hive, this.hivePos, this.hiveScale, this.hiveSpin, COLORS.structure, 0.5);
        }

        // ---- rocks: silhouette loops (dark fill + stroke) ----
        for (const rk of this.rocks) {
            this._renderRock(rk);
        }

        // ---- RWR markers: armed shooters wear the diamond ----
        // A strobing red diamond on the enemy's screen image + an inner
        // diamond closing to zero as the window elapses (the "countdown"
        // now lives on the shooter). Hard strobe, danger never fades.
        if (Math.floor(t * RWR_STROBE) % 2 === 0) {
            for (const e of [...this.drones, ...this.towers, ...this.turrets, ...this.pylons]) {
                if (!e.armed || e.dead) continue;
                const v = cam.toView(e.p, { x: 0, y: 0, z: 0 });
                if (v.z <= NEAR) continue;
                const p2 = cam.project(v, { x: 0, y: 0 });
                // `armed` is written only by _rwrArm(), which writes armT in the same call
                const u = Math.max(0, Math.min(1, 1 - e.armT! / RWR_ARM));  // 0..1 elapsed
                // outer diamond: fixed size, the alarm itself
                const R = 13;
                vr.line(p2.x, p2.y - R, p2.x + R, p2.y, COLORS.red, 0.95, 2);
                vr.line(p2.x + R, p2.y, p2.x, p2.y + R, COLORS.red, 0.95, 2);
                vr.line(p2.x, p2.y + R, p2.x - R, p2.y, COLORS.red, 0.95, 2);
                vr.line(p2.x - R, p2.y, p2.x, p2.y - R, COLORS.red, 0.95, 2);
                // inner diamond: shrinks with elapsed window (the closing clock)
                if (u > 0.15) {
                    const r = R * (1 - u * 0.85);
                    vr.line(p2.x, p2.y - r, p2.x + r, p2.y, COLORS.red, 0.85, 1.5);
                    vr.line(p2.x + r, p2.y, p2.x, p2.y + r, COLORS.red, 0.85, 1.5);
                    vr.line(p2.x, p2.y + r, p2.x - r, p2.y, COLORS.red, 0.85, 1.5);
                    vr.line(p2.x - r, p2.y, p2.x, p2.y - r, COLORS.red, 0.85, 1.5);
                }
            }
        }

        // ---- hull-yard towers: lattice pylons on the deck ----
        if (surf) {
            for (const tw of this.towers) {
                this._renderModel(tw.model, tw.p, TOWER_SCALE, 0, tw.kind === 'cat' ? COLORS.orange : COLORS.structure);
                // cooking off (M8): strobe white-red at 10Hz — the beat
                // between the hit and the blast
                if (tw.dying > 0 && Math.floor(t * 10) % 2 === 0) {
                    this._renderModel(tw.model, tw.p, TOWER_SCALE, 0, COLORS.white, 1.6);
                }
                // the WEAK SPOT (M8): a strobing circle where the armor
                // breaks — only while the ping's mark holds
                if (tw.weakLit > 0 && tw.dying <= 0) {
                    const wp = this._towerWeakP(tw);
                    const v = cam.toView(wp, { x: 0, y: 0, z: 0 });
                    if (v.z > NEAR) {
                        const p2 = cam.project(v, { x: 0, y: 0 });
                        const rpx = Math.max(7, TOWER_WEAK_R * cam.focal / v.z);
                        const on = Math.floor(t * 6) % 2 === 0;
                        const col = on ? COLORS.structure : COLORS.cyan;
                        const seg = 10;
                        for (let i = 0; i < seg; i++) {
                            const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
                            vr.line(p2.x + Math.cos(a0) * rpx, p2.y + Math.sin(a0) * rpx,
                                p2.x + Math.cos(a1) * rpx, p2.y + Math.sin(a1) * rpx, col, 0.9, 1.5);
                        }
                        vr.dot(p2.x, p2.y, 2, col, 0.9);
                    }
                }
            }
            // deck turrets (M8): they RENDER now — M7 shipped them invisible
            // (only their RWR diamonds drew). Orange barrels, white strobe
            // while cooking off.
            for (const tu of this.turrets) {
                this._renderModel(tu.model, tu.p, TURRET_SCALE, 0, COLORS.orange);
                if (tu.dying > 0 && Math.floor(t * 10) % 2 === 0) {
                    this._renderModel(tu.model, tu.p, TURRET_SCALE, 0, COLORS.white, 1.6);
                }
            }
        }

        // ---- cooling-canyon gates + wall guns ----
        if (cany) {
            // baffles: full-width vent gates. Rendered as a frame spanning
            // the trench with the gap band left open — you read the gap and
            // put your cockpit in it before you arrive.
            for (const bf of this.baffles) {
                const rel = bf.p.z - cam.z;
                if (rel < 20) continue;
                const xw = CANYON_HALF_W;
                // solid bands: from floor up to gapLo, from gapHi up to ceiling
                vr.worldEdge(cam, vec3(-xw, CANYON_FLOOR, bf.p.z), vec3(-xw, bf.gapLo, bf.p.z), COLORS.structure);
                vr.worldEdge(cam, vec3(xw, CANYON_FLOOR, bf.p.z), vec3(xw, bf.gapLo, bf.p.z), COLORS.structure);
                vr.worldEdge(cam, vec3(-xw, bf.gapLo, bf.p.z), vec3(xw, bf.gapLo, bf.p.z), COLORS.structure);
                vr.worldEdge(cam, vec3(-xw, bf.gapHi, bf.p.z), vec3(-xw, CANYON_TOP, bf.p.z), COLORS.structure);
                vr.worldEdge(cam, vec3(xw, bf.gapHi, bf.p.z), vec3(xw, CANYON_TOP, bf.p.z), COLORS.structure);
                vr.worldEdge(cam, vec3(-xw, bf.gapHi, bf.p.z), vec3(xw, bf.gapHi, bf.p.z), COLORS.structure);
                // slat hints inside the solid bands (the vent read)
                for (let s = 1; s <= 3; s++) {
                    const yLo = CANYON_FLOOR + (bf.gapLo - CANYON_FLOOR) * (s / 4);
                    const yHi = bf.gapHi + (CANYON_TOP - bf.gapHi) * (s / 4);
                    vr.worldEdge(cam, vec3(-xw * 0.92, yLo, bf.p.z), vec3(xw * 0.92, yLo, bf.p.z), COLORS.grey);
                    vr.worldEdge(cam, vec3(-xw * 0.92, yHi, bf.p.z), vec3(xw * 0.92, yHi, bf.p.z), COLORS.grey);
                }
            }
            // turrets: crabs on the walls, orange barrels readable at speed
            for (const tu of this.turrets) {
                this._renderModel(tu.model, tu.p, TURRET_SCALE, 0, COLORS.orange);
                if (tu.dying > 0 && Math.floor(t * 10) % 2 === 0) {
                    this._renderModel(tu.model, tu.p, TURRET_SCALE, 0, COLORS.white, 1.6);
                }
            }
        }

        // ---- the reactor chamber's pieces (M5) ----
        if (cham) {
            // pylons: wall-gun models ringing the core
            for (const pn of this.pylons) {
                this._renderModel(pn.model, pn.p, TURRET_SCALE, 0, COLORS.orange);
                if (pn.dying > 0 && Math.floor(t * 10) % 2 === 0) {
                    this._renderModel(pn.model, pn.p, TURRET_SCALE, 0, COLORS.white, 1.6);
                }
            }
            // the core: two-axis spinning gyroscope, bright + pulsing
            if (this.core) {
                const c = this.core;
                const verts = c.model.verts.map((v): Vec3 => {
                    // spin1 about Y, spin2 about Z (the gyro read)
                    const cy1 = Math.cos(c.spin1), sy1 = Math.sin(c.spin1);
                    let x = v.x * cy1 + v.z * sy1, z = -v.x * sy1 + v.z * cy1, y = v.y;
                    const cz2 = Math.cos(c.spin2), sz2 = Math.sin(c.spin2);
                    const x2 = x * cz2 - y * sz2, y2 = x * sz2 + y * cz2;
                    return vec3(c.p.x + x2 * CORE_R, c.p.y + y2 * CORE_R, c.p.z + z * CORE_R);
                });
                // pulse brightens as it takes damage — the reactor strains
                const strain = c.hits / CORE_HITS;
                for (const [i, k] of c.model.edges) {
                    vr.worldEdge(cam, verts[i], verts[k], COLORS.orange);
                    if (strain > 0.4) vr.worldEdge(cam, verts[i], verts[k], COLORS.red);
                }
            }
            // the heat bar: chamber temperature, right edge of the HUD box
            const hb = this.heat / HEAT_MAX;      // 0..1
            const bx = 700, by0 = 520, hgt = 80;
            vr.line(bx, by0 + hgt, bx + 10, by0 + hgt, COLORS.grey, 0.7, 1.5);
            vr.line(bx, by0, bx + 10, by0, COLORS.grey, 0.7, 1.5);
            vr.line(bx, by0, bx, by0 + hgt, COLORS.red, 0.5 + hb * 0.5, 2);
            if (hb > 0.7 && Math.floor(t * 6) % 2 === 0) {
                vr.line(bx + 2, by0 + hgt * (1 - hb), bx + 8, by0 + hgt * (1 - hb), COLORS.red, 0.9, 3);
            }

            // ---- the weak point bracket (M6): revealed by ping ----
            // A strobing corner-bracket around the exposed node, shrinking
            // as WEAK_T runs out (the same "closing clock" read as the RWR
            // inner diamond — one learned language). Unrevealed: nothing.
            const wk = this.coreWeak;
            if (wk && wk.lit > 0 && this._shieldDown) {
                const v = cam.toView(wk.p, { x: 0, y: 0, z: 0 });
                if (v.z > NEAR) {
                    const p2 = cam.project(v, { x: 0, y: 0 });
                    const u = Math.max(0, Math.min(1, 1 - wk.lit / WEAK_T));   // elapsed
                    const R = 15 - u * 6;   // bracket closes as time runs out
                    const col = Math.floor(t * RWR_STROBE) % 2 === 0 ? COLORS.paleYellow : COLORS.red;
                    // four corner brackets
                    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
                    for (const [ux, uy] of corners) {
                        const cx = p2.x + ux * R, cy = p2.y + uy * R;
                        vr.line(cx - ux * 6, cy, cx, cy, col, 0.95, 2);
                        vr.line(cx, cy - uy * 6, cx, cy, col, 0.95, 2);
                    }
                }
            }
        }

        // ---- hostile drones: banked wireframes, bright when pinged ----
        // (skipped entirely during the dive — the belt is silent there)
        if (this.gameState !== 'DIVING') {
            for (const d of this.drones) {
                const rel = d.p.z - cam.z;
                if (rel < 30) continue;
                // face the player: yaw toward the rail, slight roll on vx
                const yaw = Math.atan2(cam.x - d.p.x, rel) * 0.8;
                const roll = Math.max(-0.5, Math.min(0.5, -d.vx / 120));
                // heavies render big and read hostile (scale + red edge)
                const sc = d.kind === 'gunship' ? 5.2 : 3.5;
                const baseCol = d.kind === 'gunship' ? COLORS.red : COLORS.orange;
                const verts = d.model.verts.map((v): Vec3 => {
                    // yaw then roll (small-angle compose)
                    const cy = Math.cos(yaw), sy = Math.sin(yaw);
                    let x = v.x * cy + v.z * sy, z = -v.x * sy + v.z * cy, y = v.y;
                    const cr = Math.cos(roll), sr = Math.sin(roll);
                    const x2 = x * cr - y * sr, y2 = x * sr + y * cr;
                    return vec3(d.p.x + x2 * sc, d.p.y + y2 * sc, d.p.z + z * sc);
                });
                // flareT is absent until the first ping lights it; `> 0` reads that absence as 0
                const flare = (d as FlaredDrone).flareT > 0 ? Math.min(1, (d as FlaredDrone).flareT / FLARE_TIME) : 0;
                const col = flare > 0 ? COLORS.paleYellow : baseCol;
                const alpha = flare > 0 ? 1 : 0.85;
                for (const [i, k] of d.model.edges) {
                    if (vr.worldEdge(cam, verts[i], verts[k], col, alpha)) {
                        if (flare > 0) vr.worldEdge(cam, verts[i], verts[k], col); // retrace = brighter
                    }
                }
            }
        }

        // ---- enemy plasma: orange streaks flying down the rail ----
        // Inbound indicator v3 (M7): the verdict. The chevron said WHICH
        // way; now it also says WHETHER the shot will land: a decisive pip
        // line at the cockpit — a solid filled GREEN-EDGE pip = MISS (your
        // movement already carries you clear), a strobing red pip = HIT
        // (the bolt's committed aim intersects your hull at impact — MOVE).
        // The bolt's tx,ty is its COMMITTED aim point (locked at arm
        // release), and the player's hull follows cam.x/cam.y + steer
        // drift — the verdict compares the two trajectories at impact.
        for (const eb of this.ebolts) {
            const tail = vec3(eb.p.x, eb.p.y, eb.p.z + 18);
            vr.worldEdge(cam, eb.p, tail, COLORS.red);
            vr.worldEdge(cam, eb.p, tail, COLORS.red);
            if (INBOUND_CUE && eb.p.z > this.cam.z) {
                // only cue shots whose aim point is within dodge distance
                const closing = Math.hypot(eb.p.x - eb.tx, eb.p.y - eb.ty) < 110;
                if (closing) {
                    const v = cam.toView(eb.p, { x: 0, y: 0, z: 0 });
                    if (v.z > NEAR) {
                        const p2 = cam.project(v, { x: 0, y: 0 });
                        const tti = (eb.p.z - this.cam.z) / this.droneBoltSpeed;
                        // ---- THE VERDICT (M7): will this shot hit? ----
                        // The bolt homes on tx,ty. The player's hull is at
                        // cam.x,cam.y. At impact the gap is |tx - camX(t)|
                        // vs the hitbox — predicted with the SAME target-seek
                        // model the RWR uses to commit its aim (both sides
                        // read one physics truth, so the verdict is honest).
                        const k = Math.min(1, tti * STEER_RATE);
                        const gapX = Math.abs(eb.tx - (cam.x + (this.controls.sx * STEER_X_MAX - cam.x) * k));
                        const gapY = Math.abs(eb.ty - (cam.y + (this.controls.sy * STEER_Y_MAX - cam.y) * k));
                        const willHit = gapX < PLAYER_HITBOX.x && gapY < PLAYER_HITBOX.y;
                        // miss margin: how far the bolt passes from your
                        // hull given its current heading (negative = it lands)
                        const miss = Math.hypot(eb.p.x - eb.tx, eb.p.y - eb.ty);
                        void miss;   // never read in the original either; kept because its initializer calls a function
                        // hard blink ~5Hz — danger never smooth-fades (house rule)
                        if (Math.floor(t * 5) % 2 === 0) {
                            // (a) threat pip on the bolt's screen image
                            vr.dot(p2.x, p2.y, 4, COLORS.red, 0.95);
                            // (b) the VERDICT pip at the cockpit edge: solid
                            // outline + fill = the shot's fate
                            const cx = W / 2, cy = H / 2;
                            let ex = -(eb.p.x - eb.tx), ey = +(eb.p.y - eb.ty);
                            let el = Math.hypot(ex, ey);
                            if (el < 4) {   // on the aim line: lateral escape
                                ex = -(eb.p.x - this.cam.x); ey = +(eb.p.y - this.cam.y);
                                el = Math.hypot(ex, ey) || 1;
                            }
                            ex /= el; ey /= el;
                            const vx2 = cx + ex * 20, vy2 = cy + ey * 20;   // pip center
                            // the verdict chip: 12px box on the escape side
                            // MISS = green edge + dark fill (calm: keep doing
                            // what you're doing); HIT = strobing red box +
                            // fill (MOVE, now, in the arrow's direction)
                            const col = willHit ? COLORS.red : COLORS.green;
                            vr.line(vx2 - 7, vy2 - 7, vx2 + 7, vy2 - 7, col, 0.95, 2);
                            vr.line(vx2 + 7, vy2 - 7, vx2 + 7, vy2 + 7, col, 0.95, 2);
                            vr.line(vx2 + 7, vy2 + 7, vx2 - 7, vy2 + 7, col, 0.95, 2);
                            vr.line(vx2 - 7, vy2 + 7, vx2 - 7, vy2 - 7, col, 0.95, 2);
                            if (willHit) {
                                vr.dot(vx2, vy2, 8, COLORS.red, 0.75);      // filled = certain
                                vr.line(vx2 - 5, vy2, vx2 + 5, vy2, COLORS.white, 0.9, 1);
                                vr.line(vx2, vy2 - 5, vx2, vy2 + 5, COLORS.white, 0.9, 1);
                            } else {
                                vr.dot(vx2, vy2, 3, COLORS.green, 0.9);      // open dot = clear
                            }
                            // (c) the dodge chevron grows from the verdict
                            // pip — on a HIT it's long + arrowhead (flee!),
                            // on a MISS it's a short stub (you're already safe)
                            const len = willHit ? 40 + tti * 12 : 10;
                            const bx = vx2 + ex * 12, by = vy2 + ey * 12;
                            const tx = vx2 + ex * (12 + len), ty = vy2 + ey * (12 + len);
                            if (willHit) {
                                vr.line(bx, by, tx, ty, COLORS.red, 0.9, 2);
                                const a = Math.atan2(ty - by, tx - bx);
                                for (const off of [-0.5, 0.5]) {
                                    const fa = a + Math.PI + off;
                                    vr.line(tx, ty, tx + Math.cos(fa) * 9, ty + Math.sin(fa) * 9, COLORS.red, 0.9, 2);
                                }
                            } else {
                                vr.line(bx, by, tx, ty, COLORS.green, 0.5, 1.5);
                            }
                            // (d) flash rate doubles in the last half-second
                            if (tti < 0.5 && Math.floor(t * 10) % 2 === 0) {
                                vr.dot(cx + ex * 6, cy + ey * 6, 3, willHit ? COLORS.red : COLORS.green, 0.8);
                            }
                        }
                    }
                }
            }
        }

        // ---- debris: tumbling bright shards ----
        for (const s of this.debris) {
            const q = vec3(
                s.p.x + Math.cos(s.a) * s.size,
                s.p.y + Math.sin(s.a) * s.size,
                s.p.z);
            vr.worldEdge(cam, s.p, q, COLORS.paleYellow);
        }

        // ---- M8: explosion flash rings — the blast you SEE ----
        // Expanding circle at the detonation point, white-hot fading to
        // orange, screen-space (distance-scaled radius), 0.45s life.
        for (const f of this.flashes) {
            const v = cam.toView(f.p, { x: 0, y: 0, z: 0 });
            if (v.z <= NEAR) continue;
            const p2 = cam.project(v, { x: 0, y: 0 });
            const k = f.t / 0.45;
            const worldR = (12 + k * 150) * f.scale;
            const rpx = Math.max(4, worldR * cam.focal / v.z);
            const col = k < 0.35 ? COLORS.white : COLORS.orange;
            const alpha = 1 - k;
            const seg = 10;
            for (let i = 0; i < seg; i++) {
                const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
                vr.line(p2.x + Math.cos(a0) * rpx, p2.y + Math.sin(a0) * rpx,
                    p2.x + Math.cos(a1) * rpx, p2.y + Math.sin(a1) * rpx, col, alpha, 2.5);
            }
        }

        // ---- ping ring: cyan ellipse sweeping down the rail ----
        if (this.ping) {
            const zz = this.cam.z + this.ping.r;
            const fade = 1 - this.ping.r / PING_MAXR;
            void fade;   // never read (as in the original); kept because the initializer reads a property
            for (let i = 0; i < 16; i++) {
                const a0 = (i / 16) * Math.PI * 2, a1 = ((i + 1) / 16) * Math.PI * 2;
                const r = 900;
                vr.worldEdge(cam,
                    vec3(Math.cos(a0) * r, Math.sin(a0) * r, zz),
                    vec3(Math.cos(a1) * r, Math.sin(a1) * r, zz),
                    COLORS.structure);
            }
        }

        // ---- bolts: short bright segments flying ahead ----
        for (const b of this.bolts) {
            const tail = vec3(b.p.x, b.p.y, b.p.z - 26);
            vr.worldEdge(cam, b.p, tail, COLORS.paleYellow);
            vr.worldEdge(cam, b.p, tail, COLORS.paleYellow);
        }

        // ---- cockpit + reticle ----
        this.hud.draw(t, this._lastDt || 0.016, this.controls.sx, this.controls.sy, this.reticleLag, this.invuln);

        this._frameLines = vr.lineCount;
    }

    /** Draws a wireframe model at a world position (simple Y-axis spin). */
    _renderModel(m: Model, pos: Vec3, scale: number, spin: number, color: number, _fadeMul?: number): void {
        const cam = this.cam;
        const verts = m.verts.map((v): Vec3 => {
            // simple Y-axis spin
            const cs = Math.cos(spin), sn = Math.sin(spin);
            const x = v.x * cs - v.z * sn;
            const z = v.x * sn + v.z * cs;
            return vec3(pos.x + x * scale, pos.y + v.y * scale, pos.z + z * scale);
        });
        for (const [i, k] of m.edges) {
            this.vr.worldEdge(cam, verts[i], verts[k], color);
        }
    }

    /** Draws a rock: the silhouette ring with dark fill, plus the facet chords. */
    _renderRock(rk: Rock): void {
        const cam = this.cam;
        // screen-plane spin (classic vector asteroid): rotate the ring in
        // the XY plane, tiny z wobble. The ring is the silhouette itself.
        const cs = Math.cos(rk.spinA), sn = Math.sin(rk.spinA);
        const wob = Math.cos(rk.spinA * 0.37) * 0.08;
        const v = rk.model.verts.map(p => vec3(
            rk.x + (p.x * cs - p.y * sn) * rk.r,
            rk.y + (p.x * sn + p.y * cs) * rk.r,
            rk.z + (p.z + wob) * rk.r
        ));
        // silhouette: the ring verts, in ring order — dark fill occludes
        // stars behind, stroke gives the outline (fillPoints is a strict
        // polygon fill; the near-plane patch in worldLoop handles clipping)
        this.vr.worldLoop(cam, v.slice(0, rk.model.ringCount), COLORS.grey, 1);
        // facet chords on top (the 3 "cracks")
        for (const [i, k] of rk.model.edges) {
            if (i >= rk.model.ringCount || k >= rk.model.ringCount) {
                this.vr.worldEdge(cam, v[i], v[k], COLORS.grey);
            }
        }
    }

    /** Mirrors score/best/shields/wave/distance and the perf lines to the page HUD. */
    updateUI(): void {
        if (window.updateStats) {
            window.updateStats(this.score, this.highScore, this.ships, this.wave,
                Math.floor(this.distance / 100), this._fps || 0, this._frameLines || 0);
        }
    }
}

export type { HiveStrikeScene };

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: W, height: H,
    backgroundColor: '#000000',
    scene: HiveStrikeScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// the contract's game handle (window.svGame): the contract drives
// getParentBounds()+scale.refresh() through it on every relayout — without it
// the canvas keeps its boot size whenever the root changes (pad toggles)
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

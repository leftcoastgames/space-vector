/**
 * regolith — the core scene: the sortie loop over the streaming strip.
 * Produces: RegolithScene — sorties, landing judgment, the drill/radar/deposit wiring, the landing camera, HUD and the window.__rg devkit bridge.
 * Consumes: terrain, run, config, deposits/drill/radar, lander/predictor/sound/fx/controls, the sv-core helpers.
 */
import { Regolith, LEVELS, W, H, VIEW_W, VIEW_H } from './terrain.js';
import { getRun, resetRun } from './run.js';
import { SHIPS, DEPOSITS, DRILL, BURIAL } from './config.js';
import { DepositLayer, resolveDeposits, getDeposit, tickExposure, liveMassKg, claimDead, drainMass } from './deposits.js';
import { newDrillState, stepDrill, coolDrill, claimUnderProbe } from './drill.js';
import { RadarState } from './radar.js';
import { Lander, LAND_VERDICTS, THRESH } from './lander.js';
import { Predictor } from './prediction.js';
import { SoundManager } from './sound.js';
import { TwinkleFX } from './fx.js';
import { Controls } from './controls.js';
import { loadHighScore, saveHighScore, assetError, fatal, errorMessage } from './sv-core.js';
import type { ShipSpec, WorldSpec } from './config.js';
import type { RunState } from './run.js';
import type { LevelSpec } from './terrain.js';
import type { DrillState } from './drill.js';
import type { ResolvedDeposit } from './deposits.js';
import type { Margin } from './prediction.js';
import type { Leg, LocalPt } from './lander.js';
import type { RgState, RgDrill, RgJournalStats, RgRadar, RgDeposit } from './page.js';

// Scene launch data (index.html / scene.restart pass nothing today).
interface SceneData {
    level?: number;
    score?: number;
}

// the volatile ignition flash caption (M3a): the cause, and when it clears
interface IgniteFlash {
    text: string;
    until: number;
}

// buildLevelGeometry() reads this.h, which RegolithScene does not declare. The
// member is typed as a number only so the original's subtraction type-checks:
// at runtime it is absent (undefined - top = NaN) and the local is never used.
type SceneWithLegacyH = { h: number };

// The scene's flow states. 'LANDED' is never assigned anywhere (touchdown
// keeps the sortie PLAYING) but fx.js compares against it -- kept so that
// comparison stays legal and behaves exactly as before (always false).
export type GameState = 'READY' | 'PLAYING' | 'RESULT' | 'CRASHED' | 'LANDED';

const COLOR = {
    ui: 0x00ffcc,
    warn: 0xffcc00,
    danger: 0xff4444
};

// landing camera tuning (M1f rework): the zoom range + the low-and-slow gate.
// altMax 140px at a clean 26px/s descent ~= 5s of zoom-in lead ("the last few
// seconds of a landing"); spdMax 40px/s covers clean approaches (vy 26 + vx 20
// ~= 33) while excluding fast low passes.
const CAM_ZOOM_OUT = VIEW_W / W;   // 0.5: the min-zoom full-strip view
const CAM_ZOOM_IN = 2.0;           // the landing view
const CAM_ALT_MAX = 140;           // px AGL where the zoom-in gate starts opening
const CAM_SPD_MAX = 40;            // px/s speed where the gate starts opening

class RegolithScene extends Phaser.Scene {
    declare level: number;
    declare score: number;
    declare highScore: number;
    declare run: RunState;         // the run outlives probes (M1d)
    declare sorties: number;
    declare world: WorldSpec;      // world spec: geology + gravPx (M2c)
    declare ship: ShipSpec;        // ship spec: thrust/mass/Isp (M2c)
    declare legsYielded: number;
    declare gameState: GameState;
    declare levelConf: LevelSpec;
    declare padG: Phaser.GameObjects.Graphics;
    declare uiG: Phaser.GameObjects.Graphics;
    declare terrain: Regolith;
    declare twinkle: TwinkleFX;
    declare predictor: Predictor;
    declare controls: Controls;
    declare lander: Lander | null;     // null between sorties (reissueProbe)
    declare landingTimer: number;
    declare winnerTimer: number;
    declare deathTimer: number;
    declare warningFlash: number;
    declare labelPool: Record<string, Phaser.GameObjects.Text>;
    declare titleText: Phaser.GameObjects.Text;
    declare levelNameText: Phaser.GameObjects.Text;
    declare promptText: Phaser.GameObjects.Text;
    declare resultText: Phaser.GameObjects.Text;
    declare resultSubText: Phaser.GameObjects.Text;
    declare nextText: Phaser.GameObjects.Text;
    declare camCX: number;
    declare camCY: number;
    declare camZoom: number;
    declare followX: number;        // window-slide target (probe x when playing)
    declare soundManager: SoundManager;
    // created by buildLevelGeometry(), which create() runs before anything
    // else can observe the scene; never assigned null
    declare depositLayer: DepositLayer;
    declare radar: RadarState;
    declare drill: DrillState;
    declare drillEnabled: boolean;
    declare radarGfx: Phaser.GameObjects.Graphics;
    // per-sortie caches that are read before their first write (undefined is
    // falsy, exactly as in the original); never assigned null
    declare lastVerdict: number | undefined;
    declare touchToasted: boolean | undefined;
    declare fullCued: boolean | undefined;
    declare burialWarned: boolean | undefined;
    declare marginT: number | undefined;
    declare ascentMarginState: Margin | undefined;
    declare igniteFlash: IgniteFlash | undefined;

    constructor() {
        super('regolith');
    }

    /** Registers the asset-load error handler (any failure raises the fatal overlay). */
    preload(): void {
        this.load.on('loaderror', (file: Phaser.Loader.File): void => {
            assetError(file);
        });
    }

    /** Builds the run-carrying scene: terrain, subsystems, input, texts, camera and the devkit bridge. */
    create(data: SceneData = {}): void {
        try {
            this.level = data.level || 1;
            this.score = data.score || 0;
            this.highScore = 0;
            this.run = getRun();            // the run outlives probes (M1d)
            this.sorties = this.run.sorties;
            this.world = this.run.world;    // world spec: geology + gravPx (M2c)
            this.ship = SHIPS.RL1;          // ship spec: thrust/mass/Isp (M2c)
            this.legsYielded = 0;
            this.highScore = loadHighScore('regolithHighScore');

            this.gameState = 'READY';
            this.levelConf = LEVELS[this.level] || LEVELS[1];

            // graphics layers (depth: stars -10, terrain 2, beacons 4, flame 10,
            // lander 11, scrape 12, prediction 15, verdict text 16, dust 20, ui 60)
            this.padG = this.add.graphics().setDepth(1);
            this.uiG = this.add.graphics().setDepth(60);

            this.terrain = new Regolith(this);
            this.buildLevelGeometry();

            this.twinkle = new TwinkleFX(this);
            this.twinkle.createStars(100);

            this.predictor = new Predictor(this);

            this.controls = new Controls(this);
            this.controls.onAdvance = () => this.advance();
            // non-null: the game is created with keyboard input enabled (default), so the plugin exists
            this.input.keyboard!.on('keydown-ENTER', () => this.requestRestart());
            // non-null: same keyboard plugin as above
            this.input.keyboard!.on('keydown-SPACE', () => this.advance());

            this.lander = null;
            this.landingTimer = 0;
            this.winnerTimer = 0;
            this.deathTimer = 0;
            this.warningFlash = 0;

            // text pool for per-frame labels (verdict + PNR)
            this.labelPool = {};

            this.titleText = this.add.text(VIEW_W / 2, 210, 'REGOLITH', { fontFamily: 'Courier New', fontSize: '48px', color: '#00ffcc' }).setOrigin(0.5).setDepth(61);
            this.levelNameText = this.add.text(VIEW_W / 2, 260, this.levelConf.name, { fontFamily: 'Courier New', fontSize: '18px', color: '#ffffff' }).setOrigin(0.5).setDepth(61);
            this.promptText = this.add.text(VIEW_W / 2, 300, 'CLICK OR TAP TO LAUNCH', { fontFamily: 'Courier New', fontSize: '20px', color: '#ffffff' }).setOrigin(0.5).setDepth(61);

            this.resultText = this.add.text(VIEW_W / 2, 240, '', { fontFamily: 'Courier New', fontSize: '36px', color: '#ffffff' }).setOrigin(0.5).setDepth(61).setVisible(false);
            this.resultSubText = this.add.text(VIEW_W / 2, 285, '', { fontFamily: 'Courier New', fontSize: '16px', color: '#aaaaaa', align: 'center' }).setOrigin(0.5).setDepth(61).setVisible(false);
            this.nextText = this.add.text(VIEW_W / 2, 330, 'CLICK OR TAP TO CONTINUE', { fontFamily: 'Courier New', fontSize: '16px', color: '#00ffcc' }).setOrigin(0.5).setDepth(61).setVisible(false);

            // single camera: it renders the 2x world zoomed, and the HUD layer
            // is drawn each frame in world space with the camera transform
            // folded in (uiG.setPosition/setScale + layoutUI), so the HUD
            // stays screen-sized at every zoom. Horizontal centering starts on
            // the spawn region; the strip is infinite so there is no x clamp.
            const spawnX = this.levelConf.spawn.x;
            this.cameras.main.setZoom(CAM_ZOOM_OUT);
            this.cameras.main.centerOn(spawnX, H / 2);
            this.camCX = spawnX; this.camCY = H / 2; this.camZoom = CAM_ZOOM_OUT;
            this.followX = spawnX;   // window-slide target (probe x when playing)

            this.soundManager = new SoundManager(this);
            // the pause menu's VOLUME knob (sv-embed v7)
            window.svVolume = { master: (v: number): void => this.soundManager.setVolume(v) };
            this.events.once('shutdown', () => this.soundManager.destroy());

            this.refreshHUD();
            window.gameLoaded = true;
            window.__rgScene = this; // debug/testing bridge
            // devkit bridge (tools/regolith-devkit harnesses): deterministic
            // digests + snapshots for scenario asserts. Queried only by tests;
            // inert in normal play. House pattern: hivestrike's window.__hive.
            // The literal is typed as RgBridge (page.d.ts) through the window.__rg declaration.
            const rgScene = this;
            window.__rg = {
                version: 1,
                scene: rgScene,
                // readable snapshot for T2 scenario assertions
                state(): RgState {
                    const s = rgScene, L = s.lander;
                    return {
                        gameState: s.gameState, level: s.level, score: s.score,
                        lastVerdict: s.lastVerdict != null ? s.lastVerdict : null,
                        elapsedS: +(s.run.elapsedS || 0).toFixed(1),
                        sorties: s.sorties, highScore: s.highScore,
                        plume: !!(s.terrain && s.terrain.plume),
                        lander: L ? {
                            x: +L.x.toFixed(2), y: +L.y.toFixed(2),
                            vx: +L.vx.toFixed(2), vy: +L.vy.toFixed(2),
                            angle: +L.angle.toFixed(4), spool: +L.spool.toFixed(3),
                            onGround: L.onGround, dead: L.dead,
                            legYields: L.legs.filter((l) => l.yield).length,
                            fuelKg: +L.fuelKg.toFixed(1), cargoKg: L.cargoKg,
                            massKg: +L.massKg.toFixed(1),
                            // BINGO: fuel needed to climb to the banking
                            // ceiling at the current mass (the gauge tick);
                            // canBank false = the tick is unreachable-red
                            bingoKg: (s.gameState === 'PLAYING' && s.ascentMarginState)
                                ? +(Math.max(0, s.ascentMarginState.reached
                                    ? L.fuelKg - s.ascentMarginState.fuelLeftKg
                                    : L.fuelKg)).toFixed(1)
                                : null,
                            canBank: (s.gameState === 'PLAYING' && s.ascentMarginState)
                                ? !!s.ascentMarginState.reached : null,
                        } : null,
                    };
                },
                // drill state (M3e): engagement, live rate/heat, hold mass
                drill(): RgDrill {
                    const s = rgScene, d = s.drill;
                    return {
                        engaged: !!(d && d.engaged),
                        claimId: d && d.engaged ? d.engaged.id : null,
                        rate: d ? +(d.rate || 0).toFixed(2) : 0,
                        heat: d ? +(d.heat || 0).toFixed(2) : 0,
                        enabled: s.drillEnabled !== false,
                        cargoKg: s.lander ? s.lander.cargoKg : null,
                    };
                },
                journalStats(): RgJournalStats | null {
                    const t = rgScene.terrain;
                    return t && t.journalStats ? t.journalStats() : null;
                },
                // radar state (M3c): charges, recharge progress, live fronts
                radar(): RgRadar | null {
                    const r = rgScene.radar;
                    return r ? {
                        charges: r.charges,
                        recharge: +r.recharge.toFixed(2),
                        wavefronts: r.wavefronts.map((w) => ({ x: Math.round(w.x), y: Math.round(w.y), r: Math.round(w.r) })),
                    } : null;
                },
                // claim markers (M3b/M3d): resolved view for T2 assertions --
                // optional span (default: the window), LIVE boil-off mass
                deposits(x0Opt?: number, x1Opt?: number): RgDeposit[] | null {
                    const s = rgScene;
                    if (!s.terrain || !s.world) return null;
                    const x0 = x0Opt != null ? x0Opt : s.terrain.winX0;
                    const x1 = x1Opt != null ? x1Opt : x0 + s.terrain.winCols;
                    const now = s.run.elapsedS;
                    return resolveDeposits(s.run, s.world.seed, x0, x1, s.world)
                        .map((d) => ({ id: d.id, type: d.type, cx: +d.cx.toFixed(1),
                            baseKg: d.baseKg != null ? d.baseKg : d.massKg,
                            massKg: +liveMassKg(d, now).toFixed(2),
                            halfLifeS: d.halfLifeS,
                            discovered: !!d.discovered, exposed: d.exposedAtS != null,
                            dead: claimDead(d, now), erupts: d.erupts }));
                },
                // fresh run: resets run state and restarts the scene on it
                // (debug/title-screen seam; the only remaining scene.restart)
                newRun(): RunState {
                    resetRun();
                    rgScene.scene.restart();
                    return getRun();
                },
                // FNV-1a over quantized terrain surface + material + dust count:
                // relational persistence checks (hash equal before/after scroll,
                // unchanged across probe death). Not stable across runs — the
                // run-to-run identity net lives in the Node simtrace harness.
                terrainHash(): string | null {
                    const t = rgScene.terrain;
                    if (!t || !t.hcol) return null;
                    let h = 0x811c9dc5;
                    const byte = (b: number): void => { h ^= b & 255; h = Math.imul(h, 16777619) >>> 0; };
                    for (let i = 0; i < t.hcol.length; i++) {
                        const v = Math.round(t.hcol[i] * 4) | 0;
                        byte(v & 255); byte((v >>> 8) & 255); byte(t.mat[i]);
                    }
                    if (t.dust) {
                        const c = t.dust.count | 0;
                        byte(c & 255); byte((c >>> 8) & 255); byte((c >>> 16) & 255);
                    }
                    return (h >>> 0).toString(16);
                },
            };
        } catch (err) {
            console.error('Scene create() failed:', err);
            fatal(errorMessage(err));
        }
    }

    // ----- level geometry helpers -----

    /** Builds the strip (with the run's journals), the deposit/radar/drill state and the pad outlines. */
    buildLevelGeometry(): void {
        // the strip: infinite, deterministic, pads embedded as structures.
        // Journals come from the run (M1d): carried across probe reissue so
        // your digging outlives your landings, and re-attached post-build so
        // run and terrain share one journal Map.
        this.terrain.buildStrip(this.run.world, this.levelConf.spawn.x, this.run.journals);
        this.depositLayer = new DepositLayer(this, this.run);   // claim markers (M3b)
        this.radar = new RadarState();                          // ping charges + wavefronts (M3c)
        this.drill = newDrillState();                           // extraction state (M3e)
        this.drillEnabled = true;                               // touch DRILL toggle (§6.5)
        this.radarGfx = this.add.graphics().setDepth(7);        // wavefront rings, world space
        this.run.journals = this.terrain.journals;
        // pad marker slabs sit ON the terrain (drawn under dust)
        this.padG.clear();
        let level = this.levelConf;
        if (level.pads) {
            for (let p of level.pads) {
                // as (x2): the original reads this.h, a member the scene does not have, so depth is
                // NaN and never used; the statement is kept verbatim (its initializer is not provably pure)
                let depth = (this as unknown as SceneWithLegacyH).h - p.top; // 468 -> 600 - 468 = 132
                void depth;
                this.padG.lineStyle(2, 0x00ffcc, 0.9);
                this.padG.lineBetween(p.x0, p.top, p.x1, p.top);
                // pad fill rendered by the CA bedrock; just outline it
            }
        }
    }

    // ----- flow -----

    /** Menu tap-through: launch or continue from a result. */
    advance(): void {
        if (this.gameState === 'READY') { this.startSortie(); return; }
        if (this.gameState === 'RESULT') this.continueFromResult();
    }

    /** Leaves the title screen: fresh charges, cold drill, a new probe at the spawn. */
    startSortie(): void {
        this.titleText.setVisible(false);
        this.levelNameText.setVisible(false);
        this.promptText.setVisible(false);
        this.soundManager.resume();

        let sp = this.levelConf.spawn;
        this.radar.reset();                     // fresh probe, fresh charges
        this.drill = newDrillState();           // fresh probe, cold drill
        this.touchToasted = false;
        this.lander = new Lander(this, sp.x, sp.y, sp.vx, sp.vy);
        this.gameState = 'PLAYING';
        this.run.sorties++;
        this.sorties = this.run.sorties;
        window.svAnnounce?.(`Sortie ${this.run.sorties} launched.`);   // a11y #27
        this.landingTimer = 0;
        this.refreshHUD();
    }

    /** R abandons the probe and reissues a fresh one (same world, same journals). */
    requestRestart(): void {
        if (this.gameState === 'PLAYING' || this.gameState === 'RESULT') {
            // R abandons the probe and reissues a fresh one -- same world, same
            // journals (the run persists; only __rg.newRun() starts a new run)
            this.reissueProbe();
        }
    }

    // M1d: reissue the probe WITHOUT touching the world. The terrain (and its
    // journals) persist across probes -- your crater outlives your landings.
    // No scene.restart anywhere in the sortie loop anymore; scene.restart is
    // reserved for a full run reset (currently only __rg.newRun()).
    /** Reissues the probe WITHOUT touching the world — your crater outlives your landings. */
    reissueProbe(): void {
        this.soundManager.stopEngine();
        this.soundManager.setRcs(false);
        this.terrain.clearPlume();
        if (this.lander) { this.lander.destroy(); this.lander = null; }
        this.hideLabels();
        this.resultText.setVisible(false);
        this.resultSubText.setVisible(false);
        this.nextText.setVisible(false);
        this.titleText.setText('SORTIE ' + (this.run.sorties + 1)).setVisible(true);
        this.levelNameText.setText(this.run.world.name).setVisible(true);
        this.promptText.setText('CLICK OR TAP TO LAUNCH').setVisible(true);
        this.gameState = 'READY';
        this.followX = this.levelConf.spawn.x;
        this.refreshHUD();
    }

    /** A skid corner over-stressed: count it, sound it, caption it. */
    onLegYield(leg: Leg): void {
        // a skid corner over-stressed on touchdown: that corner loses grip
        this.legsYielded++;
        this.soundManager.playLegYield();
        window.svAnnounce?.('Hull stress — a strut yielded.');   // a11y #27
        // non-null (x2): only Lander.integrate() calls this, so the scene's lander exists
        this.showFloatText(legMountX(this.lander!, leg), this.lander!.y + 20, 'HULL STRESS', 0xff8800);
    }

    /** Hull contact: a fast impact ends the sortie, a gentle belly contact bounces. */
    hullImpact(p: LocalPt): void {
        if (this.gameState !== 'PLAYING') return;
        // non-null (x5): only Lander.integrate() calls this, so the scene's lander exists
        let speed = Math.hypot(this.lander!.vx, this.lander!.vy);
        if (speed > 40) {
            this.finishCrash(p);
        } else {
            // gentle belly contact: bounce off lightly, keep flying
            this.lander!.vy = -Math.abs(this.lander!.vy) * 0.25;
            this.lander!.y -= 2; // non-null: same caller invariant as above
        }
    }

    /** Climbed out of the world top: the haul is banked and the sortie ends clean. */
    finishBanked(): void {
        // M2f: climbed out of the world top -- the haul is banked aboard the
        // off-screen ship. Score is purely banked cargo value (M3 wires the
        // volatile prices; at M2 the hold is empty, so banking is a clean
        // sortie end and the reissue flow takes over).
        this.terrain.clearPlume();
        this.soundManager.stopEngine();
        this.showResult('BANKED', '#66ff66', 'HAUL SECURED -- CLIMB AND REPEAT', false);
        window.svAnnounce?.('Banked — haul secured.');   // a11y #27
        this.refreshHUD();
    }

    /** Crash: crater, sound, the high-score checkpoint and the result screen. */
    finishCrash(p: LocalPt, cause: string = 'HULL INTEGRITY LOST'): void {
        this.gameState = 'CRASHED';
        // non-null: every caller holds a probe (hullImpact via Lander.integrate, the lander-guarded
        // checkLanding / burial branches, and onVolatileIgnite's own `this.lander &&` test)
        this.lander!.dead = true;
        this.terrain.clearPlume();
        this.terrain.explosion(p.x, p.y, 16);
        this.soundManager.stopEngine();
        this.soundManager.playCrash();
        this.saveHighScore();
        this.showResult('CRASHED', '#ff4444', cause, true);
        window.svAnnounce?.(`Crashed — ${cause}.`);   // a11y #27
        this.refreshHUD();
    }

    // radar ping (M3c): X / the PING button. Fires from the probe's position;
    // the crossing reveal happens in update() when the wavefront passes a claim.
    /** Fires a radar charge from the probe's position. */
    tryPing(): void {
        if (this.gameState !== 'PLAYING' || !this.lander) return;
        const w = this.radar.fire(this.lander.x, this.lander.y);
        if (w) this.soundManager.playPing();
    }

    // volatile ignition (M3a): terrain has already blasted the pocket; the
    // scene's job is legibility (§4.1: the death names its cause in one line)
    // and the physical consequence -- a probe inside the blast dies of it.
    /** Volatile ignition: the cause caption plus the physical consequence (a probe in the blast dies of it). */
    onVolatileIgnite(x: number, y: number, label: string): void {
        if (this.gameState !== 'PLAYING') return;
        this.igniteFlash = { text: label + ' IGNITION', until: this.time.now + 1200 };
        window.svAnnounce?.(label + ' ignition.');   // a11y #27
        if (this.lander && Math.hypot(this.lander.x - x, this.lander.y - y) < 48) {
            this.finishCrash({ x: this.lander.x, y: this.lander.y }, label + ' IGNITION');
        }
    }

    /** Touchdown: the verdict becomes a caption and a sound — the probe stays down and controllable (M3e). */
    touchdown(verdict: number): void {
        // M3e: a safe landing is no longer sortie-terminal -- the loop is
        // land, drill, lift, bank (§4.4; §6.5 makes DRILLING a sub-state of
        // landed). The verdict becomes information: a caption, a sound, and
        // the probe stays down on its skids, controllable. Only a crash or
        // banking ends the sortie now. The old pad-landing score retires with
        // it -- the design's score ruling is purely banked cargo value (3f).
        // non-null: every caller runs inside a `this.lander` truthy branch
        const L = this.lander!;
        if (this.touchToasted) return;
        this.touchToasted = true;
        if (verdict === LAND_VERDICTS.VSAFE) {
            this.soundManager.playTouchdown();
            this.showFloatText(L.x, L.y - 44, 'TOUCHDOWN -- CLEAN', 0x66ff66);
            window.svAnnounce?.('Touchdown — clean.');   // a11y #27
        } else if (verdict === LAND_VERDICTS.VDAMAGED) {
            this.soundManager.playDamage();
            this.showFloatText(L.x, L.y - 44,
                this.legsYielded > 0 ? 'HARD -- ' + this.legsYielded + ' STRUT(S)' : 'HARD LANDING', 0xff8800);
            window.svAnnounce?.(this.legsYielded > 0   // a11y #27
                ? `Hard landing — ${this.legsYielded} strut(s) stressed.` : 'Hard landing.');
        } else {
            this.soundManager.playTouchdown();
            this.showFloatText(L.x, L.y - 44, 'TOUCHDOWN', 0x9fe8ff);
            window.svAnnounce?.('Touchdown.');   // a11y #27
        }
        this.refreshHUD();
    }

    /** Table 4's geode wildcard: pure physics — blast, carve, dust and a ridable proximity launch. */
    punctureGeode(claim: ResolvedDeposit): void {
        // Table 4's geyser wildcard: the puncture is pure physics -- blast,
        // carve, dust, and a proximity impulse that can be ridden as a free
        // launch or turned into a crash. No direct damage: the world's
        // hazards are all physics here, just like the drones' soft push.
        // non-null: every caller runs inside a `this.lander` truthy branch
        const L = this.lander!;
        const dx = Math.round(L.x), sy = this.terrain.surfaceYAt(dx);
        this.terrain.explosion(dx, sy + 12, 26);
        this.terrain.carve(dx, sy + 16, 12, false);
        this.soundManager.playCrash();
        if (L.anchored) L.unAnchor();          // the blast releases the pin
        L.vy = -DRILL.geodeImpulse;
        L.vx += (Math.random() - 0.5) * 30;
        L.onGround = false;
        this.run.depositState.set(claim.id, { ...claim, puncturedAt: this.run.elapsedS });
        this.showFloatText(L.x, L.y - 60, 'GEODE ERUPTION', 0xffcc66);
        window.svAnnounce?.('Geode eruption.');   // a11y #27
    }


    /** Shows the result screen (a beat before click-through re-arms). */
    showResult(title: string, color: string, sub: string, isDeath: boolean): void {
        this.resultText.setText(title).setColor(color).setVisible(true);
        this.resultSubText.setText(sub).setVisible(true);
        this.resultSubText.setColor(isDeath ? '#ff8888' : '#cccccc');
        this.nextText.setVisible(true);
        this.gameState = 'RESULT';
        this.winnerTimer = 0;
        // give the terrain a beat to settle before the click-through
        this.input.enabled = false;
        this.time.delayedCall(700, (): void => { this.input.enabled = true; });
    }

    /** Continues from a result screen: a fresh probe, same world. */
    continueFromResult(): void {
        this.reissueProbe();
    }

    /** Persists the score when it beats the stored best. */
    saveHighScore(): void {
        if (this.score > this.highScore) {
            this.highScore = this.score;
            saveHighScore('regolithHighScore', this.highScore);
        }
    }

    /** A screen-anchored float text at the ship's projected position. */
    showFloatText(x: number, y: number, str: string, color: number): void {
        // screen-anchored: created at the ship's projected position, scaled
        // to stay 1:1 on screen for the life of the float
        let s = this.uiScale();
        let t = this.add.text(this.uiX(x), this.uiY(y), str, { fontFamily: 'Courier New', fontSize: '14px', color: '#' + color.toString(16).padStart(6, '0') }).setOrigin(0.5).setScale(s).setDepth(70);
        this.tweens.add({ targets: t, y: t.y - 24 * s, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    // label pool used by the predictor (avoids per-frame text churn).
    // Labels anchor to world-space markers, so they render on the zoomed
    // gameplay camera alongside the diamonds and rings.
    /** The predictor's label pool (one text per world-space marker key). */
    resetTextPool(key: string, str: string, color: number, x: number, y: number): Phaser.GameObjects.Text {
        let t = this.labelPool[key];
        let css = '#' + color.toString(16).padStart(6, '0');
        if (!t || !t.active) {
            t = this.add.text(x, y, str, { fontFamily: 'Courier New', fontSize: '12px', color: css }).setOrigin(0, 0.5).setDepth(16);
            this.labelPool[key] = t;
        } else {
            t.setText(str).setColor(css).setPosition(Math.round(x), Math.round(y));
        }
        t.visible = true;
        return t;
    }

    /** Hides every pooled label. */
    hideLabels(): void {
        for (let k in this.labelPool) this.labelPool[k].visible = false;
    }

    /** Hides one pooled label by key. */
    hidePoolLabel(key: string): void {
        let t = this.labelPool[key];
        if (t) t.visible = false;
    }

    // ----- screen-space UI helpers -----
    // Phaser pivots zoom at the view center: a world point renders at
    // screen = (world - (scroll + VIEW/2)) * zoom + VIEW/2. These map
    // screen-space HUD coords to the world coordinates that project there,
    // and uiScale keeps UI elements 1:1 on screen at any zoom.
    /** Screen-space HUD x -> the world coordinate that projects there. */
    uiX(sx: number): number {
        const c = this.cameras.main;
        return c.scrollX + VIEW_W / 2 + (sx - VIEW_W / 2) / c.zoom;
    }
    /** Screen-space HUD y -> the world coordinate that projects there. */
    uiY(sy: number): number {
        const c = this.cameras.main;
        return c.scrollY + VIEW_H / 2 + (sy - VIEW_H / 2) / c.zoom;
    }
    uiScale(): number { return 1 / this.cameras.main.zoom; }

    /** Re-places the title/result texts for the current camera zoom. */
    layoutUI(): void {
        let s = this.uiScale();
        let place = (t: Phaser.GameObjects.Text, sx: number, sy: number): void => { if (t) { t.setPosition(this.uiX(sx), this.uiY(sy)); t.setScale(s); } };
        place(this.titleText, VIEW_W / 2, 210);
        place(this.levelNameText, VIEW_W / 2, 260);
        place(this.promptText, VIEW_W / 2, 300);
        place(this.resultText, VIEW_W / 2, 240);
        place(this.resultSubText, VIEW_W / 2, 285);
        place(this.nextText, VIEW_W / 2, 330);
    }


    // ----- per-frame -----

    /** The frame: run clock, radar, drill, burial, landing checks, the two-state camera and the HUD. */
    override update(time: number, delta: number): void {
        // frame-delta guard: a non-finite or negative delta (Phaser's first
        // frame after a context loss can deliver one) would poison the whole
        // sim with NaN in a single pass -- skip the frame instead.
        let dt = Math.min(delta / 1000, 0.05);
        if (!Number.isFinite(dt) || dt <= 0) return;

        this.run.elapsedS += dt;   // the run clock (M3d): decay reads are closed-form off it
        this.twinkle.update(time, dt);
        this.terrain.slideTo(this.followX);   // window follows the probe (page-granular)
        if (this.depositLayer) this.depositLayer.update(time);   // claim markers (M3b)
        // radar (M3c): wavefronts advance; a claim the front crosses flips its
        // discovered flag IN THE RUN (survives reissue) and chirps back -- the
        // reveal blip's pitch scales with the pocket's mass (size is audible).
        if (this.gameState === 'PLAYING' && this.radar) {
            const revealed = this.radar.update(dt,
                (x0, x1) => resolveDeposits(this.run, this.world.seed, x0, x1, this.world),
                (x) => this.terrain.surfaceYAt(x | 0));
            for (const d of revealed) {
                const live = getDeposit(this.run, this.world.seed, d.id, this.world, d.cx - 400, d.cx + 400);
                if (live) live.discovered = true;
                this.soundManager.playReveal(1 + 1.5 / Math.max(20, d.massKg));
            }
            const rg = this.radarGfx;
            rg.clear();
            for (const w of this.radar.wavefronts) {
                const fade = Math.max(0, 1 - w.r / this.radar.tune.maxR);
                rg.lineStyle(2, 0x7fd4ff, 0.25 + 0.45 * fade);
                rg.strokeCircle(w.x, w.y, w.r);
            }
        }
        // boil-off exposure stamping (M3d): a discovered claim whose seal has
        // broken -- any span column surfacing the volatile -- starts its
        // Table-4 half-life clock. The only per-frame decay work; the mass
        // itself is a closed-form read off run.elapsedS.
        tickExposure(this.run, this.terrain, this.world.seed, this.world, dt);
        this.terrain.update(time, dt);

        if (this.gameState === 'PLAYING' && this.lander) {
            this.followX = this.lander.x;
            this.lander.update(time, dt, this.world.gravPx);
            // banking (M2f): climbed out of the world top with upward speed
            if (this.lander.y <= 0 && this.lander.vy < 0) this.finishBanked();
            // ascent margin cache (M2e): the climb sim runs at ~2Hz, not per frame
            this.marginT = (this.marginT || 0) + dt;
            if (this.marginT >= 0.5 || this.ascentMarginState === undefined) {
                this.marginT = 0;
                this.ascentMarginState = this.predictor.ascentMargin(this.lander.fuelKg, this.lander.cargoKg);
            }
            this.predictor.update(time, dt);
            this.soundManager.updateEngine(this.lander.spool, !this.lander.dead && !this.lander.onGround);
            this.soundManager.setRcs(this.lander.rcsActive);
            // drill (M3e): engage when settled over a claim -- siphon ticks
            // through the M3d drain seam, heat can cook clathrate, geodes
            // puncture. Disengage on liftoff, dry claim or full hold.
            const dr = this.drill;
            const L2 = this.lander;
            L2.drilling = false;
            if (this.drillEnabled !== false && !dr.engaged && L2.settled()) {
                const found = claimUnderProbe(this.run, this.world.seed, this.world, L2.x);
                if (found) {
                    // non-null (latent, kept): the original dereferences the lookup without a null check
                    const stored = getDeposit(this.run, this.world.seed, found.id, this.world, found.cx - 500, found.cx + 500)!;
                    const recent = stored.puncturedAt != null && this.run.elapsedS - stored.puncturedAt < 3;
                    if (stored.erupts && !recent) this.punctureGeode(stored);
                    else if (!stored.erupts) {
                        // deployT is sticky per probe: a bounce that breaks
                        // settled() must not restart the deploy animation --
                        // the drill stays out, the siphon resumes. The drill
                        // also REVEALS what it hits: a drilled claim is
                        // discovered, so its exposure stamp can fire once the
                        // bore surfaces the volatile (the boil clock starts).
                        dr.engaged = stored; dr.fired = false;
                        stored.discovered = true;
                        this.showFloatText(L2.x, L2.y - 56, 'DRILL DEPLOYED', 0x9fe8ff);
                    }
                }
            }
            if (dr.engaged) {
                const cl = dr.engaged;
                if (!L2.settled() || claimDead(cl, this.run.elapsedS) || L2.cargoKg >= L2.shipCfg.holdCapacityKg - 0.01) {
                    dr.engaged = null;
                    this.fullCued = false;
                    this.soundManager.setDrill(0);
                } else {
                    L2.drilling = true;
                    const ev = stepDrill(dr, L2, this.terrain, cl, this.run, this.world.seed, this.world, dt);
                    this.soundManager.setDrill(dr.deployT >= DRILL.deployS ? dr.rate : 0);
                    if (ev.full && !this.fullCued) { this.fullCued = true; this.showFloatText(L2.x, L2.y - 56, 'HOLD FULL', 0xffcc66); }
                    if (ev.ignited) {
                        const ix = Math.round(cl.cx), iy = this.terrain.surfaceYAt(ix) + 10;
                        drainMass(cl, this.run.elapsedS, 1e9);   // the pocket detonates: stripped
                        this.terrain.explosion(ix, iy, 40);
                        dr.engaged = null;
                        this.soundManager.setDrill(0);
                        this.onVolatileIgnite(ix, iy, DEPOSITS.TYPES[cl.type].label);
                    }
                }
            } else {
                coolDrill(dr, dt);
                this.soundManager.setDrill(0);
            }
            // drill deploy/retract animation (the sprite tracks the state)
            L2.drillExt = (dr.engaged || L2.drilling)
                ? Math.min(1, L2.drillExt + dt / DRILL.deployS)
                : Math.max(0, L2.drillExt - dt / 0.25);
            // §6.6 boil-off hiss: exposed, live claims in the window
            this.soundManager.setHiss(this.boilHissLevel());
            // burial (M3h): an anchored probe that let a landslide feed sand over
        // its skids. Tolerable while shallow (warning); past the limit the
        // probe is buried and lost -- legible, and it was watchable the
        // whole time.
        if (this.lander.anchored && this.lander.burialPx > 0) {
            if (this.lander.burialPx >= BURIAL.dead) {
                this.finishCrash({ x: this.lander.x, y: this.lander.y }, 'BURIED');
            } else if (this.lander.burialPx >= BURIAL.warn && !this.burialWarned) {
                this.burialWarned = true;
                this.showFloatText(this.lander.x, this.lander.y - 56, 'SAND RISING -- LIFT OFF', 0xffcc66);
            }
        } else if (this.lander.burialPx < BURIAL.warn * 0.5) {
            this.burialWarned = false;
        }
        this.checkLanding(time, dt);
            this.checkFallenDust();
        } else {
            this.predictor.update(time, dt); // clears its graphics
            this.hideLabels();
            if (this.gameState === 'CRASHED') {
                // let the dust settle a moment on the death screen
                this.terrain.update(time, dt);
            }
            this.soundManager.updateEngine(0, false);
            this.soundManager.setRcs(false);
        }

        // ----- landing camera (M1f rework) -----
        // The ship is always center frame: x follows exactly (the strip is
        // infinite), y follows but clamps to the world's vertical extent so
        // the min-zoom view never floats above the sky. Zoom is TWO STATES
        // with an analog gate: it lerps toward zoomIn only while the probe is
        // both low to the ground AND slow (the last seconds of a landing) --
        // the gate itself is smooth in both, so the zoom slides continuously
        // instead of tracking a target box. Reverse is free: takeoff raises
        // speed/altitude, the gate falls, the view eases back out. Runs
        // BEFORE drawHUD/layoutUI so the HUD uses this frame's camera state.
        // centerOn is zoom-aware: scroll = center - VIEW/2 (Phaser pivots
        // zoom at the view center).
        const cam = this.cameras.main;
        let tx: number, ty: number;
        if (this.gameState === 'PLAYING' && this.lander) {
            const halfH = VIEW_H / (2 * this.camZoom);
            tx = this.lander.x;
            ty = Math.max(halfH, Math.min(H - halfH, this.lander.y));
            const agl = Math.max(0, this.terrain.surfaceY(this.lander.x) - this.lander.y - 18);
            const k = this.landingZoomK(agl, Math.hypot(this.lander.vx, this.lander.vy));
            const target = CAM_ZOOM_OUT + (CAM_ZOOM_IN - CAM_ZOOM_OUT) * k;
            // ease; zoom-out slightly faster so ascents open up promptly
            this.camZoom += (target - this.camZoom) * Math.min(1, dt * (target < this.camZoom ? 3.0 : 2.0));
        } else {
            // menus/results hold the full-map view over the probe's region
            tx = this.followX; ty = H / 2;
            this.camZoom += (CAM_ZOOM_OUT - this.camZoom) * Math.min(1, dt * 2);
        }
        this.camCX = tx; this.camCY = ty;   // the ship is center frame all the time
        cam.zoom = this.camZoom;
        cam.centerOn(this.camCX, this.camCY);

        this.drawHUD(time, dt);
        this.layoutUI();
    }

    // the landing gate: 1 when the probe is both low AND slow (zoom in), 0
    // otherwise (zoom out) -- smoothstep in both axes so the blend never
    // flaps at the thresholds. Pure function, exposed for the scenariotest.
    /** The landing-zoom gate: 1 when low AND slow (smoothstep in both axes). */
    landingZoomK(agl: number, spd: number): number {
        const smooth01 = (t: number): number => {
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            return t * t * t * (t * (t * 6 - 15) + 10);
        };
        return smooth01((CAM_ALT_MAX - agl) / CAM_ALT_MAX) * smooth01((CAM_SPD_MAX - spd) / CAM_SPD_MAX);
    }

    /** The once-per-sortie landing judgment on the settled suspension. */
    checkLanding(_time: number, dt: number): void {
        // non-null: the only caller runs inside a `this.lander` truthy branch
        let L = this.lander!;
        if (L.dead) return;

        // judged only once per sortie, on the first-contact impact state
        if (L.onGround) {
            this.landingTimer += dt;
            // settle: give the suspension a beat to absorb, then judge the sortie
            if (this.landingTimer > 0.6 && !this.touchToasted) {
                let verdict = L.assessLanding();
                this.lastVerdict = verdict;
                if (verdict === LAND_VERDICTS.VCRASHED) this.finishCrash({ x: L.x, y: L.y + 12 });
                else this.touchdown(verdict);
            }
        } else {
            // brief hops off the legs shouldn't fully reset the settle clock
            this.landingTimer = Math.max(0, this.landingTimer - dt * 1.5);
            if (this.landingTimer <= 0) this.touchToasted = false;
        }
    }

    /** Dust resting on pads slowly buries them (reserved self-inflicted hazard). */
    checkFallenDust(): void {
        // dust resting on pads slowly buries them (self-inflicted hazard)
    }

    /** The boil hiss level: exposed live claims in the window, capped. */
    boilHissLevel(): number {
        // §6.6: a soft hiss scaled to decay rate -- every exposed, live
        // claim in the window contributes; capped so a crowded strip saturates
        if (!this.terrain || !this.world) return 0;
        const x0 = this.terrain.winX0, x1 = x0 + this.terrain.winCols;
        const now = this.run.elapsedS;
        let n = 0;
        for (const d of resolveDeposits(this.run, this.world.seed, x0, x1, this.world)) {
            if (d.exposedAtS != null && !d.erupts && !claimDead(d, now)) n++;
        }
        return Math.min(1, n * 0.34);
    }

    /** Draws the HUD in world space: velocity, altitude, strut stress, fuel/cargo with BINGO, radar pips, the warnings. */
    drawHUD(time: number, _dt: number): void {
        this.uiG.clear();
        if (!this.lander) return;
        let L = this.lander;
        // HUD renders in WORLD space: every primitive is placed through the
        // uiX/uiY screen->world helpers with sizes scaled by uiScale(), so
        // the layer stays 1:1 on screen at any zoom. Drawing the geometry
        // where it visibly lives also keeps the object's render bounds
        // intersecting the camera view -- no culling surprises.
        const s = this.uiScale();
        let spd = Math.hypot(L.vx, L.vy);
        let vcol = spd > THRESH.vDamage ? COLOR.danger : (spd > THRESH.vLand ? COLOR.warn : COLOR.ui);
        // velocity vector block (screen coords 210,16)
        let vx = this.uiX(210), vy = this.uiY(16);
        this.uiG.fillStyle(vcol, 0.9);
        this.uiG.fillRect(vx, vy - s, 6 * s, 2 * s);
        let ang = Math.atan2(L.vy, L.vx);
        let dLen = Math.min(60, spd * 0.5) * s;
        this.uiG.lineStyle(2 * s, vcol, 0.9);
        this.uiG.lineBetween(vx + 8 * s, vy, vx + 8 * s + Math.cos(ang) * dLen, vy + Math.sin(ang) * dLen);
        this.uiG.fillStyle(vcol, 1);
        this.uiG.fillRect(vx + 8 * s + Math.cos(ang) * dLen - s, vy + Math.sin(ang) * dLen - s, 3 * s, 3 * s);

        // altitude AGL (measured to the skids); tick stack is fixed top-right
        let agl = Math.max(0, this.terrain.surfaceYAt(L.x | 0) - L.y - 18);
        let acol = agl < 40 ? COLOR.warn : COLOR.ui;
        this.uiG.fillStyle(acol, 0.9);
        for (let k = 0; k < 5; k++) {
            this.uiG.fillRect(this.uiX(VIEW_W - 12), this.uiY(20 + k * 5), 4 * s, 2 * s);
        }

        // strut stress bar (landing suspension load, bottom-left of the HUD cluster)
        let sx = this.uiX(12), sy = this.uiY(28);
        this.uiG.lineStyle(s, COLOR.ui, 0.6);
        this.uiG.strokeRect(sx, sy, 64 * s, 6 * s);
        let maxStress = 0;
        for (let leg of L.legs) {
            if (leg.stress > maxStress) maxStress = leg.stress;
            if (leg.yield) {
                // mark stressed skid corners with orange ticks
                this.uiG.fillStyle(0xff8800, 1);
                this.uiG.fillRect(sx + (leg.x < 0 ? 2 : 58) * s, sy - 4 * s, 4 * s, 3 * s);
            }
        }
        this.uiG.fillStyle(maxStress > 0.8 ? COLOR.danger : COLOR.ui, 0.85);
        this.uiG.fillRect(sx + s, sy + s, Math.max(0, (64 - 2) * s * Math.min(1, maxStress)), 4 * s);

        // fuel + cargo gauge cluster (M2g): two tall vertical bars with the
        // BINGO tick living inside the fuel bar. BINGO = the fuel needed to
        // climb to the banking ceiling at the CURRENT mass (the live ascent
        // solver): filling the hold pushes the tick up, jettison drops it --
        // the gauge makes the mass->fuel physics visible. Fuel under the tick
        // = you can no longer bank; bar and tick blink red.
        const fh = 120, barW = 12;
        const fx = this.uiX(VIEW_W - 150), fy = this.uiY(28);
        const cx = this.uiX(VIEW_W - 126);
        const fuelFrac = Math.max(0, Math.min(1, L.fuelKg / this.ship.fuelCapacityKg));
        const cargoFrac = Math.max(0, Math.min(1, L.cargoKg / this.ship.holdCapacityKg));
        const am = (this.gameState === 'PLAYING') ? this.ascentMarginState : null;
        const bingoKg = am ? (am.reached ? Math.max(0, L.fuelKg - am.fuelLeftKg) : L.fuelKg) : 0;
        const bingoFrac = Math.max(0, Math.min(1, bingoKg / this.ship.fuelCapacityKg));
        // crossed = fuel at/below the tick, OR the solver says the ceiling is
        // unreachable at all (tick pinned at the top — you need more than you
        // have). This is the warning state: you can no longer bank.
        const bingoCrossed = !am || !am.reached || L.fuelKg < bingoKg;
        const blink = Math.floor(time / 250) % 2 === 0;
        const warn = bingoCrossed && blink;
        // fuel bar
        this.uiG.lineStyle(s, COLOR.ui, 0.6);
        this.uiG.strokeRect(fx, fy, barW * s, fh * s);
        this.uiG.fillStyle(warn ? COLOR.danger : COLOR.ui, 0.85);
        this.uiG.fillRect(fx + s, fy + fh * s * (1 - fuelFrac) + s, (barW - 2) * s, Math.max(0, (fh - 2) * s * fuelFrac));
        // cargo bar (twin; amber = ore)
        this.uiG.lineStyle(s, COLOR.ui, 0.6);
        this.uiG.strokeRect(cx, fy, barW * s, fh * s);
        this.uiG.fillStyle(0xffd24a, 0.85);
        this.uiG.fillRect(cx + s, fy + fh * s * (1 - cargoFrac) + s, (barW - 2) * s, Math.max(0, (fh - 2) * s * cargoFrac));
        // BINGO tick: a line across the fuel bar at the climb-burn height
        const tickY = fy + fh * s * (1 - bingoFrac);
        this.uiG.lineStyle(2 * s, bingoCrossed ? (blink ? COLOR.danger : COLOR.ui) : 0xffffff, 0.95);
        this.uiG.lineBetween(fx - 2 * s, tickY, fx + barW * s + 2 * s, tickY);
        // pooled readouts: combined fuel/cargo line under the bars, BINGO
        // (with its kg figure) riding at the tick height, right of the bars
        const underY = this.uiY(28 + fh + 6);
        if (this.labelPool['fuel']) {
            this.labelPool['fuel'].setPosition(fx, underY).setScale(s)
                .setText('FUEL ' + Math.round(L.fuelKg) + 'kg  CARGO ' + Math.round(L.cargoKg) + 'kg')
                .setColor(warn ? '#ff4444' : '#00ffcc').setVisible(true);
        } else {
            this.labelPool['fuel'] = this.add.text(fx, underY, 'FUEL ' + Math.round(L.fuelKg) + 'kg  CARGO ' + Math.round(L.cargoKg) + 'kg', { fontFamily: 'Courier New', fontSize: '11px', color: '#00ffcc' }).setOrigin(0).setScale(s).setDepth(62);
        }
        // radar charge pips (M3c): the information budget, visible at a glance
        if (this.radar) {
            const pips = '◆'.repeat(this.radar.charges)
                + '◇'.repeat(this.radar.tune.max - this.radar.charges);
            const pct = this.radar.charges < this.radar.tune.max
                ? Math.round((this.radar.recharge / this.radar.tune.rechargeS) * 100) : 0;
            const pingText = 'PING ' + pips + (pct ? ' ' + pct + '%' : '');
            const px = this.uiX(VIEW_W - 150), py = this.uiY(28 + fh + 22);
            if (this.labelPool['ping']) {
                this.labelPool['ping'].setPosition(px, py).setScale(s).setText(pingText).setVisible(true);
            } else {
                this.labelPool['ping'] = this.add.text(px, py, pingText, { fontFamily: 'Courier New', fontSize: '11px', color: '#7fd4ff' }).setOrigin(0).setScale(s).setDepth(62);
            }
        }
        const bingoText = 'BINGO ' + Math.round(bingoKg) + 'kg';
        const bingoColor = bingoCrossed ? '#ff4444' : '#ffffff';
        if (this.labelPool['ascent']) {
            this.labelPool['ascent'].setPosition(cx + barW + 8, tickY - 6).setScale(s)
                .setText(bingoText).setColor(bingoColor).setVisible(true);
        } else {
            this.labelPool['ascent'] = this.add.text(cx + barW + 8, tickY - 6, bingoText, { fontFamily: 'Courier New', fontSize: '11px', color: '#ffffff' }).setOrigin(0).setScale(s).setDepth(62);
        }

        // dust opacity warning: sensors fouled
        if (this.gameState === 'PLAYING') {
            let occl = this.dustOcclusionNear(L.x, L.y);
            if (occl > 0.12) {
                let blink = Math.floor(time / 250) % 2 === 0;
                this.uiG.fillStyle(blink ? COLOR.danger : COLOR.warn, 0.8);
                this.uiG.fillRect(this.uiX(VIEW_W / 2 - 92), this.uiY(8), 184 * s, 14 * s);
                if (this.labelPool['sensors']) {
                    let lt = this.labelPool['sensors'];
                    lt.setPosition(this.uiX(VIEW_W / 2 - 86), this.uiY(10)).setScale(s).setText('SENSORS FOULED').setColor('#000000').setVisible(true);
                } else {
                    this.labelPool['sensors'] = this.add.text(this.uiX(VIEW_W / 2 - 86), this.uiY(10), 'SENSORS FOULED', { fontFamily: 'Courier New', fontSize: '11px', color: '#000000' }).setOrigin(0).setScale(s).setDepth(62);
                }
            }
        }

        // volatile ignition flash (M3a): the one-line cause, center screen
        if (this.igniteFlash && time < this.igniteFlash.until) {
            const t = this.labelPool['ignite'];
            const ix = this.uiX(VIEW_W / 2), iy = this.uiY(110);
            if (t) {
                t.setPosition(ix, iy).setScale(s).setText(this.igniteFlash.text).setColor('#ff8844').setVisible(true);
            } else {
                this.labelPool['ignite'] = this.add.text(ix, iy, this.igniteFlash.text, { fontFamily: 'Courier New', fontSize: '14px', color: '#ff8844' }).setOrigin(0.5, 0).setScale(s).setDepth(64);
            }
        }
    }

    /** The sensor-column dust occlusion fraction around (x, y). */
    dustOcclusionNear(x: number, y: number): number {
        // occlusion of the sensor column: the cloud the prediction has to
        // shine through -- from just above the lander's sensor mast down to
        // the ground below it
        let d = this.terrain.dust;
        let groundY = this.terrain.surfaceYAt(x | 0);
        let hits = 0, samples = 0;
        for (let py = Math.round(y) - 16; py < groundY - 1; py += 4) {
            for (let ox = -32; ox <= 32; ox += 8) {
                samples++;
                if (d.get(x + ox, py)) hits++;
            }
        }
        return samples ? hits / samples : 0;
    }

    /** Mirrors score/best/level/sorties to the page HUD. */
    refreshHUD(): void {
        if (window.updateStats) {
            window.updateStats(this.score, this.highScore, this.level, this.sorties);
        }
    }
}

// the class is consumed type-only by the leaf modules (circular imports)
export type { RegolithScene };

/** The hull-local x of a yielded leg's mount (the caption anchor). */
function legMountX(lander: Lander, leg: Leg): number {
    return lander.x + leg.x;
}

const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: VIEW_W, height: VIEW_H,
    backgroundColor: '#000000',
    scene: RegolithScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

// the contract's game handle (window.svGame): the contract drives
// getParentBounds()+scale.refresh() through it on every relayout — without it
// the canvas keeps its boot size whenever the root changes (pad toggles)
(window as unknown as { svGame?: unknown }).svGame = new Phaser.Game(config);

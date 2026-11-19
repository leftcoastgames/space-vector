// Regolith - Core Scene
import { Regolith, LEVELS, W, H, VIEW_W, VIEW_H } from './terrain.js';
import { WORLDS } from './strata.js';
import { getRun, resetRun } from './run.js';
import { Lander, LAND_VERDICTS, THRESH } from './lander.js';
import { Predictor } from './prediction.js';
import { SoundManager } from './sound.js';
import { TwinkleFX } from './fx.js';
import { Controls } from './controls.js';

const COLOR = {
    ui: 0x00ffcc,
    warn: 0xffcc00,
    danger: 0xff4444
};

class RegolithScene extends Phaser.Scene {
    constructor() {
        super('regolith');
    }

    preload() {
        this.load.on('loaderror', (file) => {
            console.error('Phaser asset failed to load:', file.src);
            window.showFatalError('Asset: ' + file.src);
        });
    }

    create(data = {}) {
        try {
            this.level = data.level || 1;
            this.score = data.score || 0;
            this.highScore = 0;
            this.run = getRun();            // the run outlives probes (M1d)
            this.sorties = this.run.sorties;
            this.legsYielded = 0;
            try { this.highScore = parseInt(localStorage.getItem('regolithHighScore') || '0', 10) || 0; } catch (e) {}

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
            this.input.keyboard.on('keydown-R', () => this.requestRestart());
            this.input.keyboard.on('keydown-SPACE', () => this.advance());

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
            this.cameras.main.setZoom(VIEW_W / W);
            this.cameras.main.centerOn(spawnX, H / 2);
            this.camCX = spawnX; this.camCY = H / 2; this.camZoom = VIEW_W / W;
            this.followX = spawnX;   // window-slide target (probe x when playing)

            this.soundManager = new SoundManager(this);
            this.events.once('shutdown', () => this.soundManager.destroy());

            this.refreshHUD();
            window.gameLoaded = true;
            window.__rgScene = this; // debug/testing bridge
            // devkit bridge (tools/regolith-devkit harnesses): deterministic
            // digests + snapshots for scenario asserts. Queried only by tests;
            // inert in normal play. House pattern: hivestrike's window.__hive.
            const rgScene = this;
            window.__rg = {
                version: 1,
                scene: rgScene,
                // readable snapshot for T2 scenario assertions
                state() {
                    const s = rgScene, L = s.lander;
                    return {
                        gameState: s.gameState, level: s.level, score: s.score,
                        sorties: s.sorties, highScore: s.highScore,
                        plume: !!(s.terrain && s.terrain.plume),
                        lander: L ? {
                            x: +L.x.toFixed(2), y: +L.y.toFixed(2),
                            vx: +L.vx.toFixed(2), vy: +L.vy.toFixed(2),
                            angle: +L.angle.toFixed(4), spool: +L.spool.toFixed(3),
                            onGround: L.onGround, dead: L.dead,
                            legYields: L.legs.filter((l) => l.yield).length,
                        } : null,
                    };
                },
                journalStats() {
                    const t = rgScene.terrain;
                    return t && t.journalStats ? t.journalStats() : null;
                },
                // fresh run: resets run state and restarts the scene on it
                // (debug/title-screen seam; the only remaining scene.restart)
                newRun() {
                    resetRun();
                    rgScene.scene.restart();
                    return getRun();
                },
                // FNV-1a over quantized terrain surface + material + dust count:
                // relational persistence checks (hash equal before/after scroll,
                // unchanged across probe death). Not stable across runs — the
                // run-to-run identity net lives in the Node simtrace harness.
                terrainHash() {
                    const t = rgScene.terrain;
                    if (!t || !t.hcol) return null;
                    let h = 0x811c9dc5;
                    const byte = (b) => { h ^= b & 255; h = Math.imul(h, 16777619) >>> 0; };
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
            window.showFatalError(err.message);
        }
    }

    // ----- level geometry helpers -----

    buildLevelGeometry() {
        // the strip: infinite, deterministic, pads embedded as structures.
        // Journals come from the run (M1d): carried across probe reissue so
        // your digging outlives your landings, and re-attached post-build so
        // run and terrain share one journal Map.
        this.terrain.buildStrip(this.run.world, this.levelConf.spawn.x, this.run.journals);
        this.run.journals = this.terrain.journals;
        // pad marker slabs sit ON the terrain (drawn under dust)
        this.padG.clear();
        let level = this.levelConf;
        if (level.pads) {
            for (let p of level.pads) {
                let depth = this.h - p.top; // 468 -> 600 - 468 = 132
                this.padG.lineStyle(2, 0x00ffcc, 0.9);
                this.padG.lineBetween(p.x0, p.top, p.x1, p.top);
                // pad fill rendered by the CA bedrock; just outline it
            }
        }
    }

    // ----- flow -----

    advance() {
        if (this.gameState === 'READY') { this.startSortie(); return; }
        if (this.gameState === 'RESULT') this.continueFromResult();
    }

    startSortie() {
        this.titleText.setVisible(false);
        this.levelNameText.setVisible(false);
        this.promptText.setVisible(false);
        this.soundManager.resume();

        let sp = this.levelConf.spawn;
        this.lander = new Lander(this, sp.x, sp.y, sp.vx, sp.vy);
        this.gameState = 'PLAYING';
        this.run.sorties++;
        this.sorties = this.run.sorties;
        this.landingTimer = 0;
        this.refreshHUD();
    }

    requestRestart() {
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
    reissueProbe() {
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
        delete this.lastImpactX; delete this.lastImpactY; delete this.lastImpactAt;
        delete this.impactSX; delete this.impactSY;
        this.refreshHUD();
    }

    onLegYield(leg) {
        // a skid corner over-stressed on touchdown: that corner loses grip
        this.legsYielded++;
        this.soundManager.playLegYield();
        this.showFloatText(legMountX(this.lander, leg), this.lander.y + 20, 'HULL STRESS', 0xff8800);
    }

    hullImpact(p) {
        if (this.gameState !== 'PLAYING') return;
        let speed = Math.hypot(this.lander.vx, this.lander.vy);
        if (speed > 40) {
            this.finishCrash(p);
        } else {
            // gentle belly contact: bounce off lightly, keep flying
            this.lander.vy = -Math.abs(this.lander.vy) * 0.25;
            this.lander.y -= 2;
        }
    }

    finishCrash(p) {
        this.gameState = 'CRASHED';
        this.lander.dead = true;
        this.terrain.clearPlume();
        this.terrain.explosion(p.x, p.y, 16);
        this.soundManager.stopEngine();
        this.soundManager.playCrash();
        this.saveHighScore();
        this.showResult('CRASHED', '#ff4444', 'HULL INTEGRITY LOST', true);
        this.refreshHUD();
    }

    finishLanding(verdict) {
        this.gameState = 'LANDED';
        this.terrain.clearPlume();
        this.soundManager.stopEngine();
        this.sortieScore(verdict);
        if (verdict === LAND_VERDICTS.VSAFE) {
            this.soundManager.playTouchdown();
            let soft = this.lastSoft || 0;
            if (soft > 0) this.showFloatText(this.lander.x, this.lander.y - 40, 'SOFT +' + soft, 0x66ff66);
            this.showResult('TOUCHDOWN', '#66ff66', 'CLEAN LANDING', false);
        } else if (verdict === LAND_VERDICTS.VOFFTARGET) {
            this.soundManager.playDamage();
            this.showResult('LOST', '#ff4444', 'TOUCHED DOWN OUTSIDE THE ZONE\nSORTIE FAILED', true);
        } else {
            this.soundManager.playDamage();
            let msg = this.legsYielded > 0 ? this.legsYielded + ' STRUT(S) STRESSED' : 'HARD IMPACT';
            this.showResult('HARD LANDING', '#ffcc00', msg, false);
        }
        this.refreshHUD();
    }

    sortieScore(verdict) {
        let pts = 300;
        if (verdict === LAND_VERDICTS.VSAFE) {
            // gentle-touchdown bonus replaces the old fuel bonus: score what
            // the first-contact speed was vs the clean-landing budget
            this.lastSoft = Math.round(Math.max(0, THRESH.vLand - this.lander.impactVy) * 6);
            pts += this.lastSoft;
        } else pts = Math.round(pts * 0.4);
        // precision: distance from pad/zone center
        let level = this.levelConf;
        let cx = this.lander.x, cy = this.lander.y + 18;
        let dist = 999;
        if (level.pads && level.pads.length) {
            let best = null;
            for (let p of level.pads) {
                let pc = (p.x0 + p.x1) / 2;
                let d = Math.abs(cx - pc);
                if (best === null || d < best) best = d;
            }
            dist = best;
        } else if (level.target) {
            dist = Math.hypot(cx - level.target.cx, cy - level.target.cy);
        }
        this.lastPrecision = Math.round(dist);
        pts += Math.max(0, 150 - Math.round(dist * 2));
        this.score += pts;
    }

    showResult(title, color, sub, isDeath) {
        this.resultText.setText(title).setColor(color).setVisible(true);
        this.resultSubText.setText(sub).setVisible(true);
        this.resultSubText.setColor(isDeath ? '#ff8888' : '#cccccc');
        this.nextText.setVisible(true);
        this.gameState = 'RESULT';
        this.winnerTimer = 0;
        // give the terrain a beat to settle before the click-through
        this.input.enabled = false;
        this.time.delayedCall(700, () => { this.input.enabled = true; });
    }

    continueFromResult() {
        this.reissueProbe();
    }

    saveHighScore() {
        if (this.score > this.highScore) {
            this.highScore = this.score;
            try { localStorage.setItem('regolithHighScore', String(this.highScore)); } catch (e) {}
        }
    }

    showFloatText(x, y, str, color) {
        // screen-anchored: created at the ship's projected position, scaled
        // to stay 1:1 on screen for the life of the float
        let s = this.uiScale();
        let t = this.add.text(this.uiX(x), this.uiY(y), str, { fontFamily: 'Courier New', fontSize: '14px', color: '#' + color.toString(16).padStart(6, '0') }).setOrigin(0.5).setScale(s).setDepth(70);
        this.tweens.add({ targets: t, y: t.y - 24 * s, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    // label pool used by the predictor (avoids per-frame text churn).
    // Labels anchor to world-space markers, so they render on the zoomed
    // gameplay camera alongside the diamonds and rings.
    resetTextPool(key, str, color, x, y) {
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

    hideLabels() {
        for (let k in this.labelPool) this.labelPool[k].visible = false;
    }

    hidePoolLabel(key) {
        let t = this.labelPool[key];
        if (t) t.visible = false;
    }

    // ----- screen-space UI helpers -----
    // Phaser pivots zoom at the view center: a world point renders at
    // screen = (world - (scroll + VIEW/2)) * zoom + VIEW/2. These map
    // screen-space HUD coords to the world coordinates that project there,
    // and uiScale keeps UI elements 1:1 on screen at any zoom.
    uiX(sx) {
        const c = this.cameras.main;
        return c.scrollX + VIEW_W / 2 + (sx - VIEW_W / 2) / c.zoom;
    }
    uiY(sy) {
        const c = this.cameras.main;
        return c.scrollY + VIEW_H / 2 + (sy - VIEW_H / 2) / c.zoom;
    }
    uiScale() { return 1 / this.cameras.main.zoom; }

    layoutUI() {
        let s = this.uiScale();
        let place = (t, sx, sy) => { if (t) { t.setPosition(this.uiX(sx), this.uiY(sy)); t.setScale(s); } };
        place(this.titleText, VIEW_W / 2, 210);
        place(this.levelNameText, VIEW_W / 2, 260);
        place(this.promptText, VIEW_W / 2, 300);
        place(this.resultText, VIEW_W / 2, 240);
        place(this.resultSubText, VIEW_W / 2, 285);
        place(this.nextText, VIEW_W / 2, 330);
    }

    // ----- per-frame -----

    update(time, delta) {
        let dt = Math.min(delta / 1000, 0.05);

        this.twinkle.update(time, dt);
        this.terrain.slideTo(this.followX);   // window follows the probe (page-granular)
        this.terrain.update(time, dt);

        if (this.gameState === 'PLAYING' && this.lander) {
            this.followX = this.lander.x;
            this.lander.update(time, dt, this.levelConf.grav);
            this.predictor.update(time, dt);
            this.soundManager.updateEngine(this.lander.spool, !this.lander.dead && !this.lander.onGround);
            this.soundManager.setRcs(this.lander.rcsActive);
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

        // ----- approach camera -----
        // Frame BOTH the ship and the predicted landing point: the view box
        // spans the two (plus label padding), zoom fits the box (clamped
        // 0.5..2.0, zooming out faster than in so re-framing never clips),
        // and the center follows the box, clamped to the map. Runs BEFORE
        // drawHUD/layoutUI so the HUD uses this frame's camera state.
        // centerOn is zoom-aware: scroll = center - VIEW/2 (Phaser pivots
        // zoom at the view center).
        const cam = this.cameras.main;
        let tx, ty, tz;
        if (this.gameState === 'PLAYING' && this.lander) {
            let L = this.lander;
            const PAD = 100; // world px: covers ring pulse + countdown label
            let an = this.predictor.events;
            let ix, iy;
            // impact fallback flapping fix: the sim swings between "impact"
            // and "no impact within horizon" while burning -- keep the last
            // seen impact for a grace beat so the camera target doesn't flap
            // with each 80ms solver refresh
            if (an && an.impact) {
                ix = an.impact.x; iy = an.impact.y;
                this.lastImpactX = ix; this.lastImpactY = iy;
                this.lastImpactAt = time;
            } else if (this.lastImpactAt !== undefined && time - this.lastImpactAt < 250) {
                ix = this.lastImpactX; iy = this.lastImpactY;
            } else {
                ix = L.x; iy = this.terrain.surfaceY(L.x);
            }
            // the predictor refreshes its impact cache in 80ms steps and the
            // ballistic sim quantizes contact -- glide the camera's impact
            // target toward the fresh value so the view never jumps with it
            if (this.impactSX === undefined) { this.impactSX = ix; this.impactSY = iy; }
            this.impactSX += (ix - this.impactSX) * Math.min(1, dt * 10);
            this.impactSY += (iy - this.impactSY) * Math.min(1, dt * 10);
            ix = this.impactSX; iy = this.impactSY;
            let bx0 = Math.min(L.x, ix) - PAD, bx1 = Math.max(L.x, ix) + PAD;
            let by0 = Math.min(L.y, iy) - PAD, by1 = Math.max(L.y, iy) + PAD;
            let fit = Math.min(VIEW_W / (bx1 - bx0), VIEW_H / (by1 - by0));
            tz = Math.max(0.5, Math.min(2, fit));
            let halfW = VIEW_W / (2 * tz), halfH = VIEW_H / (2 * tz);
            tx = (bx0 + bx1) / 2;   // no horizontal clamp: the strip is infinite
            ty = Math.max(halfH, Math.min(H - halfH, (by0 + by1) / 2));
            // tighten gently, widen quickly so re-framing never clips
            this.camZoom += (tz - this.camZoom) * Math.min(1, dt * (tz > this.camZoom ? 6 : 2.5));
        } else {
            // menus/results hold the full-map view over the probe's region
            tz = VIEW_W / W;
            tx = this.followX; ty = H / 2;
            this.camZoom += (tz - this.camZoom) * Math.min(1, dt * 2);
        }
        // chase the smoothed center (exponential: low-passes the solver's
        // 80ms impact-cache steps into one gliding camera)
        this.camCX += (tx - this.camCX) * Math.min(1, dt * 2);
        this.camCY += (ty - this.camCY) * Math.min(1, dt * 2);
        cam.zoom = this.camZoom;
        cam.centerOn(this.camCX, this.camCY);

        this.drawHUD(time, dt);
        this.layoutUI();
    }

    checkLanding(time, dt) {
        let L = this.lander;
        if (L.dead) return;

        // judged only once per sortie, on the first-contact impact state
        if (L.onGround) {
            this.landingTimer += dt;
            // settle: give the suspension a beat to absorb, then judge the sortie
            if (this.landingTimer > 0.6) {
                let verdict = L.assessLanding();
                this.lastVerdict = verdict;
                if (verdict === LAND_VERDICTS.VCRASHED) this.finishCrash({ x: L.x, y: L.y + 12 });
                else this.finishLanding(verdict);
            }
        } else {
            // brief hops off the legs shouldn't fully reset the settle clock
            this.landingTimer = Math.max(0, this.landingTimer - dt * 1.5);
        }
    }

    checkFallenDust() {
        // dust resting on pads slowly buries them (self-inflicted hazard)
    }

    drawHUD(time, dt) {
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
    }

    dustOcclusionNear(x, y) {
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

    refreshHUD() {
        if (window.updateStats) {
            window.updateStats(this.score, this.highScore, this.level, this.sorties);
        }
    }
}

function legMountX(lander, leg) {
    return lander.x + leg.x;
}

const config = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: VIEW_W, height: VIEW_H,
    backgroundColor: '#000000',
    scene: RegolithScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

const game = new Phaser.Game(config);

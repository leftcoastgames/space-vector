// Regolith - Core Scene
import { Regolith, LEVELS, W, H } from './terrain.js';
import { Lander, LAND_VERDICTS, THRESH } from './lander.js';
import { Predictor } from './prediction.js';
import { SoundManager } from './sound.js';
import { TwinkleFX } from './fx.js';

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
            this.sorties = data.sorties || 0;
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
            this.twinkle.createStars(60);

            this.predictor = new Predictor(this);

            this.cursors = this.input.keyboard.createCursorKeys();
            this.input.keyboard.on('keydown-R', () => this.requestRestart());
            this.input.keyboard.on('keydown-SPACE', () => this.advance());

            this.lander = null;
            this.landingTimer = 0;
            this.winnerTimer = 0;
            this.deathTimer = 0;
            this.warningFlash = 0;

            // text pool for per-frame labels (verdict + PNR)
            this.labelPool = {};

            this.titleText = this.add.text(W / 2, 210, 'REGOLITH', { fontFamily: 'Courier New', fontSize: '48px', color: '#00ffcc' }).setOrigin(0.5).setDepth(61);
            this.levelNameText = this.add.text(W / 2, 260, this.levelConf.name, { fontFamily: 'Courier New', fontSize: '18px', color: '#ffffff' }).setOrigin(0.5).setDepth(61);
            this.promptText = this.add.text(W / 2, 300, 'CLICK OR TAP TO LAUNCH', { fontFamily: 'Courier New', fontSize: '20px', color: '#ffffff' }).setOrigin(0.5).setDepth(61);

            this.resultText = this.add.text(W / 2, 240, '', { fontFamily: 'Courier New', fontSize: '36px', color: '#ffffff' }).setOrigin(0.5).setDepth(61).setVisible(false);
            this.resultSubText = this.add.text(W / 2, 285, '', { fontFamily: 'Courier New', fontSize: '16px', color: '#aaaaaa', align: 'center' }).setOrigin(0.5).setDepth(61).setVisible(false);
            this.nextText = this.add.text(W / 2, 330, 'CLICK OR TAP TO CONTINUE', { fontFamily: 'Courier New', fontSize: '16px', color: '#00ffcc' }).setOrigin(0.5).setDepth(61).setVisible(false);

            this.soundManager = new SoundManager(this);
            this.events.once('shutdown', () => this.soundManager.destroy());

            this.input.on('pointerdown', () => this.advance());

            this.refreshHUD();
            window.gameLoaded = true;
            window.__rgScene = this; // debug/testing bridge
        } catch (err) {
            console.error('Scene create() failed:', err);
            window.showFatalError(err.message);
        }
    }

    // ----- level geometry helpers -----

    buildLevelGeometry() {
        this.terrain.buildLevel(this.level);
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
        this.sorties++;
        this.landingTimer = 0;
        this.refreshHUD();
    }

    requestRestart() {
        if (this.gameState === 'PLAYING' || this.gameState === 'RESULT') {
            this.scene.restart({ level: this.level, score: this.score, sorties: this.sorties });
        }
    }

    onLegYield(leg) {
        this.legsYielded++;
        this.soundManager.playLegYield();
        this.showFloatText(legMountX(this.lander, leg), this.lander.y + 20, 'LEG STRESS', 0xff8800);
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
            this.showResult('TOUCHDOWN', '#66ff66', 'CLEAN LANDING\nFUEL BONUS +' + Math.round(this.lander.fuel * 4), false);
        } else if (verdict === LAND_VERDICTS.VOFFTARGET) {
            this.soundManager.playDamage();
            this.showResult('LOST', '#ff4444', 'TOUCHED DOWN OUTSIDE THE ZONE\nSORTIE FAILED', true);
        } else {
            this.soundManager.playDamage();
            let msg = this.legsYielded > 0 ? 'HARD LANDING - ' + this.legsYielded + ' LEG(S) BENT' : 'HARD LANDING';
            this.showResult('HARD LANDING', '#ffcc00', msg, false);
        }
        this.refreshHUD();
    }

    sortieScore(verdict) {
        let pts = 300;
        if (verdict === LAND_VERDICTS.VSAFE) pts += Math.round(this.lander.fuel * 4);
        else pts = Math.round(pts * 0.4);
        // precision: distance from pad/zone center
        let level = this.levelConf;
        let cx = this.lander.x, cy = this.lander.y + 14;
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
        let lost = this.lander && this.lander.dead || this.lastVerdict === LAND_VERDICTS.VOFFTARGET;
        if (!lost) {
            // advance or loop the two-level MVP
            let nextLevel = (this.level === 1) ? 2 : 1;
            this.scene.restart({ level: nextLevel, score: this.score, sorties: this.sorties });
        } else {
            this.scene.restart({ level: this.level, score: this.score, sorties: this.sorties });
        }
    }

    saveHighScore() {
        if (this.score > this.highScore) {
            this.highScore = this.score;
            try { localStorage.setItem('regolithHighScore', String(this.highScore)); } catch (e) {}
        }
    }

    showFloatText(x, y, str, color) {
        let t = this.add.text(x, y, str, { fontFamily: 'Courier New', fontSize: '14px', color: '#' + color.toString(16).padStart(6, '0') }).setOrigin(0.5).setDepth(70);
        this.tweens.add({ targets: t, y: y - 24, alpha: 0, duration: 900, ease: 'Quad.out', onComplete: () => t.destroy() });
    }

    // label pool used by the predictor (avoids per-frame text churn)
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

    // ----- per-frame -----

    update(time, delta) {
        let dt = Math.min(delta / 1000, 0.05);

        this.twinkle.update(time, dt);
        this.terrain.update(time, dt);

        if (this.gameState === 'PLAYING' && this.lander) {
            this.lander.update(dt, this.levelConf.grav);
            this.predictor.update(time, dt);
            this.soundManager.updateEngine(this.lander.throttle, !this.lander.dead && !this.lander.onGround);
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
        }

        this.drawHUD(time, dt);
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

        // fuel bar (top-left)
        let fx = 12, fy = 12, fw = 120, fh = 8;
        this.uiG.lineStyle(1, COLOR.ui, 0.8);
        this.uiG.strokeRect(fx, fy, fw, fh);
        let f = L.fuel / 100;
        let fcol = f > 0.25 ? COLOR.ui : COLOR.danger;
        this.uiG.fillStyle(fcol, 0.9);
        this.uiG.fillRect(fx + 1, fy + 1, Math.max(0, (fw - 2) * f), fh - 2);
        if (f <= 0.25 && Math.floor(time / 200) % 2 === 0) {
            this.uiG.lineStyle(2, COLOR.danger, 0.9);
            this.uiG.strokeRect(fx - 2, fy - 2, fw + 4, fh + 4);
        }

        // velocity vector + speed readout
        let spd = Math.hypot(L.vx, L.vy);
        let vcol = spd > THRESH.vDamage ? COLOR.danger : (spd > THRESH.vLand ? COLOR.warn : COLOR.ui);
        this.uiG.fillStyle(vcol, 0.9);
        let vx = 210, vy = 16;
        this.uiG.fillRect(vx, vy - 1, 6, 2);
        let ang = Math.atan2(L.vy, L.vx);
        this.uiG.lineStyle(2, vcol, 0.9);
        this.uiG.lineBetween(vx + 8, vy, vx + 8 + Math.cos(ang) * Math.min(60, spd * 0.5), vy + Math.sin(ang) * Math.min(30, spd * 0.5));
        this.uiG.fillStyle(vcol, 1);
        this.uiG.fillRect(vx + 8 + Math.cos(ang) * Math.min(60, spd * 0.5) - 1, vy + Math.sin(ang) * Math.min(30, spd * 0.5) - 1, 3, 3);

        // altitude AGL
        let agl = Math.max(0, this.terrain.surfaceYAt(L.x | 0) - L.y - 14);
        let acol = agl < 40 ? COLOR.warn : COLOR.ui;
        this.uiG.fillStyle(acol, 0.9);
        // altitude tick marks down the right edge
        for (let k = 0; k < 5; k++) {
            this.uiG.fillRect(W - 12, L.y - 14 + k * 5, 4, 2);
        }

        // leg stress bars (bottom-left of the hull HUD cluster)
        let sx = 12, sy = 28;
        this.uiG.lineStyle(1, COLOR.ui, 0.6);
        this.uiG.strokeRect(sx, sy, 64, 6);
        let maxStress = 0;
        for (let leg of L.legs) {
            if (leg.stress > maxStress) maxStress = leg.stress;
            if (leg.yield) {
                // mark bent legs with orange ticks
                this.uiG.fillStyle(0xff8800, 1);
                this.uiG.fillRect(sx + (leg.x < 0 ? 2 : 58), sy - 4, 4, 3);
            }
        }
        this.uiG.fillStyle(maxStress > 0.8 ? COLOR.danger : COLOR.ui, 0.85);
        this.uiG.fillRect(sx + 1, sy + 1, Math.max(0, (64 - 2) * Math.min(1, maxStress)), 4);

        // dust opacity warning: sensors fouled
        if (this.gameState === 'PLAYING') {
            let occl = this.dustOcclusionNear(L.x, L.y);
            if (occl > 0.12) {
                let blink = Math.floor(time / 250) % 2 === 0;
                this.uiG.fillStyle(blink ? COLOR.danger : COLOR.warn, 0.8);
                this.uiG.fillRect(W / 2 - 46, 8, 92, 14);
                if (this.labelPool['sensors']) {
                    this.labelPool['sensors'].setPosition(W / 2 - 40, 10).setText('SENSORS FOULED').setColor('#000000').setVisible(true);
                } else {
                    this.labelPool['sensors'] = this.add.text(W / 2 - 40, 10, 'SENSORS FOULED', { fontFamily: 'Courier New', fontSize: '11px', color: '#000000' }).setDepth(62);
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
        for (let py = Math.round(y) - 8; py < groundY - 1; py += 2) {
            for (let ox = -16; ox <= 16; ox += 4) {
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
    width: W, height: H,
    backgroundColor: '#000000',
    scene: RegolithScene,
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH }
};

const game = new Phaser.Game(config);

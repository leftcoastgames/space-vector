/**
 * sv-embed.js — the Solar System game embed contract, v7.2 (docs/solar-system.md §11.1).
 * Produces: the page-declared geometry/pad/HUD layout, the pause + settings menu, the audio registry, system buttons and mode handling — identical standalone and hub-hosted.
 * Consumes: the page's data-sv-* markup declarations, postMessage from the hub, and localStorage for the persisted knobs.
 */
// sv-embed.js — the Solar System game embed contract, v7.2 (docs/solar-system.md §11.1).
// Stamped verbatim into every game deploy AND the hub by tools/build.mjs (the
// copies must stay byte-identical); a page includes it from <head>:
//   <script src="sv-embed.js"></script>
// A page declares its geometry, buttons and hints on its markup and nothing else:
//   <body data-sv-game="phix" data-sv-buttons="start:START:SPACE,slow:SLOW:SHIFT"
//         data-sv-touch-hint="TOUCH SCREEN TO FIRE" data-sv-keys="off">
//     <div data-sv-hud>…DOM HUD row…</div>
//     <div data-sv-root data-sv-aspect="4/3">…Phaser parent…</div>
//
// What it provides (docs/solar_system.md §11.1 v4, §12):
//   LAYOUT   — 4:3 games: data-sv-root is the largest 4:3 box inside the SAFE
//              AREA (1% of the window per side), arranged by mode (coarse
//              pointer + orientation; the pad can be revealed on desktop too).
//              EVERY persistent text (data-sv-hud rows) lives in the INFO
//              BLOCK (#sv-info — the left mirror of the game widget), so the
//              game scene is never crowded by layout:
//                pad off (stack)  game fills the safe area; #sv-info is a
//                                 top-left corner panel of the game area,
//                                 #sv-slot a bottom-right one (the hub's
//                                 minimap never moves)
//                portrait pad     game TOP width-fit, then the pad band as a
//                                 2x2: [info | widget] over [joystick | tip
//                                 + buttons]
//                landscape pad    [info | game | widget] over [joystick |
//                                 game | tip + buttons] — game height-fit,
//                 (and desktop      nothing above it
//                 pad revealed)
//   PAD      — universal controls in a GENESIS grid: 3 across × 3 down,
//              filled 1 2 5 / 3 4 6 / 7 8 9, unused slots hidden. Buttons are
//              declared `id:LABEL[:KEY]` — while held, KEY is dispatched as a
//              real keydown/keyup pair, so one button path serves every game
//              that reads a keyboard. The joystick quantizes to 8-way and
//              dispatches BOTH WASD and arrows, so it drives every movement
//              scheme equally. data-sv-keys="off" opts a page out (the hub
//              consumes the analog state instead — synthetic arrows must not
//              fight its fast-travel menu).
//   GAMEPAD  — standard mapping: left stick + d-pad = joystick, A/B/X/Y +
//              LB/RB/LT/RT = declared buttons in declaration order, right
//              stick = aim (window.svPad.state().aim()), Start = show/hide.
//   SHOW/HIDE— the PAD toggle (bottom-right corner, EVERY device) hides or
//              reveals the virtual controls; persisted in localStorage
//              (sv.pad: auto|on|off — default auto = visible on touch only).
//              Same-origin storage keeps hub and games in agreement; gamepad
//              input keeps working while hidden.
//   PAUSE    — sv:pause / sv:resume from the same-origin hub: loop sleep/wake,
//              scenes via ScenePlugin, suspend/resume of EVERY registered
//              AudioContext (window.svAudioContexts for private ones).
//   HANDSHAKE— posts sv:ready {game} once window.gameLoaded is true; posts
//              sv:fatal {message} when a marked [data-sv-fatal] element gets
//              text (dataset.svFatal='1' — a loading label is not an error).
//   HOSTED   — a page loaded with ?svframe=1 (the hub's game overlay) renders
//              bare: no pad, no toggle, no safe-area inset, HUD rows overlaid
//              on the game's top-right corner. The host drives input via
//              svPad.remote(), re-declares the grid via svPad.declare(), and
//              mirrors local input out through the svPad.forward() hook.
//   SCORES   — window.svScore(n): posts sv:score to the hub.
// ESC never reaches the game: the hub captures it on both windows.
(function () {
    'use strict';

    // ---- svAnnounce: the shared live-region contract (a11y #27) -----------
    // Every scene and the hub report state transitions through this one
    // door: a polite channel (retriggered by clear-then-set) and an
    // assertive channel for fatal-adjacent events. The regions are created
    // lazily, visually hidden, and independent of the pad state — the
    // announcer works on the hub and in hosted frames alike.
    function svAnnouncer(assertive) {
        var id = assertive ? 'sv-announcer-assertive' : 'sv-announcer';
        var el = document.getElementById(id);
        if (!el) {
            el = document.createElement('div');
            el.id = id;
            if (assertive) el.setAttribute('role', 'alert');
            else el.setAttribute('aria-live', 'polite');
            el.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;' +
                'overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0;';
            document.body.appendChild(el);
        }
        return el;
    }
    window.svAnnounce = function (msg, assertive) {
        if (!msg || !document.body) return;
        var el = svAnnouncer(assertive);
        el.textContent = '';
        window.setTimeout(function () { el.textContent = String(msg); }, 30);
    };

    var embed = false;
    try {
        embed = window.parent !== window && window.parent.location.origin === location.origin;
    } catch (e) { embed = false; }
    if (embed) document.documentElement.classList.add('sv-embed');

    var touch = window.matchMedia('(pointer: coarse)').matches || /[?&]touch/.test(location.search);
    // hosted mode (?svframe=1): the hub frame owns the pad, the info block and
    // the game widget — this document renders ONLY the game. No pad, no
    // toggle, no safe-area inset (the host frame supplies the margins); the
    // HUD rows overlay the game's top-right corner; input arrives from the
    // host through svPad.remote().
    var hosted = /[?&]svframe=1/.test(location.search);

    // ---- pad visibility: auto = touch only; on/off override (localStorage) --
    var padPref = 'auto';
    try { padPref = localStorage.getItem('sv.pad') || 'auto'; } catch (e) { /* storage off */ }
    function padOn() {
        if (hosted) return false;   // the host frame owns the pad
        if (padPref === 'on') return true;
        if (padPref === 'off') return false;
        return touch;
    }

    // ---- safe area: 1% of the window on every side (none when hosted — the
    // host frame already supplies the margins) -------------------------------
    function safeW() { return window.innerWidth * (hosted ? 1 : 0.98); }
    function safeH() { return window.innerHeight * (hosted ? 1 : 0.98); }

    // ---- synthetic keyboard (docs §12: one pad, every key scheme) ----------
    // Real KeyboardEvent objects with keyCode/which defined (Phaser's Key
    // objects read event.keyCode; the init dict cannot set it).
    var KEYMAP = {
        'ArrowLeft':  { key: 'ArrowLeft', code: 'ArrowLeft', kc: 37 },
        'ArrowRight': { key: 'ArrowRight', code: 'ArrowRight', kc: 39 },
        'ArrowUp':    { key: 'ArrowUp', code: 'ArrowUp', kc: 38 },
        'ArrowDown':  { key: 'ArrowDown', code: 'ArrowDown', kc: 40 },
        'a': { key: 'a', code: 'KeyA', kc: 65 },
        'd': { key: 'd', code: 'KeyD', kc: 68 },
        's': { key: 's', code: 'KeyS', kc: 83 },
        'w': { key: 'w', code: 'KeyW', kc: 87 },
        'q': { key: 'q', code: 'KeyQ', kc: 81 },
        'e': { key: 'e', code: 'KeyE', kc: 69 },
        'r': { key: 'r', code: 'KeyR', kc: 82 },
        't': { key: 't', code: 'KeyT', kc: 84 },
        'f': { key: 'f', code: 'KeyF', kc: 70 },
        'Shift': { key: 'Shift', code: 'ShiftLeft', kc: 16 },
        ' ': { key: ' ', code: 'Space', kc: 32 },
        'Enter': { key: 'Enter', code: 'Enter', kc: 13 }
    };
    function lookupKey(name) {
        var k = KEYMAP[name];
        if (k) return k;
        // declared keys arrive in author spelling ('Q', 'SPACE', 'SHIFT',
        // 'ENTER', 'ESC') — match case-insensitively with word aliases
        var up = String(name).toUpperCase();
        var alias = { 'SPACE': ' ', 'SHIFT': 'Shift', 'ENTER': 'Enter', 'ESC': 'Escape', 'CTRL': 'Control', 'ALT': 'Alt' };
        if (alias[up] && KEYMAP[alias[up]]) return KEYMAP[alias[up]];
        for (var kk in KEYMAP) if (kk.toUpperCase() === up) return KEYMAP[kk];
        return null;
    }
    function sendKey(name, down) {
        var b = document.body;
        if (b && b.dataset.svKeys === 'off') return;   // the hub consumes analog state
        var k = lookupKey(name);
        if (!k) return;
        var e = new KeyboardEvent(down ? 'keydown' : 'keyup', { key: k.key, code: k.code, bubbles: true, cancelable: true });
        try {
            Object.defineProperty(e, 'keyCode', { get: function () { return k.kc; } });
            Object.defineProperty(e, 'which', { get: function () { return k.kc; } });
        } catch (err) { /* legacy engines: key/code still flow */ }
        // dispatched on DOCUMENT: it bubbles up to window, so listeners at
        // either level receive it (Phaser's manager target varies by version)
        document.dispatchEvent(e);
    }

    // ---- layout ------------------------------------------------------------
    // Arrangements (docs §12) — one STANDARD everywhere (docs §12, v6):
    // SYSTEM set (title · status · page frame controls · fullscreen · pad) on
    // the LEFT, GAME set (every data-sv-hud row) + widget on the RIGHT.
    // 'stack' = pad off — the LETTERBOX: SYSTEM is the top row, GAME the
    // bottom row, the game fills what is left · 'top' = game top width-fit,
    // then the pad band as a 2x2 — [SYSTEM + joystick] over [GAME + widget +
    // tip + buttons] (portrait) · 'sides' = [SYSTEM + joystick] left column,
    // game centered height-fit, [GAME + widget + tip + buttons] right column
    // (landscape, and desktop with the pad revealed). Hosted games render NO
    // chrome of their own: the host mirrors the GAME set into its own panels.
    var arrangement = '';

    function arrange() {
        var root = document.querySelector('[data-sv-root]');
        // [data-mh-row] rows are the HOST's mirror clones (docs §12) — the
        // contract never re-parents them: doing so would tear them out of
        // #sv-hudmirror and orphan them across pad toggles (the stuck-HUD bug)
        var rows = Array.prototype.slice.call(document.querySelectorAll('[data-sv-hud]'))
            .filter(function (r) { return !r.hasAttribute('data-mh-row'); });
        var main = document.getElementById('sv-main');
        var joy = document.getElementById('sv-joy');
        var tip = document.getElementById('sv-tip');
        var btns = document.getElementById('sv-btns');
        var wrap = document.getElementById('sv-btnwrap');
        var joywrap = document.getElementById('sv-joywrap');
        var sideL = document.getElementById('sv-side-l');
        var sideR = document.getElementById('sv-side-r');
        var padrow = document.getElementById('sv-padrow');
        var slot = document.getElementById('sv-slot');
        var info = document.getElementById('sv-info');
        var setGame = document.getElementById('sv-set-game');
        var setFrame = document.getElementById('sv-set-frame');
        var top = document.getElementById('sv-top');
        var bottom = document.getElementById('sv-bottom');
        var want;
        if (!padOn()) want = 'stack';
        else want = document.body.classList.contains('sv-sides') ? 'sides' : 'top';
        if (want === arrangement) return;
        if (!main) return;
        arrangement = want;
        rows.forEach(function (r) { setGame.appendChild(r); });
        if (want === 'stack') {
            // pad off: the LETTERBOX — SYSTEM row on top (title · status ·
            // fullscreen · pad), GAME row below, the game fills what is left;
            // the widget overlays the game area's bottom-right corner (the
            // hub's minimap therefore never moves)
            top.appendChild(setFrame);
            bottom.appendChild(setGame);
            wrap.appendChild(tip);
            wrap.appendChild(btns);
            if (root) {
                main.insertBefore(top, root);
                main.appendChild(bottom);
                root.appendChild(slot);
            } else {
                // nothing to anchor to: rows float above (degraded fallback)
                main.insertBefore(top, main.firstChild);
                main.appendChild(bottom);
                wrap.insertBefore(slot, tip);
            }
        } else if (want === 'top') {
            // NOTE: the root is NEVER moved. Re-inserting [data-sv-root] (which
            // hosts a hosted game's iframe) discards and reloads the frame's
            // browsing context in Chromium — the "orientation/pad/fullscreen
            // reloads the game" bug. The root stays where restructure() put
            // it; the hidden letterbox rows around it and the appended padrow
            // give exactly [game, band] among the VISIBLE children.
            main.appendChild(padrow);                        // pad band joins the column
            info.appendChild(setFrame);                      // LEFT half: SYSTEM set
            joywrap.appendChild(info);                       // …above the stick
            joywrap.appendChild(joy);
            padrow.appendChild(joywrap);                     // left half
            padrow.appendChild(wrap);                        // RIGHT half: GAME set…
            wrap.appendChild(setGame);                       // …the HUD rows on top,
            wrap.appendChild(tip);                           // then the tooltip…
            wrap.appendChild(btns);
            wrap.insertBefore(slot, tip);                    // …and the widget above
        } else if (want === 'sides') {
            info.appendChild(setFrame);                      // LEFT column: SYSTEM…
            sideL.appendChild(info);                         // …above the joystick
            sideL.appendChild(joy);
            sideR.appendChild(setGame);                      // RIGHT column: GAME set,
            sideR.appendChild(slot);                         // the widget,
            sideR.appendChild(tip);                          // the tooltip…
            sideR.appendChild(btns);                         // …and the buttons
            if (root) {
                main.insertBefore(sideL, root);   // left column before the root
                main.appendChild(sideR);          // right column last
            } else {
                main.appendChild(sideL);
                main.appendChild(sideR);
            }
        }
    }
    function relayout() {
        applyMode();
        arrange();   // the hub returns below — its fixed zones still need arranging
        placeSystemButtons();
        var root = document.querySelector('[data-sv-root]');
        if (!root) return;
        var parts = (root.getAttribute('data-sv-aspect') || '4/3').split('/');
        var aspect = (parseFloat(parts[0]) || 4) / (parseFloat(parts[1]) || 3);
        var rows = document.querySelectorAll('[data-sv-hud]');
        var hudH = 0;
        var visRows = 0;
        for (var i = 0; i < rows.length; i++) {
            if (rows[i].hasAttribute('data-mh-row')) continue;   // host mirror clones
            var cs = getComputedStyle(rows[i]);
            if (cs.display === 'none' || cs.visibility === 'hidden' || rows[i].offsetHeight === 0) continue;
            hudH += rows[i].offsetHeight + parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0');
            visRows++;
        }
        arrange();

        var sides = document.body.classList.contains('sv-sides');
        var on = padOn();
        var main = document.getElementById('sv-main');
        // explicit px height for the column — percentage chains (main 100% of
        // body of html) resolve unreliably mid-flex on real devices
        if (main) main.style.height = on ? Math.floor(safeH()) + 'px' : '';
        var w, h, checks;
        if (on && sides) {
            // sides: root is height-fit and centered between the columns —
            // width-capped FIRST, then height follows the aspect (never grow
            // the width past the column budget in the convergence loop)
            var sideW = Math.max(150, Math.min(safeW() * 0.2, 260));
            document.documentElement.style.setProperty('--sv-side-w', sideW + 'px');
            var maxW = safeW() - 2 * sideW - 24;
            h = Math.min(safeH(), maxW / aspect);
            w = Math.min(maxW, h * aspect);
            checks = [root];
            if (main) checks.push(main);
        } else if (on) {
            // portrait pad band: game WIDTH-FIT on top — the game NEVER
            // shrinks; the band flexes to absorb every leftover pixel below
            // it (the HUD rows live in the band's info block, not the column)
            h = safeW() / aspect;
            w = safeW();
            checks = [root];
            if (main) checks.push(main);
        } else {
            // stack (pad off, and hosted): the LETTERBOX — the frame row on
            // top and the HUD row below are the only chrome; the game fills
            // the rest of the safe area
            var availW = safeW();
            var chromeH = 0;
            var letterRows = [document.getElementById('sv-top'), document.getElementById('sv-bottom')];
            for (var li = 0; li < letterRows.length; li++) {
                var lr = letterRows[li];
                // a visible flex item consumes its height PLUS the column gap —
                // the hosted top row is 0 tall but still costs its gap.
                // INVISIBLE rows (hosted: laid out but hidden so the host
                // mirror can read real styles) cost nothing at all.
                var lcs = lr ? getComputedStyle(lr) : null;
                if (lr && lcs.display !== 'none' && lcs.visibility !== 'hidden') chromeH += lr.offsetHeight + 8;
            }
            var availH = Math.max(120, safeH() - chromeH);
            w = availW; h = w / aspect;
            if (h > availH) { h = availH; w = h * aspect; }
            checks = [root];
            if (main) checks.push(main);
        }
        w = Math.max(0, Math.floor(w)); h = Math.max(0, Math.floor(h));
        window.__svDbg = { sides: sides, on: on, hudH: Math.round(hudH * 10) / 10, visRows: visRows, w: w, h: h, arr: arrangement, iw: window.innerWidth, ih: window.innerHeight };
        // converge: binary-search the largest 4:3 box whose whole flow (root,
        // main column) sits inside the safe area. (The HUD rows overlay the
        // root's corners now, so the old re-wrap spiral is gone — the check
        // stays as a cheap safety net for the centered column.)
        var loW = window.innerWidth * 0.01, loH = window.innerHeight * 0.01;
        var hiW = window.innerWidth - loW, hiH = window.innerHeight - loH;
        if (layoutSettled && !on && !hosted) {   // stack only: sides is exact, portrait never overflows, hosted fills
            var flowWorst = function (hh) {
                var ww = Math.floor(hh * aspect);
                // the HUD rows track --sv-root-w — they must follow the probe
                // width, or the search measures a stale (over-wide) layout
                document.documentElement.style.setProperty('--sv-root-w', ww + 'px');
                root.style.width = ww + 'px';
                root.style.height = Math.floor(hh) + 'px';
                var worst = 0;
                for (var j = 0; j < checks.length; j++) {
                    var rc = checks[j].getBoundingClientRect();
                    if (rc.bottom > hiH) worst = Math.max(worst, rc.bottom - hiH);
                    if (rc.top < loH) worst = Math.max(worst, loH - rc.top);
                    if (rc.right > hiW) worst = Math.max(worst, rc.right - hiW);
                    if (rc.left < loW) worst = Math.max(worst, loW - rc.left);
                }
                return worst;
            };
            if (flowWorst(h) > 0.5) {
                var bHi = h, bLo = Math.max(0, Math.floor(h * 0.4));
                for (var k = 0; k < 9 && bHi - bLo > 1; k++) {
                    var mid = (bLo + bHi) / 2;
                    if (flowWorst(mid) <= 0.5) bLo = mid;
                    else bHi = mid;
                }
                h = bLo;
                w = Math.floor(h * aspect);
            }
        }
        var changed = root.style.width !== w + 'px' || root.style.height !== h + 'px';
        root.style.width = w + 'px';
        root.style.height = h + 'px';
        document.documentElement.style.setProperty('--sv-root-w', w + 'px');
        window.__svAvailW = on && sides ? maxW : safeW();
        window.__svAvailH = on ? safeH() : availH;   // pad on: full height; pad off: minus the two letterbox rows
        // tell Phaser the parent changed: Scale.FIT measured it at boot (before
        // this contract sized it) and only re-fits on its own refresh — without
        // this the canvas keeps its boot size and overflows the root (the
        // invisible-bottom bug). Direct refresh: no events, no loops.
        if (changed) {
            try {
                var g = window.svGame;
                if (g && g.scale && typeof g.scale.refresh === 'function') {
                    // Phaser fits against its CACHED parent size: re-measure
                    // the parent first (synchronous DOM read), then refresh —
                    // and again on the next frame and shortly after, for
                    // engines/devices whose parent measurement lands late.
                    // Without this a pad toggle leaves the canvas at the
                    // previous size (the "small game" bug).
                    var refit = function () {
                        try {
                            var s = window.svGame && window.svGame.scale;
                            if (!s || typeof s.refresh !== 'function') return;
                            if (typeof s.getParentBounds === 'function') s.getParentBounds();
                            s.refresh();
                        } catch (err) { /* detached */ }
                    };
                    refit();
                    requestAnimationFrame(function () { requestAnimationFrame(refit); });
                    setTimeout(refit, 120);
                }
            } catch (e) { /* game not booted yet — it will FIT on boot */ }
        }
    }

    // ---- pad build (GENESIS grid) + gamepad + toggle ------------------------
    // Structure (arrange() reparents per mode): #sv-padrow (portrait band) ·
    // #sv-side-l / #sv-side-r (landscape columns) · #sv-joy zone ·
    // #sv-btnwrap (#sv-tip + #sv-btns) · #sv-pad-toggle (always, every device).
    var joyX = 0, joyY = 0, aimX = 0, aimY = 0, held = {};
    var joyEl = null, stickEl = null, lastJoySource = '';
    var btnIds = [];
    // GENESIS fill order: 1 2 5 / 3 4 6 / 7 8 9 (row, col) per button index
    var GEN = [[1, 1], [1, 2], [2, 1], [2, 2], [1, 3], [2, 3], [3, 1], [3, 2], [3, 3]];
    // set while svPad.remote() applies host state, so the change is not
    // echoed back to the host through the forward hook
    var applyingRemote = false;

    // fill a GENESIS grid from an `id:LABEL[:KEY],…` declaration (buildPad's
    // initial grid AND svPad.declare's hand-off grid)
    function fillButtons(container, spec) {
        btnIds.length = 0;
        held = {};
        container.innerHTML = '';
        String(spec || '').split(',').forEach(function (pair) {
            var kv = pair.split(':');
            var id = (kv[0] || '').trim();
            if (!id) return;
            var b = document.createElement('button');
            b.className = 'sv-tbtn';
            b.dataset.id = id;
            b.textContent = (kv[1] || id).trim();
            var key = (kv[2] || '').trim();
            if (key) b.dataset.key = key;   // synthesized while held (docs §12)
            // `id:LABEL:KEY:toggle` — a TOGGLE: tap flips a sticky state (the
            // key pulses down on engage and up on disengage), the button
            // carries .sv-on while engaged (PB GRIP, phix SLOW)
            if ((kv[3] || '').trim().toLowerCase() === 'toggle') b.dataset.toggle = '1';
            container.appendChild(b);
            btnIds.push(id);
        });
        // GENESIS grid: track count follows the used fill slots (unused hidden)
        var rows = 0, cols = 0;
        for (var i = 0; i < Math.min(container.children.length, GEN.length); i++) {
            rows = Math.max(rows, GEN[i][0]);
            cols = Math.max(cols, GEN[i][1]);
        }
        container.style.gridTemplateColumns = 'repeat(' + cols + ', auto)';
        container.style.gridTemplateRows = 'repeat(' + rows + ', auto)';
        for (var b2 = 0; b2 < Math.min(container.children.length, GEN.length); b2++) {
            container.children[b2].style.gridRow = String(GEN[b2][0]);
            container.children[b2].style.gridColumn = String(GEN[b2][1]);
        }
    }

    // GENESIS placement for the SYSTEM button grid: the page's extra buttons
    // first (display:contents wrapper), then FULL and PAD
    function placeSystemButtons() {
        var g = document.getElementById('sv-sysbtns');
        if (!g) return;
        var extra = document.getElementById('sv-sysbtn-extra');
        var kids = extra ? Array.prototype.slice.call(extra.children) : [];
        var pb = g.querySelector('#sv-pause-btn');
        var fs = g.querySelector('#sv-fs');
        var tg = g.querySelector('#sv-pad-toggle');
        if (pb) kids.push(pb);
        if (fs) kids.push(fs);
        if (tg) kids.push(tg);
        for (var i = 0, k = 0; i < kids.length && k < GEN.length; i++) {
            if (!kids[i].offsetHeight) continue;   // hidden buttons take no slot
            kids[i].style.gridRow = String(GEN[k][0]);
            kids[i].style.gridColumn = String(GEN[k][1]);
            k++;
        }
    }

    function buildPad() {
        var body = document.body;
        if (!body) return;
        var btnsDecl = (body.dataset.svButtons || '').trim();

        var joy = document.createElement('div');
        joy.id = 'sv-joy';
        joyEl = joy;
        var stick = document.createElement('div');
        stick.id = 'sv-stick';
        stickEl = stick;
        joy.appendChild(stick);
        // quadrant direction markers (docs §12): light up while that way is held
        [['up', '▲'], ['down', '▼'], ['left', '◀'], ['right', '▶']].forEach(function (d) {
            var a = document.createElement('div');
            a.className = 'sv-qn sv-qn-' + d[0];
            a.textContent = d[1];
            joy.appendChild(a);
        });

        var tip = document.createElement('div');
        tip.id = 'sv-tip';
        tip.textContent = body.dataset.svTouchHint || '';

        var btns = document.createElement('div');
        btns.id = 'sv-btns';
        fillButtons(btns, btnsDecl);

        var wrap = document.createElement('div');
        wrap.id = 'sv-btnwrap';
        // the joywrap: the band's LEFT half — [info block above the joystick],
        // the mirror of #sv-btnwrap ([widget above tip + buttons])
        var joywrap = document.createElement('div');
        joywrap.id = 'sv-joywrap';
        var sideL = document.createElement('div');
        sideL.id = 'sv-side-l';
        var sideR = document.createElement('div');
        sideR.id = 'sv-side-r';
        var padrow = document.createElement('div');
        padrow.id = 'sv-padrow';
        // the INFO BLOCK (docs §12): the SYSTEM set — shown only while the pad
        // is on; pad-off the frame set becomes the letterbox top row instead.
        // (v6: no tabs — GAME lives in the right column / bottom row, SYSTEM
        // in the left column / top row, one set per surface.)
        var info = document.createElement('div');
        info.id = 'sv-info';
        // the game SET: every data-sv-hud row the page declares — the RIGHT
        // column above the tip + buttons pad-on, the letterbox BOTTOM row off
        var gameSet = document.createElement('div');
        gameSet.id = 'sv-set-game';
        // the frame SET (docs §12): the game title, the loading/running state,
        // a slot for the page's own frame controls, fullscreen and the pad
        // toggle — the letterbox TOP ROW when the pad is off, the left column
        // above the joystick when it is on
        var setFrame = document.createElement('div');
        setFrame.id = 'sv-set-frame';
        var title = document.createElement('span');
        title.id = 'sv-title';
        title.textContent = document.title;
        var status = document.createElement('span');
        status.id = 'sv-status';
        status.textContent = 'LOADING';
        var frameExtra = document.createElement('div');
        frameExtra.id = 'sv-frame-extra';   // pages drop their own frame ROWS here
        // the SYSTEM button grid: the page's own system buttons (#sv-sysbtn-extra),
        // then FULL and PAD — same grid + cell metrics as the gamepad buttons
        var sysbtns = document.createElement('div');
        sysbtns.id = 'sv-sysbtns';
        var sysbtnExtra = document.createElement('div');
        sysbtnExtra.id = 'sv-sysbtn-extra';
        var fs = document.createElement('button');
        fs.className = 'sv-sbtn';
        fs.id = 'sv-fs';
        fs.type = 'button';
        fs.textContent = 'FULL';
        fs.title = 'toggle fullscreen';
        if (!document.documentElement.requestFullscreen) fs.style.display = 'none';
        fs.addEventListener('click', function () {
            if (document.fullscreenElement) { document.exitFullscreen(); }
            else { document.documentElement.requestFullscreen().catch(function () {}); }
        });
        document.addEventListener('fullscreenchange', function () {
            fs.textContent = document.fullscreenElement ? 'EXIT' : 'FULL';
            fs.setAttribute('aria-pressed', document.fullscreenElement ? 'true' : 'false');
        });
        // the letterbox ROWS (pad off): the frame set rides on top of the game
        // area, the game set below it — two text rows, nothing else
        var top = document.createElement('div');
        top.id = 'sv-top';
        var bottom = document.createElement('div');
        bottom.id = 'sv-bottom';
        // the RESERVED SLOT / game widget (docs §12): a standard region above
        // the buttons where games may reparent compact visuals (the hub's
        // minimap is the first occupant). Hidden when empty; when the pad is
        // off it overlays the game area's bottom-right corner instead.
        var slot = document.createElement('div');
        slot.id = 'sv-slot';
        // NOTE: no #sv-main here — restructure() already created the single
        // layout column; arrange() moves the padrow into IT (a second
        // #sv-main would fork the layout and split the height budget)

        var toggle = document.createElement('button');
        toggle.className = 'sv-sbtn';
        toggle.id = 'sv-pad-toggle';
        toggle.type = 'button';
        toggle.textContent = 'PAD';
        toggle.title = 'show / hide virtual controls (gamepad Start also toggles)';
        toggle.setAttribute('aria-pressed', String(padOn()));
        toggle.addEventListener('click', function () { setPadVisible(!padOn()); });
        // the PAUSE button (docs §12): every game page can pause; the hub
        // page hides it outside a game session (its CSS) and forwards the
        // taps into the hosted frame instead of pausing itself
        var pauseBtn = document.createElement('button');
        pauseBtn.className = 'sv-sbtn';
        pauseBtn.id = 'sv-pause-btn';
        pauseBtn.type = 'button';
        pauseBtn.textContent = 'PAUS';
        pauseBtn.title = 'pause / resume the game';
        pauseBtn.style.display = 'none';   // shown once the page reports ready
        pauseBtn.addEventListener('click', function () {
            if (!document.body || !('svPauseable' in document.body.dataset)) return;   // the hub wires its own
            setPause(!pauseOpen);
        });
        setFrame.appendChild(title);
        setFrame.appendChild(status);
        setFrame.appendChild(frameExtra);
        setFrame.appendChild(sysbtns);
        sysbtns.appendChild(sysbtnExtra);
        sysbtns.appendChild(pauseBtn);
        sysbtns.appendChild(fs);
        sysbtns.appendChild(toggle);

        // ---- the PAUSE MENU (docs §12): centered on the game view — the
        // contract renders it inside [data-sv-root] (which fills the game
        // area standalone AND hosted), so it is always over the game. ESC /
        // PAUS open it; BACK resumes; QUIT leaves the game. The knobs are the
        // Settings contract's first tenants: VOLUME everywhere, MUSIC where
        // the page declares data-sv-music (PeriLune today).
        var pause = document.createElement('div');
        pause.id = 'sv-pause';
        var pbox = document.createElement('div');
        pbox.id = 'sv-pausebox';
        var ptitle = document.createElement('div');
        ptitle.id = 'sv-pause-title';
        ptitle.innerHTML = 'PAUSED &middot; <b id="sv-pause-name"></b>';
        ptitle.querySelector('#sv-pause-name').textContent = document.title;
        pbox.appendChild(ptitle);
        pbox.appendChild(buildKnob('VOLUME', 'master'));
        if (document.body.dataset.svMusic != null) pbox.appendChild(buildKnob('MUSIC', 'music'));
        var pbtns = document.createElement('div');
        pbtns.className = 'sv-pausebtns';
        var backBtn = document.createElement('button');
        backBtn.className = 'sv-sbtn';
        backBtn.id = 'sv-pause-back';
        backBtn.type = 'button';
        backBtn.textContent = 'BACK';
        backBtn.title = 'resume the game';
        backBtn.addEventListener('click', function () { setPause(false); });
        var quitBtn = document.createElement('button');
        quitBtn.className = 'sv-sbtn';
        quitBtn.id = 'sv-pause-quit';
        quitBtn.type = 'button';
        quitBtn.textContent = 'QUIT';
        quitBtn.title = 'exit the game and return to orbit';
        quitBtn.addEventListener('click', function () {
            if (hosted) { try { window.parent.postMessage({ type: 'sv:quit' }, location.origin); } catch (e) { /* ignore */ } }
            else { var home = document.body.dataset.svHome; if (home) location.href = home; }
        });
        pbtns.appendChild(backBtn);
        pbtns.appendChild(quitBtn);
        var src = document.body.dataset.svSource;
        if (src) {
            var srcBtn = document.createElement('a');
            srcBtn.className = 'sv-sbtn';
            srcBtn.id = 'sv-pause-source';
            srcBtn.href = src;
            srcBtn.target = '_blank';
            srcBtn.rel = 'noopener';
            srcBtn.setAttribute('aria-label', 'Source code — opens in a new tab');
            srcBtn.textContent = 'SRC';
            srcBtn.title = 'the game\'s source code on GitHub (opens in a new tab)';
            pbtns.appendChild(srcBtn);
        }
        pbox.appendChild(pbtns);
        pause.appendChild(pbox);

        body.appendChild(top);
        body.appendChild(bottom);
        body.appendChild(sideL);
        body.appendChild(sideR);
        body.appendChild(padrow);
        body.appendChild(joywrap);
        body.appendChild(slot);
        body.appendChild(info);
        body.appendChild(gameSet);   // arrange() re-parents per mode
        body.appendChild(setFrame);  // (ditto — getElementById needs it attached)
        body.appendChild(wrap);
        body.appendChild(joy);
        body.appendChild(tip);
        body.appendChild(btns);
        // the menu lives INSIDE the game view: centered on the game, and it
        // must never be a reason to move the root (the iframe reload bug)
        var pRoot = document.querySelector('[data-sv-root]');
        (pRoot || document.body).appendChild(pause);
        window.addEventListener('storage', function (e) {
            // same-origin agreement: the hub's toggle propagates to open games
            // (never in hosted mode — the host decides)
            if (hosted) return;
            if (e.key === 'sv.pad' && (e.newValue === 'on' || e.newValue === 'off' || e.newValue === 'auto')) {
                padPref = e.newValue;
                applyVisibility();
            }
        });

        var ox = 0, oy = 0, active = false, joyPid = null;
        joy.addEventListener('pointerdown', function (e) {
            // SINGLE-TOUCH: while a finger drives the stick, further fingers
            // landing here are ignored - re-centering the origin would jump
            // the driver's vector to the new finger
            if (active) return;
            active = true;
            joyPid = e.pointerId;
            ox = e.clientX; oy = e.clientY;
            try { joy.setPointerCapture(e.pointerId); } catch (err) { /* detached */ }
            stick.style.opacity = '1';
            var jb = joy.getBoundingClientRect();
            stick.style.left = (e.clientX - jb.left - 21) + 'px';
            stick.style.top = (e.clientY - jb.top - 21) + 'px';
            lastJoySource = 'touch';
            e.preventDefault();
        });
        joy.addEventListener('pointermove', function (e) {
            if (!active || e.pointerId !== joyPid) return;   // only the driver finger steers
            var dx = e.clientX - ox, dy = e.clientY - oy;
            var len = Math.hypot(dx, dy), R = 60;
            if (len > R) { dx = dx / len * R; dy = dy / len * R; }
            stick.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
            setJoy(dx / R, dy / R, 'touch');
            e.preventDefault();
        });
        var release = function (e) {
            // only the driving finger's release ends the gesture (a second
            // finger's events never reach here - capture - but guard anyway)
            if (joyPid !== null && e && e.pointerId !== undefined && e.pointerId !== joyPid) return;
            active = false;
            joyPid = null;
            stick.style.transform = 'translate(0,0)';
            stick.style.opacity = '0.35';
            // the dynamic stick origin came from inline left/top — clear it so
            // the CSS resting position (dead center) takes over again
            stick.style.left = '';
            stick.style.top = '';
            setJoy(0, 0, 'touch');
        };
        joy.addEventListener('pointerup', release);
        joy.addEventListener('pointercancel', release);
        joy.addEventListener('lostpointercapture', function (e) { release(e); });
        // per-FINGER holds: a button releases only when NO pointer that is
        // pressing it has lifted - two fingers on FIRE, one lifts, FIRE stays
        var btnHolders = {};
        btns.addEventListener('pointerdown', function (e) {
            var b = e.target.closest('.sv-tbtn');
            if (!b) return;
            var id = b.dataset.id;
            (btnHolders[id] = btnHolders[id] || {})[e.pointerId] = true;
            try { b.setPointerCapture(e.pointerId); } catch (err) { /* detached */ }
            // a TOGGLE flips its sticky state on the press; releases are
            // meaningless for it (the state lives until the next tap)
            setBtnHeld(id, b.dataset.toggle ? !held[id] : true);
            e.preventDefault();
        });
        var unheld = function (e) {
            var b = e.target.closest('.sv-tbtn');
            if (!b || b.dataset.toggle) return;
            var id = b.dataset.id;
            var hs = btnHolders[id];
            if (!hs || !hs[e.pointerId]) return;   // not this finger's press
            delete hs[e.pointerId];
            var remaining = 0;
            for (var k in hs) remaining++;
            if (remaining === 0) setBtnHeld(id, false);
        };
        btns.addEventListener('pointerup', unheld);
        btns.addEventListener('pointercancel', unheld);
    }

    // button hold state + the declared KEY synthesized while held
    var pendingToggleUp = {};
    function setBtnHeld(id, v) {
        var was = held[id];
        if (was === v) return;
        held[id] = v;
        var b = document.querySelector('.sv-tbtn[data-id="' + id + '"]');
        if (b) { b.classList.toggle('held', v); if (b.dataset.toggle) b.classList.toggle('sv-on', v); }
        // a key moves only on a real transition: releasing a never-held
        // button (the harness hook's initial sweep) sends nothing
        if ((was !== undefined || v) && b && b.dataset.key && !b.dataset.toggle) sendKey(b.dataset.key, v);
        // a TOGGLE's key is a PULSE per tap: down now, up a couple of frames
        // later - keyboard-edge games (PB's _tLatched) see exactly one press,
        // hold-readers (phix SLOW) use the sticky held() state instead. Only
        // on ENGAGE: a release (the harness sweep, a host correction) must
        // never pulse - it is not a tap
        if (b && b.dataset.toggle && b.dataset.key && v) {
            sendKey(b.dataset.key, true);
            clearTimeout(pendingToggleUp[id]);
            pendingToggleUp[id] = setTimeout(function () { sendKey(b.dataset.key, false); }, 60);
        }
        emitForward();
    }

    // mirror local pad state to the host frame's svPad.forward hook (the hub
    // forwards it into the hosted game). Skipped while remote() applies host
    // state — that change came FROM the host, echoing it would loop.
    function emitForward() {
        if (applyingRemote || typeof window.__svForward !== 'function') return;
        var h = {};
        for (var k in held) if (held[k]) h[k] = true;
        try { window.__svForward({ x: joyX, y: joyY, held: h }); } catch (e) { /* host gone */ }
    }

    // joystick state + 8-way synthetic keys (WASD AND arrows — every movement
    // scheme answers; audited: every game ORs its schemes, so no double-count)
    var dirKeys = {
        left: ['ArrowLeft', 'a'], right: ['ArrowRight', 'd'],
        up: ['ArrowUp', 'w'], down: ['ArrowDown', 's']
    };
    var dirState = { left: false, right: false, up: false, down: false };
    function setDir(dir, want) {
        if (dirState[dir] === want) return;
        dirState[dir] = want;
        // quadrant feedback: the chevron lights while that way is held, plus a
        // short haptic tick on every sector change (touch + gamepad paths)
        if (joyEl) joyEl.classList.toggle('on-' + dir, want);
        if (want && navigator.vibrate) {
            try { navigator.vibrate(12); } catch (e) { /* unsupported */ }
        }
        for (var i = 0; i < dirKeys[dir].length; i++) sendKey(dirKeys[dir][i], want);
    }
    function setJoy(x, y, source) {
        // a gamepad release must not clobber an active touch drag
        if (source === 'gamepad' && Math.hypot(x, y) === 0 && lastJoySource !== 'gamepad') return;
        lastJoySource = source;
        joyX = x; joyY = y;
        setDir('left', x < -0.5);
        setDir('right', x > 0.5);
        setDir('up', y < -0.5);
        setDir('down', y > 0.5);
        mirrorStick();
        emitForward();
    }
    // the gamepad's stick mirrors into the zone so touch and pad agree visually
    function mirrorStick() {
        if (!joyEl || !stickEl || lastJoySource !== 'gamepad') return;
        var jb = joyEl.getBoundingClientRect();
        if (jb.width === 0) return;   // pad hidden right now
        var m = Math.hypot(joyX, joyY);
        stickEl.style.left = (jb.width / 2 - 21 + (m > 0.05 ? joyX * 40 : 0)) + 'px';
        stickEl.style.top = (jb.height / 2 - 21 + (m > 0.05 ? joyY * 40 : 0)) + 'px';
        stickEl.style.transform = 'translate(0,0)';
        stickEl.style.opacity = m > 0.05 ? '1' : '0.35';
    }
    // ---- show / hide (every device; gamepad Start also toggles) -------------
    function setPadVisible(v) {
        padPref = v ? 'on' : 'off';
        try { localStorage.setItem('sv.pad', padPref); } catch (e) { /* storage off */ }
        applyVisibility();
    }
    function applyVisibility() {
        var on = padOn();
        var t = document.getElementById('sv-pad-toggle');
        if (t) {
            t.classList.toggle('off', !on);
            t.setAttribute('aria-pressed', String(on));
        }
        arrangement = '';   // force arrange() to re-run for the new mode
        applyMode();
        relayout();
        // tell the page (the hub reparents its minimap into the slot)
        try { document.dispatchEvent(new CustomEvent('sv:pad', { detail: { on: on } })); } catch (e) { /* old engines */ }
    }

    // ---- gamepad (standard mapping, docs §12) --------------------------------
    var gpActive = false, gpStartLatch = false;
    function gpPoll() {
        if (!gpActive) return;
        var pads = navigator.getGamepads ? navigator.getGamepads() : [];
        var gp = null, i;
        for (i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) { gp = pads[i]; break; }
        if (!gp) { gpActive = false; setJoy(0, 0, 'gamepad'); return; }
        var lx = gp.axes[0] || 0, ly = gp.axes[1] || 0;
        if (Math.hypot(lx, ly) < 0.18) { lx = 0; ly = 0; }
        if (gp.buttons[14] && gp.buttons[14].pressed) lx = -1;
        if (gp.buttons[15] && gp.buttons[15].pressed) lx = 1;
        if (gp.buttons[12] && gp.buttons[12].pressed) ly = -1;
        if (gp.buttons[13] && gp.buttons[13].pressed) ly = 1;
        setJoy(lx, ly, 'gamepad');
        var rx = gp.axes[2] || 0, ry = gp.axes[3] || 0;
        aimX = Math.abs(rx) > 0.15 ? rx : 0;
        aimY = Math.abs(ry) > 0.15 ? ry : 0;
        var order = [0, 1, 2, 3, 4, 5, 6, 7];   // A B X Y LB RB LT RT
        for (var b = 0; b < order.length && b < btnIds.length; b++) {
            var st = gp.buttons[order[b]];
            setBtnHeld(btnIds[b], !!(st && (st.pressed || st.value > 0.5)));
        }
        var st9 = !!(gp.buttons[9] && gp.buttons[9].pressed);
        if (st9 && !gpStartLatch) setPadVisible(!padOn());
        gpStartLatch = st9;
        if (window.requestAnimationFrame) window.requestAnimationFrame(gpPoll);
        else window.setTimeout(gpPoll, 16);
    }
    window.addEventListener('gamepadconnected', function () {
        if (!gpActive) { gpActive = true; gpPoll(); }
    });
    window.addEventListener('gamepaddisconnected', function () {
        var pads = navigator.getGamepads ? navigator.getGamepads() : [];
        var any = false;
        for (var i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) any = true;
        if (!any) { gpActive = false; setJoy(0, 0, 'gamepad'); }
    });
    // a pad already paired at load never fires gamepadconnected — sweep once
    window.setTimeout(function () {
        if (hosted) return;   // the host frame drives input; no gamepad here
        var pads = navigator.getGamepads ? navigator.getGamepads() : [];
        for (var i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) { gpActive = true; gpPoll(); break; }
    }, 600);

    window.svPad = {
        state: function () {
            var o = window.__svPadTest;   // harness hook: {x, y, held:{id:true}}
            if (o) return {
                x: o.x || 0, y: o.y || 0,
                held: function (id) { return !!(o.held && o.held[id]); },
                aim: function () { return { x: 0, y: 0 }; }
            };
            return {
                x: joyX, y: joyY,
                held: function (id) { return !!held[id]; },
                aim: function () { return { x: aimX, y: aimY }; }
            };
        },
        setVisible: function (v) { setPadVisible(!!v); },
        // ---- hosted-mode bridge (the host frame drives this document) ------
        // apply the host's pad state: joystick + button holds, with the held
        // buttons' declared keys synthesized here (the game reads held() AND
        // receives the real key events, exactly as with a local pad)
        remote: function (s) {
            applyingRemote = true;
            setJoy(s && typeof s.x === 'number' ? s.x : 0, s && typeof s.y === 'number' ? s.y : 0, 'remote');
            for (var i = 0; i < btnIds.length; i++) {
                var id = btnIds[i];
                setBtnHeld(id, !!(s && s.held && s.held[id]));
            }
            applyingRemote = false;
        },
        // re-declare the button grid (the host adopts the embedded game's own
        // data-sv-buttons while it is open, and restores its own on end)
        declare: function (spec) {
            var b = document.getElementById('sv-btns');
            if (!b) return;
            fillButtons(b, spec);
        },
        tip: function (text) {
            var t = document.getElementById('sv-tip');
            if (t) t.textContent = text || '';
        },
        // a game pushes a TOGGLE button's true state (a physical-keyboard
        // flip, a saved preference). SILENT: no key is synthesized (the game
        // already reacted to the real input — a pulse here would toggle it
        // AGAIN); the sticky state + .sv-on are corrected and a hosted host
        // is told through sv:toggle so its own pad agrees.
        setToggle: function (id, on) {
            var v = !!on;
            var was = !!held[id];
            held[id] = v;
            var bs = document.querySelectorAll('.sv-tbtn[data-id="' + id + '"], .sv-sbtn[data-id="' + id + '"]');
            for (var i = 0; i < bs.length; i++) {
                bs[i].classList.toggle('sv-on', v);
                if (bs[i].dataset.toggle) bs[i].classList.toggle('held', v);
            }
            // NOTE: no emitForward here — in hosted mode the sv:toggle post is
            // the only channel to the host, and a forward would echo the OLD
            // frame state right back through remote(), cancelling the flip
            if (hosted) { try { window.parent.postMessage({ type: 'sv:toggle', id: id, on: v }, location.origin); } catch (e) { /* ignore */ } }
        },
        // host hook: called with the local pad state after every change
        forward: function (fn) { window.__svForward = fn; }
    };

    // wrap HUD rows + the root into #sv-main (the layout's central column).
    // The hub is restructured like every game (data-sv-root, no HUD rows).
    function restructure() {
        var first = document.querySelector('[data-sv-hud]') || document.querySelector('[data-sv-root]');
        if (!first) return;
        var main = document.createElement('div');
        main.id = 'sv-main';
        // hoist the column out of the page's wrappers: wrappers that used to
        // own the layout (e.g. a height:100% page frame) collapse instead of
        // pinning the pad. v7.1: mount into the page's <main> when it has one
        // (the pages emit it for the landmark/axe rules) — restructure()'s
        // display:contents pass below already collapses it, so the layout is
        // byte-for-byte the body-level column it always was.
        var anc = [];
        var a = first.parentElement;
        while (a && a !== document.body) { anc.push(a); a = a.parentElement; }
        if (first.parentNode) first.parentNode.insertBefore(main, first);
        document.querySelectorAll('[data-sv-hud]').forEach(function (r) { main.appendChild(r); });
        var root = document.querySelector('[data-sv-root]');
        if (root) main.appendChild(root);
        (document.querySelector('main') || document.body).appendChild(main);
        anc.forEach(function (el) {
            // the wrapper's layout role is gone: remove its box entirely while
            // keeping descendants (and any fixed overlays inside) rendering
            el.style.setProperty('display', 'contents', 'important');
        });
    }

    // ---- mode classes + contract style -------------------------------------
    var applyMode = function () {
        if (!document.body) return;   // head-time call: body not parsed yet
        // re-evaluate every call: a head-time matchMedia can be premature on
        // some mobile browsers (wrong pointer class before first layout)
        touch = window.matchMedia('(pointer: coarse)').matches || /[?&]touch/.test(location.search);
        var land = touch && window.innerWidth >= window.innerHeight;
        document.body.classList.toggle('sv-hosted', hosted);
        document.body.classList.toggle('sv-touch', touch);
        document.body.classList.toggle('sv-landscape', land);
        document.body.classList.toggle('sv-portrait', touch && !land);
        document.body.classList.toggle('sv-pad-on', padOn());
        // sides arrangement: pad visible AND (landscape OR desktop — a desktop
        // player who reveals the pad gets the side columns too)
        document.body.classList.toggle('sv-sides', padOn() && (land || !touch));
    };
    var style = document.createElement('style');
    style.textContent =
        'html, body { height: 100%; overflow: hidden; }' +
        'body { margin: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 1vh 1vw; box-sizing: border-box; gap: 8px; }' +
        '[data-sv-root] { position: relative; margin: 0; flex: 0 0 auto; }' +
        // the GAME VIEW frame: the same dotted line the joystick draws, so the
        // player always sees exactly where the display ends (night-sky
        // backgrounds bleed into the page color otherwise). A ::after border
        // draws over the canvas AND a hosted iframe without affecting layout.
        '[data-sv-root]::after { content: ""; position: absolute; inset: 0; pointer-events: none;' +
        ' border: 2px dashed rgba(0, 255, 204, 0.25); border-radius: 2px; z-index: 60; }' +
        '#sv-main { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; }' +
        'body.sv-pad-on #sv-main { height: 100%; }' +
        '#sv-side-l, #sv-side-r { display: none; flex: 0 0 auto; flex-direction: column; width: var(--sv-side-w, 220px); height: 100%; box-sizing: border-box; min-height: 0; }' +
        'body.sv-sides #sv-main { flex-direction: row; justify-content: center; height: 100%; }' +
        'body.sv-sides #sv-side-l, body.sv-sides #sv-side-r { display: flex; }' +
        'body.sv-sides #sv-side-l { gap: 8px; justify-content: center; }' +
        'body.sv-sides #sv-side-r { align-items: center; justify-content: center; gap: 8px; }' +
        // the INFO BLOCK (pad on): the SYSTEM set — title · status · page
        // controls · fullscreen · pad, stacked above the joystick. Hidden
        // pad-off: the frame set becomes the letterbox top row instead.
        '#sv-info { display: none; flex-direction: column; gap: 6px; width: 100%;' +
        '           min-width: 0; min-height: 0; overflow: hidden; flex: 0 1 auto; }' +
        'body.sv-pad-on #sv-info { display: flex; }' +
        // the GAME SET: the HUD rows — pad on they ride the RIGHT column (above
        // the widget + tip + buttons), each game-info piece on its OWN row,
        // stacked; the set never shrinks below its content, so nothing can
        // slide behind the buttons
        '#sv-set-game { display: none; }' +
        'body.sv-pad-on #sv-btnwrap #sv-set-game, body.sv-sides #sv-side-r #sv-set-game,' +
        'body.sv-pad-on #sv-padrow #sv-btnwrap #sv-set-game { display: flex; flex-direction: column;' +
        '                     align-items: stretch; gap: 6px; width: 100%; min-width: 0; min-height: 0;' +
        '                     overflow: hidden; flex: 0 0 auto; }' +
        // width:100% only while the pad is ON (the stacked right column). The
        // rule must NOT reach the host's mirror clones pad-off — each clone
        // demanding the full row width is what wrapped them into multiple
        // letterbox rows (the hub document has no direct-child override).
        // PAD-ON every row is a stretched COLUMN: each game-info piece (a
        // stat, a widget, a bar) gets its own full-width row — no wrapped
        // multi-element rows inside the narrow column.
        'body.sv-pad-on #sv-set-game [data-sv-hud] { width: 100% !important; max-width: 100% !important; margin: 0 !important;' +
        '                             flex: 0 0 auto; display: flex !important; flex-direction: column !important;' +
        '                             align-items: stretch !important; gap: 4px !important; flex-wrap: nowrap !important;' +
        '                             height: auto !important; min-height: 0 !important; }' +
        'body.sv-pad-on #sv-set-game [data-sv-hud] > * { max-width: 100%; margin: 0 !important; }' +
        // a BAR row (the page marks its track with data-sv-bar): the TRACK is
        // the piece — full column width pad-on — and the FILL is never
        // touched (its inline % width IS the game's data; forcing the fill
        // was the "bar is always full" bug). Height matches one text row.
        // the track's own font pins `1.5em` to one standard text row (~18px)
        'body.sv-pad-on #sv-set-game [data-sv-bar] { width: 100% !important; height: 1.5em !important;' +
        '                              font-size: 12px !important; flex: 0 0 auto !important; min-height: 0 !important; }' +
        // the frame SET: title · status · page slot · fullscreen · pad — a
        // stacked column in the left block, one row in the letterbox top
        '#sv-set-frame { display: flex; flex-direction: column; align-items: stretch; gap: 6px; min-width: 0; }' +
        '#sv-title { font-size: 11px; letter-spacing: 2px; color: #00ffcc; }' +
        '#sv-status { font-size: 11px; letter-spacing: 2px; color: #7a9bbd; }' +
        '#sv-frame-extra { display: flex; flex-direction: column; gap: 6px; min-width: 0; }' +
        // (system button styling lives in .sv-sbtn — shared with the pad's
        // .sv-tbtn look; the toggle's off state keeps the dashed border)
        '#sv-pad-toggle.off { color: #7a9bbd; border-style: dashed; }' +
        // the SYSTEM buttons: the SAME look and cell metrics as the gamepad
        // buttons (.sv-tbtn), placed by the same GENESIS order in a 3-col
        // grid; pad-off the letterbox row carries them as compact same-color
        // chips (a 44px cell cannot fit a two-text-row frame)
        '#sv-sysbtns { display: flex; flex-direction: column; gap: 8px; width: 100%; min-width: 0; }' +
        'body.sv-pad-on #sv-sysbtns { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }' +
        'body:not(.sv-pad-on) #sv-sysbtns { flex-direction: row; justify-content: flex-start; width: auto; flex: 0 0 auto; }' +
        '#sv-sysbtn-extra { display: contents; }' +
        // the PAUSE MENU: centered on the game view (it lives INSIDE
        // [data-sv-root]), above the view border and the hub overlay
        '#sv-pause { display: none; position: absolute; inset: 0; z-index: 80;' +
        ' align-items: center; justify-content: center; background: rgba(5, 10, 16, 0.72); }' +
        '#sv-pause.open { display: flex; }' +
        '#sv-pausebox { display: flex; flex-direction: column; gap: 16px; align-items: center;' +
        ' padding: 20px 26px; background: #0a121c; border: 1px solid #2a4a66; border-radius: 10px; min-width: 230px; }' +
        '#sv-pause-title { font-size: 13px; letter-spacing: 3px; color: #00ffcc; }' +
        '#sv-pause-title b { color: #ffffff; }' +
        '.sv-knobrow { display: flex; align-items: center; gap: 12px; width: 100%;' +
        ' justify-content: space-between; }' +
        '.sv-knoblabel { font-size: 11px; letter-spacing: 2px; color: #7a9bbd; }' +
        '.sv-knobval { font-size: 11px; color: #c9d1d9; min-width: 38px; text-align: right; }' +
        '.sv-knob { width: 54px; height: 54px; border-radius: 50%; background: #111; position: relative;' +
        ' border: 2px dashed rgba(0, 255, 204, 0.3); touch-action: none; cursor: pointer; flex: 0 0 auto; }' +
        '.sv-knobmark { position: absolute; left: calc(50% - 1.5px); top: 7px; width: 3px; height: 16px;' +
        ' background: #00ffcc; border-radius: 2px; transform-origin: 1.5px 20px; }' +
        '.sv-pausebtns { display: flex; gap: 10px; }' +
        '#sv-pause-quit:hover { color: #ff6b6b; border-color: #ff6b6b; }' +
        '.sv-sbtn { background: #111; color: #00ffcc; border: 1px solid #2a4a66; border-radius: 8px; text-decoration: none;' +
        ' font-family: inherit; font-size: 12px; letter-spacing: 1px; padding: 12px 6px; white-space: nowrap;' +
        ' overflow: hidden; text-overflow: ellipsis; text-decoration: none; user-select: none; -webkit-user-select: none;' +
        ' touch-action: manipulation; cursor: pointer; }' +
        '.sv-sbtn:hover { color: #7dffb0; border-color: #3a5a76; }' +
        '.sv-sbtn:active { background: #00ffcc; color: #111; }' +
        'body:not(.sv-pad-on) .sv-sbtn { padding: 5px 9px; font-size: 11px; border-radius: 6px; }' +
        '#sv-slot canvas { pointer-events: auto; }' +
        '#sv-joy { position: relative; border: 2px dashed rgba(0, 255, 204, 0.25); border-radius: 12px; background: rgba(17, 34, 51, 0.35); touch-action: none; }' +
        '#sv-joy::before { content: ""; position: absolute; left: 50%; top: 50%; width: 64px; height: 64px;' +
        ' margin: -32px 0 0 -32px; border: 2px solid rgba(0, 255, 204, 0.18); border-radius: 50%; pointer-events: none; }' +
        '#sv-stick { position: absolute; width: 42px; height: 42px; border-radius: 50%;' +
        ' background: #00ffcc; opacity: 0.35; left: calc(50% - 21px); top: calc(50% - 21px); transform: translate(0,0); pointer-events: none; }' +
        '.sv-qn { position: absolute; font-size: 14px; line-height: 14px; color: rgba(0, 255, 204, 0.3); pointer-events: none; }' +
        '.sv-qn-up { top: 6%; left: 50%; margin-left: -7px; }' +
        '.sv-qn-down { bottom: 6%; left: 50%; margin-left: -7px; }' +
        '.sv-qn-left { left: 5%; top: 50%; margin-top: -7px; }' +
        '.sv-qn-right { right: 5%; top: 50%; margin-top: -7px; }' +
        '#sv-joy.on-up .sv-qn-up, #sv-joy.on-down .sv-qn-down,' +
        '#sv-joy.on-left .sv-qn-left, #sv-joy.on-right .sv-qn-right { color: #00ffcc; }' +
        '#sv-btnwrap { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-width: 0; }' +
        '#sv-tip { font-size: 11px; letter-spacing: 1px; color: #7a9bbd; text-align: center; }' +
        '#sv-btns { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; width: 100%; }' +
        '.sv-tbtn { background: #111; color: #00ffcc; border: 1px solid #2a4a66; border-radius: 8px;' +
        ' font-family: inherit; font-size: 12px; letter-spacing: 1px; padding: 12px 6px; white-space: nowrap;' +
        ' overflow: hidden; text-overflow: ellipsis;' +
        ' user-select: none; -webkit-user-select: none; touch-action: manipulation; cursor: pointer; }' +
        '.sv-tbtn.held { background: #00ffcc; color: #111; }' +
        // a toggle's ON state (pages flip it; labels stay ≤4 characters)
        '.sv-tbtn.sv-on { background: rgba(0, 255, 204, 0.16); border-color: #00ffcc; }' +
        '#sv-padrow { display: flex; width: 100%; flex: 1 1 auto; min-height: 130px; gap: 10px; }' +
        // the band's left half: [info above the joystick] — the mirror of the
        // right half's [widget above tip + buttons]
        '#sv-joywrap { display: none; }' +
        '#sv-padrow #sv-joywrap { display: flex; flex-direction: column; gap: 8px; flex: 1 1 50%; min-width: 0; min-height: 0; }' +
        '#sv-padrow #sv-joy { aspect-ratio: 1 / 1; width: 100%; flex: 0 0 auto; min-height: 0; }' +
        '#sv-padrow #sv-joywrap { justify-content: center; }' +
        '#sv-padrow #sv-btnwrap { flex: 1 1 50%; }' +
        // the game widget: game visuals (minimap etc.) above the buttons
        '#sv-slot { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; min-height: 0; }' +
        '#sv-slot:empty { display: none; }' +
        '#sv-slot > * { max-width: 100%; }' +
        'body.sv-sides #sv-joy { aspect-ratio: 1 / 1; width: 100%; flex: 0 0 auto; }' +
        'body.sv-sides #sv-btnwrap { width: 100%; }' +
        'body.sv-sides #sv-side-l { justify-content: center; }' +
        'body.sv-sides #sv-padrow { display: none !important; }' +
        'body.sv-sides #sv-btnwrap { display: none !important; }' +
        'body.sv-sides #sv-joywrap { display: none !important; }' +
        // the LETTERBOX rows (pad off): two single-line rows spanning the safe
        // width — the frame set on top (title · status · fullscreen · pad),
        // the HUD set below, the game fills what is left between them. The
        // vertical padding keeps row children (sliders poke past their row
        // via center alignment) inside the safe area.
        '#sv-top, #sv-bottom { display: none; flex: 0 0 auto; width: 100%; align-items: center;' +
        '                      justify-content: center; gap: 4px 14px; min-height: 0; min-width: 0; padding: 5px 0; }' +
        'body:not(.sv-pad-on) #sv-top, body:not(.sv-pad-on) #sv-bottom { display: flex; }' +
        'body:not(.sv-pad-on) #sv-info { display: none !important; }' +
        'body:not(.sv-pad-on) #sv-bottom #sv-set-game { display: flex !important; }' +
        'body:not(.sv-pad-on) #sv-top #sv-set-frame,' +
        'body:not(.sv-pad-on) #sv-bottom #sv-set-game { flex-direction: row; align-items: center; flex-wrap: nowrap !important; }' +
        // BOTH letterbox rows are JUSTIFIED the same way: they span the full
        // safe width and space-between separates their pieces
        'body:not(.sv-pad-on) #sv-top,' +
        'body:not(.sv-pad-on) #sv-bottom #sv-set-game { justify-content: space-between; }' +
        'body:not(.sv-pad-on) #sv-top #sv-set-frame,' +
        'body:not(.sv-pad-on) #sv-bottom #sv-set-game { flex: 1 1 auto; width: 100%; justify-content: space-between; }' +
        'body:not(.sv-pad-on) #sv-top #sv-set-frame > * { flex: 0 0 auto; }' +
        'body:not(.sv-pad-on) #sv-frame-extra { display: flex; flex-direction: row; gap: 4px 12px; align-items: center; }' +
        // descendant (not >): the host's mirror clones ride inside #sv-hudmirror
        // (dissolved below pad-off), so they must take the SAME single-row
        // styling the page's own rows get
        // PAD-OFF the rows dissolve (display: contents) — every game-info
        // PIECE (a stat, a widget, a bar) becomes a justified flex item of
        // the letterbox GAME row: leftmost flush left, rightmost flush right,
        // everything else evenly between. Nothing can be clipped: pieces
        // never shrink below their content.
        'body:not(.sv-pad-on) #sv-set-game [data-sv-hud] { display: contents !important; }' +
        'body:not(.sv-pad-on) #sv-set-game [data-sv-hud] > * { margin: 0 !important; flex: 0 0 auto;' +
        '                             white-space: nowrap; max-width: 100%; }' +
        // pad-off the bar row does NOT dissolve (display:contents would leave
        // the FILL as the piece — forcing it to a fixed width was the
        // "ore bar fills to 100% on the first pickup" bug): the TRACK is the
        // standard 96px piece, its height one text row, fill untouched
        'body:not(.sv-pad-on) #sv-set-game [data-sv-hud][data-sv-bar] { display: block !important; flex: 0 0 96px;' +
        '                     width: 96px !important; height: 1.5em !important; font-size: 12px !important;' +
        '                     margin: 0 !important; min-width: 0; box-sizing: border-box; }' +
        // the host's mirror wrapper dissolves into the letterbox row (pad-off;
        // pad-on the host page styles it as a stacked column)
        'body:not(.sv-pad-on) #sv-set-game #sv-hudmirror { display: contents; }' +
        // pad off: the game widget overlays the game area's bottom-right corner
        'body:not(.sv-pad-on) #sv-slot { position: absolute; right: 8px; bottom: 8px; z-index: 12; align-items: flex-end; pointer-events: none; }' +
        'body:not(.sv-pad-on) #sv-slot canvas { pointer-events: auto; }' +
        // hosted: PURE GAME — frame set and info block hidden outright; the
        // letterbox rows stay LAID OUT but invisible (absolute, height 0,
        // visibility hidden) so the host's mirror can still read real
        // computed styles off them — display:none would report auto sizes
        // and the clones would fall back to the host's default layout
        'body.sv-hosted { padding: 0 !important; }' +
        'body.sv-hosted #sv-set-frame, body.sv-hosted #sv-info { display: none !important; }' +
        'body.sv-hosted #sv-top, body.sv-hosted #sv-bottom { position: absolute !important; visibility: hidden !important;' +
        '                      height: 0 !important; padding: 0 !important; width: 100%; overflow: hidden; pointer-events: none; }' +
        // pad off: every pad surface is hidden (the letterbox replaced them)
        'body:not(.sv-pad-on) #sv-joy, body:not(.sv-pad-on) #sv-btnwrap,' +
        'body:not(.sv-pad-on) #sv-btns, body:not(.sv-pad-on) #sv-tip,' +
        'body:not(.sv-pad-on) #sv-joywrap,' +
        'body:not(.sv-pad-on) #sv-padrow, body:not(.sv-pad-on) #sv-side-l, body:not(.sv-pad-on) #sv-side-r { display: none !important; }';
    document.head.appendChild(style);
    applyMode();
    var layoutSettled = false;
    var init = function () {
        restructure(); buildPad(); applyVisibility(); relayout();
        // observe the BODY: the html box never changes, but the game's HUD
        // rows and canvas take their real sizes after first paint — the
        // contract must re-fit when they do (the phix-first-load bug)
        if ('ResizeObserver' in window && document.body) {
            new ResizeObserver(relayout).observe(document.body);
        }
        setTimeout(function () { layoutSettled = true; relayout(); }, 300);
        setTimeout(relayout, 1200);
    };
    if (document.readyState === 'loading') {
        // v7.1: run at 'interactive' (the parser is done) instead of
        // DOMContentLoaded — deferred scripts (phaser4.min.js, the module
        // graph) execute BEFORE DOMContentLoaded, so waiting for it left the
        // first paint unarranged and shifted everything into place when the
        // layout finally ran (the game pages' mobile CLS). 'interactive'
        // fires before the deferred scripts, so the pad band/letterbox is
        // laid out before anything paints.
        document.addEventListener('readystatechange', function () {
            if (document.readyState === 'interactive') init();
        });
    } else {
        init();
    }
    window.addEventListener('resize', function () { applyMode(); relayout(); });
    window.addEventListener('load', function () { relayout(); });
    // first paint: re-fit after load and twice more, so late sizing (canvas
    // boot, font metrics) always lands inside the safe area without a manual
    // resize. (The observer lives in the init path below — document.body is
    // null while this script runs in <head>.)

    // ---- audio: every context that must fall silent on pause ---------------
    function audioContexts() {
        var list = [];
        var g = window.svGame;
        try { if (g && g.sound && g.sound.context) list.push(g.sound.context); } catch (e) { /* headless */ }
        var extra = window.svAudioContexts || [];
        for (var i = 0; i < extra.length; i++) if (list.indexOf(extra[i]) === -1) list.push(extra[i]);
        return list;
    }

    // ---- pause / resume ----------------------------------------------------
    var paused = false;
    window.__svPaused = false;   // legacy flag; the hub's probes read it
    window.addEventListener('message', function (e) {
        if (e.origin !== location.origin || !e.data || typeof e.data.type !== 'string') return;
        var g = window.svGame;
        var i, c;
        if (e.data.type === 'sv:pause' && !paused) {
            paused = true;
            window.__svPaused = true;
            try { if (g) { g.loop.sleep(); g.scene.getScenes(true).forEach(function (s) { s.scene.pause(); }); } } catch (err) { /* not booted */ }
            suspendAudio();
        }
        if (e.data.type === 'sv:pausemenu') {   // the hub's ESC / PAUS button
            if (e.data.on === undefined || e.data.on === null) togglePause();
            else setPause(!!e.data.on);
        }
        if (e.data.type === 'sv:resume' && paused) {
            // the hub resumed us (ESC toggle / PAUS): the menu closes with it
            paused = false;
            pauseOpen = false;
            window.__svPaused = false;
            var mel = document.getElementById('sv-pause');
            if (mel) mel.classList.remove('open');
            var mpb = document.getElementById('sv-pause-btn');
            if (mpb) mpb.classList.remove('sv-on');
            keepAwake(booted());
            if (hosted) { try { window.parent.postMessage({ type: 'sv:paused', on: false }, location.origin); } catch (err2) { /* ignore */ } }
            resumeAudio();
            try { if (g) { g.scene.getScenes(true).forEach(function (s) { s.scene.resume(); }); g.loop.wake(); } } catch (err) { /* not booted */ }
        }
    });

    // ---- audio primitives (shared by sv:pause / the pause menu) -------------
    function suspendAudio() {
        var ctxs = audioContexts();
        for (var i = 0; i < ctxs.length; i++) { var c = ctxs[i]; try { if (c.state === 'running') c.suspend(); } catch (err) { /* ignore */ } }
    }
    function resumeAudio() {
        var ctxs = audioContexts();
        for (var i = 0; i < ctxs.length; i++) { var c = ctxs[i]; try { if (c.state === 'suspended') c.resume(); } catch (err) { /* ignore */ } }
    }
    // The browser may suspend audio on its own while hidden; on return the
    // contract puts it back (unless the contract itself has the game paused).
    document.addEventListener('visibilitychange', function () {
        if (document.hidden || paused) return;
        resumeAudio();
        try { var g2 = window.svGame; if (g2 && g2.sound) g2.sound.gameLostFocus = false; } catch (err) { /* not booted */ }
    });
    // window blur must NEVER silence the game: Phaser 4 hard-codes
    // pauseOnBlur on the sound manager, and a hosted frame loses window focus
    // to every hub system button (FULL / PAD / MAP / PAUS) — the game stayed
    // silent until the canvas was tapped again. The contract owns
    // pause/resume explicitly, so focus changes are silent. (One-shot: the
    // flags are read live by the manager, so this also undoes a blur that
    // already happened.)
    var blurTamed = false;
    setInterval(function () {
        if (blurTamed) return;
        var g3 = window.svGame;
        if (g3 && g3.sound) {
            try { g3.sound.pauseOnBlur = false; g3.sound.gameLostFocus = false; blurTamed = true; } catch (err) { /* headless */ }
        }
    }, 200);

    // ---- the PAUSE MENU (docs §12) -------------------------------------------
    // ESC / PAUS toggle it, BACK resumes, QUIT leaves. `sv:pausemenu` from the
    // hub drives a hosted frame; `sv:paused` / `sv:toggle` report back. The
    // knobs persist sv.vol.master / sv.vol.music and feed the page's
    // window.svVolume adapter (the Settings contract's first tenants).
    var pauseOpen = false;
    function booted() { return !!(window.gameLoaded || window.solarBooted); }
    function setPause(on) {
        on = !!on;
        if (on === pauseOpen) return;
        if (on && !booted()) return;                 // nothing to pause yet
        pauseOpen = on;
        var el = document.getElementById('sv-pause');
        if (el) el.classList.toggle('open', pauseOpen);
        paused = pauseOpen;                          // the sv:pause state machine
        window.__svPaused = pauseOpen;
        var g = window.svGame;
        try {
            if (g) {
                if (pauseOpen) { g.loop.sleep(); g.scene.getScenes(true).forEach(function (s) { s.scene.pause(); }); }
                else { g.scene.getScenes(true).forEach(function (s) { s.scene.resume(); }); g.loop.wake(); }
            }
        } catch (err) { /* not booted */ }
        if (pauseOpen) suspendAudio(); else resumeAudio();
        var pb = document.getElementById('sv-pause-btn');
        if (pb) pb.classList.toggle('sv-on', pauseOpen);
        keepAwake(!pauseOpen && booted());
        if (hosted) { try { window.parent.postMessage({ type: 'sv:paused', on: pauseOpen }, location.origin); } catch (e) { /* ignore */ } }
    }
    function togglePause() { setPause(!pauseOpen); }
    // ESC (pages declaring data-sv-pauseable — the hub handles its own and
    // forwards into a hosted frame): captured, so a focused canvas cannot
    // swallow it and a game never sees it.
    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        // NOTE: data-sv-pauseable is an empty attribute — test presence, not
        // truthiness (an empty string is falsy and would disable ESC forever)
        if (!document.body || !('svPauseable' in document.body.dataset)) return;
        e.preventDefault();
        e.stopPropagation();
        togglePause();
    }, true);
    // screen off / tab hide: pause with the menu up — coming back shows the
    // menu instead of a game that kept running unseen (or was discarded)
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden) return;
        if (document.body && ('svPauseable' in document.body.dataset) && booted() && !pauseOpen) setPause(true);
    });
    // ---- wake lock: an automatic screen off must not cost the session -------
    var wakeLock = null, wakeWant = false;
    function keepAwake(on) {
        wakeWant = !!on;
        if (!navigator.wakeLock || !navigator.wakeLock.request) return;
        if (wakeWant && !wakeLock && !document.hidden) {
            try {
                navigator.wakeLock.request('screen').then(function (l) {
                    wakeLock = l;
                    l.addEventListener('release', function () { wakeLock = null; });
                }).catch(function () { /* unsupported / denied */ });
            } catch (e) { /* unsupported */ }
        } else if (!wakeWant && wakeLock) {
            try { wakeLock.release(); } catch (e) { /* already gone */ }
            wakeLock = null;
        }
    }
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && wakeWant) keepAwake(true);   // the API auto-releases on hide
    });
    // ---- the volume knobs -----------------------------------------------------
    function clamp01(v) { return Math.min(1, Math.max(0, isNaN(v) ? 0 : v)); }
    var vols = { master: 1, music: 1 };
    try { const mv = parseFloat(localStorage.getItem('sv.vol.master')); vols.master = clamp01(isNaN(mv) ? 1 : mv); } catch (e) { /* storage off */ }
    try { const muc = parseFloat(localStorage.getItem('sv.vol.music')); vols.music = clamp01(isNaN(muc) ? 1 : muc); } catch (e) { /* storage off */ }
    function applyVolumes() {
        var vv = window.svVolume;
        if (!vv) return;
        var sig = vols.master.toFixed(3) + '|' + vols.music.toFixed(3);
        if (vv.__svVol === sig) return;
        vv.__svVol = sig;
        try { if (vv.master) vv.master(vols.master); } catch (e) { /* adapter missing */ }
        try { if (vv.music) vv.music(vols.music); } catch (e) { /* no music here */ }
    }
    setInterval(function () { applyVolumes(); }, 400);   // covers scene restarts too
    function buildKnob(label, kind) {
        var row = document.createElement('div');
        row.className = 'sv-knobrow';
        var lab = document.createElement('span');
        lab.className = 'sv-knoblabel';
        lab.textContent = label;
        var knob = document.createElement('div');
        knob.className = 'sv-knob';
        knob.setAttribute('role', 'slider');
        knob.setAttribute('aria-label', label + ' volume');
        var mark = document.createElement('div');
        mark.className = 'sv-knobmark';
        knob.appendChild(mark);
        var val = document.createElement('span');
        val.className = 'sv-knobval';
        function render() {
            mark.style.transform = 'rotate(' + Math.round(-135 + vols[kind] * 270) + 'deg)';
            val.textContent = Math.round(vols[kind] * 100) + '%';
            knob.setAttribute('aria-valuenow', String(Math.round(vols[kind] * 100)));
        }
        function setV(v) {
            vols[kind] = clamp01(v);
            try { localStorage.setItem('sv.vol.' + kind, String(Math.round(vols[kind] * 100) / 100)); } catch (e) { /* storage off */ }
            render();
            applyVolumes();
        }
        var dragging = false, startY = 0, startV = 0;
        knob.addEventListener('pointerdown', function (e) {
            dragging = true; startY = e.clientY; startV = vols[kind];
            try { knob.setPointerCapture(e.pointerId); } catch (err) { /* detached */ }
            e.preventDefault();
        });
        knob.addEventListener('pointermove', function (e) {
            if (!dragging) return;
            setV(startV + (startY - e.clientY) / 150);
            e.preventDefault();
        });
        var endDrag = function () { dragging = false; };
        knob.addEventListener('pointerup', endDrag);
        knob.addEventListener('pointercancel', endDrag);
        knob.addEventListener('wheel', function (e) {
            e.preventDefault();
            setV(vols[kind] - Math.sign(e.deltaY || 0) * 0.05);
        }, { passive: false });
        knob.addEventListener('dblclick', function () { setV(kind === 'music' ? 0.3 : 1); });
        render();
        row.appendChild(lab);
        row.appendChild(val);
        row.appendChild(knob);
        return row;
    }
    // the PAUS button only means something once the page can pause
    setInterval(function () {
        var pb = document.getElementById('sv-pause-btn');
        if (pb && booted() && pb.style.display !== '') {
            pb.style.display = '';
            placeSystemButtons();
        }
    }, 200);

    // ---- handshake + scores ------------------------------------------------
    window.svScore = function (score) {
        try { window.parent.postMessage({ type: 'sv:score', score: Math.round(score) }, location.origin); } catch (e) { /* standalone */ }
    };
    var ready = false, fatalPosted = false;
    var lastTestVector = null;
    setInterval(function () {
        var o = window.__svPadTest;
        if (o) {
            setJoy(o.x || 0, o.y || 0, 'test');   // harness vectors dispatch the synthetic keys too
            for (var i3 = 0; i3 < btnIds.length; i3++) {
                var id3 = btnIds[i3];
                setBtnHeld(id3, !!(o.held && o.held[id3]));   // holds flow through setBtnHeld (keys + forward)
            }
            lastTestVector = o;
        } else if (lastTestVector && lastJoySource === 'test') {
            setJoy(0, 0, 'test');                 // hook removed: release what it held
            for (var i4 = 0; i4 < btnIds.length; i4++) setBtnHeld(btnIds[i4], false);
            lastTestVector = null;
        }
        // the letterbox status: LOADING until the page reports ready, RUNNING
        // after, PAUSED while the contract has it suspended (every page — the
        // handshake below is embed-only)
        var stEl = document.getElementById('sv-status');
        if (stEl) {
            var stText = window.__svPaused ? 'PAUSED' : ((window.gameLoaded || window.solarBooted) ? 'RUNNING' : 'LOADING');
            if (stEl.textContent !== stText) stEl.textContent = stText;
        }
        if (!embed) return;
        if (!ready && window.gameLoaded) {
            ready = true;
            try { window.parent.postMessage({ type: 'sv:ready', game: (document.body && document.body.dataset.svGame) || '' }, location.origin); } catch (e) { /* ignore */ }
        }
        if (!fatalPosted) {
            var f = document.querySelector('[data-sv-fatal]');
            var msg = f && f.dataset.svFatal === '1' ? (f.textContent || '').trim() : '';
            if (msg) {
                fatalPosted = true;
                try { window.parent.postMessage({ type: 'sv:fatal', message: msg }, location.origin); } catch (e) { /* ignore */ }
            }
        }
    }, 200);

})();

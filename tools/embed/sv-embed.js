// sv-embed.js — the Solar System game embed contract, v2.
// Stamped verbatim into every game's deploy folder by tools/build.mjs (the
// copies must stay byte-identical); the games include it from <head>:
//   <script src="sv-embed.js"></script>
// A game declares its geometry and pad on its markup and nothing else:
//   <body data-sv-game="phix" data-sv-buttons="eng:ENG,fire:FIRE">
//     <div data-sv-hud>…DOM HUD row (stats, ore bar, volume)…</div>
//     <div data-sv-root data-sv-aspect="4/3">…Phaser parent…</div>
//
// What it provides (docs/solar_system.md §11.1, v2):
//   LAYOUT   — 4:3 everywhere: data-sv-root is sized to the largest 4:3 box
//              inside the SAFE AREA (1% of the window on every side — nothing
//              ever abuts an edge), minus the measured HUD rows. Modes (the
//              hub's rule, §12): coarse pointer + orientation.
//                desktop          game fills the safe area, no pad
//                touch portrait   HUD → game (width-fit) → pad band below
//                touch landscape  joy left | game (height-fit) | buttons right
//              Convergence: if anything overflows the safe area, the root
//              shrinks until the whole flow fits — no per-game caps or hand
//              constants, and the same rule applies standalone.
//   PAD      — in touch modes the contract builds the shared pad: a dynamic
//              joystick zone (press anywhere in it, stick appears there) and
//              the declared buttons. Games read window.svPad.state():
//                { x, y }     joystick, −1..1 (0,0 released)
//                held(id)     button held?  (id = the declared key)
//              Standalone pages get the identical pad. The games' own bespoke
//              touch DOM is deleted; the pad replaces it (Slice C, §12).
//   PAUSE    — sv:pause / sv:resume from the same-origin hub: loop sleep/wake,
//              scenes via ScenePlugin, and suspend/resume of EVERY registered
//              AudioContext (window.svAudioContexts for private ones).
//   HANDSHAKE— posts sv:ready {game} once window.gameLoaded is true; posts
//              sv:fatal {message} when a marked [data-sv-fatal] element gets
//              text (dataset.svFatal='1' — a loading label is not an error).
//   SCORES   — window.svScore(n): posts sv:score to the hub.
// ESC never reaches the game: the hub captures it on both windows.
(function () {
    'use strict';

    var embed = false;
    try {
        embed = window.parent !== window && window.parent.location.origin === location.origin;
    } catch (e) { embed = false; }
    if (embed) document.documentElement.classList.add('sv-embed');

    var touch = window.matchMedia('(pointer: coarse)').matches || /[?&]touch/.test(location.search);

    // ---- safe area: 1% of the window on every side -------------------------
    function safeW() { return window.innerWidth * 0.98; }
    function safeH() { return window.innerHeight * 0.98; }

    // ---- layout ------------------------------------------------------------
    function relayout() {
        var root = document.querySelector('[data-sv-root]');
        if (!root) return;
        var parts = (root.getAttribute('data-sv-aspect') || '4/3').split('/');
        var aspect = (parseFloat(parts[0]) || 4) / (parseFloat(parts[1]) || 3);
        var hud = 0;
        var rows = document.querySelectorAll('[data-sv-hud]');
        var visRows = 0;
        for (var i = 0; i < rows.length; i++) {
            var cs = getComputedStyle(rows[i]);
            if (cs.display === 'none' || rows[i].offsetHeight === 0) continue;
            hud += rows[i].offsetHeight + parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0');
            visRows++;
        }
        // rows also sit `gap: 8px` apart inside the column: the column's
        // children are [rows..., root] so there are rows.length gaps
        if (visRows > 0) hud += visRows * 8;
        var padEl = document.getElementById('sv-pad');
        var padH = 0;
        if (touch && padEl) {
            var pcs = getComputedStyle(padEl);
            padH = padEl.offsetHeight + parseFloat(pcs.marginTop || '0') + parseFloat(pcs.marginBottom || '0');
        }
        var availW = safeW();
        var availH = safeH() - hud - padH;
        // landscape: the joy/buttons zones flank the game — reserve their width
        if (touch && document.body.classList.contains('sv-landscape')) {
            var jw = (document.getElementById('sv-joy') || {}).offsetWidth || 0;
            var bw = (document.getElementById('sv-btns') || {}).offsetWidth || 0;
            availW -= jw + bw + 24;
        }
        availW = Math.max(120, availW); availH = Math.max(90, availH);
        var w = availW, h = w / aspect;
        if (h > availH) { h = availH; w = h * aspect; }
        w = Math.max(0, Math.floor(w)); h = Math.max(0, Math.floor(h));
        // converge on the real symptom: root, HUD rows and the pad must all sit
        // inside the safe area (absorbs margins, gaps — no hand constants)
        var loW = window.innerWidth * 0.01, loH = window.innerHeight * 0.01;
        var hiW = window.innerWidth - loW, hiH = window.innerHeight - loH;
        var prevWorst = Infinity;
        for (var k = 0; k < (layoutSettled ? 5 : 0); k++) {
            root.style.width = w + 'px';
            root.style.height = h + 'px';
            var worst = 0;
            var checks = Array.prototype.slice.call(rows);
            checks.push(root);
            if (padEl) checks.push(padEl);
            if (touch) {
                var tbs = document.querySelectorAll('.sv-tbtn');
                for (var ti = 0; ti < tbs.length; ti++) checks.push(tbs[ti]);
            }
            for (var j = 0; j < checks.length; j++) {
                var rc = checks[j].getBoundingClientRect();
                if (rc.bottom > hiH) worst = Math.max(worst, rc.bottom - hiH);
                if (rc.top < loH) worst = Math.max(worst, loH - rc.top);
                if (rc.right > hiW) worst = Math.max(worst, rc.right - hiW);
                if (rc.left < loW) worst = Math.max(worst, loW - rc.left);
            }
            if (worst <= 0.5) break;
            // shrinking the root can't fix every overflow (e.g. a pad item with
            // its own fixed size): stop instead of collapsing to zero
            if (worst >= prevWorst - 0.5) break;
            prevWorst = worst;
            h = Math.max(0, h - Math.ceil(worst) - 1);
            w = Math.floor(h * aspect);
        }
        var changed = root.style.width !== w + 'px' || root.style.height !== h + 'px';
        root.style.width = w + 'px';
        root.style.height = h + 'px';
        document.documentElement.style.setProperty('--sv-root-w', w + 'px');
        window.__svAvailW = availW; window.__svAvailH = availH;   // the live budget, for tests
        // tell Phaser the parent changed: Scale.FIT measured it at boot (before
        // this contract sized it) and only re-fits on its own refresh — without
        // this the canvas keeps its boot size and overflows the root (the
        // invisible-bottom bug). Direct refresh: no events, no loops.
        if (changed) {
            try {
                var g = window.svGame;
                if (g && g.scale && typeof g.scale.refresh === 'function') g.scale.refresh();
            } catch (e) { /* game not booted yet — it will FIT on boot */ }
        }
    }

    // ---- pad build + modes (touch only) ------------------------------------
    var joyX = 0, joyY = 0, held = {};
    function buildPad() {
        if (!touch) return;
        var btns = (document.body && document.body.dataset.svButtons) || '';
        var pad = document.createElement('div');
        pad.id = 'sv-pad';
        var joy = document.createElement('div');
        joy.id = 'sv-joy';
        var stick = document.createElement('div');
        stick.id = 'sv-stick';
        joy.appendChild(stick);
        var wrap = document.createElement('div');
        wrap.id = 'sv-btns';
        btns.split(',').forEach(function (pair) {
            var kv = pair.split(':');
            var id = (kv[0] || '').trim();
            if (!id) return;
            var b = document.createElement('button');
            b.className = 'sv-tbtn';
            b.dataset.id = id;
            b.textContent = (kv[1] || id).trim();
            wrap.appendChild(b);
        });
        pad.appendChild(joy);
        pad.appendChild(wrap);
        document.body.appendChild(pad);
        var ox = 0, oy = 0, active = false;
        joy.addEventListener('pointerdown', function (e) {
            active = true;
            ox = e.clientX; oy = e.clientY;
            joy.setPointerCapture(e.pointerId);
            stick.style.opacity = '1';
            var jb = joy.getBoundingClientRect();
            stick.style.left = (e.clientX - jb.left - 21) + 'px';
            stick.style.top = (e.clientY - jb.top - 21) + 'px';
            e.preventDefault();
        });
        joy.addEventListener('pointermove', function (e) {
            if (!active) return;
            var dx = e.clientX - ox, dy = e.clientY - oy;
            var len = Math.hypot(dx, dy), R = 60;
            if (len > R) { dx = dx / len * R; dy = dy / len * R; }
            stick.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
            joyX = dx / R; joyY = dy / R;
            e.preventDefault();
        });
        var release = function () {
            active = false; joyX = 0; joyY = 0;
            stick.style.transform = 'translate(0,0)';
            stick.style.opacity = '0.35';
        };
        joy.addEventListener('pointerup', release);
        joy.addEventListener('pointercancel', release);
        wrap.addEventListener('pointerdown', function (e) {
            var b = e.target.closest('.sv-tbtn');
            if (!b) return;
            held[b.dataset.id] = true;
            b.classList.add('held');
            e.preventDefault();
        });
        var unheld = function (e) {
            var b = e.target.closest('.sv-tbtn');
            if (!b) return;
            held[b.dataset.id] = false;
            b.classList.remove('held');
        };
        wrap.addEventListener('pointerup', unheld);
        wrap.addEventListener('pointercancel', unheld);
        wrap.addEventListener('pointerleave', unheld);
    }
    window.svPad = {
        state: function () {
            var o = window.__svPadTest;   // harness hook: {x, y, held:{id:true}}
            return o ? { x: o.x || 0, y: o.y || 0, held: function (id) { return !!(o.held && o.held[id]); } }
                     : { x: joyX, y: joyY, held: function (id) { return !!held[id]; } };
        },
    };

    // wrap HUD rows + the root into #sv-main (the layout's central column)
    function restructure() {
        var main = document.createElement('div');
        main.id = 'sv-main';
        var first = document.querySelector('[data-sv-hud]') || document.querySelector('[data-sv-root]');
        // hoist the column to body level: wrappers that used to own the layout
        // (e.g. a height:100% page frame) collapse instead of pinning the pad
        var anc = [];
        var a = first ? first.parentElement : null;
        while (a && a !== document.body) { anc.push(a); a = a.parentElement; }
        if (first && first.parentNode) first.parentNode.insertBefore(main, first);
        document.querySelectorAll('[data-sv-hud]').forEach(function (r) { main.appendChild(r); });
        var root = document.querySelector('[data-sv-root]');
        if (root) main.appendChild(root);
        document.body.appendChild(main);
        anc.forEach(function (el) {
            // the wrapper's layout role is gone: remove its box entirely while
            // keeping descendants (and any fixed overlays inside) rendering
            el.style.setProperty('display', 'contents', 'important');
        });
    }

    // ---- mode classes + contract style -------------------------------------
    var applyMode = function () {
        if (!document.body) return;   // head-time call: body not parsed yet
        var land = touch && window.innerWidth >= window.innerHeight;
        document.body.classList.toggle('sv-touch', touch);
        document.body.classList.toggle('sv-landscape', land);
        document.body.classList.toggle('sv-portrait', touch && !land);
    };
    var style = document.createElement('style');
    style.textContent =
        'html, body { height: 100%; overflow: hidden; }' +
        'body { margin: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 1%; box-sizing: border-box; gap: 8px; }' +
        '[data-sv-root] { position: relative; margin: 0; flex: 0 0 auto; }' +
        '#sv-pad { display: none; }' +
        'body.sv-portrait { flex-direction: column; }' +
        'body.sv-portrait #sv-main { order: 1; display: flex; flex-direction: column; align-items: center; gap: 8px; }' +
        'body.sv-portrait #sv-joy { order: 2; }' +
        'body.sv-portrait #sv-btns { order: 3; display: flex; flex-wrap: wrap; justify-content: center; max-width: 98%; }' +
        'body.sv-landscape { flex-direction: row; }' +
        'body.sv-landscape #sv-joy { order: 1; align-self: center; }' +
        'body.sv-landscape #sv-main { order: 2; display: flex; flex-direction: column; align-items: center; gap: 8px; }' +
        'body.sv-landscape #sv-btns { order: 3; align-self: center; flex-direction: column; flex-wrap: wrap; max-height: 96%; }' +
        'body.sv-touch #sv-joy, body.sv-touch #sv-btns, body.sv-touch #sv-main { flex-shrink: 0; }' +
        (touch ? '#sv-pad { display: contents; }' : '#sv-joy, #sv-btns { display: none !important; }') +
        '#sv-joy { position: relative; width: 132px; height: 132px; border-radius: 50%;' +
        ' background: rgba(17,34,51,0.55); border: 2px solid #2a4a66; touch-action: none; }' +
        '#sv-stick { position: absolute; width: 42px; height: 42px; border-radius: 50%;' +
        ' background: #00ffcc; opacity: 0.35; left: 45px; top: 45px; transform: translate(0,0); pointer-events: none; }' +
        '.sv-tbtn { background: #111; color: #00ffcc; border: 1px solid #2a4a66; border-radius: 8px;' +
        ' font-family: inherit; font-size: 14px; letter-spacing: 1px; padding: 14px 18px;' +
        ' user-select: none; -webkit-user-select: none; touch-action: manipulation; cursor: pointer; }' +
        '.sv-tbtn.held { background: #00ffcc; color: #111; }';
    document.head.appendChild(style);
    applyMode();
    var layoutSettled = false;
    var init = function () {
        restructure(); buildPad(); applyMode(); relayout();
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
        document.addEventListener('DOMContentLoaded', init);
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
            var ctxs = audioContexts();
            for (i = 0; i < ctxs.length; i++) { c = ctxs[i]; try { if (c.state === 'running') c.suspend(); } catch (err) { /* ignore */ } }
        }
        if (e.data.type === 'sv:resume' && paused) {
            paused = false;
            window.__svPaused = false;
            var ctxs2 = audioContexts();
            for (i = 0; i < ctxs2.length; i++) { c = ctxs2[i]; try { if (c.state === 'suspended') c.resume(); } catch (err) { /* ignore */ } }
            try { if (g) { g.scene.getScenes(true).forEach(function (s) { s.scene.resume(); }); g.loop.wake(); } } catch (err) { /* not booted */ }
        }
    });

    // ---- handshake + scores ------------------------------------------------
    window.svScore = function (score) {
        try { window.parent.postMessage({ type: 'sv:score', score: Math.round(score) }, location.origin); } catch (e) { /* standalone */ }
    };
    var ready = false, fatalPosted = false;
    setInterval(function () {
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

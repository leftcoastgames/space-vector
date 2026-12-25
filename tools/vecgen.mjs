/**
 * vecgen — BTR-80A line-art SVGs -> deploy/lunarpatrol/bodyshape.js (the compiled perilune/bodyshape.ts output; the typed copy is the source of truth).
 * Produces: normalized point arrays (hull, arches, details, lines, wheels, turret) for Phaser Graphics fillPoints/lineBetween, plus the parse/model/simplify stage reports.
 * Consumes: the master SVGs (FILES.body/turret/wheels); pure Node, zero dependencies.
 */
// vecgen.mjs — BTR-80A line-art SVGs -> deploy/lunarpatrol/bodyshape.js
// (the compiled output of perilune/bodyshape.ts, whose typed copy is the
// source of truth; the build's next run produces the identical file)
//
// Converts the hand-separated line-art layers (clean set: every shape is its
// own <path>/<circle> with a semantic id, all in the master 800x290 image
// space) into normalized point arrays for Phaser Graphics
// (fillPoints / lineBetween). Pure Node, zero dependencies.
//
// Element contract (id-driven; the old geometry-based classification is gone):
//   body   path#hull                hull silhouette (single closed loop)
//          path#arch_panel-*        wheel-well cutouts over the hull
//          g#body_details/*         filled details + spare-tire circles
//          g#body_lines/*           stroke lines (seams, handles, slats)
//   turret path#turret_body         drum+barrel loop (+ mantlet notch subpath)
//          g#turret_details/*       cupola/bustle hatches, vision blocks
//          g#turret_lines/*         seams, lids, muzzle rings, sleeve stripe
//          circle#turret_pivot      rotation pivot marker
//          path#ring_line           the deck ring the turret turns on
//   wheels g#wheel-N[data-cx/cy/r]  tire center/radius per axle
//
// Stages:
//   1  parse + report
//   2  model + ASCII preview            <- human checkpoint
//   3  simplify + survivor report
//   4  normalize + emit   (--drop <id>[,<id>...] prunes details/lines by id)
//
// Usage:
//   node tools/vecgen.mjs --stage 2
//   node tools/vecgen.mjs --stage 4 --width 156 --mirror --with-details
//
// Conventions of the emitted bodyshape.js:
//   - hull origin = hull bbox center (master space, after mirroring); +y down
//   - sprite width = --width (the art x span maps to it exactly)
//   - --mirror flips x so the vehicle faces +x (the art faces left)
//   - turret origin = pivot x at the ring line y; TURRET_MOUNT is that point
//     in hull-local coords; turret loops are turret-local; MUZZLE is the
//     forward-most point of the turret's main loop
//   - wheels: WHEEL_XS/WHEEL_Y/WHEEL_R are hull-local, from the wheel groups

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));

// ---------- args ----------
// --src is REQUIRED (the ASCII sources are not part of the repo — point it at
// wherever the art lives on this machine); --out lands in this devkit's own
// folder by default, never straight into deploy/ or a game folder.
let stage = 0, width = 156, mirror = false, epsK = 1.0, drop = [], withDetails = false;
let src = null;
let out = join(TOOLDIR, 'perilune-devkit', 'out', 'bodyshape.js');
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--stage') stage = Number(process.argv[++i]);
    else if (a === '--width') width = Number(process.argv[++i]);
    else if (a === '--mirror') mirror = true;
    else if (a === '--eps') epsK = Number(process.argv[++i]);
    else if (a === '--src') src = process.argv[++i];
    else if (a === '--out') out = process.argv[++i];
    else if (a === '--drop') drop = process.argv[++i].split(',').map(s => s.trim());
    else if (a === '--with-details') withDetails = true;
    else { console.error('vecgen: unknown arg ' + a); process.exit(2); }
}
if (!stage) { console.error('vecgen: --stage required (1..4)'); process.exit(2); }
if (!src) { console.error('vecgen: --src required (the folder with the BTR-80A_*.svg sources)'); process.exit(2); }

const FILES = {
    body: join(src, 'BTR-80A_body.svg'),
    turret: join(src, 'BTR-80A_turret.svg'),
    wheels: join(src, 'BTR-80A_wheels.svg')
};
for (const [k, f] of Object.entries(FILES)) {
    if (!existsSync(f)) { console.error(`vecgen: missing ${k} svg: ${f}`); process.exit(1); }
}

// ---------- path data parser ----------
// Supports M L H V C S Q T Z absolute + relative, with implicit repetition.
// Arcs (A) are rejected loudly.
const NUMRE = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/;
const isNum = (t) => t !== undefined && NUMRE.test(t);

/** Tokenizes an SVG path's data string into normalized point loops. */
function parsePathData(d, tag) {
    const tok = d.match(/[MmLlHhVvCcSsQqTtZz]|[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g) || [];
    const loops = [];
    let cur = null, cx = 0, cy = 0, sx = 0, sy = 0;
    let pc2x = 0, pc2y = 0, pqx = 0, pqy = 0, prevCmd = '';
    let i = 0;
    const num = () => Number(tok[i++]);
    const moveTo = (x, y) => { cur = { pts: [{ x, y }], closed: false }; loops.push(cur); cx = x; cy = y; sx = x; sy = y; };
    const lineTo = (x, y) => { cx = x; cy = y; cur.pts.push({ x, y }); };
    const closeP = () => { if (cur) { cur.closed = true; cx = sx; cy = sy; } };
    const cubic = (x1, y1, x2, y2, x, y) => {
        const n = Math.max(2, Math.min(24, Math.round(
            (Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2)) / 7)));
        for (let k = 1; k <= n; k++) {
            const t = k / n, u = 1 - t;
            cur.pts.push({
                x: u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
                y: u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y
            });
        }
        cx = x; cy = y; pc2x = x2; pc2y = y2;
    };
    const quad = (x1, y1, x, y) => {
        const n = Math.max(2, Math.min(20, Math.round(
            (Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x - x1, y - y1)) / 6)));
        for (let k = 1; k <= n; k++) {
            const t = k / n, u = 1 - t;
            cur.pts.push({ x: u * u * cx + 2 * u * t * x1 + t * t * x, y: u * u * cy + 2 * u * t * y1 + t * t * y });
        }
        cx = x; cy = y; pqx = x1; pqy = y1;
    };
    while (i < tok.length) {
        const t = tok[i];
        if (!isNum(t)) {
            i++;
            const rel = t >= 'a' && t <= 'z';
            const cmd = t.toLowerCase();
            if (cmd === 'm') {
                let first = true;
                while (isNum(tok[i])) {
                    let x = num(), y = num();
                    if (rel) { x += cx; y += cy; }
                    if (first) { moveTo(x, y); first = false; } else lineTo(x, y);
                }
                if (first) throw new Error(tag + ': M with no coords');
            } else if (cmd === 'l') {
                while (isNum(tok[i])) { let x = num(), y = num(); if (rel) { x += cx; y += cy; } lineTo(x, y); }
            } else if (cmd === 'h') {
                while (isNum(tok[i])) { let x = num(); if (rel) x += cx; lineTo(x, cy); }
            } else if (cmd === 'v') {
                while (isNum(tok[i])) { let y = num(); if (rel) y += cy; lineTo(cx, y); }
            } else if (cmd === 'c') {
                while (isNum(tok[i])) {
                    let x1 = num(), y1 = num(), x2 = num(), y2 = num(), x = num(), y = num();
                    if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
                    cubic(x1, y1, x2, y2, x, y);
                }
            } else if (cmd === 's') {
                while (isNum(tok[i])) {
                    let x2 = num(), y2 = num(), x = num(), y = num();
                    let x1 = cx, y1 = cy;
                    if (prevCmd === 'c' || prevCmd === 's') { x1 = cx + (cx - pc2x); y1 = cy + (cy - pc2y); }
                    if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
                    cubic(x1, y1, x2, y2, x, y);
                }
            } else if (cmd === 'q') {
                while (isNum(tok[i])) {
                    let x1 = num(), y1 = num(), x = num(), y = num();
                    if (rel) { x1 += cx; y1 += cy; x += cx; y += cy; }
                    quad(x1, y1, x, y);
                }
            } else if (cmd === 't') {
                while (isNum(tok[i])) {
                    let x = num(), y = num();
                    let x1 = cx, y1 = cy;
                    if (prevCmd === 'q' || prevCmd === 't') { x1 = cx + (cx - pqx); y1 = cy + (cy - pqy); }
                    if (rel) { x += cx; y += cy; }
                    quad(x1, y1, x, y);
                }
            } else if (cmd === 'z') {
                closeP();
            } else {
                throw new Error(`${tag}: unsupported path command "${t}" (arc? flatten first)`);
            }
            prevCmd = cmd;
        } else {
            throw new Error(`${tag}: bare number "${t}" after "${prevCmd}"`);
        }
    }
    return { loops };
}

// ---------- svg element walker ----------
/** One attribute value out of a tag's attribute text. */
function attrVal(attrs, name) {
    const m = attrs.match(new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"'));
    return m ? m[1] : null;
}

// document-order walk of <path>/<circle> leaves, tracking the innermost group
// id; also collects <g> data-cx/cy/r attributes (wheel groups carry them).
/** Walks the SVG, collecting per-id elements and the wheel groups' data. */
function walkElements(text) {
    const els = [];
    const gdata = {};
    const stack = [];
    const re = /<(\/?)(path|circle|g)\b([^>]*?)(\/?)>/g;
    let m;
    while ((m = re.exec(text))) {
        const closing = m[1] === '/';
        const name = m[2];
        const attrs = m[3];
        const selfClose = m[4] === '/';
        if (name === 'g') {
            if (closing) { stack.pop(); continue; }
            const id = attrVal(attrs, 'id') || '';
            const dcx = attrVal(attrs, 'data-cx');
            if (id && dcx != null) gdata[id] = {
                cx: Number(dcx),
                cy: Number(attrVal(attrs, 'data-cy')),
                r: Number(attrVal(attrs, 'data-r'))
            };
            stack.push(id);
            if (selfClose) stack.pop();
            continue;
        }
        const rec = {
            id: attrVal(attrs, 'id') || '',
            group: stack[stack.length - 1] || '',
            kind: name
        };
        if (name === 'path') rec.d = attrVal(attrs, 'd') || '';
        else {
            rec.cx = Number(attrVal(attrs, 'cx'));
            rec.cy = Number(attrVal(attrs, 'cy'));
            rec.r = Number(attrVal(attrs, 'r'));
        }
        els.push(rec);
    }
    return { els, gdata };
}

// ---------- geometry ----------
/** Closes, dedupes and validates parsed loops; drops degenerates with a warning. */
function cleanLoops(raw, tag) {
    const out = [];
    let unclosed = 0, degenerate = 0;
    for (const lp of raw) {
        const ded = [];
        for (const p of lp.pts) {
            const q = ded[ded.length - 1];
            if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 0.01) ded.push(p);
        }
        if (ded.length > 2 && Math.hypot(ded[0].x - ded[ded.length - 1].x, ded[0].y - ded[ded.length - 1].y) < 0.05) ded.pop();
        if (!lp.closed) unclosed++;
        if (ded.length < 3) { degenerate++; continue; }
        out.push({ pts: ded, closed: lp.closed });
    }
    if (unclosed) console.warn(`  (${tag}: ${unclosed} unclosed subpath(s) — treated as closed for fills)`);
    if (degenerate) console.warn(`  (${tag}: ${degenerate} degenerate subpath(s) dropped)`);
    return out;
}
// for stroke lines: open 2-point paths are valid, keep them, warn less
/** The open-path variant: keeps valid 2-point stroke lines, warns less. */
function cleanOpenLoops(raw) {
    const out = [];
    for (const lp of raw) {
        const ded = [];
        for (const p of lp.pts) {
            const q = ded[ded.length - 1];
            if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 0.01) ded.push(p);
        }
        if (ded.length >= 2) out.push({ pts: ded, closed: lp.closed });
    }
    return out;
}
const areaOf = (pts) => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
};
const bboxOf = (pts) => {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of pts) {
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
};
const fmt = (n) => (Math.round(n * 100) / 100).toString();
/** A regular n-gon's points (wheels and round shapes). */
function ngon(cx, cy, r, segs) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2 - Math.PI / 2;
        pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
    return { pts, closed: true };
}
/** The polyline's total length. */
function polyLen(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (pts.length > 2) L += Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
    return L;
}

// ---------- loaders (id-driven) ----------
/** Extracts the hull, arches, details and line layers by element id. */
function loadBody(text) {
    const { els } = walkElements(text);
    const model = { hull: [], arches: [], details: [], lines: [] };
    // circles win over same-id paths (spare_face exists as both)
    const circleIds = new Set(els.filter(e => e.kind === 'circle').map(e => e.id));
    for (const el of els) {
        if (el.kind === 'circle') {
            if (/^spare_/.test(el.id) && el.group !== 'body_details') {
                const segs = Math.max(10, Math.round(el.r * 0.45));
                model.details.push({ tag: el.id, loops: [ngon(el.cx, el.cy, el.r, segs)] });
            }
            continue;
        }
        if (!el.d) continue;
        if (el.id === 'hull') {
            model.hull = cleanLoops(parsePathData(el.d, 'hull').loops, 'hull');
            continue;
        }
        if (/^arch_panel/.test(el.id)) {
            model.arches.push({ tag: el.id, loops: cleanLoops(parsePathData(el.d, el.id).loops, el.id) });
            continue;
        }
        if (el.group === 'body_details') {
            if (circleIds.has(el.id)) continue;
            for (const lp of cleanLoops(parsePathData(el.d, el.id).loops, el.id)) model.details.push({ tag: el.id, loops: [lp] });
            continue;
        }
        if (el.group === 'body_lines') {
            model.lines.push({ tag: el.id, loops: cleanOpenLoops(parsePathData(el.d, el.id).loops) });
            continue;
        }
    }
    return model;
}

/** Extracts the turret model: body, details, lines, pivot and ring. */
function loadTurret(text) {
    const { els } = walkElements(text);
    const model = { body: [], details: [], lines: [], pivot: null, ring: null };
    for (const el of els) {
        if (el.kind === 'circle') {
            if (el.id === 'turret_pivot') model.pivot = { x: el.cx, y: el.cy };
            continue;
        }
        if (el.id === 'turret_body' && el.group === 'turret') {
            for (const lp of cleanLoops(parsePathData(el.d, 'turret_body').loops, 'turret_body')) model.body.push({ tag: 'turret_body', lp });
            continue;
        }
        if (el.id === 'ring_line') {
            const rl = cleanOpenLoops(parsePathData(el.d, 'ring_line').loops);
            model.ring = rl[0] || null;
            continue;
        }
        if (el.group === 'turret_details') {
            for (const lp of cleanLoops(parsePathData(el.d, el.id).loops, el.id)) model.details.push({ tag: el.id, lp });
            continue;
        }
        if (el.group === 'turret_lines') {
            for (const lp of cleanOpenLoops(parsePathData(el.d, el.id).loops)) model.lines.push({ tag: el.id, lp });
            continue;
        }
    }
    // main loop (drum+barrel) = largest |area|; extras (mantlet notch) follow
    model.body.sort((a, b) => Math.abs(areaOf(b.lp.pts)) - Math.abs(areaOf(a.lp.pts)));
    return model;
}

/** Extracts the wheel groups (the <g data-cx/cy/r> sets). */
function loadWheels(text) {
    const { els, gdata } = walkElements(text);
    const groups = {};
    for (const el of els) {
        const gm = /wheel-(\d+)$/.exec(el.group) || (/^wheel-\d+$/.test(el.id) ? /^wheel-(\d+)$/.exec(el.id) : null);
        if (!gm) continue;
        const id = 'wheel-' + gm[1];
        const g = groups[id] || (groups[id] = { id, cx: null, cy: null, r: null });
        if (el.kind === 'circle' && /-tire$/.test(el.id)) { g.cx = el.cx; g.cy = el.cy; g.r = el.r; }
    }
    const out = [];
    for (const id of Object.keys(groups).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)))) {
        const g = groups[id];
        const d = gdata[id];
        if (d) { g.cx = d.cx; g.cy = d.cy; g.r = d.r; }   // group data is authoritative
        if (g.cx == null || g.r == null) throw new Error(`${id}: missing center/radius (no data-* and no tire circle)`);
        out.push(g);
    }
    return out;
}

/** Loads body + turret + wheels from the FILES SVGs into one model. */
function loadAll() {
    const body = loadBody(readFileSync(FILES.body, 'utf8'));
    const turret = loadTurret(readFileSync(FILES.turret, 'utf8'));
    const wheels = loadWheels(readFileSync(FILES.wheels, 'utf8'));
    if (body.hull.length !== 1) throw new Error(`expected exactly 1 hull loop, got ${body.hull.length}`);
    if (body.arches.length !== 4) throw new Error(`expected 4 arch panels, got ${body.arches.length}`);
    if (wheels.length !== 4) throw new Error(`expected 4 wheel groups, got ${wheels.length}`);
    if (!turret.body.length) throw new Error('turret svg produced no turret_body loops');
    if (!turret.pivot) console.warn('  (no turret_pivot circle; falling back to turret bbox center x)');
    if (!turret.ring) console.warn('  (no ring_line; turret origin y falls back to pivot y)');
    // arch panels must sit over the wheels
    const archBB = body.arches.map(a => bboxOf(a.loops[0].pts));
    for (const g of wheels) {
        const near = archBB.map(b => Math.abs(b.cx - g.cx)).reduce((p, c) => Math.min(p, c), 1e9);
        if (near > 2) throw new Error(`wheel ${g.id} center x=${g.cx} has no arch panel within 2px (nearest ${near})`);
    }
    return { body, turret, wheels };
}

// ---------- ASCII preview ----------
/** Renders the model as an ASCII preview grid for the stage reports. */
function rasterAscii(model, cols) {
    const hull = model.body.hull[0];
    const hullBB = bboxOf(hull.pts);
    const tBB = bboxOf(model.turret.body[0].lp.pts);
    const bbs = [hullBB, tBB];
    for (const g of model.wheels) bbs.push({ x0: g.cx - g.r, x1: g.cx + g.r, y0: g.cy - g.r, y1: g.cy + g.r });
    const x0 = Math.min(...bbs.map(b => b.x0)) - 4, x1 = Math.max(...bbs.map(b => b.x1)) + 4;
    const y0 = Math.min(...bbs.map(b => b.y0)) - 4, y1 = Math.max(...bbs.map(b => b.y1)) + 4;
    const rows = Math.max(8, Math.round((y1 - y0) / (x1 - x0) * cols * 0.5));

    const edgesOf = (loops) => {
        const e = [];
        for (const lp of loops) {
            const pts = lp.pts;
            for (let i = 0; i < pts.length; i++) {
                const a = pts[i], b = pts[(i + 1) % pts.length];
                if (a.y !== b.y) e.push(a.y < b.y ? { lo: a, hi: b } : { lo: b, hi: a });
            }
        }
        return e;
    };
    const hullEdges = edgesOf([hull]);
    const turretEdges = edgesOf(model.turret.body.map(b => b.lp));
    const archEdges = edgesOf(model.body.arches.flatMap(a => a.loops));
    const detailEdges = edgesOf(model.body.details.flatMap(d => d.loops))
        .concat(edgesOf(model.turret.details.map(d => d.lp)));
    const lineSamples = [];
    const collect = (entry) => {
        for (const lp of (entry.loops || [entry.lp])) for (const p of lp.pts) lineSamples.push(p);
    };
    model.body.lines.forEach(collect);
    model.turret.lines.forEach(collect);

    const insideEven = (edges, px, py) => {
        let c = 0;
        for (const e of edges) {
            if (py < e.lo.y || py >= e.hi.y) continue;
            const xi = e.lo.x + (py - e.lo.y) * (e.hi.x - e.lo.x) / (e.hi.y - e.lo.y);
            if (xi > px) c++;
        }
        return (c & 1) === 1;
    };
    const out = [];
    for (let r = 0; r < rows; r++) {
        const py = y0 + (y1 - y0) * (r + 0.5) / rows;
        const he = hullEdges.filter(e => py >= e.lo.y && py <= e.hi.y);
        const te = turretEdges.filter(e => py >= e.lo.y && py <= e.hi.y);
        const ae = archEdges.filter(e => py >= e.lo.y && py <= e.hi.y);
        const de = detailEdges.filter(e => py >= e.lo.y && py <= e.hi.y);
        let line = '';
        for (let c = 0; c < cols; c++) {
            const px = x0 + (x1 - x0) * (c + 0.5) / cols;
            let ch = '.';
            if (de.length && insideEven(de, px, py)) ch = '+';
            if (ae.length && insideEven(ae, px, py)) ch = 'x';
            if (he.length && insideEven(he, px, py)) ch = '#';
            if (te.length && insideEven(te, px, py)) ch = 'T';
            for (const g of model.wheels) {
                const d = Math.hypot(px - g.cx, py - g.cy);
                if (d <= g.r * 0.8) ch = 'o';
                else if (d <= g.r) ch = 'O';
            }
            if (ch === '#') {
                const cw = (x1 - x0) / cols;
                for (const p of lineSamples) {
                    if (Math.abs(p.y - py) < cw * 0.5 && Math.abs(p.x - px) < cw * 0.5) { ch = ':'; break; }
                }
            }
            line += ch;
        }
        out.push(line);
    }
    return out;
}

// ---------- stage 1: parse report ----------
/** Prints the stage-1 parse report (counts, bounds, warnings). */
function stage1(model) {
    console.log('== vecgen stage 1 :: parse ==');
    const hull = model.body.hull[0];
    const hb = bboxOf(hull.pts);
    console.log(`hull    1 loop, ${hull.pts.length} pts  bbox (${fmt(hb.x0)}, ${fmt(hb.y0)})..(${fmt(hb.x1)}, ${fmt(hb.y1)})  ${fmt(hb.w)}x${fmt(hb.h)}  |area| ${Math.round(Math.abs(areaOf(hull.pts)))}`);
    console.log(`arches  ${model.body.arches.length} panels`);
    for (const a of model.body.arches) {
        const b = bboxOf(a.loops[0].pts);
        console.log(`  ${a.tag.padEnd(14)} ${a.loops[0].pts.length} pts  ${fmt(b.w)}x${fmt(b.h)}  x ${fmt(b.x0)}..${fmt(b.x1)}`);
    }
    console.log(`details ${model.body.details.length} filled`);
    console.log(`lines   ${model.body.lines.length} entries (${model.body.lines.reduce((s, l) => s + l.loops.length, 0)} loops)`);
    const tb = bboxOf(model.turret.body[0].lp.pts);
    console.log(`turret  ${model.turret.body.length} body loop(s), ${model.turret.details.length} details, ${model.turret.lines.length} lines`);
    console.log(`        main bbox (${fmt(tb.x0)}, ${fmt(tb.y0)})..(${fmt(tb.x1)}, ${fmt(tb.y1)})  ${fmt(tb.w)}x${fmt(tb.h)}  pivot ${model.turret.pivot ? `(${fmt(model.turret.pivot.x)}, ${fmt(model.turret.pivot.y)})` : 'MISSING'}  ring ${model.turret.ring ? 'found' : 'MISSING'}`);
    console.log('wheels  4 groups (left -> right):');
    for (const g of model.wheels) console.log(`  ${g.id.padEnd(10)} center (${fmt(g.cx)}, ${fmt(g.cy)})  r ${fmt(g.r)}`);
    const xs = model.wheels.map(g => g.cx);
    console.log(`  spacing: ${[xs[1] - xs[0], xs[2] - xs[1], xs[3] - xs[2]].map(fmt).join(', ')}`);
}

// ---------- stage 2: model report + ASCII checkpoint ----------
/** Prints the stage-2 model report with the ASCII checkpoint. */
function stage2(model) {
    console.log('== vecgen stage 2 :: model ==');
    const hull = model.body.hull[0];
    const hb = bboxOf(hull.pts);
    const s = hb.w / width;                      // art px per sprite px
    console.log(`scale: ${fmt(s)} art px per sprite px (--width ${width}${mirror ? ', mirrored to face +x' : ', NOT mirrored (art faces left)'})`);
    console.log(`hull    ${hull.pts.length} pts  ${fmt(hb.w)}x${fmt(hb.h)} art  ->  ${fmt(hb.w / s)}x${fmt(hb.h / s)} sprite`);
    console.log('arches (wheel wells) vs wheel centers:');
    for (const a of model.body.arches) {
        const b = bboxOf(a.loops[0].pts);
        const g = model.wheels.find(w => Math.abs(w.cx - b.cx) < 5);
        console.log(`  ${a.tag.padEnd(14)} center ${fmt(b.cx)}  wheel ${g ? fmt(g.cx) : '??'}  D ${g ? fmt(Math.abs(b.cx - g.cx)) : '?'}  (well ${fmt(b.w / s)}px wide vs tire ${fmt(2 * g.r / s)}px)`);
    }
    console.log(`details (${model.body.details.length}):`);
    for (const d of model.body.details) {
        const b = bboxOf(d.loops[0].pts);
        const keepPred = b.w >= 1.2 * s && b.h >= 1.2 * s && Math.abs(areaOf(d.loops[0].pts)) >= 2 * s * s;
        console.log(`  ${d.tag.padEnd(18)} ${fmt(b.w)}x${fmt(b.h)} art = ${fmt(b.w / s)}x${fmt(b.h / s)} sprite  ${keepPred ? 'keep' : 'DROP (lod)'}`);
    }
    console.log(`lines (${model.body.lines.length}):`);
    for (const l of model.body.lines) {
        for (const lp of l.loops) {
            const b = bboxOf(lp.pts);
            const keepPred = polyLen(lp.pts) >= 2 * s;
            console.log(`  ${l.tag.padEnd(18)} ${lp.closed ? 'closed' : 'open  '} ${fmt(b.w)}x${fmt(b.h)} art  ${keepPred ? 'keep' : 'DROP (lod)'}`);
        }
    }
    const tb = bboxOf(model.turret.body[0].lp.pts);
    const pv = model.turret.pivot;
    const ringY = model.turret.ring ? bboxOf(model.turret.ring.pts).cy : (pv ? pv.y : tb.y1);
    const pivotX = pv ? pv.x : tb.cx;
    console.log(`turret  main ${model.turret.body[0].lp.pts.length} pts (${fmt(tb.w / s)}x${fmt(tb.h / s)} sprite)  origin (pivot x, ring y) = (${fmt(pivotX)}, ${fmt(ringY)})`);
    const minX = tb.x0;
    console.log(`        barrel points ${minX < 200 ? 'LEFT in art (mirror flips to +x)' : 'RIGHT in art (check --mirror!)'} (tip x=${fmt(minX)})`);
    console.log(`        details ${model.turret.details.map(d => d.tag).join(', ')}`);
    console.log(`        lines   ${model.turret.lines.map(d => d.tag).join(', ')}`);

    console.log(`\nASCII preview  ('#' hull, 'x' arch/wheel-well, '+' details, 'T' turret, 'O' tire, 'o' rim, ':' stroke lines)`);
    for (const line of rasterAscii(model, 118)) console.log('  ' + line);
    console.log('\nCHECKPOINT: confirm silhouette/orientation/details. Prune with --drop <id>[,<id>...].');
    console.log('Then: node tools/vecgen.mjs --stage 4 --width ' + width + (mirror ? ' --mirror' : '') + ' --with-details');
}

// ---------- simplification ----------
/** Douglas-Peucker point reduction for open polylines. */
function dp(pts, eps) {
    if (pts.length <= 2) return pts.slice();
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
        const [a, b] = stack.pop();
        const p = pts[a], q = pts[b];
        const dx = q.x - p.x, dy = q.y - p.y;
        const L2 = dx * dx + dy * dy || 1;
        let maxi = -1, maxd = -1;
        for (let i = a + 1; i < b; i++) {
            let t = ((pts[i].x - p.x) * dx + (pts[i].y - p.y) * dy) / L2;
            t = Math.max(0, Math.min(1, t));
            const d = Math.hypot(pts[i].x - (p.x + t * dx), pts[i].y - (p.y + t * dy));
            if (d > maxd) { maxd = d; maxi = i; }
        }
        if (maxd > eps && maxi > 0) { keep[maxi] = 1; stack.push([a, maxi], [maxi, b]); }
    }
    const o = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) o.push(pts[i]);
    return o;
}
// closed-loop DP: split at the two horizontally extreme points, DP each half
/** Closed-loop DP: splits at the two extreme points, reduces each half. */
function simplifyLoop(pts, eps) {
    let i0 = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i].x < pts[i0].x) i0 = i;
    let i1 = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i].x > pts[i1].x) i1 = i;
    if (i0 === i1) return pts.slice(0, 3);
    const a = [], b = [];
    for (let i = i0; i !== i1; i = (i + 1) % pts.length) a.push(pts[i]);
    a.push(pts[i1]);
    for (let i = i1; i !== i0; i = (i + 1) % pts.length) b.push(pts[i]);
    b.push(pts[i0]);
    const ra = dp(a, eps), rb = dp(b, eps);
    return ra.slice(0, -1).concat(rb.slice(0, -1));
}


/** Simplifies every model loop to the sprite-pixel tolerance. */
function simplifyAll(model) {
    const hull = model.body.hull[0];
    const scale = bboxOf(hull.pts).w / width;    // art px per sprite px
    const eps = epsK * scale * 0.4;              // ~0.4 sprite-px max error
    const minDim = 1.2 * scale, minArea = 2 * scale * scale, minLine = 2 * scale;
    const dropped = [];
    const keepLoop = (pts) => {
        const b = bboxOf(pts);
        return b.w >= minDim && b.h >= minDim && Math.abs(areaOf(pts)) >= minArea;
    };
    const isDropped = (tag) => drop.includes(tag);

    const out = { scale, eps, hull: null, arches: [], details: [], lines: [],
        turret: [], tDetails: [], tLines: [], basket: null };

    out.hull = simplifyLoop(hull.pts, eps);
    console.log(`hull            ${hull.pts.length} -> ${out.hull.length} pts`);

    for (const a of model.body.arches) {
        const s = simplifyLoop(a.loops[0].pts, eps);
        out.arches.push({ tag: a.tag, pts: s });
    }
    console.log(`arches          kept ${out.arches.length}/4`);

    if (withDetails) {
        for (const d of model.body.details) {
            if (isDropped(d.tag)) { dropped.push(d.tag); continue; }
            const s = simplifyLoop(d.loops[0].pts, eps);
            if (keepLoop(s)) out.details.push({ tag: d.tag, pts: s });
            else dropped.push(d.tag + ' (lod)');
        }
        for (const l of model.body.lines) {
            if (isDropped(l.tag)) { dropped.push(l.tag); continue; }
            for (const lp of l.loops) {
                const s = lp.closed ? simplifyLoop(lp.pts, eps) : dp(lp.pts, eps);
                if (polyLen(s) >= minLine) out.lines.push({ tag: l.tag, closed: lp.closed, pts: s });
                else dropped.push(l.tag + ' (lod-line)');
            }
        }
        console.log(`details         kept ${out.details.length}/${model.body.details.length}, lines kept ${out.lines.length} loops`);
    } else {
        console.log('details         clean mode (omitted; --with-details restores)');
    }

    const t0 = model.turret.body[0].lp;
    out.turret.push({ tag: 'turret_body', pts: simplifyLoop(t0.pts, eps) });
    for (let i = 1; i < model.turret.body.length; i++) {
        const e = model.turret.body[i];
        out.turret.push({ tag: e.tag, pts: simplifyLoop(e.lp.pts, eps) });
    }
    console.log(`turret          ${t0.pts.length} -> ${out.turret[0].pts.length} pts (+${out.turret.length - 1} extra loop(s))`);
    if (withDetails) {
        for (const d of model.turret.details) {
            if (isDropped(d.tag)) { dropped.push(d.tag); continue; }
            const s = simplifyLoop(d.lp.pts, eps);
            // turret details get a relaxed LOD: the vision blocks are small
            // but they are the turret's signature detail — keep them
            const b = bboxOf(s);
            if (b.w >= 0.9 * scale && b.h >= 0.9 * scale && Math.abs(areaOf(s)) >= 0.8 * scale * scale) {
                out.tDetails.push({ tag: d.tag, pts: s });
            } else dropped.push(d.tag + ' (lod)');
        }
        for (const l of model.turret.lines) {
            if (l.tag === 'ring_line') continue;         // consumed as the basket band
            if (isDropped(l.tag)) { dropped.push(l.tag); continue; }
            const lp = l.lp;
            const s = lp.closed ? simplifyLoop(lp.pts, eps) : dp(lp.pts, eps);
            if (polyLen(s) >= minLine) out.tLines.push({ tag: l.tag, closed: lp.closed, pts: s });
            else dropped.push(l.tag + ' (lod-line)');
        }
        console.log(`turret details  kept ${out.tDetails.length}/${model.turret.details.length}, lines kept ${out.tLines.length} loops`);
    }
    // turret ring basket: a low band around the ring line (art space; the
    // emitter transforms it to turret-local like the rest of the turret)
    if (model.turret.ring) {
        const rb = bboxOf(model.turret.ring.pts);
        const y0 = rb.y0 - 4.2, y1 = rb.y0 + 3.8;
        out.basket = [
            { x: rb.x0, y: y0 }, { x: rb.x1, y: y0 },
            { x: rb.x1, y: y1 }, { x: rb.x0, y: y1 }
        ];
    }
    if (dropped.length) console.log('dropped: ' + dropped.join(', '));
    return out;
}

// ---------- stage 4: normalize + emit ----------
/** Emits one export const array of point loops. */
function emitLoops(name, loops, tags) {
    let t = `export const ${name} = [\n`;
    loops.forEach((pts, i) => {
        t += `    // loop ${i}${tags && tags[i] ? ' — ' + tags[i] : ''}\n    [\n`;
        for (const p of pts) t += `        { x: ${p.x}, y: ${p.y} },\n`;
        t += '    ],\n';
    });
    return t + '];\n';
}
/** Emits one export const array of tagged (closed-flag) loops. */
function emitTagged(name, entries, withClosed) {
    let t = `export const ${name} = [\n`;
    for (const e of entries) {
        t += `    // ${e.tag}${withClosed ? (e.closed ? ' (closed)' : ' (open)') : ''}\n    {\n        tag: '${e.tag}',\n`;
        if (withClosed) t += `        closed: ${e.closed},\n`;
        t += '        pts: [\n';
        for (const p of e.pts) t += `            { x: ${p.x}, y: ${p.y} },\n`;
        t += '        ],\n    },\n';
    }
    return t + '];\n';
}

/** Mirrors, normalizes and writes the final bodyshape.js output. */
function normalizeEmit(model, sim) {
    // mirror in art space first (about the hull bbox center x)
    const ab = bboxOf(model.body.hull[0].pts);
    const ax = (p) => (mirror ? { x: ab.x0 + ab.w - p.x, y: p.y } : p);
    const hb = bboxOf(sim.hull.map(ax));         // bbox of the mirrored hull
    const s = width / hb.w;                      // sprite px per art px
    // mapHull mirrors too — every hull-space collection (arches, details,
    // lines, tire) must go through it or they render flip-flopped
    const mapHull = (p) => {
        const q = ax(p);
        return { x: fmt((q.x - hb.cx) * s), y: fmt((q.y - hb.cy) * s) };
    };

    const pv = model.turret.pivot;
    const ringBB = model.turret.ring ? bboxOf(model.turret.ring.pts) : null;
    const tor = {
        x: ax(pv || { x: bboxOf(model.turret.body[0].lp.pts).cx, y: 0 }).x,
        y: ringBB ? ringBB.cy : (pv ? pv.y : 0)
    };
    const mapTurret = (p) => {
        const q = ax(p);
        return { x: fmt((q.x - tor.x) * s), y: fmt((q.y - tor.y) * s) };
    };

    // muzzle = forward-most (+x) point of the main loop, picked numerically
    let mArt = sim.turret[0].pts[0];
    for (const p of sim.turret[0].pts) if (ax(p).x > ax(mArt).x) mArt = p;
    const muzzle = mapTurret(mArt);
    const mount = { x: fmt((tor.x - hb.cx) * s), y: fmt((tor.y - hb.cy) * s) };

    const wheels = model.wheels.map(g => ({
        ...g,
        cx: mirror ? ab.x0 + ab.w - g.cx : g.cx
    }));
    wheels.sort((a, b) => a.cx - b.cx);          // game order: index 0 = rearmost
    const turretMapped = sim.turret.map(e => e.pts.map(mapTurret));
    // slice the traced turret (drum+barrel, one merged loop) at x = 3.5:
    // TURRET keeps the drum only — the game draws its own barrel rectangle
    // slewing around BARREL_PIVOT (the slice line's midpoint = trunnion)
    const SPLIT = 3.5;
    const tp = turretMapped[0].pts || turretMapped[0];
    const crossings = [];
    for (let i = 0; i < tp.length; i++) {
        const a = tp[i], b = tp[(i + 1) % tp.length];
        if ((a.x < SPLIT) !== (b.x < SPLIT)) crossings.push(i);
    }
    if (crossings.length !== 2) console.warn(`  (turret slice: ${crossings.length} crossings — expected 2)`);
    const c1 = crossings[0], c2 = crossings.length > 1 ? crossings[1] : crossings[0];
    const lerpTo = (a, b) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.abs(dx) > 1e-9 ? (SPLIT - a.x) / dx : 0;
        return { x: a.x + dx * t, y: a.y + dy * t };
    };
    const drumPts = [{ x: fmt(SPLIT), y: fmt(lerpTo(tp[c1], tp[(c1 + 1) % tp.length]).y) }];
    for (let i = (c1 + 1) % tp.length; i !== c2; i = (i + 1) % tp.length) {
        drumPts.push(tp[i]);
    }
    drumPts.push(tp[c2]);
    const tailP = lerpTo(tp[c2], tp[(c2 + 1) % tp.length]);
    drumPts.push({ x: fmt(SPLIT), y: fmt(tailP.y) });
    turretMapped[0] = drumPts;
    const barrelPivot = { x: fmt(SPLIT), y: fmt((lerpTo(tp[c1], tp[(c1 + 1) % tp.length]).y + tailP.y) / 2) };
    const wheelYs = wheels.map(g => fmt((g.cy - hb.cy) * s));
    const wheelRs = wheels.map(g => fmt(g.r * s));
    const wheelXs = wheels.map(g => fmt((g.cx - hb.cx) * s));
    // tire ring polygon from the UNMIRRORED center — mapHull does the mirror
    const tire = ngon(model.wheels[0].cx, model.wheels[0].cy, model.wheels[0].r, 16).pts.map(mapHull);

    const cmd = `node tools/vecgen.mjs --stage 4 --width ${width}${mirror ? ' --mirror' : ''}${withDetails ? ' --with-details' : ''}${drop.length ? ' --drop ' + drop.join(',') : ''}`;
    const js = `// bodyshape.js — generated by tools/vecgen.mjs from BTR-80A_{body,turret,wheels}.svg
// Regenerate with: ${cmd}
// Do not hand-edit. Hull origin = hull bbox center, +y down, sprite width ${width} px.
// Turret origin = ring center (TURRET_MOUNT in hull space); barrel points +x.
export const SPRITE_WIDTH = ${width};
export const TURRET_MOUNT = { x: ${mount.x}, y: ${mount.y} };
export const BARREL_PIVOT = { x: ${barrelPivot.x}, y: ${barrelPivot.y} };
export const MUZZLE = { x: ${muzzle.x}, y: ${muzzle.y} };
export const WHEEL_Y = ${wheelYs[0]};
export const WHEEL_R = ${wheelRs[0]};
export const WHEEL_XS = [${wheelXs.join(', ')}];
${emitLoops('HULL', [sim.hull.map(mapHull)])}${emitLoops('ARCHES', sim.arches.map(a => a.pts.map(mapHull)), sim.arches.map(a => a.tag))}${withDetails ? emitTagged('DETAILS', sim.details.map(d => ({ tag: d.tag, pts: d.pts.map(mapHull) }))) : 'export const DETAILS = [];\n'}${withDetails ? emitTagged('LINES', sim.lines.map(l => ({ tag: l.tag, closed: l.closed, pts: l.pts.map(mapHull) })), true) : 'export const LINES = [];\n'}${emitLoops('WHEEL', [tire])}${emitLoops('TURRET_BASKET', sim.basket ? [sim.basket.map(mapTurret)] : [])}${emitLoops('TURRET', turretMapped, sim.turret.map(e => e.tag))}${withDetails ? emitTagged('TURRET_DETAILS', sim.tDetails.map(d => ({ tag: d.tag, pts: d.pts.map(mapTurret) }))) : 'export const TURRET_DETAILS = [];\n'}${withDetails ? emitTagged('TURRET_LINES', sim.tLines.map(l => ({ tag: l.tag, closed: l.closed, pts: l.pts.map(mapTurret) })), true) : 'export const TURRET_LINES = [];\n'}`;
    writeFileSync(out, js);
    console.log(`\nwrote ${out}`);
    console.log(`  hull ${sim.hull.length} pts, arches ${sim.arches.length}, details ${sim.details.length}, lines ${sim.lines.length}`);
    console.log(`  turret ${turretMapped[0].length} pts (+${turretMapped.length - 1} extra), tDetails ${sim.tDetails.length}, tLines ${sim.tLines.length}`);
    console.log(`  anchors: WHEEL_XS [${wheelXs.join(', ')}]  WHEEL_Y ${wheelYs[0]}  WHEEL_R ${wheelRs[0]}`);
    console.log(`  TURRET_MOUNT (${mount.x}, ${mount.y})  MUZZLE (${muzzle.x}, ${muzzle.y})`);
    if (Number(muzzle.x) < Number(mount.x)) console.warn('  WARNING: muzzle is behind the mount — mirror flag wrong?');
}

// ---------- main ----------
const model = loadAll();
if (stage === 1) stage1(model);
else if (stage === 2) stage2(model);
else if (stage === 3) simplifyAll(model);
else if (stage === 4) normalizeEmit(model, simplifyAll(model));
else { console.error('vecgen: --stage must be 1..4'); process.exit(2); }








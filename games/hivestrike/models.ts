/**
 * models — the wireframe cast: { verts, edges } lists authored by hand.
 * Produces: Model/RockModel types, the transform helpers, makeRock/Hive/Drone/Tower/Baffle/Turret/Core/Gunship, the COCKPIT frame and the COLORS palette.
 * Consumes: math3d's vec3 and the seeded RNG (deterministic per seed).
 */
// Asteroids and the Hive are seeded faceted rocks (icosahedron-ish vertex
// clouds, convex-hull facets), so the belt is procedural and deterministic
// per wave. The cockpit is 2D screen-space geometry (canopy bows, HUD box,
// IRST ball) drawn in the HUD layer and banked with steering.

import { vec3, mulberry32 } from './math3d.js';
import type { Vec3 } from './math3d.js';

/** One wireframe edge: the two indices (into Model.verts) it joins. */
type Edge = [number, number];

/** A wireframe model: a vertex cloud plus the edges joining it. */
export interface Model {
    verts: Vec3[];
    edges: Edge[];
}

/** A rock: a model that also remembers how many verts form its outline ring. */
export interface RockModel extends Model {
    ringCount: number;
}

/** A point of the 2D cockpit frame, in 800x600 space with x centered for banking. */
export type CockpitPt = [number, number];

/** A round cockpit instrument: center and radius. */
interface CockpitCircle {
    x: number;
    y: number;
    r: number;
}

/** A rectangular cockpit housing: top-left corner and size. */
interface CockpitBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** The Su-27 cockpit frame: 2D screen-space polylines and instruments. */
interface Cockpit {
    railL: CockpitPt[];
    railR: CockpitPt[];
    glare: CockpitPt[];
    wingL: CockpitPt[];
    wingR: CockpitPt[];
    panel: CockpitPt[];
    adi: CockpitCircle;
    gauges: CockpitCircle[];
    rwr: CockpitCircle;
    lampsL: CockpitPt[];
    lampsR: CockpitPt[];
    hud: CockpitBox;
}

// ---- generic model helpers ----
/** Bundles verts + edges into a Model. */
export function model(verts: Vec3[], edges: Edge[]): Model {
    return { verts, edges };
}

/** Transforms + scales a model's verts (edge indices stay valid). */
export function transformModel(m: Model, x: number, y: number, z: number, scale = 1): Vec3[] {
    const out: Vec3[] = [];
    for (const v of m.verts) out.push(vec3(v.x * scale + x, v.y * scale + y, v.z * scale + z));
    return out; // edges indices still valid
}

// ---- seeded lumpy rock (asteroid / hive moonlet) ----
// A closed ring of 9 lumpy verts (radius + z jitter) + 3 facet chords,
// ~12 edges total. The ring spins in the SCREEN plane (classic vector
// asteroid) and is its own projected silhouette, so it always reads as one
// clean asteroid outline. Playtest fix: the old 30-edge jittered
// icosahedron scribble read as a graphics error, not a rock.
/** A seeded lumpy ring rock (9 verts + 3 facet chords) — its own silhouette. */
export function makeRock(seed: number): RockModel {
    const rng = mulberry32(seed);
    const N = 9;
    const verts: Vec3[] = [], edges: Edge[] = [];
    for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        const rr = 0.72 + rng() * 0.46;      // lumpy radius 0.72..1.18
        verts.push(vec3(Math.cos(a) * rr, Math.sin(a) * rr, (rng() - 0.5) * 0.3));
    }
    for (let i = 0; i < N; i++) edges.push([i, (i + 1) % N]);   // the outline
    // 3 facet chords from a low inner vert: reads as cracks without noise
    const ci = verts.push(vec3(0.1, -0.15, -0.35)) - 1;
    for (const j of [1, 4, 7]) edges.push([ci, j]);
    return { verts, edges, ringCount: N };
}

// the Hive: bigger rock with a "maw" — three long spikes around a dark
// recess — the docking mouth the player will thread in later milestones.
// Built on the lumpy ring: scale up, add 3 maw spikes toward the player.
/** The Hive: a deepened rock with three maw spikes — the docking mouth. */
export function makeHive(seed: number): Model {
    const rock = makeRock(seed);
    const n = rock.verts.length;
    void n;   // never read in the original either; kept because its initializer reads a property
    // deepen the lumps so the Hive reads bolder at distance
    for (const v of rock.verts) { v.x *= 1.3; v.y *= 1.3; }
    // add 3 maw spikes pointing +Z (toward the player at spawn)
    const s1 = rock.verts.push(vec3(0.3, 0.25, 2.1)) - 1;
    const s2 = rock.verts.push(vec3(-0.35, 0.1, 2.0)) - 1;
    const s2b = rock.verts.push(vec3(-0.2, -0.3, 1.9)) - 1;
    // connect each spike to the 3 nearest hull verts
    const extra: Edge[] = [];
    for (const s of [s1, s2, s2b]) {
        const v = rock.verts[s];
        const dists = rock.verts.map((w, i): number[] => {
            const d = Math.hypot(w.x - v.x, w.y - v.y, w.z - v.z);
            return [d, i];
        }).sort((a, b) => a[0] - b[0]);
        for (let k = 1; k <= 3; k++) extra.push([s, dists[k][1]]);
    }
    return model(rock.verts, rock.edges.concat(extra));
}

// ---- the drone (placeholder silhouette until M1's hand-authored cast) ----
// delta wing + pusher prop disc: reads as "modern combat drone" in ~16 edges
/** The drone: delta wing + pusher prop disc in ~16 edges. */
export function makeDrone(seed: number): Model {
    const rng = mulberry32(seed);
    const w = 1 + rng() * 0.2;
    const verts = [
        vec3(0, 0, 1.4),        // 0 nose
        vec3(1.1 * w, 0, -0.9), // 1 right wingtip
        vec3(-1.1 * w, 0, -0.9),// 2 left wingtip
        vec3(0, 0.28, -0.7),    // 3 spine top
        vec3(0, -0.28, -0.7),   // 4 spine bottom
        vec3(0.1, 0, -1.0),     // 5 tail (prop hub)
        vec3(-0.1, 0, -1.0)     // 6 tail 2
    ];
    const edges: Edge[] = [
        [0, 1], [0, 2], [1, 2],        // delta wing
        [1, 3], [2, 3], [1, 4], [2, 4],// wing -> spine
        [3, 4],                        // spine ring
        [3, 5], [4, 5], [3, 6], [4, 6],// spine -> tail
        [5, 6],                        // prop hub bar
        [0, 3], [0, 4]                 // nose -> spine (fuselage)
    ];
    return model(verts, edges);
}

// ---- hull-yard defense towers (M3) ----
// Lattice pylons standing on the Hive's deck plane (rendered at y = DECK_Y).
// 'laser': tall + slim + a barrel stub poking toward the player — fires
// aimed plasma. 'cat': squat + wide + a launch fork — spits drones that
// scale up as they close. ~20 edges each, distinct silhouettes at distance.
/** A hull-yard tower: 'laser' (tall, barrel stub) or 'cat' (squat, launch fork). */
export function makeTower(kind: string, seed: number): Model {
    const rng = mulberry32(seed);
    const cat = kind === 'cat';
    const h = cat ? 0.85 : 1.25;          // height (world = h * towerScale)
    const s = cat ? 0.52 : 0.30;          // foot spread
    const headR = cat ? 0.30 : 0.16;
    const j = (rng() - 0.5) * 0.12;      // build jitter so no two towers match
    const verts = [
        // 0-3: feet square on the deck
        vec3(s, 0, s + j), vec3(-s, 0, s), vec3(-s, 0, -s), vec3(s, 0, -s + j),
        // 4-7: head ring (legs converge here)
        vec3(headR, h, j), vec3(j, h, headR), vec3(-headR, h, 0), vec3(0, h, -headR + j),
        // 8: mast tip
        vec3(0, h * 1.15, j)
    ];
    const edges: Edge[] = [];
    for (let i = 0; i < 4; i++) {
        edges.push([i, (i + 1) % 4]);        // foot square
        edges.push([i, 4 + i]);              // leg braces to the head ring
        edges.push([i, 4 + (i + 1) % 4]);   // crossing brace (the lattice read)
    }
    for (let i = 0; i < 4; i++) edges.push([4 + i, 4 + (i + 1) % 4]); // head ring
    for (let i = 0; i < 4; i++) edges.push([4 + i, 8]);               // tip stays
    if (cat) {
        // launch fork: two prongs above the head, opening toward the player
        const f1 = verts.push(vec3(0.22, h * 1.05, 0.28)) - 1;
        const f2 = verts.push(vec3(-0.22, h * 1.05, 0.28)) - 1;
        edges.push([f1, f2], [f1, 8], [f2, 8]);
    } else {
        // gun barrel: a stub poking +Z from the head, aims at the player
        const b = verts.push(vec3(0, h * 0.92, 0.30)) - 1;
        edges.push([b, 4], [b, 7]);
    }
    return model(verts, edges);
}

// ---- cooling-canyon pieces (M4) ----
// Baffle: a vent gate bar hanging across the trench. T-frame + slats read
// as "solid obstacle you slide past" in ~14 edges. It spans the canyon's
// full width at its z, so the only dodge is vertical — the canyon's whole
// gameplay verb. Its gap position (which vertical band is open) is set by
// the scene, not the model.
/** A canyon vent gate: full-width T-frame + slats. */
export function makeBaffle(seed: number): Model {
    const rng = mulberry32(seed);
    const w = 2.6 + rng() * 0.8;      // half-width across the trench
    const slats = 3 + Math.floor(rng() * 2);
    const verts = [
        vec3(-w, -1.0, 0), vec3(w, -1.0, 0),   // 0,1 bottom corners
        vec3(-w, 1.0, 0), vec3(w, 1.0, 0),     // 2,3 top corners
    ];
    const edges: Edge[] = [
        [0, 1], [2, 3], [0, 2], [1, 3]          // frame
    ];
    // horizontal slats: vents stack across the gate
    for (let i = 1; i <= slats; i++) {
        const y = -1.0 + (2.0 * i) / (slats + 1);
        const a = verts.push(vec3(-w * 0.92, y, 0)) - 1;
        const b = verts.push(vec3(w * 0.92, y, 0)) - 1;
        edges.push([a, b]);
    }
    return model(verts, edges);
}

// wall turret: a crab on the canyon wall. A half-ring rail with a barrel
// pointing at the player — reads "gun" even in peripheral vision.
/** A wall turret: half-ring rail + a barrel pointing at the player. */
export function makeTurret(seed: number): Model {
    const rng = mulberry32(seed);
    const r = 0.5 + rng() * 0.1;
    const verts = [
        vec3(0, 0, 0),                          // 0 base center
        vec3(0, 0, -0.4),                       // 1 mount back
    ];
    const edges: Edge[] = [[0, 1]];
    // half-ring rail (arc in the XY plane, facing +Z toward the player)
    const n = 5;
    for (let i = 0; i < n; i++) {
        const a0 = -Math.PI / 2 + (i / (n - 1)) * Math.PI;
        verts.push(vec3(Math.cos(a0) * r, Math.sin(a0) * r, 0));
    }
    for (let i = 0; i < n - 1; i++) edges.push([2 + i, 2 + i + 1]);
    // barrel: from the rail's upper arc, poking toward the player (+Z)
    const bIdx = verts.push(vec3(0, r * 0.7, 0.5)) - 1;
    edges.push([4, bIdx], [5, bIdx]);           // struts from the rail
    return model(verts, edges);
}

// ---- M5: the reactor core — a gyroscope ----
// Nested spinning rings + a spiked heart: reads "reactor" at any distance
// and spins on two axes in the render (the scene drives two rotation
// angles). ~40 edges, still wireframe-cheap.
/** The reactor core: a two-ring gyroscope around a spiked heart. */
export function makeCore(seed: number): Model {
    const rng = mulberry32(seed);
    const verts: Vec3[] = [];
    const edges: Edge[] = [];
    // heart: a small spiked ring (alternating up/down vertices)
    for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, up = (i % 2) ? 0.4 : -0.4;
        verts.push(vec3(Math.cos(a) * 0.55, up * 0.8, Math.sin(a) * 0.55));
        if (i > 0) edges.push([i, i - 1]);
    }
    edges.push([7, 0]);                        // close the spiked ring
    // ring 1 (equatorial, wide) + ring 2 (tilted) — the gyro cage
    const n = 10;
    const r1 = 1.0, r2 = 0.72;
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        verts.push(vec3(Math.cos(a) * r1, 0, Math.sin(a) * r1));
    }
    for (let i = 0; i < n; i++) edges.push([8 + i, 8 + (i + 1) % n]);
    // tilted ring: 45° about X so the two rings interleave as they spin
    const tilt = Math.PI / 4;
    for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng() * 0.2;
        const x = Math.cos(a) * r2, y = Math.sin(a) * r2;
        verts.push(vec3(x, y * Math.cos(tilt), y * Math.sin(tilt)));
    }
    for (let i = 0; i < n; i++) edges.push([8 + n + i, 8 + n + (i + 1) % n]);
    // cage struts: heart to both rings (the mount read)
    edges.push([0, 8], [0, 8 + n], [3, 8 + Math.floor(n / 2)], [3, 8 + n + Math.floor(n / 2)]);
    return model(verts, edges);
}

// ---- M6: the gunship — a twin-boom heavy ----
// Wide, slow, takes hits: two tail booms outboard of a blunt nose, a spine
// ridge and a belly gun. Reads "heavy" against the slim drone silhouette
// at engagement range.
/** The gunship: a twin-boom heavy with a belly gun. */
export function makeGunship(seed: number): Model {
    const rng = mulberry32(seed);
    const verts = [
        vec3(0, 0, -1.7),                       // 0 nose
        vec3(0, 0.35, 0.1),                     // 1 spine peak
        vec3(0, 0, 0.7),                        // 2 tail center
        vec3(-1.7, 0, 1.3), vec3(1.7, 0, 1.3),  // 3,4 boom tips
        vec3(-1.7, 0, -0.1), vec3(1.7, 0, -0.1),// 5,6 boom fore
        vec3(0, -0.45, 0.35),                    // 7 belly gun
        vec3(-0.6, 0.15, 0.6), vec3(0.6, 0.15, 0.6) // 8,9 spine aft
    ];
    const edges: Edge[] = [
        [0, 5], [0, 6],                    // nose to boom fore
        [5, 3], [6, 4],                    // boom fore to tips
        [3, 2], [4, 2],                    // tips to tail center
        [5, 8], [6, 9],                    // boom fore to spine aft
        [8, 1], [9, 1], [1, 0],            // spine to nose
        [2, 8], [2, 9],                    // tail to spine aft
        [0, 7], [7, 2],                    // belly gun line
        [5, 7], [6, 7]                     // gun to booms (the cradle)
    ];
    // tiny per-ship jitter so a wing of them isn't clone-identical
    for (const v of verts) { v.x += (rng() - 0.5) * 0.08; v.y += (rng() - 0.5) * 0.06; }
    return model(verts, edges);
}

// ---- SU-27 FLANKER cockpit (M7): 2D screen-space frame ----
// The interface pass — the interior cockpit view of the Su-27, researched
// and copied into the vector idiom: the one-piece bubble canopy (NO center
// bow — tubular side rails sweep the periphery and converge toward the top
// corners), the broad angular glareshield across the full width, and below
// it the blue-grey panel band (filled: occludes the world like a silhouette)
// carrying the ADI ball center-bottom, flanking round gauges, the SPO-15
// "Beryoza" RWR scope on the right, and EKRAN warning-lamp clusters. The
// ILS-31 HUD combiner box sits on the windshield centerline above the
// glareshield (drawn + live data in the HUD layer, banks NOT with the
// frame — it is glass). All coords in 800x600 space, x centered for banking.
export const COCKPIT: Cockpit = {
    // canopy side rails: the bubble's tubular periphery, top-corner lean
    railL: [[-322, -240], [-336, -150], [-340, -60], [-334, 30], [-320, 120], [-296, 200], [-262, 256]],
    railR: [[322, -240], [336, -150], [340, -60], [334, 30], [320, 120], [296, 200], [262, 256]],
    // glareshield: broad angular deck (dips at center), full width
    glare: [[-262, 256], [-170, 242], [-60, 236], [0, 234], [60, 236], [170, 242], [262, 256]],
    // glareshield side wings angling down and out (the black side wings)
    wingL: [[-262, 256], [-296, 306]],
    wingR: [[262, 256], [296, 306]],
    // panel band silhouette (filled each frame — occludes the world):
    // glareshield top edge, flare out to the bottom corners, close at y=300
    panel: [[-262, 256], [-170, 242], [-60, 236], [0, 234], [60, 236], [170, 242], [262, 256],
            [296, 306], [352, 300], [-352, 300], [-296, 306]],
    // ADI (attitude ball): blue-over-brown, the panel's centerpiece
    adi: { x: 0, y: 262, r: 24 },
    // flanking round gauges: airspeed + Mach left, altimeter + VVI right
    gauges: [
        { x: -128, y: 262, r: 15 }, { x: -186, y: 268, r: 11 },
        { x: 128, y: 262, r: 15 }, { x: 186, y: 268, r: 11 }
    ],
    // SPO-15 "Beryoza" RWR scope: threat lamps ring a center silhouette
    rwr: { x: 262, y: 266, r: 18 },
    // EKRAN warning-lamp clusters flanking the ADI
    lampsL: [[-86, 248], [-70, 248], [-54, 248]],
    lampsR: [[86, 248], [70, 248], [54, 248]],
    // ILS-31 HUD combiner box: windshield centerline, above the glareshield
    // (the housing's base overlaps the dash top — as on the real jet)
    hud: { x: -70, y: -170, w: 140, h: 150 }
};

// ---- colors (house palette) ----
export const COLORS = {
    cyan: 0x00ffcc,
    orange: 0xff8800,
    white: 0xffffff,
    red: 0xff4422,
    paleYellow: 0xffee88,
    structure: 0x9ffcf0,   // cyan-bright structural lines (ping rim color)
    grey: 0x88a8b8,        // asteroid hull — cool grey-blue
    green: 0x7dffb0,       // phosphor green — the Su-27 HUD symbology
    panelTeal: 0x5a7a88,   // instrument panel blue-grey (AKAN-flanker read)
    adBlue: 0x3a66d8,      // ADI ball sky half
    adBrown: 0x8a5a28      // ADI ball ground half
};

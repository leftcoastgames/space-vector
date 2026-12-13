// Solar System hub — default screennames. MGS-villain pattern: adjective or
// noun + animal ("Decoy Octopus", "Revolver Ocelot"). The hub draws from this
// table for fresh visitors and for synthetic ghosts (?ghosts=N); the station
// customization panel (phase 2) lets the player change it. Uniqueness is the
// caller's job (a Set of live names).

const ADJ = [
    'Decoy', 'Revolver', 'Psycho', 'Sniper', 'Vulcan', 'Liquid', 'Solid', 'Fatman',
    'Screaming', 'Raging', 'Crying', 'Laughing', 'Silent', 'Hollow', 'Burning', 'Frozen',
    'Static', 'Quantum', 'Cobalt', 'Crimson', 'Pale', 'Iron', 'Glass', 'Paper',
    'Vector', 'Phosphor', 'Neon', 'Ghost', 'Echo', 'Zero', 'Twin', 'Half',
    'Bitter', 'Lucky', 'Crooked', 'Honest', 'Lazy', 'Feral', 'Solar', 'Lunar',
    'Deep', 'Shallow', 'Bright', 'Quiet', 'Rusty', 'Golden', 'Wire', 'Fault',
];

const ANIMAL = [
    'Octopus', 'Ocelot', 'Mantis', 'Wolf', 'Raven', 'Snake', 'Hound', 'Jackal',
    'Fox', 'Owl', 'Crow', 'Rat', 'Bat', 'Moth', 'Wasp', 'Hornet',
    'Shark', 'Ray', 'Eel', 'Crab', 'Squid', 'Angler', 'Heron', 'Condor',
    'Lynx', 'Badger', 'Weasel', 'Otter', 'Vole', 'Gecko', 'Viper', 'Cobra',
    'Falcon', 'Kite', 'Magpie', 'Starling', 'Ibex', 'Marmot', 'Ferret', 'Stoat',
    'Tortoise', 'Toad', 'Newt', 'Heron', 'Drone', 'Whale', 'Orca', 'Manta',
];

/** Number of distinct names the table can produce. */
export const NAME_COMBOS = ADJ.length * ANIMAL.length;

/** Deterministic name for an index (used by tests and stable ghosts). */
export function nameAt(i: number): string {
    return `${ADJ[i % ADJ.length]} ${ANIMAL[Math.floor(i / ADJ.length) % ANIMAL.length]}`;
}

/** A random name (Math.random is fine: names are cosmetic, not sim state). */
export function randomName(used: Set<string>): string {
    for (let tries = 0; tries < 64; tries++) {
        const n = `${ADJ[Math.floor(Math.random() * ADJ.length)]} ${ANIMAL[Math.floor(Math.random() * ANIMAL.length)]}`;
        if (!used.has(n)) return n;
    }
    // table nearly exhausted: disambiguate deterministically
    let n = nameAt(Math.floor(Math.random() * NAME_COMBOS));
    let k = 2;
    while (used.has(n)) n = `${nameAt(Math.floor(Math.random() * NAME_COMBOS))} ${k++}`;
    return n;
}

/** The ship palette: phosphors only, all >= 4.5:1 on #050a10. */
export const SHIP_COLORS: string[] = [
    '#00ffcc', '#ff00ff', '#7dff5a', '#ffb300', '#ff8800', '#ff4fa3',
    '#ff4444', '#4fc3ff', '#ffe95a', '#e6d9ff', '#5affce', '#ff6b3d',
];

/**
 * Accessible names for the palette, index-matched to SHIP_COLORS (the
 * customization swatches are buttons — without a label axe reads them as 12
 * unnamed controls). One line each: "Ship color: cyan".
 */
export const SHIP_COLOR_NAMES: string[] = [
    'cyan', 'magenta', 'green', 'amber', 'orange', 'pink',
    'red', 'blue', 'yellow', 'lavender', 'aqua', 'coral',
];

export function randomColor(): string {
    return SHIP_COLORS[Math.floor(Math.random() * SHIP_COLORS.length)];
}

// ENCABULATOR EMULATOR - the entry module (the page's game)
//
// Boots the machine, owns the session state (lattice, dials, probes, tremmies,
// streak), and routes terminal commands. Everything the player can do is a
// command; the chunky buttons are the same commands with bigger targets.
//
// v0.1 scope (see games/encabulator/README.md):
//   - Apprentice tier only: 4 dials x 16 detents, 4 hex target digits,
//     preimage count guaranteed by the target search in lattice.ts.
//   - Daily fold (UTC) and seeded folds (?seed=CODE / `seed CODE`).
//   - Simulated swarm sky (swarm.ts) - the real FAF/consensus swarm replaces
//     that module later without touching this file's commands.
//   - Voice: speechSynthesis adapter, opt-in (voice.ts explains why SAM is a
//     deliberate non-shippable dependency for now).

import { buildLattice, evaluate, targetDigits, dayKeyUTC, orbitOfDayUTC, DIALS, CHANNELS, DETENTS, BINS } from './lattice.js';
import type { Lattice, Probe } from './lattice.js';
import { Terminal } from './terminal.js';
import type { TerminalHost } from './terminal.js';
import { Panel } from './panel.js';
import type { PanelHost } from './panel.js';
import { Voice } from './voice.js';
import { swarmStatus } from './swarm.js';
import { errorMessage, fatal, loadHighScore, saveHighScore } from './sv-core.js';

const TREMMIES_KEY = 'encb.tremmies';
const STREAK_KEY = 'encb.streak';
const FOLD_DAY_KEY = 'encb.lastFoldDay';
const VOICE_KEY = 'encb.voice';

const COMMANDS: readonly string[] = [
    './check.sh', './reset.sh', 'about', 'check', 'clear', 'dials', 'fold', 'ground',
    'help', 'man', 'net', 'press', 'reset', 'seed', 'set', 'sky', 'tremmies', 'voice',
    ...DIALS,
];

// The manual's hard filter: racial/ethnic slurs are refused outright and the
// player is rerouted to a fresh code - no lecture, just a new door. The list
// is deliberately short and overblocking is accepted (a seed code is not a
// place where anyone needs the word "raccoon"). Non-racial crude words are NOT
// blocked: the agreement was "filtered from random generation, allowed when
// typed deliberately" - and v1 has no random seed generation to filter.
const BLOCKED_SEEDS: readonly string[] = [
    'nigg', 'kike', 'spic', 'chink', 'gook', 'coon', 'paki', 'raghead', 'wetback',
];

/** Reads a raw localStorage string; blocked storage reads as null. */
function loadRaw(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

/** Writes a raw localStorage string; blocked storage is silently skipped. */
function saveRaw(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
    } catch {
        // storage blocked (sandboxed iframe / file://) - the game still runs
    }
}

/** True when a seed code trips the hard filter. */
function isBlockedSeed(code: string): boolean {
    return BLOCKED_SEEDS.some((bad: string): boolean => code.includes(bad));
}

/** A fresh 4-character seed code from the unambiguous alphabet. */
function randomCode(): string {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) {
        code += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    }
    return code;
}

/** The day key for "yesterday" in UTC (streak continuity). */
function yesterdayKey(): string {
    return dayKeyUTC(new Date(Date.now() - 86400000));
}

/** The session's mode: the UTC daily fold, or a shared/practice code. */
type Mode = 'daily' | 'seeded';

export class Game implements TerminalHost, PanelHost {
    private readonly term: Terminal;
    private readonly panel: Panel;
    private readonly voice: Voice;
    // assigned in startSession() from the constructor; `declare` keeps the
    // field definition out of the emitted class body (repo style)
    private declare lattice: Lattice;
    private readonly dials: number[] = [0, 0, 0, 0];
    private lastProbe: Probe | null = null;
    private mode: Mode = 'daily';
    private tremmies: number;
    private streak: number;
    private lastFoldDay: string;
    /** Measured coupling: [dial][channel] = max bins moved by a single-dial step. */
    private readonly coupling: number[][] = [];

    constructor(root: HTMLElement) {
        this.tremmies = loadHighScore(TREMMIES_KEY);
        this.streak = loadHighScore(STREAK_KEY);
        this.lastFoldDay = loadRaw(FOLD_DAY_KEY) ?? '';
        this.voice = new Voice(loadRaw(VOICE_KEY) === 'on');
        for (let i = 0; i < DIALS.length; i++) {
            this.coupling.push([0, 0, 0, 0]);
        }
        this.panel = new Panel(root, this);
        this.term = new Terminal(root, this);
        this.startSession(this.initialSeed());
        this.printWelcome();
        this.term.focus();
    }

    /** The seed requested in the URL (?seed=CODE), if it survives validation. */
    private initialSeed(): string | null {
        const param = new URLSearchParams(window.location.search).get('seed');
        if (param === null) return null;
        const code = param.toLowerCase();
        if (!/^[a-z0-9]{4,12}$/.test(code)) return null;
        return isBlockedSeed(code) ? null : code;
    }

    /** Builds the session's lattice: the daily fold, or a seeded practice fold. */
    private startSession(code: string | null): void {
        if (code === null) {
            this.mode = 'daily';
            this.lattice = buildLattice(`daily:${dayKeyUTC(new Date())}`);
        } else {
            this.mode = 'seeded';
            this.lattice = buildLattice(`seed:${code}`);
        }
        for (let i = 0; i < this.dials.length; i++) this.dials[i] = 0;
        this.lastProbe = null;
        this.panel.setDials(this.dials);
        this.panel.setTargetString(this.lattice.target);
        this.panel.setTarget(targetDigits(this.lattice.target));
        this.refreshChips();
    }

    /** The session header the terminal prints on boot and on every reseed. */
    private printSession(): void {
        const sky = swarmStatus(new Date());
        this.term.print(`lattice pinned: snapshot ${sky.snapshot} · mode ${this.mode.toUpperCase()} · tier APPRENTICE`, 'dim');
        this.term.print(`target ${this.lattice.target} · ${this.lattice.preimages} preimages · basins ~4 detents`, 'dim');
    }

    /** The boot banner. */
    private printWelcome(): void {
        this.term.print('SVE-1 ENCABULATOR EMULATOR v0.1 (E²)', 'head');
        this.term.print('docking-bay terminal · the lattice remembers what you do to it', 'dim');
        this.printSession();
        this.term.print('type `help` for the manual · `check` to probe · `fold` to commit', 'dim');
        this.term.print('');
    }

    /** Refreshes the status chips (mode, orbit, streak, tremmies). */
    private refreshChips(): void {
        this.panel.setChips(this.mode === 'daily' ? 'DAILY' : 'SEEDED', orbitOfDayUTC(new Date()), this.streak, this.tremmies);
    }

    // ------------------------------------------------------------ commands

    /** TerminalHost: runs one command line. */
    run(line: string): void {
        const parts = line.split(/\s+/);
        const cmd = (parts[0] ?? '').toLowerCase();
        const args = parts.slice(1);
        switch (cmd) {
            case './check.sh':
            case 'check':
                this.doCheck(args.includes('--diff'));
                break;
            case './reset.sh':
            case 'reset':
                this.doReset();
                break;
            case 'fold':
                this.doFold();
                break;
            case 'dials':
                this.printDials();
                break;
            case 'sky':
                this.printSky();
                break;
            case 'ground':
                this.printGround();
                break;
            case 'net':
                this.printNet();
                break;
            case 'tremmies':
                this.term.print(`tremmies: ${this.tremmies} (streak ${this.streak})`);
                break;
            case 'help':
            case 'man':
            case '?':
                this.printHelp();
                break;
            case 'about':
                this.printAbout();
                break;
            case 'clear':
                this.term.clear();
                break;
            case 'seed':
                this.doSeed(args);
                break;
            case 'voice':
                this.doVoice(args);
                break;
            case 'set':
                this.doSet(args);
                break;
            case 'press':
                this.doPress(args);
                break;
            default: {
                const idx = this.dialIndex(cmd);
                if (idx >= 0) {
                    this.stepDial(idx, this.parseStep(args[0], 1), true);
                    return;
                }
                this.term.print(`unknown command: ${cmd} — try \`help\``, 'err');
            }
        }
        this.refreshChips();
    }

    /** TerminalHost: completion candidates for the last token. */
    complete(token: string): string[] {
        const t = token.toLowerCase();
        return COMMANDS.filter((c: string): boolean => c.startsWith(t));
    }

    /** The index of a dial by name, or -1. */
    private dialIndex(name: string): number {
        for (let i = 0; i < DIALS.length; i++) {
            if (DIALS[i] === name) return i;
        }
        return -1;
    }

    /**
     * Parses a dial argument: '+n' and '-n' are relative steps, a bare number
     * is an absolute set (returned via the absolute flag), undefined = +1.
     * Returns null when the argument is not a clean integer.
     */
    private parseStep(arg: string | undefined, dflt: number): number | null {
        if (arg === undefined) return dflt;
        const m = /^([+-]?)(\d{1,2})$/.exec(arg);
        if (m === null) return null;
        const n = parseInt(m[2], 10);
        if (Number.isNaN(n)) return null;
        return m[1] === '-' ? -n : n;
    }

    /** Applies a relative step to one dial (wraps 0..15). */
    private stepDial(idx: number, step: number | null, echo: boolean): void {
        if (step === null) {
            this.term.print('usage: <dial> [+n | -n | n]', 'err');
            return;
        }
        const v = ((this.dials[idx] + step) % DETENTS + DETENTS) % DETENTS;
        this.dials[idx] = v;
        this.panel.setDials(this.dials);
        if (echo) {
            this.term.print(`${DIALS[idx]} ${step >= 0 ? '+' : ''}${step} -> ${v}`, 'dim');
            this.voice.speak(`${DIALS[idx]} ${v}`);
        }
    }

    /** `set <dial> <n>`: absolute set, clamped to 0..15. */
    private doSet(args: string[]): void {
        const idx = this.dialIndex((args[0] ?? '').toLowerCase());
        if (idx < 0) {
            this.term.print('usage: set <deplen|girdle|wane|trim> <0..15>', 'err');
            return;
        }
        const n = parseInt(args[1] ?? '', 10);
        if (Number.isNaN(n) || n < 0 || n >= DETENTS) {
            this.term.print(`set: ${args[1] ?? ''} is not a detent 0..15`, 'err');
            return;
        }
        this.dials[idx] = n;
        this.panel.setDials(this.dials);
        this.term.print(`${DIALS[idx]} = ${n}`, 'dim');
        this.voice.speak(`${DIALS[idx]} ${n}`);
    }

    /** `press <dial>`: the chunky button's terminal twin. */
    private doPress(args: string[]): void {
        const idx = this.dialIndex((args[0] ?? '').toLowerCase());
        if (idx < 0) {
            this.term.print('usage: press <deplen|girdle|wane|trim>', 'err');
            return;
        }
        this.stepDial(idx, 1, true);
    }

    /** PanelHost: a dial button was pressed. */
    onDialStep(dial: number): void {
        this.stepDial(dial, 1, true);
        this.refreshChips();
    }

    /** PanelHost: CHECK button. */
    onCheck(): void {
        this.doCheck(false);
        this.refreshChips();
    }

    /** PanelHost: FOLD button. */
    onFold(): void {
        this.doFold();
        this.refreshChips();
    }

    /** CHECK: probe the lattice and print the signature. */
    private doCheck(diff: boolean): void {
        const probe = evaluate(this.lattice, this.dials);
        if (this.lastProbe !== null) {
            let changed = -1;
            let changes = 0;
            for (let i = 0; i < DIALS.length; i++) {
                if (probe.dials[i] !== this.lastProbe.dials[i]) {
                    changed = i;
                    changes++;
                }
            }
            if (changes === 1 && changed >= 0) {
                for (let k = 0; k < CHANNELS.length; k++) {
                    const delta = Math.abs(probe.activations[k] - this.lastProbe.activations[k]) * BINS;
                    if (delta > this.coupling[changed][k]) this.coupling[changed][k] = delta;
                }
            }
        }
        this.panel.setProbe(probe);
        this.term.print(`check · dials ${this.dials.join(',')}`);
        for (let k = 0; k < CHANNELS.length; k++) {
            const pct = (probe.activations[k] * 100).toFixed(1);
            const digit = parseInt(probe.output.charAt(k), 16);
            const tgt = probe.targetDigits[k];
            const state = probe.inBin[k] ? 'LOCK' : (Math.abs(digit - tgt) === 1 ? 'TRACK' : 'DRIFT');
            this.term.print(`  ${CHANNELS[k].padEnd(5)} ${pct.padStart(5)}%  bin ${String(digit).padStart(2)}  tgt ${String(tgt).padStart(2)}   ${state}`);
        }
        const locked = probe.inBin.filter((b: boolean): boolean => b).length;
        this.term.print(`output ${probe.output} · target ${this.lattice.target} · side-fumble ${probe.sideFumble} · ${locked}/4 locked`);
        if (diff && this.lastProbe !== null) {
            const deltas: string[] = [];
            for (let k = 0; k < CHANNELS.length; k++) {
                const d = (probe.activations[k] - this.lastProbe.activations[k]) * BINS;
                deltas.push(`${CHANNELS[k]} ${d >= 0 ? '+' : ''}${d.toFixed(1)}`);
            }
            this.term.print(`  Δ vs last probe (bins): ${deltas.join('  ')}`, 'dim');
        }
        this.lastProbe = probe;
        if (probe.folded) this.term.print('  all channels locked — `fold` when you are ready', 'ok');
        this.voice.speak(`output ${probe.output}. ${locked} of 4 channels locked.`);
    }

    /** FOLD: commit. Exact match or unfurl. */
    private doFold(): void {
        const probe = evaluate(this.lattice, this.dials);
        this.panel.setProbe(probe);
        this.lastProbe = probe;
        if (!probe.folded) {
            this.streak = 0;
            this.tremmies = Math.max(0, this.tremmies - 1);
            saveHighScore(STREAK_KEY, this.streak);
            saveHighScore(TREMMIES_KEY, this.tremmies);
            const misses: string[] = [];
            for (let k = 0; k < CHANNELS.length; k++) {
                if (!probe.inBin[k]) misses.push(`${CHANNELS[k]} ${probe.output.charAt(k)} (want ${this.lattice.target.charAt(k)})`);
            }
            this.term.print(`FOLD · output ${probe.output} · target ${this.lattice.target}`, 'warn');
            this.term.print(`  UNFURL — the lattice declines. ${misses.join(', ')}`, 'err');
            this.term.print('  streak reset · tremmies -1', 'dim');
            this.panel.flash(false);
            this.voice.speak('Unfurl. The lattice declines.');
            return;
        }
        this.panel.flash(true);
        if (this.mode === 'seeded') {
            this.tremmies += 3;
            saveHighScore(TREMMIES_KEY, this.tremmies);
            this.term.print(`FOLD · output ${probe.output} · target ${this.lattice.target}`, 'head');
            this.term.print('  PRACTICE FOLD CONFIRMED — seeded folds pay 3 tremmies and never touch the streak', 'ok');
            this.voice.speak('Practice fold confirmed.');
            return;
        }
        const today = dayKeyUTC(new Date());
        if (this.lastFoldDay === today) {
            this.term.print('FOLD · already folded today — the swarm remembers. `seed` starts a practice fold.', 'warn');
            this.voice.speak('Already folded today.');
            return;
        }
        const streakBefore = this.streak;
        this.streak = this.lastFoldDay === yesterdayKey() ? this.streak + 1 : 1;
        const bonus = 10 + 2 * Math.min(streakBefore, 10);
        this.tremmies += bonus;
        this.lastFoldDay = today;
        saveRaw(FOLD_DAY_KEY, today);
        saveHighScore(STREAK_KEY, this.streak);
        saveHighScore(TREMMIES_KEY, this.tremmies);
        this.term.print(`FOLD · output ${probe.output} · target ${this.lattice.target}`, 'head');
        this.term.print('  *** FOLD CONFIRMED — the swarm is pleased ***', 'ok');
        this.term.print(`  +${bonus} tremmies (base 10, streak bonus ${bonus - 10}) · streak ${this.streak}`, 'ok');
        this.voice.speak(`Fold confirmed. Plus ${bonus} tremmies. Streak ${this.streak}. The swarm is pleased.`);
    }

    /** RESET: dials to zero, diff baseline cleared. */
    private doReset(): void {
        for (let i = 0; i < this.dials.length; i++) this.dials[i] = 0;
        this.lastProbe = null;
        this.panel.setDials(this.dials);
        this.term.print('reset · dials 0,0,0,0 · diff baseline cleared', 'dim');
    }

    /** `dials`: the four settings. */
    private printDials(): void {
        const parts: string[] = [];
        for (let i = 0; i < DIALS.length; i++) parts.push(`${DIALS[i]} ${this.dials[i]}`);
        this.term.print(parts.join(' · '));
    }

    /** `sky`: the (simulated) swarm status. */
    private printSky(): void {
        const sky = swarmStatus(new Date());
        this.term.print(`sky · snapshot ${sky.snapshot} · simulated swarm (v1)`, 'head');
        this.term.print(`  peers ${sky.peers} · folds today ${sky.foldsToday} · restlessness ${sky.restlessness}% · echoes ${sky.echoes}`);
        this.term.print('  the live FAF/consensus swarm replaces this simulation in a later phase', 'dim');
    }

    /** `ground`: the local machine state. */
    private printGround(): void {
        const sky = swarmStatus(new Date());
        this.term.print(`ground · SVE-1 docking bay terminal · seed ${this.lattice.seedKey}`, 'head');
        this.term.print(`  snapshot pinned ${sky.snapshot} · dials ${this.dials.join(',')} · last output ${this.lastProbe === null ? '----' : this.lastProbe.output}`);
        this.term.print(`  target ${this.lattice.target} · tier APPRENTICE · preimages ${this.lattice.preimages} · basins ~4 detents`);
        this.term.print(`  tremmies ${this.tremmies} · streak ${this.streak} · last fold ${this.lastFoldDay === '' ? 'never' : this.lastFoldDay}`);
    }

    /** `net`: the coupling map measured so far. */
    private printNet(): void {
        this.term.print('net · measured coupling (bins moved per single-dial change, max observed)', 'head');
        this.term.print(`        ${CHANNELS.map((c: string): string => c.padEnd(6)).join('')}`);
        for (let i = 0; i < DIALS.length; i++) {
            const cells: string[] = [];
            for (let k = 0; k < CHANNELS.length; k++) {
                const v = this.coupling[i][k];
                cells.push(v === 0 ? '·      ' : `${v.toFixed(1)}   `.slice(0, 6));
            }
            this.term.print(`${DIALS[i].padEnd(8)}${cells.join('')}`);
        }
        this.term.print('  · = unmeasured. Change ONE dial between checks to fill a row in.', 'dim');
    }

    /** `seed <code>|daily`: switch folds. */
    private doSeed(args: string[]): void {
        const arg = args[0];
        if (arg === undefined) {
            this.term.print('usage: seed <4-12 letters/digits> | seed daily', 'err');
            return;
        }
        if (arg.toLowerCase() === 'daily') {
            this.startSession(null);
            this.term.print('back on the daily fold — same target as everyone else today', 'ok');
            this.printSession();
            return;
        }
        const code = arg.toLowerCase();
        if (!/^[a-z0-9]{4,12}$/.test(code)) {
            this.term.print('seed codes are 4-12 letters and digits', 'err');
            return;
        }
        if (isBlockedSeed(code)) {
            const fresh = randomCode();
            this.term.print('that code is reserved by the manual — rerouted to a fresh one', 'warn');
            this.startSession(fresh);
            this.printSession();
            return;
        }
        this.startSession(code);
        this.term.print(`seeded fold ${code} — practice mode, 3 tremmies a fold, streak untouched`, 'ok');
        this.printSession();
    }

    /** `voice on|off`. */
    private doVoice(args: string[]): void {
        const arg = (args[0] ?? '').toLowerCase();
        if (arg !== 'on' && arg !== 'off') {
            this.term.print('usage: voice on|off', 'err');
            return;
        }
        this.voice.setEnabled(arg === 'on');
        saveRaw(VOICE_KEY, arg);
        this.term.print(arg === 'on' ? 'voice on — the terminal now speaks its own lines' : 'voice off', 'dim');
        if (arg === 'on') this.voice.speak('Voice on.');
    }

    /** `help`: the manual. */
    private printHelp(): void {
        this.term.printAll([
            'ENCABULATOR EMULATOR — the manual (v0.1)',
            '',
            '  check [--diff]      probe the lattice; --diff shows deltas vs the last probe',
            '  fold                commit the current dials (exact match, or unfurl)',
            '  dials               show the four dial settings',
            '  deplen|girdle|wane|trim [+n|-n|n]   step or set a dial (bare name = +1)',
            '  set <dial> <n>      set a dial absolutely (0..15)',
            '  press <dial>        step a dial (same as pressing its chunky button)',
            '  reset               dials to zero (./reset.sh also works)',
            '  sky                 swarm status (simulated in v1)',
            '  ground              local machine state',
            '  net                 the coupling map you have measured so far',
            '  seed <code>|daily   switch to a seeded fold / back to the daily fold',
            '  voice on|off        the terminal\'s voice (off by default)',
            '  tremmies            your tremmie balance',
            '  clear               clear the terminal',
            '  about               what this machine is',
            '',
            'the puzzle: four dials drive four coupled needles. Park every needle in',
            'its amber target bin — the output digits must match the target exactly —',
            'then FOLD. Needles are monotone in their own dial, so tune one at a time',
            'and compensate for the cross-talk. `check --diff` is your worksheet.',
        ], '');
    }

    /** `about`: the lore and the honesty notes. */
    private printAbout(): void {
        this.term.printAll([
            'THE ENCABULATOR EMULATOR (E²)',
            '  The SVE-1 station orbits just outside the danger zone, 48 times a day.',
            '  Its encabulation lattice — prefabulated amulite baseplate, four',
            '  marzelvane rotors, the usual side-fumble suppressors — drifts as the',
            '  swarm feeds it, and the docking technicians\' union maintains that the',
            '  only honest way to know a machine is to probe it. This terminal is',
            '  the probe.',
            '',
            '  v0.1 notes: the sky is a deterministic simulation; the voice is the',
            '  browser\'s speech synthesis (SAM is a deliberate licensing decision,',
            '  see voice.ts); the same lattice engine will one day gate the firmware',
            '  of the physical machine. Code GPL-3.0-or-later. No accounts, no ads,',
            '  no blockchain — tremmies are a plain counter and always will be.',
        ], '');
    }
}

/** Boots the game; any boot failure lands in the shell's fatal panel. */
function boot(): void {
    const root = document.getElementById('encb');
    if (root === null) throw new Error('encabulator: #encb missing from the page fragment');
    new Game(root);
    window.gameLoaded = true;
}

try {
    boot();
} catch (e) {
    fatal(errorMessage(e));
}

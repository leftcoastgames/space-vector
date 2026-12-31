# Encabulator Emulator (E²)

A docking-bay terminal for the SVE-1 station: a tiny neural lattice — the
machine's weights are the day's secret, its needles are the instruments, and
the daily fold is the puzzle. Pure DOM/CSS skeuomorphism plus a terminal; no
Phaser (the shell still loads the local copy because every game page does),
no canvas, no backend.

## The puzzle

Four dials (DEPLEN, GIRDLE, WANE, TRIM — 16 detents each) drive four coupled
needle meters (GRAM, TREM, FAF, EIGN). Each needle's digit must land in its
amber target bin, and the four digits together must exactly equal the day's
target string. Then `fold`.

- **The machine is known, the day is secret.** The lattice's grammar (4 hidden
  units named in the manual, amulite squashes, monotone needles) is fixed and
  documented in `lattice.ts`; the weights derive from the UTC day seed (or a
  shareable seed code). Nothing about the machine needs re-learning tomorrow —
  only the day's alignment does.
- **Diagonal dominance is a build invariant.** Each needle is a monotone
  function of its own dial, so coordinate descent converges: tune one needle at
  a time, compensate for cross-talk. The proof and its numeric check live in
  `tools/encabtest.mjs`.
- **Difficulty = basin width.** The own-gains are sized so a full dial sweep
  moves a needle about four bins, making preimage basins ~4 detents wide. The
  target search enumerates the whole input space and picks the day's target by
  preimage count (>= 64) and basin centering (>= 0.18 bin from any edge), so
  the day is always solvable and never edge-flippy.

## Commands

```
check [--diff]      probe the lattice (--diff: deltas vs the last probe)
fold                commit (exact match, or unfurl: streak reset, -1 tremmie)
dials               the four settings
deplen|girdle|wane|trim [+n|-n|n]   step or set a dial (bare name = +1)
set <dial> <n>      absolute set (0..15)
press <dial>        step a dial (the chunky button's twin)
reset / ./reset.sh  dials to zero
sky                 swarm status (simulated in v1)
ground              local machine state
net                 the coupling map measured so far
seed <code>|daily   seeded practice fold / back to the daily fold
voice on|off        the terminal's voice (off by default)
tremmies, help, about, clear
```

Every button is a command and every command is a button. `check --diff` is the
cryptanalyst's worksheet: change one dial, check, read which needles moved and
how far — that fills in `net`'s coupling map.

## What ships in v0.1 (and what deliberately doesn't)

- **Apprentice tier only** — 4 dials × 16 detents, 4 hex target digits.
  Journeyman (6 octal channels, wider dials) and Cryptographer (mixed bases,
  uniqueness-verified targets) are designed but not built.
- **Simulated swarm.** The sky readout is deterministic from the UTC minute —
  every player sees the same sky, honestly labeled as a simulation. The real
  FAF/eigenstate swarm replaces `swarm.ts` without touching the commands.
- **No SAM voice.** `sam-js` is abandonware under no open license; vendoring it
  into a GPL-3.0 tree is a deliberate decision for later, not a build accident.
  `voice.ts` is the seam: a `speechSynthesis` adapter with the same interface,
  opt-in (a screen reader is a speech channel too).
- **No backend, no accounts, no ledger.** Tremmies are a plain localStorage
  counter. Streaks reset on an unfurl. Seeded folds pay 3 tremmies and never
  touch the streak.

## Development

```sh
npm ci && npm run build          # stages deploy/encabulator/ (rendered page)
node tools/build.mjs --games games/encabulator   # just this game
npm run encab:test               # lattice conformance (golden vectors)
npm run typecheck && npm run audit
./serve.sh                       # http://localhost:8000/encabulator/
```

The same engine module gates the future hardware firmware: `lattice.ts` is
pure (`buildLattice`, `evaluate`), and `tools/encabtest.mjs` is the contract a
firmware port must pass.

## License

Code GPL-3.0-or-later (repo `LICENSE`). Self-made art and text CC-BY-SA-4.0
(`LICENSE.ASSETS`). The encabulator is a engineering-horror tradition (Quick
1944, Rockwell/Haggart 1977) — the jargon is affectionate pastiche.

The terminal's future flavor voice vendors in at `vendor/technobabble/`: the
deterministic technobabble generator (v0.2.0, GPL-3.0-or-later, unwired) —
same-seed-same-text, so a puzzle day can pin its babble.

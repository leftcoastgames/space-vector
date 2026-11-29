# What differs from the JavaScript version

This is the complete list of places where the compiled JavaScript is not
syntactically identical to the original. It was produced mechanically:
`emit_check.mjs` (see `porting_scripts/` next to this tree) parses the
original file and the compiled file with the TypeScript parser and compares
the statements token by token. Every file not named below compiles to the
same statements as the original.

## Shared by all six games

- **Dead `const game` binding removed.** Each entry file ended with
  `const game = new Phaser.Game(config);` and never read the binding. The
  call is unchanged, so the game still starts the same way.
- **Unused parameters are prefixed with an underscore** (`_dt`, `_data`,
  `_v`, `_sx`, ...). The compiler's `noUnusedParameters` accepts them under
  that name; the argument is still passed and still ignored.
- **Unused locals.** A local that is never read is removed when its
  initializer is a literal or plain arithmetic (`SKID_Y`, `apexFuel`, `len`
  in regolith, `RAY_AXES` in platinumbelt, `BAFFLE_SCALE` and `PYLON_SCALE`
  in hivestrike, a `ry` and a `g` in perilune). When the initializer has a
  side effect the statement stays and `void name;` follows it
  (`void cam; void dz; void miss; void fade; void n;` in hivestrike,
  `void c; void s;` and `void depth;` in regolith, `void mx; void my;` and
  `void touchedShipCell;` in platinumbelt).
- **Unused import specifiers are dropped, never the module edge.** The
  import statement stays so the module still loads and runs its top-level
  code (`makePgmMote`, `PING`, `perfTime`, `ROCK_RGB` in platinumbelt,
  `regolithDepthAt`, `MAT` in regolith, `clipProjectEdge` in hivestrike).
- **Narrowing required by the Phaser declarations, reading the same value:**
  `soundContext(scene)` (phix, pointdefense, regolith, perilune) returns the
  WebAudio manager's `context`; `addKeys()` helpers (perilune, hivestrike)
  or one inline cast (platinumbelt, regolith) turn the `object` that
  `KeyboardPlugin.addKeys()` is declared to return into `Key` records;
  `fillPoints` / `strokePoints` get `as Phaser.Math.Vector2[]`.
- **`String(n)`** around numbers written to `localStorage`.
- **`catch` parameters** are narrowed (`instanceof Error` or a cast) before
  `.message` is read.

## phix

- `SoundManager.updateRumble()` also returns early when `subBass` is
  missing. Every state that passed the old gain/filter check has it.

## pointdefense

- The unused constant `EMPTY` is gone; parameters that were never read carry
  the underscore prefix.

## platinumbelt

- `drawShip()` no longer takes the unused `time` argument; its one call site
  was updated.
- `_ok()` returns a boolean instead of `null` or an object. Every caller
  only negates the result, so the same branches run.
- The solver loop uses `if (!inside || !cur) continue;`. `inside` and `cur`
  are set and reset together, so the added half is already implied.
- `perf.ts` declares `perfTime` as an overload signature plus a
  non-generic implementation: the audit tool does not recognise a generic
  signature.

## perilune

- `localStorage` numbers are read as `parseFloat(localStorage.getItem(k) || '')`.
- `Graphics.fillTriangle` is called with its six arguments; Phaser ignores
  the two extra ones the original passed.
- The module exports its scene with `export type` where only the type is
  needed, to keep the import cycle type-only.

## regolith

- The first of two identical `settled()` methods is removed. JavaScript
  already used only the second one.

## hivestrike

- The module-level `_fps` variable and its only write are removed; it was
  never read (the readout uses `this._fps`, see below).
- `worldEdge()` takes the `alpha` it ignores as an optional parameter.

## Latent bugs that were kept, not fixed

The port keeps the behaviour of the original, including these. Each is a
candidate for a real fix in a later change, once you decide what the game
should do.

- **hivestrike:** `this._fps` is never assigned, so the FPS readout stays
  at 0; `invuln` is drained twice per frame; the gate loop draws hazards;
  `_renderModel` ignores `fadeMul` and `worldEdge` ignores `alpha`;
  `laser()` is never called; `if (scene.drones || scene.towers)` is always
  truthy.
- **perilune:** the beam cone ignores its fourth corner; `flock`,
  `rescueFall` and `prevLos` are dereferenced without a guard;
  `Lander.dead` is never true; `CAPTOR_ENABLED = false` turns the escort
  mechanic off.
- **pointdefense:** the `target.rect` else-branches are unreachable;
  `count === 1` is never true; the dotted-trail branch produces NaN;
  `startSand` is write-only.
- **regolith:** `playSFX` after `destroy()` would throw; the `'ping'` and
  `'reveal'` priorities are missing from the priority table; `this.h` is
  never set, so `depth` is NaN; `fx.js` compares against a `'LANDED'` state
  that is never assigned.
- **platinumbelt:** the dust wrappers `{ grain: d }` carry no `x`/`y`/`vx`/
  `vy`, so their grains become NaN; the debug path of `fireBullet` throws
  on the title screen.

## Tooling that still writes JavaScript

`tools/vecgen.mjs` writes `deploy/lunarpatrol/bodyshape.js` — the compiled
output of `perilune/bodyshape.ts`, whose typed copy is the source of truth.
It is harmless: the file it writes is the same as what `npm run build`
emits, and the next build overwrites it. `tools/apicompat.mjs` scans the
staged `.js` files in `deploy/` and is unaffected.

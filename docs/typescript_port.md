# TypeScript port

The six games are written in TypeScript (strict mode) and compiled with
`tsc` to the same plain ES modules they were before the port. Nothing about
the runtime changed: every game folder still loads Phaser from its local
UMD bundle through the global `Phaser`, `index.html` files are untouched,
and `serve.sh`, `deploy.sh` and the dev-kit harnesses keep working on the
compiled files.

## Layout and build

```
space_vector/
  package.json            TypeScript + Phaser typings, build/typecheck/audit scripts
  tsconfig.base.json      shared compiler options (commented)
  <game>/tsconfig.json    extends the base, compiles <game>/*.ts -> deploy/<remote>/
  <game>/*.ts             the sources (one .ts per original .js, same base name)
  <game>/page.d.ts        shape of the window.* bridge defined in index.html
  deploy/<remote>/        BUILD OUTPUT, git-ignored — the exact mirror of
                          server:~/opt/web/<remote>/ that deploy.sh rsyncs
                          (tools/build.mjs compiles and copies the assets;
                          perilune ships as lunarpatrol, see tools/games.mjs)
```

```sh
npm ci            # install devDependencies (typescript 7.0.2, phaser 4.2.1)
npm run build     # tools/build.mjs: tsc -p per game + assets -> deploy/<remote>/
npm run typecheck # the same compile without writing files
npm run audit     # strict-annotation rules (tools/tsaudit.mjs), see below
```

There is deliberately no bundler. Each game is its own `tsc -p <game>` project
(`rootDir: src`, `outDir: .`), so module specifiers (`./enemies.js`), import
order and the file set are exactly what the browser loaded before.

Why one project per game instead of one root `tsconfig.json`: the games are
independent programs that happen to sit side by side. They define different
`window.updateStats(...)` overloads, and `Window` interface declarations merge
globally inside one program, so a single program could not give each game the
right signature.

`phaser` is a devDependency only for its official type declarations
(`phaser@4.2.1` is the version of the bundled `phaser4.min.js`). It is never
imported at runtime.

## What "strict annotations" means here

The compiler options are in `tsconfig.base.json` (`strict` plus
`noImplicitOverride`, `noImplicitReturns`, `noUnusedLocals`,
`noUnusedParameters`, `noFallthroughCasesInSwitch`,
`exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `noEmitOnError`). On top
of that, `npm run audit` enforces:

1. **No `any`, no `enum`, no suppression comments.** A value whose type the
   compiler cannot know (e.g. the result of `JSON.parse`) gets a named
   interface. State machines use string-literal unions, which compile to
   nothing and keep the original string comparisons.
2. **Every function, method, getter/setter and block-bodied arrow function
   has an explicit return type** (`(): void => { … }` included).
   Expression-bodied arrows are exempt. Parameters are annotated unless a
   library API supplies the contextual type (the compiler rejects the rest
   under `noImplicitAny`).
3. **Every `!` and every `as T` carries a reason comment** on its line or the
   line above, and the audit counts them. They are deliberate and counted (92 `!` and 74 `as` in the final tree): `!` only
   where an invariant makes `undefined` impossible (`keyboard` exists unless
   the game config disables input; a stack is non-empty inside its
   `while (stack.length)` loop), `as` only where a library type is weaker than
   the documented API (`addKeys()` returns `object`).

Two style rules make rule 2 checkable with a token scan: object types are
always named (`interface Vec { x: number; y: number }`), never written
inline as the return type of a function type, and a single-parameter arrow
with a block body always has parentheses.

`noUncheckedIndexedAccess` is **not** enabled: the games index arrays inside
bounded loops everywhere (81 findings in phix alone, all loop counters), so
it would only add noise. Real lookups whose result can be absent are typed
`T | undefined` by hand.

`skipLibCheck` is on because `phaser.d.ts` itself contains two errors (a
misplaced `this` type and one incompatible override in the WebGL submitter
nodes). Everything in this repository is still fully checked.

## Porting conventions

The goal was a port, not a rewrite: statements, their order, arithmetic and
the module graph are those of the JavaScript version. The compiled output was
diffed syntax-tree against the original files; the remaining differences are
listed at the end of this document.

**Class fields are declared, not initialized.** The originals declare no
class fields at all — every property is assigned in a constructor or a scene
method — so every field is written `declare field: T;`. `declare` emits
nothing, so the compiled class has no field initializers: property creation
order and key sets stay identical (`Object.keys`, `in`, JSON output of game
objects used by the dev-kit harnesses). `useDefineForClassFields` is off for
the same reason: a field that lost its `declare` by mistake would then emit
nothing instead of an own property set to `undefined`.

**Nullability follows the code.** A field the code assigns `null` to is
`T | null`, and the existing guards narrow it. A field that is only created
later (in `create()`, or by a lazy constructor path) and is never reset to
`null` is declared non-null with a comment stating the invariant; the
compiler does not check `declare` fields for definite assignment, so the
comment is the contract.

**Overrides.** Phaser's `Scene` typings declare only `update(time, delta)`
of the lifecycle methods, so `update` is `override update(time: number,
delta: number): void`, while `preload()`/`create()` carry no `override`
keyword (the compiler rejects it: they are not in the base type).

**Type-only imports.** Circular imports (enemies need the scene type, the
scene imports the enemy classes) use `import type { XScene } from './x.js'`
in one direction and `export type { XScene };` in the scene file. Both are
erased, so the runtime module graph is unchanged (`verbatimModuleSyntax`
guarantees that an import written as a value import is emitted as one).

**`window` bridge.** The inline `<script>` in each `index.html` defines
`gameLoaded`, `updateStats(...)`, `showFatalError(...)` and friends. Their
shapes are declared in `<game>/page.d.ts`; `index.html` stays the
runtime definition. Globals the game itself assigns for debugging
(`window.__rg`, `window.lpScene`, …) are declared there too.

**Data shapes.** Anonymous object literals that are stored, passed around or
returned get a named interface; object-literal modules keep their shape and
get one interface for the whole object (`const TerritoryManager:
TerritoryManagerApi = { … }`), so the member functions are contextually
typed without changing the runtime object.

**Bugs stay bugs.** A port is not the place to change game behavior: a
latent bug is kept exactly as it was and listed in `typescript_port_changes.md`.

### Phaser 4.2.1 typings: what the declarations do not give you

| Original | Typed form | Why |
|---|---|---|
| `scene.sound.context` | `soundContext(scene)` helper: `'context' in sound ? sound.context : undefined` | `scene.sound` is a union of three sound managers; only Web Audio has a context |
| `this.input.keyboard.createCursorKeys()` | `this.input.keyboard!.createCursorKeys()` | `keyboard` is `KeyboardPlugin \| null` |
| `K.addKeys('W,A,S,D,…')` | `addKeys(K, 'W,A,S,D,…')` helper (perilune, hivestrike) or one inline cast to `Record<string, Phaser.Input.Keyboard.Key>` (platinumbelt, regolith) | the declaration returns `object` |
| `catch (err) { … err.message }` | `(err as Error).message` | `err` is `unknown`; the throw sites only throw `Error`s |
| `localStorage.setItem(k, n)` | `localStorage.setItem(k, String(n))` | the API takes a string; `String(n)` is what the browser did with the number |
| `const config = {…}` | `const config: Phaser.Types.Core.GameConfig = {…}` | same object, now checked against Phaser's own type |
| `const game = new Phaser.Game(config)` | `new Phaser.Game(config)` | the binding was never read (all six entry files); `noUnusedLocals` |

## Verification

Three checks were run on the finished tree, and all pass:

- `npm run typecheck` — the compiler, strict, for all six games.
- `npm run audit` — the rules above (`tools/tsaudit.mjs`, zero dependencies):
  58 files, 896 functions, methods and arrows with a body, 0 without an
  explicit return type, 92 non-null assertions and 74 type assertions (each
  with its reason comment), 0 `any`.
- The dev-kit harnesses under `tools/` (16 entries from
  `platinumbelt-devkit` and `regolith-devkit`, imported in Node) and
  `tools/smoke.mjs`, which loads every game for 12 s in headless Chromium.
  They were run against the original JavaScript first and again against the
  compiled TypeScript: all 16 harness entries and the smoke test pass in
  both runs. Thirteen logs are identical apart from wall-clock lines and the
  smoke table is identical apart from its label. `pb-simtrace` reports the
  same digest (`SIMTRACE: IDENTICAL`, SHA `703753d9a3b002ff`) and differs
  only in the millisecond timings. `pb-frag` (dust-grain count 151 against
  153) and `pb-seam` (last digit of one bounce velocity) are not
  deterministic and varied the same way in a second run of the original.

`emit_check.mjs` compared the statements of every compiled file with the
original; its output is the list in `typescript_port_changes.md`. The
comparison scripts (`build_port.sh`, `emit_check.mjs`, `audit_crosscheck.mjs`,
`run_harnesses.sh`, `final_verify.sh`) were one-off tools that lived beside the
working copy while the port was made and were not kept; everything they
checked is re-runnable in this repo (`npm run typecheck`, `npm run audit`,
`tools/smoke.mjs`, the dev-kit harnesses).

## Differences from the JavaScript version

The complete list, per game, is in `typescript_port_changes.md` next to this
file; the items below are the ones shared by all six games. Everything listed
there is intentional and was reviewed, and every other function compiles to the
same statements as the original.

- **Dead bindings removed.** `const game = new Phaser.Game(config)` in the
  six entry files (never referenced).
- **Guards extended where the code relied on a caller invariant.** For
  example `SoundManager.updateRumble()` in phix returns early unless
  `subBass` exists as well as the gain/filter nodes it checked before. In
  every reachable state the extra condition is already implied by the old
  ones, so behavior is unchanged.
- **`soundContext()` helper** (phix, pointdefense, regolith, perilune): reads
  the same property through a narrowing that the union type needs.
- **`String(n)` around numbers stored in `localStorage`.**

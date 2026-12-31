# dev_log.md — SPACE_VECTOR

Append-only. Dated entries: what changed and why — evidence, not law.

## 2026-12-15 — the standards adoption

- Adopted the LCG standards: `AGENTS.md`/`.clinerules` symlinks, GPL +
  CC-BY-SA licensing, CI (typecheck + build + the leak gate), the docs/
  memory set, and the identity sweep (`corey`, `leftcoastgames`).
- The games moved to `games/<name>/` (the monorepo layout law): games.mjs
  dir fields, the per-game tsconfigs (extends/outDir depth), the hardcoded
  tool lists (apicompat, smoke, tsaudit), and the `sv-core.ts` symlinks
  (now `../../shared/`) all re-pointed; verified by `npm run typecheck`
  and `npm run build`.

## 2026-12-31 — technobabble v0.2.0 vendors in (unwired)

- The deterministic technobabble text generator (a z.ai workspace
  build, received as `technobabble-v0.2.0.zip`) lands as
  `games/encabulator/vendor/technobabble/` — seeded arithmetic, two
  engines (markov corpus mashups + grammar templates), flavors from
  encabulator canon through Star Trek and retrotech, sentence /
  paragraph / datasheet modes. Byte-identical output on any platform
  (FNV-1a seed into mulberry32); the package's own determinism
  battery passes in place.
- The drop is curated: the raw `research/` sources (mined third-party
  transcripts and scrapes) stay out of the public tree; the sourcing
  stays documented in the bundled `ATTRIBUTION.md`. The regenerable
  91 KB preview page stays out too.
- Licensing folds into the fleet: the zip's `MIT` field was the
  generating agent's default, and nothing forces it (zero runtime
  dependencies; typescript/esbuild/@types are build tooling only) —
  the package now carries the repo's GPL-3.0-or-later LICENSE and the
  matching `license` field.
- Unwired by design: nothing in the emulator consumes the generator
  yet. The integration design (which module draws the seeds, which
  engine, the terminal's flavor voice) is the next step.
- typecheck (nine configs), tsaudit, and the build stay green with
  the drop present: the vendor tree sits outside every gate's scope
  (the package's own test is the smoke).


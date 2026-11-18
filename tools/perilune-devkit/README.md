# PeriLune dev kit (archived iteration artifacts)

Everything here is historical output from the PeriLune development
sessions — the game shipped as "Lunar Patrol" during these builds
(B2–B26, art swap → suspension → terrain ramps → weapons →
ProNav missiles → enemy overhaul → 1-hit-kill ship candidate).
Nothing in this folder is imported or executed by the game or the deploy.

- `results/` — 68 `smoke.mjs` verdict JSONs, one per iteration label
  (`lp-art*`, `lp-b2..b26*`, `soak*`, `chase*`, plus the ramp/susp tuning
  series). The final ship verdict lives in `tools/last-smoke-lp-b26b.json`.
- `shots/` — the matching per-iteration screenshots.

Smoke verdicts are the only history this repo keeps for LP (no git):
if you ever need to know what changed in a batch, diff the label's JSON
against the previous label's.

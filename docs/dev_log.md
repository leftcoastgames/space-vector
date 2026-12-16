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

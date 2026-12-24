# dev_log.md — SPACE_VECTOR

Append-only. Dated entries: what changed and why — evidence, not law.

## 2026-12-24 — the gates hand-roll (#11 + #12)

- **The map gate (#12) is on.** `tools/projectmap.mjs` — the TS-aware
  §2 auditor and map generator over the monorepo roots (the GAMES table
  + `shared/`, symlinks skipped, class members at 2–8 space indents).
  The §2 restyle it demanded: all 66 `.ts` modules now carry the 3-line
  `/** name · Produces · Consumes */` header and a one-liner above every
  function/class/method (multi-line docs collapsed, `//` prose above
  declarations converted; folder-by-folder, typecheck green after each).
  `docs/PROJECT_MAP.md` is generated and checked by `npm run map`
  (`--check` in check). The mapper is adapted from the canonical
  standards generators — merge-back upstream is a ROADMAP Later note.
- **The a11y gate (#11) is on.** `tools/a11ygate.mjs` reuses webcheck's
  proven pattern (serve `deploy/` via hub-devkit/serve.mjs, CSP-safe
  boot wait) and gates axe-core absolutely: zero serious/critical
  violations, viewport zoom never locked, every page booted — hub, list
  and the six games, desktop profile. `npm run a11y`, wired into check
  after `build`. First run: 9/9 pages, 0 violations.
- `check` is now: typecheck → audit → map → build → a11y. CI provisions
  the a11y deps (`npm ci --prefix tools`, `playwright install
  chromium`) for the self-hosted runner.
- Tracker close-outs: #7 closed completed (release.yml landed via PRs
  #16–18, decision recorded 2026-12-19); #8 closed duplicate of #6.

## 2026-12-15 — the standards adoption

- Adopted the LCG standards: `AGENTS.md`/`.clinerules` symlinks, GPL +
  CC-BY-SA licensing, CI (typecheck + build + the leak gate), the docs/
  memory set, and the identity sweep (`corey`, `leftcoastgames`).
- The games moved to `games/<name>/` (the monorepo layout law): games.mjs
  dir fields, the per-game tsconfigs (extends/outDir depth), the hardcoded
  tool lists (apicompat, smoke, tsaudit), and the `sv-core.ts` symlinks
  (now `../../shared/`) all re-pointed; verified by `npm run typecheck`
  and `npm run build`.

- **2026-12-19 — the release path** (#23): option A landed. `release.yml`
  (tag-triggered) gates the tagged tree, stages `deploy/`, and
  `tools/release_ship.mjs` mirrors it into the live web root — 8 remotes
  (7 games + site), rsync semantics via the runner's `/srv/web` bind
  mount; Cloudflare purge + URL verification follow. `deploy.sh` is now
  the manual override. Secrets `CF_API_TOKEN`/`CF_ZONE_ID` set on the
  repo. Ship tool proven on a fake root (137 copies, stale removal,
  dotfiles preserved) before landing.

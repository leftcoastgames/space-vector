# dev_log.md — SPACE_VECTOR

Append-only. Dated entries: what changed and why — evidence, not law.

## 2026-12-24 — v1.1.0, the gates complete + the source loop (#44)

- **Every gate family is ON.** credits (#13 — the ledger names the Opus
  re-encode beside the MP3; the vendored attribution checker refreshed
  from standards) and tests (#15 — stdtest rides the tools package,
  pb:simtrace runs after the build) join map/comments/a11y. The manifest
  reads five `on`s; the stubs are gone.
- **The CI-safety fixes the stubs were hiding**: the hub's short-dir
  route aliases 404ed every non-phix game on local servers (remoteOf
  now takes both dir shapes — the hub overlay works again), the
  standardization harness wedged its GPU process across sequential
  boots (a fresh browser + context per case), a killed run orphaned the
  devserver (exit hooks in stdtest and a11ygate), and boot failures now
  dump the fatal text instead of a bare timeout.
- **The universal comment-law audit (#25)**: 157 findings across 50
  tracked scripts cleared — every module wears the 3-line header, every
  function its one-liner, deploy.sh's prose runs collapsed. Enforcement
  stays with the conformance job.
- **The source loop (#22)**: the embed contract v7.2 — `data-sv-source`
  puts a SRC row in every pause menu (rendered pages via the ONE table,
  the hub via its own declaration), the hub's ESC menu links the
  profile, and the repo homepage points back at the arcade. a11ygate
  asserts the row on every page.
- **Tag**: v1.1.0 on main; release.yml gates, builds, ships, purges and
  verifies.

## 2026-12-24 — v1.0.0, the arcade's contract release (#38)

- **The declaration:** the arcade is this repo's product — `class:
  shipped game` now says so (#23, the mode line dropped). SemVer's own
  1.0.0 test is met: the game is live in production and the hub–game
  contract (`sv-embed.js` v7.1 + `svAnnounce`) is defined and
  CI-enforced (the build stamps it byte-identical into every deploy;
  a11ygate asserts its invariants). Feature completeness is not a
  semver input — cabinets keep landing in minors.
- **The ruling:** the future unified SPACE_VECTOR is a separate
  product with its own version line (own repo when it needs its own
  release cadence; a subfolder here would make it a cabinet sharing
  this tag). Breaking the hub–game contract or player saves
  (localStorage high scores) now costs a major bump.
- **What ships in v1.0.0** (everything since v0.9.0 — 26 commits): the
  map gate (#12), the axe-core a11y gate (#11), the screen-reader
  tiers (#27/#28), and the CI/release provisioning fixes. The tag is
  the version of record (no manifest version field); `release.yml`
  owns the release: tag → gate → build → ship → purge → verify.

## 2026-12-24 — the screen-reader tiers (#27 + #28)

- **Tier 1, the silence fixes:** `#fatal` is `role="alert"` (the shell
  and the hub), the load flip announces "<title> loaded", and every
  `[data-sv-root]` canvas is named (`role="img"` + a label from
  `data-sv-canvas-label` or the title). The hub's fast-travel rows are
  real `<button>`s now (`aria-current` on the selection), and the
  station dialog takes focus on open and returns it on close.
- **Tier 2, the announcer contract:** `window.svAnnounce(msg,
  assertive?)` in `sv-embed.js` — polite + assertive live regions,
  lazily created, clear-then-set retrigger. All seven scenes announce
  state transitions only (starts, clears, deaths, game overs, the
  regolith landing/drill verbs, the hub's menu/autopilot/dock/toasts).
  Never per-frame or per-score chatter — the HUD stays readable on
  demand.
- **The gate grew teeth:** a11ygate asserts per playable page —
  `svAnnounce` is a function, the canvas is named, an `[aria-live]`
  region exists, `#fatal[role="alert"]` is present, and the hub's menu
  rows are buttons. Regressions are gate failures, no baseline.
- Issues: #28 (Tier 1) + #27 (Tier 2) closed by this branch; #29–#35
  opened as the per-game Tier 3 blind-playability design issues
  (`accessibility` + `future`).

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

# instructions.md — Agent Rules for space-vector

class: shipped game

gates: tests on, map on, comments on, a11y on, credits on

The universal law lives in `AGENTS.md` (the shared standards file this repo
symlinks): boot order, comment law, the gate, the deploy ritual, secret
law, memory duty, working agreements. This file adds the arcade's
specifics. SPACE_VECTOR **is** the arcade: live at the public URLs,
shipped, and under active development — the annotated tag is the version
of record.

## Canon

- `docs/space-vector-design-doc.md` — the design bible (the future unified
  SPACE_VECTOR built from these cabinets).
- `docs/website-setup.md` — the server/deploy contract (nginx, Cloudflare,
  the home-lab topology).
- `README.md` — the games table and the conventions (the rendered page
  shell, the `sv-core.ts` symlink law).

## The check verb

```sh
npm run check       # typecheck every game + shared, the audit, the map,
                    # the credits ledger, the build, the platinumbelt
                    # simtrace baseline + the hub standardization harness
                    # (the tests), then the a11y gate
```

CI runs the same verb; `./deploy.sh --dry-run <target>` is the deploy
rehearsal (targets in `deploy.local.json` /
`~/projects/shared/deploy.local.json`).

## The release path

**Tagged releases ship themselves** (ruled 2026-12-19): pushing an
annotated `vX.Y.Z` tag runs `.github/workflows/release.yml` — the gate
re-runs on the tagged tree, `tools/release_ship.mjs` mirrors `deploy/`
into the live web root (`/srv/web` on the repo's own runner; the compose
bind mount of `~/opt/web` — nginx serves it, so the copy IS the deploy),
the Cloudflare edge purges, and every public URL is verified. The tag is
the release atom; a plain main merge never deploys. `deploy.sh` remains
the manual override (rollbacks, new-game container creation).

## Repo-specific laws

- `games/<name>/` is the ONE table's source of truth
  (`tools/games.mjs`); a new game is one row + one folder.
- Each game folder symlinks `shared/sv-core.ts` — one source, no drift.
- Everything ships offline: local `phaser4.min.js`, no CDNs.

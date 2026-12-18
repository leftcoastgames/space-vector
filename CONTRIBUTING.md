# Contributing to space-vector

The fleet contributor guide lives in the standards repo and applies here
unchanged:
[standards/templates/CONTRIBUTING.md](https://github.com/leftcoastgames/standards/blob/main/templates/CONTRIBUTING.md).

Short version: space-vector sits in **archive mode** — read-only plus
housekeeping; changes need the human's go. Read
`docs/instructions.md` first, ride a feature branch, keep
`npm run check` green, use conventional commits, no secrets.

Repo specifics:

- **Stack**: TypeScript + Phaser 4 multi-game monorepo
  (`games/<name>/` per game, `shared/sv-core.ts` symlinked, everything
  ships offline).
- **The gate**: `npm run check` — typecheck across every game + shared,
  the audit, and the full `deploy/` staging build.
- **Deploy**: the sanctioned multi-target shape — `deploy.sh` (games,
  site, hub) sources `standards/deploy/deploy-lib.sh`; targets in
  git-ignored config.
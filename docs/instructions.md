# instructions.md — Agent Rules for space-vector

**mode: archive**

class: game

The universal law lives in `AGENTS.md` (the shared standards file this repo
symlinks): boot order, comment law, the gate, the deploy ritual, secret
law, memory duty, working agreements. This file adds the arcade's
specifics. SPACE_VECTOR sits in the inactive lane — mode `archive` —
read-only plus housekeeping until the human revives it.

## Canon

- `docs/SPACE_VECTOR_design_doc.md` — the design bible (the future unified
  SPACE_VECTOR built from these cabinets).
- `docs/website_setup.md` — the server/deploy contract (nginx, Cloudflare,
  the home-lab topology).
- `README.md` — the games table and the conventions (the rendered page
  shell, the `sv-core.ts` symlink law).

## The check verb

```sh
npm ci
npm run typecheck   # tsc across every game + shared
npm run build       # stages deploy/ — the exact mirror of server:~/opt/web/
```

CI runs typecheck + build; `./deploy.sh --dry-run <target>` is the deploy
rehearsal (targets in `deploy.local.json` / `~/projects/shared/deploy.local.json`).

## Repo-specific laws

- `games/<name>/` is the ONE table's source of truth
  (`tools/games.mjs`); a new game is one row + one folder.
- Each game folder symlinks `shared/sv-core.ts` — one source, no drift.
- Everything ships offline: local `phaser4.min.js`, no CDNs.

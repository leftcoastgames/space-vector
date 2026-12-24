# decisions.md — SPACE_VECTOR

Rulings with dates and the why. Append-only; supersessions noted inline.

| Date | Decision | Why |
|:---|:---|:---|
| 2026-12-15 | Adopt the shared LCG standards; restructure to `games/<name>/` | one law across every repo; the monorepo layout law with no exceptions |
| 2026-12-19 | CI-driven releases: an annotated `vX.Y.Z` tag ships `deploy/` to the live web root via `release.yml` + `tools/release_ship.mjs` (`/srv/web` bind mount on the repo's runner); `deploy.sh` demoted to the manual override/rollback path | c16 ruled releases CI-driven; the runner lives on the serving host, so the copy IS the deploy — no ssh, no keys, no new identity |
| 2026-12-24 | v1.0.0: the arcade is this repo's product; the hub–game contract (`sv-embed.js` v7.1 + `svAnnounce`) is declared stable — breaking it or player saves costs a major bump; the unified game is a separate product with its own version line | the game is live in production with a CI-enforced contract — semver's own 1.0.0 test; staying at 0.x under-claims stability |

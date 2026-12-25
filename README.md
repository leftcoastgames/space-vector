# space-vector

Development home for the free web arcade — and the future unified
SPACE_VECTOR, a single game built from these arcade cabinets
(see `docs/space-vector-design-doc.md` for the design bible).

**Play:** <https://dunaway.io> — the SOLAR SYSTEM hub links every cabinet.

![The SOLAR SYSTEM hub, where every cabinet is one dock away](docs/assets/hero.png)

[![Documentation Status](https://readthedocs.org/projects/space-vector/badge/?version=latest)](https://space-vector.readthedocs.io/en/latest/)

Status: shipped · the live arcade — v1.0.0 declares the hub–game contract stable

## The games

| Folder | Game | Local (after `./serve.sh`) | Public |
|---|---|---|---|
| `games/phix/` | Phix | http://localhost:8000/phix/ | https://phix.dunaway.io |
| `games/pointdefense/` | Point Defense | http://localhost:8000/pointdefense/ | https://pdef.dunaway.io |
| `games/perilune/` | PeriLune | http://localhost:8000/lunarpatrol/ (ships as `lunarpatrol`) | https://lunp.dunaway.io (live, unlisted) |
| `games/platinumbelt/` | Platinum Belt | http://localhost:8000/platinumbelt/ | https://cola.dunaway.io (live, unlisted) |
| `games/regolith/` | Regolith | http://localhost:8000/regolith/ | https://rego.dunaway.io (live, unlisted) |
| `games/hivestrike/` | Hive Strike | http://localhost:8000/hivestrike/ | https://hist.dunaway.io (live, unlisted) |
| `site/` | Landing page | http://localhost:8000/ | https://dunaway.io |
| `games/hub/` | **SOLAR SYSTEM — the hub** | http://localhost:8000/hub/ | https://dunaway.io (deploy: `./deploy.sh hub`; the list site serves as `/list/`) |

"Live, unlisted" = deployed at its public URL but not on the landing page yet.
Tiles are added one at a time as games get code-locked: uncomment its cell in
`site/index.html`, then `./deploy.sh site`.

## Screens

The hub and the cabinets with public builds (Hive Strike and Regolith are
code-locked and have no public captures yet):

| The hub | Phix | Point Defense |
|:---|:---|:---|
| ![The hub](docs/assets/screens/hub.png) | ![Phix](docs/assets/screens/phix.png) | ![Point Defense](docs/assets/screens/pointdefense.png) |

| PeriLune | Platinum Belt | Numero |
|:---|:---|:---|
| ![PeriLune](docs/assets/screens/perilune.png) | ![Platinum Belt](docs/assets/screens/platinumbelt.png) | ![Numero](docs/assets/screens/numero.png) |

## Quick start

```sh
npm ci && npm run build # install toolchain, stage deploy/ (the build output)
./serve.sh              # build + serve deploy/ on :8000 (URLs match production)
./deploy.sh list        # show the deployment map
./deploy.sh <game>      # build, then publish deploy/<dir> to the home lab
./deploy.sh site        # publish the landing page + recreate its container
./deploy.sh --dry-run <target>   # preview an rsync without changing anything
```

## Credits

- PeriLune music: ["Lunar Joyride (8-Bit), v0.8"](https://opengameart.org/content/lunar-joyride-8-bit) by FoxSynergy, licensed [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/). (Shipped as an Opus re-encode with the original MP3 as the fallback; the track loads on the first start, not at page load.)

## Conventions

- Each game folder is fully self-contained: its entry page is **rendered** —
  the game authors a `page.html` fragment (HUD, page CSS, pad buttons) and
  `tools/page.mjs` wraps it in the one shared shell (loading overlay, fatal
  panel, watchdog, HUD bridge), a local `phaser4.min.js` (no CDNs —
  everything works offline), and its logic as TypeScript in `<game>/*.ts`.
- Code shared across the games lives in `shared/sv-core.ts` (audio bootstrap,
  high scores, fatal paths, seeded RNG, twinkle): every game folder symlinks
  it as `sv-core.ts`, so `tsc` compiles a byte-identical `sv-core.js` into
  each deploy. The same move as `sv-embed.js` — one source, no drift.
- `npm ci && npm run build` compiles every game with `tsc` only (no bundler)
  and stages `deploy/` — the git-ignored, exact mirror of `~/opt/web/` that
  deploy.sh ships (`perilune` ships as `lunarpatrol`; the map lives in
  `tools/games.mjs`, the ONE table — `deploy.sh` and `serve.sh` read it too).
  `npm run typecheck` and `npm run audit` check without writing. Conventions
  and the list of differences from the JavaScript version:
  `docs/typescript-port.md`.
- `./deploy.sh <game>` builds, then rsyncs `deploy/<dir>/` to
  `server:~/opt/web/<dir>/` with `rsync --delete`; static updates go live
  instantly. The sources in `<game>/` are the source of truth — `deploy/` is
  derived, and nothing on the server is ever hand-edited. Stale builds are
  impossible: the build cache-busts every script/link URL and module import
  with a content hash (`file.js?v=<sha256>`), versioned URLs ship
  `Cache-Control: immutable` (the shared `tools/nginx/game-container.conf`,
  `hub/nginx.conf` for the hub), HTML documents revalidate per-request but
  may sit 60 s on the Cloudflare edge (`s-maxage`; `deploy.sh` purges on
  deploy when `deploy.local.json` carries `cfApiToken`/`cfZoneId`), and the
  build fails if any `phaser4.min.js` copy ever drifts from the others.
- New games: add ONE row to `GAMES` in `tools/games.mjs`, author its
  `page.html`, deploy, then add the public hostname in the Cloudflare
  dashboard. Full checklist in `docs/website-setup.md`.

## License

Code: GPL-3.0-or-later (`LICENSE`). Self-made art and text:
CC-BY-SA-4.0 (`LICENSE.ASSETS`).

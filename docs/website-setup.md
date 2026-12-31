# Website & Deployment Setup

Reference for how the SPACE_VECTOR arcade folder reaches the public internet.
Last verified: 2026-11-17.

Related: [SPACE_VECTOR_design_doc.md](./SPACE_VECTOR_design_doc.md) — the design
bible. That doc covers the games; this doc covers the plumbing around them.

---

## 1. The big picture

```
Browser
  │  HTTPS — Cloudflare edge cert for *.dunaway.io
  ▼
Cloudflare edge           Always Use HTTPS: any http:// request 301s to https://
  │                       HSTS (max-age=15552000; includeSubDomains; preload)
  ▼
cloudflared tunnel        encrypted outbound connection from the server;
  │                       ingress rules live in the Cloudflare dashboard (token auth)
  ▼
Docker network "web"      plain HTTP between containers, private to the server
  │
  ▼
<name>-web containers     nginx:alpine, game folder bind-mounted at /usr/share/nginx/html:ro
```

### The two HTTP/HTTPS layers (and why this is correct)

**Public layer — HTTPS only.** The zone has **Always Use HTTPS** enabled
(verified live: `curl http://phix.dunaway.io` → `301` → `https://`) plus
**HSTS with `includeSubDomains; preload`** — browsers refuse plain HTTP for
any `dunaway.io` subdomain for 180 days, even if a URL is typed with `http://`.

**Private layer — plain HTTP, by design.** The nginx containers only
`listen 80`, have no TLS certs, and publish **no ports** to the host or the
internet. The plain-HTTP hop is inside the private `web` Docker network —
unreachable from outside.

**Rules of thumb:**
- Tunnel "public hostname" service URLs **must** be `http://<container>:80`.
  - `https://<container>` → 502: the container has no TLS listener on 443.
  - Pointing a service URL at the public hostname loops back through Cloudflare.
- The one exception in the current config: `admin.dunaway.io → https://portainer:9443`
  — Portainer serves its own TLS, so it uses `https://`.
- Visitors always get HTTPS regardless — nothing to add on the containers.

---

## 2. The server

`ssh server` — the operator's ssh alias for the lab host (per-machine
config; the fleet's SSH law lives in the standards repo). The deploy user
runs docker directly (no sudo in the deploy scripts).

`~/opt/web/` layout:

| Path | What |
|---|---|
| `docker-compose.yml` | only `site` (landing page nginx) + `tunnel` (cloudflared, token auth), both on network `web` |
| `rebuild.txt` | legacy deploy note (`docker exec site nginx -s reload` — superseded, see below) |
| `site/` | landing page: `index.html` + `motd.txt` + `Dockerfile`, volume-mounted read-only into the container |
| `phix/` `pointdefense/` `bj21/` | game files, bind-mounted into their `-web` containers |
| `perilune/` `platinumbelt/` `regolith/` `hivestrike/` | created on first deploy of the staged games |
| `box/` `otis/` `knkn/` | non-arcade projects (otis and box have their own compose files) |

**Game containers are *not* in the compose file** — they were started by hand:

```sh
docker run -d --name <name>-web --restart unless-stopped --network web \
  -v ~/opt/web/<dir>:/usr/share/nginx/html:ro \
  -v ~/opt/web/game-nginx:/etc/nginx/conf.d:ro nginx:alpine
```

`deploy.sh` recreates exactly this pattern when a game's container is missing —
and one-time recreates any container that predates the `game-nginx` mount
(detected via `docker inspect`). The mount is a directory bind mount, so a conf
change goes live with a cheap `docker exec <name>-web nginx -s reload`
(deploy.sh runs it on every game deploy).
Game containers mount their **directory**, so rsynced static files go live
instantly — no reload. **`site` is the exception**: its `index.html` is a
SINGLE-FILE bind mount, and rsync replaces the file via rename (new inode) —
the container keeps pinning the old inode, so `deploy.sh` must
`docker compose up -d --force-recreate site` after every site rsync
(`nginx -s reload` and container restarts do not re-resolve single-file mounts).

Container inventory (2026-11-17): `site`, `cloudflared`, `phix-web`,
`pointdefense-web`, `bj21-web`, `lunp-web`, `cola-web`, `rego-web`, `hist-web`,
`box`, `gitea`, `portainer`, `roundcube`, `dovecot`.
Admin UI: https://admin.dunaway.io (Portainer).

---

## 3. Deployment map

The public URLs are **paths on the apex** (ruled 2026-12-31, #62): every
game lives at `dunaway.io/<folder>/` — the slug is the repo folder name,
lowercase single words. The old four-letter hostnames (`pdef`, `lunp`,
`cola`, `rego`, `hist`; `phix` was already its folder name) are retired:
Cloudflare Redirect Rules 301 each subdomain to its path, and the tunnel
public hostnames behind them can then be removed. hub-web already
reverse-proxied the same files onto same-origin routes for the hub's
overlay iframes (see §9), so a path and a subdomain were always the same
bytes — only the canonical address changed.

| Local dir | Remote dir | Container | Public URL | Status |
|---|---|---|---|---|
| `phix/` | `~/opt/web/phix` | `phix-web` | https://dunaway.io/phix | live |
| `pointdefense/` | `~/opt/web/pointdefense` | `pointdefense-web` | https://dunaway.io/pointdefense | live |
| `perilune/` | `~/opt/web/lunarpatrol` | `lunp-web` | https://dunaway.io/perilune | live (unlisted) |
| `platinumbelt/` | `~/opt/web/platinumbelt` | `cola-web` | https://dunaway.io/platinumbelt | live (unlisted) |
| `regolith/` | `~/opt/web/regolith` | `rego-web` | https://dunaway.io/regolith | live (unlisted) |
| `hivestrike/` | `~/opt/web/hivestrike` | `hist-web` | https://dunaway.io/hivestrike | live (unlisted) |
| `site/` | `~/opt/web/site` | `site` | https://dunaway.io | live |
| `hub/` | `~/opt/web/hub` | `hub-web` | https://dunaway.io (**the SOLAR SYSTEM front door**) | **the hub** — see §9 |
| — | `~/opt/web/site` served by **hub-web** at `/list/` | — | https://dunaway.io/list/ | the plain list (the fallback) |

The **naming asymmetry** now runs folder = path ≠ container (and, server-side
only, `perilune` still ships as the `lunarpatrol` folder): the container
names keep their legacy letters (`lunp-web`, `cola-web`, `rego-web`,
`hist-web`) — renaming running containers buys nothing, and the ONE table
(`tools/games.mjs`) maps every name exactly once.

"Live (unlisted)" = deployed at its public URL (five games on 2026-11-14,
Hive Strike on 2026-11-17) but not listed on the landing page. Tiles are
added one at a time as games get code-locked — see §6 step 5.

**The coming-soon mechanic (ruled 2026-12-31, #70):** a deployed game is
publicly reachable ONLY through its hub-web proxy route. A coming-soon
game deploys dark — `deploy.sh <game>` stages `deploy/<name>/` and
creates its `<name>-web` container (the files are ready for launch day),
but NO nginx location ships for it, so the apex path 404s and no
subdomain points at it. The route block in `games/hub/nginx.conf` is
the launch-day atom: adding it and running `./deploy.sh hub` is what
makes a coming-soon game playable in public. Coming-soon rows also wear
`soon: true` in the table so the build keeps them out of the sitemap
and the structured data (#72). The encabulator and Schuss are staged
dark right now; RIG joins them.

---

## 4. Cloudflare tunnel public hostnames

Managed in the Zero Trust dashboard (the tunnel uses a token, so its config
lives on Cloudflare's side, not on the server). Snapshot:

| # | Hostname | Destination | Notes |
|---|---|---|---|
| 1 | `dunaway.io` | `http://hub-web` | **the SOLAR SYSTEM hub** (was `http://site` — the plain site moved to `/list/`, served by hub-web from `~/opt/web/site`; rollback = point this rule back at `http://site`, the old container stays up) |
| 2 | the gitea host (address in `shared/gitea.env`) | `http://gitea:3000` | Gitea (git hosting) |
| 3 | `admin.dunaway.io` | `https://portainer:9443` | Portainer — speaks its own TLS |
| 4 | `box.dunaway.io` | `http://box:8000` | box project |
| 5 | `mail.dunaway.io` | `http://roundcube` | webmail |
| 6 | `phix.dunaway.io` | `http://phix-web:80` | Phix |
| 7 | `pdef.dunaway.io` | `http://pointdefense-web:80` | Point Defense |
| 8 | `bj21.dunaway.io` | `http://bj21-web:80` | blackjack (server-side only, not in this folder) |
| 9 | `lunp.dunaway.io` | `http://lunp-web:80` | PeriLune (deployed) |
| 10 | `cola.dunaway.io` | `http://cola-web:80` | Platinum Belt (deployed) |
| 11 | `rego.dunaway.io` | `http://rego-web:80` | Regolith (deployed) |
| 12 | `hist.dunaway.io` | `http://hist-web:80` | Hive Strike (deployed) |

**2026-12-31 (the path scheme, #62):** rows 6, 7 and 9-12 retire — each
game subdomain 301s to `dunaway.io/<folder>/` via a Cloudflare Redirect
Rule (the rules live in the dashboard; the table above is the pre-reorg
record), and the tunnel public hostnames behind them are removed once the
redirects verify. A NEW game needs **no** dashboard rule: its apex route
ships from `games/hub/nginx.conf` (§9). Genuinely separate services
(gitea, admin, box, mail, bj21) keep their hostnames.

To point a hostname at a new game: Zero Trust → Networks → Tunnels →
public hostname → service `http://<container>:80`.

### Zone settings (the web-audit checklist, docs/audit_20261210.md)

Owner actions in the Cloudflare dashboard that the repo cannot set.
Status as of 2026-12-12: items 2-4 are done and verified live; 1, 5 and 7
remain; 6 needs no action.

1. **DNS** (pending): add `www` → `dunaway.io` (proxied CNAME) + a Redirect
   Rule `www.dunaway.io` → `https://dunaway.io` — Dynamic, expression
   `concat("https://dunaway.io", http.request.uri.path)`, status 301, tick
   *Preserve query string*. (A static redirect would drop the path; the rule
   runs at the edge before any origin, so no tunnel public hostname is needed
   for `www`.) Before this, `www.dunaway.io` was NXDOMAIN — anyone typing
   `www.` got a browser error.
2. **Caching → Browser Cache TTL → Respect Existing Headers** — DONE
   (verified: `robots.txt` serves the origin's `no-cache` again). Behavior
   note for the record: the old *4 hours* setting only rewrote responses that
   had **no explicit `max-age`** — explicit values (`immutable` on `?v=`
   assets, the motd's 1 h) always passed through.
3. **Compression → Rules → Compression Rules** — DONE (verified: JS arrives
   `content-encoding: zstd`). The old Speed → Optimization Brotli toggle no
   longer exists; compression is plan-default (Free = Zstandard, Pro/Business
   = Brotli) and customizable only here. Rule: *default content types* →
   Compression options → **Enable Zstandard (Zstd) compression** (falls back
   Brotli → Gzip). Cloudflare only skips recompression when the origin sends
   `cache-control: no-transform`, which ours never does. After creating it,
   Purge Everything once so cached gzip copies are recompressed.
   **Keep Rocket Loader OFF** — it defers *all* JavaScript (sv-embed must run
   before first paint; deferring it reintroduces the post-paint band shift —
   the game pages' CLS bug), and its docs require CSP header changes.
4. **Caching → Cache Rules** — DONE (verified: `cf-cache-status: HIT` on `/`).
   The rule opts HTML into edge caching so the origin's `s-maxage=60` is
   honored (Cloudflare ignores HTML for caching without a rule). Cache key
   stays default (query strings included — the hub's `/lunp/?svframe=1`).
5. **Security** (pending): the managed challenge fired on flagged clients
   (~0.4 MB of Turnstile JS + 5-20 s before content). Diagnose via
   **Security → Events** (filter Action = Challenge; the Service column names
   the feature). Turn **Security → Bots → Bot Fight Mode OFF** — it injects
   the ~19 KB/page `jsd` detection script AND challenges anything scoring as
   automated (VPN users, link unfurlers). Optionally add a WAF **skip** rule
   for link-preview bots (`Discordbot`, `Slackbot-LinkExpanding`, `Twitterbot`,
   `facebookexternalhit`, `LinkedInBot`, `WhatsApp`, `TelegramBot`,
   `Pinterestbot`, `Applebot`, `BingPreview`) — Skip bypasses WAF rules only,
   not Security Level/Bot Fight Mode, hence step 1 of this item first.
6. **robots.txt / AI Crawl Control** — NO ACTION. **Bot Preference Sync
   PREPENDS** Cloudflare's managed block (`# BEGIN … # END Cloudflare Managed
   Content`: content signals + AI-training-crawler disallows) to the origin
   file — the origin's `User-agent/Allow/Sitemap` directives are served after
   it on the apex and every game subdomain (verified). Keep it ON; the
   generated `deploy/hub/robots.txt` stays as the fallback if it is ever
   switched off. Optional: submit `https://dunaway.io/sitemap.xml` (+ the six
   game sitemaps) in Google Search Console / Bing Webmaster Tools.
7. **Purge-on-deploy token** — the token lives in the git-ignored
   `deploy.local.json` (`cfApiToken` + `cfZoneId`; `deploy.sh` POSTs
   `purge_cache` after every deploy so the 60 s edge HTML copy goes live
   instantly). Create it in the new dashboard: profile icon → **Settings →
   User settings → API credentials → API tokens** → Create token → Start from
   scratch → Start with a Zone policy → Include → Specific zone →
   `dunaway.io` → permission **Zone → Cache Purge → Purge** (user tokens
   start `cfut_`; shown once — roll it from the token's menu if it is ever
   exposed). Zone ID: zone Overview → **API** section. Verify a token:
   `curl "https://api.cloudflare.com/client/v4/user/tokens/verify" -H
   "Authorization: Bearer <token>"` → `"status":"active"`.

---

## 5. Deploy workflow (`./deploy.sh`)

```sh
./deploy.sh list                   # the deployment map
./deploy.sh <game>                 # one game: phix pointdefense perilune platinumbelt regolith hivestrike
./deploy.sh site                   # landing page + force-recreate the site container
./deploy.sh hub                    # the SOLAR SYSTEM hub + its nginx conf (see §9)
./deploy.sh all                    # every game, then the site, then the hub
./deploy.sh --dry-run <target>     # rsync preview; changes nothing anywhere
./deploy.sh --no-build <target>    # ship the existing deploy/ staging as-is
```

The deploy target is per-machine: the git-ignored `deploy.local.json`
(`{ host, remoteWeb, remoteWebAbs }` — same pattern as the blackjacko repo,
server info never committed) overrides the defaults baked into the script;
`deploy.local.example.json` is the template. Before anything moves the script
prints the git HEAD short hash (plus a dirty-tree warning), and after a
deploy it curl-verifies the public URL from this machine.

What a game deploy does:
0. `npm run build` stages `deploy/` — the git-ignored exact mirror of the
   SPACE_VECTOR part of `~/opt/web/` (deploy.sh runs it unless `--no-build`).
   The build also cache-busts every staged game's `index.html` script/link
   URLs and module imports (`file.js?v=<content hash>` — a rebuilt module
   ships under a new URL no cache layer can serve stale), injects the
   `<link rel="modulepreload">` graph, stamps the favicons, and stages
   `game-nginx/` + the sitemaps.
1. `rsync -av --delete` of `deploy/<dir>/` → `server:~/opt/web/<dir>/`
   (`deploy/` is derived from the sources; `--delete` mirrors it exactly),
   then the same for `deploy/game-nginx/`.
2. Creates the game's nginx:alpine container on the `web` network if missing
   (html + `game-nginx` mounted read-only at `/etc/nginx/conf.d`); if it is
   running already: `nginx -s reload` when it has the mount, a one-time
   recreate when it predates the mount.
3. Smoke checks: the container must see `index.html` and must answer
   `Cache-Control: no-cache`, or the script fails.
   This guards against a silent no-op rsync leaving a container over an empty
   dir (that happened once — nginx answers 403, not 404, for a directory
   with no index file).
4. Prints the public URL.

Before deploying something you're unsure about, run `--dry-run` first.

### Caching: versioned-immutable assets, HTML edge TTL, everything else no-cache

The origins send a three-tier `Cache-Control` policy (the `map` trio in
`hub/nginx.conf` and `tools/nginx/game-container.conf`, keyed off the build's
`?v=<content hash>` URLs):

| Response | Header | Why |
|---|---|---|
| `?v=`-versioned assets (scripts, module graph) | `public, max-age=31536000, immutable` | the URL carries a sha256 of the bytes (tools/build.mjs bustScripts/bustImports), so no cache can ever pin a stale build — and repeat visits stop re-fetching ~347 KB of Phaser |
| HTML documents (`/`, `/list/`, `<game>/`) | `public, max-age=0, must-revalidate, s-maxage=60` | the browser still revalidates every time (cheap ETag 304s, deploys stay instant for the page), while the Cloudflare **edge** may hold the page 60 s so TTFB stops being a tunnel round trip |
| everything else (motd.txt gets 1 h, the mp3, strays) | `no-cache` | store + revalidate; changed files land the moment deploy.sh rsyncs them |

Requirements and knobs:

- **Cloudflare → Caching → Configuration → Browser Cache TTL is "Respect
  Existing Headers"** (as of 2026-12-12): the old *4 hours* setting only
  rewrote responses that carried no explicit `max-age` (unversioned images
  showed 4 h); explicit values — the `immutable` assets and the motd's 1 h —
  always passed through.
- **Cloudflare → Caching → Cache Rules**: HTML is *not* cached by default
  (file-extension based). The zone's HTML rule (done 2026-12-12) covers
  `dunaway.io` and the game hosts for URIs ending in `/` or `.html` →
  Eligible for cache, Edge TTL *Use cache-control header if present* (the
  `s-maxage=60`).
- **A Compression Rule** (Rules → Compression Rules, *default content types*
  → *Enable Zstandard (Zstd) compression*) makes Cloudflare recompress the
  origin-gzip'd JS to zstd — without it, cached static assets keep the
  encoding the origin sent (verified: `content-encoding: zstd` on JS after
  the rule; gzip before). Keep Rocket Loader OFF: it defers *all* scripts
  (sv-embed must run before first paint) and requires CSP header changes.
- **Deploys purge the edge**: `deploy.sh` POSTs `purge_cache` after every
  deploy when `deploy.local.json` carries `cfApiToken` + `cfZoneId` (optional
  keys — without them the 60 s edge copy simply ages out, and a
  half-configured file prints a note). The token needs the
  Zone → Cache Purge permission; server info never enters the repo.
- The build still rewrites every staged script/link URL to
  `file.js?v=<content hash>` (bustScripts) and every module import
  specifier in the graph (bustImports), and now also injects
  `<link rel="modulepreload">` for the whole module graph — the pages boot
  without a waterfall.
- Runtime asset fetches inside the games (audio, etc.) rely on the header
  alone; PeriLune's music additionally loads on the first start gesture, not
  at page load.

Security headers (`X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`,
CSP) ship from the same nginx confs; `tools/devserver.mjs` and
`tools/hub-devkit/serve.mjs` mirror them so `npm run smoke` and
`tools/webcheck.mjs` exercise the real CSP locally. Keep the three in sync.
The functional harnesses (embedtest, standardizetest, scenecheck, perftest)
run with Playwright's `bypassCSP` — their job is layout and behavior, and
Playwright's own `waitForFunction` poll evals its predicate in-page (an
`unsafe-eval` violation the pages never make). `tools/webcheck.mjs` is the
exception: it keeps the CSP enforced, polls with `page.evaluate`, and fails
the gate on any console/page error — so a real CSP break cannot reach a
deploy unnoticed.

---

## 6. Adding a new game — checklist

1. **Create the folder** `./<name>/` with `index.html`, TypeScript modules
   (`*.ts`), and a local `phaser4.min.js`. Bundle Phaser locally (all games
   here do) — no CDNs, works offline, consistent with the rest.
2. **Register it**: one row in `tools/games.mjs` — the ONE table
   (`deploy.sh`, `serve.sh` and the build all read it; url is
   `https://dunaway.io/<folder>`).
3. **Deploy:** `./deploy.sh --dry-run <name>`, then `./deploy.sh <name>`
   (creates the container).
4. **The apex route:** add the `location /<folder>/` block to
   `games/hub/nginx.conf` and ship it with `./deploy.sh hub` — the game
   is live at `dunaway.io/<folder>/` with no dashboard work. A subdomain
   is only for genuinely separate services now.
5. **Landing page (only when code-locked):** the tile is pre-staged, commented
   out, in `site/index.html` — uncomment it, then `./deploy.sh site`. For a
   brand-new game, add the cell + icon CSS first.
6. **Docs:** update the maps in this doc, the root portal `index.html`,
   and `README.md`.

Tiles stay commented out in `site/index.html` until their game is deployed
and code-locked — the landing page can never point visitors at a 403/404.

---

## 7. Local testing

The games are built from ES modules (`<script type="module">`), and browsers
block module loading over `file://`. So:

```sh
./serve.sh        # npm run build, then node tools/devserver.mjs serving deploy/
                  # (no-store cache headers); URLs match production, e.g.
                  # http://localhost:8000/regolith/ (perilune ships as lunarpatrol)
```

The served tree is the staged build, so what you play locally is
byte-for-byte what production serves. `SKIP_BUILD=1 ./serve.sh` skips the
build step.

---

## 8. Gotchas & notes

- **HSTS is `includeSubDomains; preload`** — plain HTTP will never work on any
  `dunaway.io` subdomain. Don't bother trying; it's a feature.
- **Static deploys are instant for games** — game containers mount their whole
  directory. `site` is the exception (single-file mount → must force-recreate;
  `deploy.sh site` does this automatically).
- **`motd.txt`** is fetched with cache-busting; the page shows a random line.
- **`bj21/` lives only on the server** — per the design doc it becomes the
  first shared cabinet; consider checking it into this folder someday.
- **Phaser bundles per game folder** — since 2026-11-14 every game loads
  `phaser4.min.js` (Phaser 4.2.1, UMD global build, byte-identical copies),
  with the old 3.70.0 `phaser.min.js` kept alongside as instant rollback.
  See `docs/phaser4_upgrade_notes.md`.
- **Git:** `main` lives on Gitea (`gitea:owner/SPACE_VECTOR.git`) **and**
  GitHub (`github.com:leftcoastgames/SPACE_VECTOR.git`) — `origin` carries two push
  URLs, so a single `git push` lands on both. Fetches come from Gitea.
  First push: 2026-11-17.
- **PeriLune was Lunar Patrol** (renamed 2026-11-17): the local folder is
  `perilune/`, but the subdomain, the `lunp-web` container, the remote dir
  `~/opt/web/lunarpatrol`, the tile badges, the `.icon.lunp` CSS classes, and
  the `lp*` localStorage keys all keep their lunp/lp letters on purpose —
  the rename went skin-deep by design.

---

## 9. The SOLAR SYSTEM hub (the front door)

`dunaway.io` serves the hub (`deploy/hub/`, staged by `tools/build.mjs`),
with the plain CSS site kept underneath it as the fallback:

- **`hub-web`** (nginx:alpine, network `web`) mounts three things read-only:
  `~/opt/web/hub` → the hub files at `/`, `~/opt/web/hub-nginx` → its
  `conf.d` (the server block, `hub/nginx.conf` in the sources), and
  `~/opt/web/site` → `/srv/list` (the plain site, served at **`/list/`** —
  the SIMPLE LIST target and the automatic no-JS / reduced-motion /
  boot-failure fallback).
- **Same-origin game routes**: the hub's overlay iframes load
  `/phix/ /pointdefense/ /perilune/ /platinumbelt/ /regolith/ /hivestrike/`,
  which hub-web reverse-proxies
  onto the game containers (request-time Docker DNS, so a down game
  container never blocks nginx startup). Same-origin is what lets the hub
  drive the games' pause shim and read their scores.
- **deploy.sh hub**: rsyncs `deploy/hub/` + `deploy/hub-nginx/`, creates the
  container if missing, otherwise `nginx -s reload` (the conf is a directory
  mount), then smoke-checks `/`, `/list/`, and two proxied routes inside the
  container. `deploy.sh all` = every game, then the site, then the hub.
- **Cloudflare (owner action, one edit)**: public hostname `dunaway.io`
  changes from `http://site` → `http://hub-web:80`. **Rollback** = point the
  rule back at `http://site` — the old landing-page container stays up and
  untouched, so the rollback is instant and complete.
- **Local dev**: `./serve.sh` serves `deploy/` — the hub at `/hub/`, the
  list at `/site/`, games at their own folders (the same route table,
  `tools/routes.mjs`).
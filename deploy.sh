#!/usr/bin/env bash
# Deploy macros: push games from this folder to the home lab (ssh alias: server).
#
# How publishing works (full picture in docs/website_setup.md):
#   0. npm run build stages deploy/ — the exact mirror of the SPACE_VECTOR
#      part of ~/opt/web/ (deploy.sh runs it unless --no-build)
#   1. rsync copies deploy/<remote dir>/ -> server:~/opt/web/<remote dir>/
#      nginx serves straight from the bind mount, so static files go live
#      instantly — no rebuild, no reload.
#   2. A new game also needs its <name>-web nginx:alpine container created once
#      (this script does it — it mounts the shared no-cache conf,
#      deploy/game-nginx/, at /etc/nginx/conf.d) and a public hostname rule in
#      the Cloudflare dashboard pointing at http://<container>:80 (manual).
#
# Usage:
#   ./deploy.sh list                    # show the deployment map
#   ./deploy.sh <game>                  # deploy one game
#   ./deploy.sh hub                     # the SOLAR SYSTEM (dunaway.io front door)
#   ./deploy.sh site                    # deploy landing page + recreate its container
#   ./deploy.sh all                     # every game, then the site
#   ./deploy.sh --dry-run <target>      # rsync preview only; changes nothing
#
# Games: the table in tools/games.mjs (the ONE table — see GAMES below)
# Plus:  site (the CSS list — the fallback) and hub (the SOLAR SYSTEM)

set -euo pipefail

LOCAL_ROOT="$(cd "$(dirname "$0")" && pwd)"
SITE_URL="https://dunaway.io"

# Per-machine deploy target: defaults below, overridden by the git-ignored
# deploy.local.json — same pattern as the blackjacko repo (server info lives
# on this machine, never in the repo). Missing file = defaults.
HOST=server                            # ssh alias, see ~/.ssh/config
REMOTE_WEB='~/opt/web'                 # remote parent folder (rsync target)
REMOTE_WEB_ABS='~/opt/web' # same path, absolute (docker -v can't use ~)
if [ -f "$LOCAL_ROOT/deploy.local.json" ]; then
  if ! cfg="$(node -e '
    const fs = require("fs");
    let c;
    try { c = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
    catch { console.error("deploy.local.json is not valid JSON."); process.exit(1); }
    for (const k of ["host", "remoteWeb", "remoteWebAbs"]) {
      if (typeof c[k] !== "string" || !c[k]) {
        console.error("deploy.local.json has no \"" + k + "\" — see deploy.local.example.json.");
        process.exit(1);
      }
    }
    // optional Cloudflare purge keys appended (the edge may hold HTML for
    // 60 s; a deploy purges it — see cf_purge). Server info stays local.
    const parts = [c.host, c.remoteWeb, c.remoteWebAbs];
    for (const k of ["cfApiToken", "cfZoneId"]) {
      if (typeof c[k] === "string" && c[k]) parts.push(c[k]);
    }
    process.stdout.write(parts.join("\t"));
  ' "$LOCAL_ROOT/deploy.local.json")"; then
    echo "ERROR: deploy.local.json is broken — fix it or delete it (defaults apply without it)." >&2
    exit 1
  fi
  IFS=$'\t' read -r HOST REMOTE_WEB REMOTE_WEB_ABS CF_API_TOKEN CF_ZONE_ID <<< "$cfg"
fi

# Say what is being deployed, from git, before anything moves (the blackjacko
# ritual). Tolerant of not being a repo: prints nothing there.
ANNOUNCED=""
git_announce() {
  if [ -n "$ANNOUNCED" ]; then return 0; fi
  ANNOUNCED=1
  local head dirty
  head="$(git -C "$LOCAL_ROOT" rev-parse --short HEAD 2>/dev/null || true)"
  if [ -z "$head" ]; then return 0; fi
  dirty="$(git -C "$LOCAL_ROOT" status --porcelain 2>/dev/null || true)"
  echo "==> deploying ${head}${dirty:+ (dirty tree — deploying anyway; the log deserves the truth)}"
}

# local dir | remote dir | container name | public URL
# The game table: tools/games.mjs is the ONE table (build.mjs renders the
# entry pages from it too). The hub is deployed separately (deploy_hub), so
# it is not part of this list.
GAMES=()
while IFS= read -r row; do GAMES+=("$row"); done < <(node "$LOCAL_ROOT/tools/games.mjs" --tsv)
if [ "${#GAMES[@]}" -eq 0 ]; then
  echo "ERROR: tools/games.mjs --tsv returned no rows — is the repo intact?" >&2
  exit 1
fi

DRY_RUN=""   # empty = real deploy; "1" = --dry-run (empty keeps ${DRY_RUN:+...} honest)

# Cloudflare purge (optional): when deploy.local.json carries cfApiToken +
# cfZoneId, purge the zone's cache after a deploy so the edge's short-lived
# HTML copy (s-maxage=60, see the nginx confs) goes live instantly. Without
# the keys this is a no-op and the edge copy simply ages out (<= 60 s).
cf_purge() {
    if [ -n "$DRY_RUN" ]; then return 0; fi
    if [ -z "${CF_API_TOKEN:-}" ] && [ -z "${CF_ZONE_ID:-}" ]; then return 0; fi
    if [ -z "${CF_API_TOKEN:-}" ] || [ -z "${CF_ZONE_ID:-}" ]; then
        echo "    note: Cloudflare purge skipped — deploy.local.json needs BOTH cfApiToken and cfZoneId" >&2
        return 0
    fi
    echo "==> purging the Cloudflare edge cache (zone ${CF_ZONE_ID})"
    local out
    out="$(curl -s --max-time 20 -X POST \
        "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache" \
        -H "Authorization: Bearer ${CF_API_TOKEN}" \
        -H "Content-Type: application/json" \
        --data '{"purge_everything":true}' || true)"
    case "$out" in
        *'"success":true'*) echo "    purged" ;;
        *) echo "    WARN: purge did not report success: ${out:0:200}" >&2 ;;
    esac
}
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN=1
  shift
fi

NO_BUILD=""
if [ "${1:-}" = "--no-build" ]; then
  NO_BUILD=1
  shift
fi

# deploy/ is 100% derived: stage it fresh so what ships is built from the
# current sources. --no-build trusts the existing staging instead.
BUILD_DONE=""
ensure_built() {
  if [ -n "$BUILD_DONE" ]; then return 0; fi
  BUILD_DONE=1
  if [ -n "$NO_BUILD" ]; then
    echo "==> skipping the build (--no-build)"
    return 0
  fi
  echo "==> build: staging deploy/ (npm run build)"
  (cd "$LOCAL_ROOT" && npm run build --silent)
}

deploy_game() {
  local dir="$1" remote="$2" container="$3" url="$4"
  git_announce
  ensure_built
  if [ ! -d "${LOCAL_ROOT}/deploy/${remote}" ]; then
    echo "ERROR: no staged build: ${LOCAL_ROOT}/deploy/${remote} — run npm run build." >&2
    exit 1
  fi
  echo "==> deploy/${remote} -> ${HOST}:${REMOTE_WEB}/${remote}/"
  rsync -av --delete ${DRY_RUN:+--dry-run} --exclude '.*' \
    "${LOCAL_ROOT}/deploy/${remote}/" "${HOST}:${REMOTE_WEB}/${remote}/"
  # The shared game-container nginx conf (tools/nginx/game-container.conf ->
  # deploy/game-nginx/default.conf): the Cache-Control no-cache header,
  # mirroring what hub-nginx does for hub-web. Every <game>-web container
  # mounts it read-only at /etc/nginx/conf.d.
  if [ ! -d "${LOCAL_ROOT}/deploy/game-nginx" ]; then
    echo "ERROR: no staged conf: ${LOCAL_ROOT}/deploy/game-nginx — run npm run build." >&2
    exit 1
  fi
  echo "==> deploy/game-nginx -> ${HOST}:${REMOTE_WEB}/game-nginx/"
  rsync -av --delete ${DRY_RUN:+--dry-run} --exclude '.*' \
    "${LOCAL_ROOT}/deploy/game-nginx/" "${HOST}:${REMOTE_WEB}/game-nginx/"
  if [ -n "$DRY_RUN" ]; then
    echo "    (dry run) container ${container} left untouched"
    return
  fi
  # Container lifecycle. The conf.d mount is a DIRECTORY bind mount, so a conf
  # change goes live with a cheap nginx -s reload. Containers created before
  # game-nginx existed have no mount at all — recreate them once (the html
  # mount is unchanged, so the same files keep serving).
  if ssh "$HOST" "docker inspect '${container}' >/dev/null 2>&1"; then
    if ssh "$HOST" "docker inspect '${container}' --format '{{range .Mounts}}{{println .Source .Destination}}{{end}}'" \
        | grep -q 'game-nginx /etc/nginx/conf.d'; then
      echo "    container ${container} already running (game-nginx mounted) — nginx -s reload"
      ssh "$HOST" "docker exec '${container}' nginx -s reload"
    else
      echo "    container ${container} predates game-nginx — recreating with the conf.d mount..."
      ssh "$HOST" "docker rm -f '${container}' && docker run -d --name '${container}' --restart unless-stopped \
        --network web -v '${REMOTE_WEB_ABS}/${remote}:/usr/share/nginx/html:ro' \
        -v '${REMOTE_WEB_ABS}/game-nginx:/etc/nginx/conf.d:ro' nginx:alpine"
    fi
  else
    echo "    creating container ${container} (nginx:alpine on the web network, game-nginx mounted)..."
    ssh "$HOST" "docker run -d --name '${container}' --restart unless-stopped \
      --network web -v '${REMOTE_WEB_ABS}/${remote}:/usr/share/nginx/html:ro' \
      -v '${REMOTE_WEB_ABS}/game-nginx:/etc/nginx/conf.d:ro' nginx:alpine"
  fi
  echo "    smoke checks: ${container} must see index.html and serve no-cache..."
  if ! ssh "$HOST" "docker exec '${container}' sh -c 'test -f /usr/share/nginx/html/index.html'"; then
    echo "    ERROR: ${container} is up but has no index.html — check the rsync output above." >&2
    exit 1
  fi
  # header check: wget -S prints the response headers; the grep pattern uses a
  # dot for the space after the colon so it needs no quoting inside sh -c.
  # HTML answers the HTML tier: per-request browser revalidation + a 60 s edge
  # TTL (s-maxage) — not the old blanket no-cache (see game-container.conf).
  if ! ssh "$HOST" "docker exec '${container}' sh -c 'wget -S -q -O /dev/null http://127.0.0.1/ 2>&1 | grep -qi cache-control:.*max-age=0'"; then
    echo "    ERROR: ${container} is not serving the HTML cache tier (max-age=0 + s-maxage) — check game-nginx/default.conf." >&2
    exit 1
  fi
  # header check 2: a VERSIONED asset (?v=<content hash>) must answer
  # immutable — the one-year browser cache the build's cache-busting earns
  # (the build fails on phaser-copy drift, so the hash is always honest)
  if ! ssh "$HOST" "docker exec '${container}' sh -c 'wget -S -q -O /dev/null \"http://127.0.0.1/phaser4.min.js?v=check\" 2>&1 | grep -qi cache-control:.*immutable'"; then
    echo "    ERROR: ${container} does not answer immutable for ?v= assets — check game-nginx/default.conf." >&2
    exit 1
  fi
  echo "    live at ${url} (index.html ok, html cache tier ok, immutable ok)"
  # blackjacko-style verify: hit the public edge from this machine
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || true)"
  echo "    verify: ${url} returned ${code:-?} — check the page on the device you test with."
  cf_purge
}

deploy_site() {
  git_announce
  ensure_built
  echo "==> deploy/site -> ${HOST}:${REMOTE_WEB}/site/"
  rsync -av --delete ${DRY_RUN:+--dry-run} --exclude '.*' \
    "${LOCAL_ROOT}/deploy/site/" \
    "${HOST}:${REMOTE_WEB}/site/"
  if [ -n "$DRY_RUN" ]; then
    echo "    (dry run) would run: docker compose up -d --force-recreate site (over ssh)"
    return
  fi
  # index.html is a SINGLE-FILE bind mount: rsync replaces the file (new
  # inode) and the container keeps pinning the old one — nginx -s reload
  # cannot help. The container must be force-recreated to re-mount.
  ssh "$HOST" "cd ~/opt/web && docker compose up -d --force-recreate site"
  echo "    recreated; live at ${SITE_URL}"
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$SITE_URL" || true)"
  echo "    verify: ${SITE_URL} returned ${code:-?} — check the page on the device you test with."
  cf_purge
}

# The SOLAR SYSTEM hub: dunaway.io/ + /list/ (the plain site — the fallback)
# + the game routes reverse-proxied same-origin for the overlay iframes
# (hub/nginx.conf is the server block; hub-web mounts three things read-only:
# the hub files, the conf.d dir, and the site as /srv/list).
deploy_hub() {
  git_announce
  ensure_built
  echo "==> deploy/hub -> ${HOST}:${REMOTE_WEB}/hub/"
  rsync -av --delete ${DRY_RUN:+--dry-run} --exclude '.*' \
    "${LOCAL_ROOT}/deploy/hub/" "${HOST}:${REMOTE_WEB}/hub/"
  echo "==> deploy/hub-nginx -> ${HOST}:${REMOTE_WEB}/hub-nginx/"
  rsync -av --delete ${DRY_RUN:+--dry-run} --exclude '.*' \
    "${LOCAL_ROOT}/deploy/hub-nginx/" "${HOST}:${REMOTE_WEB}/hub-nginx/"
  if [ -n "$DRY_RUN" ]; then
    echo "    (dry run) container hub-web left untouched"
    return
  fi
  if ssh "$HOST" "docker inspect 'hub-web' >/dev/null 2>&1"; then
    echo "    container hub-web already running — nginx -s reload (re-reads conf.d)"
    ssh "$HOST" "docker exec 'hub-web' nginx -s reload"
  else
    echo "    creating container hub-web (nginx:alpine on the web network)..."
    ssh "$HOST" "docker run -d --name 'hub-web' --restart unless-stopped --network web \
      -v '${REMOTE_WEB_ABS}/hub:/usr/share/nginx/html:ro' \
      -v '${REMOTE_WEB_ABS}/hub-nginx:/etc/nginx/conf.d:ro' \
      -v '${REMOTE_WEB_ABS}/site:/srv/list:ro' \
      nginx:alpine"
  fi
  echo "    smoke checks: hub index, /list/, and two proxied game routes..."
  for path in / /list/ /lunp/ /phix/; do
    if ssh "$HOST" "docker exec 'hub-web' wget -q -O /dev/null 'http://127.0.0.1${path}'"; then
      echo "    ${path} -> ok"
    else
      echo "    ERROR: hub-web cannot serve ${path} — check hub-nginx/default.conf" >&2
      exit 1
    fi
  done
  echo "    Cloudflare: public hostname dunaway.io -> http://hub-web:80 (docs/website_setup.md section 4)."
  echo "    Rollback: point dunaway.io back at http://site — the old landing page container stays up."
  cf_purge
}

print_map() {
  printf '%-14s %-18s %-20s %s\n' 'SOURCE DIR' 'DEPLOY/' 'CONTAINER' 'URL'
  for spec in "${GAMES[@]}"; do
    IFS='|' read -r d r c u <<< "$spec"
    printf '%-14s %-18s %-20s %s\n' "$d" "$r" "$c" "$u"
  done
  printf '%-14s %-18s %-20s %s\n' 'site' 'site' 'site' "$SITE_URL"
  printf '%-14s %-18s %-20s %s\n' 'hub' 'hub + hub-nginx' 'hub-web' "$SITE_URL (the SOLAR SYSTEM)"
  printf '%-14s %-18s %-20s %s\n' '' '' '' "$SITE_URL/list/ (the plain site, served by hub-web)"
}

usage() {
  cat <<EOF
Deploy macros for the SPACE_VECTOR arcade -> home lab (ssh alias: server).

  ./deploy.sh list                   show the deployment map
  ./deploy.sh <game>                 deploy one game (+ the shared no-cache conf)
  ./deploy.sh site                   deploy the landing page + reload nginx
  ./deploy.sh hub                    deploy the SOLAR SYSTEM hub + its nginx conf
  ./deploy.sh all                    every game, then the site, then the hub
  ./deploy.sh --dry-run <target>     rsync preview only; changes nothing
  ./deploy.sh --no-build <target>    ship the existing deploy/ staging as-is

Games: $(printf '%s ' "${GAMES[@]%%|*}")

Target: deploy.local.json (git-ignored, per machine) overrides the built-in
server defaults — copy deploy.local.example.json beside it to customize.
EOF
}

case "${1:-}" in
  list)
    print_map
    ;;
  site)
    deploy_site
    ;;
  all)
    for spec in "${GAMES[@]}"; do
      IFS='|' read -r d r c u <<< "$spec"
      deploy_game "$d" "$r" "$c" "$u"
    done
    deploy_site
    deploy_hub
    ;;
  hub)
    deploy_hub
    ;;
  *)
    # any game dir in the table
    matched=""
    for spec in "${GAMES[@]}"; do
      IFS='|' read -r d r c u <<< "$spec"
      if [ "$d" = "$1" ]; then
        deploy_game "$d" "$r" "$c" "$u"
        matched=1
      fi
    done
    if [ -z "$matched" ]; then
      usage
      exit 1
    fi
    ;;
esac
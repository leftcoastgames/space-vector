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
#      (this script does it) and a public hostname rule in the Cloudflare
#      dashboard pointing at http://<container>:80 (done manually).
#
# Usage:
#   ./deploy.sh list                    # show the deployment map
#   ./deploy.sh <game>                  # deploy one game
#   ./deploy.sh site                    # deploy landing page + recreate its container
#   ./deploy.sh all                     # every game, then the site
#   ./deploy.sh --dry-run <target>      # rsync preview only; changes nothing
#
# Games: phix pointdefense perilune platinumbelt regolith hivestrike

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
    process.stdout.write([c.host, c.remoteWeb, c.remoteWebAbs].join("\t"));
  ' "$LOCAL_ROOT/deploy.local.json")"; then
    echo "ERROR: deploy.local.json is broken — fix it or delete it (defaults apply without it)." >&2
    exit 1
  fi
  IFS=$'\t' read -r HOST REMOTE_WEB REMOTE_WEB_ABS <<< "$cfg"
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
GAMES=(
  "phix|phix|phix-web|https://phix.dunaway.io"
  "pointdefense|pointdefense|pointdefense-web|https://pdef.dunaway.io"
  "perilune|lunarpatrol|lunp-web|https://lunp.dunaway.io"
  "platinumbelt|platinumbelt|cola-web|https://cola.dunaway.io"
  "regolith|regolith|rego-web|https://rego.dunaway.io"
  "hivestrike|hivestrike|hist-web|https://hist.dunaway.io"
)

DRY_RUN=""   # empty = real deploy; "1" = --dry-run (empty keeps ${DRY_RUN:+...} honest)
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
  if [ -n "$DRY_RUN" ]; then
    echo "    (dry run) container ${container} left untouched"
    return
  fi
  if ssh "$HOST" "docker inspect '${container}' >/dev/null 2>&1"; then
    echo "    container ${container} already running"
  else
    echo "    creating container ${container} (nginx:alpine on the web network)..."
    ssh "$HOST" "docker run -d --name '${container}' --restart unless-stopped \
      --network web -v '${REMOTE_WEB_ABS}/${remote}:/usr/share/nginx/html:ro' nginx:alpine"
  fi
  echo "    smoke check: ${container} must see index.html..."
  if ssh "$HOST" "docker exec '${container}' sh -c 'test -f /usr/share/nginx/html/index.html'"; then
    echo "    live at ${url}"
  else
    echo "    ERROR: ${container} is up but has no index.html — check the rsync output above." >&2
    exit 1
  fi
  # blackjacko-style verify: hit the public edge from this machine
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || true)"
  echo "    verify: ${url} returned ${code:-?} — check the page on the device you test with."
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
}

print_map() {
  printf '%-14s %-18s %-20s %s\n' 'SOURCE DIR' 'DEPLOY/' 'CONTAINER' 'URL'
  for spec in "${GAMES[@]}"; do
    IFS='|' read -r d r c u <<< "$spec"
    printf '%-14s %-18s %-20s %s\n' "$d" "$r" "$c" "$u"
  done
  printf '%-14s %-18s %-20s %s\n' 'site' 'site' 'site' "$SITE_URL"
}

usage() {
  cat <<'EOF'
Deploy macros for the SPACE_VECTOR arcade -> home lab (ssh alias: server).

  ./deploy.sh list                   show the deployment map
  ./deploy.sh <game>                 deploy one game
  ./deploy.sh site                   deploy the landing page + reload nginx
  ./deploy.sh all                    every game, then the site
  ./deploy.sh --dry-run <target>     rsync preview only; changes nothing
  ./deploy.sh --no-build <target>    ship the existing deploy/ staging as-is

Games: phix pointdefense perilune platinumbelt regolith hivestrike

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
    ;;
  phix|pointdefense|perilune|platinumbelt|regolith|hivestrike)
    for spec in "${GAMES[@]}"; do
      IFS='|' read -r d r c u <<< "$spec"
      if [ "$d" = "$1" ]; then
        deploy_game "$d" "$r" "$c" "$u"
      fi
    done
    ;;
  *)
    usage
    exit 1
    ;;
esac
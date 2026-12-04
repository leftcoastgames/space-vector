#!/usr/bin/env bash
# Local dev server for the SPACE_VECTOR arcade folder.
#
# Every game here is built from ES modules (<script type="module">), and
# browsers refuse to fetch ES modules over file:// — so local testing has to
# go through a real HTTP server. This wraps tools/devserver.mjs (zero-dep
# node server) which sends Cache-Control: no-store, so rapid edit/reload
# cycles never serve stale modules.
#
# Usage:
#   ./serve.sh          # serve on http://localhost:8000
#   ./serve.sh 8123     # serve on a custom port

set -euo pipefail
cd "$(dirname "$0")"

PORT="${1:-8000}"

echo "Serving $(pwd)/deploy at http://localhost:${PORT}/"
echo ""

# deploy/ is the staged build (an exact mirror of server:~/opt/web/), so what
# you play locally is byte-for-byte what production serves.
if [ "${SKIP_BUILD:-0}" != "1" ]; then
  echo "Staging deploy/ from source (SKIP_BUILD=1 to skip)..."
  npm run build --silent
fi

echo "  Portal:                 http://localhost:${PORT}/  (dev-only page, never ships)"
echo "  Hub (game overlay):     http://localhost:${PORT}/hub/  — games open at their /lunp/ /cola/ /pdef/ /phix/ routes"
# dir + the folder it ships as on the server (deploy/<remote>/, and the local
# URL while serve.sh is running). Update this map (and deploy.sh GAMES, and
# tools/games.mjs) when a new game ships.
public_url() {
  case "$1" in
    perilune)     echo 'lunp.dunaway.io' ;;
    platinumbelt) echo 'cola.dunaway.io' ;;
    regolith)     echo 'rego.dunaway.io' ;;
    hivestrike)   echo 'hist.dunaway.io' ;;
    *)            echo '' ;;
  esac
}
for row in "phix phix" "pointdefense pointdefense" "perilune lunarpatrol" "platinumbelt platinumbelt" "regolith regolith" "hivestrike hivestrike"; do
  set -- $row
  g="$1"; remote="$2"
  if [ -d "deploy/$remote" ]; then
    printf '  %-23s http://localhost:%s/%s/\n' "$g" "$PORT" "$remote"
    pub="$(public_url "$g")"
    if [ -n "$pub" ]; then
      printf '  %-23s \033[32mdeployed -> https://%s\033[0m\n' '' "$pub"
    fi
  fi
done
echo ""
echo "Press Ctrl+C to stop."
exec node --watch tools/devserver.mjs "${PORT}"
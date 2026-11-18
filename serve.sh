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

echo "Serving $(pwd) at http://localhost:${PORT}/"
echo ""
echo "  Portal:                 http://localhost:${PORT}/"
# Games with a public deployment twin get an extra line showing it.
# Update this map (and deploy.sh GAMES) when a new game ships.
public_url() {
  case "$1" in
    lunarpatrol)  echo 'lunp.dunaway.io' ;;
    platinumbelt) echo 'cola.dunaway.io' ;;
    regolith)     echo 'rego.dunaway.io' ;;
    hivestrike)   echo 'hist.dunaway.io' ;;
    *)            echo '' ;;
  esac
}
for g in phix pointdefense lunarpatrol platinumbelt regolith hivestrike; do
  if [ -d "$g" ]; then
    printf '  %-23s http://localhost:%s/%s/\n' "${g}" "${PORT}" "${g}"
    pub="$(public_url "$g")"
    if [ -n "$pub" ]; then
      printf '  %-23s \033[32mdeployed -> https://%s\033[0m\n' '' "$pub"
    fi
  fi
done
echo ""
echo "Press Ctrl+C to stop."
exec node tools/devserver.mjs "${PORT}"
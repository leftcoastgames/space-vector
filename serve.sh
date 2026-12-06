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
# The game list comes from tools/games.mjs (--tsv) — the ONE table, shared
# with deploy.sh and build.mjs. Update that file when a game ships.
while IFS='|' read -r g remote container url; do
  if [ -d "deploy/$remote" ]; then
    printf '  %-23s http://localhost:%s/%s/\n' "$g" "$PORT" "$remote"
    printf '  %-23s \033[32mdeployed -> %s\033[0m\n' '' "$url"
  fi
done < <(node tools/games.mjs --tsv)
echo ""
echo "Press Ctrl+C to stop."
exec node --watch tools/devserver.mjs "${PORT}"
#!/usr/bin/env bash
# tools/build-all.sh — full pipeline: data -> embedded TS -> tsc -> browser bundle -> preview page -> tests
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/compile-data.mjs
node tools/embed-data.mjs
./node_modules/.bin/tsc -p tsconfig.json
mkdir -p browser
./node_modules/.bin/esbuild src/browser.ts --bundle --format=iife --minify --outfile=browser/bundle.js --log-level=warning
node tools/build-preview.mjs
node test/determinism.test.mjs
echo "BUILD OK"

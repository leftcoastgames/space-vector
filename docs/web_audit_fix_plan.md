# Web audit fix plan — dunaway.io (audit 2026-12-10)

Plan for fixing every finding in [audit_20261210.md](./audit_20261210.md).
Owner decisions recorded 2026-12-12: MOTD content stays as is; HTML gets a
60 s edge TTL with a purge-on-deploy hook; the music gets an Opus re-encode
(after the lazy-load); the sitemap lists every live URL ("coming soon"
titles stay off it, noted with a comment); the hub's touch hints become a
single chip; this plan file itself is kept in docs/.

Audit facts corrected during planning (they change the fixes):

- `lunar-joyride.mp3` is **already an 80 kbps stereo MP3** (196 s, 1.98 MB).
  Re-encoding cannot give the audit's "70–80%"; the real win is loading the
  music **on the first user gesture** (today `preload()` holds `gameLoaded`
  until the whole file lands). Opus ~48 kbps (~1.1 MB) is the follow-up.
- "Mobile home auto-starts Point Defense" was the audit's click-probe firing
  at a planet (`openGame` only runs on FIRE — hub.ts). `webcheck` loads with
  no input and verifies.
- The hub's imports are static ESM; the waterfall is real but the fix is
  `modulepreload` + script placement, not code-splitting.

## Phases

### Phase 0 — measurement gate (lands first)
`tools/webcheck.mjs` (Playwright + axe-core, dev-only): hub, `/list/` and
every game, desktop unthrottled + mobile 390×844 touch (Slow-4G + 4x CPU via
CDP). Records FCP/LCP(+element)/CLS(+shift sources)/TBT, request count and
transfer bytes, axe violations, the viewport rule. `--gate` compares against
`tools/results/webcheck-baseline.json` (tracked, like perf-baseline.json).

### Phase 1 — P0
1. **a11y** — swatch `aria-label`/`aria-pressed`/`type=button` (+color names
   in `hub/names.ts`), `<label for="st-name">`, `<main>` on every page, real
   visually-hidden `<h1>`, fatal `<h1>`→`<h2>`, dialogs/nav roles with
   `visibility` toggles, `maximum-scale=1, user-scalable=no` removed,
   `touch-action` scoped to the game surface. Contract change: `restructure()`
   hoists `#sv-main` into `<main>` when present (v7.1, one line).
2. **caching** — nginx `map $arg_v`: `?v=` assets ship
   `public, max-age=31536000, immutable`; everything else stays `no-cache`;
   `gzip_types` += `text/javascript`; `motd.txt` gets 1 h; deploy.sh smoke
   checks `immutable`.
3. **build** — `modulepreload` injection from the module graph (hashed like
   script srcs), favicon stamping into every deploy, one-hash assertion for
   the seven `phaser4.min.js` copies, `sitemap.xml`/`robots.txt` generation
   (hub + per game; "coming soon" titles intentionally absent — comment says
   so).
4. **load sequencing** — `phaser4.min.js` deferred; the module entry moves
   into `<head>`; the hub gets a static boot skeleton removed on first
   render. Game loading overlays paint before Phaser downloads.
5. **PeriLune music** — lazy-load on `startGame()` (failure = silent, never
   fatal); then Opus `.ogg` + MP3 fallback via Phaser's multi-URL loader.
6. **SEO** — per-game `description` in `tools/games.mjs` (the ONE table);
   shell renders description/canonical/OG/Twitter/`VideoGame` JSON-LD; hub
   title becomes "Left Coast Games — Solar System" + metadata; `/list/`,
   terms, privacy get description/canonical; `tools/ogshots.mjs` renders
   committed 1200×630 `og.png` per game + hub; `favicon.ico` at every origin.
7. **MOTD** — plain `fetch('motd.txt')` (no cache-buster).
8. **game-page CLS** — root-caused with webcheck shift sources, then fixed
   (pre-boot box reservation and/or hidden-under-overlay gating); gate
   CLS < 0.1.
9. **hub touch hints** — coarse pointers get ONE hint at a time as a centered
   chip above the game view (the old top-right list collided with the planet
   banner).

### Phase 2 — P1
- HTML edge TTL: `public, max-age=0, must-revalidate, s-maxage=60`; deploy.sh
  purges the zone when `deploy.local.json` carries `cfApiToken`/`cfZoneId`.
- Security headers in both nginx confs (XFO, Permissions-Policy,
  Referrer-Policy, CSP), mirrored into the dev servers so `smoke`'s
  zero-console-error rule exercises the CSP.
- Shared asset origin: REJECTED — breaks the self-contained/offline
  convention. Instead: the hub's nginx 301s `/lunp/phaser4.min.js` (etc.) to
  the apex copy, so hosted games reuse the hub's cached engine (safe under
  the one-hash assertion).

### Phase 3 — owner checklist (Cloudflare dashboard)
www DNS + redirect rule; Browser Cache TTL → Respect Existing Headers
(done 2026-12-12); a Compression Rule for zstd on JS (done — the old Brotli
toggle no longer exists; Rules → Compression Rules, verified
`content-encoding: zstd`); the HTML Cache Rule (done — `cf-cache-status:
HIT`); review challenge aggressiveness + WAF skip rule for link-preview bots
(Bot Fight Mode still on at the time of writing — it injects the per-page
`jsd` script); docs updates (`website_setup.md`, `solar_system.md`
§11.1/§21, README). robots.txt needs nothing: AI Crawl Control's Bot
Preference Sync PREPENDS its managed block to the origin file, so the
generated Sitemap lines are served alongside Cloudflare's AI policy.

## Gates after each phase
`npm run typecheck` → `npm run build` → `npm run smoke` → `embedtest` →
`standardizetest` → `scenecheck` → `webcheck --gate` → deploy.

# Roadmap

The dev flow (AGENTS.md §7) is a one-way street: brainstorm docs
(unstandardized, kebab-case, made as needed) → this file (the
standardized map) → feature issues (the atoms) → a feature branch
(`standards/tools/pr.sh start <issue>` names and links it) → PR
(the flow gate) → main.

## Now

- [x] migrate to the tracker: this ROADMAP, the issues, the stub (#6)
- [x] stand up release.yml — the CI-driven release (#7; landed 2026-12-19)
- [x] hand-roll the map gate (#12): `tools/projectmap.mjs` (the TS-aware
      §2 audit over the `games/<name>/` monorepo + shared) and the
      generated `docs/PROJECT_MAP.md`, wired into `check`
- [x] hand-roll the a11y gate (#11): `tools/a11ygate.mjs` (axe-core over
      every deployed page, zero serious/critical + zoom-lock), wired
      into `check` after `build`
- [x] the screen-reader tiers (#27/#28): the shell announces fatal and
      loading, every canvas is named, the hub menu/dialog are AT-real,
      the `svAnnounce` live-region contract is wired through all seven
      scenes, and the a11y gate asserts the invariants
- [x] v1.0.0 (#38): the arcade declared — the hub–game contract is
      stable; the unified game is a separate product with its own line
- [x] v1.1.0 (#44): every gate family on — credits (#13), tests (#15),
      the universal comment-law audit (#25), the source loop (#22)
- [x] the README/docs-site pass (#19/#21): the hero law, the capture,
      the docs site (the RTD pipeline fixed in #48)

## Next

- [x] the coming-soon rule (#70/#71/#72): a deployed game is publicly
      reachable only through its hub-web route — the encabulator route
      shipped back out (it leaked live), the hub bodies rebuilt to the
      vision (the encabulator station in solar orbit with solar panels;
      the Schuss and RIG moon pair around Phix), and the sitemap and
      structured data stopped advertising coming-soon titles
- [x] the three new cabinets (#60/#61/#59/#63): the encabulator revival,
      the Schuss first draft and the RIG first draft — all landed, all
      coming soon (staged dark) until their launch routes ship
- [ ] v2.0.0: the accepted save reset (the origin move) costs a major —
      tag by release.sh at close-out

## Later

- the per-game blind-playability design (#29–#35, the Tier 3 issues):
  open, sequenced after the open wave — the announcer contract is the
  substrate they build on

- the design bible (`docs/space-vector-design-doc.md`) describes the
  future unified game — a separate product with its own version line;
  the tiles-unlock checklist lives in the README ("Live, unlisted" games)
- offer the TS skin of the map generator back to standards/tools
  upstream (the repo-local mapper is the working reference)


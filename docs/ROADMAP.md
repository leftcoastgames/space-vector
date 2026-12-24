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

## Next

- [ ] the tests gate (#15): hand-roll or re-scope the stub

## Later

- the arcade sits in the inactive lane; the design bible is
  `docs/space-vector-design-doc.md`, the tiles-unlock checklist lives
  in the README ("Live, unlisted" games)
- offer the TS skin of the map generator back to standards/tools
  upstream (the repo-local mapper is the working reference)


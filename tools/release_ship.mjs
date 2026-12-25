/**
 * release_ship — mirror the staged build into the live web root.
 * Produces: /srv/web (the runner's compose bind mount of ~/opt/web) made an exact mirror of deploy/ — the copy IS the deploy; --dry-run previews the rsync.
 * Consumes: deploy/ (npm run build first) and the web-root bind mount; deploy.sh stays the manual override/rollback path.
 */
// release_ship.mjs — mirror the staged build into the live web root.
//
// The release half of the deploy ritual (issue #23, ruled 2026-12-19):
// a tagged release ships deploy/ straight into the web root the
// space-vector runner carries at /srv/web (the compose bind mount of
// ~/opt/web on the server — nginx serves it, so the copy IS the deploy).
//
// Mirror semantics, exactly deploy.sh's rsync per remote, minus ssh:
//   - the remotes are the GAMES table (tools/games.mjs — the ONE table)
//     plus `site`;
//   - files present in deploy/<remote>/ are copied over; files in the
//     live dir that the stage lacks are deleted; dotfiles are excluded;
//   - the parent dir and every path outside the table's remotes are
//     NEVER touched — the web root is shared with other projects.
//
// Container lifecycle (create/reload) stays deploy.sh's manual job: a
// release only ever swaps static files, and nginx picks those up live.
//
// Usage:
//   node tools/release_ship.mjs --dry-run     # print the plan, write nothing
//   node tools/release_ship.mjs               # ship
//   RELEASE_WEB_ROOT=/tmp/fake-root node tools/release_ship.mjs --dry-run

import { readdirSync, statSync, existsSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from './games.mjs';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const STAGE = process.env.RELEASE_STAGE ?? join(ROOT_DIR, 'deploy');
const WEB_ROOT = process.env.RELEASE_WEB_ROOT ?? '/srv/web';
const DRY = process.argv.includes('--dry-run');

const remotes = [...GAMES.map((g) => g.remote), 'site'];

/** every file under dir, as repo-relative paths; dotfiles excluded */
function walk(dir, prefix = '') {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push(rel);
  }
  return out;
}

const plan = [];
let copies = 0, deletes = 0;

for (const remote of remotes) {
  const stageDir = join(STAGE, remote);
  const liveDir = join(WEB_ROOT, remote);
  if (!existsSync(stageDir)) {
    console.error(`release_ship: deploy/${remote}/ missing — run npm run build first`);
    process.exit(1);
  }
  const staged = new Set(walk(stageDir));
  const live = new Set(walk(liveDir));
  for (const rel of staged) if (!live.has(rel)) plan.push(['copy', remote, rel]);
  for (const rel of staged) if (live.has(rel)) plan.push(['copy', remote, rel]); // unconditional overwrite
  for (const rel of live) if (!staged.has(rel)) plan.push(['delete', remote, rel]);
}

copies = plan.filter(([op]) => op === 'copy').length;
deletes = plan.filter(([op]) => op === 'delete').length;

console.log(`release_ship: ${DRY ? 'PLAN (dry-run)' : 'SHIPPING'} — ${remotes.length} remotes, ${copies} copies, ${deletes} deletes`);
for (const remote of remotes) {
  const c = plan.filter(([op, r]) => op === 'copy' && r === remote).length;
  const d = plan.filter(([op, r]) => op === 'delete' && r === remote).length;
  console.log(`  ${remote.padEnd(14)} +${c} -${d}`);
}
if (DRY) {
  for (const [op, remote, rel] of plan.slice(0, 40)) console.log(`    ${op.padEnd(7)} ${remote}/${rel}`);
  if (plan.length > 40) console.log(`    … and ${plan.length - 40} more`);
  console.log('release_ship: dry-run — nothing written');
  process.exit(0);
}

for (const [op, remote, rel] of plan) {
  const livePath = join(WEB_ROOT, remote, rel);
  if (op === 'copy') {
    mkdirSync(join(livePath, '..'), { recursive: true });
    copyFileSync(join(STAGE, remote, rel), livePath);
  } else {
    rmSync(livePath);
  }
}
console.log(`release_ship: shipped ${copies} files into ${WEB_ROOT} (${deletes} stale removed)`);

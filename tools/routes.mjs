/**
 * routes — the dev route table shared by every local server (devserver.mjs via serve.sh, and hub-devkit/serve.mjs).
 * Produces: the hubPath -> deploy-folder aliases (/lunp/ /cola/ /pdef/ /phix/ ...) read from the staged hub build, so the overlay iframe src is identical dev and live.
 * Consumes: deploy/hub/system.js (BODIES[].hubPath -> dir) and tools/games.mjs remoteOf (perilune ships as lunarpatrol).
 */
// routes.mjs — the dev route table shared by every local server
// (tools/devserver.mjs via serve.sh, and hub-devkit/serve.mjs). The hub's
// overlay opens games at their hubPath (/lunp/ /cola/ /pdef/ /phix/ —
// hub/system.ts BODIES); on the server nginx aliases those to each game's
// deploy folder (tools/games.mjs remoteOf — perilune ships as `lunarpatrol`).
// Local servers must alias the same way, or every game whose folder name
// differs from its hubPath 404s inside the overlay (phix is the only one
// whose names coincide, which is exactly the bug this table fixes).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { remoteOf } from './games.mjs';

/** hubPath -> deploy folder, read from the staged hub build (one source of truth). */
export async function loadRoutes(deployRoot) {
    const routes = { '/hub/': 'hub' };
    try {
        const sys = await import(pathToFileURL(join(deployRoot, 'hub', 'system.js')).href);
        for (const b of sys.BODIES ?? []) {
            if (b.hubPath && b.dir) routes[b.hubPath] = remoteOf(b.dir);
        }
    } catch (e) {
        console.error(`routes: ${join(deployRoot, 'hub', 'system.js')} unreadable (${e.message}) — only /hub/ will resolve; run npm run build`);
    }
    return routes;
}

/** Longest-prefix match of a URL path against the table (null: no alias). */
export function matchRoute(routes, path) {
    for (const route of Object.keys(routes).sort((a, b) => b.length - a.length)) {
        if (path === route || path.startsWith(route)) {
            return { remote: routes[route], rest: path.slice(route.length) || '/' };
        }
    }
    return null;
}

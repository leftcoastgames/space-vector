/**
 * devserver — the zero-dependency dev static server for deploy/.
 * Produces: local URLs matching production (deploy/ served with Cache-Control: no-store so rapid edit/reload never mixes old and new code) plus the repo-root dev portal at /.
 * Consumes: tools/routes.mjs (the hubPath alias table, hot-reloaded on the hub build's mtime) and deploy/ (run npm run build first).
 */
// Zero-dependency dev static server for the SPACE_VECTOR arcade.
// Serves deploy/ — the staged build (tools/build.mjs), an exact mirror of the
// game folders on server:~/opt/web/ — so local URLs match production, and
// sends Cache-Control: no-store so rapid edit/reload cycles never serve stale
// modules (the browser-cache trap that produces mixed old/new code).
// `/` serves the dev portal (index.html at the repo root) — a page that must
// never ship, so it is not part of deploy/.
//
// Usage: node tools/devserver.mjs [port]     (default 8000; npm run build first)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRoutes, matchRoute } from './routes.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(REPO, 'deploy');
const PORT = Number(process.argv[2]) || 8000;

if (!existsSync(ROOT)) {
    console.error(`devserver: ${ROOT} does not exist — run npm run build first.`);
    process.exit(1);
}
// the hub's overlay opens games at their hubPath (/lunp/ …); those must alias
// to the deploy folders here exactly like nginx does on the server.
// Live: the table reloads whenever deploy/hub/system.js changes on disk — a
// rebuild that adds a planet updates the routes with no server restart.
let ROUTES = await loadRoutes(ROOT);
let ROUTES_MTIME = 0;
try { ROUTES_MTIME = (await stat(join(ROOT, 'hub', 'system.js'))).mtimeMs; } catch { /* not staged */ }
/** The route table, rebuilt whenever the staged hub build's mtime moves. */
async function routes() {
    try {
        const { mtimeMs } = await stat(join(ROOT, 'hub', 'system.js'));
        if (mtimeMs !== ROUTES_MTIME) { ROUTES_MTIME = mtimeMs; ROUTES = await loadRoutes(ROOT); }
    } catch { /* keep the last good table */ }
    return ROUTES;
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8'
};

// the security headers production sends (hub/nginx.conf /
// tools/nginx/game-container.conf) — mirrored here so smoke/webcheck run
// against the real CSP and any violation shows up locally, not live. Keep the
// three in sync.
const SECURITY_HEADERS = {
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; worker-src 'self' blob:; frame-ancestors 'self' https://*.dunaway.io; base-uri 'self'; form-action 'self'; object-src 'none'",
};

const server = createServer(async (req, res) => {
    try {
        let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (path.endsWith('/')) path += 'index.html';
        path = normalize(path).replace(/^(\.\.[/\\])+/, '');
        // the portal lives outside deploy/ (never ships); everything else is
        // the staged build — with the hub's game routes aliased to their
        // deploy folders (the overlay opens /lunp/, not /lunarpatrol/)
        const portal = path === '/index.html';
        const hit = matchRoute(await routes(), path);
        const file = portal
            ? join(REPO, 'index.html')
            : hit ? join(ROOT, hit.remote, hit.rest)
                  : join(ROOT, path);
        if (!portal && !file.startsWith(ROOT)) throw new Error('forbidden');
        const body = await readFile(file);
        res.writeHead(200, {
            'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
        });
        res.end(body);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('not found');
    }
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Serving ${ROOT} (== server:~/opt/web/) at http://localhost:${PORT}/ (no-store)`);
    console.log(`  routes: ${Object.keys(ROUTES).join(' ')}`);
    console.log('Press Ctrl+C to stop.');
});
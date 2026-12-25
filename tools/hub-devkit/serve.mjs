/**
 * serve — the dev static server mirroring the live nginx layout.
 * Produces: the hub at / and each game at its hubPath, so the overlay iframe src is identical in dev and live.
 * Consumes: deploy/hub/system.js (the route table's one source of truth) and deploy/.
 */
// serve.mjs — dev static server for the hub + the game overlay routes.
// Mirrors the live nginx layout (docs §11): the hub at /, each game at its
// hubPath (/lunp/ /cola/ /pdef/ /phix/) so the overlay iframe src is
// identical in dev and live. The route table comes from the built
// deploy/hub/system.js (BODIES[].hubPath -> dir) — one source of truth.
//
//   node tools/hub-devkit/serve.mjs [deployRoot] [port]   (defaults: deploy 8090)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { loadRoutes, matchRoute } from '../routes.mjs';

const ROOT = resolve(process.argv[2] ?? 'deploy');
const PORT = Number(process.argv[3] ?? 8090);

const SYS_FILE = join(ROOT, 'hub', 'system.js');
let ROUTES = await loadRoutes(ROOT);
let ROUTES_MTIME = 0;
try { ROUTES_MTIME = (await stat(SYS_FILE)).mtimeMs; } catch { /* not staged */ }
/** The route table, rebuilt whenever the staged hub build's mtime moves. */
async function routes() {
    try {
        const { mtimeMs } = await stat(SYS_FILE);
        if (mtimeMs !== ROUTES_MTIME) { ROUTES_MTIME = mtimeMs; ROUTES = await loadRoutes(ROOT); }
    } catch { /* keep the last good table */ }
    return ROUTES;
}
// self-check: every aliased folder must exist in the staged deploy — a stale
// build is the difference between "every game loads" and "only phix loads"
for (const [route, remote] of Object.entries(ROUTES)) {
    if (!existsSync(join(ROOT, remote))) {
        console.error(`serve: route ${route} -> deploy/${remote}/ is missing — run npm run build`);
        process.exitCode = 2;
    }
}

const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
    '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json', '.txt': 'text/plain',
};

// the security headers production sends (hub/nginx.conf /
// tools/nginx/game-container.conf) — mirrored here so the harnesses run
// against the real CSP. Keep the three in sync.
const SECURITY_HEADERS = {
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; worker-src 'self' blob:; frame-ancestors 'self' https://*.dunaway.io; base-uri 'self'; form-action 'self'; object-src 'none'",
};

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
        let path = decodeURIComponent(url.pathname);
        const hit = matchRoute(await routes(), path);
        // no alias match: fall through to the literal deploy path (games not
        // in the hub — regolith, hivestrike — live at their remote names)
        const dir = hit ? hit.remote : null;
        console.error(`[dbg] ${path} hit=${JSON.stringify(hit)} dir=${dir}`);
        let rel = normalize((hit ? hit.rest : path) || '/');
        rel = rel.replace(/^([.][.][/\\])+/, '');
        if (rel === '/' || rel === '') rel = '/index.html';
        const base = join(ROOT, dir ?? '');
        let file = join(base, rel);
        if (!file.startsWith(base)) { res.writeHead(403); res.end(); return; }
        let data;
        try {
            data = await readFile(file);
        } catch (e) {
            // a directory-style URL (no extension, or a trailing slash)
            // resolves to its index.html — and the MIME lookup must follow
            if (extname(file) === '' || path.endsWith('/')) {
                file = join(file, 'index.html');
                data = await readFile(file);
            } else throw e;
        }
        res.writeHead(200, {
            'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
            'Cache-Control': 'no-store',
            ...SECURITY_HEADERS,
        });
        res.end(data);
    } catch (e) {
        console.error(`[dbg] THREW: ${e && e.message} at ${e && e.stack ? e.stack.split('\n')[1] : ''}`);
        res.writeHead(404); res.end('not found');
    }
});
server.listen(PORT, '127.0.0.1', () => {
    console.log(`hub dev server: http://127.0.0.1:${PORT}/hub/  routes: ${Object.keys(ROUTES).join(' ')}`);
});

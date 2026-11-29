#!/usr/bin/env node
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
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(REPO, 'deploy');
const PORT = Number(process.argv[2]) || 8000;

if (!existsSync(ROOT)) {
    console.error(`devserver: ${ROOT} does not exist — run npm run build first.`);
    process.exit(1);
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

const server = createServer(async (req, res) => {
    try {
        let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (path.endsWith('/')) path += 'index.html';
        path = normalize(path).replace(/^(\.\.[/\\])+/, '');
        // the portal lives outside deploy/ (never ships); everything else is
        // the staged build
        const portal = path === '/index.html';
        const file = portal ? join(REPO, 'index.html') : join(ROOT, path);
        if (!portal && !file.startsWith(ROOT)) throw new Error('forbidden');
        const body = await readFile(file);
        res.writeHead(200, {
            'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
            'Cache-Control': 'no-store'
        });
        res.end(body);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        res.end('not found');
    }
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`Serving ${ROOT} (== server:~/opt/web/) at http://localhost:${PORT}/ (no-store)`);
    console.log('Press Ctrl+C to stop.');
});
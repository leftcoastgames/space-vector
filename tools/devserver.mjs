#!/usr/bin/env node
// Zero-dependency dev static server for the SPACE_VECTOR arcade.
// Sends Cache-Control: no-store so rapid edit/reload cycles never serve
// stale modules (the browser-cache trap that produces mixed old/new code).
//
// Usage: node tools/devserver.mjs [port]     (default 8000)

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.argv[2]) || 8000;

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
        const file = join(ROOT, path);
        if (!file.startsWith(ROOT)) throw new Error('forbidden');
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
    console.log(`Serving ${ROOT} at http://localhost:${PORT}/ (no-store)`);
    console.log('Press Ctrl+C to stop.');
});
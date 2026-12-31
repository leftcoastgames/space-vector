#!/usr/bin/env node
// tools/build-preview.mjs — inline the browser bundle into the preview HTML page
// and write it to the download folder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const bundle = fs.readFileSync(path.join(ROOT, 'browser', 'bundle.js'), 'utf8');
const tpl = fs.readFileSync(path.join(ROOT, 'tools', 'preview-template.html'), 'utf8');
const html = tpl.replace('/*__BUNDLE__*/', () => bundle);
const outDir = '/home/z/my-project/download/technobabble';
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'preview.html'), html);
console.log('wrote', path.join(outDir, 'preview.html'), (html.length / 1024).toFixed(1) + 'KB');

/**
 * projectmap — the project map generator for the games/<name>/ monorepo.
 * Produces: docs/PROJECT_MAP.md — every source module's 3-line doc header and its documented functions, classes and methods, plus the comment-law verdict (strict: any violation writes nothing and exits 1).
 * Consumes: tools/games.mjs (the ONE table — the game roots), games/<name>/*.ts, shared/*.ts.
 */
// The comment law (AGENTS.md §2, the TS/JS skin) this audits:
//   line 1 opens the module header: exactly three `* ` content lines
//   (name · Produces: … · Consumes: …); every exported function, exported
//   class and class method carries a `/** … */` one-liner directly above
//   (constructor exempt). Mirrors the canonical generators in standards/tools
//   (projectmap.ts / projectmap_mjs.mjs), adapted to the monorepo roots.
//
//   node tools/projectmap.mjs            → lint + write docs/PROJECT_MAP.md
//   node tools/projectmap.mjs --check    → lint + verify the map is fresh
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GAMES } from './games.mjs';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const MODULE_DOC_LINES = 3;
// column-0 declarations only (the repo never indents top-level decls)
const EXPORT_FUNCTION = /^(?:export )?(?:async )?function ([a-zA-Z_$][\w$]*)[<(]/;
const EXPORT_CLASS = /^export class ([A-Z][\w$]*)/;
// class members sit at 4 spaces here (2 allowed for fleet parity, 8 for the
// occasional over-indented method — hivestrike's create()); the guards in
// parseFile drop call statements, arrow callbacks and control heads
const METHOD = /^ {2,8}(?:(?:override|private|public|protected|readonly|get|set|async|static)\s+)*([a-zA-Z_$][\w$]*)\(/;
const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'constructor']);
const EXPORT_TYPE = /^export (interface|type) /;

/** Every .ts file under the game roots + shared/, sorted for stable output. */
function listModules() {
    const roots = [...new Set([...GAMES.map((g) => g.dir), 'shared'])];
    const paths = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            const p = join(dir, e.name);
            // the per-game sv-core.ts SYMLINKS are skipped (isFile() is false
            // for a link): one source under shared/, no drift in the map
            if (e.isSymbolicLink()) continue;
            if (e.isDirectory()) walk(p);
            else if (e.isFile() && e.name.endsWith('.ts')) paths.push(p);
        }
    };
    for (const r of roots) walk(join(ROOT, r));
    return paths.sort().map((p) => relative(ROOT, p));
}

/** The first block comment in the file, iff it has exactly three content lines. */
function parseModuleDoc(lines) {
    if (lines[0]?.trim() !== '/**') return undefined;
    const body = [];
    for (let i = 1; i < lines.length; i++) {
        const t = lines[i].trim();
        if (t === '*/') break;
        if (!t.startsWith('* ')) return undefined;
        body.push(t.slice(2));
    }
    return body.length === MODULE_DOC_LINES ? body : undefined;
}

/** The one-line doc on the line directly above index, or undefined. */
function docAbove(lines, index) {
    if (index === 0) return undefined;
    const m = /^\/\*\* (.*) \*\/$/.exec(lines[index - 1].trim());
    return m ? m[1] : undefined;
}

/** The parameter text from a declaration line; "…" when the signature spans lines. */
function signatureParams(line) {
    const open = line.indexOf('(');
    if (open === -1) return '';
    const close = line.indexOf(')', open);
    if (close === -1) return '…';
    return line.slice(open + 1, close).replace(/\s+/g, ' ').trim();
}

/** Parses one module into an entry, or reports every docstring violation. */
function parseFile(path, rel) {
    const lines = readFileSync(path, 'utf8').split('\n');
    const violations = [];
    const doc = parseModuleDoc(lines);
    if (doc === undefined) {
        violations.push(`${rel}:1 — module header must be exactly ${MODULE_DOC_LINES} /** lines (name · Produces · Consumes)`);
    }
    const entry = { rel, doc: doc ?? ['', '', ''], functions: [], classes: [] };
    let cls = null;
    let inTypeBody = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const t = line.trim();
        if (inTypeBody) {
            if (t === '}') inTypeBody = false;
            continue;
        }
        if (EXPORT_TYPE.test(line) && t.endsWith('{')) {
            inTypeBody = true;
            continue;
        }
        const asClass = EXPORT_CLASS.exec(line);
        if (asClass) {
            const d = docAbove(lines, i);
            if (d === undefined) violations.push(`${rel}:${i + 1} — class ${asClass[1]} has no one-liner`);
            else {
                cls = { name: asClass[1], doc: d, methods: [] };
                entry.classes.push(cls);
            }
            continue;
        }
        const asFn = EXPORT_FUNCTION.exec(line);
        if (asFn) {
            const d = docAbove(lines, i);
            if (d === undefined) violations.push(`${rel}:${i + 1} — function ${asFn[1]} has no one-liner`);
            else {
                entry.functions.push({ name: asFn[1], params: signatureParams(line), doc: d });
                cls = null;
            }
            continue;
        }
        const asMethod = METHOD.exec(line);
        if (asMethod) {
            const name = asMethod[1];
            if (CONTROL.has(name)) continue;
            // call statements end ";" or "," — only definitions end "{" (body
            // open) or "(" (a signature spanning lines)
            if (!t.endsWith('{') && !t.endsWith('(')) continue;
            // arrow callbacks (`setTimeout(() => {`) end "{" too — a real
            // definition never carries "=>"
            if (t.includes('=>')) continue;
            const d = docAbove(lines, i);
            if (d === undefined) violations.push(`${rel}:${i + 1} — method ${name} has no one-liner`);
            else {
                const m = { name, params: signatureParams(line), doc: d };
                if (cls) cls.methods.push(m);
                else entry.functions.push(m);
            }
        }
    }
    if (violations.length > 0) return { kind: 'bad', violations };
    return { kind: 'ok', module: entry };
}

/** Renders the whole map as markdown from parsed modules. */
function renderMap(mods) {
    const out = [
        '# Project Map — generated module map',
        '',
        '> GENERATED by `tools/projectmap.mjs` (in `npm run check`) — do not hand-edit.',
        '> The comment law is AGENTS.md §2: every module carries the 3-line header,',
        '> every function/class/method a one-line purpose, with its location.',
        '',
    ];
    for (const m of mods) {
        out.push(`## ${m.rel}`, '');
        for (const d of m.doc) out.push(d);
        out.push('');
        for (const c of m.classes) {
            out.push(`- **class ${c.name}** — ${c.doc}`);
            for (const mm of c.methods) out.push(`  - \`${mm.name}(${mm.params})\` — ${mm.doc}`);
        }
        for (const f of m.functions) out.push(`- \`${f.name}(${f.params})\` — ${f.doc}`);
        out.push('');
    }
    return out.join('\n');
}

/** The entry: audit mode writes nothing and exits 1 on any violation; generator mode rewrites docs/PROJECT_MAP.md. */
function main() {
    const checkMode = process.argv.includes('--check');
    const results = listModules().map((rel) => parseFile(join(ROOT, rel), rel));
    const bad = results.filter((r) => r.kind === 'bad');
    if (bad.length > 0) {
        const all = bad.flatMap((b) => b.violations);
        console.error(`projectmap: ${all.length} comment-law violation(s) in ${bad.length} module(s) — map NOT written:`);
        for (const v of all) console.error(`  - ${v}`);
        process.exit(1);
    }
    const mods = results.map((r) => r.module);
    const content = renderMap(mods);
    if (checkMode) {
        const mapPath = join(ROOT, 'docs', 'PROJECT_MAP.md');
        const existing = existsSync(mapPath) ? readFileSync(mapPath, 'utf8') : null;
        if (existing !== content) {
            console.error('projectmap: docs/PROJECT_MAP.md is stale — regenerate (node tools/projectmap.mjs)');
            process.exit(1);
        }
        console.log(`projectmap: check OK — ${mods.length} modules, map fresh`);
        return;
    }
    mkdirSync(join(ROOT, 'docs'), { recursive: true });
    writeFileSync(join(ROOT, 'docs', 'PROJECT_MAP.md'), content);
    console.log(`projectmap: wrote docs/PROJECT_MAP.md — ${mods.length} modules`);
}

main();

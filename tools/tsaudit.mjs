/**
 * tsaudit — the strict-annotation audit layered on top of tsc.
 * Produces: the verdict that every function carries an explicit return type, no `any` is used, and every assertion (!/as) is justified by a trailing reason.
 * Consumes: games/<name>/*.ts + shared/*.ts sources through a hand-rolled tokenizer (not the compiler).
 */
// Strict-annotation audit for the TypeScript sources of the six games.
//
// `tsc` enforces the compiler side (strict, noImplicitAny, strictNullChecks,
// noUnusedLocals ...), but it has no flag for the rules this repo adds on top:
//
//   1. no explicit `any`, no `enum` (string-literal unions compile to nothing),
//      no @ts-ignore / @ts-expect-error / @ts-nocheck
//   2. every function, method, getter/setter and block-bodied arrow function
//      carries an explicit return type
//   3. every non-null assertion (`x!`) and type assertion (`x as T`) has a
//      reason: a comment on the same line or directly above it
//
// Rule 2 relies on one style rule: an object type is always given a name
// (interface or type alias) and never written as the return type of a
// function type, so `=> {` always opens a function body. Expression-bodied
// arrows (`x => x * 2`) are exempt: the body is the type.
//
// The audit is a token scan, not a parse: TypeScript 7 ships no JavaScript
// compiler API, and the rules above only need identifiers, brackets and
// comments. Zero dependencies.
//
// Usage:
//   node tools/tsaudit.mjs [--games a,b,c] [--verbose] [--json]
// Exit code 1 on any violation.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLDIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(TOOLDIR, '..');
const ALL_GAMES = ['games/phix', 'games/pointdefense', 'games/platinumbelt', 'games/perilune', 'games/regolith', 'games/hivestrike', 'games/encabulator', 'games/schuss', 'games/rig'];

let games = ALL_GAMES;
let verbose = false;
let json = false;
for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--games') games = process.argv[++i].split(',');
    else if (a === '--verbose') verbose = true;
    else if (a === '--json') json = true;
    else { console.error('tsaudit: unknown arg ' + a); process.exit(2); }
}

// ---------------------------------------------------------------- tokenizer

const PUNCT = [
    '>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=',
    '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=',
    '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>', '${'
];
// words that can never be an identifier, so they can never name a function
const RESERVED = new Set([
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
    'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
    'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super',
    'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with',
    'let', 'static', 'yield', 'await'
]);
const VALUE_KEYWORDS = new Set(['this', 'super', 'true', 'false', 'null']);
const ID_START = /[\p{ID_Start}_$]/u;
const ID_CONT = /[\p{ID_Continue}$\u200C\u200D]/u;
const NUM = /^(0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(\d[\d_]*(\.[\d_]*)?|\.\d[\d_]*)([eE][+-]?\d[\d_]*)?n?)/;
const STATEMENT_HEADS = new Set(['if', 'while', 'for', 'with']);

/**
 * Splits source text into tokens ({ type, v, line }); comments are dropped but
 * recorded (comments[] keeps their line spans). Strings, template literals and
 * regex literals become single tokens with no text, so nothing inside them
 * can look like code. Openers get `.close`, closers get `.open` (token index).
 */
/** Hand-rolled tokenizer: code tokens, comment runs, and the open-bracket ( [ { ${ nesting. */
function tokenize(src) {
    const T = [];
    const comments = [];
    const open = [];              // indices of the open ( [ { ${
    let i = 0;
    let line = 1;
    const n = src.length;

    // Reads template text from `i` (just past ` or }); stops at the closing
    // backtick or at a `${` substitution.
    const templateSegment = () => {
        while (i < n) {
            const c = src[i];
            if (c === '\\') { if (src[i + 1] === '\n') line++; i += 2; continue; }
            if (c === '`') { i++; T.push({ type: 'tpl', v: '', line }); return; }
            if (c === '$' && src[i + 1] === '{') {
                i += 2;
                T.push({ type: 'punct', v: '${', line, open: -1, close: -1 });
                open.push(T.length - 1);
                return;
            }
            if (c === '\n') line++;
            i++;
        }
    };

    // True when the `/` at `i` continues an expression (division), false when
    // it opens a regex literal (start of a statement / operand position).
    const division = () => {
        const p = T[T.length - 1];
        if (!p) return false;
        if (p.type !== 'punct') return p.type !== 'regex';
        const before = (tok) => T[tok.open - 1];
        if (p.v === ')') {
            const b = before(p);
            return !(b && b.type === 'id' && STATEMENT_HEADS.has(b.v));
        }
        if (p.v === ']') return true;
        if (p.v === '}') {
            const b = T[p.open - 1];
            if (b && b.type === 'punct' && (b.v === ')' || b.v === '=>')) return false;   // block
            if (b && b.type === 'id' && (b.v === 'else' || b.v === 'do' || b.v === 'try' || b.v === 'finally')) return false;
            return true;                                                                     // object literal / class body
        }
        return false;
    };

    while (i < n) {
        const c = src[i];
        if (c === '\n') { line++; i++; continue; }
        if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') { i++; continue; }
        if (c === '/' && src[i + 1] === '/') {
            while (i < n && src[i] !== '\n') i++;
            comments.push({ start: line, end: line });
            continue;
        }
        if (c === '/' && src[i + 1] === '*') {
            const start = line;
            i += 2;
            while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line++; i++; }
            i += 2;
            comments.push({ start, end: line });
            continue;
        }
        if (c === '"' || c === "'") {
            i++;
            while (i < n && src[i] !== c) { if (src[i] === '\\') i++; else if (src[i] === '\n') break; i++; }
            i++;
            T.push({ type: 'str', v: '', line, open: -1, close: -1 });
            continue;
        }
        if (c === '`') { templateSegment(); continue; }
        if (c === '/') {
            if (division()) {
                T.push({ type: 'punct', v: '/', line, open: -1, close: -1 });
                i++;
                continue;
            }
            // regex literal: scan to the unescaped closing slash
            let j = i + 1;
            let inClass = false;
            let closed = false;
            for (; j < n; j++) {
                const r = src[j];
                if (r === '\\') { j++; continue; }
                if (r === '\n') break;
                if (r === '[') inClass = true;
                else if (r === ']') inClass = false;
                else if (r === '/' && !inClass) { j++; closed = true; break; }
            }
            if (!closed) {
                T.push({ type: 'punct', v: '/', line, open: -1, close: -1 });
                i++;
                continue;
            }
            while (j < n && ID_CONT.test(src[j])) j++;
            i = j;
            T.push({ type: 'regex', v: '', line, open: -1, close: -1 });
            continue;
        }
        if ((c >= '0' && c <= '9') || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
            const m = NUM.exec(src.slice(i));
            i += m[0].length;
            T.push({ type: 'num', v: m[0], line, open: -1, close: -1 });
            continue;
        }
        if (ID_START.test(c)) {
            let j = i + 1;
            while (j < n && ID_CONT.test(src[j])) j++;
            T.push({ type: 'id', v: src.slice(i, j), line, open: -1, close: -1 });
            i = j;
            continue;
        }
        let v = c;
        for (const p of PUNCT) {
            if (src.startsWith(p, i)) { v = p; break; }
        }
        i += v.length;
        const tok = { type: 'punct', v, line, open: -1, close: -1 };
        T.push(tok);
        if (v === '(' || v === '[' || v === '{' || v === '${') {
            open.push(T.length - 1);
        } else if (v === ')' || v === ']' || v === '}') {
            const o = open.pop();
            if (o !== undefined) {
                T[o].close = T.length - 1;
                tok.open = o;
                if (T[o].v === '${') templateSegment();
            }
        }
    }
    return { T, comments };
}

// ------------------------------------------------------------------- rules

// tokens that can precede a member name inside a class body or object literal
const MEMBER_POS = new Set([
    '{', ',', ';', '}', '*', 'async', 'get', 'set', 'static', 'public', 'private',
    'protected', 'readonly', 'override', 'abstract', 'declare'
]);

/** Audits one source file: per-function return types, any-use, and assertion justifications. */
function auditFile(src, rel) {
    const { T, comments } = tokenize(src);
    const lines = src.split('\n');
    const problems = [];
    const stat = { file: rel, lines: lines.length, functions: 0, missing: 0, bangs: 0, casts: 0, any: 0 };
    const assertions = [];

    const isId = (t) => t !== undefined && t.type === 'id';
    const isP = (t, v) => t !== undefined && t.type === 'punct' && t.v === v;
    const isName = (t) => isId(t) && !RESERVED.has(t.v);
    const isValueEnd = (t) => isName(t) || isP(t, ')') || isP(t, ']') || (isId(t) && VALUE_KEYWORDS.has(t.v));
    const at = (t) => `${rel}:${t.line}`;

    // nesting: enc[k] = index of the opener of the innermost bracket that
    // strictly contains token k (-1 at top level)
    const enc = new Array(T.length).fill(-1);
    const stack = [];
    for (let k = 0; k < T.length; k++) {
        const t = T[k];
        if (t.close >= 0) {                     // opener
            enc[k] = stack.length ? stack[stack.length - 1] : -1;
            stack.push(enc[k]);
        } else if (t.open >= 0) {               // closer
            enc[k] = stack.length ? stack.pop() : -1;
        } else {
            enc[k] = stack.length ? stack[stack.length - 1] : -1;
        }
    }

    // tokens inside a `type X = ...;` alias (no value-level arrows there)
    const alias = new Array(T.length).fill(false);
    for (let k = 0; k < T.length; k++) {
        if (isId(T[k]) && T[k].v === 'type' && isId(T[k + 1]) && (isP(T[k + 2], '=') || isP(T[k + 2], '<'))) {
            const level = enc[k];
            for (let j = k; j < T.length && enc[j] === level; j++) {
                alias[j] = true;
                if (isP(T[j], ';')) break;
            }
        }
    }

    // a comment on the token's line, or a block comment ending just above it
    const justified = (t) => comments.some((c) => c.start === t.line || c.end === t.line - 1);

    // `(` [...] `) : Type {`: the token before a body `{` ends the type
    // (`void`, `]`, `>`, `}` ...); a `{` right after `:`, `|`, `&`, `=>`,
    // `<`, `,` opens an inline object type instead.
    const typeEnd = (t) => t !== undefined && (t.type === 'id' || t.type === 'str' || t.type === 'num' ||
        isP(t, ')') || isP(t, ']') || isP(t, '}') || isP(t, '>') || isP(t, '>>') || isP(t, '>>>'));

    /**
     * Starting at the `:` that opens a return type, returns the index of the
     * `{` that opens the function body, or -1 when the declaration has no
     * body (a signature).
     */
    const bodyAfter = (j) => {
        let depth = 0;
        for (let k = j + 1; k < T.length; k++) {
            const t = T[k];
            if (t.type !== 'punct') continue;
            if (t.v === '{' && depth === 0 && typeEnd(T[k - 1])) return k;
            if (t.v === '(' || t.v === '[' || t.v === '<' || t.v === '{') {
                depth++;
            } else if (t.v === ')' || t.v === ']' || t.v === '>' || t.v === '}') {
                depth--;
                if (depth < 0) return -1;
            } else if (t.v === '>>') { depth -= 2; }
            else if (t.v === '>>>') { depth -= 3; }
            else if (t.v === ';' && depth === 0) return -1;
        }
        return -1;
    };

    // index of the `)` that closes the parameter list of the arrow at k, -1 for a bare identifier
    const arrowParams = (k) => {
        for (let j = k - 1; j >= 0 && enc[j] === enc[k]; j--) {
            if (isP(T[j], ')')) return j;
        }
        return -1;
    };

    const count = (hasBody) => { if (hasBody) stat.functions++; };

    for (let k = 0; k < T.length; k++) {
        const t = T[k];
        const prev = T[k - 1];

        // ---- rule 2: explicit return types -------------------------------
        if (isId(t) && t.v === 'function') {
            let j = k + 1;
            if (isP(T[j], '*')) j++;
            if (isId(T[j])) j++;
            if (isP(T[j], '(') && T[j].close >= 0) {
                const next = T[T[j].close + 1];
                if (isP(next, '{')) {
                    count(true);
                    stat.missing++;
                    problems.push(`${at(t)}  function without a return type`);
                } else if (isP(next, ':')) {
                    count(bodyAfter(T[j].close + 1) >= 0);
                }
            }
        } else if ((isName(t) || isP(t, ']')) && prev !== undefined && MEMBER_POS.has(prev.v) && (isP(T[k + 1], '(') || isP(T[k + 1], '<'))) {
            // method / getter / setter in a class body or object literal
            let j = k + 1;
            if (isP(T[j], '<')) {                     // skip <T, U extends V>
                let depth = 1;
                for (j++; j < T.length && depth > 0; j++) {
                    if (isP(T[j], '<')) depth++;
                    else if (isP(T[j], '>')) depth--;
                    else if (isP(T[j], '>>')) depth -= 2;
                    else if (isP(T[j], '>>>')) depth -= 3;
                    else if (isP(T[j], '>=')) depth--;
                }
            }
            const name = isP(t, ']') ? '[...]' : t.v;
            if (isP(T[j], '(') && T[j].close >= 0 && name !== 'constructor') {
                const next = T[T[j].close + 1];
                if (isP(next, '{')) {
                    count(true);
                    stat.missing++;
                    problems.push(`${at(t)}  method \`${name}\` without a return type`);
                } else if (isP(next, ':')) {
                    count(bodyAfter(T[j].close + 1) >= 0);
                }
            }
        } else if (isP(t, '=>') && isP(T[k + 1], '{') && !alias[k]) {
            // block-bodied arrow: the parameter list must be followed by `: Type`
            count(true);
            const c = arrowParams(k);
            if (c < 0 || !isP(T[c + 1], ':')) {
                stat.missing++;
                problems.push(`${at(t)}  arrow function without a return type`);
            }
        }

        // ---- rule 1 ------------------------------------------------------
        if (isId(t) && t.v === 'any' && !isP(prev, '.') && !isP(T[k + 1], ':') && !isP(T[k + 1], '(') && !isP(T[k + 1], '=')) {
            stat.any++;
            problems.push(`${at(t)}  \`any\` type`);
        }
        if (isId(t) && t.v === 'enum' && !isP(prev, '.') && !isP(T[k + 1], '(') && !isP(T[k + 1], ':') && !isP(T[k + 1], '=') && !isP(T[k + 1], ';') && !isP(T[k + 1], ',')) {
            problems.push(`${at(t)}  \`enum\` (use a string-literal union)`);
        }

        // ---- rule 3: justified assertions ----------------------------------
        if (isP(t, '!') && prev !== undefined && isValueEnd(prev)) {
            stat.bangs++;
            assertions.push({ kind: '!', line: t.line, ok: justified(t), text: lines[t.line - 1].trim() });
            if (!justified(t)) problems.push(`${at(t)}  non-null assertion without a reason comment`);
        }
        if (isId(t) && t.v === 'as' && prev !== undefined && isValueEnd(prev) && !(isId(T[k + 1]) && T[k + 1].v === 'const')) {
            // `import { A as B }` renames, it does not cast
            const clause = T[enc[k] >= 0 ? enc[k] : 0];
            const head = T[enc[k] - 1];
            const renames = clause !== undefined && isP(clause, '{') && head !== undefined && isId(head) && (head.v === 'import' || head.v === 'export');
            if (!renames) {
                stat.casts++;
                assertions.push({ kind: 'as', line: t.line, ok: justified(t), text: lines[t.line - 1].trim() });
                if (!justified(t)) problems.push(`${at(t)}  type assertion without a reason comment`);
            }
        }
    }

    lines.forEach((l, idx) => {
        if (/@ts-(ignore|expect-error|nocheck)/.test(l)) problems.push(`${rel}:${idx + 1}  suppression comment`);
    });

    return { stat, problems, assertions };
}

// ------------------------------------------------------------------ report

const results = [];
for (const game of games) {
    const dir = join(ROOT, game);
    if (!existsSync(dir)) { console.error(`tsaudit: no such game folder: ${dir}`); process.exit(2); }
    for (const f of readdirSync(dir).sort()) {
        if (!f.endsWith('.ts')) continue;
        results.push(auditFile(readFileSync(join(dir, f), 'utf8'), `${game}/${f}`));
    }
}

const total = { files: results.length, functions: 0, missing: 0, bangs: 0, casts: 0, any: 0, problems: 0 };
for (const r of results) {
    total.functions += r.stat.functions;
    total.missing += r.stat.missing;
    total.bangs += r.stat.bangs;
    total.casts += r.stat.casts;
    total.any += r.stat.any;
    total.problems += r.problems.length;
}

if (json) {
    console.log(JSON.stringify(results.map((r) => ({ ...r.stat, problems: r.problems, assertions: r.assertions })), null, 1));
} else {
    console.log('== tsaudit :: strict annotations ==');
    console.log('file                                functions  missing     !    as  any');
    for (const r of results) {
        const s = r.stat;
        const row = `${s.file.padEnd(36)}${String(s.functions).padStart(8)}${String(s.missing).padStart(9)}${String(s.bangs).padStart(6)}${String(s.casts).padStart(6)}${String(s.any).padStart(5)}`;
        console.log(r.problems.length ? row + '  <--' : row);
    }
    console.log(`${total.files} files, ${total.functions} functions/methods/arrows with a body, ` +
        `${total.missing} without an explicit return type, ${total.bangs} non-null assertions, ` +
        `${total.casts} type assertions, ${total.any} \`any\``);
    for (const r of results) {
        for (const p of r.problems) console.log('  ' + p);
    }
    if (verbose) {
        for (const r of results) {
            for (const a of r.assertions) console.log(`  ${a.ok ? ' ' : '!'} ${a.kind.padEnd(3)}${r.stat.file}:${a.line}  ${a.text}`);
        }
    }
    if (total.problems === 0) {
        console.log('RESULT: PASS — every function has an explicit return type, no `any`, every assertion justified');
    } else {
        console.log(`RESULT: FAIL — ${total.problems} problem(s)`);
    }
}
// --json is data for another tool (see scripts/audit_crosscheck.mjs during
// the port): the exit code only reflects the text report.
process.exit(!json && total.problems ? 1 : 0);

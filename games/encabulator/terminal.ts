// ENCABULATOR EMULATOR - the terminal
//
// A log, an input line, command history and tab completion. The terminal is
// the game's honest interface: every button has a command, every command has a
// button, and the log is the transcript (the screen-reader path reads the same
// lines SAM would speak - the subtitles ARE the transcript).

/** What the terminal needs from its owner. */
export interface TerminalHost {
    /** Runs one command line (already trimmed, non-empty). */
    run(line: string): void;
    /**
     * Completion candidates for the last token on the line. Returns the
     * candidates that start with the token; the terminal applies the longest
     * common prefix itself.
     */
    complete(token: string): string[];
}

/** One log line's look: plain by default, one of the semantic classes else. */
export type TermClass = 'cmd' | 'ok' | 'warn' | 'err' | 'dim' | 'head' | '';

/**
 * Resolves one required element. Throws instead of returning null so a broken
 * fragment fails loudly during boot (the shell's fatal panel shows the
 * message) rather than silently half-working.
 */
function must<T extends Element>(root: ParentNode, selector: string): T {
    const found = root.querySelector(selector);
    if (found === null) throw new Error(`encabulator: fragment is missing ${selector}`);
    // the caller's selector decides the element type; the fragment is static
    return found as T;
}

export class Terminal {
    private readonly log: HTMLElement;
    private readonly input: HTMLInputElement;
    private readonly host: TerminalHost;
    private readonly history: string[] = [];
    private historyIndex = 0;
    private draft = '';

    constructor(root: HTMLElement, host: TerminalHost) {
        this.host = host;
        this.log = must<HTMLElement>(root, '#term-log');
        this.input = must<HTMLInputElement>(root, '#term-in');
        this.input.addEventListener('keydown', (e: KeyboardEvent): void => { this.onKey(e); });
    }

    /** Appends one line to the log (cls defaults to plain). */
    print(text: string, cls: TermClass = ''): void {
        const line = document.createElement('div');
        if (cls !== '') line.className = `t-${cls}`;
        line.textContent = text;
        this.log.appendChild(line);
        this.log.scrollTop = this.log.scrollHeight;
    }

    /** Appends several lines at once, all with the same class. */
    printAll(lines: string[], cls: TermClass = ''): void {
        for (const l of lines) this.print(l, cls);
    }

    /** Clears the log. */
    clear(): void {
        this.log.textContent = '';
    }

    /** Puts the terminal's input back in focus (without scrolling the page). */
    focus(): void {
        this.input.focus({ preventScroll: true });
    }

    /** Handles one keydown on the input line. */
    private onKey(e: KeyboardEvent): void {
        if (e.key === 'Enter') {
            const line = this.input.value.trim();
            this.input.value = '';
            this.historyIndex = this.history.length;
            this.draft = '';
            if (line === '') return;
            if (this.history.length === 0 || this.history[this.history.length - 1] !== line) {
                this.history.push(line);
                this.historyIndex = this.history.length;
            }
            this.print(`SVE-1:~$ ${line}`, 'cmd');
            this.host.run(line);
            return;
        }
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (this.historyIndex === this.history.length) this.draft = this.input.value;
            if (this.historyIndex > 0) this.historyIndex--;
            const prev = this.history[this.historyIndex];
            this.input.value = prev === undefined ? this.draft : prev;
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (this.historyIndex < this.history.length) this.historyIndex++;
            const next = this.history[this.historyIndex];
            this.input.value = next === undefined ? this.draft : next;
            return;
        }
        if (e.key === 'Tab') {
            e.preventDefault();
            const value = this.input.value;
            const cut = value.lastIndexOf(' ');
            const head = cut === -1 ? '' : value.slice(0, cut + 1);
            const token = cut === -1 ? value : value.slice(cut + 1);
            const candidates = this.host.complete(token).filter((c: string): boolean => c.startsWith(token));
            if (candidates.length === 0) return;
            if (candidates.length === 1) {
                this.input.value = head + candidates[0];
                return;
            }
            // longest common prefix of the candidates
            let prefix = candidates[0];
            for (const c of candidates) {
                let i = 0;
                while (i < prefix.length && i < c.length && prefix.charAt(i) === c.charAt(i)) i++;
                prefix = prefix.slice(0, i);
            }
            if (prefix.length > token.length) {
                this.input.value = head + prefix;
                return;
            }
            this.print(candidates.join('  '), 'dim');
        }
    }
}

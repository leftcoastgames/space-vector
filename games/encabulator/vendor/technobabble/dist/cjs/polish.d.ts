export interface PolishResult {
    text: string;
    fixes: string[];
}
/** 'a' or 'an' for the word that follows */
export declare function anFor(word: string): 'a' | 'an';
/** repair + report; every rule is deterministic, order is fixed */
export declare function polish(text: string): PolishResult;
/** diagnostics only (what would change) */
export declare function lint(text: string): string[];

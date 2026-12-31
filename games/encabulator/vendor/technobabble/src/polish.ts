// src/polish.ts — deterministic grammar/polish pass.
// The heavyweight open-source checkers (LanguageTool: Java/HTTP; textlint,
// write-good: prose style linters) don't repair determiner collisions, and the
// errors this generator actually makes are a small closed set — so they are
// fixed here with transparent rules. `lint()` exposes the diagnostics so an
// external checker could be wired in alongside later.
export interface PolishResult { text: string; fixes: string[] }

const DET1 = '(?:the|a|an|any|some|this|that|these|those)';

/** 'a' or 'an' for the word that follows */
export function anFor(word: string): 'a' | 'an' {
  const w = word.toLowerCase();
  const c = w.charAt(0);
  if (c === 'u') return (/^u[nm][aeiou]/.test(w) || /^ul/.test(w)) ? 'an' : 'a';
  if (c === 'o') return /^(one|once)\b/.test(w) ? 'a' : 'an'; // "one", "once" take 'a'
  return 'aei'.includes(c) ? 'an' : 'a';
}

/** repair + report; every rule is deterministic, order is fixed */
export function polish(text: string): PolishResult {
  const fixes: string[] = [];
  let s = text;
  const apply = (re: RegExp, rep: string | ((m: string, word: string) => string), why: string): void => {
    const before = s;
    s = s.replace(re, rep as never);
    if (s !== before) fixes.push(why);
  };

  // leftover unfilled template slots
  apply(/\s*\[\w+\]/g, '', 'removed leftover slot markers');

  // determiner collisions: "turn the an encabulator" -> "turn an encabulator"
  apply(new RegExp(`\\b${DET1}\\s+(the|a|an)\\b`, 'gi'), '$1', 'removed doubled determiner');

  // article agreement: "a ultra-..." -> "an ultra-...", "an unit" -> "a unit"
  apply(/\ban?\s+([A-Za-z][\w'-]*)/g, (m: string, word: string) => {
    const cur = /^an/i.test(m) ? 'an' : 'a';
    const right = anFor(word);
    if (cur === right) return m;
    const capped = m.charAt(0) === 'A' || m.charAt(0) === 'N';
    const base = right === 'an' ? 'an' : 'a';
    return (capped ? base.charAt(0).toUpperCase() + base.slice(1) : base) + ' ' + word;
  }, 'fixed a/an agreement');

  // repeated words: "the the plate" (also catches markov stutters)
  apply(/\b([A-Za-z][\w'-]*)(\s+)\1\b/g, '$1', 'collapsed repeated word');

  // punctuation hygiene
  apply(/\s+([,;:.!?])/g, '$1', 'removed space before punctuation');
  apply(/([,;:])(?=[A-Za-z0-9])/g, '$1 ', 'added space after punctuation');
  apply(/ {2,}/g, ' ', 'collapsed runs of spaces');

  // capitalize sentence starts
  {
    const before = s;
    s = s.replace(/(^|[.!?]\s+)([a-z])/g, (_m, p: string, c: string) => p + c.toUpperCase());
    if (s !== before) fixes.push('capitalized sentence start');
  }

  // ensure terminal punctuation
  const trimmed = s.trim();
  if (trimmed && !/[.!?]$/.test(trimmed)) {
    s = trimmed + '.';
    fixes.push('added terminal period');
  }

  return { text: s.trim(), fixes };
}

/** diagnostics only (what would change) */
export function lint(text: string): string[] {
  return polish(text).fixes;
}

// The `*` matcher. In a rule, `*` means "zero or more of any character",
// including `/`, spaces and newlines. Nothing else is special, and a `*` in the
// call's own text is just a character. The pattern must match the whole text.
//
// A small loop instead of a regular expression: a regular expression can be
// made very slow by some inputs, and its `.` does not match newlines. This loop
// takes at worst (text length × pattern length) steps.

/**
 * Stands for a piece of text we cannot know before the command runs. Only a `*`
 * in a rule covers it. NUL, because no command word or path can contain it.
 */
export const UNKNOWN = '\0';

/**
 * Does `pattern` match all of `text`?
 * Characters of `text` before index `foldUntil` compare ignoring case. The
 * engine uses this for the program name, because macOS finds programs
 * regardless of case (`RM` runs `rm`).
 */
export function matches(pattern: string, text: string, foldUntil = 0): boolean {
  let p = 0; // position in pattern
  let t = 0; // position in text
  let starP = -1; // position of the last `*` seen in pattern
  let starT = 0; // text position that `*` currently stretches to

  while (t < text.length) {
    if (p < pattern.length && pattern.charAt(p) === '*') {
      starP = p;
      starT = t;
      p += 1;
    } else if (p < pattern.length && same(pattern.charAt(p), text.charAt(t), t < foldUntil)) {
      p += 1;
      t += 1;
    } else if (starP !== -1) {
      // Let the last `*` swallow one more character and try again from there.
      starT += 1;
      t = starT;
      p = starP + 1;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern.charAt(p) === '*') p += 1;
  return p === pattern.length;
}

function same(a: string, b: string, ignoreCase: boolean): boolean {
  if (b === UNKNOWN) return false;
  return a === b || (ignoreCase && a.toLowerCase() === b.toLowerCase());
}

/** Characters that are not `*`. More means more specific. The engine counts them on the normalized pattern. */
export function fixedChars(pattern: string): number {
  let count = 0;
  for (const char of pattern) if (char !== '*') count += 1;
  return count;
}

export function hasStar(pattern: string): boolean {
  return pattern.includes('*');
}

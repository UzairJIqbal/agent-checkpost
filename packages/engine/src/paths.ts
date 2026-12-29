// Path normalizing: rewrite a path into one standard form, so `./.env`,
// `a/../.env` and the full path compare equal. Lexical: done on the text alone,
// without asking the disk, so symlinks are not resolved here (the hook's job).
//
// Paths are compared lower-cased and in NFC (one standard way to store accented
// letters), because the default macOS disk ignores case and treats two Unicode
// spellings of a name as one.

import { UNKNOWN } from './match.js';

export type PathResult = { ok: true; path: string } | { ok: false; why: string };

/** Drop empty parts and `.`, and let `..` remove the part before it (never above `/`). */
function collapse(parts: string[]): string[] {
  let out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    // An unknown part may hold any number of folders, so after `$X/..` nothing before it is certain.
    if (part === '..' && out.at(-1)?.includes(UNKNOWN) === true) out = [UNKNOWN];
    else if (part === '..') out.pop();
    else out.push(part);
  }
  return out;
}

/** The form paths are compared in. */
export function compareForm(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** Normalize an absolute folder (the current or home folder). Case is kept. */
export function normalizeFolder(folder: string): string {
  return '/' + collapse(folder.split('/')).join('/');
}

/**
 * Normalize a path that is absolute, or whose start is unknown. Case is kept.
 * `/a/$X/../b` becomes unknown + `/b`: the text before the unknown may not hold.
 */
export function normalizeAbsolute(path: string): string {
  const parts = collapse(path.split('/'));
  const rooted = path.startsWith('/') && !(parts[0] === UNKNOWN && !path.startsWith('/' + UNKNOWN));
  return (rooted || parts.length === 0 ? '/' : '') + parts.join('/');
}

/** Expand `~` and `~/…` with the home folder. Other `~` forms return null. */
function expandHome(path: string, home: string): string | null {
  if (path === '~') return home;
  if (path.startsWith('~/')) return home + path.slice(1);
  if (path.startsWith('~')) return null; // `~bob/x`: another user's home, not supported
  return path;
}

/**
 * A path from a tool call. Relative paths are joined to the current folder.
 * `cwd` and `home` must already be normalized absolute folders.
 */
export function normalizeCallPath(path: string, cwd: string, home: string): PathResult {
  if (path === '') return { ok: false, why: 'has an empty path' };
  if (path.includes(UNKNOWN)) return { ok: false, why: 'has a path with a NUL character' };
  const expanded = expandHome(path, home);
  if (expanded === null) return { ok: false, why: "has a path starting with '~' and a user name" };
  const absolute = expanded.startsWith('/') ? expanded : cwd + '/' + expanded;
  return { ok: true, path: compareForm('/' + collapse(absolute.split('/')).join('/')) };
}

/**
 * A path pattern from a rule, already checked by `checkRulePath`.
 * A pattern starting with `*` is never joined to a folder: `*\/.env` stays `*\/.env`.
 */
export function normalizeRulePath(pattern: string, home: string): string {
  if (pattern.startsWith('*')) return compareForm(collapse(pattern.split('/')).join('/'));
  const expanded = expandHome(pattern, home) ?? pattern;
  return compareForm('/' + collapse(expanded.split('/')).join('/'));
}

/** Why a rule path is not allowed, or null if it is fine. */
export function checkRulePath(pattern: string): string | null {
  if (!(pattern.startsWith('/') || pattern.startsWith('~/') || pattern.startsWith('*'))) {
    return "path must start with '/', '~/' or '*' (a relative path would change meaning after cd)";
  }
  const parts = pattern.split('/');
  const firstStar = parts.findIndex((part) => part.includes('*'));
  if (firstStar !== -1 && parts.slice(firstStar + 1).includes('..')) {
    return "path cannot contain '..' after a '*'";
  }
  if (pattern.startsWith('*') && !/[^*]/.test(collapse(parts).join('/'))) {
    return "path needs at least one character that is not '*'; for the whole tool, leave path out";
  }
  return null;
}

// Path normalizing: rewrite a path into one standard form, so `./.env`,
// `a/../.env` and the full path compare equal. Lexical: done on the text alone,
// without asking the disk, so symlinks are not resolved here (the hook's job).
//
// Paths are compared lower-cased and in NFC (one standard way to store accented
// letters), because the default macOS disk ignores case and treats two Unicode
// spellings of a name as one.

export type PathResult = { ok: true; path: string } | { ok: false; why: string };

/** Drop empty parts and `.`, and let `..` remove the part before it (never above `/`). */
function collapse(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out;
}

function compareForm(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** Normalize an absolute folder (the current or home folder). Case is kept. */
export function normalizeFolder(folder: string): string {
  return '/' + collapse(folder.split('/')).join('/');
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

// Where the line is: what `cd` does to the current folder.
import { UNKNOWN } from '../match.js';
import { normalizeAbsolute } from '../paths.js';

/** A path as seen from a folder. `path` may start with an unknown piece, and then the folder says nothing. */
export function resolve(folder: string, path: string): string {
  return path.startsWith('/') || path.startsWith(UNKNOWN) ? path : `${folder}/${path}`;
}

/** The folders after a `cd` that worked, or null if this command is not a `cd`. */
export function changeFolder(words: string[], folders: string[], home: string): string[] | null {
  const [program, ...args] = words;
  if (program === 'popd') return [UNKNOWN];
  if (program !== 'cd' && program !== 'chdir' && program !== 'pushd') return null;
  let at = 0;
  while (/^-[LPqse@]+$/.test(args[at] ?? '')) at += 1;
  if (args[at] === '--') at += 1;
  const target = args[at];
  if (target === undefined) return program === 'pushd' ? [UNKNOWN] : [home];
  // `cd -`, `cd -2` and `pushd +1` go to a folder from before; zsh's `cd old new` edits the path.
  if (/^[-+]/.test(target) || args.length > at + 1) return [UNKNOWN];
  return folders.map((folder) => normalizeAbsolute(resolve(folder, target)));
}

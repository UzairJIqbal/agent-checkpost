// Where the line is: paths as seen from a folder.
import { UNKNOWN } from '../match.js';

/** A path as seen from a folder. `path` may start with an unknown piece, and then the folder says nothing. */
export function resolve(folder: string, path: string): string {
  return path.startsWith('/') || path.startsWith(UNKNOWN) ? path : `${folder}/${path}`;
}

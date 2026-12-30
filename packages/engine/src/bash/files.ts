// Which words of a command are files. Every word is a candidate; the table below
// only makes known programs more exact. A program that is not in it has each
// word checked as both Read and Write, as a guess.
import { UNKNOWN } from '../match.js';
import { programName } from './wrappers.js';

/** `path` is as written: the caller joins it to the current folder. */
export type Candidate = { access: 'Read' | 'Write'; path: string; from: 'argument' | 'guess' };

const set = (names: string): Set<string> => new Set(names.split(' '));

/** Their words are text, names or tests, never a file that is read or written. */
const NO_FILES = set(
  'echo printf : true false let expr seq sleep kill wait jobs exit return shift set unset export declare typeset local readonly read ' +
    'alias unalias eval trap type which whereis hash date uname whoami hostname basename dirname cd chdir pushd popd pwd test [ [[ setopt unsetopt',
);
const READS = set('cat head tail less more bat wc file stat md5 md5sum shasum sha256sum diff cmp comm cut nl od hexdump strings ls source . tac rev fold paste');
const WRITES = set('rm rmdir touch mkdir tee truncate unlink shred');
/** The first word is not a file: a mode, an owner, a pattern or a small program. */
const WRITES_AFTER_FIRST = set('chmod chown chgrp');
/** All words but the last are read; the last is written. */
const COPIES = set('cp mv ln install');
/** Flags whose value is text, for programs that take a pattern first. */
const PATTERN_FIRST: Record<string, { values: string; pattern: string }> = {
  grep: { values: 'ABCmed', pattern: 'ef' },
  egrep: { values: 'ABCmed', pattern: 'ef' },
  fgrep: { values: 'ABCmed', pattern: 'ef' },
  rg: { values: 'ABCmegtTj', pattern: 'ef' },
  sed: { values: 'el', pattern: 'ef' },
  awk: { values: 'Fv', pattern: 'f' },
  jq: { values: 'L', pattern: 'f' },
};
/** The git commands where `-m` is a message. In `git checkout -m .env` it is not. */
const GIT_MESSAGE = set('commit tag merge stash notes');
/** Flags whose value is a text for people, as the next word or glued on. */
const MESSAGE: Record<string, { next: RegExp; glued: RegExp }> = {
  git: { next: /^(-[a-zA-Z]*m|--message)$/, glued: /^(-a?m.|--message=)/ },
  gh: { next: /^(-b|--body|-t|--title|-n|--notes|--subject)$/, glued: /^--(body|title|notes|subject)=/ },
};

/** More hidden paths than this in one word, and we say "unknown" instead of listing them. */
const MAX_PIECES = 32;

export function filesOf(words: string[]): Candidate[] {
  const name = programName(words[0]);
  const args = words.slice(1);
  if (NO_FILES.has(name)) return [];
  if (READS.has(name)) return [...simple(args, ['Read']), ...lateFlags(args, 'Read')];
  if (WRITES.has(name)) return [...simple(args, ['Write']), ...lateFlags(args, 'Write')];
  if (WRITES_AFTER_FIRST.has(name)) return afterFirst(name, args);
  if (COPIES.has(name)) return [...copies(name, args), ...lateFlags(args, 'Write')];
  if (Object.hasOwn(PATTERN_FIRST, name)) return patternFirst(name, args);
  if (name === 'find') return find(args);
  if (name === 'git' || name === 'gh') return messages(name, args);
  return guesses(args);
}

/** Flags end at the first `--`. Every word after it is an operand, even `-x`. */
function atDashes(args: string[]): { before: string[]; after: string[] } {
  const at = args.indexOf('--');
  return at === -1 ? { before: args, after: [] } : { before: args.slice(0, at), after: args.slice(at + 1) };
}

/** Any word may be a file. We do not know this program well enough to say more. */
function guesses(args: string[]): Candidate[] {
  const { before, after } = atDashes(args);
  return [...before.flatMap(guess), ...after.flatMap(guessOperand)];
}

/** Every word that is not a flag is certainly a file. */
function simple(args: string[], access: Candidate['access'][]): Candidate[] {
  const { before, after } = atDashes(args);
  return [...before.flatMap((word) => (isFlag(word) ? guess(word) : certain([word], access))), ...certain(after, access)];
}

function certain(paths: string[], access: Candidate['access'][]): Candidate[] {
  return paths.filter((path) => path !== '').flatMap((path) => access.map((one) => ({ access: one, path, from: 'argument' as const })));
}

/** On macOS flags end at the first file: `cp a -f` writes a file named `-f`. */
function lateFlags(args: string[], access: Candidate['access']): Candidate[] {
  const { before } = atDashes(args);
  const first = before.findIndex((word) => !isFlag(word));
  return first === -1 ? [] : before.slice(first).filter(isFlag).map((path) => ({ access, path, from: 'guess' }));
}

function copies(name: string, args: string[]): Candidate[] {
  const { before, after } = atDashes(args);
  // `cp -t folder a b` names the folder first, so nothing is certain.
  if (before.some((word) => /^(-[a-zA-Z]*t|--target-directory)/.test(word))) return guesses(args);
  const paths = [...before.filter((word) => !isFlag(word)), ...after].filter((word) => word !== '');
  const target = paths.pop();
  if (target === undefined) return guesses(args);
  return [
    ...before.filter(isFlag).flatMap(guess),
    ...certain(paths, name === 'mv' ? ['Read', 'Write'] : ['Read']),
    { access: 'Write', path: target, from: 'argument' },
    // If the target is a folder, the copy lands inside it under its own name.
    ...paths.map((path): Candidate => {
      const base = path.replace(/\/+$/, '');
      return { access: 'Write', path: `${target}/${base.slice(base.lastIndexOf('/') + 1)}`, from: 'argument' };
    }),
  ];
}

function patternFirst(name: string, args: string[]): Candidate[] {
  const { values = '', pattern = '' } = PATTERN_FIRST[name] ?? {};
  const out: Candidate[] = [];
  const operands: string[] = [];
  let end = args.length; // where the flags end
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] ?? '';
    if (i > end) operands.push(word);
    else if (word === '--') end = i;
    else if (isFlag(word)) {
      // `-e TEXT`: the next word is text, even if it is `--`. `-eTEXT` is text too.
      const flag = word.slice(-1);
      const takesNext = /^-[a-zA-Z]+$/.test(word) && values.includes(flag);
      // `-A 3` takes a number. If something else follows, it may be a file.
      if (takesNext && (!'ABCmjl'.includes(flag) || /^\d+$/.test(args[i + 1] ?? ''))) i += 1;
      else if (!/^-e/.test(word)) out.push(...guess(word));
    } else if (word !== '') operands.push(word);
  }
  const flags = args.slice(0, end);
  const hasPattern = flags.some((word) => new RegExp(`^-[a-zA-Z]*[${pattern}]|^--(regexp|expression|file|from-file)`).test(word));
  const inPlace = name === 'sed' && flags.some((word) => /^(-[a-zA-Z]*i|--in-place)/.test(word));
  return [...out, ...certain(hasPattern ? operands : operands.slice(1), inPlace ? ['Read', 'Write'] : ['Read'])];
}

function find(args: string[]): Candidate[] {
  const first = args.findIndex((word) => /^[-(!]/.test(word));
  const starts = first === -1 ? args : args.slice(0, first);
  const access: Candidate['access'][] = args.includes('-delete') ? ['Read', 'Write'] : ['Read'];
  const out = simple(starts, access);
  let flags = true;
  for (let i = starts.length; i < args.length; i += 1) {
    const word = args[i] ?? '';
    if (/^-(i?name|i?path|i?wholename|i?regex|i?lname|type|size|mtime|mmin|maxdepth|mindepth|perm|user|group)$/.test(word)) i += 1;
    else if (/^-(exec|ok)(dir)?$/.test(word)) {
      // The command inside is judged on its own.
      while (i < args.length && args[i] !== ';' && !(args[i] === '+' && args[i - 1] === '{}')) i += 1;
    } else if (word === '--') flags = false;
    else out.push(...(flags ? guess(word) : guessOperand(word)));
  }
  return out;
}

/** git and gh: messages are text, `-C folder` moves, and the rest is a guess. */
function messages(name: string, args: string[]): Candidate[] {
  const out: Candidate[] = [];
  let folder: string | null = null;
  let subcommand = '';
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i] ?? '';
    if (word === '--') {
      out.push(...args.slice(i + 1).flatMap(guessOperand));
      break;
    }
    if (name === 'git' && subcommand === '' && word === '-C') {
      i += 1;
      const next = args[i] ?? '';
      folder = folder === null || next.startsWith('/') ? next : `${folder}/${next}`;
    } else if (name === 'git' && subcommand === '' && word === '-c') {
      i += 1;
      out.push(...guess(args[i] ?? ''));
    } else if (subcommand === '' && !isFlag(word)) subcommand = word;
    else if ((name === 'gh' || GIT_MESSAGE.has(subcommand)) && MESSAGE[name]?.next.test(word) === true) i += 1;
    else if ((name === 'gh' || GIT_MESSAGE.has(subcommand)) && MESSAGE[name]?.glued.test(word) === true) continue;
    else out.push(...guess(word));
  }
  const inside = folder;
  if (inside === null || inside === '') return out;
  return out.map((file) => (/^[/\0]/.test(file.path) ? file : { ...file, path: `${inside}/${file.path}` }));
}

/** A word that may be a file, or may hide one: `--file=.env`, `@.env`, `HEAD:.env`, `-f.env`. */
function guess(word: string): Candidate[] {
  if (/^https?:\/\//.test(word)) return [];
  const paths = new Set<string>();
  if (!isFlag(word)) paths.add(word);
  else if (!word.startsWith('--')) {
    paths.add(word.slice(2));
    paths.add(word.slice(3));
    paths.add(word.replace(/^-[a-zA-Z]+/, ''));
  }
  const pieces = word.split(/[=@:,]/);
  if (pieces.length > MAX_PIECES) paths.add(UNKNOWN);
  else {
    let at = 0;
    for (const piece of pieces) {
      if (at > 0 || !isFlag(word)) paths.add(piece);
      if (at > 0) paths.add(word.slice(at));
      at += piece.length + 1;
    }
  }
  paths.delete('');
  return [...paths].flatMap(readAndWrite);
}

/** A word after `--`: the whole word may be a file, and what it may hide still counts (`npm run x -- --file=.env`). */
function guessOperand(word: string): Candidate[] {
  return [...(isFlag(word) ? readAndWrite(word) : []), ...guess(word)];
}

function readAndWrite(path: string): Candidate[] {
  return [
    { access: 'Read', path, from: 'guess' },
    { access: 'Write', path, from: 'guess' },
  ];
}

/** `chmod 600 a b`: the first word is not a file. In `chmod -w a` the mode looks like a flag, so `a` is a file. */
function afterFirst(name: string, args: string[]): Candidate[] {
  const { before, after } = atDashes(args);
  const first = before.findIndex((word) => !isFlag(word));
  if (name === 'chmod' && before.some((word) => /^-[rwxXst]/.test(word))) return simple(args, ['Write']);
  if (first === -1) return [...before.flatMap(guess), ...certain(after.slice(1), ['Write'])];
  return [...simple(before.filter((_, index) => index !== first), ['Write']), ...certain(after, ['Write'])];
}

function isFlag(word: string): boolean {
  return word.length > 1 && word.startsWith('-');
}

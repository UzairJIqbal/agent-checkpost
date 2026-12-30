// Programs that start another program (`sudo rm x`) or run text as commands
// (`bash -c "rm x"`). Pure: words in, the inner words or text out.
// Words are plain text in which UNKNOWN stands for what we cannot know.
import { UNKNOWN } from '../match.js';
import { Unreadable } from './words.js';

type Wrapper = {
  /** Short flags without a value, and with one. `flags: 'nS'` means `-n` and `-S`. */
  flags?: string;
  values?: string;
  long?: string[];
  longValues?: string[];
  /** Words between the flags and the inner command: 1 for `timeout 5 cmd`. */
  skip?: number;
  /** `VAR=x` may stand before the inner command. */
  assigns?: boolean;
  /** The inner command runs in the same shell, so `cd` in it counts for the rest of the line. */
  local?: boolean;
};

/** A flag that is not listed here makes the inner command unknown, so it asks. */
const WRAPPERS: Record<string, Wrapper> = {
  sudo: {
    flags: 'ABbEHiKklNnPSsVv',
    values: 'CDgpRTUu',
    long: ['askpass', 'background', 'bell', 'login', 'non-interactive', 'preserve-env', 'preserve-groups', 'reset-timestamp', 'set-home', 'shell', 'stdin'],
    longValues: ['chdir', 'chroot', 'close-from', 'command-timeout', 'group', 'other-user', 'preserve-env', 'prompt', 'user'],
    assigns: true,
  },
  doas: { flags: 'Lns', values: 'Cu' },
  env: {
    flags: 'i0v',
    values: 'uPCS',
    long: ['ignore-environment', 'null', 'debug'],
    longValues: ['unset', 'chdir', 'split-string'],
    assigns: true,
  },
  command: { flags: 'p', local: true },
  builtin: { local: true },
  exec: { flags: 'cl', values: 'a' },
  nohup: {},
  nice: { flags: '0123456789', values: 'n', longValues: ['adjustment'] },
  time: { flags: 'ahlp', local: true, assigns: true },
  timeout: { flags: 'fpv', values: 'ks', long: ['foreground', 'preserve-status', 'verbose'], longValues: ['kill-after', 'signal'], skip: 1 },
  gtimeout: { flags: 'fpv', values: 'ks', long: ['foreground', 'preserve-status', 'verbose'], longValues: ['kill-after', 'signal'], skip: 1 },
  xargs: {
    flags: '0oprtx',
    values: 'dEIJLnPRSs',
    long: ['null', 'interactive', 'no-run-if-empty', 'verbose', 'exit'],
    longValues: ['max-args', 'max-procs', 'max-chars', 'max-lines', 'delimiter'],
  },
  caffeinate: { flags: 'dimsu', values: 'tw' },
  // zsh: `noglob rm x`, `nocorrect rm x`, `- rm x`, `repeat 2 rm x`. `coproc` is in both shells.
  noglob: { local: true },
  nocorrect: { local: true },
  '-': { local: true },
  repeat: { skip: 1, local: true },
  coproc: {},
};

export type Inner = {
  /** The command as written, then each way to write it with one wrapper less. */
  forms: string[][];
  /** The innermost command: the last of `forms`. */
  words: string[];
  /** It runs in the same shell, so it can change the folder. */
  local: boolean;
  /** It may run more than once. */
  repeated: boolean;
  /** Folder set for the inner command only: `env -C dir`. */
  folder: string | null;
  /** `VAR=x` words found between the wrappers. */
  assigns: string[];
};

/** The program's name without its folder, as macOS compares it: `/bin/RM` is `rm`. */
export function programName(word: string | undefined): string {
  return (word ?? '').slice((word ?? '').lastIndexOf('/') + 1).toLowerCase();
}

/** Nobody stacks this many wrappers. Each one keeps a copy of the words, so `xargs xargs xargs …` would fill the memory. */
const MAX_FORMS = 16;

/** Take the wrappers off one by one. */
export function unwrap(written: string[]): Inner {
  const inner: Inner = { forms: [written], words: written, local: true, repeated: false, folder: null, assigns: [] };
  for (;;) {
    const next = bareProgram(inner) ?? unwrapOnce(inner);
    if (next === null) return inner;
    if (inner.forms.length >= MAX_FORMS) throw new Unreadable('too-deep');
    inner.forms.push(next);
    inner.words = next;
  }
}

/** `/bin/rm x` and zsh's `=rm x` are `rm x`. */
function bareProgram(inner: Inner): string[] | null {
  const [program = '', ...rest] = inner.words;
  const name = program.slice(program.lastIndexOf('/') + 1).replace(/^=(?=.)/, '');
  if (name === program || name === '') return null;
  inner.local = false;
  return [name, ...rest];
}

function unwrapOnce(inner: Inner): string[] | null {
  const [program, ...args] = inner.words;
  const name = programName(program);
  const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
  if (wrapper === undefined) return null;
  // `command -v rm` only prints where rm is.
  if (name === 'command' && /^-p*[vV]/.test(args[0] ?? '')) return null;

  let replace: string | null = null;
  let shell = false;
  const unknown = [UNKNOWN];
  let at = 0;
  for (; at < args.length; at += 1) {
    const word = args[at] ?? '';
    if (word === '--') {
      at += 1;
      break;
    }
    if (word === '-' && name === 'env') continue; // the same as `-i`
    if (!word.startsWith('-') || word === '-') break;
    if (word.includes(UNKNOWN) && !word.startsWith('--')) return unknown;
    const flag = readFlag(word, wrapper);
    if (flag === null) return unknown;
    if (name === 'sudo' || name === 'doas') shell ||= /^-[a-zA-Z]*[si]|^--(shell|login)$/.test(word);
    if (flag.value === undefined) continue;
    let value = flag.value;
    if (value === null) {
      at += 1;
      value = args[at] ?? '';
    }
    if ((name === 'env' && (flag.name === 'C' || flag.name === 'chdir')) || (name === 'sudo' && (flag.name === 'D' || flag.name === 'chdir'))) {
      inner.folder = inner.folder === null ? value : UNKNOWN;
    }
    if (name === 'env' && (flag.name === 'S' || flag.name === 'split-string')) {
      // `env -S "a b" c` is `env a b c`. Quotes and `$` have their own rules there, so those are unknown.
      if (!/^[\w\s./=:,@%+~-]*$/.test(value)) return unknown;
      return ['env', ...value.split(/\s+/).filter((part) => part !== ''), ...args.slice(at + 1)];
    }
    if (name === 'xargs' && (flag.name === 'I' || flag.name === 'J')) replace = value;
  }
  // `time` stands in front of a whole pipe, so `time ! cmd` runs cmd. The `!` swaps
  // success and failure, so after a `cd` we no longer know which way it went.
  for (; name === 'time' && args[at] === '!'; at += 1) inner.repeated = true;
  // zsh's `env =rm x` runs rm: `=rm` sets nothing.
  while (wrapper.assigns === true && (args[at] ?? '').indexOf('=') > 0) {
    inner.assigns.push(args[at] ?? '');
    at += 1;
  }
  at += wrapper.skip ?? 0;

  let words = args.slice(at);
  if (name === 'xargs') {
    // The words come from somewhere we cannot see.
    if (words.length === 0) words = ['echo'];
    const mark = replace;
    words = mark !== null && mark !== '' ? words.map((word) => word.replaceAll(mark, UNKNOWN)) : [...words, UNKNOWN];
  }
  // `sudo -s` on its own is a shell, which may read its commands from a pipe.
  if (words.length === 0 && shell) words = ['sh'];
  if (words.length === 0) return null;
  if (wrapper.local !== true) inner.local = false;
  if (name === 'repeat') inner.repeated = true;
  return words;
}

/** `value` is undefined for a flag without one, null if it is the next word. The whole answer is null for a flag we do not know. */
function readFlag(word: string, wrapper: Wrapper): { name: string; value: string | null | undefined } | null {
  if (word.startsWith('--')) {
    const equals = word.indexOf('=');
    const name = equals === -1 ? word.slice(2) : word.slice(2, equals);
    if (equals !== -1) return wrapper.longValues?.includes(name) === true ? { name, value: word.slice(equals + 1) } : null;
    if (wrapper.long?.includes(name) === true) return { name, value: undefined };
    return wrapper.longValues?.includes(name) === true ? { name, value: null } : null;
  }
  for (let i = 1; i < word.length; i += 1) {
    const name = word.charAt(i);
    if (wrapper.values?.includes(name) === true) return { name, value: i + 1 < word.length ? word.slice(i + 1) : null };
    if (wrapper.flags?.includes(name) !== true) return null;
  }
  return { name: word.charAt(1), value: undefined };
}

// ---- Text that runs as commands ------------------------------------------

export type Script = {
  text: string;
  /** `here`: this shell, now. `later`: this shell, at some other moment. `zsh`, `bash`: a new process. */
  runs: 'here' | 'later' | 'zsh' | 'bash';
};

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const SHELL_LONG = new Set(['--login', '--noprofile', '--norc', '--posix', '--verbose', '--restricted', '--noediting', '--no-rcs']);

/** The text this command runs as a shell line. `stdin` is what it can read: null when nothing is passed in. */
export function scripts(words: string[], stdin: string | null): Script[] {
  const [program, ...args] = words;
  const name = programName(program);
  if (name === 'eval') return [{ text: args.slice(args[0] === '--' ? 1 : 0).join(' '), runs: 'here' }];
  if (name === 'trap') {
    const action = args[0] === '--' ? args[1] : args[0];
    // `trap - EXIT` and `trap -p` run nothing.
    return action === undefined || /^-[lp]*$/.test(action) || args.length < 2 ? [] : [{ text: action, runs: 'later' }];
  }
  if (name === 'alias') {
    return args.filter((word) => word.includes('=')).map((word) => ({ text: word.slice(word.indexOf('=') + 1), runs: 'later' }));
  }
  if (name === 'source' || name === '.') {
    return args[0] !== undefined && isStdin(args[0]) ? [{ text: stdin ?? UNKNOWN, runs: 'here' }] : [];
  }
  if (!SHELLS.has(name)) return [];
  const text = shellText(args, stdin);
  return text === null ? [] : [{ text, runs: name === 'zsh' ? 'zsh' : 'bash' }];
}

/** Text for `bash …`, or null when it runs a file or waits for a person. */
function shellText(args: string[], stdin: string | null): string | null {
  let command = false;
  let fromStdin = false;
  let at = 0;
  for (; at < args.length; at += 1) {
    const word = args[at] ?? '';
    if (word === '--' || word === '-') {
      at += 1;
      break;
    }
    if (!/^[-+]./.test(word)) break;
    if (word.includes(UNKNOWN)) return UNKNOWN;
    if (word.startsWith('--')) {
      if (word === '--version' || word === '--help') return null;
      if (word === '--rcfile' || word === '--init-file') at += 1;
      else if (!SHELL_LONG.has(word)) return UNKNOWN;
      continue;
    }
    if (word.startsWith('-') && word.includes('c')) command = true;
    if (word.startsWith('-') && word.includes('s')) fromStdin = true;
    // `-o pipefail`, `-eo pipefail`: the name is the next word.
    if (/[oO]$/.test(word)) at += 1;
    else if (/[oO]/.test(word)) return UNKNOWN;
  }
  const first = args[at];
  if (command) return first ?? null;
  if (first === undefined || fromStdin || isStdin(first)) return stdin;
  return null;
}

/** `/dev/stdin` and `/dev/fd/3`: not a file on disk, but what was passed in. */
function isStdin(path: string): boolean {
  return /^\/dev\/(stdin$|fd\/)/.test(path);
}

/** The commands inside `find … -exec cmd {} \;`. */
export function findCommands(words: string[]): { words: string[]; elsewhere: boolean }[] {
  if (programName(words[0]) !== 'find') return [];
  const found: { words: string[]; elsewhere: boolean }[] = [];
  for (let i = 1; i < words.length; i += 1) {
    const flag = words[i] ?? '';
    if (!/^-(exec|ok)(dir)?$/.test(flag)) continue;
    let end = i + 1;
    while (end < words.length && words[end] !== ';' && !(words[end] === '+' && words[end - 1] === '{}')) end += 1;
    const inner = words.slice(i + 1, end).map((word) => word.replaceAll('{}', UNKNOWN));
    if (inner.length > 0) found.push({ words: inner, elsewhere: flag.endsWith('dir') });
    i = end;
  }
  return found;
}

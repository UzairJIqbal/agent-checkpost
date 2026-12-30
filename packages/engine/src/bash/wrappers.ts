// Programs that start another program (`sudo rm x`) or run text as commands
// (`bash -c "rm x"`). Pure: words in, the inner words or text out.
// Words are plain text in which UNKNOWN stands for what we cannot know.
import { UNKNOWN } from '../match.js';
import { gitSettingCode } from './hidden.js';
import { Unreadable } from './words.js';
import { FISH, GIT, WRAPPERS, type Wrapper } from './wrapper-table.js';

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
  /** Text that a wrapper gives to a shell: `watch "cmd"`, `npx -c "cmd"`. */
  texts: Script[];
  /** Files a wrapper writes itself, and the folder set for it: `script log.txt cmd`. */
  writes: { path: string; folder: string | null }[];
};

/** The program's name without its folder, as macOS compares it: `/bin/RM` is `rm`. */
export function programName(word: string | undefined): string {
  return (word ?? '').slice((word ?? '').lastIndexOf('/') + 1).toLowerCase();
}

/** Nobody stacks this many wrappers. Each one keeps a copy of the words, so `xargs xargs xargs …` would fill the memory. */
const MAX_FORMS = 16;

/** Take the wrappers off one by one. */
export function unwrap(written: string[]): Inner {
  const inner: Inner = { forms: [written], words: written, local: true, repeated: false, folder: null, assigns: [], texts: [], writes: [] };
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
  if (name === 'git') return git(inner, args);
  const wrapper = Object.hasOwn(WRAPPERS, name) ? WRAPPERS[name] : undefined;
  if (wrapper === undefined) return null;
  if (name === 'su') return su(inner, args, wrapper);
  // `command -v rm` only prints where rm is.
  if (name === 'command' && /^-p*[vV]/.test(args[0] ?? '')) return null;

  let { flags, at, unknown } = readFlags(args, 0, wrapper);
  let subcommand = '';
  if (wrapper.subcommands !== undefined) {
    const starts = (word: string | undefined): boolean => wrapper.subcommands?.includes(word ?? '') === true;
    // After a flag we do not know, `exec` may be the subcommand or the flag's value.
    if (unknown || args[at - 1] === '--') return args.slice(at).some(starts) ? [UNKNOWN] : null;
    if (!starts(args[at])) return null;
    subcommand = args[at] ?? '';
    const more = readFlags(args, at + 1, wrapper);
    flags = [...flags, ...more.flags];
    ({ at, unknown } = more);
  }
  const has = (names: string[] | undefined): boolean => flags.some((flag) => names?.includes(flag.name) === true);

  const split = name === 'env' ? flags.find((flag) => flag.name === 'S' || flag.name === 'split-string') : undefined;
  if (split !== undefined) {
    // `env -S "a b" c` is `env a b c`. Quotes and `$` have their own rules there, so those are unknown.
    if (!/^[\w\s./=:,@%+~-]*$/.test(split.value)) return [UNKNOWN];
    placeInner(inner, flags.slice(0, flags.indexOf(split)), wrapper);
    return ['env', ...split.value.split(/\s+/).filter((part) => part !== ''), ...args.slice(split.next)];
  }
  if (has(wrapper.prints)) {
    // `xcrun -f -r cmd`: which of the two wins is not documented.
    return unknown || (name === 'xcrun' && has(['r', 'run'])) ? [UNKNOWN] : null;
  }
  const { folder: outside } = inner;
  placeInner(inner, flags, wrapper);
  const texts = flags.filter((flag) => wrapper.text?.includes(flag.name) === true).map((flag) => flag.value);
  for (const text of texts) inner.texts.push({ text, runs: 'bash' });
  if (unknown) return [UNKNOWN];

  // `time` stands in front of a whole pipe, so `time ! cmd` runs cmd. The `!` swaps
  // success and failure, so after a `cd` we no longer know which way it went.
  for (; name === 'time' && args[at] === '!'; at += 1) inner.repeated = true;
  // zsh's `env =rm x` runs rm: `=rm` sets nothing.
  while (wrapper.assigns === true && (args[at] ?? '').indexOf('=') > 0) {
    inner.assigns.push(args[at] ?? '');
    at += 1;
  }
  if (name === 'arch') inner.assigns.push(...flags.filter((flag) => flag.name === 'e').map((flag) => flag.value));
  at += wrapper.skip ?? 0;

  let words = args.slice(at);
  if (name === 'xargs') {
    // The words come from somewhere we cannot see.
    if (words.length === 0) words = ['echo'];
    const mark = flags.findLast((flag) => flag.name === 'I' || flag.name === 'J')?.value ?? '';
    words = mark === '' ? [...words, UNKNOWN] : words.map((word) => word.replaceAll(mark, UNKNOWN));
  }
  if (name === 'script') {
    const [file, ...command] = words;
    inner.writes.push({ path: file ?? 'typescript', folder: outside });
    if (file !== undefined && command[0]?.startsWith('-') === true && command[0] !== '--') {
      // On Linux flags may also follow the file: `script file -c "cmd"`.
      return ['script', ...command, file];
    }
    words = command[0] === '--' ? command.slice(1) : command;
  }
  if (name === 'parallel' && words.length > 0) return parallel(inner, words, has(['q', 'quote']));
  if (name === 'npm' && args[at - 1] !== '--') {
    // npm takes its own flags out of the words up to a `--`: `npm exec tsc -w web`.
    const end = words.indexOf('--');
    const own = end === -1 ? words : words.slice(0, end);
    words = [...own, ...(end === -1 ? [] : words.slice(end + 1)), ...(own.some((word) => word.startsWith('-')) ? [UNKNOWN] : [])];
    if (own.some((word) => /^--?w/.test(word))) inner.folder = UNKNOWN;
  }
  // `npx rimraf@6 x` runs the program `rimraf`. With `--package` the first word is the program itself.
  if (['npm', 'npx', 'pnpx'].includes(name) || subcommand === 'dlx') {
    // `pnpm dlx -c "rimraf@6 x"` has the name inside a text.
    if (words[0] !== undefined && !has(['p', 'package'])) words = [words[0].replace(/^\S*/, packageProgram), ...words.slice(1)];
  }
  if (wrapper.joined !== undefined && words.length > 0 && wrapper.joined.always !== has(wrapper.joined.flags)) {
    inner.texts.push({ text: words.join(' '), runs: 'bash' });
    return null;
  }

  // `sudo -s` on its own is a shell, which may read its commands from a pipe.
  const shell = wrapper.shell === true ? texts.length === 0 : (name === 'sudo' || name === 'doas') && has(['s', 'i', 'shell', 'login']);
  if (words.length === 0 && shell) words = ['sh'];
  if (words.length === 0) return null;
  if (wrapper.local !== true) inner.local = false;
  if (name === 'repeat') inner.repeated = true;
  return words;
}

/** Note where the inner command runs, if a flag changes that. */
function placeInner(inner: Inner, flags: Flag[], wrapper: Wrapper): void {
  for (const { name, value } of flags) {
    if (wrapper.folder?.includes(name) === true) inner.folder = inner.folder === null ? value : UNKNOWN;
    if (wrapper.elsewhere?.includes(name) === true) inner.folder = UNKNOWN;
  }
}

/** `su bob -c "cmd"` starts bob's shell, in every form as `sh -c "cmd"`. The flags may stand before or after the name. */
function su(inner: Inner, args: string[], wrapper: Wrapper): string[] {
  const before = readFlags(args, 0, wrapper);
  const after = readFlags(args, before.at + 1, wrapper);
  const flags = [...before.flags, ...after.flags];
  const values = (...names: string[]): string[] => flags.filter((flag) => names.includes(flag.name)).map((flag) => flag.value);
  placeInner(inner, flags, wrapper);
  const login = values('-', 'l', 'login').length > 0;
  if (login || values('m', 'p', 'preserve-environment').length === 0) inner.assigns.push(`HOME=${UNKNOWN}`);
  inner.local = false;

  const texts = values('c', 'command', 'session-command');
  const known = values('s', 'shell').every((shell) => SHELLS.has(programName(shell)));
  if (before.unknown || after.unknown || texts.length > 1 || !known) {
    for (const text of texts) inner.texts.push({ text, runs: 'bash' });
    return [UNKNOWN];
  }
  return ['sh', ...texts.flatMap((text) => ['-c', text]), ...args.slice(after.at)];
}

/** GNU parallel puts words from its input into the command, so the command is never fully known. */
function parallel(inner: Inner, words: string[], quoted: boolean): string[] | null {
  const cut = words.findIndex((word) => /^:{3,4}\+?$/.test(word));
  const command = cut === -1 ? words : words.slice(0, cut);
  if (command.length === 0) {
    // Without a command, each argument is a line to run: `parallel ::: "rm x" ls`.
    for (const text of words) if (!/^:{3,4}\+?$/.test(text)) inner.texts.push({ text, runs: 'bash' });
    return [UNKNOWN];
  }
  const mark = /\{=[^{}]*=\}|\{[^\s{}]*\}/g;
  const filled = command.map((word) => word.replace(mark, UNKNOWN));
  if (filled.every((word, index) => word === command[index])) filled.push(UNKNOWN);
  if (quoted) {
    inner.local = false;
    return filled;
  }
  inner.texts.push({ text: filled.join(' '), runs: 'bash' });
  return null;
}

/** Git starts other programs from its settings (`-c core.pager=cmd`) and from `git rebase -x "cmd"`. */
function git(inner: Inner, args: string[]): null {
  const start = readFlags(args, 0, GIT);
  for (const { name, value } of start.flags) {
    if (name !== 'c' && name !== 'config-env') continue;
    for (const text of gitSettingCode(value, name === 'config-env')) inner.texts.push({ text, runs: 'bash' });
  }
  // `rebase` runs its commands in the top folder of the repository, which we do not know.
  const at = start.unknown ? args.indexOf('rebase', start.at) : start.at;
  if (at === -1 || args[at] !== 'rebase') return null;
  for (let i = at + 1; i < args.length && args[i] !== '--'; i += 1) {
    // `-x cmd`, `-xcmd`, `-ix cmd`, `--exec cmd`, `--exec=cmd`. Git also takes `--ex` and `--exe`.
    const flag = /^(?:-[dfikmnqv]*x([^]+)?|--ex(?:ec?)?(?:=([^]*))?)$/.exec(args[i] ?? '');
    if (flag === null) continue;
    let text = flag[1] ?? flag[2];
    if (text === undefined) {
      i += 1;
      text = args[i] ?? '';
    }
    inner.texts.push({ text, runs: 'bash' });
    inner.folder = UNKNOWN;
  }
  return null;
}

/** The program a package name starts: `@scope/tool@1.2` is `tool`. A URL or a folder could start anything. */
function packageProgram(spec: string): string {
  return /^(?:@[\w.-]+\/)?(\w[\w.-]*)(?:@[\w.^~<>=*-]*)?$/.exec(spec)?.[1] ?? UNKNOWN;
}

// ---- Flags ---------------------------------------------------------------

/** `value` is '' for a flag without one. `next` is the place of the word after it. */
type Flag = { name: string; value: string; next: number };

/** Read flags from `start` to the first word that is not one. `unknown`: we met one we do not know, at `at`. */
function readFlags(args: string[], start: number, wrapper: Wrapper): { flags: Flag[]; at: number; unknown: boolean } {
  const flags: Flag[] = [];
  let at = start;
  while (at < args.length) {
    const word = args[at] ?? '';
    if (word === '--') return { flags, at: at + 1, unknown: false };
    if (!word.startsWith('-') || (word === '-' && wrapper.flags?.includes('-') !== true)) break;
    const read = word.includes(UNKNOWN) && !word.startsWith('--') ? null : readFlag(word, wrapper);
    if (read === null) return { flags, at, unknown: true };
    at += 1;
    for (const { name, value } of read) {
      if (value === null) at += 1;
      flags.push({ name, value: value === null ? (args[at - 1] ?? '') : (value ?? ''), next: at });
    }
    // npm and pnpm take `--yes false` as one flag; npx does not. So the next word may be a value or the command.
    if (wrapper.whole === true && read.at(-1)?.value === undefined && /^(true|false|null)$/.test(args[at] ?? '')) return { flags, at, unknown: true };
  }
  return { flags, at: Math.min(at, args.length), unknown: false };
}

/** The flags in one word. `value` is undefined for a flag without one, null if it is the next word. The whole answer is null if we do not know one. */
function readFlag(word: string, wrapper: Wrapper): { name: string; value: string | null | undefined }[] | null {
  if (word === '-') return [{ name: '-', value: undefined }];
  if (word.startsWith('--') || wrapper.whole === true) {
    const equals = word.indexOf('=');
    const name = (equals === -1 ? word : word.slice(0, equals)).replace(/^--?/, '');
    const short = name.length === 1;
    if (short && word.startsWith('--')) return null;
    const takes = short ? wrapper.values?.includes(name) === true : wrapper.longValues?.includes(name) === true;
    if (equals !== -1) return takes ? [{ name, value: word.slice(equals + 1) }] : null;
    if (short ? wrapper.flags?.includes(name) === true : wrapper.long?.includes(name) === true) return [{ name, value: undefined }];
    return takes ? [{ name, value: null }] : null;
  }
  const found: { name: string; value: string | null | undefined }[] = [];
  for (let i = 1; i < word.length; i += 1) {
    const name = word.charAt(i);
    const rest = word.slice(i + 1);
    if (wrapper.values?.includes(name) === true) return [...found, { name, value: rest === '' ? null : rest }];
    if (wrapper.glued?.includes(name) === true) return [...found, { name, value: rest }];
    if (wrapper.flags?.includes(name) !== true) return null;
    found.push({ name, value: undefined });
  }
  return found;
}

// ---- Text that runs as commands ------------------------------------------

export type Script = {
  text: string;
  /** `here`: this shell, now. `later`: this shell, at some other moment. `zsh`, `bash`: a new process. */
  runs: 'here' | 'later' | 'zsh' | 'bash';
};

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'hush']);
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
    const file = args[0] === '--' ? args[1] : args[0];
    return file !== undefined && isStdin(file) ? [{ text: stdin ?? UNKNOWN, runs: 'here' }] : [];
  }
  if (name === 'fish') return fishTexts(args, stdin).map((text) => ({ text: likeBash(text) ? text : UNKNOWN, runs: 'bash' }));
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

/** The texts `fish …` runs. */
function fishTexts(args: string[], stdin: string | null): string[] {
  const { flags, at, unknown } = readFlags(args, 0, FISH);
  const has = (names: string[] | undefined, flag: Flag): boolean => names?.includes(flag.name) === true;
  if (flags.some((flag) => has(FISH.prints, flag))) return [];
  const texts = flags.filter((flag) => has(FISH.text, flag)).map((flag) => flag.value);
  if (unknown) return [...texts, UNKNOWN];
  const first = args[at];
  const reads = !flags.some((flag) => flag.name === 'c' || flag.name === 'command') && (first === undefined || isStdin(first));
  return reads && stdin !== null ? [...texts, stdin] : texts;
}

/** Words that mean something else in fish than in bash. */
const FISH_WORDS = new Set(['and', 'or', 'not', 'begin', 'end', 'if', 'else', 'while', 'for', 'function', 'switch', 'case', 'alias', 'abbr']);

/**
 * fish has its own language. Plain commands with `;`, `|`, `&&` and `||` between them mean
 * the same in both; the rest we cannot read for sure. A folder on its own is a `cd` in fish.
 */
function likeBash(text: string): boolean {
  return text.trim().split(/&&|\|\||[;|\n]/).every((part) => {
    const words = part.trim().split(/[ \t]+/);
    const first = words[0] ?? '';
    return /^[\w \t./:=,@%+~-]+$/.test(part) && first !== '' && !FISH_WORDS.has(first) && !(words.length === 1 && /^[./~]|\/$/.test(first));
  });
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

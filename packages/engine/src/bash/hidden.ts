// Text that looks like a plain value but runs as code: the value of `PAGER`, or a
// git setting such as `core.editor`. Pure: words in, the hidden command text out.
import { UNKNOWN } from '../match.js';
import { programName } from './wrappers.js';

/** `scripts` are read as command lines. In `expanded` only `$(…)` and backticks run. */
export type Code = { scripts: string[]; expanded: string[] };

/** Their value is a command that some program starts later. */
const COMMAND_VARIABLES = new Set(['PROMPT_COMMAND', 'PAGER', 'EDITOR', 'GIT_PAGER', 'GIT_EDITOR', 'GIT_SSH_COMMAND', 'LESSOPEN']);
/** The shell expands their value: `PS4='$(cmd)'` runs cmd. */
const EXPANDED_VARIABLES = new Set(['PS4', 'ENV', 'BASH_ENV']);

/** What `NAME=value` may run later, or null for an ordinary variable. */
export function variableCode(assignment: string): Code | null {
  const [, name = '', value = ''] = /^(\w+)(?:\[[^\]]*\])?\+?=([^]*)$/.exec(assignment) ?? [];
  if (COMMAND_VARIABLES.has(name)) {
    // `LESSOPEN='|-cmd %s'` and `PROMPT_COMMAND+='; cmd'`: the signs in front are not part of the command.
    return { scripts: started(value.replace(/^[\s;|&]+-?/, '')), expanded: [] };
  }
  return EXPANDED_VARIABLES.has(name) ? { scripts: [], expanded: quotesCode(value) ? [value] : [] } : null;
}

/** The commands in `git -c key=value`. Git ignores upper and lower case in these keys. */
export function gitSettingCode(setting: string, fromVariable: boolean): string[] {
  const [, key = '', value = ''] = /^(alias\.[^=]*|core\.(?:pager|editor|sshcommand))(?:=([^]*))?$/i.exec(setting) ?? [];
  if (key === '') return [];
  // `--config-env=key=NAME` takes the value from a variable.
  if (fromVariable) return [UNKNOWN];
  if (!/^alias\./i.test(key)) return started(value);
  // `alias.x=!cmd` runs cmd in a shell; `alias.x=push -f` runs `git push -f`.
  return started(value.startsWith('!') ? value.slice(1) : `git ${value}`);
}

/** The program that starts the command adds words of its own, such as a file name. */
function started(command: string): string[] {
  return [command, `${command} ${UNKNOWN}`];
}

const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly', 'integer', 'float']);
const READS_INTO = new Set(['read', 'getopts', 'mapfile', 'readarray']);

/** The variables this command sets, as `NAME=value`. */
export function settings(words: string[], stdin: string | null): string[] {
  const name = programName(words[0]);
  const args = words.slice(1);
  if (DECLARES.has(name)) return args.filter((word) => word.includes('='));
  // zsh writes a prompt behind the name: `read 'x?Name: '`.
  if (READS_INTO.has(name)) return args.map((word) => `${word.replace(/\?[^]*$/, '')}=${stdin ?? UNKNOWN}`);
  const target = printTarget(words);
  return target === null ? [] : target.rest.map((value) => `${target.name}=${value}`);
}

/** `printf -v NAME format …` writes into a variable, and so does zsh's `print -v`. */
function printTarget(words: string[]): { name: string; rest: string[] } | null {
  if (!['printf', 'print'].includes(programName(words[0]))) return null;
  for (let i = 1; i < words.length && /^-[^-]/.test(words[i] ?? ''); i += 1) {
    const glued = /^-[a-zA-Z]*?v([^]*)$/.exec(words[i] ?? '')?.[1];
    if (glued === undefined) continue;
    return glued === '' ? { name: words[i + 1] ?? '', rest: words.slice(i + 2) } : { name: glued, rest: words.slice(i + 1) };
  }
  return null;
}

/** Words the shell does arithmetic with (`sums`), or takes as the name of a variable (`names`). */
export function evaluated(words: string[]): { names: string[]; sums: string[] } {
  const name = programName(words[0]);
  const args = words.slice(1);
  if (name === 'let') return { names: [], sums: args };
  if (READS_INTO.has(name) || name === 'unset' || name === 'wait') return { names: args, sums: [] };
  if (DECLARES.has(name)) {
    const number = name === 'integer' || name === 'float' || args.some((word) => /^[-+]\w*[iEF]/.test(word));
    // In `export x='a[…]'` the brackets are in the value, which is only text.
    return number ? { names: [], sums: args } : { names: args.filter((word) => /^\w+\[/.test(word)), sums: [] };
  }
  if (name === 'test' || name === '[' || name === '[[') return compared(args);
  const target = printTarget(words);
  return { names: target === null ? [] : [target.name], sums: [] };
}

/** `-v NAME` looks a variable up. `[[ a -eq b ]]` does arithmetic on both sides, but `[ a -eq b ]` takes only numbers. */
function compared(args: string[]): { names: string[]; sums: string[] } {
  const names = args.filter((_, index) => args[index - 1] === '-v');
  const sign = /^-(eq|ne|lt|le|gt|ge)$/;
  const sums = args.at(-1) === ']]' ? args.filter((_, index) => sign.test(args[index - 1] ?? '') || sign.test(args[index + 1] ?? '')) : [];
  return { names, sums };
}

/** Known text with `$(` or a backtick was quoted, so nothing in it has run yet. */
export const quotesCode = (text: string): boolean => /\$\(|`|[<>]\(/.test(text);

/**
 * The shell expands an array index a second time, even one in single quotes:
 * `let 'a[$(cmd)]'` runs cmd. Returns the text to read again as the shell will,
 * or null if nothing in it can run. With `anywhere`, code outside `[` counts too.
 */
export function indexCode(text: string, anywhere = false): string | null {
  let found = false;
  let seen = anywhere;
  let depth = 0;
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const opens = text.charAt(i + 1) === '(';
    if (char === '[') {
      depth += 1;
      seen = true;
    } else if (char === ']') depth = Math.max(0, depth - 1);
    if (char === '\\' && /[\\$`]/.test(text.charAt(i + 1))) continue; // the first reading takes the backslash away
    if (seen && (char === '`' || (char === '$' && opens))) found = true;
    // `a[<(cmd)]` runs cmd too. Outside an index, `<(` is only "less than" and a bracket.
    if (depth > 0 && opens && (char === '<' || char === '>')) {
      found = true;
      out += '$';
    } else out += char;
  }
  return found ? out : null;
}

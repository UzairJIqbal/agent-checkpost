// Test helpers: a parser with the real grammar, and short ways to read its answer.
import { createBashParser, type Start } from '../src/bash/index.js';
import { decide, type Decision } from '../src/decide.js';
import { loadRules } from '../src/load.js';
import type { BashCall, Word } from '../src/schema.js';
import { grammarFiles } from './grammar.js';

export const HOME = '/Users/dev';
export const CWD = '/Users/dev/app';

const parser = await createBashParser(grammarFiles());

export function parse(line: string, start: Partial<Start> = {}): BashCall {
  return parser.parse(line, { cwd: CWD, home: HOME, shell: 'zsh', ...start });
}

/** An unknown piece is shown as `¿`, which no test line uses. */
export const show = (word: Word): string => word.map((piece) => piece ?? '¿').join('');

/** Every command as written, words joined with `|` so their borders show. */
export function commands(line: string, start?: Partial<Start>): string[] {
  const call = parse(line, start);
  if (call.problem !== undefined) return [`problem: ${call.problem}`];
  return call.commands.map(({ forms }) => form(forms[0]));
}

/** Every form of every command. */
export function forms(line: string, start?: Partial<Start>): string[][] {
  return parse(line, start).commands.map((command) => command.forms.map(form));
}

/** Every file, as `Read /path` or `Write /path`; a guess ends with ` ?`. */
export function files(line: string, start?: Partial<Start>): string[] {
  return parse(line, start).files.map(({ access, path, from }) => `${access} ${show(path)}${from === 'guess' ? ' ?' : ''}`);
}

/** Only the files that redirects name. */
export function redirects(line: string, start?: Partial<Start>): string[] {
  return parse(line, start).files.filter(({ from }) => from === 'redirect').map(({ access, path }) => `${access} ${show(path)}`);
}

/** The answer the engine gives for a line. Each rule is `decision tool text`, with `!` after the decision for a locked one. */
export function answer(line: string, rules: string[], start: Partial<Start> = {}): Decision['decision'] {
  const yaml = rules.map((rule, index) => {
    const [, decision = '', lock = '', tool = '', text = ''] = /^(allow|ask|deny)(!?) (\S+) ?(.*)$/.exec(rule) ?? [];
    const target = text === '' ? '' : `, ${tool === 'Bash' ? 'command' : 'path'}: ${JSON.stringify(text)}`;
    return `  - { id: r${String(index)}, tool: ${tool}${target}, decision: ${decision}, locked: ${String(lock === '!')}, reason: test }`;
  });
  const loaded = loadRules(`version: 1\nrules:\n${yaml.join('\n')}\n`);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.problems));
  return decide(parse(line, start), loaded, { cwd: start.cwd ?? CWD, home: start.home ?? HOME }).decision;
}

function form(one: { assign: Word[]; words: Word[] } | undefined): string {
  return [...(one?.assign ?? []), ...(one?.words ?? [])].map(show).join('|');
}

// Test helpers: a parser with the real grammar, and short ways to read its answer.
import { createBashParser, type Start } from '../src/bash/index.js';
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

/** Every file, as `Read /path` or `Write /path`. */
export function files(line: string, start?: Partial<Start>): string[] {
  return parse(line, start).files.map(({ access, path }) => `${access} ${show(path)}`);
}

function form(one: { assign: Word[]; words: Word[] } | undefined): string {
  return [...(one?.assign ?? []), ...(one?.words ?? [])].map(show).join('|');
}

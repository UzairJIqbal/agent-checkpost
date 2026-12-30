import { describe, expect, it } from 'vitest';
import { UNKNOWN } from '../match.js';
import { decodeAnsi, toWord, WordBuilder } from './words.js';

const bare = (text: string): string => {
  const builder = new WordBuilder();
  builder.bare(text);
  return builder.finish('/home').replaceAll(UNKNOWN, '¿');
};

describe('a word outside quotes', () => {
  it.each([
    ['plain', 'plain'],
    ['a\\ b', 'a b'],
    ['\\~/x', '~/x'],
    ['~', '/home'],
    ['~/x', '/home/x'],
    ['x~', 'x~'],
    ['HEAD~1', 'HEAD~1'],
    ['~bob/x', '¿/x'],
    ['~+/x', '¿/x'],
    ['--file=~/x', '--file=/home/x'],
    ['a=~bob/x', 'a=¿/x'],
    ['/a:~/b', '/a:/home/b'],
    ['.e*', '.e¿'],
    ['?nv', '¿nv'],
    ['.[a-e]nv', '.¿nv'],
    ['.\\*', '.*'],
    ['a[b', 'a[b'],
    ['{a,b}', '¿'],
    ['x{1..3}y', 'x¿y'],
    ['{a{b,c}d}', '{a¿d}'],
    ['{a*,b}', '¿'],
    ['stash@{0}', 'stash@{0}'],
    ['{}', '{}'],
  ])('%s becomes %s', (text, expected) => {
    expect(bare(text)).toBe(expected);
  });

  it.each(['a;b', 'a b', 'a`b', "a'b", 'a(b', '#x', 'a\\'])('refuses %j, which the grammar should never leave in a word', (text) => {
    expect(() => bare(text)).toThrow();
  });
});

describe("$'…'", () => {
  it.each([
    ['\\x2eenv', '.env'],
    ['\\056env', '.env'],
    ['a\\nb', 'a\nb'],
    ["it\\'s", "it's"],
    ['\\\\x', '\\x'],
    ['\\u002eenv', '¿002eenv'], // bash 3.2 does not know \u, zsh does
    ['\\0', '¿'],
    ['\\xff', '¿'],
  ])('%s', (text, expected) => {
    expect(decodeAnsi(text).replaceAll(UNKNOWN, '¿')).toBe(expected);
  });
});

it('toWord splits known text from unknown pieces', () => {
  expect(toWord('')).toEqual([]);
  expect(toWord('a')).toEqual(['a']);
  expect(toWord(`a${UNKNOWN}${UNKNOWN}b`)).toEqual(['a', null, null, 'b']);
});

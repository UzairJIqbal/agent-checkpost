import { describe, expect, it } from 'vitest';
import { commands } from './helpers.js';

describe('words, through the real grammar', () => {
  it.each([
    ['git status', 'git|status'],
    ['echo "rm -rf ~"', 'echo|rm -rf ~'],
    ["echo 'a\\'$HOME", 'echo|a\\/Users/dev'],
    ["echo 'it'\\''s'", "echo|it's"],
    ['cat "$HOME"/x ${HOME}/y $PWD/z', 'cat|/Users/dev/x|/Users/dev/y|/Users/dev/app/z'],
    ['cat "~/x" ~/x', 'cat|~/x|/Users/dev/x'],
    ['cat $X "$X/.env" "${X:-y}"', 'cat|¿|¿/.env|¿'],
    ['cat $PWD:h/.env "$PWD:/app"', 'cat|¿:h/.env|/Users/dev/app:/app'],
    ["cat $'\\x2eenv'", 'cat|.env'],
    ['cat $"hi"', 'cat|¿hi'],
    ['echo "a\nb" é😀 "é😀"', 'echo|a\nb|é😀|é😀'],
    ['echo "a \\"b\\" \\$x \\n"', 'echo|a "b" $x \\n'],
    ['echo a$ "a$" $ $((1+2)) $? $1', 'echo|a$|a$|$|¿|¿|¿'],
    ['echo {a,b} {1..3} {} [a-z]*', 'echo|¿|¿|{}|¿¿'],
    ['X=1 Y="a b" Z= cmd -v', 'X=1|Y=a b|Z=|cmd|-v'],
    ['""', ''],
    ['ls # rm x', 'ls'],
  ])('%s', (line, expected) => {
    expect(commands(line)).toEqual([expected]);
  });

  it('joins a line break inside a word, as the shell does', () => {
    expect(commands('cat .e\\\nnv')).toEqual(['cat|.env']);
    expect(commands('foo \\\n  -x \\\n  "a\\\nb"')).toEqual(['foo|-x|ab']);
    expect(commands("echo 'a\\\nb'")).toEqual(['echo|a\\\nb']);
    expect(commands('echo a\\\\\nls')).toEqual(['echo|a\\', 'ls']);
    expect(commands("echo 'a\\' \\\n b")).toEqual(['echo|a\\|b']);
  });

  it('a backslash at the end of a comment does not swallow the next line', () => {
    expect(commands('# note \\\nrm x')).toEqual(['rm|x']);
  });
});

describe('lines that are refused', () => {
  it.each([
    ['echo "hi', 'syntax'],
    ['echo $(ls', 'syntax'],
    ['if true; then', 'syntax'],
    ['cat *(e{rm x})', 'syntax'],
    ['cat .env\rx', 'unsupported'],
    ['echo a\r\nrm x', 'unsupported'],
    ['echo \u0000x', 'unsupported'],
    ['echo \u001b[0m', 'unsupported'],
    [`echo ${'a'.repeat(100_000)}`, 'too-long'],
  ])('%j: %s', (line, problem) => {
    expect(commands(line)).toEqual([`problem: ${problem}`]);
  });

  it('a folder that is not absolute', () => {
    expect(commands('ls', { cwd: 'app' })).toEqual(['problem: unsupported']);
  });
});

it('a line can be parsed many times, with the same answer', () => {
  const first = commands('cat $X ~/a');
  for (let i = 0; i < 200; i += 1) expect(commands('cat $X ~/a')).toEqual(first);
});

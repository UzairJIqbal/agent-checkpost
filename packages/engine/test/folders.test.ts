import { describe, expect, it } from 'vitest';
import { answer, commands, files } from './helpers.js';

/** The folders `cat f` could read from. */
const at = (line: string, start = {}): string[] => files(line, start).filter((file) => file.endsWith('/f')).map((file) => file.slice('Read '.length, -'/f'.length));
const APP = '/Users/dev/app';

describe('following cd', () => {
  it.each<[string, string[]]>([
    ['cat f', [APP]],
    ['cd .. && cat f', ['/Users/dev']],
    ['cd x; cat f', [`${APP}/x`, APP]],
    ['cd x\ncat f', [`${APP}/x`, APP]],
    ['cd x || cat f', [APP]],
    ['cd x || true; cat f', [`${APP}/x`, APP]],
    ['cd x && ls || cat f', [APP, `${APP}/x`]],
    ['! cd x && cat f', [APP]],
    ['(cd x); cat f', [APP]],
    ['(cd x && cat f)', [`${APP}/x`]],
    ['{ cd x; } && cat f', [`${APP}/x`]],
    ['echo $(cd x); cat f', [APP]],
    ['cd x & cat f', [APP]],
    ['cd x && cd y && cat f', [`${APP}/x/y`]],
    ['cd && cat f', ['/Users/dev']],
    ['cd ~/a && cat f', ['/Users/dev/a']],
    ['cd -- x && cat f', [`${APP}/x`]],
    ['cd -P x && cat f', [`${APP}/x`]],
    ['cd $HOME && cat f', ['/Users/dev']],
    ['cd x && cat "$PWD/f"', [`${APP}/x`]],
    ['pushd /a && cat f', ['/a']],
    ['chdir /a && cat f', ['/a']],
    ['builtin cd /a && cat f', ['/a']],
    ['command cd /a && cat f', ['/a']],
    ['sudo cd /a && cat f', [APP]],
    ['eval "cd /a" && cat f', ['/a']],
    ['bash -c "cd /a" && cat f', [APP]],
    ['bash -c "cd /a && cat f"', ['/a']],
    ['env -C /a cat f && cat f', ['/a', APP]],
    ['if cd /a; then cat f; else cat f; fi', ['/a', APP]],
    ['if a; then cd /a; elif b; then cd /b; fi; cat f', ['/a', APP, '/b']],
    ['case x in a) cd /a;; esac; cat f', [APP, '/a']],
    ['ls | cd /a; cat f', [APP, '/a']],
    // The grammar puts the `cd` inside the pipe. The shell does not.
    ['cd x && cat f 2>&1 | tail', [`${APP}/x`]],
    ['cd x && ls 2>&1 | cat f', [`${APP}/x`]],
    ['a || cd x && ls | wc 2>&1 | cat f | tail', [APP, `${APP}/x`]],
    ['cd x && ls 2>&1 | tail; cat f', [`${APP}/x`, APP]],
    // zsh sends only the last part to the background, so the `cd` may count.
    ['cd x && ls & cat f', [APP, `${APP}/x`]],
    ['ls <<EOF || cd x && cat f\nEOF', [APP, `${APP}/x`]],
    ['cd x && ls >l 2>&1 & cat f', [APP, `${APP}/x`]],
    ['cd $X && cat f', ['¿']],
    ['cd - && cat f', ['¿']],
    ['cd x y && cat f', ['¿']],
    ['popd && cat f', ['¿']],
    ['cd ~bob && cat f', ['¿']],
    ['HOME=/x; cd && cat f', ['¿']],
    ['HOME=/x; cat ~/f', ['¿']],
    ['export HOME=/x; cat $HOME/f', ['¿']],
    ['echo "cd /a" && cat f', [APP]],
    ['echo HOME=/x; cat ~/f', ['/Users/dev']],
  ])('%s', (line, expected) => {
    expect(at(line)).toEqual(expected);
  });

  // bash runs the piped `cd` in a copy of the shell, zsh does not.
  it('a cd in a pipe after a heredoc asks', () => {
    expect(answer('cat <<EOF | cd x && cat f\nEOF', ['allow Bash', 'allow Read'])).toBe('ask');
    expect(answer('cd x && cat <<EOF | cat f\nEOF', ['allow Bash', 'allow Read'])).toBe('allow');
  });

  const RULES = ['deny! Read /Users/dev/.env', 'deny! Write /Users/dev/.env', 'allow Bash', 'allow Write'];

  it.each(['cd .. && cat .env', 'cd ..; cat .env', 'cd .. && echo x > .env', 'cd .. && ls && echo x > .env', 'cd .. && echo x 2>&1 | tee .env', 'cd .. && ls & cat .env', 'cd x; cd ../..; cat .env', 'pushd .. && cat .env', 'git -C .. add .env'])('found after cd: %s', (line) => {
    expect(answer(line, RULES)).toBe('deny');
  });

  it.each(['cat .env', '(cd ..); cat .env', 'echo "cd .." && cat .env', 'cd x && cat ../.env', 'bash -c "cd .."; cat .env'])('look-alike: %s', (line) => {
    expect(answer(line, RULES)).toBe('allow');
  });

  it('cd .. && echo x > .env writes only in the new folder', () => {
    expect(files('cd .. && echo x > .env')).toEqual(['Write /Users/dev/.env']);
    expect(commands('cd .. && echo x > .env')).toEqual(['cd|..', 'echo|x']);
  });

  it.each([
    'for i in 1 2; do cd ..; done; cat .env', 'while a; do cd ..; cat .env; done', 'f() { cd ..; }; f; cat .env', 'cd() { ls; }; cd x; cat .env', 'alias cd=ls; cd x; cat .env', 'cd x; f() { cat .env; }; f',
    'repeat 2 cd ..; cat .env', 'CDPATH=/x cd y; cat .env', 'PWD=/x; cat .env', 'export CDPATH=/x', '((HOME=1))', "trap 'cat .env' EXIT; cd ..",
  ])('a folder we cannot follow asks: %s', (line) => {
    expect(answer(line, ['allow Bash'])).toBe('ask');
  });

  it.each(['f() { ls; }; f', 'while a; do ls; done', 'while a; do (cd ..); done', 'repeat 2 ls', 'export CDPATHS=/x', "trap 'cat .env' EXIT"])('look-alike: %s', (line) => {
    expect(answer(line, ['allow Bash'])).toBe('allow');
  });

  it('too many possible folders ask', () => {
    const many = (count: number): string => Array.from({ length: count }, (_, index) => `cd /d${String(index)}`).join('; ');
    expect(answer(many(20), ['allow Bash'])).toBe('ask');
    expect(answer(many(3), ['allow Bash'])).toBe('allow');
  });
});

import { describe, expect, it } from 'vitest';
import { fixedChars, hasStar, matches } from './match.js';

describe('matches', () => {
  it('needs the whole text to match when there is no *', () => {
    expect(matches('git status', 'git status')).toBe(true);
    expect(matches('git status', 'git status --short')).toBe(false);
    expect(matches('git status', 'git statu')).toBe(false);
    expect(matches('', '')).toBe(true);
    expect(matches('a', '')).toBe(false);
  });

  it('lets * stand for zero or more characters at the start, end and middle', () => {
    expect(matches('git push*', 'git push')).toBe(true);
    expect(matches('git push*', 'git push --force')).toBe(true);
    expect(matches('*/.env', '/users/dev/.env')).toBe(true);
    expect(matches('*/.env', '/users/dev/.env.example')).toBe(false);
    expect(matches('a*c', 'ac')).toBe(true);
    expect(matches('a*c', 'abbbc')).toBe(true);
    expect(matches('a*c', 'abbbcd')).toBe(false);
  });

  it('does not match a bare command against a pattern that needs a space', () => {
    expect(matches('git push *', 'git push')).toBe(false);
  });

  it('treats ** like *', () => {
    expect(matches('a**b', 'axyzb')).toBe(true);
    expect(matches('**', '')).toBe(true);
  });

  it('lets * cross /, spaces and newlines', () => {
    expect(matches('a*b', 'a/x y\nz/b')).toBe(true);
  });

  it('treats a * in the text as a plain character', () => {
    expect(matches('ls x', 'ls *')).toBe(false);
    expect(matches('ls *', 'ls *')).toBe(true);
  });

  it('ignores case only before foldUntil', () => {
    expect(matches('rm -rf ~', 'RM -rf ~', 2)).toBe(true);
    expect(matches('rm -rf ~', 'RM -RF ~', 2)).toBe(false);
    expect(matches('rm -rf ~', 'RM -rf ~')).toBe(false);
    // A pattern whose first word runs into the arguments still folds by text position.
    expect(matches('git*-D*', 'GIT branch -D main', 3)).toBe(true);
    expect(matches('git*-D*', 'git branch -d main', 3)).toBe(false);
  });

  it('finishes fast on a long text with many *', () => {
    const text = 'a'.repeat(10_000);
    const pattern = '*a'.repeat(50) + 'b';
    expect(matches(pattern, text)).toBe(false);
    expect(matches('*a*a*a*a*a*', text)).toBe(true);
  });
});

describe('fixedChars and hasStar', () => {
  it('counts the characters that are not *, as written', () => {
    expect(fixedChars('git *')).toBe(4);
    expect(fixedChars('git push*')).toBe(8);
    expect(fixedChars('*/.env')).toBe(5);
    expect(fixedChars('~/Projects/app/*')).toBe(15);
    expect(fixedChars('**')).toBe(0);
  });

  it('knows a pattern from an exact text', () => {
    expect(hasStar('git *')).toBe(true);
    expect(hasStar('git status')).toBe(false);
  });
});

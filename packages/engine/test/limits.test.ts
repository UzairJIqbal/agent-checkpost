// The longest lines. A check that takes too long is a failed hook, so every shape
// must finish, and a line that would take too long must be refused.
import { describe, expect, it } from 'vitest';
import { answer, parse } from './helpers.js';

const LONGEST = 99_000;
const fill = (piece: string): string => piece.repeat(Math.floor(LONGEST / piece.length));

// Each of these took 11 to 98 seconds before its limit or its fix, and about 2 seconds or less after.
describe('the longest line is answered in time', () => {
  it.each([
    ['cd again and again', `${fill('cd a;')}cat f`, 'ask'],
    ['a heredoc full of variables', `cat <<EOF\n${fill('$a x\n')}EOF`, 'allow'],
    ['a word full of `=~`', `x ${fill('=~a')}`, 'ask'],
    ['nothing but errors', fill('a )'), 'deny'],
    ['a long folder and thousands of files', `cd ${'d'.repeat(900)}; cd b; cd c; cd e; x ${fill('a ')}`, 'deny'],
  ])('%s', { timeout: 6_000 }, (_, line, expected) => {
    expect(answer(line, ['allow Bash'])).toBe(expected);
  });
});

describe('too many commands inside commands', () => {
  it.each([
    ['wrappers', `${'xargs '.repeat(17)}ls`],
    ['find in find', `${'find . -exec '.repeat(9)}ls`],
  ])('%s: refused', (_, line) => {
    expect(parse(line).problem).toBe('too-deep');
  });

  // A count, not the point where JavaScript runs out of stack: that point moves,
  // so a new hook process and a warm replay could answer the same line differently.
  it.each([
    ['&&', (n: number) => `${'ls && '.repeat(n)}ls`, 395, 405],
    ['subshells', (n: number) => `${'( '.repeat(n)}ls${' )'.repeat(n)}`, 395, 405],
    ['$( )', (n: number) => `echo ${'$('.repeat(n)}ls${')'.repeat(n)}`, 130, 140],
    ['in a heredoc', (n: number) => `cat <<E\n${'$(echo '.repeat(n)}ls${')'.repeat(n)}\nE`, 190, 205],
    ['added up through bash -c', (n: number) => `${'( '.repeat(200)}bash -c "${'( '.repeat(n)}ls${' )'.repeat(n)}"${' )'.repeat(200)}`, 180, 205],
  ])('levels of %s: fine up to the limit, refused after it', (_, line, fine, over) => {
    expect(parse(line(fine)).problem).toBeUndefined();
    expect(parse(line(over)).problem).toBe('too-deep');
  });

  it('a few are fine', () => {
    expect(parse('sudo env A=1 nohup nice -n 5 time timeout 5 xargs /bin/ls').problem).toBeUndefined();
    expect(answer('sudo env A=1 nohup nice -n 5 time timeout 5 xargs /bin/rm x', ['allow Bash', 'deny Bash rm *'])).toBe('deny');
    expect(answer('find . -exec find . -exec rm x \\;', ['allow Bash', 'deny Bash rm *'])).toBe('deny');
  });
});

describe('a folder longer than macOS allows is unknown', () => {
  const far = `cd ${'d'.repeat(1100)} && cat .env`;

  it('asks, and a rule can still deny', () => {
    expect(answer(far, ['allow Bash'])).toBe('ask');
    expect(answer(far, ['allow Bash', 'deny Read */.env'])).toBe('deny');
  });

  it('a long one that macOS allows is known', () => {
    expect(answer(`cd ${'d'.repeat(900)} && cat f`, ['allow Bash'])).toBe('allow');
  });
});

it('a line that was given up on does not change the next one', () => {
  const before = parse('rm x && ls');
  expect(parse(fill('a )')).problem).toBe('syntax');
  expect(parse('rm x && ls')).toEqual(before);
});

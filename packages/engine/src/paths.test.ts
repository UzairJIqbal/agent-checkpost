import { describe, expect, it } from 'vitest';
import { matches, UNKNOWN } from './match.js';
import { checkRulePath, normalizeAbsolute, normalizeCallPath, normalizeFolder, normalizeRulePath } from './paths.js';

const cwd = '/Users/dev/Projects/app';
const home = '/Users/dev';
const ENV = '/users/dev/projects/app/.env';

function call(path: string): string | null {
  const result = normalizeCallPath(path, cwd, home);
  return result.ok ? result.path : null;
}

describe('normalizeCallPath', () => {
  it('gives every spelling of the same file one form', () => {
    for (const spelling of ['.env', './.env', 'a/../.env', '/Users/dev/Projects/app/.env', '~/Projects/app/.env', '//Users//dev/Projects/app//.env', '/Users/dev/Projects/app/.env/', './x/./../.env']) {
      expect(call(spelling), spelling).toBe(ENV);
    }
  });

  it('compares ignoring case, like the default macOS disk', () => {
    expect(call('.ENV')).toBe(ENV);
  });

  it('treats two Unicode spellings of a name as one (NFC)', () => {
    expect(call('caf\u00e9.txt')).toBe(call('cafe\u0301.txt'));
  });

  it('never goes above /', () => {
    expect(call('../../../../../../etc/passwd')).toBe('/etc/passwd');
  });

  it('expands ~ alone', () => {
    expect(call('~')).toBe('/users/dev');
  });

  it('refuses an empty path and ~user', () => {
    expect(normalizeCallPath('', cwd, home)).toEqual({ ok: false, why: 'has an empty path' });
    expect(call('~bob/.env')).toBeNull();
  });
});

describe('normalizeRulePath', () => {
  it('never joins a pattern starting with * to a folder', () => {
    expect(normalizeRulePath('*/.env', home)).toBe('*/.env');
    expect(matches(normalizeRulePath('*/.env', home), ENV)).toBe(true);
  });

  it('expands ~/ and lower-cases', () => {
    expect(normalizeRulePath('~/Projects/App/*', home)).toBe('/users/dev/projects/app/*');
  });

  it('collapses . and .. before a *', () => {
    expect(normalizeRulePath('/a/./b/../c/*', home)).toBe('/a/c/*');
  });
});

describe('checkRulePath', () => {
  it('accepts /, ~/ and *', () => {
    expect(checkRulePath('/etc/hosts')).toBeNull();
    expect(checkRulePath('~/.ssh/*')).toBeNull();
    expect(checkRulePath('*/.env')).toBeNull();
  });

  it('refuses a relative path, ~user, .. after * and a pattern of only *', () => {
    expect(checkRulePath('./.env')).toMatch(/must start with/);
    expect(checkRulePath('.env')).toMatch(/must start with/);
    expect(checkRulePath('~bob/x')).toMatch(/must start with/);
    expect(checkRulePath('*/../x')).toMatch(/'\.\.' after a '\*'/);
    expect(checkRulePath('/a/*/../b')).toMatch(/'\.\.' after a '\*'/);
    expect(checkRulePath('*/')).toMatch(/not '\*'/);
    expect(checkRulePath('*/.')).toMatch(/not '\*'/);
  });
});

describe('normalizeFolder', () => {
  it('keeps case and drops a trailing /', () => {
    expect(normalizeFolder('/Users/dev/')).toBe('/Users/dev');
    expect(normalizeFolder('/')).toBe('/');
  });
});

describe('normalizeAbsolute, for paths with an unknown piece', () => {
  it('keeps the known start and end', () => {
    expect(normalizeAbsolute(`/a/./b/../${UNKNOWN}/.env`)).toBe(`/a/${UNKNOWN}/.env`);
    expect(normalizeAbsolute(`${UNKNOWN}/x/../.env`)).toBe(`${UNKNOWN}/.env`);
    expect(normalizeAbsolute('/a/..')).toBe('/');
  });

  it('forgets what comes before an unknown followed by ..', () => {
    // `$X` could be `b/c`, so `/a/$X/../.env` is not certainly `/a/.env`.
    expect(normalizeAbsolute(`/a/${UNKNOWN}/../.env`)).toBe(`${UNKNOWN}/.env`);
    expect(normalizeAbsolute(`/a/${UNKNOWN}/../../../.env`)).toBe(`${UNKNOWN}/.env`);
  });
});

it('a tool call path with a NUL character is refused', () => {
  expect(call(`/a${UNKNOWN}/.env`)).toBeNull();
});

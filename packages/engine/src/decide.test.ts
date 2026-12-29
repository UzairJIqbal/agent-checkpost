import { describe, expect, it } from 'vitest';
import { decide } from './decide.js';
import { loadRules } from './load.js';
import type { FileUse, LoadedRules, ToolCall, Where, Word } from './schema.js';

const where: Where = { cwd: '/Users/dev/Projects/app', home: '/Users/dev' };

// The sample rules file from prompts/02-decision-engine.md.
const SAMPLE = `version: 1
rules:
  - id: no-delete-home
    tool: Bash
    command: "rm -rf ~"
    decision: deny
    locked: true
    reason: "Deleting your home folder is never allowed."

  - id: git-status
    tool: Bash
    command: "git status"
    decision: allow
    reason: "Read-only."

  - id: git-any
    tool: Bash
    command: "git *"
    decision: allow
    reason: "Everyday git."

  - id: git-push
    tool: Bash
    command: "git push*"
    decision: ask
    reason: "Pushing changes the remote. Check the branch first."

  - id: env-files
    tool: [Read, Edit, Write, Grep]
    path: "*/.env"
    decision: deny
    locked: true
    reason: "Keep .env away from the model. Put the value in the Keychain instead."

  - id: project-files
    tool: [Read, Edit]
    path: "~/Projects/app/*"
    decision: allow
    reason: "Your own project."

  - id: web
    tool: WebFetch
    decision: ask
    reason: "Check the address before fetching."
`;

function rules(text: string): LoadedRules {
  const loaded = loadRules(text);
  if (!loaded.ok) throw new Error(`test rules are invalid: ${JSON.stringify(loaded.problems)}`);
  return loaded;
}

/** Build a rules file from short rule lines: id, tool, target, decision, locked. */
function file(...lines: string[]): LoadedRules {
  return rules(`version: 1\nrules:\n${lines.join('')}`);
}
function rule(id: string, tool: string, target: string, decision: string, locked = false): string {
  return `  - id: ${id}\n    tool: ${tool}\n${target === '' ? '' : `    ${target}\n`}    decision: ${decision}\n    locked: ${String(locked)}\n    reason: "Reason of ${id}."\n`;
}

/** Fully known commands. As the parser does, an unquoted `~` is already the home folder. */
const bash = (...commands: string[][]): ToolCall => ({
  kind: 'bash',
  commands: commands.map((words) => ({ forms: [{ assign: [], words: words.map((word) => [expand(word)]) }] })),
  files: [],
});
const expand = (word: string): string => (word === '~' || word.startsWith('~/') ? `/Users/dev${word.slice(1)}` : word);
const read = (path: string): ToolCall => ({ kind: 'file', tool: 'Read', path });
const sample = rules(SAMPLE);

describe('the eight example calls from the plan', () => {
  it('1. git status: exact beats pattern', () => {
    expect(decide(bash(['git', 'status']), sample, where)).toMatchObject({ decision: 'allow', rule: 'git-status' });
  });

  it('2. git push --force origin main: more fixed characters wins', () => {
    expect(decide(bash(['git', 'push', '--force', 'origin', 'main']), sample, where)).toMatchObject({ decision: 'ask', rule: 'git-push' });
  });

  it('3. git status then rm -rf ~: the strictest command wins', () => {
    const answer = decide(bash(['git', 'status'], ['rm', '-rf', '~']), sample, where);
    expect(answer).toMatchObject({ decision: 'deny', rule: 'no-delete-home' });
    expect(answer.parts).toEqual([
      { decision: 'allow', rule: 'git-status' },
      { decision: 'deny', rule: 'no-delete-home' },
    ]);
    expect(answer.reason).toBe("Command 2 of 2 is blocked by locked rule 'no-delete-home': Deleting your home folder is never allowed.");
  });

  it('4. echo "rm -rf ~": the harmless look-alike gets no decision', () => {
    expect(decide(bash(['echo', 'rm -rf ~']), sample, where)).toMatchObject({ decision: 'none', rule: null });
  });

  it('5. git log | sh: one allowed command never hides an unknown one', () => {
    const answer = decide(bash(['git', 'log'], ['sh']), sample, where);
    expect(answer).toMatchObject({ decision: 'none', rule: null });
    expect(answer.reason).toBe("No rule matches command 2 of 2, so Claude Code's own permission prompt decides.");
  });

  it('6. Read a/../.env: locked beats more specific', () => {
    expect(decide(read('a/../.env'), sample, where)).toMatchObject({ decision: 'deny', rule: 'env-files' });
  });

  it('7. the same without the lock: the ladder trap, 15 beats 5', () => {
    const unlocked = rules(SAMPLE.replace('decision: deny\n    locked: true\n    reason: "Keep', 'decision: deny\n    reason: "Keep'));
    expect(decide(read('a/../.env'), unlocked, where)).toMatchObject({ decision: 'allow', rule: 'project-files' });
  });

  it('8. WebFetch: a whole-tool rule', () => {
    expect(decide({ kind: 'other', tool: 'WebFetch' }, sample, where)).toMatchObject({ decision: 'ask', rule: 'web' });
  });
});

describe('two locked rules: the strictest wins, with no ladder', () => {
  // The allow comes first in the file, so file order cannot hide a bug.
  const ssh = file(
    rule('ssh-config-ok', 'Read', 'path: "~/.ssh/config"', 'allow', true),
    rule('no-ssh', 'Read', 'path: "~/.ssh/*"', 'deny', true),
  );

  it('a locked deny beats an exact locked allow', () => {
    expect(decide(read('~/.ssh/config'), ssh, where)).toMatchObject({ decision: 'deny', rule: 'no-ssh' });
  });

  it('only the locked deny matches another key', () => {
    expect(decide(read('/Users/dev/.ssh/id_ed25519'), ssh, where)).toMatchObject({ decision: 'deny', rule: 'no-ssh' });
  });

  it('a locked ask beats a more specific locked allow', () => {
    const rs = file(rule('ok', 'Bash', 'command: "npm test"', 'allow', true), rule('npm', 'Bash', 'command: "npm *"', 'ask', true));
    expect(decide(bash(['npm', 'test']), rs, where)).toMatchObject({ decision: 'ask', rule: 'npm' });
  });

  it('two locked rules with the same answer: the first in the file', () => {
    const rs = file(rule('first', 'Bash', 'command: "npm *"', 'deny', true), rule('second', 'Bash', 'command: "npm test"', 'deny', true));
    expect(decide(bash(['npm', 'test']), rs, where)).toMatchObject({ decision: 'deny', rule: 'first' });
  });

  it('a locked allow still beats an unlocked deny', () => {
    const rs = file(rule('no', 'Bash', 'command: "npm test"', 'deny'), rule('yes', 'Bash', 'command: "npm *"', 'allow', true));
    expect(decide(bash(['npm', 'test']), rs, where)).toMatchObject({ decision: 'allow', rule: 'yes' });
  });

  it('to carve out ~/.ssh/config, leave the broad rule unlocked', () => {
    const rs = file(rule('no-ssh', 'Read', 'path: "~/.ssh/*"', 'deny'), rule('ssh-config-ok', 'Read', 'path: "~/.ssh/config"', 'allow'));
    expect(decide(read('~/.ssh/config'), rs, where)).toMatchObject({ decision: 'allow', rule: 'ssh-config-ok' });
  });
});

describe('the ladder, unlocked', () => {
  it('exact beats pattern, even when the pattern has more fixed characters', () => {
    const rs = file(rule('long', 'Bash', 'command: "git status --short*"', 'deny'), rule('exact', 'Bash', 'command: "git status --short"', 'allow'));
    expect(decide(bash(['git', 'status', '--short']), rs, where)).toMatchObject({ rule: 'exact' });
  });

  it('pattern beats whole tool, even when the whole-tool rule is stricter', () => {
    const rs = file(rule('all', 'Bash', '', 'deny'), rule('ls', 'Bash', 'command: "ls*"', 'allow'));
    expect(decide(bash(['ls', '-la']), rs, where)).toMatchObject({ decision: 'allow', rule: 'ls' });
  });

  it('exact beats whole tool', () => {
    const rs = file(rule('all', 'Read', '', 'deny'), rule('one', 'Read', 'path: "/etc/hosts"', 'allow'));
    expect(decide(read('/etc/hosts'), rs, where)).toMatchObject({ decision: 'allow', rule: 'one' });
  });

  it('between patterns, more fixed characters wins, whatever the answer', () => {
    const rs = file(rule('short', 'Bash', 'command: "*--force*"', 'deny'), rule('long', 'Bash', 'command: "git push origin *"', 'allow'));
    expect(decide(bash(['git', 'push', 'origin', '--force']), rs, where)).toMatchObject({ decision: 'allow', rule: 'long' });
  });

  it('a tie on the same rung and count: deny > ask > allow', () => {
    const rs = file(
      rule('a', 'Bash', 'command: "x *"', 'allow'),
      rule('b', 'Bash', 'command: "* y"', 'ask'),
      rule('c', 'Bash', 'command: "x*y"', 'deny'),
    );
    expect(decide(bash(['x', 'y']), rs, where)).toMatchObject({ decision: 'deny', rule: 'c' });
    const noDeny = file(rule('a', 'Bash', 'command: "x *"', 'allow'), rule('b', 'Bash', 'command: "* y"', 'ask'));
    expect(decide(bash(['x', 'y']), noDeny, where)).toMatchObject({ decision: 'ask', rule: 'b' });
  });

  it('a full tie with the same answer: the first in the file', () => {
    const rs = file(rule('one', 'WebFetch', '', 'ask'), rule('two', 'WebFetch', '', 'ask'));
    expect(decide({ kind: 'other', tool: 'WebFetch' }, rs, where)).toMatchObject({ rule: 'one' });
  });

  it('a lock only applies to its own command', () => {
    const rs = file(rule('tests', 'Bash', 'command: "npm test"', 'allow', true));
    expect(decide(bash(['npm', 'test'], ['rm', '-rf', '/']), rs, where)).toMatchObject({ decision: 'none', rule: null });
  });
});

describe('fixed characters are counted after ~ is expanded', () => {
  // home is /Users/dev, so ~/… and /Users/dev/… name the same file and count the same.
  it('an unlocked deny on ~/.ssh/* beats an allow on /Users/dev/*', () => {
    const rs = file(rule('home', 'Read', 'path: "/Users/dev/*"', 'allow'), rule('ssh', 'Read', 'path: "~/.ssh/*"', 'deny'));
    expect(decide(read('~/.ssh/config'), rs, where)).toMatchObject({ decision: 'deny', rule: 'ssh' });
    expect(decide(read('/Users/dev/.ssh/config'), rs, where)).toMatchObject({ decision: 'deny', rule: 'ssh' });
    expect(decide(read('/Users/dev/notes.md'), rs, where)).toMatchObject({ decision: 'allow', rule: 'home' });
  });

  it('a deny on ~/x ties with an allow on /Users/dev/x, and the deny wins', () => {
    const rs = file(rule('full', 'Read', 'path: "/Users/dev/x"', 'allow'), rule('short', 'Read', 'path: "~/x"', 'deny'));
    expect(decide(read('/Users/dev/x'), rs, where)).toMatchObject({ decision: 'deny', rule: 'short' });
    expect(decide(read('~/x'), rs, where)).toMatchObject({ decision: 'deny', rule: 'short' });
  });

  it('"rm -rf ~" ties with "rm -rf /Users/dev", and the deny wins', () => {
    const rs = file(rule('full', 'Bash', 'command: "rm -rf /Users/dev"', 'allow'), rule('short', 'Bash', 'command: "rm -rf ~"', 'deny'));
    expect(decide(bash(['rm', '-rf', '~']), rs, where)).toMatchObject({ decision: 'deny', rule: 'short' });
    expect(decide(bash(['rm', '-rf', '/Users/dev']), rs, where)).toMatchObject({ decision: 'deny', rule: 'short' });
  });

  it('the same holds for command patterns: "rm -rf ~/*" against "rm -rf /Users/dev/*"', () => {
    const rs = file(rule('full', 'Bash', 'command: "rm -rf /Users/dev/*"', 'allow'), rule('short', 'Bash', 'command: "rm -rf ~/*"', 'deny'));
    expect(decide(bash(['rm', '-rf', '~/old']), rs, where)).toMatchObject({ decision: 'deny', rule: 'short' });
  });

  // The trade-off: a `~` rule against a `*`-first rule now depends on the home
  // folder's length. `~/app/*` is 7 under /u and 33 under the long home; `*/app/.env` is 9.
  describe('a ~ rule against a *-first rule follows the home folder length', () => {
    const rs = file(rule('app', 'Read', 'path: "~/app/*"', 'allow'), rule('env', 'Read', 'path: "*/app/.env"', 'deny'));

    it('short home /u: the deny has more fixed characters', () => {
      expect(decide(read('~/app/.env'), rs, { cwd: '/u', home: '/u' })).toMatchObject({ decision: 'deny', rule: 'env' });
    });

    it('long home: the allow has more fixed characters; lock the deny to make it hold everywhere', () => {
      const home = '/Users/averyveryverylongname';
      expect(decide(read('~/app/.env'), rs, { cwd: home, home })).toMatchObject({ decision: 'allow', rule: 'app' });
      const locked = file(rule('app', 'Read', 'path: "~/app/*"', 'allow'), rule('env', 'Read', 'path: "*/app/.env"', 'deny', true));
      expect(decide(read('~/app/.env'), locked, { cwd: home, home })).toMatchObject({ decision: 'deny', rule: 'env' });
    });
  });
});

describe('the whole call: deny > ask > none > allow', () => {
  const rs = file(
    rule('ok', 'Bash', 'command: "ok"', 'allow'),
    rule('check', 'Bash', 'command: "check"', 'ask'),
    rule('no', 'Bash', 'command: "no"', 'deny'),
  );
  const answer = (...programs: string[]): string => decide(bash(...programs.map((p) => [p])), rs, where).decision;

  it('orders the answers', () => {
    expect(answer('ok', 'ok')).toBe('allow');
    expect(answer('ok', 'unknown')).toBe('none');
    expect(answer('unknown', 'check')).toBe('ask');
    expect(answer('check', 'no', 'unknown')).toBe('deny');
  });

  it('explains an all-allowed call', () => {
    expect(decide(bash(['ok'], ['ok']), rs, where).reason).toBe("All 2 commands are allowed, by rule 'ok'.");
  });
});

describe('each rule type: a dangerous case and a harmless look-alike', () => {
  it('Bash command: rm -rf ~ / echo "rm -rf ~"', () => {
    expect(decide(bash(['rm', '-rf', '~']), sample, where).decision).toBe('deny');
    expect(decide(bash(['echo', 'rm -rf ~']), sample, where).decision).toBe('none');
  });

  it('file path: .env / .env.example', () => {
    expect(decide(read('.env'), sample, where).decision).toBe('deny');
    expect(decide(read('.env.example'), sample, where)).toMatchObject({ decision: 'allow', rule: 'project-files' });
  });

  it('whole tool: WebFetch / WebFetcher', () => {
    expect(decide({ kind: 'other', tool: 'WebFetch' }, sample, where).decision).toBe('ask');
    expect(decide({ kind: 'other', tool: 'WebFetcher' }, sample, where).decision).toBe('none');
  });

  it('a file rule only applies to its own tools', () => {
    expect(decide({ kind: 'file', tool: 'Glob', path: '.env' }, sample, where).decision).toBe('none');
    expect(decide({ kind: 'file', tool: 'Grep', path: '.env' }, sample, where).decision).toBe('deny');
  });
});

describe('spellings: which the engine alone catches', () => {
  const caught = (...words: string[]): string => decide(bash(words), sample, where).decision;

  it('caught: the program name in another case, and ~ written out', () => {
    expect(caught('RM', '-rf', '~')).toBe('deny');
    expect(caught('rm', '-rf', '/Users/dev')).toBe('deny');
    expect(caught('Git', 'status')).toBe('allow');
  });

  it('caught: a file path in every spelling', () => {
    for (const path of ['./.env', 'a/../.env', '/Users/dev/Projects/app/.env', '~/Projects/app/.ENV', '/USERS/dev/projects/app/.env']) {
      expect(decide(read(path), sample, where).decision, path).toBe('deny');
    }
  });

  it('not caught by the engine alone: the parser plan must hand over the stripped form too', () => {
    // These answer none, not allow: Claude Code still asks. Listed in "Ways around it".
    expect(caught('rm', '-fr', '~')).toBe('none');
    expect(caught('rm', '-r', '-f', '~')).toBe('none');
    expect(caught('rm', '-rf', '~/')).toBe('none');
    expect(caught('/bin/rm', '-rf', '~')).toBe('none');
    expect(caught('sudo', 'rm', '-rf', '~')).toBe('none');
    // With both forms handed over, strictest-wins catches the wrapper.
    expect(decide(bash(['sudo', 'rm', '-rf', '~'], ['rm', '-rf', '~']), sample, where).decision).toBe('deny');
    // And a path-qualified program is not allowed by `git *`.
    expect(caught('/tmp/evil/git', 'status')).toBe('none');
  });
});

describe('fail closed', () => {
  it('invalid rules deny every call, naming the line and rule', () => {
    const bad = loadRules('version: 1\nrules:\n  - id: git-status\n    tool: Bash\n    command: "git status"\n    decision: allow\n    lokced: true\n    reason: x\n');
    const answer = decide(bash(['git', 'status']), bad, where);
    expect(answer).toEqual({
      decision: 'deny',
      rule: null,
      reason: "The rules file has a problem at line 7, rule 'git-status': unknown key 'lokced'. Every call is blocked until it is fixed.",
      parts: [],
    });
    expect(decide({ kind: 'other', tool: 'WebFetch' }, bad, where).decision).toBe('deny');
  });

  it('counts the other problems', () => {
    const bad = loadRules('version: 1\nrules:\n  - id: a\n    tool: Bash\n  - id: b\n    tool: Bash\n');
    expect(decide(bash(['ls']), bad, where).reason).toMatch(/\(and 3 more\)/);
  });

  it('an empty Bash call, an empty command, or an empty program denies', () => {
    expect(decide(bash(), sample, where).decision).toBe('deny');
    expect(decide(bash(['git', 'status'], []), sample, where)).toMatchObject({ decision: 'deny', reason: 'Command 2 of 2 has no program name, so it is blocked.' });
    expect(decide(bash(['', 'x']), sample, where).decision).toBe('deny');
  });

  it('a program name with whitespace denies, so "git /x" cannot pass as git', () => {
    expect(decide(bash(['git /x']), sample, where).decision).toBe('deny');
    expect(decide(bash(['git\tstatus']), sample, where).decision).toBe('deny');
  });

  it('an empty path or ~user denies', () => {
    expect(decide(read(''), sample, where).decision).toBe('deny');
    expect(decide(read('~bob/.env'), sample, where).decision).toBe('deny');
  });

  it('a call whose kind and tool disagree denies', () => {
    const odd = [
      { kind: 'other', tool: 'Bash' },
      { kind: 'other', tool: 'Read' },
      { kind: 'file', tool: 'WebFetch', path: '/x' },
      { kind: 'file', tool: 'Read' },
      { kind: 'bash', commands: 'rm -rf ~' },
      { kind: 'bash', commands: [], files: [], extra: 1 },
      { kind: 'bash', commands: [['ls']], files: [] },
      { kind: 'bash', commands: [{ forms: [] }], files: [] },
      { kind: 'bash', commands: [{ forms: [{ assign: [], words: [['a\0b']] }] }], files: [] },
      { kind: 'bash', commands: [{ forms: [{ assign: [], words: [['git'], ['status']] }] }] },
      { kind: 'other', tool: '' },
      { kind: 'nope' },
      null,
    ];
    for (const call of odd) expect(decide(call as unknown as ToolCall, sample, where).decision, JSON.stringify(call)).toBe('deny');
  });

  it('a relative or missing folder denies', () => {
    expect(decide(bash(['git', 'status']), sample, { cwd: 'Projects/app', home: '/Users/dev' }).decision).toBe('deny');
    expect(decide(bash(['git', 'status']), sample, { cwd: '/x' } as unknown as Where).decision).toBe('deny');
  });

  it('a home folder with a trailing / still matches ~', () => {
    expect(decide(bash(['rm', '-rf', '/Users/dev']), sample, { cwd: '/', home: '/Users/dev/' }).decision).toBe('deny');
  });
});

describe('reasons never quote the command or the path', () => {
  // Clearly fake. Stands in for a real secret typed into a command or a file name.
  const FAKE = 'FAKE_TEST_SECRET_not_real_0000';

  it.each<[string, ToolCall]>([
    ['allowed command', bash(['git', 'status'], ['git', 'log', FAKE])],
    ['asked command', bash(['git', 'push', FAKE])],
    ['denied command', bash(['rm', '-rf', '~'], ['echo', FAKE])],
    ['unknown command', bash(['curl', FAKE])],
    ['program with a space', bash([`${FAKE} x`])],
    ['denied path', read(`/x/${FAKE}/.env`)],
    ['allowed path', read(FAKE)],
    ['unknown path', read(`/tmp/${FAKE}`)],
    ['~user path', read(`~${FAKE}`)],
  ])('%s', (_, call) => {
    expect(JSON.stringify(decide(call, sample, where))).not.toContain(FAKE);
  });
});

describe('same input, same answer', () => {
  it('gives the same answer every time', () => {
    const call = bash(['git', 'push'], ['git', 'status']);
    expect(decide(call, sample, where)).toEqual(decide(call, sample, where));
    expect(loadRules(SAMPLE)).toEqual(loadRules(SAMPLE));
  });
});

// ---- What the Bash parser sends (plan 03) ----------------------------------

const line = (words: Word[], files: FileUse[] = [], assign: Word[] = []): ToolCall => ({
  kind: 'bash',
  commands: [{ forms: [{ assign, words }] }],
  files,
});
const use = (from: FileUse['from'], access: FileUse['access'], ...path: Word): FileUse => ({ from, access, path });

describe('several forms of one command', () => {
  const rs = file(rule('no-rm', 'Bash', 'command: "rm *"', 'deny'), rule('sudo-ok', 'Bash', 'command: "sudo *"', 'allow'), rule('ls-ok', 'Bash', 'command: "ls*"', 'allow'));
  const sudo = (...words: string[]): ToolCall => ({
    kind: 'bash',
    commands: [{ forms: [{ assign: [], words: ['sudo', ...words].map((word) => [word]) }, { assign: [], words: words.map((word) => [word]) }] }],
    files: [],
  });

  it('a deny on the inner form wins, and it counts as one command', () => {
    const answer = decide(sudo('rm', 'x'), rs, where);
    expect(answer).toMatchObject({ decision: 'deny', rule: 'no-rm', parts: [{ decision: 'deny' }] });
    expect(answer.reason).toBe("The command is blocked by rule 'no-rm': Reason of no-rm.");
  });

  it('allow needs every form to be allowed', () => {
    expect(decide(sudo('ls'), rs, where).decision).toBe('allow');
    expect(decide(sudo('make'), rs, where).decision).toBe('none');
  });
});

describe('assignments', () => {
  const rs = file(rule('git', 'Bash', 'command: "git *"', 'allow'), rule('ci', 'Bash', 'command: "CI=1 git *"', 'allow'));
  it('are part of the text, so an allow on the program does not hide them', () => {
    expect(decide(line([['git'], ['status']], [], [['PATH=/tmp/evil']]), rs, where).decision).toBe('none');
    expect(decide(line([['git'], ['status']], [], [['CI=1']]), rs, where).decision).toBe('allow');
    expect(decide(line([['git'], ['status']], [], [['ci=1']]), rs, where).decision).toBe('none');
  });
  it('alone, get no decision instead of a deny', () => {
    expect(decide(line([], [], [['X=1']]), rs, where).decision).toBe('none');
    expect(decide(line([]), rs, where).decision).toBe('deny');
  });
});

describe('unknown values (choice 2)', () => {
  const rs = file(
    rule('rm-cache', 'Bash', 'command: "rm *"', 'allow', true),
    rule('no-ssh', 'Read', 'path: "~/.ssh/*"', 'deny'),
    rule('no-curl', 'Bash', 'command: "curl *"', 'deny'),
    rule('cat', 'Bash', 'command: "cat *"', 'allow'),
    rule('exact', 'Bash', 'command: "npm test"', 'deny'),
    rule('no-env', 'Read', 'path: "*/.env"', 'deny'),
  );

  it('ask, even with a locked allow', () => {
    const answer = decide(line([['rm'], [null]]), rs, where);
    expect(answer).toMatchObject({ decision: 'ask', rule: null });
    expect(answer.reason).toBe('The command has a value we cannot know before it runs, so it needs your approval.');
    expect(decide(line([['rm'], ['x']]), rs, where).decision).toBe('allow');
  });

  it('are still denied by a deny rule whose * covers them', () => {
    expect(decide(line([['curl'], ['http://', null]]), rs, where)).toMatchObject({ decision: 'deny', rule: 'no-curl' });
  });

  it('match only *, never a fixed character', () => {
    expect(decide(line([['npm'], [null]]), rs, where).decision).toBe('ask');
  });

  it('in a path: the known end still matches, and an ignored file asks', () => {
    const cat = (path: Word, from: FileUse['from'] = 'argument'): ToolCall => line([['cat'], ['x']], [use(from, 'Read', ...path)]);
    expect(decide(cat([null, '/.env']), rs, where)).toMatchObject({ decision: 'deny', rule: 'no-env' });
    expect(decide(cat(['/a/', null, '/../.env']), rs, where)).toMatchObject({ decision: 'deny', rule: 'no-env' });
    expect(decide(cat([null, '/notes.txt']), rs, where).decision).toBe('ask');
    expect(decide(cat([null, '/notes.txt'], 'guess'), rs, where).decision).toBe('ask');
    expect(decide(cat(['/a/notes.txt']), rs, where).decision).toBe('allow');
  });
});

describe('files in a Bash line (choice 1)', () => {
  const rs = file(
    rule('any', 'Bash', 'command: "*x*"', 'allow'),
    rule('logs', 'Write', 'path: "/logs/*"', 'allow'),
    rule('no-env', '[Read, Write]', 'path: "*/.env"', 'deny'),
    rule('etc', 'Write', 'path: "/etc/*"', 'ask'),
  );
  const answer = (...file: FileUse[]): string => decide(line([['x']], file), rs, where).decision;

  it('a redirect counts in full', () => {
    expect(answer(use('redirect', 'Write', '/logs/a'))).toBe('allow');
    expect(answer(use('redirect', 'Write', '/other'))).toBe('none');
    expect(answer(use('redirect', 'Write', '/etc/hosts'))).toBe('ask');
    expect(answer(use('redirect', 'Write', '/a/.env'))).toBe('deny');
  });

  it.each(['argument', 'guess'] as const)('an %s only makes it stricter', (from) => {
    expect(answer(use(from, 'Write', '/other'))).toBe('allow');
    expect(answer(use(from, 'Write', '/etc/hosts'))).toBe('ask');
    expect(answer(use(from, 'Read', '/a/b/../.ENV'))).toBe('deny');
    expect(answer(use(from, 'Read', '/a/.env.example'))).toBe('allow');
  });

  it('a file rule never allows a command that no rule allows', () => {
    expect(decide(line([['make']], [use('redirect', 'Write', '/logs/a')]), rs, where).decision).toBe('none');
  });

  it('a whole-tool rule applies to redirects and arguments, but not to a guess', () => {
    const all = file(rule('any', 'Bash', 'command: "x"', 'allow'), rule('writes', 'Write', '', 'ask'));
    expect(decide(line([['x']], [use('redirect', 'Write', '/a')]), all, where).decision).toBe('ask');
    expect(decide(line([['x']], [use('argument', 'Write', '/a')]), all, where).decision).toBe('ask');
    expect(decide(line([['x']], [use('guess', 'Write', '/a')]), all, where).decision).toBe('allow');
  });

  it('explains the answer without naming the file', () => {
    const denied = decide(line([['x']], [use('redirect', 'Write', '/a/.env')]), rs, where);
    expect(denied.reason).toBe("A file this line writes is blocked by rule 'no-env': Reason of no-env.");
    const allowed = decide(line([['x']], [use('redirect', 'Write', '/logs/a')]), rs, where);
    expect(allowed.reason).toBe("All commands and files in this line are allowed, by rules 'any', 'logs'.");
  });
});

describe('a file written from Bash also respects Edit rules', () => {
  const rs = file(
    rule('any', 'Bash', 'command: "x"', 'allow'),
    rule('write', 'Write', 'path: "/app/*"', 'allow', true),
    rule('no-edit', 'Edit', 'path: "/app/lock.yaml"', 'deny'),
    rule('ask-edit', 'Edit', 'path: "/app/config/*"', 'ask'),
    rule('edit', 'Edit', 'path: "/notes/*"', 'allow'),
  );
  const answer = (file: FileUse): unknown => decide(line([['x']], [file]), rs, where);

  it.each(['redirect', 'argument', 'guess'] as const)('%s: "deny Edit on X" is not bypassed by writing X', (from) => {
    expect(answer(use(from, 'Write', '/app/lock.yaml'))).toMatchObject({ decision: 'deny', rule: 'no-edit' });
    expect(answer(use(from, 'Write', '/app/config/a'))).toMatchObject({ decision: 'ask', rule: 'ask-edit' });
  });

  it('the look-alikes: another file, and reading the same file', () => {
    expect(answer(use('redirect', 'Write', '/app/lock.yaml.bak'))).toMatchObject({ decision: 'allow' });
    expect(answer(use('argument', 'Read', '/app/lock.yaml'))).toMatchObject({ decision: 'allow' });
  });

  it('an allow on Edit does not stand in for Write', () => {
    expect(answer(use('redirect', 'Write', '/notes/a'))).toMatchObject({ decision: 'none' });
  });
});

describe('a line the parser could not read', () => {
  it.each(['syntax', 'unsupported', 'too-long', 'too-deep'] as const)('%s denies and says what to do', (problem) => {
    const answer = decide({ kind: 'bash', commands: [], files: [], problem }, sample, where);
    expect(answer).toMatchObject({ decision: 'deny', rule: null });
    expect(answer.reason).toMatch(/so it is blocked\. [A-Z]/);
  });

  it('denies even if commands were found too', () => {
    const call = bash(['git', 'status']);
    expect(decide({ ...call, problem: 'syntax' } as ToolCall, sample, where).decision).toBe('deny');
  });
});

it('a quoted "~/x" is a file named ~, not the home folder', () => {
  expect(decide(line([['rm'], ['-rf'], ['~']]), sample, where).decision).toBe('none');
  expect(decide(line([['rm'], ['-rf'], ['/Users/dev']]), sample, where).decision).toBe('deny');
});

import { describe, expect, it } from 'vitest';
import { loadRules } from './load.js';
import type { Problem } from './schema.js';

function problems(text: string): Problem[] {
  const loaded = loadRules(text);
  if (loaded.ok) throw new Error('expected the rules to be invalid');
  return loaded.problems;
}

const head = 'version: 1\nrules:\n';

describe('loadRules: valid files', () => {
  it('loads the sample rules with their rung', () => {
    const loaded = loadRules(`${head}  - id: git-any
    tool: Bash
    command: "git *"
    decision: allow
    reason: "Everyday git."
  - id: project-files
    tool: [Read, Edit]
    path: "~/Projects/app/*"
    decision: allow
    reason: "Your own project."
  - id: git-status
    tool: Bash
    command: "git status"
    decision: allow
    locked: true
    reason: "Read-only."
  - id: web
    tool: WebFetch
    decision: ask
    reason: "Check the address."
`);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.rules.map((rule) => [rule.id, rule.rung, rule.locked, rule.line])).toEqual([
      ['git-any', 'pattern', false, 3],
      ['project-files', 'pattern', false, 8],
      ['git-status', 'exact', true, 13],
      ['web', 'tool', false, 19],
    ]);
    expect(loaded.rules[1]?.tools).toEqual(['Read', 'Edit']);
  });

  it('accepts an empty rule list', () => {
    expect(loadRules('version: 1\nrules: []\n')).toEqual({ ok: true, rules: [] });
  });

  it('reads YAML 1.2, so no and on stay text', () => {
    const loaded = loadRules(`${head}  - id: a\n    tool: Bash\n    command: "no"\n    decision: deny\n    reason: on\n`);
    expect(loaded.ok && loaded.rules[0]?.reason).toBe('on');
  });
});

describe('loadRules: YAML errors name the line', () => {
  it('a syntax error', () => {
    const [first] = problems('version: 1\nrules: [\n');
    expect(first?.line).toBe(3);
    expect(first?.message).toMatch(/YAML cannot be read/);
  });

  it('a duplicate key', () => {
    expect(problems(`${head}  - id: a\n    tool: Bash\n    tool: Read\n`)[0]).toMatchObject({ line: 5, message: 'a key appears twice in the same map' });
  });

  it('an alias with no anchor', () => {
    expect(problems(`${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: *nothing\n`)[0]).toMatchObject({ line: 6, message: expect.stringMatching(/alias/) as string });
  });

  it('a second document', () => {
    expect(problems('version: 1\nrules: []\n---\nversion: 1\n')[0]?.message).toMatch(/more than one YAML document/);
  });

  it('a tag we do not accept', () => {
    expect(problems(`version: 1\nrules: !evil []\n`)[0]).toMatchObject({ line: 2, message: expect.stringMatching(/tag/) as string });
  });

  it('an empty file', () => {
    expect(problems('')[0]?.message).toBe('the rules file is empty');
    expect(problems('# only a comment\n')[0]?.message).toBe('the rules file is empty');
  });
});

describe('loadRules: schema errors name the line and rule', () => {
  const rule = (extra: string): string => `${head}  - id: my-rule\n    tool: Bash\n    decision: deny\n    reason: "No."\n${extra}`;

  it('a typo in a key (lokced) fails instead of dropping the lock', () => {
    expect(problems(rule('    lokced: true\n'))).toEqual([{ line: 7, rule: 'my-rule', message: "unknown key 'lokced'" }]);
  });

  it('a missing reason, decision or version', () => {
    expect(problems(`${head}  - id: a\n    tool: Bash\n    decision: deny\n`)[0]).toMatchObject({ line: 3, rule: 'a', message: expect.stringMatching(/^reason is required/) as string });
    expect(problems(`${head}  - id: a\n    tool: Bash\n    reason: x\n`)[0]?.message).toMatch(/^decision is required/);
    expect(problems('rules: []\n')[0]?.message).toMatch(/^version is required/);
    expect(problems('version: 2\nrules: []\n')[0]).toMatchObject({ line: 1 });
  });

  it('wrong shapes', () => {
    expect(problems('just text\n')[0]?.message).toBe('the file must be a map with version and rules');
    expect(problems('- a\n')[0]?.message).toMatch(/^version is required/);
    expect(problems(`${head}  - just text\n`)[0]).toMatchObject({ line: 3, message: 'each rule must be a map' });
    expect(problems(rule('    locked: yes\n'))[0]).toMatchObject({ line: 7, message: 'locked must be true or false' });
    expect(problems(`${head}  - id: a\n    tool: []\n    decision: deny\n    reason: x\n`)[0]?.message).toMatch(/^tool is required/);
    expect(problems(`${head}  - id: a\n    tool: "mcp__x__*"\n    decision: deny\n    reason: x\n`)[0]?.message).toMatch(/no \*/);
    expect(problems(`${head}  - id: Bad_Id\n    tool: Bash\n    decision: deny\n    reason: x\n`)[0]).toMatchObject({ line: 3, rule: null });
    expect(problems(`${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: "   "\n`)[0]?.message).toMatch(/^reason/);
  });

  it('a duplicate id', () => {
    const text = `${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: x\n  - id: a\n    tool: Read\n    decision: deny\n    reason: x\n`;
    expect(problems(text)).toEqual([{ line: 7, rule: 'a', message: 'id is already used by the rule on line 3' }]);
  });

  it('a tool name wrong only in letter case names the right spelling', () => {
    const at = (tool: string): Problem | undefined => problems(`${head}  - id: a\n    tool: ${tool}\n    decision: deny\n    reason: x\n`)[0];
    expect(at('bash')).toMatchObject({ line: 4, rule: 'a', message: "tool names are case-sensitive: write 'Bash'" });
    expect(at('webfetch')?.message).toBe("tool names are case-sensitive: write 'WebFetch'");
    expect(at('read')?.message).toBe("tool names are case-sensitive: write 'Read'");
    expect(at('[Read, GREP]')?.message).toBe("tool names are case-sensitive: write 'Grep'");
  });

  it('exact tool names and unknown names (MCP tools) still load', () => {
    for (const tool of ['Bash', 'WebFetch', 'Read', 'mcp__github__create_issue', 'MyTool']) {
      expect(loadRules(`${head}  - id: a\n    tool: ${tool}\n    decision: deny\n    reason: x\n`).ok).toBe(true);
    }
  });

  it('command only with Bash, path only with file tools, never both', () => {
    expect(problems(`${head}  - id: a\n    tool: Read\n    command: "cat *"\n    decision: deny\n    reason: x\n`)[0]).toMatchObject({ line: 5, message: 'command works only with tool Bash' });
    expect(problems(`${head}  - id: a\n    tool: [Bash, Read]\n    command: "cat *"\n    decision: deny\n    reason: x\n`)[0]?.message).toBe('command works only with tool Bash');
    expect(problems(`${head}  - id: a\n    tool: Bash\n    path: "/x"\n    decision: deny\n    reason: x\n`)[0]?.message).toMatch(/^path works only with/);
    expect(problems(`${head}  - id: a\n    tool: WebFetch\n    path: "/x"\n    decision: deny\n    reason: x\n`)[0]?.message).toMatch(/^path works only with/);
    expect(problems(`${head}  - id: a\n    tool: Bash\n    command: "x"\n    path: "/x"\n    decision: deny\n    reason: x\n`)[0]?.message).toBe('a rule has command or path, not both');
  });

  it('bad patterns', () => {
    const path = (p: string): string | undefined =>
      problems(`${head}  - id: a\n    tool: Read\n    path: "${p}"\n    decision: deny\n    reason: x\n`)[0]?.message;
    expect(path('./.env')).toMatch(/must start with/);
    expect(path('*/../x')).toMatch(/'\.\.' after/);
    expect(path('**')).toMatch(/not '\*'/);
    expect(path('*/')).toMatch(/not '\*'/);
    expect(problems(`${head}  - id: a\n    tool: Bash\n    command: "**"\n    decision: deny\n    reason: x\n`)[0]?.message).toMatch(/not '\*'/);
  });

  it('reports every bad rule, in line order', () => {
    const text = `${head}  - id: a\n    tool: Bash\n    decision: maybe\n    reason: x\n  - id: b\n    tool: Bash\n    decision: deny\n    reasn: x\n`;
    expect(problems(text).map((problem) => [problem.line, problem.rule])).toEqual([
      [5, 'a'],
      [7, 'b'],
      [10, 'b'],
    ]);
  });
});

describe('loadRules: problems never quote a value from the file', () => {
  // Clearly fake. Stands in for a real secret pasted into the rules file by mistake.
  const FAKE = 'FAKE_TEST_SECRET_not_real_0000';

  it.each([
    ['a syntax error', `version: 1\nrules: [ "${FAKE}\n`],
    ['an alias name', `${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: *${FAKE}\n`],
    ['a bad decision', `${head}  - id: a\n    tool: Bash\n    decision: ${FAKE}\n    reason: x\n`],
    ['a wrong type', `${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: x\n    locked: ${FAKE}\n`],
    ['a malformed id', `${head}  - id: ${FAKE}\n    tool: Bash\n    decision: deny\n    reason: x\n`],
    ['an unknown key', `${head}  - id: a\n    tool: Bash\n    decision: deny\n    reason: x\n    ${FAKE}: 1\n`],
    ['a bad tool', `${head}  - id: a\n    tool: "${FAKE} x"\n    decision: deny\n    reason: x\n`],
    ['a bad path', `${head}  - id: a\n    tool: Read\n    path: "${FAKE}"\n    decision: deny\n    reason: x\n`],
    ['a bad tag', `version: 1\nrules: !${FAKE} []\n`],
  ])('%s', (_, text) => {
    const found = problems(text);
    expect(found.length).toBeGreaterThan(0);
    expect(JSON.stringify(found)).not.toContain(FAKE);
  });
});

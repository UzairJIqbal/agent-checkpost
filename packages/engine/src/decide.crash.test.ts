// In its own file, so the broken matcher does not touch the other tests.
import { describe, expect, it, vi } from 'vitest';
import { decide } from './decide.js';
import { loadRules } from './load.js';

vi.mock('./match.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./match.js')>();
  return {
    ...real,
    matches: () => {
      throw new Error('FAKE_TEST_SECRET_not_real_0000');
    },
  };
});

describe('a crash inside the engine', () => {
  it('denies with the engine-failed reason, and does not pass on the error text', () => {
    const rules = loadRules('version: 1\nrules:\n  - id: ok\n    tool: Bash\n    command: "git status"\n    decision: allow\n    reason: x\n');
    expect(rules.ok).toBe(true);
    const answer = decide({ kind: 'bash', commands: [{ forms: [{ assign: [], words: [['git'], ['status']] }] }], files: [] }, rules, { cwd: '/x', home: '/x' });
    expect(answer).toEqual({ decision: 'deny', rule: null, reason: 'The rules engine failed, so this call is blocked.', parts: [] });
  });
});

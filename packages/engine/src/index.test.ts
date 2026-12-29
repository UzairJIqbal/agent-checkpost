import { describe, expect, it } from 'vitest';
import { decide, loadRules, version } from './index.js';

describe('engine', () => {
  it('returns its version', () => {
    expect(version()).toBe('0.0.0');
  });

  it('exports loadRules and decide', () => {
    const rules = loadRules('version: 1\nrules:\n  - id: web\n    tool: WebFetch\n    decision: ask\n    reason: Check it.\n');
    expect(decide({ kind: 'other', tool: 'WebFetch' }, rules, { cwd: '/', home: '/Users/dev' })).toEqual({
      decision: 'ask',
      rule: 'web',
      reason: "This WebFetch call needs your approval, by rule 'web': Check it.",
      parts: [{ decision: 'ask', rule: 'web' }],
    });
  });
});

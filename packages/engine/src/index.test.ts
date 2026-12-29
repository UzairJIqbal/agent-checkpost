import { describe, expect, it } from 'vitest';
import { version } from './index.js';

describe('engine', () => {
  it('returns its version', () => {
    expect(version()).toBe('0.0.0');
  });

  it('gives the same answer every time', () => {
    expect(version()).toBe(version());
  });
});

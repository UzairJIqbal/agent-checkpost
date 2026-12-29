import { describe, expect, it } from 'vitest';
import { versions } from './index.js';

describe('cli', () => {
  it('reports its own version and the engine version from the workspace', () => {
    expect(versions()).toEqual({ cli: '0.0.0', engine: '0.0.0' });
  });
});

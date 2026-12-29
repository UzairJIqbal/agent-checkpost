import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBashParser } from '../src/bash/index.js';
import { grammarFiles } from './grammar.js';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('the two WASM files', () => {
  // A new fingerprint means a new grammar: read what changed, run the
  // differential test, and only then update the value here.
  it('are exactly the ones we reviewed', () => {
    const files = grammarFiles();
    expect(sha256(files.grammar)).toBe('8292919c88a0f7d3fb31d0cd0253ca5a9531bc1ede82b0537f2c63dd8abe6a7a');
    expect(sha256(files.runtime)).toBe('b64cf74c14a04c90fd4fc8a343632fd25a29ef9d91ae0ada0fe3eaf80cdcd658');
  });

  it('load and parse', async () => {
    const parser = await createBashParser(grammarFiles());
    expect(parser.parse('git status', { cwd: '/x', home: '/x', shell: 'zsh' }).problem).toBeUndefined();
  });

  it('a damaged file fails to load instead of giving a parser', async () => {
    const files = grammarFiles();
    await expect(createBashParser({ ...files, grammar: files.grammar.slice(0, 1000) })).rejects.toThrow();
  });
});

describe('the main entry point', () => {
  it('never imports the parser, so other tools do not pay for it', () => {
    const src = join(import.meta.dirname, '..', 'src');
    const main = readdirSync(src).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    expect(main).toContain('index.ts');
    for (const name of main) {
      expect(readFileSync(join(src, name), 'utf8'), name).not.toMatch(/from '(web-tree-sitter|\.\/bash\/)/);
    }
  });
});

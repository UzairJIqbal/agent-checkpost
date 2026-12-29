// Test helper: reads the two WASM files, as the hook will.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { GrammarFiles } from '../src/bash/index.js';

const require = createRequire(import.meta.url);

export function grammarFiles(): GrammarFiles {
  return {
    runtime: readFileSync(require.resolve('web-tree-sitter/web-tree-sitter.wasm')),
    grammar: readFileSync(require.resolve('tree-sitter-bash/tree-sitter-bash.wasm')),
  };
}

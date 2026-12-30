// Copy the Bash grammar and its license next to the built engine. We ship this
// one file instead of the whole package, which also has an install script.
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const from = dirname(require.resolve('tree-sitter-bash/package.json'));
const to = join(import.meta.dirname, '..', 'dist');

copyFileSync(join(from, 'tree-sitter-bash.wasm'), join(to, 'tree-sitter-bash.wasm'));
copyFileSync(join(from, 'LICENSE'), join(to, 'tree-sitter-bash.LICENSE'));

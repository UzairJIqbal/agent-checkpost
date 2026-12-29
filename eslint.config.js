import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Node built-ins the engine must never import. The engine is a pure function:
// no file, network or clock access (AGENTS.md, "Who owns what").
const nodeBuiltins = [
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram',
  'diagnostics_channel', 'dns', 'events', 'fs', 'http', 'http2', 'https', 'inspector',
  'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'readline', 'repl', 'stream',
  'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'v8', 'vm', 'worker_threads', 'zlib',
];
const engineMessage =
  'The engine is pure: no file, network or clock access. Pass what it needs in as input.';

export default defineConfig(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**'] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['*.js', '*.ts', 'packages/cli/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    files: ['packages/dashboard/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['packages/engine/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: nodeBuiltins.map((name) => ({ name, message: engineMessage })),
          patterns: [{ group: ['node:*', ...nodeBuiltins.map((n) => `${n}/*`)], message: engineMessage }],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['fetch', 'process', 'Date', 'performance', 'setTimeout', 'setInterval', 'require'].map((name) => ({
          name,
          message: engineMessage,
        })),
      ],
    },
  },
);

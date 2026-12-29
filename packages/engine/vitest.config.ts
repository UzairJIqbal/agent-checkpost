import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Use the TypeScript source of workspace packages, so tests need no build first.
  // Setting conditions replaces Vite's defaults, so the defaults are listed too.
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development|production'] } },
  test: {
    name: 'engine',
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
  },
});

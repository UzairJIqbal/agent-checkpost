import { defineConfig } from 'vitest/config';

// One run at the root; each package keeps its own settings in its own config.
export default defineConfig({
  test: {
    projects: ['packages/*'],
  },
});

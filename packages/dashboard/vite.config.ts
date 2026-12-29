import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Listen on 127.0.0.1 only (AGENTS.md invariant 4). The default "localhost"
// can resolve to the IPv6 address ::1 on macOS. strictPort fails instead of
// silently moving to another port.
const local = { host: '127.0.0.1', port: 5173, strictPort: true };

export default defineConfig({
  plugins: [react()],
  server: local,
  preview: { ...local, port: 4173 },
  test: {
    name: 'dashboard',
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});

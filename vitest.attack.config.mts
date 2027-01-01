import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * The attack scripts of the share link (lib/share/__attack__). They start servers on fixed ports 3411 to 3414 on 127.0.0.1 and
 * take seconds each, so they run one file at a time, outside the ordinary test run.
 * Run: ./node_modules/.bin/vitest run --config vitest.attack.config.mts --maxWorkers=1
 */
export default defineConfig({
  plugins: [{ name: 'external-node-sqlite', enforce: 'pre', resolveId: (id) => (id === 'node:sqlite' ? { id, external: true } : null) }],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: 'node',
    include: ['lib/share/__attack__/**/*.test.ts'],
    globals: false,
    setupFiles: ['./vitest.setup.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
});

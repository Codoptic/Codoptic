import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['lib/**/*.test.ts', 'scripts/**/*.test.ts', 'app/**/*.test.ts', 'components/**/*.test.tsx', 'tests/**/*.spec.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', '.next/**'],
    globals: false,
    setupFiles: ['./vitest.setup.ts'],
    // Many tests run a real runtime, git or a shell. The 5 s default failed two of them (taking 1.8 s to 5 s alone) when a probe run or the
    // typecheck shared the machine; a test that really hangs still fails, only later.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

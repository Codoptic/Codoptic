import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  // Node 22 leaves `sqlite` out of `module.builtinModules`, so Vite tries to bundle it for the happy-dom environment and the
  // test file fails to load. Node 24 lists it. The README promises Node 22.13, and CI runs 22.
  plugins: [{ name: 'external-node-sqlite', enforce: 'pre', resolveId: (id) => (id === 'node:sqlite' ? { id, external: true } : null) }],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname),
    },
  },
  test: {
    environment: 'happy-dom',
    // The page address relative requests go to. The default, localhost:3000, is where a person's own dev server may be listening.
    environmentOptions: { happyDOM: { url: 'http://codoptic-tests.invalid/' } },
    include: ['lib/**/*.test.ts', 'scripts/**/*.test.ts', 'app/**/*.test.ts', 'components/**/*.test.{ts,tsx}', 'tests/**/*.spec.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', '.next/**', 'lib/share/__attack__/**'],
    globals: false,
    setupFiles: ['./vitest.setup.ts'],
    // Many tests run a real runtime, git or a shell. The 5 s default failed two of them (taking 1.8 s to 5 s alone) when a probe run or the
    // typecheck shared the machine; a test that really hangs still fails, only later.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

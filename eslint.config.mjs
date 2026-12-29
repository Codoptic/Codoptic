import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import reactHooks from 'eslint-plugin-react-hooks';

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ['**/*.{js,jsx,mjs,ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // React 19 compiler rules, new with this lint baseline. Existing effect-driven state resets are
      // warnings until each is refactored on its own, so a framework upgrade does not change behaviour.
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/purity': 'warn',
      // A leading underscore marks a deliberately unused parameter or binding (kept from the old .eslintrc).
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.ts', '**/*.test.tsx', 'tests/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // Plain functions whose names start with "use" (use, useFeature, useBrowser, useStateDir, useTestFolders). None of these
    // files renders React. Listed one by one so that real hooks elsewhere in lib/ are still checked.
    files: [
      'lib/agents/outside/opencode.ts',
      'lib/code-space/runtime/run/validationPhase.ts',
      'lib/code-space/runtime/tools/userBrowserTool.ts',
      'lib/code-space/runtime/__tests__/{useFeature,userBrowserTool}.test.ts',
      'lib/mac-control/__tests__/computer.test.ts',
      'lib/tic/__tests__/**/*.ts',
      'scripts/live/**/*.ts',
      'vitest.setup.ts',
    ],
    rules: { 'react-hooks/rules-of-hooks': 'off' },
  },
  {
    // Small CommonJS servers that tests copy and start with plain node.
    files: ['lib/code-space/runtime/__fixtures__/**/server.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  globalIgnores(['public/**', '.next/**', 'out/**', 'build/**', 'next-env.d.ts', '.codoptic-cache/**', '.agent/**', '.tmp-*/**', 'coverage/**', 'playwright-report/**', 'test-results/**']),
]);

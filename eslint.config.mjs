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
    },
  },
  {
    files: ['**/__tests__/**', '**/*.test.ts', '**/*.test.tsx', 'tests/**'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  globalIgnores(['public/**', '.next/**', 'out/**', 'build/**', 'next-env.d.ts', '.codoptic-cache/**', '.agent/**', '.tmp-*/**', 'coverage/**', 'playwright-report/**', 'test-results/**']),
]);

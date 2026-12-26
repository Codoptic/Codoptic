import { describe, expect, it } from 'vitest';
import {
  detectCodeSpaceLanguage,
  isCodeSpaceHiddenPath,
  validateFreshStartManifest,
} from '../core';

describe('Code Space core helpers', () => {
  it('detects editor languages from common file extensions', () => {
    expect(detectCodeSpaceLanguage('app/page.tsx')).toBe('typescript');
    expect(detectCodeSpaceLanguage('styles/global.css')).toBe('css');
    expect(detectCodeSpaceLanguage('README.md')).toBe('markdown');
    expect(detectCodeSpaceLanguage('diagram.dsl')).toBe('codoptic');
    expect(detectCodeSpaceLanguage('Dockerfile')).toBe('dockerfile');
  });

  it('hides heavyweight generated folders by default', () => {
    expect(isCodeSpaceHiddenPath('node_modules/react/index.js')).toBe(true);
    expect(isCodeSpaceHiddenPath('.git/config')).toBe(true);
    expect(isCodeSpaceHiddenPath('src/components/Button.tsx')).toBe(false);
  });

  it('lists what a person wrote: tests, manifests and config', () => {
    for (const path of ['test/quote.test.js', 'src/__tests__/a.test.ts', 'package.json', 'tsconfig.json', 'Dockerfile', 'scripts/run.sh', 'public/logo.svg', 'config/app.ts']) expect(isCodeSpaceHiddenPath(path)).toBe(false);
    for (const path of ['package-lock.json', '.env.example', '.github/workflows/ci.yml', '.eslintrc.json']) expect(isCodeSpaceHiddenPath(path)).toBe(false);
    for (const path of ['dist/index.js', '.next/server/a.js', '.DS_Store']) expect(isCodeSpaceHiddenPath(path)).toBe(true);
  });

  it('shows docs folders and document files in the explorer by default', () => {
    expect(isCodeSpaceHiddenPath('docs', true)).toBe(false);
    expect(isCodeSpaceHiddenPath('docs/guide.pdf')).toBe(false);
    expect(isCodeSpaceHiddenPath('docs/spec.docx')).toBe(false);
    expect(isCodeSpaceHiddenPath('docs/notes.md')).toBe(false);
    expect(isCodeSpaceHiddenPath('documentation/readme.md')).toBe(false);
  });

  it('validates fresh-start planning zip manifests', () => {
    const valid = validateFreshStartManifest([
      'planning/app-plan.md',
      'dsl/system.dsl',
      'src/components/App.tsx',
    ]);

    expect(valid.ok).toBe(true);
    expect(valid.planningFiles).toEqual(['planning/app-plan.md']);
    expect(valid.dslOrCodeFiles).toEqual(['dsl/system.dsl', 'src/components/App.tsx']);

    const invalid = validateFreshStartManifest(['assets/logo.png', 'notes/readme.txt']);

    expect(invalid.ok).toBe(false);
    expect(invalid.missing).toEqual(['planning/instruction markdown', 'DSL or code files']);
  });
});

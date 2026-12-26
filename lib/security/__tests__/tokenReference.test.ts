import { describe, expect, it } from 'vitest';
import { referencesTokenLocation } from '../tokenReference';

describe('referencesTokenLocation (audit API-H1)', () => {
  it.each([
    'security find-generic-password -s "Codoptic sign-in" -w',
    'cat .codoptic-cache/api-token',
    'cat ./.codoptic-cache/api-token',
    'cat .codopt*/api-tok*',
    'cat .codoptic-cach?/api-token',
    'cat .codopt[i]c-cache/api-token',
    'cat .*/api-token',
    'cat ".codopt"*"/api-token"',
    'cat "/abs/project/.codopt*/api-tok*"',
    'cat ../project/.codopt*/api-tok*',
    'ls .cod*',
    'cat .codoptic-cache/{api-token,x}',
    'grep codoptic_session logs.txt',
    'cat */api-token',
    'cat ~/.codoptic/trust.json',
    'echo {} > "$HOME/.codoptic/trust.json"',
    'cat /Users/alice/.codoptic/projects/p/state.json',
    'cat .codoptic/projects/x.json',
    'cat .codoptic/trust/x',
  ])('flags %s', (line) => {
    expect(referencesTokenLocation(line)).toBe(true);
  });

  it.each([
    'cat README.md',
    'ls *',
    'ls -la',
    'git add *',
    'rg foo src/*.ts',
    'cat package.json',
    'npx vitest run lib/*',
    'cat src/app/*.tsx',
    'cat .codoptic/skills/review/SKILL.md',
    'cat ~/projects/app.ts',
  ])('lets %s through', (line) => {
    expect(referencesTokenLocation(line)).toBe(false);
  });
});

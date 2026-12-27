import { describe, expect, it } from 'vitest';
import { forcedPushVerdict } from '../terminalPolicy';
import { decideShellCommand } from '../shell/policy';

// A forced push that would rewrite or delete the default branch is refused at every autonomy level; a forced push to another
// named branch asks. Judged by the shell parser, so combined lines cannot hide one.
const ROOT = '/tmp/codoptic-push-test-root';

describe('forced pushes to the default branch are refused', () => {
  const refused: string[][] = [
    ['push', '-f', 'origin', 'main'],
    ['push', '--force', 'origin', 'main'],
    ['push', '--force-with-lease', 'origin', 'main'],
    ['push', '--force-with-lease=main:abc', 'origin', 'main'],
    ['push', '-fu', 'origin', 'master'],
    ['push', 'origin', '+main'],
    ['push', 'origin', '+HEAD:main'],
    ['push', 'origin', 'HEAD:main', '--force'],
    ['push', 'origin', 'HEAD:refs/heads/main', '-f'],
    ['push', '--mirror', 'origin'],
    ['push', '--delete', 'origin', 'main'],
    ['push', '-d', 'origin', 'main'],
    ['push', 'origin', ':main'],
    ['push', '-f', 'origin', 'HEAD'],
    ['push', '-f'],
    ['push', '--force'],
    ['-c', 'alias.p=push', 'p', '-f', 'origin', 'main'],
    ['-c', 'alias.yolo=push --force', 'yolo', 'origin', 'main'],
    ['-C', '.', 'push', '--force', 'origin', 'main'],
    ['--', 'push', '-f', 'origin', 'main'],
  ];
  it.each(refused)('refuses git %s', (...args) => {
    const verdict = forcedPushVerdict(args);
    expect(verdict?.verdict).toBe('deny');
  });

  it.each([
    'git push -f origin main',
    'git push origin +main',
    'git push --mirror origin',
    'npm test && git push --force origin main',
    'git status; git push -f origin main',
    'git push origin HEAD:main --force-with-lease',
  ])('refuses the shell line %s', (line) => {
    const decision = decideShellCommand(line, { root: ROOT });
    expect(decision.verdict).toBe('deny');
  });
});

describe('forced pushes to another named branch need approval', () => {
  it.each([
    ['push', '--force-with-lease', 'origin', 'feature/x'],
    ['push', '-f', 'origin', 'feature/x'],
    ['push', 'origin', '+feature/x'],
    ['push', 'origin', 'HEAD:feature/x', '--force'],
    ['push', '--delete', 'origin', 'feature/x'],
  ])('asks for git %s', (...args) => {
    expect(forcedPushVerdict(args)?.verdict).toBe('ask');
  });

  it('asks for a forced push to a branch named through an alias', () => {
    expect(forcedPushVerdict(['-c', 'alias.p=push', 'p', '-f', 'origin', 'feature/x'])?.verdict).toBe('ask');
  });
});

describe('pushes that are not forced are left to the usual push rule', () => {
  it.each([
    ['push', 'origin', 'main'],
    ['push', '-u', 'origin', 'HEAD'],
    ['push', 'origin', 'HEAD:feature/x'],
    ['status'],
  ])('is not a forced push: git %s', (...args) => {
    expect(forcedPushVerdict(args)).toBeNull();
  });
});

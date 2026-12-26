import { describe, expect, it } from 'vitest';
import { commandResult } from '../commandProof';

const state = (line: string, exitCode: number, stages: number[] | undefined, cited: string) => commandResult(cited, [{ line, exitCode, seq: 1, stages }], '/p').state;

// A run was refused `pnpm run typecheck | tail -3` as proof three times over, although every stage's exit code was on record.
describe('a command that ran inside a pipe', () => {
  it('is proven by its own exit code', () => {
    expect(state('cd /p && pnpm run typecheck 2>&1 | tail -3', 0, [0, 0], 'pnpm run typecheck')).toBe('passed');
    expect(state('cd /p && pnpm run typecheck 2>&1 | tail -3', 2, [2, 0], 'pnpm run typecheck')).toBe('failed');
  });

  it('stays unproven when its code is not known', () => {
    expect(state('pnpm run typecheck | tail -3', 0, undefined, 'pnpm run typecheck')).toBe('hidden');
    // Only the last pipe's codes are kept.
    expect(state('pnpm run typecheck | tail -3 && pnpm run lint | tail -3', 0, [0, 0], 'pnpm run typecheck')).toBe('hidden');
    expect(state('pnpm run typecheck | tail -3 && pnpm run lint | tail -3', 0, [0, 0], 'pnpm run lint')).toBe('passed');
    // Cut off by a reader that had enough.
    expect(state('npm test | head -5', 0, [141, 0], 'npm test')).toBe('hidden');
  });

  it('does not credit a pipe that never ran with the codes of the one before it', () => {
    expect(state('npm run build | grep ok && npm test | tail -3', 1, [0, 1], 'npm test')).not.toBe('passed');
  });
});

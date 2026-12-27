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

describe('a line with several pipes', () => {
  const line = 'pnpm run typecheck | tail -3 && pnpm run lint | tail -5';
  const seen = (pipes: number[][], cited: string, text = line) => commandResult(cited, [{ line: text, exitCode: 0, seq: 1, stages: pipes.at(-1), pipes }], '/p').state;

  it('proves each command by its own code', () => {
    expect(seen([[0, 0], [0, 0]], 'pnpm run typecheck')).toBe('passed');
    expect(seen([[0, 0], [0, 0]], 'pnpm run typecheck && pnpm run lint')).toBe('passed');
    expect(seen([[2, 0], [0, 0]], 'pnpm run typecheck')).toBe('failed');
  });

  it('leaves a command open when a pipe did not run or its reader stopped it', () => {
    expect(seen([[0, 0]], 'pnpm run typecheck')).toBe('hidden');
    expect(seen([[141, 0], [0, 0]], 'pnpm run typecheck')).toBe('hidden');
  });
});

describe('a command that ran with variables in front of it', () => {
  const ran = (line: string, exitCode: number, seq = 1) => ({ line, exitCode, seq });

  it('is found when cited without them, and says how it ran', () => {
    expect(commandResult('npm test', [ran('NODE_OPTIONS=--max-old-space-size=6144 npm test', 0)], '/p')).toMatchObject({ state: 'passed', ranAs: 'NODE_OPTIONS=--max-old-space-size=6144 npm test' });
    expect(commandResult('npm test', [ran('CI=1 npm test', 1)], '/p').state).toBe('failed');
  });

  it('does not stand in for a run without them that failed', () => {
    expect(commandResult('npm test', [ran('npm test', 1), ran('SKIP_SLOW=1 npm test', 0, 2)], '/p').state).toBe('failed');
  });

  it('does not match a citation that names other variables', () => {
    expect(commandResult('CI=2 npm test', [ran('CI=1 npm test', 0)], '/p').state).toBe('never');
  });
});

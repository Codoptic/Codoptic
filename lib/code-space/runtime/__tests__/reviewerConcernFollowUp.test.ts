import { describe, expect, it, vi } from 'vitest';
import { followUpOnReviewerConcern } from '../run/validationPhase';

function args(overrides: Partial<Parameters<typeof followUpOnReviewerConcern>[0]> = {}) {
  const continueWith = vi.fn(async () => ({ completed: true, success: true, summary: 'Fixed U.S. handling; test passes.', stopReason: 'completed' as const }));
  return {
    continueWith,
    value: {
      concern: 'countSentences splits U.S. into two sentences',
      ctx: { ledger: new Map([['services/score.js', { beforeContent: '', afterContent: 'x', deleted: false, existedBefore: true }]]) },
      loop: { continueWith },
      loopOptions: {} as never,
      emitRuntime: vi.fn(async () => {}),
      ...overrides,
    },
  };
}

// Re-bench round 4 (writer-score): the critic named the failing function exactly, and the concern only reached the
// final message. It now goes back to the agent for one turn.
describe('a reviewer concern', () => {
  it('goes back to the agent with the concern, and the agent turn is returned', async () => {
    const { value, continueWith } = args();
    const result = await followUpOnReviewerConcern(value);
    expect(continueWith).toHaveBeenCalledTimes(1);
    expect((continueWith.mock.calls[0] as unknown as [string])[0]).toContain('countSentences splits U.S.');
    expect(result?.summary).toBe('Fixed U.S. handling; test passes.');
  });

  it('goes back in one turn with what the check of the request found, or that alone', async () => {
    const both = args({ found: 'P3. It stops at 99.' });
    await followUpOnReviewerConcern(both.value);
    expect(both.continueWith).toHaveBeenCalledTimes(1);
    expect((both.continueWith.mock.calls[0] as unknown as [string])[0]).toMatch(/splits U\.S\.[\s\S]*\n\nP3\. It stops at 99\.$/);
    const alone = args({ concern: '', found: 'P3. It stops at 99.' });
    await followUpOnReviewerConcern(alone.value);
    expect((alone.continueWith.mock.calls[0] as unknown as [string])[0]).toBe('P3. It stops at 99.');
  });

  it('is not sent when there is none, nothing changed, or the run was stopped', async () => {
    const controller = new AbortController();
    controller.abort();
    for (const overrides of [{ concern: '' }, { ctx: { ledger: new Map() } }, { signal: controller.signal }]) {
      const { value, continueWith } = args(overrides as never);
      expect(await followUpOnReviewerConcern(value)).toBeUndefined();
      expect(continueWith).not.toHaveBeenCalled();
    }
  });
});

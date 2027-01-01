// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { draftFromRun, type RunSource } from '../saveRun';

const source = (run: { request?: string } | null, finalAnswer: string | null): RunSource => ({
  readRun: async () => run,
  readFinalAnswer: async () => finalAnswer,
});

describe('saving a real run as an example', () => {
  it('takes the run request as the input and its full final answer as the expected result', async () => {
    const draft = await draftFromRun('0123456789ab', source({ request: 'Review the login form' }, 'It flags the missing CSRF token.'));
    expect(draft).toEqual({
      ok: true,
      draft: { input: 'Review the login form', expected: 'It flags the missing CSRF token.', answer: 'It flags the missing CSRF token.', runId: '0123456789ab', expectedFromRun: true },
    });
  });

  it('refuses when there is no run record, and says so', async () => {
    const draft = await draftFromRun('0123456789ab', source(null, null));
    expect(draft.ok).toBe(false);
    if (!draft.ok) expect(draft.reason).toMatch(/no run/i);
  });

  it('refuses a run that has no finished answer yet', async () => {
    const draft = await draftFromRun('0123456789ab', source({ request: 'Still going' }, null));
    expect(draft.ok).toBe(false);
  });

  it('refuses a run id that is not a plain id', async () => {
    const draft = await draftFromRun('../../etc', source({ request: 'x' }, 'y'));
    expect(draft.ok).toBe(false);
  });
});

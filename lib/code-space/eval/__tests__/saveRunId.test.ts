// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { newRunId } from '../../runtime/runId';
import { draftFromRun, type RunSource } from '../saveRun';

// "Save the last run as an example" takes the app's own run ids. The source answers like a finished run would.
const finished = (id: string): RunSource => ({
  readRun: async (runId) => (runId === id ? { request: 'Fix the answer in src.ts.' } : null),
  readFinalAnswer: async (runId) => (runId === id ? 'Set answer to 42.' : null),
});

describe('saving a run as an example', () => {
  it('accepts the run id the app makes', async () => {
    const id = newRunId(1767225600000, () => 'k3j9x2');
    expect(id).toBe('run:1767225600000:k3j9x2');
    const draft = await draftFromRun(id, finished(id));
    expect(draft.ok).toBe(true);
  });

  it('refuses an id that could name a path', async () => {
    for (const bad of ['run:../etc/passwd', 'run:a/b:c', 'run:..:x', '../run:1:abc']) {
      const draft = await draftFromRun(bad, finished(bad));
      expect(draft).toEqual({ ok: false, reason: 'There is no such run.' });
    }
  });
});

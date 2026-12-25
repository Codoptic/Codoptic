import { expect, it } from 'vitest';
import type { CodeSpaceAgentSession } from '@/lib/code-space/core';
import { latestRunId, selectAwayRuns, withAwayRun } from '../workspace/reattach';

it('follows a run the server started again, keeping what the conversation already shows', () => {
  const session = { id: 's', status: 'interrupted', messages: [{ id: 'm', role: 'user', content: 'Add a test', createdAt: 1, metadata: { runId: 'run:1' } }, { id: 'n', role: 'system', content: '⚠ Interrupted', createdAt: 2 }], runFeed: [{ id: 'f' }] } as unknown as CodeSpaceAgentSession;
  const run = { sessionId: 's', fromRunId: 'run:1', runId: 'run:2', text: 'The server restarted.', startedAt: 2, restarted: true };
  expect(selectAwayRuns([session], [run])).toHaveLength(1);
  const next = withAwayRun(session, run);
  expect(latestRunId(next)).toBe('run:2');
  expect(next.messages.map((message) => message.id)).toEqual(['m', 'away-run:2']);
  expect(next.runFeed).toHaveLength(1);
  expect(next.messages.at(-1)).toMatchObject({ role: 'system', metadata: { notice: true } });
  expect(selectAwayRuns([{ ...next, status: 'verified' }], [run])).toHaveLength(0);
});

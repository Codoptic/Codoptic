import { describe, expect, it } from 'vitest';
import type { CodeSpacePendingDiff } from '../diffHunks';
import { handleValidationEvent } from '../workspace/agentEvents';
import { makeEnv } from './support/runStreamEnv';

// QA pass 3 QA-07: after "Cancel and revert" the files were back to how they were, but the diff card still offered Accept, and accepting
// would have written the reverted change again.

const diff = { diffId: 'd1', filePath: 'a.ts', oldContent: 'a', newContent: 'b' } as unknown as CodeSpacePendingDiff;

function run(completed: { status: string }) {
  const env = makeEnv();
  let pending: CodeSpacePendingDiff[] = [diff];
  let changesets = [{ filePath: 'a.ts', beforeContent: 'a', afterContent: 'b', acceptedAt: 1 }] as unknown as Array<{ filePath: string }>;
  env.deps.setPendingDiffs = (update) => {
    pending = typeof update === 'function' ? update(pending) : update;
  };
  env.deps.setAgentChangesets = ((update: unknown) => {
    changesets = typeof update === 'function' ? (update as (value: typeof changesets) => typeof changesets)(changesets) : (update as typeof changesets);
  }) as typeof env.deps.setAgentChangesets;
  handleValidationEvent({ type: 'structured_event', event: { id: 'e1', type: 'run.completed', runId: 'run:1', payload: { status: completed.status, phase: completed.status }, createdAt: 1 } } as Parameters<typeof handleValidationEvent>[0], env.deps, env.state);
  return { pending: () => pending, changesets: () => changesets };
}

describe('Cancel and revert', () => {
  it('removes the diff card and the applied-change record, so nothing offers to apply the reverted change again', () => {
    const result = run({ status: 'cancelled' });
    expect(result.pending()).toEqual([]);
    expect(result.changesets()).toEqual([]);
  });

  it('leaves the cards alone when validation finished normally', () => {
    const result = run({ status: 'verified' });
    expect(result.pending()).toHaveLength(1);
    expect(result.changesets()).toHaveLength(1);
  });
});

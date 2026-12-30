// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { offerSave } from '../workflowDraft';
import type { NodeRecord, RunRecord } from '../workflowStore';

const run = (status: RunRecord['status']): RunRecord => ({ runId: 'wf-offer-test', workflow: 'x', inputs: {}, status, startedAt: 0, updatedAt: 0, steps: [] });
const done = (node: string): NodeRecord => ({ node, step: node, key: 'k', state: 'done', finishedAt: 0 });

describe('offering to save a run as a workflow', () => {
  it('offers it only after a finished run that used several helpers', () => {
    expect(offerSave(run('done'), new Map([['a', done('a')]]))).toEqual({ offer: false, helpers: 1 });
    expect(offerSave(run('failed'), new Map([['a', done('a')], ['b', done('b')]]))).toEqual({ offer: false, helpers: 2 });
    expect(offerSave(run('done'), new Map([['a', done('a')], ['b', done('b')]]))).toEqual({ offer: true, helpers: 2 });
  });
});

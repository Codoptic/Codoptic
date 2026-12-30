import { describe, expect, it } from 'vitest';
import { phoneWorkflowView } from '../workflowSteps';
import type { NodeRecord, RunRecord } from '../../code-space/runtime/workflows/workflowStore';

const run: RunRecord = {
  runId: 'wf-ph-9',
  workflow: 'tidy',
  inputs: {},
  status: 'stopped',
  startedAt: 1,
  updatedAt: 2,
  steps: [
    { id: 'write-a', needs: [], mode: 'write', check: { kind: 'text' }, does: 'a', inputs: [] },
    { id: 'write-b', needs: [], mode: 'write', check: { kind: 'text' }, does: 'b', inputs: [] },
    { id: 'summary', needs: ['write-a', 'write-b'], mode: 'write', check: { kind: 'command', commands: ['ssh -V'] }, does: 's', inputs: [] },
  ],
  approvals: [{ node: 'summary', command: 'ssh -V', key: 'k' }],
};

describe('a saved workflow run as the phone shows it', () => {
  it('gives each step its state, and marks the step whose command waits for an OK', () => {
    const nodes = new Map<string, NodeRecord>([
      ['write-a', { node: 'write-a', step: 'write-a', key: 'x', state: 'done', finishedAt: 1, detail: 'Wrote a.md' }],
    ]);
    const view = phoneWorkflowView(run, nodes);
    expect(view.workflow).toBe('tidy');
    expect(view.status).toBe('stopped');
    expect(view.steps).toEqual([
      { id: 'write-a', state: 'done', detail: 'Wrote a.md' },
      { id: 'write-b', state: 'pending' },
      { id: 'summary', state: 'waiting' },
    ]);
  });

  it('shows a failed or stopped step as it stopped', () => {
    const nodes = new Map<string, NodeRecord>([['write-b', { node: 'write-b', step: 'write-b', key: 'y', state: 'failed', finishedAt: 1 }]]);
    expect(phoneWorkflowView({ ...run, approvals: [] }, nodes).steps[1]).toEqual({ id: 'write-b', state: 'failed' });
  });
});

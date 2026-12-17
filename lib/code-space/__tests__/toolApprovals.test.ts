import { describe, expect, it } from 'vitest';
import { reduceToolApprovals } from '../toolApprovals';

describe('reduceToolApprovals', () => {
  it('adds a parked call with a readable target and removes it on decision', () => {
    let state = reduceToolApprovals([], {
      type: 'tool.approval.required',
      runId: 'r1',
      payload: { toolCallId: 'c1', tool: 'run_command', reason: 'High risk', input: { command: 'npm', args: ['install', 'left-pad'] } },
    });
    expect(state).toHaveLength(1);
    expect(state[0]?.target).toBe('npm install left-pad');
    state = reduceToolApprovals(state, { type: 'tool.approval.required', runId: 'r1', payload: { toolCallId: 'c1', tool: 'run_command' } });
    expect(state).toHaveLength(1);
    expect(reduceToolApprovals(state, { type: 'tool.approved', payload: { toolCallId: 'c1' } })).toEqual([]);
  });

  it('ignores propose-only notices and clears a finished run', () => {
    expect(reduceToolApprovals([], { type: 'tool.approval.required', payload: { tool: 'edit_file' } })).toEqual([]);
    const state = reduceToolApprovals([], { type: 'tool.approval.required', runId: 'r2', payload: { toolCallId: 'c2', tool: 'edit_file', input: { edits: [{ path: 'a.ts' }, { path: 'a.ts' }] } } });
    expect(state[0]?.target).toBe('a.ts');
    expect(reduceToolApprovals(state, { type: 'run.completed', runId: 'r2' })).toEqual([]);
  });
});

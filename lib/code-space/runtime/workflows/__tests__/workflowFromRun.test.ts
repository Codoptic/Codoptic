import { describe, expect, it } from 'vitest';
import { defaultNameForRun, draftFromRunHelpers, helpersOfRun, type StoredEventLike } from '../workflowFromRun';
import { parseWorkflow } from '../workflowFormat';

const ev = (type: string, payload: Record<string, unknown>, at: number): StoredEventLike => ({ type, payload, createdAt: at });

const events: StoredEventLike[] = [
  ev('subagent.started', { role: 'Explorer', task: 'Find where tokens are issued.', readOnly: true, helperId: 'h1' }, 1),
  ev('subagent.started', { role: 'implementer', task: 'Add the expiry check to auth.ts.', readOnly: false, files: ['auth.ts'], helperId: 'h2' }, 2),
  ev('subagent.started', { role: 'implementer', task: 'Never finished.', readOnly: false, helperId: 'h3' }, 3),
  ev('subagent.completed', { role: 'Explorer', success: true, state: 'done', helperId: 'h1' }, 4),
  ev('subagent.completed', { role: 'implementer', success: true, state: 'done', helperId: 'h2' }, 5),
  ev('subagent.completed', { role: 'implementer', success: false, state: 'failed', helperId: 'h3' }, 6),
];

describe('a draft from an ordinary run\'s helpers', () => {
  it('keeps only helpers that finished, in the order they started', () => {
    expect(helpersOfRun(events).map((h) => h.id)).toEqual(['h1', 'h2']);
  });

  it('drafts a workflow that parses, chains the steps, and marks the write step with its files', () => {
    const draft = draftFromRunHelpers(events, 'run:1:abc', 'saved-expiry', 'From a run.');
    expect(draft.helpers).toBe(2);
    expect(draft.problems).toEqual([]);
    const parsed = parseWorkflow(draft.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workflow.steps.map((s) => [s.id, s.needs, s.mode])).toEqual([
      ['explorer', [], 'read'],
      ['implementer', ['explorer'], 'write'],
    ]);
    expect(parsed.workflow.steps[1]!.files).toEqual(['auth.ts']);
  });

  it('suggests a name per run', () => {
    expect(defaultNameForRun('run:1:abc')).toMatch(/^run-[0-9a-f]{6}$/);
    expect(defaultNameForRun('run:1:abc')).not.toBe(defaultNameForRun('run:2:abc'));
  });
});

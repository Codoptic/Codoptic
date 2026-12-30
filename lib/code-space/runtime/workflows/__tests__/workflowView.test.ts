import { describe, expect, it } from 'vitest';
import { foldWorkflowRuns, interruptedMessage, type WorkflowEventLike } from '../workflowView';

let seq = 0;
function ev(type: string, payload: Record<string, unknown>, at: number): WorkflowEventLike {
  seq += 1;
  return { id: `e${seq}`, type, payload: { workflowRunId: 'wf-run-1', workflow: 'research-question', ...payload }, createdAt: at };
}

const started = (at = 1000) => ev('workflow.started', { steps: [{ id: 'gather' }, { id: 'write-up' }, { id: 'check-claims' }] }, at);
const step = (node: string, state: string, at: number, detail?: string) => ev('workflow.step', { node, step: node.replace(/\.\d+$/, ''), state, at, ...(detail ? { detail } : {}) }, at);

describe('the run card view', () => {
  it('shows steps in order with their state, the running step and the first unfinished step', () => {
    const [run] = foldWorkflowRuns([started(), step('gather', 'running', 1100), step('gather', 'done', 1200), step('write-up', 'running', 1300)], { live: true });
    expect(run!.steps.map((s) => [s.id, s.state])).toEqual([['gather', 'done'], ['write-up', 'running'], ['check-claims', 'pending']]);
    expect(run!.current).toBe('write-up');
    expect(run!.resumeFrom).toBe('write-up');
    expect(run!.status).toBe('running');
  });

  it('counts a step reused from an earlier try as finished, so a run whose steps were reused can be saved', () => {
    const [run] = foldWorkflowRuns([started(), step('gather', 'reused', 1100), step('write-up', 'reused', 1200), step('check-claims', 'done', 1300), ev('workflow.finished', { status: 'done' }, 1400)], { live: false });
    expect(run!.status).toBe('done');
    expect(run!.finishedHelpers).toBe(3);
  });

  it('counts the items of a per-item step and reports a failed step with one sentence', () => {
    const events = [
      started(),
      step('gather', 'done', 1100),
      step('write-up', 'done', 1200),
      step('write-up.0', 'done', 1210),
      step('write-up.1', 'failed', 1220, 'The model stopped mid-answer. Retry after a moment. Then more.'),
    ];
    const [run] = foldWorkflowRuns(events, { live: false });
    const writeUp = run!.steps.find((s) => s.id === 'write-up')!;
    expect(writeUp.state).toBe('failed');
    expect(writeUp.items).toEqual({ done: 1, total: 2 });
    expect(writeUp.reason).toBe('The model stopped mid-answer.');
    expect(run!.failure).toEqual({ step: 'write-up', reason: 'The model stopped mid-answer.' });
    expect(run!.status).toBe('interrupted');
  });

  it('keeps the last lines of a failed check, so the card can show what the check printed', () => {
    const failed = ev('workflow.step', { node: 'write-up', step: 'write-up', state: 'failed', at: 1300, detail: 'Failed: `node check.mjs` fails', lines: ['a', 'b', 'c', 'd', 'e', 'tidy/summary.md must contain SUMMARY-OK'] }, 1300);
    const [run] = foldWorkflowRuns([started(), failed], { live: false });
    const writeUp = run!.steps.find((s) => s.id === 'write-up')!;
    expect(writeUp.state).toBe('failed');
    expect(writeUp.checkOutput).toEqual(['c', 'd', 'e', 'tidy/summary.md must contain SUMMARY-OK']);
  });

  it('keeps that a model is not available just now, with the model and the wait, for the run card', () => {
    const waiting = ev('workflow.waiting', { ms: 300_000, kind: 'model_missing', model: 'fr-code', detail: 'The model fr-code is not available just now. The run tries again in 5 minutes.' }, 1500);
    const [run] = foldWorkflowRuns([started(), step('gather', 'done', 1100), waiting], { live: true });
    expect(run!.status).toBe('waiting');
    expect(run!.waiting).toMatchObject({ ms: 300_000, kind: 'model_missing', model: 'fr-code' });
    expect(run!.waiting!.detail).toBe('The model fr-code is not available just now.');
  });

  it('says a step is trying again, and why, while its check failed and a repair runs', () => {
    const events = [started(), step('gather', 'done', 1100), step('write-up', 'retrying', 1200, 'The check failed: tidy/a.md must contain SUMMARY-OK. Then more.')];
    const [run] = foldWorkflowRuns(events, { live: true });
    const writeUp = run!.steps.find((s) => s.id === 'write-up')!;
    expect(writeUp.state).toBe('running');
    expect(writeUp.retrying).toBe('The check failed: tidy/a.md must contain SUMMARY-OK.');
    expect(run!.steps.find((s) => s.id === 'gather')!.retrying).toBeUndefined();
  });

  it('stops saying it is trying again once the repair reports', () => {
    const events = [started(), step('write-up', 'retrying', 1200, 'The check failed.'), step('write-up', 'running', 1300)];
    const [run] = foldWorkflowRuns(events, { live: true });
    expect(run!.steps.find((s) => s.id === 'write-up')!.retrying).toBeUndefined();
  });

  it('takes the end from the finish event, with merged and held branches', () => {
    const finish = ev('workflow.finished', { status: 'done', merged: ['a'], held: [{ node: 'b', branch: 'x', reason: 'conflict' }], summary: 'ok' }, 2000);
    const [run] = foldWorkflowRuns([started(), step('gather', 'done', 1100), finish], { live: false });
    expect(run!.status).toBe('done');
    expect(run!.merged).toEqual(['a']);
    expect(run!.held).toEqual([{ node: 'b', branch: 'x', reason: 'conflict' }]);
    expect(run!.resumeFrom).toBeUndefined();
    expect(run!.endedAt).toBe(2000);
  });

  it('shows a model-limit wait with its reason, and goes back to running when the work resumes', () => {
    const wait = ev('workflow.waiting', { ms: 60_000, detail: 'Rate limit reached. Resets soon.' }, 1500);
    const [waiting] = foldWorkflowRuns([started(), wait], { live: true });
    expect(waiting!.status).toBe('waiting');
    expect(waiting!.waiting).toEqual({ ms: 60_000, detail: 'Rate limit reached.' });
    const [resumed] = foldWorkflowRuns([started(), wait, step('gather', 'running', 1600)], { live: true });
    expect(resumed!.status).toBe('running');
    expect(resumed!.waiting).toBeUndefined();
  });

  it('keeps one card per run, in order, and ignores a repeated event', () => {
    const first = step('gather', 'done', 1100);
    const other = ev('workflow.started', { workflowRunId: 'wf-run-2', steps: [{ id: 'one' }] }, 3000);
    const runs = foldWorkflowRuns([started(), first, first, other], { live: false });
    expect(runs.map((r) => r.runId)).toEqual(['wf-run-1', 'wf-run-2']);
    expect(runs[0]!.steps.find((s) => s.id === 'gather')!.state).toBe('done');
  });

  it('shows a step that was running when the run was stopped as stopped, not running', () => {
    const events = [started(), step('gather', 'done', 1100), step('write-up', 'running', 1200), ev('workflow.finished', { status: 'stopped' }, 1300)];
    const [run] = foldWorkflowRuns(events, { live: false });
    expect(run!.status).toBe('stopped');
    expect(run!.steps.map((s) => [s.id, s.state])).toEqual([['gather', 'done'], ['write-up', 'stopped'], ['check-claims', 'pending']]);
    expect(run!.current).toBeUndefined();
    expect(run!.resumeFrom).toBe('write-up');
  });

  it('shows a step that was running when the server restarted as stopped too', () => {
    const [run] = foldWorkflowRuns([started(), step('gather', 'running', 1100)], { live: false });
    expect(run!.status).toBe('interrupted');
    expect(run!.steps[0]!.state).toBe('stopped');
  });

  it('tells a person a restarted workflow can be resumed, not that the task must be sent again', () => {
    expect(interruptedMessage([started(), step('gather', 'running', 1100)])).toMatch(/Resume/);
    expect(interruptedMessage([started()])).not.toMatch(/Send the task again/);
    expect(interruptedMessage([{ id: 'x', type: 'run.created', payload: {}, createdAt: 1 }])).toMatch(/Send the task again/);
  });

  it('shows what a finished step made and its model when the run recorded them, and nothing when it did not', () => {
    const events = [
      started(),
      ev('workflow.step', { node: 'gather', step: 'gather', state: 'done', at: 1100, detail: 'Found three sources. More follows.', model: 'a-small-model' }, 1100),
      step('write-up', 'done', 1200),
    ];
    const [run] = foldWorkflowRuns(events, { live: true });
    expect(run!.steps[0]).toMatchObject({ id: 'gather', made: 'Found three sources.', model: 'a-small-model' });
    expect(run!.steps[1]).not.toHaveProperty('made');
    expect(run!.steps[1]).not.toHaveProperty('model');
  });
});

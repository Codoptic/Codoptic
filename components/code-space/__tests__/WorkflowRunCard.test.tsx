import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowRunCard } from '../WorkflowRunCard';
import type { WorkflowRunView } from '@/lib/code-space/runtime/workflows/workflowView';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function run(overrides: Partial<WorkflowRunView>): WorkflowRunView {
  return {
    runId: 'wf-run-1',
    workflow: 'research-question',
    status: 'running',
    steps: [{ id: 'gather', state: 'done', startedAt: Date.UTC(2026, 11, 30, 9, 0, 0) }, { id: 'write-up', state: 'running' }, { id: 'check-claims', state: 'pending' }],
    current: 'write-up',
    resumeFrom: 'write-up',
    startedAt: Date.UTC(2026, 11, 30, 9, 0, 0),
    merged: [],
    held: [],
    finishedHelpers: 0,
    ...overrides,
  };
}

function render(view: WorkflowRunView, handlers: { onStop?: () => void; onSend?: (text: string) => void; disabled?: boolean } = {}) {
  act(() => root!.render(<WorkflowRunCard run={view} disabled={handlers.disabled ?? false} onStop={handlers.onStop ?? (() => {})} onSend={handlers.onSend ?? (() => {})} />));
  return container!;
}

function button(el: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;
}

describe('WorkflowRunCard', () => {
  it('says a step is trying again, with the failed check, while its repair runs', () => {
    const el = render(run({ steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'running', retrying: 'The check failed: tidy/a.md must contain SUMMARY-OK.' }], current: 'write-up' }));
    expect(el.textContent).toContain('Trying again');
    expect(el.textContent).toContain('The check failed: tidy/a.md must contain SUMMARY-OK.');
    expect(el.textContent).not.toContain('Running now');
  });

  it('shows the last lines a failed check printed under its step', () => {
    const el = render(run({ status: 'failed', steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'failed', reason: 'Failed: `node check.mjs` fails', checkOutput: ['tidy/summary.md must contain SUMMARY-OK'] }] }));
    expect(el.textContent).toContain('tidy/summary.md must contain SUMMARY-OK');
  });

  it('does not say Failed twice in the line under the run', () => {
    const el = render(run({ status: 'failed', steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'failed', reason: 'Failed: `node check.mjs` fails' }], failure: { step: 'write-up', reason: 'Failed: `node check.mjs` fails' } }));
    expect(el.textContent).toContain('Failed at write-up: node check.mjs fails');
    expect(el.textContent).not.toContain('Failed: Failed');
    expect(el.textContent).not.toContain('Failed at write-up: Failed:');
  });

  it('says it waits for an OK, not just Stopped, when a command waits for approval', () => {
    const el = render(run({ status: 'stopped', steps: [{ id: 'gather', state: 'done' }, { id: 'check', state: 'stopped', waitingCommand: 'ssh -V' }] }));
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Waiting for your OK');
  });

  it('says plainly that the model is not available just now, and when it tries again', () => {
    const el = render(run({ status: 'waiting', waiting: { ms: 300_000, detail: 'The model fr-code is not available just now.', kind: 'model_missing', model: 'fr-code' } }));
    expect(el.textContent).toContain('The model fr-code is not available just now.');
    expect(el.textContent).toContain('tries again in 5 min');
    expect(el.textContent).not.toContain('for a model limit to reset');
    expect(button(el, 'Stop')).toBeDefined();
  });

  it('offers a Change model button that opens the existing model picker, not the words "use another model"', () => {
    const picker = document.createElement('button');
    picker.setAttribute('data-model-picker', '');
    const opened = vi.fn();
    picker.addEventListener('click', opened);
    document.body.appendChild(picker);
    try {
      const el = render(run({ status: 'waiting', waiting: { ms: 300_000, detail: 'The model fr-code is not available just now.', kind: 'model_missing', model: 'fr-code' } }));
      expect(el.textContent).not.toMatch(/use another model/i);
      act(() => button(el, 'Change model')!.click());
      expect(opened).toHaveBeenCalledTimes(1);
    } finally {
      picker.remove();
    }
  });

  // The failure reason names the check in backticks for the log; the card is plain text, so the marks are not shown to the person.
  it('shows a failure reason without raw backticks, and keeps the command words', () => {
    const el = render(run({ status: 'failed', current: undefined, failure: { step: 'check-claims', reason: 'Failed: `npm test` fails' }, steps: [{ id: 'check-claims', state: 'failed', reason: 'Failed: `npm test` fails' }] }));
    expect(el.textContent).not.toContain('`');
    expect(el.textContent).toContain('npm test fails');
  });

  it('sends Resume once, then shows it is busy so a second press does nothing', () => {
    const onSend = vi.fn();
    const el = render(run({ status: 'stopped', current: undefined, steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'pending' }] }), { onSend });
    const resume = button(el, 'Resume')!;
    act(() => resume.click());
    act(() => resume.click());
    expect(onSend).toHaveBeenCalledTimes(1);
    const busy = button(el, 'Resuming…');
    expect(busy?.disabled).toBe(true);
    expect(busy?.getAttribute('aria-busy')).toBe('true');
  });

  it('sends Approve once, then shows it is busy so a second press does nothing', () => {
    const onSend = vi.fn();
    const el = render(run({ status: 'stopped', current: 'check', steps: [{ id: 'check', state: 'stopped', waitingCommand: 'ssh -V' }] }), { onSend });
    const approve = button(el, 'Approve check')!;
    act(() => approve.click());
    act(() => approve.click());
    expect(onSend).toHaveBeenCalledTimes(1);
    const busy = el.querySelector<HTMLButtonElement>('button[aria-label="Approve check"]');
    expect(busy?.textContent).toBe('Approving…');
    expect(busy?.disabled).toBe(true);
  });
  it('lists the steps in order, marks the running one, and offers Stop while it runs', () => {
    const onStop = vi.fn();
    const el = render(run({}), { onStop });
    const items = [...el.querySelectorAll('li')].map((li) => li.getAttribute('aria-current') ?? '');
    expect(items).toEqual(['', 'step', '']);
    expect(el.textContent).toContain('Running');
    act(() => button(el, 'Stop')!.click());
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(button(el, 'Resume')).toBeUndefined();
  });

  it('does not offer Resume on a failed run: the failed step has its own Run again from here', () => {
    const failedRun = run({ status: 'failed', current: undefined, resumeFrom: 'write-up', steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'failed', reason: 'Failed: `node check.mjs` fails' }], failure: { step: 'write-up', reason: 'Failed: `node check.mjs` fails' } });
    const el = render(failedRun, { onSend: vi.fn() });
    expect(button(el, 'Resume')).toBeUndefined();
    expect(button(el, 'Run again from write-up')).toBeDefined();
  });

  it('sends the run id with Resume after a stop, and with a step for Run again from here', () => {
    const onSend = vi.fn();
    const el = render(run({ status: 'stopped', current: undefined }), { onSend });
    act(() => button(el, 'Resume')!.click());
    // The command goes to the run; the conversation shows a short label, not the command.
    expect(onSend).toHaveBeenLastCalledWith('/research-question run=wf-run-1', 'Resumed research-question');
    expect(button(el, 'Run again from gather')).toBeUndefined();
    // The menu button is a 44 px target, so it can be pressed on a touch screen.
    expect(button(el, 'Actions for gather')!.className).toContain('min-h-11');
    expect(button(el, 'Actions for gather')!.className).toContain('min-w-11');
    act(() => button(el, 'Actions for gather')!.click());
    act(() => button(el, 'Run again from gather')!.click());
    expect(onSend).toHaveBeenLastCalledWith('/research-question run=wf-run-1 from=gather', 'Ran research-question again from gather');
  });

  it('shows a failed step with its reason, and offers Save as workflow after a finished run with two helpers', () => {
    const onSend = vi.fn();
    const failed = render(run({ status: 'failed', current: undefined, steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'failed', reason: 'The model stopped mid-answer.' }], failure: { step: 'write-up', reason: 'The model stopped mid-answer.' } }), { onSend });
    expect(failed.textContent).toContain('Failed at write-up: The model stopped mid-answer.');
    expect(button(failed, 'Run again from write-up')).toBeDefined();
    expect(button(failed, 'Actions for gather')).toBeDefined();
    const done = render(run({ status: 'done', current: undefined, resumeFrom: undefined, finishedHelpers: 3 }), { onSend });
    act(() => button(done, 'Save as workflow')!.click());
    expect(onSend).toHaveBeenLastCalledWith('/save-workflow wf-run-1');
  });

  it('keeps Resume disabled while another run is going in the conversation', () => {
    const el = render(run({ status: 'stopped' }), { disabled: true });
    expect(button(el, 'Resume')!.disabled).toBe(true);
  });

  it('offers Undo on a finished run that merged work, and sends the undo command', () => {
    const onSend = vi.fn();
    const el = render(run({ status: 'done', current: undefined, resumeFrom: undefined, merged: ['write-up'], endedAt: Date.UTC(2026, 11, 30, 9, 5, 0), steps: [{ id: 'write-up', state: 'done' }] }), { onSend });
    act(() => button(el, 'Undo')!.click());
    expect(onSend).toHaveBeenCalledWith('/undo-workflow wf-run-1', 'Undid research-question');
  });

  it('does not offer Undo when the run merged nothing', () => {
    const el = render(run({ status: 'done', current: undefined, resumeFrom: undefined, merged: [], steps: [{ id: 'write-up', state: 'done' }] }));
    expect(button(el, 'Undo')).toBeUndefined();
  });

  it('shows Undone and Redo when the repository says the run is undone, and sends the redo command', async () => {
    const onSend = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, state: 'undone' }), { status: 200 })));
    const view = run({ status: 'done', current: undefined, resumeFrom: undefined, merged: ['write-up'], steps: [{ id: 'write-up', state: 'done' }] });
    await act(async () => {
      act(() => root!.render(<WorkflowRunCard run={view} disabled={false} onStop={() => {}} onSend={onSend} projectRoot="/tmp/project" />));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container!.textContent).toContain('Undone');
    expect(button(container!, 'Undo')).toBeUndefined();
    act(() => button(container!, 'Redo')!.click());
    expect(onSend).toHaveBeenCalledWith('/redo-workflow wf-run-1', 'Put back research-question');
    vi.unstubAllGlobals();
  });

  it('says in words what each step made, the state and the wait, with the model under details', () => {
    const el = render(run({ steps: [{ id: 'gather', state: 'done', made: 'Found three sources.', model: 'a-small-model' }, { id: 'write-up', state: 'pending' }], current: 'write-up', waiting: { ms: 60_000, detail: 'The limit resets soon.' } }));
    expect(el.textContent).toContain('Gather');
    expect(el.textContent).toContain('Found three sources.');
    expect(el.textContent).toContain('Waiting for a model limit to reset');
    expect(el.textContent).not.toContain('model a-small-model');
    act(() => button(el, 'Show details')!.click());
    expect(el.textContent).toContain('model a-small-model');
    expect(button(el, 'Hide details')!.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows what a stopped step waits for, with Approve that resumes with that step named', () => {
    const onSend = vi.fn();
    const el = render(run({ status: 'stopped', current: undefined, resumeFrom: 'write-up', steps: [{ id: 'gather', state: 'done' }, { id: 'write-up', state: 'stopped', waitingCommand: 'npm test' }] }), { onSend });
    expect(el.textContent).toContain('Waiting for your OK to run npm test.');
    act(() => button(el, 'Approve write-up')!.click());
    expect(onSend).toHaveBeenCalledWith('/research-question run=wf-run-1 approve=write-up', 'Approved write-up');
  });
});

import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanRevisionPanel } from '../PlanRevisionPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const PLAN = ['## Summary', 'Cache lookups.', '### Milestone 1 — Add the cache', 'Wire it.', '### Milestone 2 — Test it', 'Cover it.'].join('\n');

const versions = [
  { filePath: '.agent/plans/s-aaa.md', createdAt: 1 },
  {
    filePath: '.agent/plans/s-bbb.md',
    createdAt: 2,
    parentFilePath: '.agent/plans/s-aaa.md',
    comments: 'Add a TTL',
    stepTitle: 'Milestone 1 — Add the cache',
    changes: { added: 2, removed: 1, sectionsChanged: ['Summary'] },
  },
];

function render(props: Partial<React.ComponentProps<typeof PlanRevisionPanel>> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onRequestRevision = vi.fn();
  const onOpenPlanFile = vi.fn();
  act(() => {
    root!.render(
      <PlanRevisionPanel
        sessionId="session-1"
        projectRoot="/work/project"
        planPath=".agent/plans/s-bbb.md"
        planContent={PLAN}
        disabled={false}
        onOpenPlanFile={onOpenPlanFile}
        onRequestRevision={onRequestRevision}
        {...props}
      />,
    );
  });
  return { onRequestRevision, onOpenPlanFile };
}

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

function buttonWith(text: string): HTMLButtonElement {
  const found = Array.from(container!.querySelectorAll('button')).find((button) => (button.getAttribute('aria-label') ?? button.textContent?.trim())?.startsWith(text));
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype =
    element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ versions, latest: versions[1]!.filePath }), { status: 200 })),
  );
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('PlanRevisionPanel', () => {
  it('lists the versions with the current one marked, what changed, and a view action for each', async () => {
    const { onOpenPlanFile } = render();
    await flush();
    act(() => buttonWith('Versions').click());
    const text = container!.textContent ?? '';
    expect(text).toContain('Version 1');
    expect(text).toContain('Version 2, current');
    expect(text).toContain('Asked for (step: Milestone 1 — Add the cache): Add a TTL');
    expect(text).toContain('+2 / −1 lines; sections changed: Summary');
    expect(text).toContain('A newer version exists, so this one cannot be built.');
    const views = Array.from(container!.querySelectorAll('button')).filter((button) => button.getAttribute('aria-label')?.startsWith('Open version'));
    act(() => views[0]!.click());
    expect(onOpenPlanFile).toHaveBeenCalledWith('.agent/plans/s-aaa.md');
  });

  it('sends the comments about one step, naming the step, against the current version', async () => {
    const { onRequestRevision } = render();
    await flush();
    act(() => buttonWith('Request changes').click());
    const textarea = container!.querySelector('textarea') as HTMLTextAreaElement;
    const select = container!.querySelector('select') as HTMLSelectElement;
    act(() => setValue(textarea, 'Keep the schema change out'));
    act(() => setValue(select, '1'));
    await act(async () => buttonWith('Revise plan').click());
    expect(onRequestRevision).toHaveBeenCalledWith({
      basePlanPath: '.agent/plans/s-bbb.md',
      comments: 'Keep the schema change out',
      stepIndex: 1,
      stepTitle: 'Milestone 2 — Test it',
    });
  });

  it('sends comments about the whole plan when no step is picked, and cannot send empty comments', async () => {
    const { onRequestRevision } = render();
    await flush();
    act(() => buttonWith('Request changes').click());
    const revise = buttonWith('Revise plan');
    expect(revise.disabled).toBe(true);
    act(() => setValue(container!.querySelector('textarea') as HTMLTextAreaElement, 'Tighten the summary'));
    await act(async () => buttonWith('Revise plan').click());
    expect(onRequestRevision).toHaveBeenCalledWith({ basePlanPath: '.agent/plans/s-bbb.md', comments: 'Tighten the summary' });
  });

  it('does not let a revision start while a run is going', async () => {
    render({ disabled: true });
    await flush();
    // A disabled button with a tip stays focusable and says so with aria-disabled.
    expect(buttonWith('Request changes').getAttribute('aria-disabled') === 'true' || buttonWith('Request changes').disabled).toBe(true);
  });

  it('cancels a comment without sending it', async () => {
    const { onRequestRevision } = render();
    await flush();
    act(() => buttonWith('Request changes').click());
    act(() => setValue(container!.querySelector('textarea') as HTMLTextAreaElement, 'Not sent'));
    act(() => buttonWith('Cancel').click());
    expect(container!.querySelector('textarea')).toBeNull();
    expect(onRequestRevision).not.toHaveBeenCalled();
  });
});

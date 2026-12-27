import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoopJournal } from '../LoopJournal';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

async function render(sessionId: string): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<LoopJournal sessionId={sessionId} />));
  return container;
}

describe('LoopJournal', () => {
  it('reads nothing until it is opened, then shows the rounds as a table and the watches', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      rows: [
        { round: 1, stage: 'Investigate', result: 'Read 3 files', evidence: '-', decision: '' },
        { round: 1, stage: 'Revalidate', result: 'pass · 0 open', evidence: 'npm test → 0', decision: '' },
      ],
      monitors: [{ id: 'mon-1', kind: 'job', reason: 'watch the build' }],
      rounds: 1,
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const el = await render('s journal');
    expect(fetchMock).not.toHaveBeenCalled();
    const button = el.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Journal');
    await act(async () => button.click());
    expect(fetchMock).toHaveBeenCalledWith('/api/code-space/journal?session=s%20journal');
    const text = el.textContent ?? '';
    expect(text).toMatch(/Watching a command: watch the build/);
    expect(el.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(text).toMatch(/npm test → 0/);
  });

  it('says so when nothing is recorded yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [], monitors: [], rounds: 0 }), { status: 200 })));
    const el = await render('empty');
    await act(async () => el.querySelector('button')!.click());
    expect(el.textContent).toMatch(/Nothing recorded yet/);
  });

  it('shows the error when the journal cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Say which conversation.' }), { status: 400 })));
    const el = await render('bad');
    await act(async () => el.querySelector('button')!.click());
    expect(el.querySelector('[role="alert"]')?.textContent).toMatch(/Say which conversation/);
  });
});

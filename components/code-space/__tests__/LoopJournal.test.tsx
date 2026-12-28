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

  it('reads the journal again when its live key moves while it is open, so the rows keep up with the work', async () => {
    const rows = (count: number) => new Response(JSON.stringify({ rows: Array.from({ length: count }, (_, index) => ({ round: index + 1, stage: 'Test', result: `round ${index + 1} done`, evidence: '-', decision: '' })), monitors: [], rounds: count }), { status: 200 });
    const fetchMock = vi.fn().mockResolvedValueOnce(rows(1)).mockResolvedValueOnce(rows(2));
    vi.stubGlobal('fetch', fetchMock);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(<LoopJournal sessionId="s1" liveKey="3:true" />));
    await act(async () => container!.querySelector('button')!.click());
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1);
    await act(async () => root!.render(<LoopJournal sessionId="s1" liveKey="4:true" />));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
  });

  it('clears an error once a read succeeds, and Try again reads it again', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Lost the connection.' }), { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ rows: [], monitors: [], rounds: 0 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const el = await render('retry');
    await act(async () => el.querySelector('button')!.click());
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Lost the connection.');
    const retry = Array.from(el.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Try again' || button.textContent?.includes('Try again'))!;
    await act(async () => retry.click());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.textContent).toMatch(/Nothing recorded yet/);
  });
});

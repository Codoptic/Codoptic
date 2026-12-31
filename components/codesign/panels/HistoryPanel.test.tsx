import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VERSION_NAME_MAX, type Design, type DesignElement, type DesignOp, type HistoryEntry } from '@/lib/codesign/types';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { HistoryPanel } from './HistoryPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const realFetch = globalThis.fetch;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  globalThis.fetch = realFetch;
});

/** A design with two recorded changes, and the history that goes with it. */
function withHistory() {
  const d0 = buildSample(SAMPLES[1]!).design;
  const board = d0.boards[0]!;
  const el = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
  const op: DesignOp = { op: 'style', board: board.id, id: el.id, set: { gap: '20px' } };
  const first = applyOps(d0, [op]);
  if (!first.ok) throw new Error(first.detail);
  const d1: Design = { ...first.design, revision: d0.revision + 1 };
  const entry: HistoryEntry = { revision: d1.revision, at: 1700000000000, by: 'person', label: 'Changed gap', ops: first.applied, undo: first.undo, requestId: 'r1', touched: first.touched };
  return { d0, d1, entry, board: board.id, el };
}

describe('HistoryPanel', () => {
  it('lists each change in plain words, with who made it', async () => {
    const { d1, entry } = withHistory();
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/history') ? { entries: [entry] } : { versions: [] }))) as unknown as typeof fetch;
    await act(async () => root.render(<HistoryPanel design={d1} boardId={d1.boards[0]!.id} apply={vi.fn()} />));
    await act(async () => {});
    const steps = host.querySelectorAll('ol[aria-label="Steps"] li');
    expect(steps.length).toBe(1);
    expect(steps[0]!.textContent).toContain('Changed gap');
    expect(steps[0]!.textContent).toContain('You');
  });

  it('looks at an earlier point without changing anything, then goes back as one new step', async () => {
    const { d0, d1, entry, board, el } = withHistory();
    // A second change after the first: looking at the first point must then differ from now.
    const heading = d1.boards[0]!.root.children.filter((c): c is DesignElement => 'tag' in c).find((c) => c.id !== el.id)!;
    const second = applyOps(d1, [{ op: 'style', board, id: heading.id, set: { 'margin-top': '9px' } }]);
    if (!second.ok) throw new Error(second.detail);
    const d2: Design = { ...second.design, revision: d1.revision + 1 };
    const entry2: HistoryEntry = { revision: d2.revision, at: 1700000001000, by: 'agent', label: 'Moved the heading', ops: second.applied, undo: second.undo, requestId: 'r2', touched: second.touched };
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/history') ? { entries: [entry, entry2] } : { versions: [] }))) as unknown as typeof fetch;
    const apply = vi.fn();
    await act(async () => root.render(<HistoryPanel design={d2} boardId={board} apply={apply} />));
    await act(async () => {});
    const look = host.querySelector<HTMLButtonElement>('button[aria-label="Look at the design after Changed gap"]')!;
    act(() => look.click());
    expect(apply).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Nothing has changed.');
    expect(host.querySelector('figcaption')?.textContent).toBe('Then');
    const back = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Go back to this point')!;
    act(() => back.click());
    expect(apply).toHaveBeenCalledTimes(1);
    const [ops, label] = apply.mock.calls[0] as unknown as [DesignOp[], string];
    expect(label).toMatch(/^Went back to/);
    const restored = applyOps(d2, ops);
    expect(restored.ok && restored.design.boards[0]!.root).toEqual(d1.boards[0]!.root);
    expect(d0).toBeDefined();
  });

  it('shows a take-back on the row it took back, so the two read as one item', async () => {
    const { d1, entry } = withHistory();
    const takeBack: HistoryEntry = { revision: d1.revision + 1, at: 1700000002000, by: 'person', label: '', ops: [], undo: [], requestId: 'u1', undoes: entry.revision };
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/history') ? { entries: [entry, takeBack] } : { versions: [] }))) as unknown as typeof fetch;
    await act(async () => root.render(<HistoryPanel design={d1} boardId={d1.boards[0]!.id} apply={vi.fn()} />));
    await act(async () => {});
    const rows = host.querySelectorAll('ol[aria-label="Steps"] li');
    expect(rows.length).toBe(1);
    expect(rows[0]!.textContent).toContain('Changed gap');
    expect(rows[0]!.textContent).toContain('taken back');
    expect(host.textContent).not.toContain('Took back');
  });

  it('gives the words the full width, on up to two lines, never cut with an ellipsis', async () => {
    const { d1, entry } = withHistory();
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/history') ? { entries: [entry] } : { versions: [] }))) as unknown as typeof fetch;
    await act(async () => root.render(<HistoryPanel design={d1} boardId={d1.boards[0]!.id} apply={vi.fn()} />));
    await act(async () => {});
    const label = host.querySelector<HTMLParagraphElement>('ol[aria-label="Steps"] li p')!;
    expect(label.className).toContain('line-clamp-2');
    expect(label.className).not.toContain('truncate');
  });

  it('says plainly when nothing has changed yet', async () => {
    const { d0 } = withHistory();
    globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/history') ? { entries: [] } : { versions: [] }))) as unknown as typeof fetch;
    await act(async () => root.render(<HistoryPanel design={d0} boardId={d0.boards[0]!.id} apply={vi.fn()} />));
    await act(async () => {});
    expect(host.textContent).toContain('No changes yet.');
  });

  it('stops the name of a point at the length the server keeps', async () => {
    const { d1 } = withHistory();
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ entries: [], versions: [] }))) as unknown as typeof fetch;
    await act(async () => root.render(<HistoryPanel design={d1} boardId={d1.boards[0]!.id} apply={vi.fn()} />));
    await act(async () => {});
    expect(host.querySelector<HTMLInputElement>('#version-name')!.maxLength).toBe(VERSION_NAME_MAX);
  });
});

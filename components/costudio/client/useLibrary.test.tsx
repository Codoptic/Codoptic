import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LibraryItem } from '../api';
import { useLibrary, REMOVE_UNDO_MS, type LibraryView } from './useLibrary';

const api = vi.hoisted(() => ({
  listLibrary: vi.fn(),
  removeLibraryEntry: vi.fn(async () => true),
  renameLibraryEntry: vi.fn(async () => ({ ok: true })),
  saveShotToLibrary: vi.fn(),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (id: string, name: string): LibraryItem => ({ id, kind: 'person', name, look: 'look', asset: null, at: 1 });
let box: HTMLDivElement;
const seen: { current: LibraryView | null } = { current: null };
function Probe() {
  const view = useLibrary();
  useEffect(() => {
    seen.current = view;
  });
  return null;
}
// Waits for promises only (not timers), so the fake clock below still runs the removal's timer when it is told to.
const flush = () => act(async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
});

beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  api.listLibrary.mockResolvedValue({ entries: [item('aaaaaaaa1', 'The baker'), item('bbbbbbbb2', 'The owner')], limit: 200 });
  api.removeLibraryEntry.mockClear();
});
afterEach(() => box.remove());

it('a removal is shown at once, can be taken back, and is sent only when the time runs out', async () => {
  vi.useFakeTimers();
  const root = createRoot(box);
  await act(async () => root.render(<Probe />));
  await flush();
  expect(seen.current!.entries.length).toBe(2);
  act(() => seen.current!.remove('aaaaaaaa1'));
  await flush();
  expect(seen.current!.entries.map((e) => e.id)).toEqual(['bbbbbbbb2']);
  expect(seen.current!.pending?.name).toBe('The baker');
  act(() => seen.current!.undoRemove());
  await flush();
  expect(seen.current!.entries.map((e) => e.id).sort()).toEqual(['aaaaaaaa1', 'bbbbbbbb2']);
  expect(api.removeLibraryEntry).not.toHaveBeenCalled();

  act(() => seen.current!.remove('bbbbbbbb2'));
  await flush();
  await act(async () => {
    vi.advanceTimersByTime(REMOVE_UNDO_MS);
  });
  await flush();
  expect(api.removeLibraryEntry).toHaveBeenCalledWith('bbbbbbbb2');
  root.unmount();
  vi.useRealTimers();
});

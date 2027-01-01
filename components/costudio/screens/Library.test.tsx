import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LibraryItem } from '../api';
import type { LibraryView } from '../client/useLibrary';
import { LibraryPicker } from './Library';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

const item = (n: number, name: string): LibraryItem => ({ id: `e${n}`, kind: 'look', name, look: '', asset: null } as unknown as LibraryItem);
const view = (entries: LibraryItem[]): LibraryView => ({ entries, limit: 200, loaded: true } as unknown as LibraryView);

/** A long name must not widen the list: every row takes the list's width, so the panel never runs off the screen. */
it('keeps each library row inside the list when a name is long', async () => {
  const long = item(1, 'A very long library name that keeps going past the card and on and on and on until it ends');
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view([long])} disabled={false} onPick={vi.fn()} />));
  const list = box.querySelector('[aria-label="Library entries"]') as HTMLElement;
  expect(list.className).toContain('grid-cols-[minmax(0,1fr)]');
  expect(list.className).toContain('min-w-0');
  expect(list.querySelector('li')?.className).toContain('min-w-0');
  root.unmount();
});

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

/** An entry whose picture file is gone shows a word in place of the picture, not the browser's broken-image mark. */
it('shows a word when an entry\'s picture file is missing', async () => {
  const withPicture = { ...item(2, 'Harbour 002'), asset: { hash: 'a'.repeat(64) } } as unknown as LibraryItem;
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view([withPicture])} disabled={false} onPick={vi.fn()} />));
  const img = box.querySelector('img') as HTMLImageElement;
  expect(img).not.toBeNull();
  await act(async () => { img.dispatchEvent(new Event('error')); });
  expect(box.querySelector('img')).toBeNull();
  expect(box.textContent).toContain('No picture');
  root.unmount();
});

const many = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1, `Harbour ${String(i + 1).padStart(3, '0')}`));
const typeInto = async (input: HTMLInputElement, text: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** The search box appears from 12 entries on, not before. */
it('shows the search box only from 12 entries', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view(many(11))} disabled={false} onPick={vi.fn()} />));
  expect(box.querySelector('input[type="search"]')).toBeNull();
  await act(async () => root.render(<LibraryPicker library={view(many(12))} disabled={false} onPick={vi.fn()} />));
  expect(box.querySelector('input[type="search"]')).not.toBeNull();
  root.unmount();
});

/** Search matches by name and by kind, and says so when nothing matches, with a way to clear it. */
it('filters by name and by kind, and offers a clear when nothing matches', async () => {
  const entries = [...many(11), { ...item(99, 'Bakery counter', ), kind: 'place' } as unknown as LibraryItem];
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view(entries)} disabled={false} onPick={vi.fn()} />));
  const input = box.querySelector('input[type="search"]') as HTMLInputElement;
  await typeInto(input, 'bakery');
  expect(box.querySelectorAll('[aria-label="Library entries"] li')).toHaveLength(1);
  await typeInto(input, 'place');
  expect(box.querySelectorAll('[aria-label="Library entries"] li')).toHaveLength(1);
  await typeInto(input, 'zzz');
  expect(box.querySelectorAll('[aria-label="Library entries"] li')).toHaveLength(0);
  expect(box.textContent).toContain('Nothing matches');
  const clear = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Clear search') as HTMLButtonElement;
  expect(clear).toBeTruthy();
  await act(async () => clear.click());
  expect(box.querySelectorAll('[aria-label="Library entries"] li')).toHaveLength(12);
  expect(box.textContent).not.toContain('Nothing matches');
  root.unmount();
});

/** The down arrow in the search box moves focus into the list. */
it('moves focus from the search box into the list with the down arrow', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view(many(12))} disabled={false} onPick={vi.fn()} />));
  const input = box.querySelector('input[type="search"]') as HTMLInputElement;
  input.focus();
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  expect(document.activeElement?.closest('[aria-label="Library entries"]')).not.toBeNull();
  root.unmount();
});

/** While a pick is being saved the row stays focusable: a disabled button drops keyboard focus to the top of the page. */
it('keeps the row focusable while a pick is saving, and ignores a second pick', async () => {
  const onPick = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<LibraryPicker library={view([item(1, 'Harbour 001')])} disabled={false} onPick={onPick} />));
  const row = box.querySelector('[aria-label="Library entries"] button') as HTMLButtonElement;
  row.focus();
  await act(async () => root.render(<LibraryPicker library={view([item(1, 'Harbour 001')])} disabled={true} onPick={onPick} />));
  expect(row.hasAttribute('disabled')).toBe(false);
  expect(row.getAttribute('aria-disabled')).toBe('true');
  await act(async () => row.click());
  expect(onPick).not.toHaveBeenCalled();
  root.unmount();
});

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job, Shot } from '@/lib/costudio/types';
import { Storyboard } from './Storyboard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shot = (id: string, extra: Partial<Shot> = {}): Shot => ({
  id, name: `Shot ${id}`, scene: '', picture: `picture ${id}`, action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

const props = (shots: Shot[], jobs: Job[] = []) => ({
  filmId: 'abcdef0123456789', shots, jobs, selectedId: null, onSelect: vi.fn(), onMove: vi.fn(), onMakePicture: vi.fn(), onRemove: vi.fn(), onDuplicate: vi.fn(), onAdd: vi.fn(), phone: false,
});

it('lists the shots in order with their numbers', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<Storyboard {...props([shot('a'), shot('b')])} />));
  const cards = [...box.querySelectorAll('li')];
  expect(cards.map((c) => c.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Shot a')]));
  expect(box.querySelector('ol')!.getAttribute('aria-label')).toBe('Shots in order');
  root.unmount();
});

it('moves a shot one place with Alt and an arrow key, and not past either end', async () => {
  const p = props([shot('a'), shot('b'), shot('c')]);
  const root = createRoot(box);
  await act(async () => root.render(<Storyboard {...p} />));
  const card = box.querySelectorAll<HTMLElement>('li > [data-shot]')[1]!;
  await act(async () => card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true })));
  expect(p.onMove).toHaveBeenLastCalledWith('b', 2);
  const first = box.querySelectorAll<HTMLElement>('li > [data-shot]')[0]!;
  await act(async () => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true })));
  expect(p.onMove).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('says why a picture failed on its card, with Try again that makes it again', async () => {
  const p = props([shot('a', { picture: 'the turn fail' })], [{ id: 'j', project: 'f', kind: 'still', shot: 'a', state: 'failed', progress: null, says: 'The picture model is not set up on this Mac.', at: 1 }]);
  const root = createRoot(box);
  await act(async () => root.render(<Storyboard {...p} />));
  expect(box.textContent).toContain('The picture model is not set up on this Mac.');
  const again = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Try again'))!;
  await act(async () => again.click());
  expect(p.onMakePicture).toHaveBeenCalledWith('a');
  root.unmount();
});

it('shows a plain start when the film has no shots yet', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<Storyboard {...props([])} />));
  expect(box.textContent).toContain('No shots yet');
  root.unmount();
});

it('offers Add a shot after the last shot, so a film with shots can grow', async () => {
  const root = createRoot(box);
  const onAdd = vi.fn();
  await act(async () => root.render(<Storyboard {...props([shot('a'), shot('b')])} onAdd={onAdd} />));
  const add = [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add a shot');
  expect(add).toBeTruthy();
  // The tile is the last item in the list, after the shots.
  expect(add!.closest('li')).toBe(box.querySelector('ol')!.lastElementChild);
  await act(async () => add!.click());
  expect(onAdd).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('scrolls the shot on the player into view without moving the keyboard focus', async () => {
  const scrolled: Array<{ id: string | undefined; behavior: unknown }> = [];
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element, options?: ScrollIntoViewOptions) {
    scrolled.push({ id: (this as HTMLElement).dataset.shot, behavior: options?.behavior });
  };
  try {
    const root = createRoot(box);
    const shots = [shot('a'), shot('b'), shot('c'), shot('d')];
    await act(async () => root.render(<Storyboard {...props(shots)} selectedId="c" />));
    expect(scrolled).toEqual([{ id: 'c', behavior: 'smooth' }]);
    const focusBefore = document.activeElement;
    await act(async () => root.render(<Storyboard {...props(shots)} selectedId="d" />));
    expect(scrolled.at(-1)).toEqual({ id: 'd', behavior: 'smooth' });
    expect(document.activeElement).toBe(focusBefore);
    root.unmount();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

it('jumps rather than glides to the shot when the person asks for less motion', async () => {
  const scrolled: unknown[] = [];
  const original = Element.prototype.scrollIntoView;
  const originalMatch = window.matchMedia;
  Element.prototype.scrollIntoView = function (this: Element, options?: ScrollIntoViewOptions) {
    scrolled.push(options?.behavior);
  };
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  try {
    const root = createRoot(box);
    await act(async () => root.render(<Storyboard {...props([shot('a'), shot('b')])} selectedId="b" />));
    expect(scrolled).toEqual(['auto']);
    root.unmount();
  } finally {
    Element.prototype.scrollIntoView = original;
    window.matchMedia = originalMatch;
  }
});

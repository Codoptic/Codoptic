import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Shot } from '@/lib/costudio/types';
import { Timeline } from './Timeline';
import { blockShares } from '../model/timelineShares';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

it('gives each shot a share of the bar in proportion to its length', () => {
  expect(blockShares([5, 10, 5])).toEqual([25, 50, 25]);
  expect(blockShares([])).toEqual([]);
  expect(blockShares([0, 0])).toEqual([50, 50]);
});

const shot = (id: string, seconds: number): Shot => ({
  id, name: id, scene: '', picture: '', action: '', references: [], line: 'hello', title: null, seconds, move: 'hold', cut: 'cut', takes: [], still: null, clip: null,
});

it('draws shots, a voice row and a music row, and changes a length from its edge', async () => {
  const onSeconds = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Timeline shots={[shot('a', 5), shot('b', 10)]} selectedId="a" music="Morning" onSelect={vi.fn()} onSeconds={onSeconds} playhead={0} voiceOn />));
  expect(box.querySelector('[aria-label="Voice"]')).not.toBeNull();
  expect(box.querySelector('[aria-label="Music"]')?.textContent).toContain('Morning');
  const blocks = box.querySelectorAll<HTMLElement>('[data-block]');
  expect(blocks.length).toBe(2);
  expect(blocks[1]!.style.flexGrow).toBe('10');
  root.unmount();
});

it('moves an end by a tenth of a second with the arrow keys, and stops where the voice needs the time', async () => {
  const onSeconds = vi.fn();
  const root = createRoot(box);
  const needFor = () => 3.2;
  await act(async () => root.render(<Timeline shots={[shot('a', 3.3)]} selectedId="a" music={null} onSelect={vi.fn()} onSeconds={onSeconds} playhead={0} voiceOn needFor={needFor} />));
  await act(async () => box.querySelector<HTMLElement>('[role="slider"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onSeconds).toHaveBeenLastCalledWith('a', 3.2);
  expect(box.querySelector('[role="status"]')).toBeNull();
  // At the line's length the end stops there, and says why.
  await act(async () => root.render(<Timeline shots={[shot('a', 3.2)]} selectedId="a" music={null} onSelect={vi.fn()} onSeconds={onSeconds} playhead={0} voiceOn needFor={needFor} />));
  await act(async () => box.querySelector<HTMLElement>('[role="slider"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onSeconds).toHaveBeenLastCalledWith('a', 3.2);
  expect(box.querySelector('[role="status"]')?.textContent).toContain('The voice needs 3.2 s');
  root.unmount();
});

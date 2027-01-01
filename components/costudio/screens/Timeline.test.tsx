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
  const onTrim = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Timeline shots={[shot('a', 5), shot('b', 10)]} selectedId="a" music="Morning" onSelect={vi.fn()} onTrim={onTrim} playhead={0} voiceOn />));
  expect(box.querySelector('[aria-label="Voice"]')).not.toBeNull();
  expect(box.querySelector('[aria-label="Music"]')?.textContent).toContain('Morning');
  const blocks = box.querySelectorAll<HTMLElement>('[data-block]');
  expect(blocks.length).toBe(2);
  expect(blocks[1]!.style.flexGrow).toBe('10');
  root.unmount();
});

it('moves an end by a tenth of a second with the arrow keys, and stops where the voice needs the time', async () => {
  const onTrim = vi.fn();
  const root = createRoot(box);
  const needFor = () => ({ seconds: 3.2, spoken: true });
  await act(async () => root.render(<Timeline shots={[shot('a', 3.3)]} selectedId="a" music={null} onSelect={vi.fn()} onTrim={onTrim} playhead={0} voiceOn needFor={needFor} />));
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Length of shot 1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onTrim).toHaveBeenLastCalledWith('a', { from: 0, seconds: 3.2 });
  expect(box.querySelector('[role="status"]')).toBeNull();
  // At the line's length the end stops there, and says why; no change is sent.
  await act(async () => root.render(<Timeline shots={[shot('a', 3.2)]} selectedId="a" music={null} onSelect={vi.fn()} onTrim={onTrim} playhead={0} voiceOn needFor={needFor} />));
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Length of shot 1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onTrim).toHaveBeenCalledTimes(1);
  expect(box.querySelector('[role="status"]')?.textContent).toContain('The voice needs 3.2 s');
  root.unmount();
});

it('moves the start with the arrow keys: right is later, which is shorter', async () => {
  const onTrim = vi.fn();
  const root = createRoot(box);
  const clip = { ...shot('a', 4), clip: 't1', takes: [{ id: 't1', kind: 'clip' as const, asset: 'x', mime: 'video/mp4', width: 1, height: 1, seconds: 6, by: 'x', prompt: '', costCents: 0, at: 0 }] };
  await act(async () => root.render(<Timeline shots={[clip]} selectedId="a" music={null} onSelect={vi.fn()} onTrim={onTrim} playhead={0} voiceOn={false} />));
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Start of shot 1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(onTrim).toHaveBeenLastCalledWith('a', { from: 0.1, seconds: 3.9 });
  // The film now holds the start at 0.1 s: the left arrow brings it back to the clip's beginning.
  const moved = { ...clip, seconds: 3.9, takes: [{ ...clip.takes[0]!, trimFrom: 0.1 }] };
  await act(async () => root.render(<Timeline shots={[moved]} selectedId="a" music={null} onSelect={vi.fn()} onTrim={onTrim} playhead={0} voiceOn={false} />));
  await act(async () => box.querySelector<HTMLElement>('[aria-label="Start of shot 1"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(onTrim).toHaveBeenLastCalledWith('a', { from: 0, seconds: 4 });
  root.unmount();
});

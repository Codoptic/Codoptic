import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job, Shot, Take } from '@/lib/costudio/types';
import { ShotCard } from './ShotCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const take = (id: string): Take => ({ id, kind: 'still', asset: `data:${id}`, mime: 'image/svg+xml', width: 1, height: 1, by: 'fake', prompt: 'rain', costCents: 0, at: 1 });
const shot = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Rain', scene: '', picture: 'rain', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [take('t1')], still: 't1', clip: null, ...extra,
});
const job = (extra: Partial<Job> = {}): Job => ({ id: 'c1', project: 'f1', kind: 'clip', shot: 's1', state: 'running', progress: 0.4, says: 'Making the clip, 40%', at: 1, ...extra });

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

async function card(jobs: Job[], onStopJob = vi.fn(), s = shot()) {
  const root = createRoot(box);
  await act(async () => root.render(
    <ShotCard filmId="f1" shot={s} number={1} total={1} jobs={jobs} selected={false} onSelect={vi.fn()} onMove={vi.fn()} onMakePicture={vi.fn()} onDuplicate={vi.fn()} onRemove={vi.fn()} onDragStart={vi.fn()} onDrop={vi.fn()} onStopJob={onStopJob} />,
  ));
  return { root, onStopJob };
}

it('shows the clip being made on the card: its line, its progress, and Stop that ends that job', async () => {
  const { root, onStopJob } = await card([job()]);
  expect(box.querySelector('[role="status"]')?.textContent).toContain('Making the clip, 40%');
  expect(box.querySelector('[aria-label="Clip progress for shot 1"]')?.getAttribute('aria-valuenow')).toBe('40');
  const stop = [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Stop the clip')!;
  await act(async () => stop.click());
  expect(onStopJob).toHaveBeenCalledWith('c1');
  root.unmount();
});

it('keeps the card usable while the clip is made: the card still opens and its picture still shows', async () => {
  const onSelect = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(
    <ShotCard filmId="f1" shot={shot()} number={1} total={1} jobs={[job()]} selected={false} onSelect={onSelect} onMove={vi.fn()} onMakePicture={vi.fn()} onDuplicate={vi.fn()} onRemove={vi.fn()} onDragStart={vi.fn()} onDrop={vi.fn()} />,
  ));
  await act(async () => box.querySelector<HTMLElement>('[data-shot="s1"]')!.click());
  expect(onSelect).toHaveBeenCalled();
  expect(box.querySelector('img')).not.toBeNull();
  root.unmount();
});

it('says the clip failed, with its reason, when the last clip of the shot failed', async () => {
  const { root } = await card([job({ id: 'c2', state: 'failed', says: 'This Mac ran out of memory. Close other apps and try again.', endedAt: 5 })]);
  expect(box.textContent).toContain('Clip failed: This Mac ran out of memory. Close other apps and try again.');
  expect(box.querySelector('[aria-label="Clip progress for shot 1"]')).toBeNull();
  root.unmount();
});

it('says the clip is in the film, with the film mark, when a clip is in use', async () => {
  const clipTake = { id: 'c1', kind: 'clip' as const, asset: 'v', mime: 'video/mp4', width: 1, height: 1, by: 'local:x', prompt: 'rain', costCents: 0, at: 2 };
  const { root } = await card([], vi.fn(), shot({ takes: [take('t1'), clipTake], clip: 'c1' }));
  expect(box.textContent).toContain('Clip in film');
  expect(box.textContent).not.toContain('Picture ready');
  expect(box.querySelector('[data-clip-mark]')).not.toBeNull();
  root.unmount();
});

/** At 768 the card is narrow: the length "4 s" stays on one line, not split into "4" and "s". */
it('keeps the length of a shot on one line', async () => {
  const { root } = await card([], vi.fn(), shot({ seconds: 4 }));
  const length = [...box.querySelectorAll('span')].find((s) => s.textContent?.trim() === '4 s') as HTMLElement;
  expect(length).toBeTruthy();
  expect(length.className).toContain('whitespace-nowrap');
  root.unmount();
});

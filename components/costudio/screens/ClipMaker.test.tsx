import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Job, Shot, Take } from '@/lib/costudio/types';
import type { ClipSetupView } from '@/lib/costudio/clips/view';
import type { ClipControl } from '../client/useClipSetup';
import { ClipMaker } from './ClipMaker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const take = (id: string): Take => ({ id, kind: 'still', asset: `data:${id}`, mime: 'image/svg+xml', width: 1920, height: 1080, by: 'fake', prompt: 'rain', costCents: 0, at: 1 });
const shot = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Rain', scene: '', picture: 'rain', action: '', references: [], line: '', title: null,
  seconds: 4, move: 'hold', cut: 'cut', takes: [take('t1')], still: 't1', clip: null, ...extra,
});
const setup = (state: ClipSetupView['state'], extra: Partial<ClipSetupView> = {}): ClipSetupView => ({
  state, why: null, downloadBytes: 24e9, freeBytes: 80e9, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: ['Apache-2.0', 'MIT'], ...extra,
});
const control = (view: ClipSetupView | null, extra: Partial<ClipControl> = {}): ClipControl => ({
  view, panelOpen: false, pendingShot: null, note: null, openPanel: vi.fn(), closePanel: vi.fn(), request: vi.fn(async () => undefined), yes: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), cancelWaiting: vi.fn(), ...extra,
});
const job = (extra: Partial<Job> = {}): Job => ({ id: 'j1', project: 'f1', kind: 'clip', shot: 's1', state: 'running', progress: 0.4, says: 'Making the clip, 40%', at: 1, ...extra });

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

async function render(props: { shot?: Shot; jobs?: Job[]; clip: ClipControl; onStopJob?: (id: string) => void }) {
  const root = createRoot(box);
  await act(async () => root.render(<ClipMaker shot={props.shot ?? shot()} number={1} jobs={props.jobs ?? []} clip={props.clip} onStopJob={props.onStopJob ?? vi.fn()} />));
  return root;
}
const button = (label: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null;

it('offers "Make a real clip" with its tooltip when the Mac is ready, and asks for the clip of this shot', async () => {
  const clip = control(setup('ready'));
  const root = await render({ clip });
  const b = button('Make a real clip')!;
  expect(b.getAttribute('title')).toBe('5 to 10 minutes, free on this Mac');
  await act(async () => b.click());
  expect(clip.request).toHaveBeenCalledWith('s1');
  root.unmount();
});

// Fails on eaa408ff: the estimate ignored a clip that had finished on this Mac, so it always showed the plain range.
it('estimates the two ways from the time a clip took here, once one has finished', async () => {
  const clip = control(setup('ready'));
  const root = await render({ clip, shot: shot({ seconds: 8 }), jobs: [job({ state: 'done', progress: null, says: 'Done.', at: 0, endedAt: 360_000, parts: 2 })] });
  const starts = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text)) ?? null;
  expect(starts('Fill the shot: 2 clips')!.textContent).toContain('about 5 to 7 min');
  root.unmount();
});

it('offers two ways for a shot longer than one clip: one clip with a slow move, or the shot filled with every clip it needs', async () => {
  const clip = control(setup('ready'));
  const root = await render({ clip, shot: shot({ seconds: 8 }) });
  const starts = (text: string) => [...box.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text)) ?? null;
  const one = starts('One clip, then a slow move')!;
  const fill = starts('Fill the shot: 2 clips')!;
  expect(one.textContent).toContain('about 5 to 10 min');
  expect(fill.textContent).toContain('about 10 to 20 min');
  await act(async () => fill.click());
  expect(clip.request).toHaveBeenCalledWith('s1', 2);
  root.unmount();
});

it('opens the one-time set-up on a Mac not set up, with the size, the free space and the licences, and one Yes', async () => {
  const clip = control(setup('notSetUp'), { panelOpen: true });
  const root = await render({ clip });
  expect(box.textContent).toContain('24.0 GB');
  expect(box.textContent).toContain('80.0 GB is free here');
  expect(box.textContent).toContain('Apache-2.0, MIT');
  await act(async () => button('Yes, download and set up')!.click());
  expect(clip.yes).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('asks for the clip when not set up, which opens the panel', async () => {
  const clip = control(setup('notSetUp'));
  const root = await render({ clip });
  await act(async () => button('Make a real clip')!.click());
  expect(clip.request).toHaveBeenCalledWith('s1');
  root.unmount();
});

it('says why a Mac that cannot make clips cannot, with no button to press', async () => {
  const clip = control(setup('cannot', { why: 'This Mac has 16 GB of memory. Clips need 32 GB.' }));
  const root = await render({ clip });
  expect(button('Make a real clip')).toBeNull();
  expect(box.textContent).toContain('This Mac has 16 GB of memory. Clips need 32 GB.');
  root.unmount();
});

it('keeps the button but says to make a picture first when the shot has no still', async () => {
  const clip = control(setup('ready'));
  const root = await render({ shot: shot({ still: null }), clip });
  expect(button('Make a real clip')!.disabled).toBe(true);
  expect(box.textContent).toContain('Make a picture first.');
  root.unmount();
});

it('shows the set-up step and lets the person stop it while it runs', async () => {
  const clip = control(setup('settingUp', { step: 'Downloading the model', stepNumber: 2 }), { panelOpen: true });
  const root = await render({ clip });
  expect(box.textContent).toContain('Step 2 of 4: Downloading the model');
  await act(async () => button('Stop')!.click());
  expect(clip.stop).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('shows the clip being made for this shot as progress, with Stop that ends that job', async () => {
  const onStopJob = vi.fn();
  const clip = control(setup('ready'));
  const root = await render({ clip, jobs: [job()], onStopJob });
  const bar = box.querySelector('[role="progressbar"]')!;
  expect(bar.getAttribute('aria-valuenow')).toBe('40');
  expect(box.textContent).toContain('Making the clip, 40%');
  // The line, the bar and Stop already say it: no second, disabled button repeats it.
  expect(button('Making the clip…')).toBeNull();
  expect(box.textContent?.match(/Making the clip/g)?.length ?? 0).toBe(1);
  await act(async () => button('Stop the clip')!.click());
  expect(onStopJob).toHaveBeenCalledWith('j1');
  root.unmount();
});

it('says the clip starts when the set-up is done, while the clip waits for it', async () => {
  const clip = control(setup('settingUp', { step: 'Installing', stepNumber: 1 }), { panelOpen: true, pendingShot: 's1' });
  const root = await render({ clip });
  expect(box.textContent).toContain('The clip for this shot starts when set-up is done.');
  root.unmount();
});

it('lets the person cancel the clip that waits for the set-up', async () => {
  const clip = control(setup('notSetUp'), { pendingShot: 's1' });
  const root = await render({ clip });
  expect(box.textContent).toContain('The clip for this shot starts when set-up is done.');
  await act(async () => button('Cancel the waiting clip')!.click());
  expect(clip.cancelWaiting).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('shows a note from the hook in a status line', async () => {
  const clip = control(setup('ready'), { note: 'This Mac is making a picture now.' });
  const root = await render({ clip });
  expect(box.querySelector('[role="status"]')?.textContent).toContain('This Mac is making a picture now.');
  root.unmount();
});

it('is disabled and says it is checking while the set-up has not been read', async () => {
  const clip = control(null);
  const root = await render({ clip });
  expect(button('Checking this Mac…')!.disabled).toBe(true);
  root.unmount();
});

it('says the last clip of this shot failed, with its reason, beside the button that makes another', async () => {
  const clip = control(setup('ready'));
  const root = await render({ clip, jobs: [job({ id: 'c9', state: 'failed', progress: null, says: 'This Mac ran out of memory. Close other apps and try again.', endedAt: 5 })] });
  expect(box.textContent).toContain('Clip failed: This Mac ran out of memory. Close other apps and try again.');
  expect(button('Make a real clip')).not.toBeNull();
  root.unmount();
});

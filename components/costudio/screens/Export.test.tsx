import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Format, Job } from '@/lib/costudio/types';
import { Export } from './Export';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

const base = { formats: ['16:9', '9:16'] as Format[], title: 'Rain', onClose: vi.fn(), onStart: vi.fn(), jobs: [] as Job[], ffmpeg: true, ffmpegCommand: 'brew install ffmpeg', finder: true, onShowFinder: vi.fn(), onSave: vi.fn() };

it('says the one command to run when ffmpeg is not on this Mac, and does not start', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} ffmpeg={false} />));
  expect(box.textContent).toContain('brew install ffmpeg');
  const start = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Start export'))!;
  expect(start.disabled).toBe(true);
  root.unmount();
});

it('starts the chosen shapes as a draft or as the full film', async () => {
  const onStart = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} onStart={onStart} />));
  await act(async () => box.querySelector<HTMLInputElement>('input[name="export-shape"][value="9:16"]')!.click());
  await act(async () => box.querySelector<HTMLInputElement>('input[name="export-quality"][value="full"]')!.click());
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Start export'))!.click());
  expect(onStart).toHaveBeenCalledWith({ formats: ['16:9'], draft: false });
  root.unmount();
});

it('says what the check found, in plain words, once a film is made', async () => {
  const job: Job = { id: 'x1', project: 'f', kind: 'film', format: '16:9', draft: false, state: 'done', progress: 1, says: 'Ready', at: 1, result: { asset: 'Rain-16:9.mp4', seconds: 30, bytes: 1 } };
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} jobs={[job]} />));
  expect(box.textContent).toContain('30 seconds');
  expect(box.textContent).toContain('16:9');
  expect(box.textContent).toContain('Ready');
  root.unmount();
});

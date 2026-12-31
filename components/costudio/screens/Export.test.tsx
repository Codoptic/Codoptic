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

const base = { filmId: 'abcdef0123456789', formats: ['16:9', '9:16'] as Format[], title: 'Rain', onClose: vi.fn(), onStart: vi.fn(), jobs: [] as Job[], ffmpeg: true, ffmpegCommand: 'brew install ffmpeg', finder: true, onShowFinder: vi.fn(), onSave: vi.fn(), onStop: vi.fn(), missing: [] as Array<{ id: string; name: string }>, onMakeMissing: vi.fn() };
const HASH = 'a'.repeat(64);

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

it('stops a running export from its own button', async () => {
  const job: Job = { id: 'x2', project: 'f', kind: 'film', format: '16:9', draft: true, state: 'running', progress: 0.4, says: 'Making 16:9', at: 1 };
  const onStop = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} jobs={[job]} onStop={onStop} />));
  await act(async () => box.querySelector<HTMLButtonElement>('button[aria-label="Stop 16:9 export"]')!.click());
  expect(onStop).toHaveBeenCalledWith(job);
  root.unmount();
});

it('plays the finished film in the dialog, from its own address', async () => {
  const job: Job = { id: 'x3', project: 'f', kind: 'film', format: '16:9', draft: true, state: 'done', progress: 1, says: 'Ready', at: 1, result: { asset: HASH, seconds: 30, bytes: 1 } };
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} jobs={[job]} />));
  expect(box.querySelector('video')?.getAttribute('src')).toBe(`/api/costudio/abcdef0123456789/assets/${HASH}`);
  root.unmount();
});

it('saves and shows in Finder with the finished job, so the page can name the file', async () => {
  const job: Job = { id: 'x4', project: 'f', kind: 'film', format: '9:16', draft: false, state: 'done', progress: 1, says: 'Ready', at: 1, result: { asset: HASH, seconds: 30, bytes: 1 } };
  const onSave = vi.fn();
  const onShowFinder = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} jobs={[job]} onSave={onSave} onShowFinder={onShowFinder} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Save'))!.click());
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Show in Finder'))!.click());
  expect(onSave).toHaveBeenCalledWith(job);
  expect(onShowFinder).toHaveBeenCalledWith(job);
  root.unmount();
});

it('says which shot has no picture on the start button, and offers to make the missing pictures', async () => {
  const onMakeMissing = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} missing={[{ id: 's2', name: 'The street' }]} onMakeMissing={onMakeMissing} />));
  const start = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('no picture'))!;
  expect(start.textContent).toContain('The street has no picture');
  expect(start.disabled).toBe(true);
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Make the missing pictures'))!.click());
  expect(onMakeMissing).toHaveBeenCalled();
  root.unmount();
});

it('starts on the full size, not the draft', async () => {
  const onStart = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} onStart={onStart} />));
  expect(box.querySelector<HTMLInputElement>('input[name="export-quality"][value="full"]')!.checked).toBe(true);
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Start export'))!.click());
  expect(onStart).toHaveBeenCalledWith({ formats: ['16:9', '9:16'], draft: false });
  root.unmount();
});

it('shows the latest finished film with when it was made, and says when the film has changed since', async () => {
  const made: Job = { id: 'old1', project: 'f', kind: 'film', format: '16:9', draft: false, state: 'done', progress: 1, says: 'Ready', at: Date.UTC(2026, 11, 30, 3, 0), endedAt: Date.UTC(2026, 11, 30, 3, 5), result: { asset: HASH, seconds: 30, bytes: 1 } };
  const root = createRoot(box);
  await act(async () => root.render(<Export {...base} latest={{ job: made, changed: false }} />));
  const section = box.querySelector<HTMLElement>('section[aria-label="Latest finished film"]');
  expect(section).not.toBeNull();
  expect(section!.textContent).toContain('Made ');
  expect(section!.textContent).not.toContain('has changed');
  expect(section!.querySelector('video')!.getAttribute('src')).toContain(HASH);
  await act(async () => root.render(<Export {...base} latest={{ job: made, changed: true }} />));
  expect(box.textContent).toContain('The film has changed since it was made');
  root.unmount();
});

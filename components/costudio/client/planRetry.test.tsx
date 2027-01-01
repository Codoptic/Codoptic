import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project, Shot } from '@/lib/costudio/types';
import { TIMING_RETRY_MS, useSpokenState } from './plan';

const api = vi.hoisted(() => ({ timings: vi.fn() }));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shot: Shot = {
  id: 'a', name: 'a', scene: 'main', picture: 'door', action: '', references: [], line: 'Hello there.', title: null, seconds: 2, move: 'hold', cut: 'cut', takes: [], still: null, clip: null,
};
const project = { id: 'abcdef0123456789', shots: [shot], voice: { on: true, engine: 'mac', name: '', rate: 170 }, rev: 1 } as unknown as Project;
const spokenLine = { seconds: 6, words: [{ text: 'Hello', start: 0, end: 3 }, { text: 'there.', start: 3, end: 6 }] };

const seen: { current: ReturnType<typeof useSpokenState> | null } = { current: null };
function Probe() {
  const v = useSpokenState('abcdef0123456789', project);
  useEffect(() => {
    seen.current = v;
  });
  return null;
}

let box: HTMLDivElement;
let root: Root | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  box = document.body.appendChild(document.createElement('div'));
  api.timings.mockReset();
});
afterEach(() => {
  root?.unmount();
  root = null;
  box.remove();
  vi.useRealTimers();
});

it('asks for the spoken lengths again after a request that failed, and keeps the estimate until they come', async () => {
  api.timings
    .mockResolvedValueOnce({ ok: false, spoken: {} })
    .mockResolvedValueOnce({ ok: true, spoken: { a: spokenLine } });
  root = createRoot(box);
  await act(async () => root!.render(<Probe />));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(api.timings).toHaveBeenCalledTimes(1);
  expect(seen.current!.spoken).toEqual({});

  await act(async () => {
    await vi.advanceTimersByTimeAsync(TIMING_RETRY_MS - 1);
  });
  expect(api.timings).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(api.timings).toHaveBeenCalledTimes(2);
  expect(seen.current!.plan.placed[0]?.seconds).toBe(6.4);
});

it('asks again when the page is seen again after a request that failed', async () => {
  api.timings.mockResolvedValueOnce({ ok: false, spoken: {} }).mockResolvedValueOnce({ ok: true, spoken: {} });
  root = createRoot(box);
  await act(async () => root!.render(<Probe />));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(api.timings).toHaveBeenCalledTimes(1);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(api.timings).toHaveBeenCalledTimes(2);
});

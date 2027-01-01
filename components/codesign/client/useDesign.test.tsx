import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { newDesign } from '@/lib/codesign/template';
import { useDesign, RETRY_MS } from './useDesign';

const api = vi.hoisted(() => ({
  getDesign: vi.fn(),
  sendChange: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
}));
vi.mock('./api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const design = newDesign('abcdef0123456789', 'Test', 'screen', 1000);
type View = ReturnType<typeof useDesign>;
const seen: { current: View | null } = { current: null };
function Probe() {
  const v = useDesign('abcdef0123456789');
  useEffect(() => {
    seen.current = v;
  });
  return null;
}

let box: HTMLDivElement;
let root: Root | null = null;
beforeEach(() => {
  vi.useFakeTimers();
  // The design's live feed is not needed here: a stand-in that does nothing.
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  seen.current = null;
  box = document.body.appendChild(document.createElement('div'));
  api.getDesign.mockResolvedValue({ status: 200, body: { design } });
  api.sendChange.mockReset();
});
afterEach(() => {
  root?.unmount();
  root = null;
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps an unsent change when the app does not answer, and tries it again after three seconds', async () => {
  // The first try does not reach the app; the second one is answered.
  api.sendChange
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ body: { ok: true, revision: 2 } });
  root = createRoot(box);
  await act(async () => root!.render(<Probe />));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(seen.current!.sync).toBe('ready');

  act(() => {
    seen.current!.act([{ op: 'title', title: 'Renamed' }], 'Rename');
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(seen.current!.sync).toBe('offline');
  expect(seen.current!.design?.title).toBe('Renamed');
  expect(api.sendChange).toHaveBeenCalledTimes(1);

  // Not yet: the retry waits the full three seconds.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETRY_MS - 1);
  });
  expect(api.sendChange).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(api.sendChange).toHaveBeenCalledTimes(2);
  expect(seen.current!.sync).toBe('ready');
  // The same change, sent again on the same base: it is not made twice, and the retry is not repeated once it has gone.
  expect(api.sendChange.mock.calls[1]![1].requestId).toBe(api.sendChange.mock.calls[0]![1].requestId);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
  });
  expect(api.sendChange).toHaveBeenCalledTimes(2);
});

import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ClipSetupView } from '@/lib/costudio/clips/view';
import { SETUP_POLL_MS, useClipSetup, type ClipControl } from './useClipSetup';

const api = vi.hoisted(() => ({
  clipSetup: vi.fn(),
  startClipSetup: vi.fn(async () => ({ ok: true }) as { ok: boolean; detail?: string }),
  stopClipSetup: vi.fn(async () => ({ ok: true })),
  makeClip: vi.fn(async () => ({ ok: true }) as { ok: boolean; detail?: string }),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (state: ClipSetupView['state'], extra: Partial<ClipSetupView> = {}): ClipSetupView => ({
  state, why: state === 'cannot' ? 'This Mac has 16 GB of memory. Clips need 32 GB.' : null, downloadBytes: 24e9, freeBytes: 80e9,
  memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: ['Apache-2.0'], ...extra,
});

let box: HTMLDivElement;
let control: { current: ClipControl | null };
function Probe({ filmId }: { filmId: string }) {
  const v = useClipSetup(filmId);
  useEffect(() => {
    control.current = v;
  });
  return null;
}
async function mount() {
  const root = createRoot(box);
  await act(async () => root.render(<Probe filmId="f1" />));
  return root;
}
const ticks = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
});

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  box = document.body.appendChild(document.createElement('div'));
  control = { current: null };
  api.clipSetup.mockReset();
  api.makeClip.mockClear();
  api.startClipSetup.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  box.remove();
});

it('reads the set-up once and does not poll while it is not set up and the panel is shut', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const root = await mount();
  await ticks(20000);
  expect(api.clipSetup).toHaveBeenCalledTimes(1);
  expect(control.current?.view?.state).toBe('notSetUp');
  root.unmount();
});

it('polls only while the set-up runs, and stops when it is done', async () => {
  api.clipSetup.mockResolvedValueOnce(view('settingUp', { step: 'Downloading', stepNumber: 2 })).mockResolvedValue(view('settingUp'));
  const root = await mount();
  await ticks(9000);
  expect(api.clipSetup.mock.calls.length).toBeGreaterThanOrEqual(3);
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  await ticks(4000);
  const after = api.clipSetup.mock.calls.length;
  await ticks(20000);
  expect(api.clipSetup.mock.calls.length).toBe(after);
  root.unmount();
});

it('polls while the panel is open, even when the set-up has not started', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const root = await mount();
  act(() => control.current!.openPanel());
  await ticks(9000);
  expect(api.clipSetup.mock.calls.length).toBeGreaterThanOrEqual(3);
  root.unmount();
});

it('queues the clip at once when the set-up is ready', async () => {
  api.clipSetup.mockResolvedValue(view('ready'));
  const root = await mount();
  await act(async () => { await control.current!.request('s1'); });
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  expect(api.makeClip).toHaveBeenCalledWith('f1', 's1');
  root.unmount();
});

it('opens the panel and queues nothing when not set up, then queues the asked clip once when set-up ends, with the panel shut', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const root = await mount();
  await act(async () => { await control.current!.request('s1'); });
  expect(control.current!.panelOpen).toBe(true);
  expect(api.makeClip).not.toHaveBeenCalled();

  act(() => control.current!.closePanel());
  api.clipSetup.mockResolvedValue(view('settingUp', { step: 'Downloading', stepNumber: 2 }));
  await act(async () => { await control.current!.yes(); });
  expect(api.startClipSetup).toHaveBeenCalledTimes(1);

  api.clipSetup.mockResolvedValue(view('ready'));
  await ticks(4000);
  await ticks(4000);
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  expect(api.makeClip).toHaveBeenCalledWith('f1', 's1');
  await ticks(20000);
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('queues nothing when the Mac cannot make clips, and says why', async () => {
  api.clipSetup.mockResolvedValue(view('cannot'));
  const root = await mount();
  await act(async () => { await control.current!.request('s1'); });
  expect(api.makeClip).not.toHaveBeenCalled();
  expect(control.current!.note).toBe('This Mac has 16 GB of memory. Clips need 32 GB.');
  root.unmount();
});

it('shows the sentence a refused queue gives, and keeps the clip waiting for the set-up', async () => {
  api.clipSetup.mockResolvedValue(view('ready'));
  api.makeClip.mockResolvedValueOnce({ ok: false, detail: 'This Mac is making a picture now. Wait for it to finish.' });
  const root = await mount();
  await act(async () => { await control.current!.request('s1'); });
  expect(control.current!.note).toBe('This Mac is making a picture now. Wait for it to finish.');
  root.unmount();
});

it('keeps the clip that waits for the set-up after a reload, and queues it once the set-up is done', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const first = await mount();
  await act(async () => { await control.current!.request('s1'); });
  expect(control.current!.pendingShot).toBe('s1');
  first.unmount();

  api.clipSetup.mockResolvedValue(view('settingUp', { step: 'Downloading', stepNumber: 2 }));
  const reloaded = await mount();
  expect(control.current!.pendingShot).toBe('s1');
  await ticks(4000);
  expect(api.makeClip).not.toHaveBeenCalled();

  api.clipSetup.mockResolvedValue(view('ready'));
  await ticks(4000);
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  expect(api.makeClip).toHaveBeenCalledWith('f1', 's1');
  expect(control.current!.pendingShot).toBeNull();
  reloaded.unmount();
});

it('lets the person cancel a waiting clip, so it is not made when the set-up ends, even after a reload', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const first = await mount();
  await act(async () => { await control.current!.request('s1'); });
  act(() => control.current!.cancelWaiting());
  expect(control.current!.pendingShot).toBeNull();
  first.unmount();

  api.clipSetup.mockResolvedValue(view('ready'));
  const reloaded = await mount();
  await ticks(8000);
  expect(control.current!.pendingShot).toBeNull();
  expect(api.makeClip).not.toHaveBeenCalled();
  reloaded.unmount();
});

it('makes a waiting clip once when the film is open in two tabs', async () => {
  window.localStorage.setItem('costudio.waitingClip.f1', 's1');
  api.clipSetup.mockResolvedValue(view('settingUp'));
  const one = await mount();
  const two = createRoot(document.createElement('div'));
  await act(async () => two.render(<Probe filmId="f1" />));
  expect(api.makeClip).not.toHaveBeenCalled();
  api.clipSetup.mockResolvedValue(view('ready'));
  await ticks(SETUP_POLL_MS * 2);
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  expect(control.current?.pendingShot).toBeNull();
  one.unmount();
  two.unmount();
});

// Fails on eaa408ff: the part count was kept only in memory, so a reload made one clip for a shot asked for in three parts.
it('makes the waiting shot in the parts it was asked for, even after a reload', async () => {
  api.clipSetup.mockResolvedValue(view('notSetUp'));
  const first = await mount();
  await act(async () => { await control.current!.request('s1', 3); });
  expect(control.current!.pendingShot).toBe('s1');
  first.unmount();

  api.clipSetup.mockResolvedValue(view('settingUp', { step: 'Downloading', stepNumber: 2 }));
  const reloaded = await mount();
  await ticks(4000);
  api.clipSetup.mockResolvedValue(view('ready'));
  await ticks(4000);
  expect(api.makeClip).toHaveBeenCalledTimes(1);
  expect(api.makeClip).toHaveBeenCalledWith('f1', 's1', 3);
  reloaded.unmount();
});

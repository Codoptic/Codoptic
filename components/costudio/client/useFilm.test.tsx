import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project } from '@/lib/costudio/types';
import { useFilm, type FilmView } from './useFilm';
import { markOwnRequest, markServerWork } from './ownRequests';

const api = vi.hoisted(() => ({
  readFilm: vi.fn(),
  change: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  placeLibraryEntry: vi.fn(),
  history: vi.fn(async () => ({ canUndo: true, canRedo: false })),
  subscribe: vi.fn((_id: string, _fn: unknown) => () => {}),
}));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project = (rev: number, title = 'Rain'): Project => ({
  id: 'f1', title, idea: 'idea', purpose: '', audience: '', formats: ['16:9'], look: '', brand: { ink: '#000', paper: '#fff', accent: '#f00', font: 'Inter' },
  references: [], shots: [], voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160 }, music: { asset: null, title: '', level: 0.3 },
  captions: { on: false, style: 'plain' }, budgetCents: 0, rev, createdAt: 1, updatedAt: 1,
});

let box: HTMLDivElement;
const seen: { current: FilmView | null } = { current: null };
function capture(v: FilmView) {
  seen.current = v;
}
function Probe({ onView }: { onView: (v: FilmView) => void }) {
  const v = useFilm('f1');
  useEffect(() => {
    onView(v);
  });
  return null;
}
const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

beforeEach(() => {
  seen.current = null;
  box = document.body.appendChild(document.createElement('div'));
  api.readFilm.mockResolvedValue({ project: project(1), jobs: [] });
  api.change.mockReset();
});
afterEach(() => box.remove());

it('shows a change at once and sends it on the revision it was made on', async () => {
  api.change.mockResolvedValue({ ok: true, rev: 2, project: project(2, 'Storm') });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  expect(seen.current!.sync).toBe('ready');
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Storm' } }], 'Rename'));
  expect(seen.current!.project?.title).toBe('Storm');
  expect(api.change).toHaveBeenCalledWith('f1', expect.objectContaining({ rev: 1, ops: [{ op: 'set', fields: { title: 'Storm' } }] }));
  root.unmount();
});

it('takes the present film and says so when another change came first, so nothing is silently lost', async () => {
  api.change.mockResolvedValue({ ok: false, why: 'stale', detail: 'x', project: project(5, 'Theirs') });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Mine' } }]));
  await flush();
  expect(seen.current!.project?.title).toBe('Theirs');
  expect(seen.current!.notice).toMatch(/changed this film first/);
  root.unmount();
});

it('keeps the change and shows Offline when the network is down, then sends it when it returns', async () => {
  api.change.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce({ ok: true, rev: 2, project: project(2, 'Mine') });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Mine' } }]));
  await flush();
  expect(seen.current!.sync).toBe('offline');
  await act(async () => window.dispatchEvent(new Event('online')));
  await flush();
  expect(api.change).toHaveBeenCalledTimes(2);
  expect(seen.current!.sync).toBe('ready');
  root.unmount();
});

it('takes a change from another window and says so, but not a change this window made', async () => {
  let listener: ((e: { type: string; rev: number; requestId: string }) => void) | null = null;
  api.subscribe.mockImplementation((_id: string, fn: unknown) => {
    listener = fn as typeof listener;
    return () => {};
  });
  api.readFilm.mockResolvedValueOnce({ project: project(1), jobs: [] }).mockResolvedValueOnce({ project: project(3, 'Elsewhere'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => listener!({ type: 'change', rev: 2, requestId: 'someone-else' }));
  await flush();
  expect(seen.current!.project?.title).toBe('Elsewhere');
  expect(seen.current!.notice).toBe('Changed in another window. The latest version is shown.');

  markOwnRequest('applied-1');
  api.readFilm.mockClear();
  await act(async () => listener!({ type: 'change', rev: 4, requestId: 'applied-1' }));
  await flush();
  expect(api.readFilm).not.toHaveBeenCalled();

  await act(async () => seen.current!.clearNotice());
  markServerWork('plan-1');
  api.readFilm.mockResolvedValueOnce({ project: project(5, 'Planned'), jobs: [] });
  await act(async () => listener!({ type: 'change', rev: 5, requestId: 'plan-1' }));
  await flush();
  expect(seen.current!.project?.title).toBe('Planned');
  expect(seen.current!.notice).toBeNull();
  root.unmount();
});

it('takes a change made by a clip or picture job quietly: no notice, since this page is showing that job', async () => {
  let listener: ((e: { type: string; rev: number; requestId: string }) => void) | null = null;
  api.subscribe.mockImplementation((_id: string, fn: unknown) => {
    listener = fn as typeof listener;
    return () => {};
  });
  api.readFilm.mockResolvedValueOnce({ project: project(1), jobs: [] }).mockResolvedValueOnce({ project: project(2, 'Made'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => listener!({ type: 'change', rev: 2, requestId: 'clip-j1b2c3-0' }));
  await flush();
  expect(seen.current!.project?.title).toBe('Made');
  expect(seen.current!.notice).toBeNull();
  api.readFilm.mockResolvedValueOnce({ project: project(3, 'Still made'), jobs: [] });
  await act(async () => listener!({ type: 'change', rev: 3, requestId: 'still-j9-1' }));
  await flush();
  expect(seen.current!.notice).toBeNull();
  root.unmount();
});

it('takes in the agent\u2019s change without calling it another window: its chat already says what changed', async () => {
  let listener: ((e: { type: string; rev: number; requestId: string; by: string }) => void) | null = null;
  api.subscribe.mockImplementation((_id: string, fn: unknown) => {
    listener = fn as typeof listener;
    return () => {};
  });
  api.readFilm.mockResolvedValueOnce({ project: project(1), jobs: [] }).mockResolvedValueOnce({ project: project(2, 'By the agent'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => listener!({ type: 'change', rev: 2, requestId: 'agent-1', by: 'agent' }));
  await flush();
  expect(seen.current!.project?.title).toBe('By the agent');
  expect(seen.current!.notice).toBeNull();
  root.unmount();
});

/** A film server with a history, a delay, and its own undo stack: each undo takes back one change, in the order made. */
function slowServer(delayMs: number) {
  let current = project(1, 'Rain');
  const past: Project[] = [];
  const calls = { changes: 0, undos: 0 };
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  api.change.mockImplementation(async (_id: string, req: { rev: number; ops: Array<{ fields: { title: string } }> }) => {
    await wait();
    calls.changes += 1;
    if (req.rev !== current.rev) return { ok: false, why: 'stale', detail: 'x', project: current };
    past.push(current);
    current = { ...current, title: req.ops[0]!.fields.title, rev: current.rev + 1 };
    return { ok: true, rev: current.rev, project: current };
  });
  api.undo.mockImplementation(async () => {
    await wait();
    calls.undos += 1;
    const before = past.pop();
    if (!before) return { ok: false, detail: 'Nothing to take back.' };
    current = { ...before, rev: current.rev + 1 };
    return { ok: true, project: current };
  });
  api.history.mockImplementation(async () => ({ canUndo: past.length > 0, canRedo: false }));
  const place = async (rev: number) => {
    await wait();
    if (rev !== current.rev) return { ok: false, why: 'stale', detail: 'x', project: current };
    past.push(current);
    current = { ...current, look: 'from the library', rev: current.rev + 1 };
    return { ok: true, rev: current.rev, project: current };
  };
  return { calls, title: () => current.title, look: () => current.look, now: () => current, past: () => past.length, place };
}

it('Undo is on as soon as an edit is made, and each press takes back exactly one change, even while saving', async () => {
  const server = slowServer(2);
  api.readFilm.mockResolvedValue({ project: project(1, 'Rain'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  expect(seen.current!.canUndo).toBe(false);
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'T1' } }], 'Rename'));
  // The first edit is still being saved: Undo must already be available, or the first press does nothing.
  expect(seen.current!.canUndo).toBe(true);
  await act(async () => seen.current!.undo());
  for (let k = 2; k <= 50; k += 1) {
    await act(async () => seen.current!.act([{ op: 'set', fields: { title: `T${k}` } }], 'Rename'));
    await act(async () => seen.current!.undo());
  }
  // Waits, in real time, until the server has taken all 100 presses (each takes 2 ms), or gives up after 10 s.
  for (let i = 0; i < 1000 && server.calls.changes + server.calls.undos < 100; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  expect(server.calls).toEqual({ changes: 50, undos: 50 });
  expect(server.past()).toBe(0);
  expect(server.title()).toBe('Rain');
  expect(seen.current!.project?.title).toBe('Rain');
  root.unmount();
});

it('a library entry used while an edit is still being saved: both are kept, in the order made', async () => {
  const server = slowServer(15);
  api.placeLibraryEntry.mockImplementation(async (_id: string, req: { rev: number }) => server.place(req.rev));
  api.readFilm.mockResolvedValue({ project: project(1, 'Rain'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  await act(async () => {
    seen.current!.act([{ op: 'set', fields: { title: 'Storm' } }], 'Rename');
    seen.current!.place('entry1', 'shot1');
    seen.current!.act([{ op: 'set', fields: { title: 'Storm at night' } }], 'Rename');
  });
  expect(seen.current!.project?.title).toBe('Storm at night');
  for (let i = 0; i < 100 && server.calls.changes < 2; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
  await flush();
  expect(server.title()).toBe('Storm at night');
  expect(server.look()).toBe('from the library');
  expect(seen.current!.project).toMatchObject({ title: 'Storm at night', look: 'from the library' });
  expect(seen.current!.notice).toBeNull();
  root.unmount();
});

it('a reload asked for while an edit is being saved waits for it, so the edit stays on the screen', async () => {
  const server = slowServer(15);
  api.readFilm.mockResolvedValue({ project: project(1, 'Rain'), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  api.readFilm.mockImplementation(async () => ({ project: server.now(), jobs: [] }));
  await act(async () => {
    seen.current!.act([{ op: 'set', fields: { title: 'Storm' } }], 'Rename');
    await seen.current!.reload();
  });
  expect(seen.current!.project?.title).toBe('Storm');
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  expect(seen.current!.project?.title).toBe('Storm');
  root.unmount();
});

it('keeps every edit made while the app is not answering, and sends them by itself when it answers again', async () => {
  // The real client does not throw: it answers { ok: false, why: 'offline' } (api.ts).
  const server = slowServer(1);
  const answer = api.change.getMockImplementation()!;
  let down = true;
  api.change.mockImplementation(async (...args: unknown[]) => (down ? { ok: false, why: 'offline', detail: 'Failed to fetch' } : answer(...args)));
  api.readFilm.mockResolvedValue({ project: project(1, 'Rain'), jobs: [] });
  vi.useFakeTimers();
  try {
    const root = createRoot(box);
    await act(async () => root.render(<Probe onView={capture} />));
    await act(async () => vi.advanceTimersByTimeAsync(10));
    await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'One' } }]));
    await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Two' } }]));
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(seen.current!.project?.title).toBe('Two');
    expect(seen.current!.sync).toBe('offline');
    down = false;
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(server.calls.changes).toBe(2);
    expect(server.title()).toBe('Two');
    expect(seen.current!.sync).toBe('ready');
    root.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('asks before the page is left only while an edit is waiting to be sent', async () => {
  // The change never comes back: the edit stays waiting.
  api.change.mockReturnValue(new Promise(() => {}));
  const leave = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  expect(leave()).toBe(false);
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Waiting' } }], 'Rename'));
  expect(leave()).toBe(true);
  root.unmount();
});

it('reads the film again when a change is refused without the film, so the screen does not keep the refused change', async () => {
  api.change.mockResolvedValue({ ok: false, why: 'invalid', detail: 'Give the new shot a picture or a line to say.' });
  const root = createRoot(box);
  await act(async () => root.render(<Probe onView={capture} />));
  await flush();
  api.readFilm.mockClear();
  api.readFilm.mockResolvedValue({ project: project(1, 'Server title'), jobs: [] });
  await act(async () => seen.current!.act([{ op: 'set', fields: { title: 'Refused' } }], 'Rename'));
  await flush();
  expect(api.readFilm).toHaveBeenCalled();
  expect(seen.current!.project?.title).toBe('Server title');
  expect(seen.current!.notice).toBe('Give the new shot a picture or a line to say.');
  root.unmount();
});

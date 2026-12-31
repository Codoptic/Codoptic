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

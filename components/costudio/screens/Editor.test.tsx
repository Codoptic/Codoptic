import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project, Shot } from '@/lib/costudio/types';
import { Editor } from './Editor';

const api = vi.hoisted(() => ({
  readFilm: vi.fn(),
  change: vi.fn(),
  undo: vi.fn(),
  redo: vi.fn(),
  history: vi.fn(async () => ({ canUndo: false, canRedo: false })),
  subscribe: vi.fn(() => () => {}),
  environment: vi.fn(async () => ({ ffmpeg: true, finder: true, ffmpegCommand: 'brew install ffmpeg' })),
  listenVoice: vi.fn(async () => ({ ok: true })),
  uploadAsset: vi.fn(async () => ({ asset: 'data:x' })),
  agent: vi.fn(async () => {}),
  chatOf: vi.fn(async () => ({ lines: [], running: false, latest: null })),
  stopFilmTurn: vi.fn(async () => ({ stopped: false })),
  assetUrl: (_id: string, a: string) => a,
  timings: vi.fn(async () => ({ spoken: {} })),
  duckCurve: vi.fn(async () => null),
  clipSetup: vi.fn(async () => ({ state: 'notSetUp', why: null, downloadBytes: null, freeBytes: null, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: [] })),
  startClipSetup: vi.fn(async () => ({ ok: true })),
  stopClipSetup: vi.fn(async () => ({ ok: true })),
  makeClip: vi.fn(async () => ({ ok: true })),
  stopJob: vi.fn(async () => ({ ok: true })),
  listLibrary: vi.fn(async () => ({ entries: [], limit: 200 })),
  saveShotToLibrary: vi.fn(async () => ({ ok: false, detail: 'not in this test' })),
  renameLibraryEntry: vi.fn(async () => ({ ok: true })),
  removeLibraryEntry: vi.fn(async () => true),
  placeLibraryEntry: vi.fn(async () => ({ ok: false, why: 'invalid', detail: 'not in this test' })),
}));
vi.mock('../api', () => api);
vi.mock('next/navigation', () => ({ usePathname: () => '/costudio/f1', useRouter: () => ({ push: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shot = (id: string, seconds: number): Shot => ({
  id, name: `Shot ${id}`, scene: '', picture: 'a window', action: '', references: [], line: '', title: null, seconds, move: 'hold', cut: 'cut', takes: [], still: null, clip: null,
});
const project = (shots: Shot[]): Project => ({
  id: 'f1', title: 'Rain', idea: 'idea', purpose: '', audience: '', formats: ['16:9', '9:16'], look: '', brand: { ink: '#000', paper: '#fff', accent: '#f00', font: 'Inter' },
  references: [], shots, voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160 }, music: { asset: null, title: '', level: 0.3 },
  captions: { on: false, style: 'plain' }, budgetCents: 0, rev: 4, createdAt: 1, updatedAt: 1,
});

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  api.change.mockReset();
  api.readFilm.mockReset();
});
afterEach(() => box.remove());

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

it('says the film is gone, with a way back, when it cannot be found', async () => {
  api.readFilm.mockResolvedValue({ missing: true });
  const root = createRoot(box);
  await act(async () => root.render(<Editor id="f1" />));
  await flush();
  expect(box.textContent).toContain('This film is gone');
  expect(box.querySelector('a[href="/costudio"]')).not.toBeNull();
  root.unmount();
});

it('lays out the chat, the storyboard with its shots in order, the player and the timeline, and says Saved', async () => {
  api.readFilm.mockResolvedValue({ project: project([shot('a', 5), shot('b', 10)]), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Editor id="f1" />));
  await flush();
  expect(box.querySelector('[aria-label="Film chat"]')).not.toBeNull();
  expect(box.querySelector('[aria-label="Film player"]')).not.toBeNull();
  expect(box.querySelector('[aria-label="Shots in order"]')).not.toBeNull();
  expect(box.querySelector('[aria-label="Timeline"]')).not.toBeNull();
  expect(box.textContent).toContain('Saved');
  root.unmount();
});

it('says Offline when a change cannot be sent, and keeps it on the screen', async () => {
  api.readFilm.mockResolvedValue({ project: project([shot('a', 5)]), jobs: [] });
  api.change.mockRejectedValue(new TypeError('offline'));
  const root = createRoot(box);
  await act(async () => root.render(<Editor id="f1" />));
  await flush();
  const title = box.querySelector<HTMLInputElement>('input[aria-label="Film title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Storm');
    title.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => title.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await flush();
  expect(box.textContent).toContain('Offline. Changes wait here');
  expect(title.value).toBe('Storm');
  root.unmount();
});

it('puts the chat in a tab in a narrow window, and keeps a message half written when the window changes', async () => {
  const before = window.matchMedia;
  let width = 800;
  const watchers = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() { return width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? 0); },
    addEventListener: (_: string, f: () => void) => watchers.add(f),
    removeEventListener: (_: string, f: () => void) => watchers.delete(f),
  })) as unknown as typeof window.matchMedia;
  const resize = (to: number) => act(async () => { width = to; watchers.forEach((f) => f()); });
  api.readFilm.mockResolvedValue({ project: project([shot('a', 3)]), jobs: [] });
  const root = createRoot(box);
  try {
    await act(async () => root.render(<Editor id="f1" />));
    await flush();
    const tab = (name: string) => [...box.querySelectorAll('[role="tab"]')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
    const chat = () => box.querySelector('[aria-label="Chat"]') as HTMLElement;
    expect(chat().className).toContain('hidden');
    await act(async () => tab('Chat')!.click());
    expect(chat().className.split(' ')).not.toContain('hidden');
    const words = chat().querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(words, 'make the first shot calmer');
      words.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => tab('Shot')!.click());
    await resize(1440);
    expect(tab('Chat')).toBeUndefined();
    expect(tab('Shot')!.getAttribute('aria-selected')).toBe('true');
    expect(chat().querySelector('textarea')!.value).toBe('make the first shot calmer');
  } finally {
    await act(async () => root.unmount());
    window.matchMedia = before;
  }
});

it('moves a shot with Alt and an arrow key to the position the film counts from one, not from zero', async () => {
  api.readFilm.mockResolvedValue({ project: project([shot('a', 3), shot('b', 3), shot('c', 3)]), jobs: [] });
  const root = createRoot(box);
  await act(async () => root.render(<Editor id="f1" />));
  await flush();
  const second = box.querySelectorAll<HTMLElement>('li > [data-shot]')[1]!;
  await act(async () => second.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true })));
  await flush();
  const moves = api.change.mock.calls.flatMap((c) => JSON.stringify(c)).join(' ');
  expect(moves).toContain('"op":"move_shot","id":"b","to":1');
  root.unmount();
});

it('says the shots are being planned only while the agent works on an empty film', async () => {
  api.readFilm.mockResolvedValue({ project: project([]), jobs: [] });
  for (const running of [true, false]) {
    api.chatOf.mockResolvedValue({ lines: [], running, latest: null } as never);
    const root = createRoot(box);
    await act(async () => root.render(<Editor id="f1" />));
    await flush();
    expect(box.textContent!.includes('Planning the shots'), String(running)).toBe(running);
    await act(async () => root.unmount());
  }
});

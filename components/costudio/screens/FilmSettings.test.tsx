import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project } from '@/lib/costudio/types';
import type { LibraryView } from '../client/useLibrary';
import { FilmSettings } from './FilmSettings';

const api = vi.hoisted(() => ({ listenVoice: vi.fn(async () => ({ ok: true })), uploadAsset: vi.fn(async () => ({ asset: 'data:ref' })), setMusic: vi.fn(async () => ({ ok: true })), assetUrl: (film: string, hash: string) => `/api/costudio/${film}/assets/${hash}` }));
vi.mock('../api', () => api);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project: Project = {
  id: 'f1', title: 'Rain', idea: 'idea', purpose: '', audience: '', formats: ['16:9'], look: 'soft window light', brand: { ink: '#0b1220', paper: '#ffffff', accent: '#6ee7b7', font: 'Inter' },
  references: [{ id: 'r1', name: 'Ana', kind: 'person', look: 'short dark hair', asset: null }], shots: [],
  voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160 }, music: { asset: null, title: '', level: 0.3 }, captions: { on: false, style: 'plain' },
  budgetCents: 0, rev: 1, createdAt: 1, updatedAt: 1,
};

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
  api.listenVoice.mockClear();
});
afterEach(() => box.remove());

it('shows the look, the people and products, the voice, the music, the captions and the colours', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={project} onAct={vi.fn()} onUpload={vi.fn()} />));
  for (const name of ['Look', 'People and products', 'Voice', 'Music', 'Captions', 'Colours and font']) {
    expect(box.querySelector(`[aria-label="${name}"]`)).not.toBeNull();
  }
  expect(box.textContent).toContain('Ana');
  root.unmount();
});

it('listens to the voice from its own button', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={project} onAct={vi.fn()} onUpload={vi.fn()} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Listen'))!.click());
  expect(api.listenVoice).toHaveBeenCalled();
  root.unmount();
});

it('changes the captions with one change to the film', async () => {
  const onAct = vi.fn();
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={project} onAct={onAct} onUpload={vi.fn()} />));
  await act(async () => box.querySelector<HTMLInputElement>('input[name="captions-on"]')!.click());
  expect(onAct).toHaveBeenCalledWith([{ op: 'set', fields: { captions: { on: true, style: 'plain' } } }], 'Captions');
  root.unmount();
});

const composed: Project = { ...project, music: { asset: 'a'.repeat(64), title: 'Warm bed', level: 0.3, made: { mood: 'warm', seed: 4, seconds: 30 } } };

it('offers a Music section with a player, Change, Another version and No music for a film with a bed', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={composed} onAct={vi.fn()} onUpload={vi.fn()} />));
  const section = box.querySelector('[aria-label="Music"]')!;
  expect(section.textContent).toContain('Warm bed');
  expect(section.querySelector('audio')).not.toBeNull();
  const labels = [...section.querySelectorAll('button')].map((b) => b.textContent);
  expect(labels).toEqual(expect.arrayContaining(['Change', 'Another version', 'No music']));
  root.unmount();
});

it('opens the mood menu from Change and composes the chosen mood', async () => {
  api.setMusic.mockClear();
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={composed} onAct={vi.fn()} onUpload={vi.fn()} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Change')!.click());
  const menu = box.querySelector('[role="group"][aria-label="Mood"]')!;
  expect([...menu.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Warm', 'Bright', 'Calm', 'Driving', 'Tender']);
  await act(async () => [...menu.querySelectorAll('button')].find((b) => b.textContent === 'Bright')!.click());
  expect(api.setMusic).toHaveBeenCalledWith('abcdef0123456789', { mood: 'bright' });
  root.unmount();
});

it('makes another version with no mood, and turns the music off', async () => {
  api.setMusic.mockClear();
  const root = createRoot(box);
  await act(async () => root.render(<FilmSettings filmId="abcdef0123456789" project={composed} onAct={vi.fn()} onUpload={vi.fn()} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Another version')!.click());
  expect(api.setMusic).toHaveBeenLastCalledWith('abcdef0123456789', {});
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'No music')!.click());
  expect(api.setMusic).toHaveBeenLastCalledWith('abcdef0123456789', { off: true });
  root.unmount();
});

/** The film's settings list has the same search from 12 entries on. */
it('searches the library on the film settings from 12 entries', async () => {
  const { LibrarySection } = await import('./Library');
  const { createRoot } = await import('react-dom/client');
  const box = document.body.appendChild(document.createElement('div'));
  const entries = Array.from({ length: 12 }, (_, i) => ({ id: `e${i}`, kind: 'look', name: `Look ${i}`, look: '', asset: null }));
  const library = { entries, limit: 200, loaded: true, rename: vi.fn(), remove: vi.fn(), undoRemove: vi.fn(), pending: null, notice: null } as unknown as LibraryView;
  const root = createRoot(box);
  await act(async () => root.render(<LibrarySection library={library} />));
  const input = box.querySelector('input[type="search"]') as HTMLInputElement;
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'look 3');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(box.querySelectorAll('ul.grid > li')).toHaveLength(1);
  root.unmount();
  box.remove();
});

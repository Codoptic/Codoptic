import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project } from '@/lib/costudio/types';
import { FilmSettings } from './FilmSettings';

const api = vi.hoisted(() => ({ listenVoice: vi.fn(async () => ({ ok: true })), uploadAsset: vi.fn(async () => ({ asset: 'data:ref' })) }));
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

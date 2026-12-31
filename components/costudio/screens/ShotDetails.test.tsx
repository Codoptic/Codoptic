import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project, Shot, Take } from '@/lib/costudio/types';
import { ShotDetails } from './ShotDetails';
import { planFor } from '../client/plan';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const take = (id: string): Take => ({ id, kind: 'still', asset: `data:${id}`, mime: 'image/svg+xml', width: 1920, height: 1080, by: 'fake', prompt: 'rain', costCents: 0, at: 1 });
const shot = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Rain', scene: '', picture: 'rain on a window', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [take('t1'), take('t2')], still: 't1', clip: null, ...extra,
});

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

/** The film's plan for one shot, at 150 words a minute, the same plan the screen uses. */
const planOf = (s: Shot) => planFor({ shots: [s], voice: { on: true, engine: 'mac', name: '', rate: 150 } } as unknown as Project, {});
const props = (s: Shot) => ({
  filmId: 'abcdef0123456789', shot: s, number: 1, plan: planOf(s), jobs: [], onSet: vi.fn(), onMakePicture: vi.fn(), onUseTake: vi.fn(), onUpload: vi.fn(),
});

it('says in plain words when the spoken line is longer than the shot', async () => {
  const line = Array.from({ length: 19 }, () => 'word').join(' ');
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...props(shot({ line, seconds: 5 }))} />));
  expect(box.textContent).toContain('7.6 of 5 s: the shot will be longer');
  root.unmount();
});

it('shows the chosen take as pressed, and choosing another takes it without losing the others', async () => {
  const p = props(shot());
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const pressed = [...box.querySelectorAll('[data-take]')].map((b) => [b.getAttribute('data-take'), b.getAttribute('aria-pressed')]);
  expect(pressed).toEqual([['t1', 'true'], ['t2', 'false']]);
  await act(async () => box.querySelector<HTMLButtonElement>('[data-take="t2"]')!.click());
  expect(p.onUseTake).toHaveBeenCalledWith('t2', 'still');
  root.unmount();
});

it('makes a new picture with its own button, and offers the camera moves and cuts by name', async () => {
  const p = props(shot());
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('New picture'))!.click());
  expect(p.onMakePicture).toHaveBeenCalled();
  const moves = [...box.querySelectorAll('input[name="move"]')].map((i) => i.getAttribute('value'));
  expect(moves).toEqual(['hold', 'push_in', 'pull_out', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down']);
  expect([...box.querySelectorAll('input[name="cut"]')].map((i) => i.getAttribute('value'))).toEqual(['cut', 'crossfade', 'fade_black']);
  root.unmount();
});

it('puts the clip button beside the picture buttons when the screen gives it the clip maker', async () => {
  const clip = { view: { state: 'ready', why: null, downloadBytes: null, freeBytes: null, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: [] }, panelOpen: false, pendingShot: null, note: null, openPanel: vi.fn(), closePanel: vi.fn(), request: vi.fn(async () => undefined), yes: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) };
  const p = { ...props(shot()), clip, onStopJob: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const labels = [...box.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(labels).toContain('Make a real clip');
  expect(labels.indexOf('Make a real clip')).toBeGreaterThan(labels.indexOf('New picture'));
  root.unmount();
});

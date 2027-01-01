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
  seconds: 4, move: 'hold', cut: 'cut', takes: [take('t1'), take('t2')], still: 't1', clip: null, ...extra,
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
  const clip = { view: { state: 'ready' as const, why: null, downloadBytes: null, freeBytes: null, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: [] }, panelOpen: false, pendingShot: null, note: null, openPanel: vi.fn(), closePanel: vi.fn(), request: vi.fn(async () => undefined), yes: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), cancelWaiting: vi.fn() };
  const p = { ...props(shot()), clip, onStopJob: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const labels = [...box.querySelectorAll('button')].map((b) => b.textContent?.trim());
  expect(labels).toContain('Make a real clip');
  expect(labels.indexOf('Make a real clip')).toBeGreaterThan(labels.indexOf('New picture'));
  root.unmount();
});

const clipTake = (id: string, extra: Partial<Take> = {}): Take => ({ id, kind: 'clip', asset: `data:${id}`, mime: 'video/mp4', width: 832, height: 480, seconds: 5, by: 'local:fastwan2.2-ti2v-5b', prompt: 'rain on a window\n', costCents: 0, at: 9, ...extra });

it('marks a clip with a film mark, and plays its preview muted when it is clicked, without choosing it', async () => {
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1')], still: 't1', clip: null })), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const clipButton = box.querySelector<HTMLButtonElement>('[data-take="c1"]')!;
  expect(clipButton.getAttribute('aria-label')).toMatch(/^Clip made on this Mac/);
  expect(clipButton.querySelector('[data-film-mark]')).not.toBeNull();
  await act(async () => clipButton.click());
  const video = box.querySelector<HTMLVideoElement>('video[aria-label="Clip, no sound"]')!;
  expect(video).not.toBeNull();
  expect(video.muted).toBe(true);
  expect(p.onUseTake).not.toHaveBeenCalled();
  root.unmount();
});

it('uses a clip in one click, and puts the still back in one click', async () => {
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1')], still: 't1', clip: null })), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  await act(async () => box.querySelector<HTMLButtonElement>('[data-take="c1"]')!.click());
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Use this clip')!.click());
  expect(p.onUseTake).toHaveBeenCalledWith('c1', 'clip');
  root.unmount();

  const q = { ...props(shot({ takes: [take('t1'), clipTake('c1')], still: 't1', clip: 'c1' })), onUseStill: vi.fn() };
  const root2 = createRoot(box);
  await act(async () => root2.render(<ShotDetails {...q} />));
  await act(async () => box.querySelector<HTMLButtonElement>('[data-take="c1"]')!.click());
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Use the still')!.click());
  expect(q.onUseStill).toHaveBeenCalledWith('t1');
  root2.unmount();
});

it('says a clip is older than its picture when the words changed since it was made', async () => {
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1', { prompt: 'an old window\n' })], still: 't1', clip: 'c1' })), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  await act(async () => box.querySelector<HTMLButtonElement>('[data-take="c1"]')!.click());
  expect(box.textContent).toContain('Older than its picture');
  root.unmount();
});

it('does not start a clip preview by itself when the person asks for less motion; a click still plays it', async () => {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
  try {
    const p = { ...props(shot({ takes: [take('t1'), clipTake('c1')], still: 't1', clip: null })), onUseStill: vi.fn() };
    const root = createRoot(box);
    await act(async () => root.render(<ShotDetails {...p} />));
    await act(async () => box.querySelector<HTMLButtonElement>('[data-take="c1"]')!.click());
    expect(box.querySelector<HTMLVideoElement>('video[aria-label="Clip, no sound"]')!.autoplay).toBe(false);
    root.unmount();
  } finally {
    window.matchMedia = original;
  }
});

it('keeps the clip controls in keyboard order: the make button, then the set-up panel, then the take', async () => {
  const clip = { view: { state: 'notSetUp' as const, why: null, downloadBytes: 1e9, freeBytes: 2e9, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: ['MIT'] }, panelOpen: true, pendingShot: null, note: null, openPanel: vi.fn(), closePanel: vi.fn(), request: vi.fn(async () => undefined), yes: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), cancelWaiting: vi.fn() };
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1')], still: 't1', clip: null })), clip, onStopJob: vi.fn(), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const els = [...box.querySelectorAll<HTMLElement>('button, video')];
  const at = (match: (el: HTMLElement) => boolean) => els.findIndex(match);
  const make = at((el) => el.textContent?.trim() === 'Make a real clip');
  const yes = at((el) => el.textContent?.trim() === 'Yes, download and set up');
  const clipAt = at((el) => el.getAttribute('data-take') === 'c1');
  expect(make).toBeGreaterThanOrEqual(0);
  expect(make).toBeLessThan(yes);
  expect(yes).toBeLessThan(clipAt);
  expect([...box.querySelectorAll('button')].every((b) => b.getAttribute('type') === 'button')).toBe(true);
  root.unmount();
});

it('shows a clip length as whole seconds, not 4.041666', async () => {
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1', { seconds: 4.041666 })], still: 't1', clip: null })), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  expect(box.querySelector('[data-take="c1"]')!.textContent).toContain('4 s');
  expect(box.textContent).not.toContain('4.041666');
  root.unmount();
});

it('shows the first frame of a clip take as its thumbnail, loaded from its metadata, with no sound', async () => {
  const p = { ...props(shot({ takes: [take('t1'), clipTake('c1', { asset: 'clipasset' })], still: 't1', clip: null })), onUseStill: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const thumb = box.querySelector<HTMLVideoElement>('[data-take="c1"] video')!;
  expect(thumb).not.toBeNull();
  expect(thumb.getAttribute('preload')).toBe('metadata');
  expect(thumb.muted).toBe(true);
  expect(thumb.getAttribute('src')).toContain('clipasset');
  root.unmount();
});

it('has an optional "What moves" box above the clip button, saved to the shot\'s action when the person leaves it', async () => {
  const p = { ...props(shot({ action: '' })), clip: { view: { state: 'ready' as const, why: null, downloadBytes: null, freeBytes: null, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: [] }, panelOpen: false, pendingShot: null, note: null, openPanel: vi.fn(), closePanel: vi.fn(), request: vi.fn(async () => undefined), yes: vi.fn(async () => undefined), stop: vi.fn(async () => undefined), cancelWaiting: vi.fn() } };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const field = box.querySelector<HTMLTextAreaElement>('textarea[aria-label="What moves"]')!;
  expect(field).not.toBeNull();
  expect(field.getAttribute('placeholder')).toBe('The cat turns its head');
  // The placeholder goes once something is typed, so the box has a label that stays.
  expect(box.textContent).toContain('What moves in a clip');
  const sectionOrder = [...box.querySelectorAll<HTMLElement>('textarea, button')];
  expect(sectionOrder.indexOf(field)).toBeLessThan(sectionOrder.findIndex((el) => el.textContent?.trim() === 'Make a real clip'));
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(field, 'The cat turns its head');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  expect(p.onSet).toHaveBeenCalledWith({ action: 'The cat turns its head' });
  root.unmount();
});

const person = { id: 'lib-1', name: 'Dough', kind: 'person' as const, look: 'Short grey hair', asset: null };
const library = (kind: 'person' | 'place' = 'person') => ({
  entries: [{ id: '1', kind, name: kind === 'person' ? 'Dough' : 'Cafe', look: 'Warm', asset: null, at: 1 }], limit: 200, loaded: true, notice: null, pending: null,
  save: vi.fn(async () => true), rename: vi.fn(async () => undefined), remove: vi.fn(), undoRemove: vi.fn(), clearNotice: vi.fn(), reload: vi.fn(async () => undefined),
});

it('lists the people and places in this shot, and takes one out in one step', async () => {
  const p = { ...props(shot({ references: ['lib-1'] })), references: [person] };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  const list = box.querySelector('[aria-label="In this shot"]');
  expect(list?.textContent).toContain('Dough (person or character)');
  await act(async () => box.querySelector<HTMLButtonElement>('[aria-label="Remove Dough from this shot"]')!.click());
  expect(p.onSet).toHaveBeenCalledWith({ references: [] });
  root.unmount();
});

it('after a pick from the library, says that the next picture will follow a person', async () => {
  const p = { ...props(shot()), references: [], library: library('person'), onUseLibrary: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('From the library'))!.click());
  await act(async () => box.querySelector<HTMLButtonElement>('[aria-label="Library entries"] button')!.click());
  expect(p.onUseLibrary).toHaveBeenCalled();
  expect(box.textContent).toContain('The next picture will follow Dough');
  root.unmount();
});

it('after a pick of a place the picture does not name, says what to write so the next picture follows it', async () => {
  const p = { ...props(shot()), references: [], library: library('place'), onUseLibrary: vi.fn() };
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...p} />));
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('From the library'))!.click());
  await act(async () => box.querySelector<HTMLButtonElement>('[aria-label="Library entries"] button')!.click());
  expect(box.textContent).toContain('Say Cafe in the picture words so the next picture follows them');
  expect(box.textContent).not.toContain('The next picture will follow Cafe');
  root.unmount();
});

it('shows the title places (Middle, Lower third, Top) only when the shot has a title', async () => {
  const root = createRoot(box);
  await act(async () => root.render(<ShotDetails {...props(shot({ title: null }))} />));
  expect(box.querySelector('[role="radiogroup"]')).toBeNull();
  expect(box.textContent).not.toContain('Lower third');
  await act(async () => root.render(<ShotDetails {...props(shot({ title: { text: 'Rain', place: 'lower' } }))} />));
  expect(box.querySelector('[role="radiogroup"]')).not.toBeNull();
  expect(box.textContent).toContain('Lower third');
  root.unmount();
});

it('a shot just added takes the keyboard in its spoken-line box', async () => {
  const root = createRoot(box);
  const onFocusedLine = vi.fn();
  await act(async () => root.render(<ShotDetails {...props(shot({ line: '' }))} focusLine onFocusedLine={onFocusedLine} />));
  const words = box.querySelector<HTMLTextAreaElement>('[aria-label="Spoken line"] textarea');
  await vi.waitFor(() => expect(document.activeElement).toBe(words));
  expect(onFocusedLine).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('does not take the keyboard for a shot that was not just added', async () => {
  const root = createRoot(box);
  const outside = document.body.appendChild(document.createElement('button'));
  outside.focus();
  await act(async () => root.render(<ShotDetails {...props(shot({ line: '' }))} />));
  expect(document.activeElement).toBe(outside);
  outside.remove();
  root.unmount();
});

it('uses up the keyboard request even when the words box is not there, so choosing the shot later does not take the keyboard', async () => {
  const root = createRoot(box);
  const onFocusedLine = vi.fn();
  await act(async () => root.render(<ShotDetails {...props(shot({ line: '' }))} focusLine onFocusedLine={onFocusedLine} />));
  // The words box is not in the page when the focus waits its turn (a phone's sheet not open yet).
  box.querySelector('[aria-label="Spoken line"] textarea')?.remove();
  await vi.waitFor(() => expect(onFocusedLine).toHaveBeenCalledTimes(1));
  root.unmount();
});
